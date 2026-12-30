import { NextRequest, NextResponse } from 'next/server';
import { crearItemDesdeAviso, esMailDeLaApp, noEsAvisoDePago, htmlATexto } from '@/lib/bandejaMail';
import { itemDeAsunto, guardarRespuestaConsulta } from '@/lib/respuestaConsulta';
import { destinatariosDe } from '@/lib/avisosConfig';
import { evaluarBandeja } from '@/lib/autoCobro';
import { readSheet } from '@/lib/sheets';
import type { ConfigItem } from '@/lib/types';
import type { AdjuntoIA } from '@/lib/extraerAvisoIA';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// ── Correo reenviado → bandeja de cobranzas ──────────────────────────────────────────
//
// Acá caen los avisos de pago que Gmail reenvía a la casilla de la app. Resend recibe el
// mail y pega en este endpoint; la app lee el cuerpo, saca importe y facturas, y deja un
// CANDIDATO en la bandeja. Nada se registra en Xubio: eso lo confirma una persona.
//
// Esa separación no es un detalle de diseño, es la seguridad del asunto. Este endpoint es
// público —tiene que serlo para que Resend pueda llamarlo— y recibe texto escrito por
// terceros. Que lo único que pueda hacer sea crear una fila para revisar es lo que hace
// que no importe quién escriba ese texto: no hay nada que un mail pueda ordenarle a la app.
//
// Igual se pide un token secreto en la URL, para que la bandeja no se llene de basura si
// alguien descubre la dirección. Sin COBRANZAS_EMAIL_TOKEN configurado el endpoint queda
// apagado: es preferible no recibir nada a recibir de cualquiera.

async function contenidoDelMail(emailId: string): Promise<{ texto: string; asunto: string; remitente: string } | null> {
  const key = process.env.RESEND_API_KEY;
  if (!key || !emailId) return null;
  try {
    const res = await fetch(`https://api.resend.com/emails/receiving/${emailId}`, {
      headers: { Authorization: `Bearer ${key}` },
      cache: 'no-store',
    });
    if (!res.ok) {
      console.error('[cobranzas/email] Resend no devolvió el contenido:', res.status);
      return null;
    }
    const j: any = await res.json();
    const texto = String(j?.text || '').trim() || htmlATexto(String(j?.html || ''));
    return {
      texto,
      asunto: String(j?.subject || ''),
      remitente: String(j?.from || ''),
    };
  } catch (e) {
    console.error('[cobranzas/email] excepción pidiendo el contenido:', e);
    return null;
  }
}

// Los PDF adjuntos. En las órdenes de pago de los supermercados el importe y las facturas
// viven ahí adentro y no en el cuerpo del mail, así que sin esto el aviso llega vacío.
//
// Resend no manda el contenido en el webhook —solo metadatos, para no arrastrar archivos
// grandes— sino un `download_url` que dura una hora. Se bajan acá, en el momento.
//
// PDF e IMÁGENES: el modelo lee las dos cosas. Antes solo se bajaban PDF, y como la mitad
// de los avisos llegan como foto o captura del comprobante, esos entraban vacíos —sin
// importe y sin facturas— y había que cargarlos a mano. Una planilla adjunta se sigue
// ignorando.
const MAX_PDF_MB = 25;
const TIPOS_OK = ['pdf', 'image/jpeg', 'image/png', 'image/gif', 'image/webp'];

function tipoDeAdjunto(a: any): string {
  const declarado = String(a?.content_type || '').toLowerCase();
  if (declarado) return declarado;
  // Algunos clientes de correo no declaran el tipo: se deduce de la extensión, que es mejor
  // que descartar un comprobante por un dato que el remitente no mandó.
  const nombre = String(a?.filename || '').toLowerCase();
  if (nombre.endsWith('.pdf')) return 'application/pdf';
  if (nombre.endsWith('.png')) return 'image/png';
  if (nombre.endsWith('.gif')) return 'image/gif';
  if (nombre.endsWith('.webp')) return 'image/webp';
  if (nombre.endsWith('.jpg') || nombre.endsWith('.jpeg')) return 'image/jpeg';
  return '';
}

