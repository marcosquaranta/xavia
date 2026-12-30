// ── Cuánto hay que cobrar de una factura ya emitida ──────────────────────────────────
//
// Una factura emitida se corrige de tres formas y todas terminan cambiando lo que hay que
// cobrar, pero solo una de ellas cambiaba el número que mostraban las pantallas:
//
//  1. AJUSTE del lado de la app — la factura sigue diciendo lo que dice y la app reclama
//     otra cosa. Esto ya se aplicaba en todos lados (ver ajusteFactura.ts).
//
//  2. NOTA DE CRÉDITO en Xubio — la corrección de verdad, y desde hace poco la normal: al
//     corregir cantidades en el historial sale sola. Acá estaba el agujero. La NC baja la
//     deuda en Xubio, y el ajuste se revierte a propósito para no restar dos veces… pero
//     ninguna pantalla restaba la NC. Resultado: se corregía una factura, se emitía la NC,
//     y la lista de facturas del cliente seguía mostrando el importe original. El que la
//     corrigió lo único que veía era que no había pasado nada.
//
//  3. FACTURA EXTRA por la diferencia, cuando la corrección suma. Esa no toca a la factura
//     original: es un comprobante nuevo y aparece sola en la lista, como corresponde.
//
// Esto junta 1 y 2 en una sola respuesta, para que todas las pantallas que preguntan
// "cuánto vale esta factura" reciban lo mismo. Son siete lugares —la lista de facturas, el
// libro mayor, la pantalla de Cobranzas, los recordatorios, el saldado de antiguas, el
// asistente— y antes de esto cada uno sabía de los ajustes y ninguno de las notas.
//
// Por qué sale de la hoja de la app y no de los comprobantes de Xubio: la NC emitida hoy no
// está en la foto de Xubio hasta mañana a la mañana. Corregir una factura y tener que
// esperar al día siguiente para ver el efecto es la misma espera que esto viene a sacar.

import { claveComprobante } from './comprobantes';
import { type AjusteAplicado } from './ajusteFactura';
import { type NotaCreditoRegistrada } from './notaCredito';

export interface CorreccionFactura {
  // Lo que la app reclama en vez de lo emitido, cuando hay un ajuste a mano. Sin ajuste
  // queda undefined y manda el importe de Xubio menos lo acreditado.
  importeApp?: number;
  // Lo que se le acreditó al cliente con notas de crédito sobre ESTA factura.
  creditado: number;
  // Con `pago` no es una nota: es un pago a cuenta de esta factura (ver lib/pagosParciales.ts).
  notas: { numero: string; importe: number; fecha: string; pago?: boolean }[];
  motivo: string;
  fecha: string;
}

// ══ Cuánto acreditó de verdad una nota de crédito ════════════════════════════════════
//
// La app guardaba en `importe` la suma de cantidad × precio, que para un cliente A es el
// NETO: Xubio le agrega el IVA después. Y el importe de la FACTURA contra la que se resta
// sale de Xubio, que viene con IVA. Así que toda NC de cliente A restaba un 10,5% de menos,
// siempre, y la factura quedaba con un saldo que no existía.
//
// Se vio entero en La Reina (7-dic-2026): la NC A-00002-00000071 figuraba por $77.350 y en
// Xubio era $85.471,75. La factura A-00002-00001051 quedaba con "faltan $85.472" y la orden
// de pago del cliente descontaba exactamente eso. Se verificó en las diez notas de clientes
// A que había cargadas: la razón es 1,105 en todas. En las B la razón es 1, porque ahí el
// precio ya es final — por eso el error era invisible en la mitad de los casos.
//
// La verdad es la de Xubio: el total del comprobante, que es lo que el cliente descuenta.
// Tomándolo de ahí quedan bien las notas viejas sin tocar ninguna fila, y las nuevas quedan
// bien aunque la app guarde otra cosa. Para la nota emitida hoy, que todavía no entró a la
// foto de Xubio, manda lo que guardó la app — por eso además se guarda con IVA en origen
// (ver notaCredito.ts); esto es la red, no el único arreglo.
export function totalesDeNotasEnXubio(comprobantes: any[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const c of comprobantes || []) {
    if (Number(c?.tipo) !== 3) continue;
    const k = claveComprobante(c?.numeroDocumento ?? (c as any)?.numero);
    if (!k) continue;
    // Las NC vienen en negativo: lo que importa es cuánto se acreditó.
    const total = Math.abs(Math.round(Number(c?.importetotal ?? (c as any)?.importe) || 0));
    if (total > 0) out.set(k, total);
  }
  return out;
}

