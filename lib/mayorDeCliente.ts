// ── De las hojas al libro mayor ──────────────────────────────────────────────────────
//
// Junta lo que hay de un cliente —la foto de Xubio y lo que registró la app— y lo deja en
// la forma que espera el libro mayor. Función pura: la ruta lee, esto arma. Así se puede
// correr contra una copia de los datos sin tocar nada.

import { claveComprobante } from './comprobantes';
import { leerParciales } from './pagosParciales';
import { nombreClienteComprobante } from './recordatoriosCobro';
import { importeCobranza } from './xubio';
import { cuentaDeCobranza } from './xubioCache';
import { type FacturaSaldada } from './facturasSaldadas';
import { ajustesPorFactura, type AjusteFactura } from './ajusteFactura';
import { correccionesPorFactura, notasDelMismoCliente, totalesDeNotasEnXubio, importeAReclamar } from './correccionesFactura';
import { notasDeLaCuenta } from './notasHuerfanas';
import { type NotaCreditoRegistrada } from './notaCredito';
import { imputacionesManuales, type CobranzaEdit } from './cobranzasEdit';
import { type CobroRegistrado } from './cobros';
import { libroMayorCliente, type LibroMayor, type CobroMayor } from './libroMayorCliente';
import type { ClienteVenta } from './types';

const norm = (s: any) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
const soloFecha = (v: any) => String(v || '').split(/[T ]/)[0];
const lista = (v: any) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean);

// Los cobros que juntos dan justo ese importe, si los hay. Hasta 12 candidatos: más que eso
// son demasiadas combinaciones y alguna daría por casualidad.
function sumanExacto(cobros: CobroMayor[], importe: number): CobroMayor[] | null {
  if (!cobros.length || cobros.length > 12) return null;
  for (let bits = 1; bits < 1 << cobros.length; bits++) {
    const grupo = cobros.filter((_, i) => bits & (1 << i));
    if (Math.abs(grupo.reduce((a, c) => a + c.importe, 0) - importe) <= 1) return grupo;
  }
  return null;
}

