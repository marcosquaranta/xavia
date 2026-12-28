// ── Notas de crédito que no dicen a qué factura van ──────────────────────────────────
//
// Cuando la nota se emite desde la app queda escrito contra qué factura es, y todas las
// pantallas la restan de ahí (ver correccionesFactura.ts). El problema son las otras: las
// que alguien emitió directo en Xubio. Xubio no devuelve a qué comprobante se asocia una
// nota —se verificó contra su OpenAPI—, así que del lado de la app esa nota no existe para
// ninguna factura: el cliente la descuenta del pago y la factura sigue figurando entera.
//
// Es el caso que trababa la imputación: el aviso de pago viene por menos, no cierra con
// ninguna combinación, y la diferencia es una nota que está emitida hace una semana.
//
// Acá se detectan, y desde la bandeja se las asigna de a una. Asignarla no toca Xubio:
// escribe en la hoja de la app el vínculo que Xubio no guarda, que es justamente el dato
// que falta.

import { claveComprobante } from './comprobantes';
import { type NotaCreditoRegistrada } from './notaCredito';
import { notasPorFactura } from './correccionesFactura';

export interface NotaSinAsignar {
  numero: string;
  fecha: string;
  // Positivo: cuánto se le acreditó al cliente. En los comprobantes viene en negativo.
  importe: number;
}

// Las notas que la app YA sabe de qué factura son. Una fila sin `numero_factura` no cuenta:
// está registrada pero no dice lo único que hace falta saber.
export function notasYaAsignadas(notas: NotaCreditoRegistrada[]): Set<string> {
  const out = new Set<string>();
  for (const n of notas || []) {
    const estado = String(n?.estado || '').trim();
    if (estado && estado !== 'emitida') continue;
    if (!claveComprobante(n?.numero_factura)) continue;
    const k = claveComprobante(n?.numero_nc);
    if (k) out.add(k);
  }
  return out;
}

// Las notas de crédito de ESTE cliente que están en Xubio y no tienen factura asignada.
// `comprobantesDelCliente` ya viene filtrado por cliente: quién es cada comprobante se
// resuelve distinto en cada pantalla y no se puede decidir acá.
export function notasSinFactura(
  comprobantesDelCliente: any[],
  notas: NotaCreditoRegistrada[],
): NotaSinAsignar[] {
  const asignadas = notasYaAsignadas(notas);
  const out: NotaSinAsignar[] = [];
  const vistas = new Set<string>();
  for (const c of comprobantesDelCliente || []) {
    if (Number(c?.tipo) !== 3) continue;
    const numero = String(c?.numeroDocumento || '').trim();
    const k = claveComprobante(numero);
    if (!k || asignadas.has(k) || vistas.has(k)) continue;
    vistas.add(k);
    const importe = Math.abs(Math.round(Number(c?.importetotal) || 0));
    if (!importe) continue;
    out.push({ numero, fecha: String(c?.fecha || '').split(/[T ]/)[0], importe });
  }
  // La más nueva primero: es la que con más probabilidad está descontando el pago de hoy.
  return out.sort((a, b) => b.fecha.localeCompare(a.fecha));
}

// ── Todas las notas del cliente, y a qué factura están atadas hoy ────────────────────
//
// No alcanza con las que no dicen nada. El caso de La Reina (7-dic-2026): la nota
// A-00002-00000071 estaba bien asignada a la factura A-00002-00001054, y el cliente la
// descontó del pago de la A-00002-00001051. Las dos cosas son razonables —una nota baja lo
// que el cliente debe, y el cliente la descuenta de donde quiere— pero mientras la app la
// tenga contra la 1054, imputar la 1051 no cierra nunca.
//
// Entonces en pantalla van las dos: las que no están asignadas, para asignarlas, y las que
// están en OTRA factura, para poder moverlas. Moverla no cambia cuánto debe el cliente en
// total: cambia de cuál de sus facturas se descuenta.
export interface NotaDelCliente extends NotaSinAsignar {
  // La factura a la que está atada hoy. Vacío = ninguna.
  factura: string;
}

