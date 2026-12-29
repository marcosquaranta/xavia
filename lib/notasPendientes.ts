// ── Notas de crédito que esperan el OK de administración ─────────────────────────────
//
// Por qué existe. Hasta el 14-dic-2026 una nota de crédito le llegaba al cliente sin que
// nadie la mirara, por dos caminos distintos:
//
//  1. El repartidor confirmaba que dejó menos de lo facturado y la app emitía la nota sola.
//  2. Alguien emitía una nota DIRECTO EN XUBIO y el barrido de CAE la encontraba sin enviar
//     y se la mandaba al cliente.
//
// Ese día Compras de DAVID ROSENTAL escribió por WhatsApp: "notamos que se están mandando
// notas de créditos de facturas que ya están pagas al correo de pagos — por favor no enviar
// notas de créditos que no se solicitan". Las dos que recibieron (A-00002-00000075 y 76)
// son del camino 2: la app no las emitió, las encontró y las mandó.
//
// Por eso la compuerta está acá y no en un solo camino: lo que el cliente ve es el MAIL, y
// al mail se llega por los dos lados. Ahora ninguno manda nada solo. Se anota el pedido, se
// avisa, y hasta que un administrador no aprieta el botón no se emite el CAE ni sale el
// correo.
//
// Lo que la compuerta NO hace: no frena una nota que un humano emite a propósito desde el
// historial o desde el asistente. Ahí ya hay alguien decidiendo, que es justo lo que esto
// viene a conseguir en los otros dos casos.

import { readSheet, appendRowObj, asegurarHoja, updateRow, batchUpdateRows } from './sheets';

export const HOJA_PENDIENTES = 'NotasPendientes';

// La app no corre en otro lado. Hardcodeado como en el resto de los avisos.
export const BASE_APP = 'https://xavia-self.vercel.app';

export const HEADERS_PENDIENTES = [
  'id', 'tipo', 'numero_nc', 'numero_factura', 'id_control', 'cliente', 'importe',
  'detalle', 'transaccionid', 'payload', 'mails', 'estado', 'motivo',
  'pedido_por', 'fecha_pedido', 'resuelto_por', 'fecha_resuelto', 'resultado',
];

// `emitir`: todavía no existe en Xubio. Aprobarla la emite, le pide el CAE y la manda.
// `enviar`: ya existe en Xubio (la emitió una persona allá). Aprobarla le pide el CAE si le
//           falta y la manda. Nunca se emite nada nuevo.
// `factura_extra`: el reparto dejó más de lo facturado. Aprobarla emite otra factura por la
//           diferencia.
export type TipoPendiente = 'emitir' | 'enviar' | 'factura_extra';

export interface NotaPendiente {
  id: string;
  tipo: TipoPendiente;
  numero_nc: string;
  numero_factura: string;
  id_control: string;
  cliente: string;
  importe: number | string;
  detalle: string;
  transaccionid: number | string;
  // JSON con lo que hace falta para emitirla cuando llegue el OK. Para `emitir`, las bajas
  // y las líneas del reparto. Se guarda crudo: reconstruirlo después sería adivinar.
  payload: string;
  mails: string;
  estado: 'pendiente' | 'aprobada' | 'rechazada' | 'error' | string;
  motivo: string;
  pedido_por: string;
  fecha_pedido: string;
  resuelto_por: string;
  fecha_resuelto: string;
  resultado: string;
}

export async function leerPendientes(): Promise<NotaPendiente[]> {
  return readSheet<NotaPendiente>(HOJA_PENDIENTES).catch(() => [] as NotaPendiente[]);
}

export function esperando(n: NotaPendiente): boolean {
  return String(n?.estado || 'pendiente').trim() === 'pendiente';
}

