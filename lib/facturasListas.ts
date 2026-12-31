// ══ Las facturas que esperan el OK ════════════════════════════════════════════════════
//
// Pedido de Marcos (29-dic-2026), después de cuatro facturas repetidas a La Reina en un mes:
// "prefiero que se emita de menos, o que se me pida autorización". Desde ahí ninguna factura
// sale sola, salvo la de los clientes con `comprobante_diferido` (hoy, La Gallega), que la
// necesitan sí o sí en el día.
//
// Una factura "lista" no es un estado que se guarde: es una venta con mercadería, de hoy o
// antes, sin nada en `exportado`. Así no hay una segunda lista que se pueda desincronizar de
// la planilla, y si el reparto corrige una cantidad la factura sale con la corregida.
//
// Acá está solo la cuenta, sin leer ni escribir nada: la usan la pantalla, el mail y la API
// que emite, para que las tres digan lo mismo.

import type { VentaDia, ClienteVenta, PrecioVenta } from './types';
import { claveEntrega, soloDia, type Entrega } from './entregas';
import { nombreClienteVisible } from './clientes';
import { precioFinal } from './estadisticasVentas';
import { firmaDe } from './ventaRepetida';

export { firmaDe };

// Hasta cuándo para atrás se ofrece una venta. Más vieja que esto no es algo que se pasó:
// se mira en el historial.
export const DIAS_LISTAS = 30;

// `repetida`: puede ser la misma mercadería cargada dos veces. Es lo único que se puede
// descartar en bloque. `rara`: hay algo que mirar, pero la entrega existió.
export type TipoMotivo = 'repetida' | 'rara';
// `otroDia`: la venta del día de al lado contra la que se comparó.
export interface Motivo { tipo: TipoMotivo; texto: string; otroDia?: string }

export interface RenglonLista {
  key: string; producto: string; cantidad: number; importe: number;
  // Lo que se había cargado, cuando el reparto entregó otra cosa.
  cargado?: number;
}

export interface VentaLista {
  id_venta: string; id_control: string; cliente: string; sucursal: string; fecha: string;
  renglones: RenglonLista[];
  total: number;            // con IVA: lo que va a deber el cliente
  confirmada: boolean;
  motivos: Motivo[];
  grupo: 'correcta' | 'sin_confirmar' | 'dudosa';
  repetida: boolean;
  // Cambia si cambian las cantidades: lo que se emite tiene que ser lo que se vio.
  firma: string;
}

const num = (v: any) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; };
const ddmm = (f: string) => { const [, m, d] = f.split('-'); return d ? `${d}/${m}` : f; };
const diasEntre = (a: string, b: string) =>
  Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000);
const comprobante = (v: any) => {
  const e = String(v?.exportado || '').trim();
  return e.toUpperCase() === 'PENDIENTE' ? '' : e;
};
const destino = (v: any) => `${String(v.id_control)}||${String(v.sucursal || '')}`;

// Una cantidad "muy por encima de lo habitual": más del doble de lo máximo que se le vendió
// de ese producto en ese lugar en los últimos 90 días, con historia suficiente.
const VECES_ALTA = 2;
const HISTORIA_MINIMA = 4;
const PISO_ALTA = 20;

export function motivosDe(v: VentaDia, ventas: VentaDia[], claves: string[], etiqueta: (k: string) => string): Motivo[] {
  const dia = soloDia(v.fecha);
  const mias = claves.filter((k) => num((v as any)[k]));
  const pos = ventas.indexOf(v);
  const cuando = (x: any) => Number(x.momento_carga) || 0;
  const otras = ventas.filter((o) => o !== v && destino(o) === destino(v) && claves.some((k) => num((o as any)[k])));
  const out: Motivo[] = [];

  // ── ¿La misma entrega, cargada dos veces? ──
  //
  // Mismo cliente y lugar, el mismo día o el de al lado. En cuatro meses de ventas pasó un
  // puñado de veces, y casi todas eran la misma mercadería (La Reina Funes, 10 y 11/12).
  for (const o of otras) {
    const od = soloDia(o.fecha);
    const gap = Math.abs(diasEntre(od, dia));
    if (!(gap <= 1)) continue;
    const comparten = mias.some((k) => num((o as any)[k]));
    const nro = comprobante(o);
    if (nro) {
      if (comparten) out.push({ tipo: 'repetida', ...(gap ? { otroDia: String(o.id_venta) } : {}), texto: `${gap ? `La venta del ${ddmm(od)}` : 'Otra venta de ese mismo día'} a este lugar ya está facturada (${nro}).` });
      else if (!gap) out.push({ tipo: 'rara', texto: `Ese mismo día ya se le facturó otra cosa (${nro}).` });
      continue;
    }
    // Las dos sin facturar: la que se cargó primero vale, la dudosa es la otra. Si las dos
    // quedaran marcadas, descartar las dudosas borraría la entrega entera.
    const primero = cuando(o) !== cuando(v) && cuando(o) && cuando(v) ? cuando(o) < cuando(v) : ventas.indexOf(o) < pos;
    if (comparten && primero) {
      out.push({ tipo: 'repetida', ...(gap ? { otroDia: String(o.id_venta) } : {}), texto: gap ? `A este lugar también hay una venta cargada el ${ddmm(od)}, sin facturar.` : 'Ese día está cargada dos veces.' });
    }
  }

  // ── ¿Una cantidad que no es la de siempre? ──
  for (const k of mias) {
    const antes = otras
      .filter((o) => { const g = diasEntre(soloDia(o.fecha), dia); return g > 1 && g <= 90; })
      .map((o) => num((o as any)[k])).filter(Boolean);
    const max = Math.max(0, ...antes);
    const q = num((v as any)[k]);
    if (antes.length >= HISTORIA_MINIMA && q >= PISO_ALTA && q > max * VECES_ALTA) {
      out.push({ tipo: 'rara', texto: `${q} ${etiqueta(k)} es mucho más de lo habitual (lo máximo fue ${max}).` });
    }
  }
  return out;
}

