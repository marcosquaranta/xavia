// ── Cuando lo que baja es el PRECIO de un artículo ───────────────────────────────────
//
// Pedido de Marcos (1-dic-2026): poder cobrar menos por algunos artículos de una factura
// ya emitida, y que la nota de crédito salga por esa diferencia.
//
// No es el prorrateo de lib/ncPorImporte.ts. Ahí se acuerda un descuento sobre el total y
// la NC toca todos los renglones; acá bajó el precio de la rúcula y el resto se cobra como
// estaba, así que la NC tiene que llevar SOLO esa línea. Si se prorrateara, el total daría
// igual pero el comprobante diría que se acreditó un poco de cada artículo, que no es lo
// que pasó — y es lo que el cliente va a leer cuando controle la nota contra su factura.
//
// El precio de la NC es la DIFERENCIA por unidad. Las cantidades no se tocan: se entregó
// lo que dice la factura; lo que cambió es cuánto vale.

import type { LineaFactura, LineaCredito, ResultadoCredito } from './ncPorImporte';
import { totalDe } from './ncPorImporte';

export interface PrecioNuevo {
  key: string;
  sucursal?: string;
  precio: number;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

// Una línea de la factura queda identificada por artículo Y sucursal: el precio sale de
// (cliente, sucursal, artículo), así que el mismo producto puede estar facturado a dos
// precios distintos en la misma factura.
export const claveLineaPrecio = (key: string, sucursal?: string) => `${key}||${String(sucursal || '')}`;

// `factor` es el IVA de las facturas A. Los precios de `lineas` vienen como viajaron al
// facturar —con IVA incluido para las A— y los que se escriben en pantalla van SIN IVA,
// que es como se habla de un precio (pedido de Marcos, 1-dic-2026). La conversión se hace
// acá, en un solo lugar, para que la previa y la emisión no puedan discrepar.
export function lineasPorPrecio(lineas: LineaFactura[], nuevos: PrecioNuevo[], factor = 1): ResultadoCredito {
  const f = Number(factor) > 0 ? Number(factor) : 1;
  const validas = (lineas || []).filter((l) => (Number(l.cantidad) || 0) > 0 && (Number(l.precio) || 0) > 0);
  if (!validas.length) {
    return { ok: false, error: 'La factura no tiene líneas con cantidad y precio.', lineas: [], importe: 0, porcentaje: 0 };
  }
  const total = totalDe(validas);

  const pedidos = new Map<string, number>();
  for (const n of nuevos || []) {
    const p = Number(n?.precio);
    if (!n?.key || !Number.isFinite(p) || p < 0) continue;
    pedidos.set(claveLineaPrecio(n.key, n.sucursal), r2(p * f));
  }
  if (!pedidos.size) {
    return { ok: false, error: 'No pusiste ningún precio nuevo.', lineas: [], importe: 0, porcentaje: 0 };
  }

  const out: LineaCredito[] = [];
  for (const l of validas) {
    const nuevo = pedidos.get(claveLineaPrecio(l.key, l.sucursal));
    if (nuevo === undefined) continue;
    const viejo = r2(Number(l.precio) || 0);

    // Subir el precio no es una nota de crédito: sería cobrarle más, y eso va por otra
    // factura. Se corta en vez de ignorarlo en silencio, porque quien escribió ese número
    // espera que pase algo, y lo que pasaría es nada.
    if (nuevo > viejo + 0.004) {
      return {
        ok: false, lineas: [], importe: 0, porcentaje: 0,
        error: `El precio nuevo de ${l.key}${l.sucursal ? ` (${l.sucursal})` : ''} es MAYOR que el facturado `
          + `($${r2(viejo / f).toLocaleString('es-AR')} sin IVA). Una nota de crédito solo puede bajar lo que se cobra; `
          + 'si hay que cobrar más, va otra factura.',
      };
    }

    const diff = r2(viejo - nuevo);
    if (diff <= 0) continue;  // lo dejó igual: de esa línea no hay nada que acreditar
    const cantidad = Number(l.cantidad) || 0;
    out.push({ id_venta: l.id_venta, key: l.key, sucursal: l.sucursal, cantidad, precio: diff, importe: r2(cantidad * diff) });
  }

  const conImporte = out.filter((l) => l.importe > 0);
  if (!conImporte.length) {
    return { ok: false, error: 'Ningún precio bajó, así que no hay nada que acreditar.', lineas: [], importe: 0, porcentaje: 0 };
  }
  const importe = r2(conImporte.reduce((a, l) => a + l.importe, 0));
  return { ok: true, lineas: conImporte, importe, porcentaje: Math.round((importe / total) * 1000) / 10 };
}

// Las líneas de la factura agrupadas como se miran en pantalla: un renglón por artículo y
// sucursal, con la cantidad sumada y el precio con el que se facturó. Sale de acá y no del
// navegador para que lo que se ve y lo que se emite salgan del mismo lugar.
export interface RenglonPrecio {
  key: string;
  sucursal: string;
  cantidad: number;
  precio: number;
  importe: number;
}

// El precio sale SIN IVA, que es como se habla de un precio y como se escribe el nuevo.
// Para las A `factor` es 1.105: con lo que viajó a Xubio ya adentro, habría que leer
// "$1.326" donde todos dicen "$1.200".
export function renglonesDeFactura(lineas: LineaFactura[], factor = 1): RenglonPrecio[] {
  const f = Number(factor) > 0 ? Number(factor) : 1;
  const mapa = new Map<string, RenglonPrecio>();
  for (const l of lineas || []) {
    const cantidad = Number(l.cantidad) || 0;
    const precio = r2((Number(l.precio) || 0) / f);
    if (cantidad <= 0 || precio <= 0) continue;
    const k = claveLineaPrecio(l.key, l.sucursal);
    const ya = mapa.get(k);
    if (ya) { ya.cantidad += cantidad; ya.importe = r2(ya.cantidad * ya.precio); }
    else mapa.set(k, { key: l.key, sucursal: String(l.sucursal || ''), cantidad, precio, importe: r2(cantidad * precio) });
  }
  return [...mapa.values()].sort((a, b) => a.sucursal.localeCompare(b.sucursal) || a.key.localeCompare(b.key));
}
