// ── El precio con el que se facturó DE VERDAD ────────────────────────────────────────
//
// Lo que estaba mal (Marcos, 1-dic-2026): al armar una nota de crédito, el precio de cada
// renglón salía del catálogo de Precios, que tiene UN precio por cliente y sucursal — el
// de hoy. Las cuatro o cinco facturas de Rosental de un mismo mes aparecían todas al mismo
// precio, cuando en la realidad salieron a precios distintos.
//
// El catálogo no guarda historia, así que la respuesta no está en la planilla: está en la
// factura, que es un comprobante fiscal y dice exactamente lo que se cobró. Eso es lo que
// se lee acá.
//
// ── Cómo se vuelve de un renglón de Xubio a un artículo nuestro ──
//
// El renglón trae el nombre del producto de Xubio (RUCULA_HIDROPONICA y compañía), que es
// el mismo que mandamos al facturar, y una descripción que arranca por la sucursal cuando
// la venta tenía una. Con eso alcanza para volver a (artículo, sucursal).
//
// Cuando algo no se puede atar —un renglón cargado a mano en Xubio, un producto renombrado—
// esa línea queda sin precio real y el que la pide decide qué hacer. Nunca se inventa: un
// precio adivinado acá termina en una nota de crédito por el importe equivocado.

import { PRODUCTO_XUBIO } from './articulos';
import { leerComprobante, getComprobantes } from './xubio';
import { claveComprobante } from './comprobantes';
import { fechaArgentinaHoy } from './ocupacion';

const num = (v: any) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

// Nombre del producto en Xubio → clave nuestra.
const KEY_DE_XUBIO: Record<string, string> = Object.fromEntries(
  Object.entries(PRODUCTO_XUBIO).filter(([, x]) => x).map(([key, x]) => [String(x).trim().toUpperCase(), key]),
);

export interface PrecioFacturado {
  key: string;
  sucursal: string;
  precio: number;      // tal cual viajó en el renglón: con IVA incluido para las A
  cantidad: number;
}

// La sucursal que lleva la descripción del renglón. Se arma como `${sucursal} ${dd/mm} — ${producto}`
// (ver lib/facturacionEmitir.ts), así que la sucursal es lo que está antes del guión, sin
// la fecha si la hubiera.
export function sucursalDeDescripcion(desc: any): string {
  const t = String(desc || '');
  const i = t.indexOf('—');
  if (i < 0) return '';
  return t.slice(0, i).replace(/\s+\d{1,2}\/\d{1,2}\s*$/, '').trim();
}

export function preciosDeBean(bean: any): PrecioFacturado[] {
  const items = bean?.transaccionProductoItems;
  if (!Array.isArray(items)) return [];
  const out: PrecioFacturado[] = [];
  for (const it of items) {
    const nombre = String(it?.producto?.nombre || it?.producto?.codigo || '').trim().toUpperCase();
    const key = KEY_DE_XUBIO[nombre];
    if (!key) continue;
    // `precio` es el unitario del renglón. Se factura poniendo el mismo número en `precio` y
    // en `precioconivaincluido`, así que cualquiera de los dos sirve; se prefiere `precio`.
    const precio = num(it?.precio) || num(it?.precioconivaincluido);
    const cantidad = num(it?.cantidad);
    if (!(precio > 0) || !(cantidad > 0)) continue;
    out.push({ key, sucursal: sucursalDeDescripcion(it?.descripcion), precio, cantidad });
  }
  return out;
}

export interface PreciosReales {
  // (key||sucursal) → precio, y también key solo cuando ese artículo tiene un único precio
  // en la factura. Lo segundo es lo que salva el caso normal: la descripción de un renglón
  // viejo puede no traer la sucursal, y el artículo igual tiene un solo precio.
  porClave: Map<string, number>;
  porKey: Map<string, number>;
  // Para poder decir en pantalla de dónde salieron los precios.
  ok: boolean;
  error?: string;
}

const VACIO = (error: string): PreciosReales => ({ porClave: new Map(), porKey: new Map(), ok: false, error });

export function indexar(lineas: PrecioFacturado[]): PreciosReales {
  const porClave = new Map<string, number>();
  const porKeyTodos = new Map<string, Set<number>>();
  for (const l of lineas) {
    porClave.set(`${l.key}||${l.sucursal}`, l.precio);
    const s = porKeyTodos.get(l.key) || new Set<number>();
    s.add(l.precio);
    porKeyTodos.set(l.key, s);
  }
  const porKey = new Map<string, number>();
  for (const [key, precios] of porKeyTodos) {
    // Con dos precios distintos para el mismo artículo no se elige uno: hay que mirar la
    // sucursal, y si por la sucursal tampoco se ata, esa línea se queda sin precio real.
    if (precios.size === 1) porKey.set(key, [...precios][0]);
  }
  return { porClave, porKey, ok: true };
}

// Los precios de una factura, buscándola por número. `dias` acota para atrás: Xubio se
// consulta por rango de fechas.
export async function preciosDeFactura(numero: string, dias = 120): Promise<PreciosReales> {
  const n = String(numero || '').trim();
  if (!n) return VACIO('Falta el número de factura.');
  try {
    const hoy = fechaArgentinaHoy();
    const desde = new Date(Date.parse(`${hoy}T12:00:00Z`) - dias * 86400000).toISOString().slice(0, 10);
    const comps = await getComprobantes(desde, hoy);
    const comp = (comps || []).find((c: any) => claveComprobante(c?.numeroDocumento) === claveComprobante(n));
    if (!comp?.transaccionid) {
      return VACIO(`No se encontró ${n} en Xubio en los últimos ${dias} días, así que no se pudo leer con qué precio salió.`);
    }
    const bean = await leerComprobante(Number(comp.transaccionid));
    if (!bean) return VACIO(`No se pudo leer ${n} en Xubio.`);
    const lineas = preciosDeBean(bean);
    if (!lineas.length) {
      // Qué trae el comprobante, dicho con nombres: sin esto, "no se pudo atar" no deja
      // nada para hacer. Si los nombres no son los nuestros, hay un producto renombrado en
      // Xubio; si la lista sale vacía, el renglón viene en otra parte del comprobante.
      const items = Array.isArray(bean?.transaccionProductoItems) ? bean.transaccionProductoItems : [];
      const vistos = items.map((it: any) => String(it?.producto?.nombre || it?.producto?.codigo || '?')).filter(Boolean);
      const claves = Object.keys(bean || {}).filter((k) => /item/i.test(k));
      return VACIO(
        `La factura ${n} no tiene renglones que se puedan atar a un artículo nuestro`
        + (vistos.length ? `: los productos dicen ${[...new Set(vistos)].join(', ')}` : '')
        + (!items.length ? ` (el comprobante no trajo renglones${claves.length ? `; trae ${claves.join(', ')}` : ''})` : '')
        + '.',
      );
    }
    return indexar(lineas);
  } catch (e: any) {
    return VACIO(e?.message || 'No se pudo leer la factura en Xubio.');
  }
}