async function pdfsDelMail(emailId: string): Promise<AdjuntoIA[]> {
  const key = process.env.RESEND_API_KEY;
  if (!key || !emailId) return [];
  try {
    const res = await fetch(`https://api.resend.com/emails/receiving/${emailId}/attachments`, {
      headers: { Authorization: `Bearer ${key}` },
      cache: 'no-store',
    });
    if (!res.ok) {
      console.error('[cobranzas/email] no se pudieron listar los adjuntos:', res.status);
      return [];
    }
    const j: any = await res.json();
    const lista: any[] = Array.isArray(j?.data) ? j.data : Array.isArray(j) ? j : [];
    const out: AdjuntoIA[] = [];
    for (const a of lista.slice(0, 5)) {
      const tipo = tipoDeAdjunto(a);
      const nombre = String(a?.filename || 'adjunto');
      if (!TIPOS_OK.some((t) => tipo.includes(t))) continue;
      const url = String(a?.download_url || '');
      if (!url) continue;
      try {
        const bin = await fetch(url, { cache: 'no-store' });
        if (!bin.ok) continue;
        const buf = Buffer.from(await bin.arrayBuffer());
        if (buf.length > MAX_PDF_MB * 1024 * 1024) {
          console.error('[cobranzas/email] adjunto demasiado grande:', nombre, buf.length);
          continue;
        }
        out.push({ nombre, base64: buf.toString('base64'), tipo });
      } catch (e) {
        console.error('[cobranzas/email] no se pudo bajar el adjunto', nombre, e);
      }
    }
    return out;
  } catch (e) {
    console.error('[cobranzas/email] excepción con los adjuntos:', e);
    return [];
  }
}

// Acuse de recibo. Sin esto, mandar un aviso a la casilla es tirar algo a un pozo: no hay
// forma de saber si llegó, si se entendió o si se perdió en el camino. El acuse va a
// administración y NO al remitente original — el que manda el aviso es el cliente, y no
// tiene por qué recibir nada de esto.
//
// Se manda SIEMPRE, también cuando no se pudo interpretar: ese es justamente el momento en
// que hace falta enterarse.
const ACUSE_A = ['administracion@xavia.com.ar'];
const URL_BANDEJA = 'https://xavia-self.vercel.app/cobranzas';

const fmt$ = (n: number) => '$' + Math.round(n).toLocaleString('es-AR');

