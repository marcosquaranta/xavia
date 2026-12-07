import { NextRequest, NextResponse } from 'next/server';
import { isAdmin } from '@/lib/auth';
import { readSheet } from '@/lib/sheets';
import { nombreClienteComprobante, sumarDias } from '@/lib/recordatoriosCobro';
import { fechaArgentinaHoy } from '@/lib/ocupacion';
import { importeCobranza } from '@/lib/xubio';
import { comprobantesParaMirar, cobranzasParaMirar } from '@/lib/xubioLectura';
import { leerSaldadas, numerosSaldados } from '@/lib/facturasSaldadas';
import { leerAjustes, ajustesPorFactura } from '@/lib/ajusteFactura';
import { correccionesPorFactura, totalesDeNotasEnXubio, importeAReclamar } from '@/lib/correccionesFactura';
import { leerNotas } from '@/lib/notaCredito';
import { claveComprobante } from '@/lib/comprobantes';
import { cuentaDeCobranza } from '@/lib/xubioCache';
import { libroMayorCliente } from '@/lib/libroMayorCliente';
import { leerEdiciones } from '@/lib/cobranzasEdit';
import { HOJA_COBROS, type CobroRegistrado } from '@/lib/cobros';
import type { ClienteVenta } from '@/lib/types';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const norm = (s: any) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
const soloFecha = (v: any) => String(v || '').split(/[T ]/)[0];