export function facturasListas(args: {
  ventas: VentaDia[]; clientes: ClienteVenta[]; precios: PrecioVenta[]; entregas: Entrega[];
  claves: string[]; hoy: string; etiqueta: (k: string) => string;
  // Los que se facturan solos: no esperan OK.
  salenSolas: (c?: ClienteVenta) => boolean;
  dias?: number;
  // Ids de ventas que al cargarlas se confirmó que son otra entrega, no una copia.
  reales?: Set<string>;
}): VentaLista[] {
  const { ventas, clientes, precios, entregas, claves, hoy, etiqueta, salenSolas } = args;
  const fichas = new Map(clientes.map((c) => [String(c.id_control), c]));
  const porEntrega = new Map(entregas.map((e) => [claveEntrega(e.fecha, e.id_control, e.sucursal), e]));
  const out: VentaLista[] = [];

  for (const v of ventas) {
    if (String(v.exportado || '').trim()) continue;
    const fecha = soloDia(v.fecha);
    if (!fecha || fecha > hoy || diasEntre(fecha, hoy) > (args.dias ?? DIAS_LISTAS)) continue;
    const keys = claves.filter((k) => num((v as any)[k]));
    if (!keys.length) continue;
    const c = fichas.get(String(v.id_control));
    if (salenSolas(c)) continue;

    const e = porEntrega.get(claveEntrega(fecha, String(v.id_control), String(v.sucursal || '')));
    const confirmada = e?.estado === 'validada';
    const cargado = new Map((e?.lineas || []).filter((l) => l.id_venta === String(v.id_venta)).map((l) => [l.key, l.pedido]));
    const renglones: RenglonLista[] = keys.map((k) => {
      const cantidad = num((v as any)[k]);
      const precio = Number(precioFinal(precios, String(v.id_control), String(v.sucursal || ''), k, c)) || 0;
      const antes = confirmada ? cargado.get(k) : undefined;
      return {
        key: k, producto: etiqueta(k), cantidad, importe: Math.round(cantidad * precio),
        ...(antes !== undefined && antes !== cantidad ? { cargado: antes } : {}),
      };
    });
    // Lo que se cargó y no se entregó nada también se muestra: explica por qué no está.
    if (confirmada) for (const [k, antes] of cargado) {
      if (antes > 0 && !keys.includes(k)) renglones.push({ key: k, producto: etiqueta(k), cantidad: 0, importe: 0, cargado: antes });
    }

    const motivos = motivosDe(v, ventas, claves, etiqueta)
      .filter((m) => !(m.otroDia && (args.reales?.has(String(v.id_venta)) || args.reales?.has(m.otroDia))));
    if (!c) motivos.push({ tipo: 'rara', texto: 'No se encontró la ficha del cliente.' });
    for (const r of renglones) if (r.cantidad > 0 && r.importe <= 0) motivos.push({ tipo: 'rara', texto: `${r.producto} no tiene precio cargado.` });

    out.push({
      id_venta: String(v.id_venta), id_control: String(v.id_control),
      cliente: nombreClienteVisible(c) || String(v.nombre_cliente || v.id_control),
      sucursal: String(v.sucursal || ''), fecha, renglones,
      total: renglones.reduce((a, r) => a + r.importe, 0),
      confirmada, motivos,
      grupo: motivos.length ? 'dudosa' : confirmada ? 'correcta' : 'sin_confirmar',
      repetida: motivos.some((m) => m.tipo === 'repetida'),
      firma: firmaDe(v, claves),
    });
  }
  return out.sort((a, b) => a.fecha.localeCompare(b.fecha) || a.cliente.localeCompare(b.cliente) || a.sucursal.localeCompare(b.sucursal));
}
