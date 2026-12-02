import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { readSheet } from '@/lib/sheets';
import { HOJA_BANDEJA, type ItemBandeja } from '@/lib/bandejaCobranzas';
import { nombreClienteComprobante, sumarDias } from '@/lib/recordatoriosCobro';
import { comprobantesParaMirar } from '@/lib/xubioLectura';
import { claveComprobante } from '@/lib/comprobantes';
import { leerAjustes, ajustesPorFactura } from '@/lib/ajusteFactura';
import { leerNotas } from '@/lib/notaCredito';
import { correccionesPorFactura, importeAReclamar } from '@/lib/correccionesFactura';
import { fechaArgentinaHoy } from '@/lib/ocupacion';
import { enviarConsultaImputacion, type FacturaConsulta } from '@/lib/consultaImputacion';
import type { ClienteVenta } from '@/lib/types';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const norm = (s: any) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
const soloFecha = (v: any) => String(v || '').split(/[T ]/)[0];

// ── Preguntarle al cliente a qué facturas va su pago ─────────────────────────────────
//
// Se llega acá apretando un botón de la bandeja, sobre un aviso que no se pudo imputar. Es
// un mail que sale para afuera, así que no lo dispara ningún automático: lo manda una
// persona que está mirando ese aviso.
//
// ── Los números del mail no vienen del navegador ──
//
// La pantalla dice QUÉ facturas mostrar —son las que tiene en pantalla— pero el importe y
// la fecha de cada una se vuelven a leer acá, y cualquier número que no sea una factura de
// ese cliente se descarta. Mandarle a un cliente una lista armada con lo que vino del
// navegador sería mandarle cualquier cosa.
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'no_auth' }, { status: 401 });
  if (user.rol !== 'admin') return NextResponse.json({ error: 'Solo un administrador puede escribirle al cliente.' }, { status: 403 });

  try {
    const body = await req.json();
    const idItem = String(body?.id_item || '').trim();
    if (!idItem) return NextResponse.json({ error: 'Falta el aviso.' }, { status: 400 });

    const pedidas = new Set<string>(
      (Array.isArray(body?.facturas) ? body.facturas : [])
        .map((n: any) => claveComprobante(String(n || '')))
        .filter(Boolean),
    );
    if (!pedidas.size) return NextResponse.json({ error: 'No hay facturas impagas para mostrarle. Sin la lista el mail no sirve de nada.' }, { status: 400 });

    const [items, clientes] = await Promise.all([
      readSheet<ItemBandeja>(HOJA_BANDEJA),
      readSheet<ClienteVenta>('Clientes'),
    ]);
    const item = items.find((x) => String(x.id_item) === idItem);
    if (!item) return NextResponse.json({ error: 'No se encontró ese aviso.' }, { status: 404 });

    const idControl = String(body?.id_control || item.id_control || '').trim();
    const cli = clientes.find((c) => String(c.id_control) === idControl);
    if (!cli) return NextResponse.json({ error: 'Ese aviso todavía no tiene cliente asignado. Elegí el cliente primero.' }, { status: 400 });

    // Las facturas de ese cliente, con el importe que de verdad hay que cobrar: si la venta
    // se corrigió después de emitida, mandarle el importe del comprobante es mandarle algo
    // que las dos partes ya saben que no se debe.
    const hoy = fechaArgentinaHoy();
    const [comps, ajustesRaw, notasRaw] = await Promise.all([
      comprobantesParaMirar(sumarDias(hoy, -365), hoy),
      leerAjustes(),
      leerNotas(),
    ]);
    const correcciones = correccionesPorFactura(ajustesPorFactura(ajustesRaw), notasRaw);

    const k = norm(cli.nombre_xubio || cli.nombre_display);
    const facturas: FacturaConsulta[] = [];
    for (const c of comps as any[]) {
      if (Number(c?.tipo) !== 1) continue;
      if (norm(nombreClienteComprobante(c)) !== k) continue;
      const numero = String(c?.numeroDocumento || '').trim();
      if (!numero || !pedidas.has(claveComprobante(numero))) continue;
      const bruto = Number(c?.importetotal) || 0;
      const importe = importeAReclamar(bruto, correcciones.get(claveComprobante(numero)));
      // Una factura que quedó en cero —anulada entera por nota de crédito— no se le
      // muestra a nadie como impaga.
      if (!(importe > 0)) continue;
      facturas.push({ numero, fecha: soloFecha(c?.fecha), importe });
    }
    if (!facturas.length) {
      return NextResponse.json({ error: 'Ninguna de esas facturas figura en Xubio a nombre de este cliente. No se mandó nada.' }, { status: 400 });
    }

    const r = await enviarConsultaImputacion({
      idItem,
      cliente: cli,
      pago: {
        importe: Number(item.importe) || 0,
        fecha: soloFecha(item.fecha),
        retencion: Number(item.retencion) || 0,
        cuenta: String(item.cuenta_destino || ''),
      },
      facturas,
      usuario: user.email,
    });
    if (!r.ok) return NextResponse.json({ error: r.error || 'No se pudo enviar.' }, { status: 502 });

    return NextResponse.json({ ok: true, enviadoA: r.enviadoA, cantidad: r.cantidad });
  } catch (err: any) {
    console.error('[api/cobranzas/consultar-cliente]', err);
    return NextResponse.json({ error: err?.message || 'server_error' }, { status: 500 });
  }
}