// ── El libro mayor de un cliente, a pedido ───────────────────────────────────────────
//
// A pedido y no precargado: el detalle de todos los clientes es exactamente lo que hacía
// lenta la pantalla de Cobranzas —el peso no está en calcularlo sino en transferirlo— y
// el mayor se mira de a un cliente por vez, cuando hay algo que discutir.
//
// La ventana son los mismos 365 días que usa el resto de la pantalla. No es estético: lo
// que se da por cubierto se calcula imputando los cobros de la factura más vieja a la más
// nueva, y con otra ventana se ven otros cobros y otras facturas. Dos vistas de la misma
// pantalla contradiciéndose es peor que cualquiera de las dos sola.
export async function GET(req: NextRequest) {
  if (!(await isAdmin())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const url = new URL(req.url);
  const idControl = url.searchParams.get('id_control') || '';
  if (!idControl) return NextResponse.json({ error: 'Falta el cliente.' }, { status: 400 });
  const dias = Math.min(365, Math.max(30, Number(url.searchParams.get('dias')) || 365));
  // Solo para comparar y explicar la diferencia. No entra en ningún cálculo del mayor.
  const deudaParam = url.searchParams.get('deuda');
  const deudaAbierta = deudaParam === null || deudaParam === '' ? undefined : Number(deudaParam);

  try {
    const clientes = await readSheet<ClienteVenta>('Clientes');
    const cli = clientes.find((c) => String(c.id_control) === idControl);
    if (!cli) return NextResponse.json({ error: 'No se encontró el cliente.' }, { status: 404 });

    const hoy = fechaArgentinaHoy();
    const desde = sumarDias(hoy, -dias);
    const [comps, cobranzas, saldadasFilas, ajustesRaw, notasRaw, ediciones, cobrosApp] = await Promise.all([
      // Con los excluidos adentro, marcados: esta es la pantalla donde se los ve
      // tachados y se los puede volver a poner. En el resto de la app no llegan.
      comprobantesParaMirar(desde, hoy, { incluirExcluidos: true }),
      cobranzasParaMirar(desde, hoy),
      leerSaldadas(),
      leerAjustes(),
      leerNotas(),
      // Las correcciones a mano sobre las cobranzas de Xubio. El mayor las ignoraba: una
      // cobranza sacada de la lista en "Cobranzas del mes" seguia sumando aca, asi que las
      // dos pantallas decian cosas distintas del mismo movimiento.
      leerEdiciones(),
      readSheet<CobroRegistrado>(HOJA_COBROS).catch(() => [] as CobroRegistrado[]),
    ]);

    const saldadas = numerosSaldados(saldadasFilas);
    // Igual que la lista de facturas: la NC también baja lo que hay que cobrar. Si acá se
    // contara distinto, el mayor y la lista dirían dos cosas de la misma factura.
    const ajustes = correccionesPorFactura(ajustesPorFactura(ajustesRaw), notasRaw, undefined, totalesDeNotasEnXubio(comps));
    const k = norm(cli.nombre_xubio || cli.nombre_display);
    const delCliente = (c: any) => norm(nombreClienteComprobante(c)) === k;

    const facturas = comps
      .filter((c: any) => Number(c?.tipo) === 1 && delCliente(c))
      .map((c: any) => {
        const numero = String(c?.numeroDocumento || '').trim();
        const importeXubio = Number(c?.importetotal) || 0;
        const aj = ajustes.get(claveComprobante(numero));
        return {
          numero,
          fecha: soloFecha(c?.fecha),
          // Lo que hay que cobrar, no lo que dice el comprobante: si la venta se corrigió
          // después de emitir, el mayor tiene que mostrar la deuda real.
          importe: importeAReclamar(importeXubio, aj),
          importeFactura: importeXubio,
          ajustada: !!aj,
          saldadaManual: saldadas.has(claveComprobante(numero)),
          excluido: !!c?.excluido,
          motivoExcluido: String(c?.motivoExcluido || ''),
        };
      })
      .filter((f) => f.numero);

    // Las notas de crédito bajan la deuda sin que entre plata. Dejarlas afuera hace que el
    // mayor muestre como debida una factura que ya se anuló.
    const notas = comps
      .filter((c: any) => Number(c?.tipo) === 3 && delCliente(c))
      .map((c: any) => ({
        numero: String(c?.numeroDocumento || '').trim(),
        fecha: soloFecha(c?.fecha),
        importe: Number(c?.importetotal) || 0,
        excluido: !!c?.excluido,
        motivoExcluido: String(c?.motivoExcluido || ''),
      }));

    // TODAS las cobranzas del cliente, estén imputadas o no. El mayor suma y resta: una
    // cobranza que ya se imputó a facturas concretas igual entró como plata, y sacarla
    // dejaría el saldo diciendo que el cliente debe algo que ya pagó.
    const edicionPorTid = new Map(ediciones.map((e) => [String(e.transaccionid || ''), e]));
    // Que cobranzas de Xubio salieron de la app. Es lo que decide si un movimiento se puede
    // anular de verdad o solamente sacar de esta cuenta. Las anuladas no cuentan: su
    // movimiento ya no esta en Xubio.
    // Las anuladas entran igual, marcadas: una anulada "sin Xubio" sigue teniendo su
    // movimiento allá, y es justo la que hay que poder restaurar desde acá. Dejarlas afuera
    // haría que apareciera como un cobro cualquiera de Xubio y el botón ofreciera volver a
    // mostrarla sin desanularla.
    const appPorTid = new Map(
      cobrosApp
        .filter((c) => Number(c.transaccionid) > 0)
        .map((c) => [String(Number(c.transaccionid)), { id: String(c.id_cobro), anulado: String(c.estado) === 'anulado' }]),
    );

    const cobros = cobranzas
      .filter((cob: any) => delCliente(cob))
      .map((cob: any) => {
        // Un 0 es "no tiene", no un id: String(0) seria un id falso con el que despues
        // se ofreceria sacarlo y la llamada fallaria.
        const tidNum = Number(cob?.transaccionid ?? cob?.transaccionId) || 0;
        const tid = tidNum > 0 ? String(tidNum) : '';
        const ed = edicionPorTid.get(tid);
        // Un importe corregido a mano gana sobre el de Xubio, igual que en Cobranzas del
        // mes. Si aca se usara el de Xubio, la correccion arreglaria una pantalla y dejaria
        // la otra con el numero viejo.
        const corregido = ed && String(ed.importe ?? '').trim() !== '' ? Number(ed.importe) : NaN;
        return {
          fecha: soloFecha(cob?.fecha),
          importe: Number.isFinite(corregido) ? corregido : importeCobranza(cob),
          numero: String(cob?.numeroDocumento || cob?.numero || '').trim(),
          cuenta: cuentaDeCobranza(cob),
          transaccionid: tid,
          idCobro: appPorTid.get(tid)?.id || '',
          anuladoLocal: !!appPorTid.get(tid)?.anulado,
          oculto: String(ed?.oculta || '').toUpperCase() === 'SI',
          motivoOculto: String(ed?.nota || ''),
        };
      });

    const mayor = libroMayorCliente({ facturas, notas, cobros, desde, hasta: hoy, deudaAbierta });
    return NextResponse.json({ ok: true, cliente: cli.nombre_display || cli.nombre_xubio, dias, ...mayor });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'No se pudo armar el libro mayor.' }, { status: 500 });
  }
}
