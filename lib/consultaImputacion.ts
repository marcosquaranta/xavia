// ══ Preguntarle al cliente qué paga su propio pago ════════════════════════════════════
//
// Entra una transferencia, el aviso no nombra ninguna factura y ninguna combinación de las
// abiertas suma ese importe. Hasta ahora el camino era: tildar a mano hasta que cierre, o
// marcarla "a cuenta" —que es renunciar a saber qué cancelaba—. Las dos son adivinar.
//
// El que sabe la respuesta es el cliente, y escribirle es trabajo de dos minutos que nadie
// hace porque hay que abrir el correo, buscar las facturas y copiarlas una por una. Esto es
// ese mail, armado solo (Marcos, 2-dic-2026).
//
// ── Por qué va con la lista de facturas adentro ──
//
// "¿A qué factura corresponde el pago del 27/11?" obliga al cliente a ir a buscar su propia
// cuenta corriente, y eso es lo que hace que la respuesta tarde una semana o no llegue. Con
// las impagas y sus importes a la vista, contestar es leer y responder con dos números.
//
// ── Lo que NO hace ──
//
// No reclama. El cliente ya pagó: cualquier tono de reclamo sobre un pago recibido es un
// error con un cliente que está al día. Tampoco afirma un saldo: dice "nos figuran", que es
// lo único cierto —nuestra reconstrucción puede estar vieja, y justamente por eso se
// pregunta—.

import { readSheet, appendRowObj, asegurarHoja } from './sheets';
import {
  HOJA_RECORDATORIOS, HEADERS_RECORDATORIOS, COPIA_INTERNA, direccionesDeMail,
  COL_EMAIL, enviarMail, type RecordatorioCobro,
} from './recordatoriosCobro';
import { etiquetaConsulta } from './respuestaConsulta';
import type { ClienteVenta } from './types';

export interface FacturaConsulta {
  numero: string;
  fecha: string;    // YYYY-MM-DD
  importe: number;
}

export interface ConsultaImputacion {
  idItem: string;
  nombre: string;
  destinos: string[];
  pago: { importe: number; fecha: string; retencion: number; cuenta: string };
  facturas: FacturaConsulta[];
}

const $ = (n: number) => '$' + Math.round(Number(n) || 0).toLocaleString('es-AR');
const dm = (f: string) => { const p = String(f || '').split('-'); return p.length === 3 ? `${p[2]}/${p[1]}` : String(f || ''); };
const total = (fs: FacturaConsulta[]) => fs.reduce((a, f) => a + (Number(f.importe) || 0), 0);

// La etiqueta al final del asunto es lo que hace que la respuesta del cliente vuelva al
// aviso que la motivó en vez de entrar como un cobro nuevo (ver respuestaConsulta.ts). Va
// al final y entre corchetes: se lee como una referencia, que es lo que es.
export function asuntoConsulta(c: ConsultaImputacion): string {
  return `Pago de ${$(c.pago.importe)} del ${dm(c.pago.fecha)} — ¿a qué facturas lo aplicamos? ${etiquetaConsulta(c.idItem)}`;
}

export function cuerpoConsultaHtml(c: ConsultaImputacion): string {
  const filas = c.facturas.map((f) => `
    <tr>
      <td style="padding:6px 10px;border-bottom:1px solid #eee;font-family:monospace">${f.numero}</td>
      <td style="padding:6px 10px;border-bottom:1px solid #eee;color:#555">${dm(f.fecha)}</td>
      <td style="padding:6px 10px;border-bottom:1px solid #eee;text-align:right;font-weight:600">${$(f.importe)}</td>
    </tr>`).join('');

  return `<div style="font-family:system-ui,-apple-system,'Segoe UI',sans-serif;font-size:14px;color:#222;line-height:1.55;max-width:640px">
    <p>Hola, ¿cómo están?</p>
    <p>Recibimos un pago de <strong>${$(c.pago.importe)}</strong> con fecha <strong>${dm(c.pago.fecha)}</strong>${c.pago.retencion > 0 ? ` (más ${$(c.pago.retencion)} de retención)` : ''}, y queríamos confirmar con ustedes a qué facturas aplicarlo: el importe no coincide exactamente con ninguna de las que tenemos abiertas, así que preferimos preguntar antes que imputarlo por nuestra cuenta.</p>
    <p>Estas son las facturas que nos figuran impagas al día de hoy:</p>
    <table style="border-collapse:collapse;width:100%;margin:10px 0 14px">
      <thead>
        <tr>
          <th style="padding:6px 10px;text-align:left;border-bottom:2px solid #ddd;font-size:12px;color:#666">Comprobante</th>
          <th style="padding:6px 10px;text-align:left;border-bottom:2px solid #ddd;font-size:12px;color:#666">Fecha</th>
          <th style="padding:6px 10px;text-align:right;border-bottom:2px solid #ddd;font-size:12px;color:#666">Importe</th>
        </tr>
      </thead>
      <tbody>${filas}</tbody>
      <tfoot>
        <tr>
          <td colspan="2" style="padding:6px 10px;font-weight:700">Total</td>
          <td style="padding:6px 10px;text-align:right;font-weight:700">${$(total(c.facturas))}</td>
        </tr>
      </tfoot>
    </table>
    <p><strong>Respondiendo este mismo correo</strong> nos llega directo: indíquennos cuáles cubre el pago y lo imputamos, y les mandamos el recibo.</p>
    <p style="color:#666;font-size:12.5px">Si alguna de estas ya está paga y no nos consta, avisennos también y la damos de baja.</p>
    <p>Muchas gracias,<br>Administración — Xavia</p>
  </div>`;
}

