// ── De "120 lechugas" a una columna de la planilla ───────────────────────────────────
//
// Los pedidos llegan por WhatsApp escritos a mano: "50 ruculas", "70 crespas", "10
// albahacas". Esto convierte ese texto en la clave del artículo.
//
// ── Lo que NO resuelve, a propósito ──
//
// "lechuga" a secas. En la planilla hay dos: crespa y hoja de roble, con precios
// distintos, y elegir una es elegir el precio al que se factura. El texto no lo dice, así
// que acá no se inventa: devuelve las dos y decide quien tenga el dato —qué viene
// comprando ese cliente— o pregunta.
//
// Tampoco resuelve kilos ni cajones. El campo de la pantalla se carga en CAJONES y la hoja
// guarda KILOS: un cajón de rúcula son 5 kg. Un "10" suelto en un mensaje puede ser
// cualquiera de los dos y errarle es facturar cinco veces de menos. Se avisa y listo.

import type { Articulo } from './articulos';

const norm = (s: any) => String(s || '')
  .toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');

// "ruculas" -> "rucula". Solo la 's' final: en castellano alcanza para lo que se escribe acá.
const singular = (s: string) => (s.length > 3 && s.endsWith('s') ? s.slice(0, -1) : s);

// Cómo le dicen a cada artículo en los mensajes, además de su nombre en el catálogo.
const APODOS: Record<string, string[]> = {
  rucula: ['rucula', 'ruco'],
  lechuga_crespa: ['crespa', 'lechugacrespa', 'crespas'],
  hoja_roble: ['roble', 'hojaroble', 'hojaderoble', 'lechugaroble', 'lechugahojaderoble'],
  albahaca: ['albahaca', 'albaca', 'albahca'],
  ensalada_clasica: ['clasica', 'ensaladaclasica'],
  ensalada_rucula_parmesano: ['parmesano', 'ensaladaparmesano', 'ensaladarucula', 'ensaladaruculaparmesano', 'rucparm'],
};

// Las que son lechuga pero no dicen cuál.
const LECHUGA_SIN_VARIEDAD = ['lechuga', 'lechugas'];

export type ArticuloDeTexto =
  | { tipo: 'uno'; key: string }
  // Le cabe más de un artículo: el que llamó tiene que elegir.
  | { tipo: 'ambiguo'; keys: string[] }
  // Habla de kilos o de cajones. No se adivina cuál.
  | { tipo: 'por_peso'; texto: string }
  | { tipo: 'desconocido'; texto: string };

export function articuloDeTexto(texto: string, catalogo: Articulo[]): ArticuloDeTexto {
  const crudo = String(texto || '');
  if (/\b(kg|kgs|kilo|kilos|cajon|cajones|caja|cajas)\b/i.test(crudo.normalize('NFD').replace(/[\u0300-\u036f]/g, ''))) {
    return { tipo: 'por_peso', texto: crudo.trim() };
  }
  const n = singular(norm(crudo));
  if (!n) return { tipo: 'desconocido', texto: crudo.trim() };

  const porUnidad = catalogo.filter((a) => a.activo && a.unidad === 'unidad');
  const hay = (k: string) => porUnidad.some((a) => a.key === k);

  if (LECHUGA_SIN_VARIEDAD.map(singular).includes(n)) {
    const keys = ['lechuga_crespa', 'hoja_roble'].filter(hay);
    if (keys.length === 1) return { tipo: 'uno', key: keys[0] };
    if (keys.length > 1) return { tipo: 'ambiguo', keys };
  }

  // 1) El nombre exacto del catálogo: clave, label corto o label largo.
  const exacto = porUnidad.find((a) => [a.key, a.label, a.labelLargo]
    .some((x) => singular(norm(x)) === n));
  if (exacto) return { tipo: 'uno', key: exacto.key };

  // 2) Los apodos.
  for (const [key, apodos] of Object.entries(APODOS)) {
    if (!hay(key)) continue;
    if (apodos.map((x) => singular(norm(x))).includes(n)) return { tipo: 'uno', key };
  }

  // 3) Que el texto contenga el nombre del artículo, o al revés. Último recurso y solo con
  //    nombres de cuatro letras o más: con menos, cualquier cosa le cabe a cualquier cosa.
  const parecidos = porUnidad.filter((a) => [a.key, a.label, a.labelLargo]
    .map((x) => singular(norm(x))).filter((x) => x.length >= 4)
    .some((x) => x === n || x.includes(n) || n.includes(x)));
  const keys = [...new Set(parecidos.map((a) => a.key))];
  if (keys.length === 1) return { tipo: 'uno', key: keys[0] };
  if (keys.length > 1) return { tipo: 'ambiguo', keys };

  return { tipo: 'desconocido', texto: crudo.trim() };
}

export function etiquetaDe(key: string, catalogo: Articulo[]): string {
  return catalogo.find((a) => a.key === key)?.labelLargo || key;
}
