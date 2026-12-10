import { NextRequest, NextResponse } from 'next/server';
import { isAdmin } from '@/lib/auth';
import { readSheet, updateRow } from '@/lib/sheets';
import type { ClienteVenta, ConfigItem } from '@/lib/types';
import { getComprobantes, solicitarCae, enviarComprobantePorMail } from '@/lib/xubio';
import { mailDelCliente, mailParaNotaCredito } from '@/lib/remitos';
import { registrarEmitidas } from '@/lib/caePendientes';
import { direccionesDeMail } from '@/lib/recordatoriosCobro';
import { fechaArgentinaHoy } from '@/lib/ocupacion';
import { destinatariosDe } from '@/lib/avisosConfig';
import { HOJA_CAE, type FacturaEmitida } from '@/lib/caePendientes';
import { leerNotas, HOJA_NOTAS, HEADERS_NOTAS } from '@/lib/notaCredito';
import { appendRowObj, asegurarHoja } from '@/lib/sheets';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

// ══ Las 3 de la tarde: sacar el CAE y mandarle la factura al cliente ════════════════
//
// Corre a las 18 UTC, que son las 15 de Argentina todo el año (acá no hay horario de
// verano). Pasó por las 8:15, por el mediodía y ahora por las 15, y el motivo del último
// movimiento es el que importa:
//
// El cierre de entregas de las 14 (api/cron/cierre-entregas) factura todo lo que el
// reparto no confirmó. Corriendo al mediodía, este barrido pasaba DOS HORAS ANTES de esa
// tanda, así que esos comprobantes recién se autorizaban y se mandaban al día siguiente —
// y el mail del día los informaba con 24 horas de atraso. Marcos lo vio el 9-dic-2026 con
// un comprobante de Mamina: "entiendo que se factura a las 14, quizás este mail debería
// salir después de esa hora".
//
// Lo que cuesta: un cliente que se factura a la mañana (los diferidos de las 8) ahora
// recibe su PDF a las 15 y no al mediodía. La factura se EMITE igual a la mañana —el
// número y la fecha son los de las 8— y eso es lo que pedían los que piden factura
// temprano. Lo que se mueve es cuándo les llega el mail.
//
// Y arrastró a `cae-pendientes`, que corre media hora después (15:30). Ese aviso dice qué
// sigue sin CAE, así que tiene que correr DESPUÉS de esto o avisaría de comprobantes que
// este barrido está por destrabar.
//
// Lo que NO es: la forma de diferir un comprobante. Eso se intentó —emitir sin CAE y
// autorizarlo acá a la mañana— y no se puede: Xubio asigna el número al crear el
// comprobante y AFIP autoriza los números en orden, así que cualquier factura emitida
// después dejaba a la diferida sin poder autorizarse nunca. Un cliente que tiene que
// recibir su factura a la mañana no se factura a la tarde: se factura a la mañana.
//
// Lo que reemplaza: Marcos entraba a Xubio los lunes y los jueves a las 9 de la mañana a
// apretar, factura por factura, "Obtener Comp. Electrónico" y "Enviar por email". Eso no
// podía automatizarse porque en el código estaba anotado que la API de Xubio no lo
// permitía. Era falso: los dos endpoints existen (ver lib/xubio.ts).
//
// Corre TODOS los días y no dos veces por semana. El motivo de los lunes y jueves era que
// esos días Marcos entraba, no que las facturas lo necesitaran: una factura sin CAE no
// existe para AFIP, y cuanto más se acumula peor, porque pasado un tiempo la numeración
// correlativa ya no deja autorizar una vieja sin tocar las posteriores.
//
// ── Las dos protecciones que tiene ──
//
//  · `ver=1` muestra qué haría —qué facturas y a qué direcciones— sin tocar nada.
//  · El mail va SOLO a la dirección de la ficha del cliente. Si no tiene, no se manda y se
//    informa: mandar la factura de un cliente a la casilla de otro es peor que no mandarla.
const DIAS_ATRAS = 10;