export function cuerpoConsultaTexto(c: ConsultaImputacion): string {
  const L: string[] = [];
  L.push('Hola, ¿cómo están?', '');
  L.push(`Recibimos un pago de ${$(c.pago.importe)} con fecha ${dm(c.pago.fecha)}${c.pago.retencion > 0 ? ` (más ${$(c.pago.retencion)} de retención)` : ''}, y queríamos confirmar con ustedes a qué facturas aplicarlo: el importe no coincide exactamente con ninguna de las que tenemos abiertas, así que preferimos preguntar antes que imputarlo por nuestra cuenta.`, '');
  L.push('Estas son las facturas que nos figuran impagas al día de hoy:', '');
  for (const f of c.facturas) L.push(`  ${f.numero}   ${dm(f.fecha)}   ${$(f.importe)}`);
  L.push('', `  TOTAL: ${$(total(c.facturas))}`, '');
  L.push('Si nos responden este mismo correo indicando cuáles cubre el pago, lo imputamos y les mandamos el recibo.', '');
  L.push('Si alguna de estas ya está paga y no nos consta, avisennos también y la damos de baja.', '');
  L.push('Muchas gracias,', 'Administración — Xavia');
  return L.join('\n');
}

// Cuántas facturas entran en el mail. Una lista de ochenta no se lee: el cliente la cierra
// y la consulta se pierde. Van las más viejas, que son las que el pago casi seguro cubre.
export const MAX_FACTURAS_CONSULTA = 25;

export async function enviarConsultaImputacion(args: {
  idItem: string;
  cliente: ClienteVenta;
  pago: { importe: number; fecha: string; retencion?: number; cuenta?: string };
  facturas: FacturaConsulta[];
  usuario: string;
}): Promise<{ ok: boolean; error?: string; enviadoA?: string; cantidad?: number }> {
  const cli = args.cliente;
  const nombre = cli.nombre_display || cli.nombre_xubio || String(cli.id_control);

  const destinos = direccionesDeMail((cli as any)[COL_EMAIL] || cli.email);
  if (!destinos.length) {
    return { ok: false, error: `${nombre} no tiene un mail válido cargado (ni de cobranzas ni el general).` };
  }

  // De la más vieja a la más nueva, que es el orden en que se paga y en que se lee.
  const facturas = [...args.facturas]
    .filter((f) => f.numero && /^\d{4}-\d{2}-\d{2}$/.test(f.fecha))
    .sort((a, b) => a.fecha.localeCompare(b.fecha))
    .slice(0, MAX_FACTURAS_CONSULTA);
  if (!facturas.length) {
    return { ok: false, error: `No hay facturas impagas de ${nombre} para mostrarle. Sin la lista el mail no sirve de nada.` };
  }

  const consulta: ConsultaImputacion = {
    idItem: String(args.idItem || '').trim(),
    nombre,
    destinos,
    pago: {
      importe: Math.round(Number(args.pago.importe) || 0),
      fecha: String(args.pago.fecha || ''),
      retencion: Math.round(Number(args.pago.retencion) || 0),
      cuenta: String(args.pago.cuenta || ''),
    },
    facturas,
  };

  const r = await enviarMail({
    to: destinos,
    cc: COPIA_INTERNA,
    asunto: asuntoConsulta(consulta),
    html: cuerpoConsultaHtml(consulta),
    texto: cuerpoConsultaTexto(consulta),
  });

  // Queda anotado en el mismo registro que los reclamos y con un estado propio. Dos razones:
  // saber que a este cliente ya se le preguntó —y no preguntarle tres veces por el mismo
  // pago—, y que no se confunda con un reclamo cuando alguien mire el historial.
  try {
    await asegurarHoja(HOJA_RECORDATORIOS, HEADERS_RECORDATORIOS);
    const previos = await readSheet<RecordatorioCobro>(HOJA_RECORDATORIOS).catch(() => []);
    const seq = previos.reduce((a, x) => Math.max(a, parseInt(String(x.id_recordatorio).replace(/\D/g, ''), 10) || 0), 0) + 1;
    await appendRowObj(HOJA_RECORDATORIOS, {
      id_recordatorio: `RC-${String(seq).padStart(5, '0')}`,
      fecha_envio: new Date().toISOString(),
      id_control: String(cli.id_control).trim(),
      cliente: nombre,
      comprobantes: facturas.map((f) => f.numero).join(','),
      importe: total(facturas),
      fecha_factura: facturas[0].fecha,
      destinatarios: destinos.join(', '),
      estado: r.ok ? 'consulta' : 'error',
      detalle: r.ok
        ? `consulta de imputación por el pago de ${$(consulta.pago.importe)} del ${dm(consulta.pago.fecha)}`
        : `consulta de imputación — ${r.error || 'no se pudo enviar'}`,
      usuario: args.usuario,
    });
  } catch { /* el mail ya salió: no anotarlo es peor que fallar acá */ }

  if (!r.ok) return { ok: false, error: r.error || 'No se pudo enviar el mail.' };
  return { ok: true, enviadoA: destinos.join(', '), cantidad: facturas.length };
}
