import { codigoCultivo } from './lotes';

// ── La banda de peso de la lechuga ───────────────────────────────────────────────────
//
// El pesaje testigo de una cosecha de lechuga es el peso de una planta en gramos (en lechuga
// un paquete ES una planta). Marcos fijó la banda: por debajo de 200 g la planta salió chica
// —se cosechó antes de tiempo o el ciclo vino mal— y por encima de 270 g salió pasada, que
// además es la que el cliente rechaza.
//
// Esto vive separado del mail (lib/avisoPesoLechuga.ts) a propósito: la pantalla de cosecha
// muestra el mismo control mientras se carga, y es un componente de cliente — si importara
// el módulo del aviso se traería Sheets y googleapis al navegador. Acá no hay nada más que
// los dos números y la comparación, así que lo pueden usar los dos lados y la app nunca
// avisa de algo distinto de lo que mostró al cargar.
export const PESO_LECHUGA_MIN_GR = 200;
export const PESO_LECHUGA_MAX_GR = 270;

export type FueraDeRango = 'chica' | 'pasada' | null;

/** Devuelve si ese pesaje queda fuera de la banda. Null = está bien, o no aplica. */
export function pesoLechugaFueraDeRango(variedad: string, gramos: number): FueraDeRango {
  // Sólo lechuga: en rúcula el paquete son muchas hojas y el peso no dice lo mismo.
  if (codigoCultivo(String(variedad || '')) === 'R') return null;
  const g = Number(gramos);
  // Sin pesaje no hay nada que juzgar. Y cero no es "pesó cero": es que no se cargó.
  if (!g || isNaN(g) || g <= 0) return null;
  if (g < PESO_LECHUGA_MIN_GR) return 'chica';
  if (g > PESO_LECHUGA_MAX_GR) return 'pasada';
  return null;
}
