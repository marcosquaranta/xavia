// ── El cliente retuvo y el aviso no lo dice ──────────────────────────────────────────
//
// 30-dic-2026: entraron $1.489.162,50 de NAF. El comprobante del banco no nombra facturas ni
// retención, y ninguna combinación de facturas suma eso. Era la 1070 ($1.516.612,50) menos el
// 2% de su neto. Marcos: "que intente cerrarlo solo".
//
// Es la misma identidad aritmética de lib/imputacionExacta.ts con la retención adentro, y
// tiene la misma regla: si hay más de una forma de llegar al importe, no se elige.
//
// Contrastado con los cobros ya cargados de NAF, La Reina y La Gallega: el 2% va sobre el
// NETO de las facturas (sin IVA), y en varios pagos menos $4.480, que es el 2% del mínimo no
// sujeto a retención. Los clientes que retienen además otra cosa no dan con esta cuenta y
// siguen yendo a la bandeja.
import type { FacturaAbierta } from './imputacionExacta';

export const DESCUENTO_POR_MINIMO = 4480;
// Con más facturas abiertas hay tantas combinaciones que alguna puede dar por casualidad.
export const MAX_ABIERTAS_CON_RETENCION = 12;
const TOLERANCIA = 1.5;

// La retención que explica la diferencia entre lo facturado y lo que entró. null = ninguna.
export function retencionQueCierra(sumaFacturas: number, importe: number, pct: number, factorIva: number): number | null {
  if (!(sumaFacturas > 0) || !(importe > 0) || !(pct > 0)) return null;
  const plena = (sumaFacturas / factorIva) * (pct / 100);
  for (const ret of [plena, plena - DESCUENTO_POR_MINIMO]) {
    if (ret > 0 && Math.abs(sumaFacturas - ret - importe) <= TOLERANCIA) return Math.round(ret);
  }
  return null;
}

export interface OpcionConRetencion { numeros: string[]; suma: number; retencion: number }

export function imputacionConRetencion(
  abiertas: FacturaAbierta[], importe: number, pct: number, factorIva: number,
): OpcionConRetencion[] {
  const fs = (abiertas || []).filter((f) => f.numero && f.importe > 0)
    .sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)));
  if (!(pct > 0) || !fs.length || fs.length > MAX_ABIERTAS_CON_RETENCION) return [];
  const out: OpcionConRetencion[] = [];
  for (let m = 1; m < 1 << fs.length; m++) {
    const elegidas = fs.filter((_, i) => m & (1 << i));
    const suma = elegidas.reduce((a, f) => a + f.importe, 0);
    const retencion = retencionQueCierra(suma, importe, pct, factorIva);
    if (retencion !== null) out.push({ numeros: elegidas.map((f) => f.numero), suma, retencion });
  }
  return out;
}
