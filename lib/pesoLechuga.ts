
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

// ── Esto se aplica a la lechuga y a nada más ─────────────────────────────────────────
//
// Antes preguntaba `codigoCultivo(variedad) === 'R'` y salía sólo con rúcula. Pero
// `codigoCultivo` devuelve 'L' para TODO lo que no reconoce: la albahaca caía en lechuga
// y se la juzgaba contra 200–270 g por planta. Un paquete de albahaca pesa unos 30 g, así
// que daba "Lechuga chica: 30 g" en pantalla y mandaba el mail a todos. Lo marcó Marcelo
// el 18-dic-2026, cosechando el lote N1A-127 de albahaca.
//
// Ahora se pregunta al revés: juzga sólo lo que ES lechuga. Si mañana aparece un cultivo
// nuevo no va a avisar de más — no va a avisar nada, que es el error que se puede ver y
// no el que ensucia la casilla de cuatro personas.
//
// OJO al agregar una variedad de lechuga en la hoja Variedades: el nombre tiene que decir
// "lechuga" (como "Lechuga Crespa" y "Lechuga Hoja de Roble") o este control no corre.
function esLechuga(variedad: string): boolean {
  const v = String(variedad || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return v.includes('lechuga');
}

/** Devuelve si ese pesaje queda fuera de la banda. Null = está bien, o no aplica. */
export function pesoLechugaFueraDeRango(variedad: string, gramos: number): FueraDeRango {
  // En rúcula y en albahaca el paquete son muchas hojas y el peso no dice lo mismo.
  if (!esLechuga(variedad)) return null;
  const g = Number(gramos);
  // Sin pesaje no hay nada que juzgar. Y cero no es "pesó cero": es que no se cargó.
  if (!g || isNaN(g) || g <= 0) return null;
  if (g < PESO_LECHUGA_MIN_GR) return 'chica';
  if (g > PESO_LECHUGA_MAX_GR) return 'pasada';
  return null;
}
