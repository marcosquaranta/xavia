import { claveComprobante } from './comprobantes';

// ── Un pago no puede ser anterior a la factura que paga ──────────────────────────────
//
// Marcos, 24-dic-2026: "la primera factura de todas figura como cobrada antes de la fecha
// de su emisión".
//
// La orden de pago 2391 de Heroica decía FECHA: 29/10/2026 y pagaba una factura del 14/12.
// No la leyó mal nadie: el cliente la emitió así. La app verificaba que las facturas
// existieran, estuvieran abiertas y sumaran exacto, pero la fecha la creía sin mirarla.
//
// Cuando la fecha del aviso es imposible se usa el día en que llegó, que es el único dato
// de fecha que no escribió el cliente. Vale SOLO si el aviso nombra las facturas: si se
// dedujeron del importe, una fecha que no cierra quiere decir que la deducción está mal.

const dia = (f: any) => {
  const d = String(f || '').split(/[T ]/)[0];
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : '';
};

// La más nueva de las facturas nombradas. '' si no se conoce ninguna.
export function facturaMasNueva(numeros: string[], fechaDe: (clave: string) => any): string {
  return numeros.map((n) => dia(fechaDe(claveComprobante(n)))).filter(Boolean).sort().pop() || '';
}

export function fechaDelCobro(fechaAviso: any, llegada: any, masNueva: string): {
  fecha: string;
  // Qué decía el aviso, cuando no se usó. '' si se usó tal cual.
  descartada: string;
  // Ni la fecha del aviso ni la de llegada son posibles: lo tiene que mirar una persona.
  imposible: boolean;
} {
  const f = dia(fechaAviso), l = dia(llegada);
  if (!f || !masNueva || f >= masNueva) return { fecha: f || l, descartada: '', imposible: false };
  if (l && l >= masNueva) return { fecha: l, descartada: f, imposible: false };
  return { fecha: f, descartada: '', imposible: true };
}

export const enCorto = (f: string) => String(f || '').split('-').reverse().join('/');