// Anota un pedido. Devuelve el id, o '' si no se pudo anotar.
//
// Nunca tira: si esto falla en medio de la confirmación del reparto, el repartidor no tiene
// la culpa y su confirmación no se puede perder. El que llama decide qué contarle.
export async function encolarNota(args: {
  tipo: TipoPendiente;
  numero_nc?: string;
  numero_factura?: string;
  id_control?: string;
  cliente: string;
  importe?: number | string;
  detalle: string;
  transaccionid?: number | string;
  payload?: any;
  mails?: string[];
  pedido_por: string;
}): Promise<string> {
  const id = `NP-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  try {
    await asegurarHoja(HOJA_PENDIENTES, HEADERS_PENDIENTES);
    await appendRowObj(HOJA_PENDIENTES, {
      id,
      tipo: args.tipo,
      numero_nc: String(args.numero_nc || ''),
      numero_factura: String(args.numero_factura || ''),
      id_control: String(args.id_control || ''),
      cliente: String(args.cliente || ''),
      importe: args.importe ?? '',
      detalle: String(args.detalle || ''),
      transaccionid: args.transaccionid ?? '',
      payload: args.payload ? JSON.stringify(args.payload) : '',
      mails: (args.mails || []).join(', '),
      estado: 'pendiente',
      motivo: '',
      pedido_por: String(args.pedido_por || ''),
      fecha_pedido: new Date().toISOString(),
      resuelto_por: '', fecha_resuelto: '', resultado: '',
    });
    return id;
  } catch (e: any) {
    console.error('[notasPendientes] no se pudo anotar el pedido:', e?.message || e);
    return '';
  }
}

// El repartidor se corrigió de nuevo sobre la misma entrega: los pedidos que nadie aprobó
// todavía dejan de valer. Devuelve false si no se pudieron cerrar; ahí no hay que anotar otro.
export async function reemplazarPedidosDelReparto(numeroFactura: string, idsVenta: string[]): Promise<boolean> {
  try {
    const suyas = (await leerPendientes()).filter((n) => {
      if (!esperando(n) || (n.tipo !== 'emitir' && n.tipo !== 'factura_extra')) return false;
      if (String(n.numero_factura || '').trim() !== numeroFactura.trim()) return false;
      try {
        const p = JSON.parse(String(n.payload || '{}'));
        return [...(p.bajas || []), ...(p.altas || [])].some((l: any) => idsVenta.includes(String(l?.id_venta)));
      } catch { return false; }
    });
    if (suyas.length) await batchUpdateRows(HOJA_PENDIENTES, 'id', suyas.map((n) => ({
      keyValue: String(n.id),
      updates: { estado: 'reemplazada', resultado: 'El reparto volvió a corregir esa entrega.', fecha_resuelto: new Date().toISOString() },
    })));
    return true;
  } catch (e: any) {
    console.error('[notasPendientes] no se pudieron cerrar los pedidos anteriores:', e?.message || e);
    return false;
  }
}

export async function marcarResuelta(id: string, updates: Partial<NotaPendiente>): Promise<boolean> {
  return updateRow(HOJA_PENDIENTES, 'id', id, updates as any).catch(() => false);
}

// ¿Esta nota ya está anotada? Evita que el barrido vuelva a encolar todas las noches la
// misma nota que todavía nadie miró, y que una rechazada reaparezca al día siguiente.
export function yaAnotada(pendientes: NotaPendiente[], numeroNC: string, transaccionid?: number | string): boolean {
  const num = String(numeroNC || '').trim().toUpperCase();
  const tx = String(transaccionid ?? '').trim();
  return pendientes.some((p) => {
    if (tx && String(p.transaccionid ?? '').trim() === tx) return true;
    return !!num && String(p.numero_nc || '').trim().toUpperCase() === num;
  });
}

// ── El aviso ──────────────────────────────────────────────────────
//
// Sale en el momento, no a la mañana siguiente: una nota de crédito que espera es una
// factura que el cliente todavía ve entera, y si el repartidor dejó menos a las dos de la
// tarde, enterarse al otro día es tarde.
//
// El botón del mail lleva a la pantalla; no emite desde el link. Un link que emite un
// comprobante fiscal se dispara solo: los clientes de correo abren los enlaces para
// previsualizarlos, y además el mail se reenvía. En la pantalla está el detalle y el
// botón de verdad, con la sesión del que aprieta — que es la que queda registrada.
function tituloAviso(notas: { tipo: string }[]): string {
  const extra = notas.filter((n) => n.tipo === 'factura_extra').length;
  if (!extra) return notas.length === 1 ? 'Una nota de crédito espera tu OK' : notas.length + ' notas de crédito esperan tu OK';
  return notas.length === 1 ? 'Una factura por la diferencia espera tu OK' : notas.length + ' correcciones esperan tu OK';
}

export function htmlAviso(
  notas: { cliente: string; detalle: string; numero_factura: string; importe: any; tipo: string }[],
  baseUrl: string,
): string {
  const peso = (v: any) => (Number(v) > 0 ? '$' + Math.round(Number(v)).toLocaleString('es-AR') : '—');
  const filas = notas.map((n) => [
    '<tr>',
    '<td style="padding:7px 10px;border-bottom:1px solid #f1f5f9;font-size:13px"><strong>' + n.cliente + '</strong></td>',
    '<td style="padding:7px 10px;border-bottom:1px solid #f1f5f9;font-size:12px;color:#475569">' + (n.detalle || '—') + '</td>',
    '<td style="padding:7px 10px;border-bottom:1px solid #f1f5f9;font-family:monospace;font-size:11px;color:#475569">' + (n.numero_factura || '—') + '</td>',
    '<td style="padding:7px 10px;border-bottom:1px solid #f1f5f9;font-size:13px;text-align:right;font-weight:700">' + peso(n.importe) + '</td>',
    '</tr>',
  ].join('')).join('');

  // Una nota emitida directo en Xubio es exactamente el caso del que se quejó DAR. Se
  // distingue en el aviso porque no es un error de la app y se revisa de otra manera.
  const deXubio = notas.some((n) => n.tipo === 'enviar');

  return [
    '<div style="font-family:system-ui,Arial,sans-serif;color:#0f172a;max-width:680px">',
    '<h2 style="margin:0 0 4px;font-size:18px">',
    tituloAviso(notas),
    '</h2>',
    '<p style="margin:0 0 14px;font-size:13px;color:#64748b">Al cliente todavía no le llegó nada, y no se pidió el CAE.</p>',
    '<table style="border-collapse:collapse;width:100%;border:1px solid #e2e8f0">',
    '<tr style="background:#f8fafc">',
    '<th style="padding:7px 10px;text-align:left;font-size:11px;color:#64748b">Cliente</th>',
    '<th style="padding:7px 10px;text-align:left;font-size:11px;color:#64748b">Por qué</th>',
    '<th style="padding:7px 10px;text-align:left;font-size:11px;color:#64748b">Factura</th>',
    '<th style="padding:7px 10px;text-align:right;font-size:11px;color:#64748b">Importe</th>',
    '</tr>', filas, '</table>',
    deXubio
      ? '<p style="margin:12px 0 0;font-size:12.5px;color:#92400e;background:#fffbeb;border:1px solid #fde68a;padding:9px 11px">Alguna de estas se emitió directo en Xubio, no desde la app. Son las que le llegaban solas al cliente.</p>'
      : '',
    '<p style="margin:16px 0 0">',
    '<a href="' + baseUrl + '/notas-pendientes" style="display:inline-block;background:#1d4ed8;color:white;text-decoration:none;font-weight:700;font-size:14px;padding:11px 20px;border-radius:8px">Ver y aprobar</a>',
    '</p>',
    '<p style="margin:12px 0 0;font-size:11.5px;color:#94a3b8">Hasta que no apruebes, no se emite el CAE ni sale el correo al cliente.</p>',
    '</div>',
  ].join('');
}

export function textoAviso(notas: { cliente: string; detalle: string }[], baseUrl: string): string {
  const l = notas.map((n) => '- ' + n.cliente + ': ' + (n.detalle || 'sin detalle')).join('\n');
  return 'Correcciones esperando aprobación:\n' + l
    + '\n\nAl cliente no le llegó nada todavía. Aprobar en ' + baseUrl + '/notas-pendientes';
}

// Avisa que hay notas esperando. No tira nunca: si el mail falla, el pedido igual quedo
// anotado y la pantalla lo muestra. Perder el aviso es molesto; perder el pedido sería
// que una corrección del reparto desaparezca sin que nadie se entere.
export async function avisarPendientes(
  notas: { cliente: string; detalle: string; numero_factura: string; importe: any; tipo: string }[],
): Promise<void> {
  if (!notas.length) return;
  try {
    const [{ enviarMail }, { destinatariosDe }, { readSheet: leer }] = await Promise.all([
      import('./recordatoriosCobro'),
      import('./avisosConfig'),
      import('./sheets'),
    ]);
    const cfg = await leer<{ clave: string; valor: any }>('Configuracion').catch(() => [] as any[]);
    const para = destinatariosDe('email_notas_pendientes', cfg as any);
    if (!para.length) return;
    const cuantas = tituloAviso(notas);
    await enviarMail({
      to: para,
      asunto: cuantas,
      html: htmlAviso(notas, BASE_APP),
      texto: textoAviso(notas, BASE_APP),
    });
  } catch (e: any) {
    console.error('[notasPendientes] no se pudo avisar:', e?.message || e);
  }
}
