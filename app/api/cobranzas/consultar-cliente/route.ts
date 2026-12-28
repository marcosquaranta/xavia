import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { readSheet } from '@/lib/sheets';
import { HOJA_BANDEJA, type ItemBandeja } from '@/lib/bandejaCobranzas';
import { nombreClienteComprobante, sumarDias } from '@/lib/recordatoriosCobro';
import { comprobantesParaMirar, cobranzasParaMirar } from '@/lib/xubioLectura';
import { claveComprobante } from '@/lib/comprobantes';
import { leerAjustes } from '@/lib/ajusteFactura';
import { leerNotas } from '@/lib/notaCredito';
import { importeAReclamar } from '@/lib/correccionesFactura';
import { correccionesConNotas } from '@/lib/notasAplicadas';
import { leerSaldadas } from '@/lib/facturasSaldadas';
import { leerEdiciones } from '@/lib/cobranzasEdit';
import { HOJA_COBROS, type CobroRegistrado } from '@/lib/cobros';
import { fechaArgentinaHoy } from '@/lib/ocupacion';
import { getComprobantes } from '@/lib/xubio';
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
    const [comps, ajustesRaw, notasRaw, cobranzas, saldadas, ediciones, cobrosApp] = await Promise.all([
      comprobantesParaMirar(sumarDias(hoy, -365), hoy),
      leerAjustes(),
      leerNotas(),
      cobranzasParaMirar(sumarDias(hoy, -365), hoy),
      leerSaldadas(),
      leerEdiciones(),
      readSheet<CobroRegistrado>(HOJA_COBROS),
    ]);
    const correcciones = correccionesConNotas({
      clientes: [cli], comps, cobranzas, saldadas, ajustes: ajustesRaw,
      notas: notasRaw, ediciones, cobrosApp, hoy,
    });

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

    // ── Contra Xubio en vivo, no contra la foto ─────────────────────────────────────
    //
    // Todo lo de arriba sale del caché de comprobantes, que es una foto que se saca una vez
    // por día. Para una pantalla eso está bien: si trae algo de más, lo ve alguien de casa.
    // Esto no es una pantalla — es un mail que sale para afuera, con el membrete de la
    // empresa, a un cliente que va a leer que le debemos cobrar facturas que no existen.
    //
    // Pasó el 2-dic-2026 con Refinería: el caché tenía tres facturas del 26/11 por el mismo
    // importe, dos de ellas borradas en Xubio hacía días, y el mail salió con las tres. El
    // caché ya aprende a olvidarlas (ver xubioCache), pero eso corrige al día siguiente y
    // este mail sale ahora.
    //
    // Se consulta solo el rango de las facturas de la lista, no un año: son unas semanas.
    const fechas = facturas.map((f) => f.fecha).sort();
    const vivas = await getComprobantes(fechas[0], fechas[fechas.length - 1]).catch(() => null);
    if (vivas === null) {
      return NextResponse.json({ error: 'No se pudo confirmar las facturas contra Xubio. Probá de nuevo en un rato — prefiero no mandarle al cliente una lista sin verificar.' }, { status: 502 });
    }
    const enXubio = new Set(
      vivas.filter((c: any) => Number(c?.tipo) === 1).map((c: any) => claveComprobante(c?.numeroDocumento)).filter(Boolean),
    );
    const fantasmas = facturas.filter((f) => !enXubio.has(claveComprobante(f.numero))).map((f) => f.numero);
    const reales = facturas.filter((f) => enXubio.has(claveComprobante(f.numero)));
    if (!reales.length) {
      return NextResponse.json({
        error: `Ninguna de esas facturas está hoy en Xubio (${fantasmas.join(', ')}). No se mandó nada. `
          + 'Corré el snapshot de Xubio desde Cobranzas y volvé a mirar la lista.',
      }, { status: 409 });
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
      facturas: reales,
      usuario: user.email,
    });
    if (!r.ok) return NextResponse.json({ error: r.error || 'No se pudo enviar.' }, { status: 502 });

    // Las que se cayeron en la verificación se informan: que el mail haya salido con menos
    // facturas de las que mostraba la pantalla es justamente lo que hay que mirar.
    return NextResponse.json({ ok: true, enviadoA: r.enviadoA, cantidad: r.cantidad, fantasmas });
  } catch (err: any) {
    console.error('[api/cobranzas/consultar-cliente]', err);
    return NextResponse.json({ error: err?.message || 'server_error' }, { status: 500 });
  }
}