export function mayorDeCliente({ cliente, comps, cobranzas, saldadas, ajustes, notas: notasHoja, ediciones, cobrosApp, desde, hoy }: {
  cliente: ClienteVenta;
  comps: any[];               // con los excluidos adentro, marcados
  cobranzas: any[];
  saldadas: FacturaSaldada[];
  ajustes: AjusteFactura[];
  notas: NotaCreditoRegistrada[];
  ediciones: CobranzaEdit[];
  cobrosApp: CobroRegistrado[];
  desde: string;
  hoy: string;
}): LibroMayor {
  const k = norm(cliente.nombre_xubio || cliente.nombre_display);
  const delCliente = (c: any) => norm(nombreClienteComprobante(c)) === k;
  const compsCli = comps.filter(delCliente);
  const notas = notasDelMismoCliente(notasHoja, comps);

  const marca = new Map<string, string>();
  for (const s of saldadas) {
    if (String(s?.estado) === 'revertida') continue;
    const n = claveComprobante(s?.numero);
    if (n) marca.set(n, soloFecha(s.fecha_marcado) || hoy);
  }

  const correcciones = correccionesPorFactura(ajustesPorFactura(ajustes), notas, undefined, totalesDeNotasEnXubio(comps));
  const facturas = compsCli
    .filter((c: any) => Number(c?.tipo) === 1)
    .map((c: any) => {
      const numero = String(c?.numeroDocumento || '').trim();
      const importeFactura = Number(c?.importetotal) || 0;
      const corr = correcciones.get(claveComprobante(numero));
      return {
        numero,
        fecha: soloFecha(c?.fecha),
        importe: importeAReclamar(importeFactura, corr),
        motivoAjuste: corr?.importeApp !== undefined ? corr.motivo : '',
        importeFactura,
        saldadaEl: marca.get(claveComprobante(numero)) || '',
        excluido: !!c?.excluido,
        motivoExcluido: String(c?.motivoExcluido || ''),
      };
    })
    .filter((f) => f.numero);

  const notasCli = notasDeLaCuenta(compsCli, notas);

  // ── Cobros: los de Xubio, más los de la app que Xubio no tiene ─────────────────────
  const imputadas = imputacionesManuales(ediciones, claveComprobante).porTransaccion;
  const edicionPorTid = new Map(ediciones.map((e) => [String(e.transaccionid || ''), e]));
  const appPorTid = new Map(cobrosApp.filter((c) => Number(c.transaccionid) > 0).map((c) => [String(Number(c.transaccionid)), c]));

  // Cuándo se cargó un cobro que entró directo en Xubio: los ids son correlativos, así que
  // se cargó, a más tardar, el mismo día que el primer cobro nuestro con un id mayor.
  const cargas = [...appPorTid].map(([tid, c]) => ({ tid: Number(tid), dia: soloFecha(c.fecha_registro) })).filter((c) => c.dia).sort((a, b) => a.tid - b.tid);
  const cargadoEl = (tid: number, fecha: string) => (tid && cargas.find((c) => c.tid >= tid)?.dia) || fecha;

  const vistos = new Set<string>();
  const cobros: CobroMayor[] = cobranzas.filter(delCliente).map((cob: any) => {
    // Un 0 es "no tiene", no un id: String(0) sería un id falso con el que después se
    // ofrecería sacarlo y la llamada fallaría.
    const tidNum = Number(cob?.transaccionid ?? cob?.transaccionId) || 0;
    const tid = tidNum > 0 ? String(tidNum) : '';
    if (tid) vistos.add(tid);
    const ed = edicionPorTid.get(tid);
    const app = appPorTid.get(tid);
    const anulado = String(app?.estado) === 'anulado';
    // Un importe corregido a mano gana sobre el de Xubio, igual que en Cobranzas del mes.
    const corregido = ed && String(ed.importe ?? '').trim() !== '' ? Number(ed.importe) : NaN;
    // Y lo mismo la cuenta y la fecha: el estado de cuenta seguía diciendo "entró en
    // Brubank" de un pago ya pasado a Macro (La Gallega, 30-dic-2026).
    const fecha = soloFecha(ed?.fecha) || soloFecha(cob?.fecha);
    return {
      fecha,
      importe: Number.isFinite(corregido) ? corregido : importeCobranza(cob),
      numero: String(cob?.numeroDocumento || cob?.numero || '').trim(),
      cuenta: String(ed?.cuenta || '').trim() || cuentaDeCobranza(cob),
      transaccionid: tid,
      idCobro: String(app?.id_cobro || ''),
      anuladoLocal: anulado,
      oculto: String(ed?.oculta || '').toUpperCase() === 'SI',
      motivoOculto: String(ed?.nota || ''),
      comprobantes: [...(imputadas.get(tid) || []), ...(anulado ? [] : lista(app?.comprobantes))],
      parciales: anulado ? [] : leerParciales(app?.parciales),
      cargadoEl: cargadoEl(tidNum, soloFecha(cob?.fecha)),
    };
  });

  // Los que registró la app y no están en la foto de Xubio. Sus facturas ya figuran
  // cobradas en toda la app, así que dejarlos afuera hacía que la cuenta reclamara plata
  // que ya entró. Tres casos: es de hoy, es un cheque con fecha futura, o allá no está.
  for (const c of cobrosApp) {
    if (String(c.estado) === 'anulado' || String(c.id_control) !== String(cliente.id_control)) continue;
    const tid = Number(c.transaccionid) > 0 ? String(Number(c.transaccionid)) : '';
    if (tid && vistos.has(tid)) continue;
    const fecha = soloFecha(c.fecha);
    const cargado = soloFecha(c.fecha_registro) || fecha;
    const importe = (Number(c.importe) || 0) + (Number(c.retencion) || 0);
    const comprobantes = [...(imputadas.get(tid) || []), ...lista(c.comprobantes)];
    const parciales = leerParciales(c.parciales);
    if (fecha <= hoy && cargado < hoy) {
      // Allá lo borraron y no pagaba ninguna factura: no queda nada que lo respalde.
      if (!comprobantes.length && !parciales.length) continue;
      // Allá lo borraron y lo volvieron a cargar partido (La Esperanza: $1.636.505 rehecho
      // como $1.377.935 + $258.570). Es la misma plata: las facturas pasan a esos cobros.
      const partes = sumanExacto(cobros.filter((x) => !x.idCobro && !x.oculto && !x.comprobantes?.length), importe);
      if (partes) { for (const x of partes) x.comprobantes = comprobantes; continue; }
    }
    cobros.push({
      fecha,
      // La factura se canceló por lo que entró más lo que el cliente retuvo.
      importe,
      numero: String(c.numero_recibo || ''),
      idCobro: String(c.id_cobro || ''),
      transaccionid: tid,
      comprobantes,
      parciales,
      cargadoEl: cargado,
      oculto: !!tid && String(edicionPorTid.get(tid)?.oculta || '').toUpperCase() === 'SI',
      motivoOculto: String(edicionPorTid.get(tid)?.nota || ''),
      soloApp: fecha > hoy ? '' : cargado === hoy
        ? 'cargado hoy en la app: a la foto de Xubio llega mañana'
        : 'está en la app pero no figura en Xubio',
    });
  }

  // ── El mismo pago cargado dos veces ────────────────────────────────────────────────
  //
  // Marcos, 23-dic-2026: "no los tomes cuando sea exacto el mismo importe a misma factura".
  // Exacto es exacto: mismo importe y las mismas facturas, ni una más. Se cuenta el primero;
  // el otro queda a la vista en cero, diciendo de cuál es copia. Dos pagos distintos sobre
  // la misma factura (una parte y después el resto) no son iguales y cuentan los dos.
  const primero = new Map<string, CobroMayor>();
  for (const c of [...cobros].sort((a, b) => a.fecha.localeCompare(b.fecha) || String(a.idCobro).localeCompare(String(b.idCobro)))) {
    if (c.oculto || !c.comprobantes?.length) continue;
    const huella = `${Math.round(c.importe)}|${[...new Set(c.comprobantes.map(claveComprobante))].sort().join(',')}`;
    const otro = primero.get(huella);
    if (!otro) { primero.set(huella, c); continue; }
    c.soloApp = `repetido: $${Math.round(c.importe).toLocaleString('es-AR')} a las mismas facturas que ${otro.idCobro || otro.numero}, no se cuenta`;
    c.importe = 0;
    c.comprobantes = [];
  }

  return libroMayorCliente({ facturas, notas: notasCli, cobros, desde, hasta: hoy });
}