// Una nota atada a la factura de OTRO cliente no la baja. La 69 es de Ruggieri y quedó
// anotada contra la 1055, que es de La Gallega: le descontaba $17.094 a quien no era.
// Manda Xubio, que es quien dice a nombre de quién está cada comprobante.
export function notasDelMismoCliente(notas: NotaCreditoRegistrada[], comprobantes: any[]): NotaCreditoRegistrada[] {
  const clienteDe = new Map<string, string>();
  for (const c of comprobantes || []) {
    const cl = c?.cliente;
    const quien = String((typeof cl === 'string' ? cl : cl?.nombre || cl?.name) || '').trim().toLowerCase();
    const k = claveComprobante(c?.numeroDocumento ?? c?.numero);
    if (k && quien) clienteDe.set(`${Number(c?.tipo)}|${k}`, quien);
  }
  return (notas || []).map((n) => {
    const nota = clienteDe.get(`3|${claveComprobante(n?.numero_nc)}`);
    const factura = clienteDe.get(`1|${claveComprobante(n?.numero_factura)}`);
    return nota && factura && nota !== factura ? { ...n, numero_factura: '' } : n;
  });
}

// Las NC emitidas desde la app, agrupadas por la factura que acreditan.
//
// Solo las 'emitida': una anulada no acreditó nada, y restarla haría que la factura figure
// cobrada por una plata que el cliente nunca dejó de deber.
export function notasPorFactura(
  filas: NotaCreditoRegistrada[],
  // Claves de NC que el que llama YA está restando por su cuenta, porque le llegaron entre
  // los comprobantes de Xubio. Sin esto, la misma NC se restaría dos veces el día que entra
  // a la foto de Xubio: una por el comprobante y otra por el registro de la app. Las
  // pantallas que no miran las NC de Xubio no pasan nada y se restan todas.
  yaRestadas?: Set<string>,
): Map<string, NotaCreditoRegistrada[]> {
  // ── Una sola fila por número de nota ──────────────────────────────────────────────
  //
  // Un intento de emisión que falló después de que Xubio diera el número deja igual su fila
  // acá, y entonces el mismo número aparece dos o tres veces —pasó con la A-00002-00000073,
  // que está tres veces y con tres clientes distintos—. Una nota acredita UNA factura: sin
  // esto, la misma plata se restaba de dos o tres facturas a la vez.
  //
  // Gana la que tiene CAE: es la que ARCA autorizó. Entre las que no tienen, la primera.
  const porNumero = new Map<string, NotaCreditoRegistrada>();
  for (const f of filas || []) {
    const estado = String(f?.estado || '').trim();
    if (estado && estado !== 'emitida') continue;
    const num = claveComprobante(f?.numero_nc);
    if (!num) continue;
    const previa = porNumero.get(num);
    if (!previa || (!String(previa.cae || '').trim() && String(f?.cae || '').trim())) porNumero.set(num, f);
  }

  const out = new Map<string, NotaCreditoRegistrada[]>();
  for (const [num, f] of porNumero) {
    if (yaRestadas?.has(num)) continue;
    const k = claveComprobante(f?.numero_factura);
    if (!k) continue;
    const l = out.get(k) || [];
    l.push(f);
    out.set(k, l);
  }
  return out;
}