async function acusarRecibo(args: {
  asunto: string; remitente: string; resultado: any; texto: string;
  // Qué adjuntos se bajaron y se le pasaron al modelo. Va en el acuse porque es lo único
  // que permite distinguir, desde afuera, "el PDF se leyó y no decía el importe" de "el PDF
  // nunca se bajó". Sin esto los dos casos se ven iguales —un aviso que entró vacío— y el
  // segundo es un problema de la app que nadie va a encontrar.
  adjuntos?: string[];
  // Si el cobro se registró solo al entrar. El acuse es el mail que llega en el momento, así
  // que es el lugar donde hay que decirlo: avisar en el resumen del día siguiente que algo ya
  // está hecho llega tarde para evitar que alguien lo haga a mano mientras tanto.
  auto?: { registrado: boolean; idCobro?: string; motivo?: string; retencion?: number };
  // A quién va. Por defecto administración; la respuesta de un cliente va además a quien
  // sigue las cobranzas, porque es la única de todas estas que alguien está esperando.
  destinos?: string[];
}): Promise<{ ok: boolean; detalle: string }> {
  if (!process.env.RESEND_API_KEY) return { ok: false, detalle: 'RESEND_API_KEY no configurada' };
  const r = args.resultado || {};

  let titulo = '', color = '#166534', detalle = '';
  if (r.motivo === 'confirmacion') {
    titulo = 'Llegó la confirmación de reenvío de Gmail';
    color = '#b45309';
    detalle = `<p style="font-size:14px">Código: <strong style="font-size:18px">${r.codigo || '(no se encontró en el mensaje)'}</strong></p>
      <p style="font-size:13px;color:#555">Pegalo en Gmail → Configuración → Reenvío y correo POP/IMAP. No uses el link del mail: falla cuando hay varias cuentas de Google abiertas.</p>`;
  } else if (r.ok) {
    titulo = args.auto?.registrado
      ? 'Cobro registrado solo'
      : r.estadoPago === 'pendiente' ? 'Aviso de un pago que todavía no entró' : 'Aviso de pago procesado';
    if (r.estadoPago === 'pendiente') color = '#b45309';
    detalle = `${r.leidoCon === 'ia'
      ? `<p style="font-size:12.5px;color:#5b21b6;background:#f5f3ff;border:1px solid #ddd6fe;border-radius:6px;padding:7px 10px">
           Este lo leyó la IA (el texto solo no alcanzaba, o el dato estaba en un PDF). Confianza: <strong>${r.confianza}</strong>.
           ${r.comentarioIA ? `<br>${r.comentarioIA}` : ''}
           ${r.confianza !== 'alta' ? '<br><strong>Revisá el importe antes de confirmar.</strong>' : ''}
         </p>`
      : ''}
    ${r.estadoPago === 'pendiente'
      ? `<p style="font-size:13.5px;color:#92400e;background:#fffbeb;border:1px solid #fde68a;border-radius:6px;padding:9px 11px">
           <strong>Este pago todavía NO se acreditó.</strong> El aviso dice que está programado o pendiente, así que la plata
           no entró y la factura sigue impaga. Queda en la bandeja para imputarlo el día que entre — no se registra solo.
         </p>`
      : ''}
    ${(r.idsExtra?.length || 0) > 0
      ? `<p style="font-size:13.5px;color:#1e40af;background:#eff6ff;border:1px solid #bfdbfe;border-radius:6px;padding:9px 11px">
           El aviso mostraba <strong>${(r.idsExtra?.length || 0) + 1} pagos</strong>. Se cargó uno por cada uno, con su propio
           importe y su fecha: son cobros distintos y se imputan por separado.
         </p>`
      : ''}
    <ul style="font-size:14px;color:#111">
      <li>Importe: <strong>${fmt$(Number(r.importe) || 0)}</strong></li>
      <li>Cliente: ${r.cliente ? `<strong>${r.cliente}</strong>` : '<span style="color:#b45309">no lo reconocí — lo elegís al confirmar</span>'}</li>
      ${!r.cliente && (r.pagador || r.cuentaDestino)
        ? `<li style="color:#92400e">El aviso dice que paga <strong>${r.pagador || '(no lo dice)'}</strong>${
            r.cuentaDestino ? `, y que se acredita en <strong>${r.cuentaDestino}</strong>` : ''
          }. Si ese nombre está mal leído (p. ej. dice Xavia, que somos nosotros), avisá: es un problema de la app, no del aviso.</li>`
        : ''}
      <li>Facturas: ${r.comprobantes?.length ? `<code>${r.comprobantes.join(', ')}</code>` : '<span style="color:#9ca3af">ninguna mencionada</span>'}</li>
    </ul>
    ${args.auto?.registrado
      ? `<p style="font-size:14px;color:#166534;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:6px;padding:9px 11px">
           <strong>Ya quedó registrado en Xubio.</strong> Las facturas que nombra el aviso suman exactamente lo que dice
           haber pagado, así que no hacía falta revisarlo. No hay nada que hacer.
           ${args.auto.retencion
             ? `<br><br>Tenía <strong>$${Math.round(args.auto.retencion).toLocaleString('es-AR')}</strong> de retención: en Xubio la factura
                se cancela por el total y acá quedó cargado un gasto por ese monto, así la cuenta refleja lo que entró de verdad.`
             : ''}
         </p>`
      : `<p style="font-size:13px;color:#555">Está en la bandeja esperando que lo confirmes. Todavía no se registró nada en Xubio.${
          args.auto?.motivo ? ` <br><span style="color:#92400e">No se registró solo porque ${args.auto.motivo}.</span>` : ''
        }</p>`}`;
  } else if (r.motivo === 'respuesta') {
    const rsp = r.respuesta || {};
    titulo = 'Contestó el cliente';
    color = '#1d4ed8';
    detalle = `<p style="font-size:14px">Es la respuesta a la consulta que le mandamos sobre un pago que no se podía imputar.
        Quedó guardada en ese mismo aviso de la bandeja.</p>
      ${rsp.comprobantes?.length
        ? `<p style="font-size:14px;color:#166534;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:6px;padding:9px 11px">
             Nombra estas facturas: <code>${rsp.comprobantes.join(', ')}</code><br>
             <span style="font-size:12.5px;color:#555">Aparecen tildadas en la bandeja. Confirmalas vos: lo escribió el cliente, no se imputa solo.</span>
           </p>`
        : `<p style="font-size:13px;color:#92400e">No nombra ningún número de factura. Hay que leer qué dice.</p>`}
      ${rsp.guardada ? '' : `<p style="font-size:13px;color:#b91c1c">No se pudo guardar en la bandeja${rsp.error ? `: ${rsp.error}` : ''}. El texto está abajo.</p>`}
      ${r.auto?.registrado
        ? `<p style="font-size:14px;color:#166534;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:6px;padding:9px 11px">
             <strong>Ya quedó registrado en Xubio.</strong> Las facturas que nombró suman exactamente lo que entró,
             así que no hacía falta revisarlo. No hay nada que hacer.
           </p>`
        : r.auto
          ? `<p style="font-size:13px;color:#92400e">No se registró solo${r.auto.motivo ? `: ${r.auto.motivo}` : ''}. Queda en la bandeja con lo que contestó a la vista.</p>`
          : rsp.comprobantes?.length
            ? `<p style="font-size:13px;color:#92400e">No se pudo separar la respuesta de la parte citada, así que no se imputó sola: los números podrían ser los de la tabla que le mandamos nosotros. Miralo en la bandeja.</p>`
            : ''}`;
  } else if (r.motivo === 'duplicado') {
    titulo = 'Ese aviso ya estaba cargado';
    color = '#6b7280';
    detalle = `<p style="font-size:13px;color:#555">Se ignoró para no imputar el mismo cobro dos veces. Si creés que es un pago distinto con el mismo importe y fecha, cargalo a mano desde la bandeja.</p>`;
  } else {
    titulo = 'Llegó un mail pero no pude interpretarlo';
    color = '#b91c1c';
    detalle = `<p style="font-size:13px;color:#555">No encontré un importe, ni en el texto ni en los adjuntos.${
      r.comentarioIA ? ` La IA dice: <em>${r.comentarioIA}</em>` : ''
    } Puede ser que el dato esté en una imagen escaneada. Abrí la bandeja y usá <strong>Pegar aviso de pago</strong> con el texto, o cargá el cobro a mano.</p>`;
  }

  const html = `
    <div style="font-family:system-ui,Arial,sans-serif;color:#111;max-width:560px">
      <h2 style="margin:0 0 4px;color:${color}">${titulo}</h2>
      <p style="margin:0 0 12px;color:#6b7280;font-size:13px">
        De: ${args.remitente || '(sin remitente)'}<br>Asunto: ${args.asunto || '(sin asunto)'}
      </p>
      ${detalle}
      <p style="margin:10px 0 0;font-size:12px;color:#6b7280">
        ${args.adjuntos?.length
          ? `Adjuntos leídos (${args.adjuntos.length}): <code>${args.adjuntos.join(', ')}</code>`
          : 'Sin adjuntos: se leyó solo el cuerpo del mail.'}
      </p>
      <p style="margin:16px 0 0">
        <a href="${URL_BANDEJA}" style="background:#166534;color:white;text-decoration:none;padding:9px 16px;border-radius:6px;font-weight:700;display:inline-block">
          Abrir la bandeja
        </a>
      </p>
      <p style="margin:14px 0 0;font-size:11px;color:#9ca3af;white-space:pre-wrap">${args.texto.replace(/\s+/g, ' ').slice(0, 300)}…</p>
    </div>`;

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'Xavia App <ventas@xavia.com.ar>',
        to: args.destinos?.length ? args.destinos : ACUSE_A,
        subject: `${titulo} — ${args.asunto || 'aviso de pago'}`,
        html,
      }),
    });
    // Mirar la respuesta, no solo mandar. Un acuse que Resend rechaza y nadie chequea es
    // peor que no tener acuse: se confía en un aviso que nunca llega.
    if (!res.ok) {
      const err = await res.text().catch(() => '');
      console.error('[cobranzas/email] Resend rechazó el acuse:', res.status, err);
      return { ok: false, detalle: `Resend ${res.status}: ${err.slice(0, 200)}` };
    }
    return { ok: true, detalle: 'enviado' };
  } catch (e: any) {
    console.error('[cobranzas/email] no se pudo mandar el acuse:', e);
    return { ok: false, detalle: e?.message || 'excepción al enviar' };
  }
}