export function notasDelCliente(
  comprobantesDelCliente: any[],
  notas: NotaCreditoRegistrada[],
): NotaDelCliente[] {
  // La factura de cada nota, una sola por número: una fila repetida de un intento fallido
  // no puede hacer que la misma nota aparezca dos veces (ver correccionesFactura.ts).
  const factura = new Map<string, string>();
  for (const n of notas || []) {
    const estado = String(n?.estado || '').trim();
    if (estado && estado !== 'emitida') continue;
    const k = claveComprobante(n?.numero_nc);
    const f = String(n?.numero_factura || '').trim();
    if (!k || !f) continue;
    if (!factura.has(k) || String(n?.cae || '').trim()) factura.set(k, f);
  }

  const out: NotaDelCliente[] = [];
  const vistas = new Set<string>();
  for (const c of comprobantesDelCliente || []) {
    if (Number(c?.tipo) !== 3) continue;
    const numero = String(c?.numeroDocumento || '').trim();
    const k = claveComprobante(numero);
    if (!k || vistas.has(k)) continue;
    vistas.add(k);
    const importe = Math.abs(Math.round(Number(c?.importetotal) || 0));
    if (!importe) continue;
    out.push({
      numero, importe,
      fecha: String(c?.fecha || '').split(/[T ]/)[0],
      factura: factura.get(k) || '',
    });
  }
  return out.sort((a, b) => b.fecha.localeCompare(a.fecha));
}

// ── Las notas que cuentan en la cuenta corriente ─────────────────────────────────────
//
// Las de Xubio, en POSITIVO (allá vienen negativas, y restarlas así las sumaba), más las
// que la app emitió hoy y todavía no entraron a la foto de Xubio.
export interface NotaDeLaCuenta {
  numero: string;
  fecha: string;
  importe: number;
  factura: string;
  // Lo que dice una fila anulada en la app cuya nota sigue viva en Xubio.
  sugerida?: string;
  excluido?: boolean;
  motivoExcluido?: string;
}

export function notasDeLaCuenta(comprobantesDelCliente: any[], notas: NotaCreditoRegistrada[]): NotaDeLaCuenta[] {
  // `notasPorFactura` ya resuelve las filas repetidas y las anuladas.
  const facturaDe = new Map<string, NotaCreditoRegistrada>();
  for (const filas of notasPorFactura(notas).values()) {
    for (const n of filas) facturaDe.set(claveComprobante(n.numero_nc), n);
  }
  const filaDe = new Map((notas || []).map((n) => [claveComprobante(n?.numero_nc), n]));
  const out: NotaDeLaCuenta[] = [];
  const vistas = new Set<string>();
  const facturas = new Set<string>();
  for (const c of comprobantesDelCliente || []) {
    const numero = String(c?.numeroDocumento || '').trim();
    const k = claveComprobante(numero);
    if (Number(c?.tipo) === 1) { facturas.add(k); continue; }
    if (Number(c?.tipo) !== 3 || !k || vistas.has(k)) continue;
    vistas.add(k);
    out.push({
      numero, importe: Math.abs(Math.round(Number(c?.importetotal) || 0)),
      fecha: String(c?.fecha || '').split(/[T ]/)[0],
      factura: String(facturaDe.get(k)?.numero_factura || ''),
      sugerida: String(filaDe.get(k)?.numero_factura || ''),
      excluido: !!c?.excluido, motivoExcluido: String(c?.motivoExcluido || ''),
    });
  }
  for (const [k, n] of facturaDe) {
    if (vistas.has(k) || !facturas.has(claveComprobante(n.numero_factura))) continue;
    out.push({
      numero: String(n.numero_nc), importe: Math.abs(Math.round(Number(n.importe) || 0)),
      fecha: String(n.fecha || '').split(/[T ]/)[0], factura: String(n.numero_factura),
    });
  }
  return out;
}