// Ajustes y notas en una sola respuesta por factura.
export function correccionesPorFactura(
  ajustes: Map<string, AjusteAplicado>,
  notas: NotaCreditoRegistrada[],
  yaRestadas?: Set<string>,
  // Lo que cada nota vale según Xubio, de `totalesDeNotasEnXubio`. Cuando está, manda:
  // es el número con IVA que el cliente descuenta de verdad. Ver el comentario de arriba.
  totalesXubio?: Map<string, number>,
): Map<string, CorreccionFactura> {
  const porNota = notasPorFactura(notas, yaRestadas);
  const out = new Map<string, CorreccionFactura>();

  for (const [k, a] of ajustes) {
    out.set(k, { importeApp: a.importeApp, creditado: 0, notas: [], motivo: a.motivo, fecha: a.fecha });
  }

  const valorDe = (n: NotaCreditoRegistrada): number => {
    const deXubio = totalesXubio?.get(claveComprobante(n?.numero_nc));
    if (deXubio) return deXubio;
    return Math.round(Number(n.importe)) || 0;
  };

  for (const [k, lista] of porNota) {
    const previa = out.get(k);
    const creditado = lista.reduce((s, n) => s + valorDe(n), 0);
    const detalle = lista.map((n) => ({
      numero: String(n.numero_nc || ''),
      importe: valorDe(n),
      fecha: String(n.fecha || '').split(/[T ]/)[0],
    }));
    // Ajuste Y nota sobre la misma factura no debería pasar: al emitir la NC el ajuste se
    // revierte. Si igual aparecen los dos, manda la NC —es la que de verdad movió plata en
    // Xubio— y el ajuste se descarta en vez de sumarse, que restaría dos veces lo mismo.
    //
    // Salvo que el ajuste sea POSTERIOR a la nota: ahí alguien miró la factura ya acreditada
    // y acordó otro importe con el cliente. `importeApp` es el importe final, así que no se
    // resta dos veces. (Poly, 23-dic-2026: $500 de diferencia después de la NC 21.)
    const ultimaNota = detalle.map((n) => n.fecha).sort().pop() || '';
    const ajustePosterior = previa?.importeApp !== undefined
      && String(previa.fecha || '').split(/[T ]/)[0] >= ultimaNota;
    out.set(k, {
      ...(ajustePosterior ? { importeApp: previa!.importeApp } : {}),
      creditado,
      notas: detalle,
      motivo: previa?.motivo || '',
      fecha: detalle[detalle.length - 1]?.fecha || previa?.fecha || '',
    });
  }

  return out;
}

// Lo que hay que cobrar de una factura, dado lo que dice el comprobante.
//
// Nunca baja de cero: una NC por más que la factura dejaría a la factura "cobrando" en
// negativo y tapando otras facturas abiertas al repartir los cobros.
export function importeAReclamar(importeXubio: number, c?: CorreccionFactura): number {
  if (!c) return importeXubio;
  if (c.importeApp !== undefined) return c.importeApp;
  return Math.max(0, Math.round(importeXubio) - c.creditado);
}

// Si esta factura está corregida, y cómo. Para poder decirlo en pantalla: un importe que no
// coincide con el comprobante y no explica por qué manda a buscar un error que no existe.
export function explicarCorreccion(importeXubio: number, c?: CorreccionFactura): string {
  if (!c) return '';
  if (c.importeApp !== undefined) {
    const nc = c.notas.length ? `, menos $${c.creditado.toLocaleString('es-AR')} de ${c.notas.map((n) => n.numero).join(', ')}` : '';
    return `Corregida en la app: el comprobante dice $${Math.round(importeXubio).toLocaleString('es-AR')}${nc}`
      + `${c.motivo ? ` — ${c.motivo}` : ''}. En Xubio sigue como está.`;
  }
  const pagos = c.notas.filter((n) => n.pago);
  if (pagos.length) {
    const pagado = pagos.reduce((s, n) => s + n.importe, 0);
    return `Pagó $${pagado.toLocaleString('es-AR')} a cuenta (${pagos.map((n) => n.numero).join(', ')})`
      + `${c.creditado > pagado ? ` y se le acreditaron $${(c.creditado - pagado).toLocaleString('es-AR')} con notas de crédito` : ''}`
      + `. El comprobante dice $${Math.round(importeXubio).toLocaleString('es-AR')}.`;
  }
  if (c.creditado > 0) {
    const nums = c.notas.map((n) => n.numero).filter(Boolean).join(', ');
    return `Se le acreditaron $${c.creditado.toLocaleString('es-AR')} con ${c.notas.length === 1 ? 'la nota de crédito' : 'las notas de crédito'} `
      + `${nums || '(sin número)'}. El comprobante original sigue diciendo $${Math.round(importeXubio).toLocaleString('es-AR')}.`;
  }
  return '';
}

