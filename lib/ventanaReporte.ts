// Desde cuándo cuenta el reporte diario de comprobantes (cron/cae-y-mail): desde donde
// terminó el anterior.
export const CLAVE_ULTIMO_REPORTE = 'ultimo_reporte_comprobantes';
const HORA = 3600000;

// Sin marca (la primera vez, o si alguien la borró) van las últimas 25 horas. Nunca más de
// diez días atrás: es lo que el barrido le pide a Xubio.
export function desdeElReporte(config: { clave: string; valor: any }[], ahora: Date): number {
  const t = Date.parse(String(config.find((c) => String(c.clave).trim() === CLAVE_ULTIMO_REPORTE)?.valor || ''));
  if (!Number.isFinite(t) || t > ahora.getTime()) return ahora.getTime() - 25 * HORA;
  return Math.max(t, ahora.getTime() - 240 * HORA);
}

// Una fecha sin hora cuenta hasta el final de ese día: repetirla es mejor que perderla.
export function salioDespues(fecha: any, desde: number): boolean {
  const s = String(fecha || '').trim().replace(' ', 'T');
  const t = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T23:59:59-03:00` : s);
  return Number.isFinite(t) && t >= desde;
}

// Los comprobantes que en esta ventana solo se volvieron a mandar. Tienen que coincidir número
// Y CAE: Xubio reutiliza el número de uno borrado (el 1119 fue de La Reina y después de La
// Gallega), y ese segundo es una emisión nueva.
export function reenviosDe(
  emitidas: { numero: string; cae?: string; fecha_emision: string }[], desde: number, clave: (x: any) => string,
): Set<string> {
  const antes = new Set<string>(), out = new Set<string>();
  for (const e of emitidas) {
    const n = clave(e.numero), cae = String(e.cae || '').trim();
    if (!n || !cae) continue;
    if (!salioDespues(e.fecha_emision, desde)) antes.add(`${n}|${cae}`);
    else if (antes.has(`${n}|${cae}`)) out.add(n);
  }
  return out;
}