// El único buzón que se procesa. Marcos reenvía a mano lo que el filtro de Gmail no
// agarra, así que cualquier otra cosa que llegue al dominio —una respuesta de un cliente,
// una notificación de Resend, un mail mandado por error— no es un aviso de pago y no tiene
// que terminar en la bandeja de cobranzas.
//
// Se puede cambiar por variable de entorno sin tocar código, porque la dirección la asigna
// Resend y puede cambiar el día que se mueva el dominio.
const BUZON_COBROS = (process.env.COBRANZAS_BUZON || 'cobros@xeniikkro.resend.app').toLowerCase().trim();

// A quién venía dirigido el correo. Resend manda estos campos a veces como texto y a veces
// como lista, y el texto puede venir con nombre ("Cobros <cobros@...>"), así que se aplana
// todo a minúsculas y se busca la dirección adentro.
function destinatarios(data: any): string {
  const campos = [data?.to, data?.cc, data?.bcc, data?.headers?.to];
  const partes: string[] = [];
  for (const c of campos) {
    if (!c) continue;
    if (Array.isArray(c)) partes.push(...c.map((x: any) => typeof x === 'string' ? x : String(x?.address || x?.email || '')));
    else partes.push(String(c));
  }
  return partes.join(' ').toLowerCase();
}