// ── Cómo se llega de lo que dice la factura a lo que hay que pagar ───────────────────
//
// Marcos, 23-dic-2026: "que en el resumen de cuenta y de factura pendientes de pago quede
// claro cuando hay NC y como restan". Los renglones salen de acá para la pantalla y para el
// mail del cliente: factura entera, cada nota restando con su número, y si queda algo que
// no es de una nota, el ajuste. La suma da siempre `importe`.
export interface RestaFactura { tipo: 'nota' | 'pago' | 'ajuste'; numero: string; fecha: string; importe: number }

export function restasDeFactura(f: {
  importe: number; importeFactura?: number;
  notasCredito?: { numero: string; importe: number; fecha: string; pago?: boolean }[];
}): { bruto: number; restas: RestaFactura[] } {
  const aPagar = Math.round(f.importe);
  const bruto = Math.round(f.importeFactura ?? f.importe);
  const restas: RestaFactura[] = (f.notasCredito || [])
    .filter((n) => n.importe > 0)
    .map((n) => ({ tipo: n.pago ? 'pago' as const : 'nota' as const, numero: n.numero, fecha: n.fecha, importe: Math.round(n.importe) }));
  const resto = bruto - restas.reduce((a, r) => a + r.importe, 0) - aPagar;
  // Menos de un par de pesos es redondeo de centavos, no un ajuste.
  if (Math.abs(resto) > 2) restas.push({ tipo: 'ajuste', numero: '', fecha: '', importe: resto });
  return { bruto, restas };
}

// ── Las facturas que una nota de crédito dejó en cero ────────────────────────────────
//
// No se reclaman, y por eso no salían en el mail. Pero con ellas desaparecía también la nota:
// el 28-dic-2026 Refinería contestó "falta incluir la NC 83", que ya estaba descontada en dos
// facturas que quedaron en cero. Van aparte y sin sumar, para que el cliente encuentre todas
// las notas que tiene en la mano.
//
// Solo las recientes, o las que comparten nota con una factura que sí se reclama: si no, cada
// lunes saldría la historia entera.
export const DIAS_CANCELADAS = 30;

type NotaDeFactura = { numero: string; importe: number; fecha: string };
export interface FacturaCancelada { numero: string; fecha: string; importeFactura: number; notasCredito: NotaDeFactura[] }

export function canceladasPorNotas(
  facturas: { numero: string; fecha: string; importe: number; importeFactura?: number; notasCredito?: NotaDeFactura[] }[],
  listadas: { notasCredito?: NotaDeFactura[] }[],
  hoy: string,
): FacturaCancelada[] {
  const limite = new Date(Date.parse(`${hoy}T12:00:00Z`) - DIAS_CANCELADAS * 86400000).toISOString().slice(0, 10);
  const compartidas = new Set(listadas.flatMap((f) => (f.notasCredito || []).map((n) => n.numero)));
  return facturas
    .map((f) => ({
      numero: f.numero, fecha: f.fecha, importe: f.importe, importeFactura: Number(f.importeFactura) || 0,
      notasCredito: (f.notasCredito || []).filter((n) => n.importe > 0),
    }))
    .filter((f) => f.numero && !(f.importe > 0) && f.importeFactura > 0
      && f.notasCredito.some((n) => n.fecha >= limite || compartidas.has(n.numero)))
    .sort((a, b) => a.fecha.localeCompare(b.fecha))
    .map(({ importe, ...f }) => f);
}
