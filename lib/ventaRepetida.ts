// ══ ¿Es la misma venta del día de al lado? ════════════════════════════════════════════
//
// Pedido de Marcos (31-dic-2026): si a un cliente se le cargan las mismas cantidades exactas
// que el día anterior o el siguiente, preguntar al cargar si es real, y poder eliminarla ahí
// en vez de encontrarla después entre las dudosas de Facturación.
//
// Solo la cuenta, sin leer ni escribir: la usan la pantalla de carga y el asistente.

const num = (v: any) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; };
const dia = (f: any) => String(f || '').split(/[T ]/)[0];

export function firmaDe(v: any, claves: string[]): string {
  return claves.filter((k) => num(v?.[k])).map((k) => `${k}:${num(v[k])}`).sort().join(',');
}

export function diaCorrido(fecha: string, dias: number): string {
  return new Date(Date.parse(`${dia(fecha)}T12:00:00Z`) + dias * 86400000).toISOString().slice(0, 10);
}

export interface Repetida { fecha: string; factura: string }

export function repetidaDeAlLado(
  linea: { id_control: any; sucursal: any; [k: string]: any }, fecha: string, ventas: any[], claves: string[],
): Repetida | null {
  const firma = firmaDe(linea, claves);
  if (!firma) return null;
  for (const d of [diaCorrido(fecha, -1), diaCorrido(fecha, 1)]) {
    const o = ventas.find((v) => dia(v.fecha) === d
      && String(v.id_control) === String(linea.id_control)
      && String(v.sucursal || '') === String(linea.sucursal || '')
      && firmaDe(v, claves) === firma);
    if (!o) continue;
    const exp = String(o.exportado || '').trim();
    return { fecha: d, factura: exp.toUpperCase() === 'PENDIENTE' ? '' : exp };
  }
  return null;
}

// "Tiene las mismas cantidades que la del 30/12, que ya está facturada (A-…)."
export function textoRepetida(r: Repetida): string {
  const [, m, d] = r.fecha.split('-');
  return `Son exactamente las mismas cantidades que las del ${d}/${m}${r.factura ? `, que ya está facturada (${r.factura})` : ''}.`;
}