export async function POST(req: NextRequest) {
  const esperado = process.env.COBRANZAS_EMAIL_TOKEN;
  if (!esperado) return NextResponse.json({ error: 'no_configurado' }, { status: 503 });

  const token = req.nextUrl.searchParams.get('token') || req.headers.get('x-xavia-token') || '';
  if (token !== esperado) return NextResponse.json({ error: 'no_auth' }, { status: 401 });

  try {
    const evento = await req.json().catch(() => ({} as any));
    const tipo = String(evento?.type || '');
    // Resend manda varios tipos de evento al mismo webhook; solo interesa el correo que
    // llega. Se contesta 200 igual para que no lo reintente eternamente.
    if (tipo && tipo !== 'email.received') return NextResponse.json({ ok: true, ignorado: tipo });

    const data = evento?.data || {};

    // Si se pudo leer a quién iba dirigido y no era el buzón de cobros, se descarta sin
    // procesarlo. Cuando NO se puede leer el destinatario se procesa igual: quedarse con
    // la duda y tirar el correo sería peor —un aviso de pago perdido en silencio— que
    // dejar pasar alguno de más, que a lo sumo aparece como una fila para descartar.
    const paraQuien = destinatarios(data);
    if (paraQuien && !paraQuien.includes(BUZON_COBROS)) {
      console.log('[cobranzas/email] ignorado, no iba a', BUZON_COBROS, '→', paraQuien.slice(0, 200));
      return NextResponse.json({ ok: true, ignorado: 'otro_destinatario' });
    }

    // ── Un mail que mandamos nosotros ────────────────────────────────────────
    //
    // El backup diario, las alertas y los acuses salen de ventas@xavia.com.ar, caen en la
    // casilla de Marcos y el reenvío los manda para acá como a cualquier otro mail.
    //
    // Se corta antes de bajar el cuerpo y los adjuntos: el backup lleva 22 CSV pegados y no
    // hay ninguna razón para descargarlos ni para pasarle el texto a la IA. Y no se acusa
    // recibo — el acuse saldría de la misma dirección y volvería a entrar acá.
    if (esMailDeLaApp(String(data?.from || ''), String(data?.subject || ''))) {
      console.log('[cobranzas/email] ignorado, lo mandó la app:', String(data?.subject || ''));
      return NextResponse.json({ ok: true, ignorado: 'mail_propio' });
    }
    // ── La respuesta a una consulta nuestra ─────────────────────────────────────────
    //
    // Cuando le preguntamos a un cliente a qué facturas aplicar su pago, el asunto lleva la
    // etiqueta del aviso y vuelve en la respuesta. Esa respuesta NO es un aviso de pago
    // nuevo: es la contestación al que ya está en la bandeja.
    //
    // Sin esto entraba por el camino de siempre, la IA leía el total de la tabla que
    // nosotros mismos habíamos mandado y quedaba una fila de cobro fantasma por ese importe,
    // desconectada del pago que la motivó.
    const idConsulta = itemDeAsunto(String(data?.subject || ''));
    if (idConsulta) {
      const cuerpo = String(data?.text || '').trim() || htmlATexto(String(data?.html || ''))
        || (await contenidoDelMail(String(data?.email_id || '')))?.texto || '';
      const rsp = await guardarRespuestaConsulta({
        idItem: idConsulta, texto: cuerpo, remitente: String(data?.from || ''),
      });
      // Nuestra propia copia volviendo por el reenvío: no se acusa ni se guarda nada.
      if (rsp.propia) return NextResponse.json({ ok: true, ignorado: 'copia_propia' });

      // ── Si contestó bien, se registra solo ──────────────────────────────────────
      //
      // Las facturas que nombró ya quedaron en la columna del aviso, así que esto es
      // exactamente el mismo camino que un aviso de pago que nombra sus facturas: pasa por
      // las mismas verificaciones —existen en Xubio, son de este cliente, están abiertas,
      // suman exacto, no hay un cobro igual ya registrado— y si alguna no da, no registra.
      //
      // No hay una imputación nueva acá. Preguntar le dio al aviso el dato que le faltaba;
      // lo que decide sigue siendo la aritmética.
      let autoRsp: any = null;
      if (rsp.confiable && rsp.guardada) {
        try {
          const ev = await evaluarBandeja({ soloItem: idConsulta });
          const reg = ev.registrados.find((x: any) => String(x.idItem) === idConsulta);
          const rech = ev.rechazados.find((x: any) => String(x.idItem) === idConsulta);
          const errAuto = ev.errores.find((x: any) => String(x.idItem) === idConsulta);
          autoRsp = reg
            ? { registrado: true, idCobro: (reg as any).idCobro }
            : { registrado: false, motivo: (errAuto as any)?.error || (rech as any)?.motivo || (ev.activo ? '' : 'el registro automático está apagado en la configuración') };
        } catch (e: any) {
          autoRsp = { registrado: false, motivo: e?.message || 'falló el intento de registrarlo' };
        }
      }
      // Va a administración y a quien sigue las cobranzas. De todos los acuses, este es el
      // único que contesta una pregunta que alguien hizo a propósito y está esperando.
      const cfgRsp = await readSheet<ConfigItem>('Configuracion').catch(() => [] as ConfigItem[]);
      const destinosRsp = [...new Set([...ACUSE_A, ...destinatariosDe('email_alertas_plata', cfgRsp)])];
      const acuseRsp = await acusarRecibo({
        asunto: String(data?.subject || ''), remitente: String(data?.from || ''),
        texto: cuerpo, adjuntos: [], destinos: destinosRsp,
        resultado: { motivo: 'respuesta', respuesta: rsp, auto: autoRsp },
      });
      return NextResponse.json({ ok: true, respuesta: rsp, auto: autoRsp, acuse: acuseRsp });
    }

    // Una respuesta nuestra a un cliente, o una orden de compra: no hay pago que leer. Va
    // después de la consulta de arriba, que reconoce su propia copia por la etiqueta.
    const noEsPago = noEsAvisoDePago(String(data?.from || ''), String(data?.subject || ''));
    if (noEsPago) {
      console.log('[cobranzas/email] ignorado,', noEsPago, '→', String(data?.subject || ''));
      return NextResponse.json({ ok: true, ignorado: noEsPago });
    }

    // El webhook trae SOLO metadatos —así lo diseñó Resend, para no mandar adjuntos
    // gigantes—, el cuerpo se pide aparte. Si por lo que sea ya viniera el texto, se usa.
    const yaTraeTexto = String(data?.text || '').trim() || htmlATexto(String(data?.html || ''));
    const contenido = yaTraeTexto
      ? { texto: yaTraeTexto, asunto: String(data?.subject || ''), remitente: String(data?.from || '') }
      : await contenidoDelMail(String(data?.email_id || ''));

    // ── Los adjuntos se piden ANTES de decidir que el mail no se puede leer ─────────
    //
    // Marcos, 17-dic-2026: "hay mails que no se lee el cuerpo del mensaje. Generalmente
    // son imagenes".
    //
    // El aviso entraba vacío —"(no se pudo leer el cuerpo del mensaje)", sin cliente y sin
    // importe— y había que cargarlo a mano. No era que no se supiera leer la imagen: la
    // IA ya lee imágenes (ver TIPOS_OK acá arriba). Era que este `return` estaba ARRIBA de
    // la bajada de adjuntos, así que el adjunto no se pedía nunca. El mail con el cuerpo
    // vacío se daba por perdido justo cuando todo lo que decía estaba en la foto.
    //
    // Ahora se baja primero y el mail se da por ilegible solo si tampoco hay nada adjunto.
    //
    // El webhook de Resend trae metadatos, y el campo `attachments` puede no venir aunque
    // el correo tenga adjuntos, así que se piden siempre. Si no tiene, la lista vuelve
    // vacía y no se baja nada.
    const pdfs = await pdfsDelMail(String(data?.email_id || ''));
    if (pdfs.length) console.log(`[cobranzas/email] ${pdfs.length} adjunto(s) para leer:`, pdfs.map(p => p.nombre).join(', '));

    if ((!contenido || !contenido.texto) && !pdfs.length) {
      console.error('[cobranzas/email] sin contenido ni adjuntos para', data?.email_id);
      const rSin = await crearItemDesdeAviso({
        texto: '(no se pudo leer el cuerpo del mensaje)',
        asunto: String(data?.subject || ''),
        remitente: String(data?.from || ''),
        origen: 'mail',
        usuario: 'correo reenviado',
      }).catch(() => ({ ok: false } as any));
      const acuseSin = await acusarRecibo({
        asunto: String(data?.subject || ''), remitente: String(data?.from || ''),
        resultado: rSin, texto: '(no se pudo leer el cuerpo del mensaje)', adjuntos: [],
      });
      return NextResponse.json({ ok: true, sinContenido: true, resultado: rSin, acuse: acuseSin });
    }

    // Lo que se le pasa a la IA. Cuando el cuerpo vino vacío pero hay adjunto, el texto no
    // es un error: es la aclaración de dónde está el dato. Sin una línea acá, el prompt
    // recibe una cadena vacía y la IA no tiene de qué agarrarse para empezar.
    const texto = String(contenido?.texto || '').trim()
      || '(el mail no trae texto: todo lo que dice está en el adjunto)';
    const asunto = String(contenido?.asunto || data?.subject || '');
    const remitente = String(contenido?.remitente || data?.from || '');

    const r = await crearItemDesdeAviso({
      texto, asunto, remitente,
      origen: 'mail',
      usuario: 'correo reenviado',
      pdfs,
      emailId: String(data?.email_id || ''),
    });

    if ((r as any)?.motivo === 'propio') {
      return NextResponse.json({ ok: true, ignorado: 'mail_propio' });
    }
    // Segunda entrega del mismo correo: la primera ya lo cargó y ya mandó su acuse.
    if ((r as any)?.motivo === 'mismo_mail') {
      return NextResponse.json({ ok: true, ignorado: 'mismo_mail' });
    }

    // ── Registrarlo en el momento, si no hace falta mirarlo ──────────────────────────
    //
    // El cron diario también lo hace, pero esperar hasta mañana tiene un costo real: mientras
    // tanto el cobro figura pendiente en la bandeja y alguien lo imputa a mano — o lo imputa
    // dos veces. El aviso llegó ahora y las cuentas se pueden verificar ahora.
    //
    // Va en su propio try: que falle el registro automático no puede hacer que se pierda el
    // aviso, que ya está guardado en la bandeja.
    let auto: { registrado: boolean; idCobro?: string; motivo?: string; retencion?: number } | undefined;
    if ((r as any)?.ok && (r as any)?.idItem) {
      try {
        const ev = await evaluarBandeja({ soloItem: String((r as any).idItem) });
        const reg = ev.registrados[0];
        if (reg) {
          // El acuse de este mismo mail ya dice que el cobro quedó registrado, así que la
          // señal inmediata no se pierde. El detalle de todos los del día —con cuenta,
          // recibo y facturas— sale una vez por día en el resumen de /api/cron/auto-cobros.
          auto = { registrado: true, idCobro: reg.idCobro, retencion: reg.retencion };
        }
        else {
          const err = ev.errores[0]?.error;
          const rech = ev.rechazados[0]?.motivo;
          auto = { registrado: false, motivo: err ? `Xubio lo rechazó: ${err}` : (rech || undefined) };
        }
      } catch (e: any) {
        console.error('[cobranzas/email] falló el registro automático:', e);
        auto = { registrado: false, motivo: e?.message };
      }
    }

    const acuse = await acusarRecibo({
      asunto, remitente,
      resultado: r, texto,
      adjuntos: pdfs.map((x) => x.nombre),
      auto,
    });

    // Siempre 200: si se contesta un error, Resend reintenta y termina duplicando. Lo que
    // no se pudo interpretar queda avisado por el acuse y, si tenía importe, en la bandeja.
    return NextResponse.json({ ok: true, resultado: r, acuse, auto });
  } catch (err: any) {
    console.error('[cobranzas/email] error procesando el correo:', err);
    return NextResponse.json({ ok: true, error: err?.message || 'error' });
  }
}