// Hasta cuántas por corrida. Es un tope de seguridad: si algún día se acumularan cien, es
// preferible que salgan en varias vueltas a que una corrida larga se corte por la mitad
// sin que nadie sepa dónde quedó.
const TOPE = 40;

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  const cronSecret = process.env.CRON_SECRET;
  const esCron = !cronSecret || authHeader === `Bearer ${cronSecret}`;
  if (!esCron && !(await isAdmin())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const url = new URL(req.url);
  const soloVer = url.searchParams.get('ver') === '1';
  // `sinMail=1` saca el CAE y no manda nada. Sirve para el día que haya que autorizar algo
  // viejo sin volver a mandarle la factura al cliente.
  const sinMail = url.searchParams.get('sinMail') === '1';
  const dias = Math.min(60, Math.max(1, Number(url.searchParams.get('dias')) || DIAS_ATRAS));
  // `numero=A-00002-00001055` hace UNA sola. Es para probar: la primera vez que la app le
  // escribe a un cliente conviene elegir a cuál, no enterarse después.
  const soloNumero = String(url.searchParams.get('numero') || '').trim();
  // `mailA=` manda la prueba a UNA dirección nuestra en vez de a la del cliente. Desde
  // Xubio le dijeron a Marcos que por API no se puede mandar el comprobante por mail, y el
  // swagger público dice que sí (POST /enviarTransaccionPorMail). Una de las dos cosas es
  // falsa y se averigua con UNA llamada — pero no a costa de un cliente.
  const mailA = String(url.searchParams.get('mailA') || '').trim();

  try {
    const hoy = fechaArgentinaHoy();
    const desde = new Date(Date.parse(`${hoy}T12:00:00Z`) - dias * 86400000).toISOString().slice(0, 10);

    const [comps, clientes, config, emitidas, notas] = await Promise.all([
      getComprobantes(desde, hoy),
      readSheet<ClienteVenta>('Clientes').catch(() => [] as ClienteVenta[]),
      readSheet<ConfigItem>('Configuracion').catch(() => [] as ConfigItem[]),
      readSheet<FacturaEmitida>(HOJA_CAE).catch(() => [] as FacturaEmitida[]),
      leerNotas(),
    ]);

    // La ficha del cliente, buscada por el nombre con el que se factura en Xubio: sin
    // acentos, sin mayúsculas y sin espacios de más, que es como varía escrito entre la
    // planilla y Xubio.
    const norm = (x: string) => String(x || '').trim().toUpperCase()
      .normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ');
    const porNombre = new Map(clientes.map((c) => [norm(String(c.nombre_xubio || c.nombre_display || '')), c]));

    const claveNum = (x: any) => String(x || '').replace(/[\s-]/g, '').replace(/0+(\d)/g, '$1').toUpperCase();

    // ── Qué busca esta red de seguridad ─────────────────────────────────
    //
    // Ya no es quien hace el trabajo: el CAE y el mail salen al emitir (ver
    // lib/facturacionEmitir.ts). Esto barre lo que quedó a medias por una falla puntual.
    //
    // Y mirar solo el CAE no alcanzaba — lo marcó Marcos. Las facturas A se autorizan solas
    // al emitirse, así que lo único que puede quedar colgado es el MAIL, que es justo lo
    // que un filtro por CAE no ve: la factura tiene CAE y la red de seguridad la saltea
    // para siempre. Por eso se cruza contra el registro de envíos.
    //
    // Las B quedan afuera: su punto de venta no es electrónico, no llevan CAE y no se le
    // mandan al cliente. Reintentarlas todos los días era un mail de error diario por algo
    // que no hay que hacer.
    // Las notas de crédito entran en este barrido sin haberse buscado: se filtra por letra
    // A y una NC también es A. Está bien que entren —una NC sin CAE tampoco existe para
    // AFIP— pero desde que se envían al emitirse (ver lib/completarComprobante.ts) hay que
    // mirar TAMBIÉN su registro, que es la hoja NotasCredito y no la de facturas. Sin esto,
    // al cliente le llegaría de nuevo al día siguiente la misma nota.
    const enviadas = new Set([
      ...emitidas.filter((e) => String(e.mail_enviado || '').includes('@')).map((e) => claveNum(e.numero)),
      ...notas.filter((n) => String((n as any).mail_enviado || '').includes('@')).map((n) => claveNum(n.numero_nc)),
    ]);
    // Para llamar a cada cosa por su nombre en el aviso, y para anotar el envío donde va.
    const esNotaDeCredito = new Set(notas.map((n) => claveNum(n.numero_nc)).filter(Boolean));
    const esA = (c: any) => /^A/i.test(String(c?.numeroDocumento || '').trim());
    const sinCae = (soloNumero
      // Con un número puntual se agarra ese aunque ya esté todo hecho: así se puede usar
      // para (re)mandar una factura por mail cuando alguien lo pide.
      ? comps.filter((c: any) => claveNum(c?.numeroDocumento) === claveNum(soloNumero))
      : comps.filter((c: any) => esA(c)
        && (!String(c?.cae || c?.CAE || '').trim() || !enviadas.has(claveNum(c?.numeroDocumento)))))
      .sort((a: any, b: any) => String(a?.fecha).localeCompare(String(b?.fecha)))
      .slice(0, soloNumero ? 1 : TOPE);
    if (soloNumero && !sinCae.length) {
      return NextResponse.json({
        ok: false,
        error: `No se encontró ${soloNumero} en los últimos ${dias} días. Probá con &dias=60.`,
      }, { status: 404 });
    }

    const plan = sinCae.map((c: any) => {
      const cli = porNombre.get(norm(String(c?.cliente?.nombre || '')));
      // Si es nota de credito y el cliente tiene una direccion propia para NC, va ahi. Se
      // decide ACA, antes de armar el plan, porque `esNC` ya se calcula en este mismo map.
      const esNotaC = Number(c?.tipo) !== 1 || esNotaDeCredito.has(claveNum(c?.numeroDocumento));
      const m = esNotaC ? mailParaNotaCredito(cli) : mailDelCliente(cli);
      return {
        transaccionid: Number(c?.transaccionid) || 0,
        numero: String(c?.numeroDocumento || ''),
        fecha: String(c?.fecha || '').slice(0, 10),
        tipo: Number(c?.tipo) || 0,
        cliente: String(c?.cliente?.nombre || ''),
        importe: Math.round(Number(c?.importetotal) || 0),
        mail: m.emails.join(', '),
        mails: m.emails,
        // Copias nuestras de la ficha. Van en el mismo envío que el del cliente —así lo que
        // nos llega es exactamente lo que recibió él— pero NO cuentan como "le llegó": el
        // registro de envíos se guía por la dirección del cliente para decidir si reintentar.
        copias: direccionesDeMail((cli as any)?.email_copia_comprobante).filter((x) => !m.emails.includes(x)),
        mailDe: m.de,
        esNC: esNotaC,
      };
    });

    if (soloVer) {
      return NextResponse.json({
        ok: true, simulacion: true, desde, hasta: hoy,
        comprobantesLeidos: comps.length,
        sinCae: plan.length,
        sinMailCargado: plan.filter((p) => !p.mail).map((p) => `${p.numero} — ${p.cliente}`),
        plan,
      });
    }

    const hechos: any[] = [];
    const errores: string[] = [];
    // Notas de crédito que estaban emitidas en Xubio y no en nuestra hoja, y que este
    // barrido acaba de registrar. Van en el aviso porque es un dato que se pierde: son
    // comprobantes que la app no conocía.
    const huerfanas: string[] = [];
    for (const p of plan) {
      if (!p.transaccionid) { errores.push(`${p.numero}: sin transaccionid, no se puede autorizar.`); continue; }

      // Si ya lo tiene —caso de una prueba puntual— no se vuelve a pedir: pedir un CAE dos
      // veces es pedirle a AFIP que autorice algo que ya autorizó.
      const yaTiene = String((comps.find((c: any) => Number(c?.transaccionid) === p.transaccionid) as any)?.cae
        || (comps.find((c: any) => Number(c?.transaccionid) === p.transaccionid) as any)?.CAE || '').trim();
      const cae = yaTiene ? { ok: true as const, cae: yaTiene } : await solicitarCae(p.transaccionid);
      if (!cae.ok) { errores.push(`${p.numero} (${p.cliente}): ${cae.error}`); continue; }

      // El mail va DESPUÉS del CAE y solo si el CAE salió: mandarle al cliente un PDF sin
      // autorizar es mandarle algo que no es una factura.
      // `mailA` es la prueba a una direccion nuestra: pisa las del cliente, no se suma.
      const destinos = mailA ? [mailA] : p.mails;
      const destino = destinos.join(', ');
      let mail: { ok: boolean; error?: string } = { ok: false, error: 'no se intentó' };
      if (!sinMail && destinos.length) {
        mail = await enviarComprobantePorMail({
          transaccionid: p.transaccionid,
          // Sin copias cuando es la prueba a una dirección nuestra: ahí no hay cliente que
          // copiar, y mandarla dos veces al mismo lado solo confunde.
          destinatarios: mailA ? destinos : [...destinos, ...(p.copias || [])],
        });
        if (!mail.ok) errores.push(`${p.numero} (${p.cliente}): CAE OK pero el mail falló — ${mail.error}`);
        // Llegó a unas y a otras no: no es un fracaso, pero hay que saber a cuál falta.
        else if ((mail as any).error) errores.push(`${p.numero} (${p.cliente}): ${(mail as any).error}`);
      } else if (!sinMail && !destinos.length) {
        errores.push(`${p.numero} (${p.cliente}): CAE OK pero el cliente no tiene mail cargado.`);
      }

      // Queda anotado el envío: si no, esta misma red de seguridad vuelve a mandar la
      // misma factura mañana, y al cliente le llega dos veces.
      if (mail.ok && !mailA) {
        // Cada comprobante se anota en SU registro. Una nota de crédito escrita en la hoja
        // de facturas emitidas contaría como facturación del día, que es justo lo contrario
        // de lo que es.
        // A quién llegó de verdad, que con varias direcciones no es siempre a todas.
        const llegoA = ((mail as any).enviados?.length ? (mail as any).enviados : destinos).join(', ');
        if (p.esNC) {
          // ── Por qué hay que mirar si la fila existía ───────────────────────────────
          //
          // `updateRow` devuelve false cuando no encuentra la fila, y hasta hoy ese false
          // se descartaba. Una nota de crédito emitida DIRECTO EN XUBIO —no desde la app—
          // no tiene fila en esta hoja, así que el envío no se podía anotar en ningún
          // lado: al día siguiente el barrido la veía igual de "sin enviar" y se la volvía
          // a mandar al cliente. Y al otro. Mientras entrara en los 10 días que mira.
          //
          // Pasó de verdad: el 10-dic-2026 este barrido "destrabó" seis —A-00002-00000072,
          // 75, 76, 79, 80 y 81— que son exactamente las seis que no están en la hoja.
          //
          // Entonces, si no había fila, se crea con lo que Xubio ya nos dio. Queda anotado
          // el envío (que era el problema) y de paso la nota deja de ser huérfana. Los
          // campos que solo conoce la app —contra qué factura, el id_control, el neto— van
          // vacíos: inventarlos sería peor que no tenerlos.
          const anotada = await updateRow(HOJA_NOTAS, 'numero_nc', p.numero, { cae: cae.cae, mail_enviado: llegoA }).catch(() => false);
          if (!anotada) {
            try {
              await asegurarHoja(HOJA_NOTAS, HEADERS_NOTAS);
              await appendRowObj(HOJA_NOTAS, {
                numero_nc: p.numero, numero_factura: '', id_control: '', cliente: p.cliente,
                fecha: p.fecha, importe: p.importe, importe_neto: '',
                cae: cae.cae, mail_enviado: llegoA, transaccionid: p.transaccionid,
                detalle: 'Emitida fuera de la app — registrada por el barrido de CAE',
                usuario: 'cron/cae-y-mail', fecha_carga: new Date().toISOString(), estado: 'emitida',
              });
              huerfanas.push(`${p.numero} (${p.cliente})`);
            } catch (e: any) {
              // Si ni siquiera se pudo registrar, hay que saberlo: si no, mañana se vuelve
              // a mandar sola y nadie se entera hasta que se queja el cliente.
              errores.push(`${p.numero} (${p.cliente}): se envió pero NO se pudo registrar el envío — ${e?.message || 'error al escribir'}. Mañana se volvería a mandar.`);
            }
          }
        } else {
          await registrarEmitidas([{ cliente: p.cliente, numero: p.numero, cae: cae.cae, fechaVenta: p.fecha, mailEnviado: llegoA }]);
        }
      }
      hechos.push({ numero: p.numero, esNC: p.esNC, cliente: p.cliente, fecha: p.fecha, importe: p.importe, cae: cae.cae, mail: mail.ok ? destino : null, errorMail: mail.ok ? null : mail.error });
    }

    // ── Lo que se facturó HOY, lo haya tocado este barrido o no ──────────────────────
    //
    // Marcos, 10-dic-2026: "raro esto, hoy se facturó a La Gallega temprano", sobre un mail
    // que decía "0 autorizados y enviados" y "no quedó nada pendiente".
    //
    // Las dos frases eran ciertas y las dos se leían mal. Desde que el CAE y el mail salen
    // al emitir (lib/facturacionEmitir.ts), este barrido es una RED DE SEGURIDAD: cuenta lo
    // que tuvo que arreglar, y cuando todo salió bien tiene cero para contar. O sea que el
    // día que mejor funciona todo es el día que el mail parece decir que no se facturó
    // nada. La factura de La Gallega salió a las 8 con su CAE y su mail, y por eso no
    // aparecía: no había nada que destrabar.
    //
    // Así que el mail pasa a contar el DÍA y no el barrido. Sale de los dos registros
    // —facturas y notas— que son los mismos que escribe la emisión, no de una cuenta
    // aparte: si saliera de otro lado, podrían no coincidir.
    const esDeHoy = (f: any) => String(f || '').slice(0, 10) === hoy;
    const facturadoHoy = [
      ...emitidas.filter((e) => esDeHoy(e.fecha_emision)).map((e) => ({
        numero: String(e.numero || ''), cliente: String(e.cliente || ''),
        fecha: String(e.fecha_venta || hoy), esNC: false,
        mail: String(e.mail_enviado || ''), importe: 0,
      })),
      ...notas.filter((n) => esDeHoy((n as any).fecha_carga)).map((n) => ({
        numero: String(n.numero_nc || ''), cliente: String(n.cliente || ''),
        fecha: String(n.fecha || hoy), esNC: true,
        mail: String((n as any).mail_enviado || ''), importe: Math.round(Number(n.importe) || 0),
      })),
    ];
    // Lo que este barrido destrabó ya está en `hechos`: si un comprobante de hoy aparece en
    // los dos lados, se marca y no se lista dos veces.
    const destrabadoHoy = new Set(hechos.map((h) => claveNum(h.numero)));

    if ((hechos.length || errores.length || facturadoHoy.length) && process.env.RESEND_API_KEY) {
      const para = destinatariosDe('email_cuentas_por_cobrar', config as any);
      // ── Las últimas 24 horas arriba ───────────────────────────────────────────────
      //
      // El barrido mira diez días hacia atrás, pero el aviso es diario y lo que se quiere
      // ver es lo del día. Pedido de Marcos (4-dic-2026): "que contenga solo lo de las
      // últimas 24hs".
      //
      // Un comprobante trae la fecha sin hora, así que "las últimas 24 horas" son ayer y
      // hoy. Lo más viejo no se esconde —son comprobantes que de verdad salieron a un
      // cliente y callarlos sería peor que la lista larga— pero va en una sola línea abajo
      // en vez de mezclado con lo del día.
      const ayer = new Date(Date.parse(`${hoy}T12:00:00Z`) - 86400000).toISOString().slice(0, 10);
      const delDia = hechos.filter((h) => String(h.fecha || '') >= ayer);
      const viejos = hechos.filter((h) => String(h.fecha || '') < ayer);
      const fmtDia = (f: string) => { const [, m, d] = String(f || '').split('-'); return d ? `${d}/${m}` : (f || '—'); };
      const fmt$ = (n: number) => '$' + Math.round(Number(n) || 0).toLocaleString('es-AR');
      await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: 'Xavia App <ventas@xavia.com.ar>',
          to: para,
          // El asunto cuenta el día, que es lo que se quiere saber de un vistazo. Antes
          // contaba lo que el barrido había arreglado, y "0 autorizados" el día que todo
          // salió bien se lee como "hoy no se facturó".
          subject: errores.length
            ? `Comprobantes: ${facturadoHoy.length} del día y ${errores.length} con problema`
            : `Comprobantes del día: ${facturadoHoy.length}`,
          html: `<div style="font-family:system-ui,Arial,sans-serif;color:#111;max-width:620px">
            <h2 style="margin:0 0 2px;font-size:18px">CAE y envío de comprobantes — ${hoy}</h2>
            <p style="margin:0 0 12px;font-size:11.5px;color:#9ca3af">
              Las de ayer y hoy. La fecha de cada línea es la del comprobante, no la del envío.
            </p>
            ${errores.length ? `<div style="background:#fef2f2;border:1px solid #fecaca;border-radius:8px;padding:12px 14px;margin-bottom:14px">
              <div style="font-size:14px;font-weight:800;color:#b91c1c;margin-bottom:6px">${errores.length} para mirar</div>
              <ul style="margin:0;padding-left:18px;font-size:12.5px;color:#7f1d1d;line-height:1.6">${errores.map((e) => `<li>${e}</li>`).join('')}</ul>
            </div>` : ''}
            ${facturadoHoy.length ? `<p style="margin:0 0 6px;font-size:13px;color:#374151">Facturado hoy:</p>
            <ul style="margin:0 0 12px;padding-left:18px;font-size:12.5px;color:#374151;line-height:1.6">
              ${facturadoHoy.map((h) => `<li>${h.esNC ? '<strong>NC</strong> ' : ''}${h.numero} — ${h.cliente}${h.importe ? ` · ${fmt$(h.importe)}` : ''}${
                h.mail ? ` → ${h.mail}` : ' <span style="color:#b45309">(sin mail registrado)</span>'
              }${destrabadoHoy.has(claveNum(h.numero)) ? ' <span style="color:#9ca3af">· lo destrabó este barrido</span>' : ''}</li>`).join('')}
            </ul>` : '<p style="margin:0 0 12px;font-size:13px;color:#6b7280">Hoy no se emitió ningún comprobante.</p>'}
            ${huerfanas.length ? `<p style="margin:0 0 12px;font-size:12px;color:#92400e;background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:8px 10px;line-height:1.55">
              ${huerfanas.length} nota(s) de crédito estaban emitidas en Xubio y no en la app, así que su envío no se podía anotar
              y se le volvían a mandar al cliente todos los días. Quedaron registradas: ${huerfanas.join(' · ')}.
            </p>` : ''}
            ${delDia.length ? `<p style="margin:0 0 6px;font-size:13px;color:#374151">Lo que destrabó este barrido:</p>
            <ul style="margin:0;padding-left:18px;font-size:12.5px;color:#374151;line-height:1.6">
              ${delDia.map((h) => `<li><strong style="color:#111">${fmtDia(h.fecha)}</strong> · ${h.esNC ? '<strong>NC</strong> ' : ''}${h.numero} — ${h.cliente} · ${fmt$(h.importe)}${h.mail ? ` → ${h.mail}` : ' <span style="color:#b45309">(sin mail)</span>'}</li>`).join('')}
            </ul>` : ''}
            ${viejos.length ? `<p style="margin:12px 0 0;font-size:11.5px;color:#9ca3af;line-height:1.55">
              Además se destrabaron ${viejos.length} de días anteriores, que estaban sin autorizar o sin enviar:
              ${viejos.map((h) => `${fmtDia(h.fecha)} ${h.numero}`).join(' · ')}.
            </p>` : ''}
          </div>`,
        }),
      }).catch((e) => console.error('[cron/cae-y-mail] no se pudo avisar:', e));
    }

    return NextResponse.json({ ok: true, hoy, autorizadas: hechos.length, errores, hechos });
  } catch (err: any) {
    console.error('[cron/cae-y-mail]', err);
    return NextResponse.json({ error: err?.message || 'server_error' }, { status: 500 });
  }
}
