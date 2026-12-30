// ── Un pago que cubre solo una parte de una factura ───────────────────────────────────
//
// Heroica, 30-dic-2026: la orden de pago 1882 cancelaba la 959 y la 995 y dejaba $100.000 a
// cuenta de la 992, que vale $291.554. Un cobro solo sabía cerrar facturas enteras: con la
// 992 tildada se perdían $191.554, y sin tildar se le reclamaba entera.
//
// Va en la columna `parciales` del cobro: "A-00002-00000992:100000, …". La factura sigue
// abierta por el resto, y `comprobantes` queda para las que se pagaron enteras.

import { claveComprobante } from './comprobantes';

export interface PagoParcial { factura: string; importe: number }

export function leerParciales(v: any): PagoParcial[] {
  return String(v || '').split(',').map((x) => {
    const [factura, importe] = x.split(':');
    return { factura: String(factura || '').trim(), importe: Math.round(Number(importe) || 0) };
  }).filter((p) => claveComprobante(p.factura) && p.importe > 0);
}

export const escribirParciales = (ps: PagoParcial[]) => ps.map((p) => `${p.factura}:${Math.round(p.importe)}`).join(', ');
