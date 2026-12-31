import { NextRequest, NextResponse } from 'next/server';
import { isAdmin } from '@/lib/auth';
import { readSheet, updateRow } from '@/lib/sheets';
import { delReloj } from '@/lib/cronAuth';
import { desdeElReporte, salioDespues, reenviosDe, CLAVE_ULTIMO_REPORTE } from '@/lib/ventanaReporte';
import type { ClienteVenta, ConfigItem } from '@/lib/types';
import { getComprobantes, solicitarCae, enviarComprobantePorMail, leerComprobante } from '@/lib/xubio';
import { mailDelCliente, mailParaNotaCredito } from '@/lib/remitos';
import { registrarEmitidas } from '@/lib/caePendientes';
import { direccionesDeMail } from '@/lib/recordatoriosCobro';
import { fechaArgentinaHoy } from '@/lib/ocupacion';
import { textoMailComprobante } from '@/lib/completarComprobante';
import { destinatariosDe } from '@/lib/avisosConfig';
import { HOJA_CAE, type FacturaEmitida } from '@/lib/caePendientes';
import { leerNotas, HOJA_NOTAS, HEADERS_NOTAS, ORIGEN_NC } from '@/lib/notaCredito';
import { encolarNota, leerPendientes, yaAnotada, avisarPendientes } from '@/lib/notasPendientes';
import { appendRowObj, asegurarHoja } from '@/lib/sheets';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

// ══ Las 4 de la tarde: sacar el CAE y mandarle la factura al cliente ════════════════
//
// Corre a las 19 UTC, que son las 16 de Argentina todo el año (acá no hay horario de
// verano). Marcos, 30-dic-2026: "que me llegue solo un reporte por día, y al finalizar el
// día, 16hs". Vercel lo dispara en algún momento de esa hora, no en punto. El reporte sale
// solo de esta corrida: reenviar una factura a mano mandaba otro, a cualquier hora.
//
// Antes pasó por las 8:15, por el mediodía y por las 15. Por qué no va más temprano:
//
// El cierre de entregas de las 14 (api/cron/cierre-entregas) factura todo lo que el
// reparto no confirmó. Corriendo al mediodía, este barrido pasaba DOS HORAS ANTES de esa
// tanda, así que esos comprobantes recién se autorizaban y se mandaban al día siguiente —
// y el mail del día los informaba con 24 horas de atraso. Marcos lo vio el 9-dic-2026 con
// un comprobante de Mamina: "entiendo que se factura a las 14, quizás este mail debería
// salir después de esa hora".
//
// Lo que cuesta: un cliente que se factura a la mañana (los diferidos de las 8) ahora
// recibe su PDF a las 16 y no al mediodía. La factura se EMITE igual a la mañana —el
// número y la fecha son los de las 8— y eso es lo que pedían los que piden factura
// temprano. Lo que se mueve es cuándo les llega el mail.
//
// Y arrastró a `cae-pendientes`, que corre media hora después (16:30). Ese aviso dice qué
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
// ── Sí le escribe al cliente, y el aviso tiene que dejar verlo ─────────────────────
//
// El 10-dic-2026 esto estuvo unas horas sin mandar nada, porque Marcos vio que se estaban
// remandando notas de crédito viejas ("no mandes más nada a los clientes, que estamos
// mandando cualquier cosa"). La causa era otra y ya está arreglada: una NC emitida fuera de
// la app no tenía fila donde anotar el envío, así que el barrido la veía pendiente todos
// los días. Con eso resuelto, volvió a enviar — "dejá la emisión de CAE y envío automático
// de todos los comprobantes" — con una condición: el aviso diario tiene que mostrar POR QUÉ
// salió cada uno y QUÉ tiene adentro.
//
// Esa es la parte que importa y no es decorativa. Un envío automático que nadie puede
// revisar es exactamente lo que hizo falta apagar de apuro: el problema no fue que mandara,
// fue que mandaba sin que se viera qué.
const BASE_APP = 'https://xavia-self.vercel.app';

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

  // El reporte es UNO por día y sale de la corrida automática. `reporte=1` lo pide a mano.
  const mandaReporte = (delReloj(req).es && !soloNumero)
    || url.searchParams.get('reporte') === '1';

  try {
    const inicio = new Date();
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
    // Comprobantes a los que este barrido les sacó el CAE y NO les mandó nada al cliente.
    // Comprobantes de hoy que existen en Xubio y no en los registros de la app.
    const fueraDeLaApp: string[] = [];
    // Notas que este barrido dejó anotadas para que administración las apruebe.
    const enEspera: string[] = [];
    // ── Las notas de crédito ya no se mandan solas ─────────────────────────
    //
    // Este barrido existe para que no quede un comprobante sin CAE ni sin enviar. Con las
    // notas de crédito eso se volvió en contra: una nota emitida DIRECTO EN XUBIO —que la
    // app no pidió ni conoce— entraba igual, se autorizaba y se le mandaba al cliente.
    //
    // El 14-dic-2026 Compras de DAVID ROSENTAL escribió: "notamos que se están mandando
    // notas de créditos de facturas que ya están pagas al correo de pagos — por favor no
    // enviar notas de créditos que no se solicitan". Las dos que recibieron
    // (A-00002-00000075 y 76) salieron por acá.
    //
    // Ahora se anotan y se avisa. El CAE tampoco se pide: pedirlo sería hacer el acto
    // fiscal que justamente hay que aprobar.
    //
    // Las FACTURAS siguen igual. La compuerta es solo para las notas de crédito, que son
    // las que le llegan al cliente sin que las haya pedido.
    const yaEnCola = await leerPendientes();
    const recienAnotadas: { cliente: string; detalle: string; numero_factura: string; importe: any; tipo: string }[] = [];

    for (const p of plan) {
      if (!p.transaccionid) { errores.push(`${p.numero}: sin transaccionid, no se puede autorizar.`); continue; }

      if (p.esNC) {
        // Ya anotada: no se vuelve a encolar la misma todas las noches, ni reaparece una
        // que alguien ya decidió no mandar.
        if (yaAnotada(yaEnCola, p.numero, p.transaccionid)) continue;
        const idPedido = await encolarNota({
          tipo: 'enviar',
          numero_nc: p.numero,
          cliente: p.cliente,
          importe: p.importe,
          detalle: 'Emitida directo en Xubio, no desde la app',
          transaccionid: p.transaccionid,
          mails: p.mails,
          pedido_por: 'cron/cae-y-mail',
        });
        if (idPedido) {
          recienAnotadas.push({ cliente: p.cliente, detalle: 'Emitida directo en Xubio, no desde la app', numero_factura: '', importe: p.importe, tipo: 'enviar' });
          enEspera.push(`${p.numero} (${p.cliente}) — anotada para aprobar; al cliente no se le mandó nada.`);
        } else {
          errores.push(`${p.numero} (${p.cliente}): no se pudo anotar para aprobar.`);
        }
        continue;
      }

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
          // El mismo sobre que cuando sale en el momento: el cliente no tiene por qué
          // recibir un mail distinto según por qué camino se le mandó el comprobante.
          // Siempre factura: las NC salen por arriba con `continue` y nunca llegan acá.
          ...textoMailComprobante(String(p.numero || ''), 'factura'),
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
                origen: ORIGEN_NC.barrido,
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

    // Un aviso por corrida, con todas juntas: una nota encontrada de madrugada no puede
    // esperar al resumen de la mañana, y seis avisos sueltos no los lee nadie.
    await avisarPendientes(recienAnotadas);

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
    const fmtDia = (f: string) => { const [, m, d] = String(f || '').split('-'); return d ? `${d}/${m}` : (f || '—'); };
    const fmt$ = (n: number) => '$' + Math.round(Number(n) || 0).toLocaleString('es-AR');
    // ── Lo que salió desde el reporte anterior ───────────────────────────
    //
    // La ventana era "ayer y hoy" para no perder lo emitido después de la corrida, y por eso
    // cada comprobante aparecía dos días seguidos. Ahora arranca donde terminó el reporte
    // anterior, con hora: no se pierde nada y no se repite nada.
    const desdeReporte = desdeElReporte(config, inicio);
    const diaDesde = new Date(desdeReporte - 3 * 3600000).toISOString().slice(0, 10);
    const esDeHoy = (f: any) => salioDespues(f, desdeReporte);
    // Una fila por comprobante, y vale la última, que es la que tiene el envío.
    const deLaVentana = new Map<string, FacturaEmitida>();
    for (const e of emitidas) if (esDeHoy(e.fecha_emision)) deLaVentana.set(claveNum(e.numero) || String(e.id_emision), e);
    const reenviadas = reenviosDe(emitidas, desdeReporte, claveNum);
    // El transaccionid por número, para poder linkear cada comprobante a su pantalla. Sale
    // de lo que Xubio ya devolvió en esta misma corrida: nuestras hojas no lo guardan todas
    // —FacturasEmitidas no tiene la columna— y pedirlo de nuevo sería otra vuelta a la API.
    const idPorNumero = new Map<string, number>(
      comps.map((c: any) => [claveNum(c?.numeroDocumento), Number(c?.transaccionid) || 0]),
    );
    // El importe que Xubio dice, que es el que le llegó al cliente: con IVA. El de nuestra
    // hoja es el que la app calculó, y en un cliente A son dos números distintos.
    const importePorNumero = new Map<string, number>(
      comps.map((c: any) => [claveNum(c?.numeroDocumento), Math.round(Math.abs(Number(c?.importetotal) || 0))]),
    );
    const facturadoHoy = [
      ...[...deLaVentana.values()].map((e) => ({
        numero: String(e.numero || ''), cliente: String(e.cliente || ''),
        fecha: String(e.fecha_venta || hoy), esNC: false,
        mail: String(e.mail_enviado || ''),
        importe: importePorNumero.get(claveNum(e.numero)) || 0,
      })),
      ...notas.filter((n) => esDeHoy((n as any).fecha_carga)).map((n) => ({
        numero: String(n.numero_nc || ''), cliente: String(n.cliente || ''),
        fecha: String(n.fecha || hoy), esNC: true,
        mail: String((n as any).mail_enviado || ''),
        importe: importePorNumero.get(claveNum(n.numero_nc)) || Math.round(Number(n.importe) || 0),
      })),
    ];
    // ── Y lo que se emitió hoy directo en Xubio ──────────────────────────────────────
    //
    // Los dos registros de arriba son los de la app: solo saben de lo que salió por la app.
    // Un comprobante hecho a mano en Xubio no está en ninguno — y son justamente los que
    // nadie va a ver, porque no dejan rastro de este lado. Como la lista es para saber qué
    // se mandó, la fuente tiene que ser Xubio, que es donde existen todos.
    // Contra TODO lo que la app conoce y no solo lo de esta ventana: si no, lo de ayer
    // volvería a entrar por acá como si fuera de afuera.
    const yaListado = new Set([...emitidas.map((e) => claveNum(e.numero)), ...notas.map((n) => claveNum(n.numero_nc))]);
    for (const c of comps as any[]) {
      // Xubio da la fecha sin hora, así que uno del día del corte puede salir dos veces.
      if (String(c?.fecha || '').slice(0, 10) < diaDesde) continue;
      const nro = String(c?.numeroDocumento || '');
      if (!nro || yaListado.has(claveNum(nro))) continue;
      yaListado.add(claveNum(nro));
      facturadoHoy.push({
        numero: nro, cliente: String(c?.cliente?.nombre || ''),
        fecha: String(c?.fecha || hoy),
        esNC: Number(c?.tipo) === 3 || esNotaDeCredito.has(claveNum(nro)),
        // Vacío de verdad: la app no tiene registro de que se haya enviado. Decir "no se
        // le envió" sería afirmar algo que no sabemos — pudo mandarse desde Xubio a mano.
        mail: '', importe: Math.round(Math.abs(Number(c?.importetotal) || 0)),
      });
      fueraDeLaApp.push(nro);
    }
    // Lo que mandó esta misma corrida todavía no está en lo que se leyó al empezar.
    for (const h of facturadoHoy) {
      const mandado = hechos.find((x) => claveNum(x.numero) === claveNum(h.numero))?.mail;
      if (mandado) h.mail = mandado;
    }
    facturadoHoy.sort((a, b) => Number(a.esNC) - Number(b.esNC) || a.numero.localeCompare(b.numero));

    // ── Qué tiene adentro cada uno ───────────────────────────────────────────────────
    //
    // Marcos, 10-dic-2026: "avisame en este resumen de esos envíos para al menos poder ver
    // por qué se enviaron, y qué tienen adentro (cantidad de unidades x producto)".
    //
    // El número y el importe dicen que salió algo; no dicen si salió BIEN. Una factura con
    // el doble de rúcula y una correcta se ven igual hasta que alguien abre el renglón, y
    // hasta hoy abrirlo era entrar a Xubio y buscarla. Con el detalle en el mail, el
    // control se hace leyendo el mail, que es lo único que de verdad se hace todos los días.
    //
    // La lista se pide de a una a Xubio porque el listado de comprobantes no trae los
    // renglones. Son pocas por día; igual hay un tope, porque si un día fueran cincuenta es
    // preferible un mail incompleto a una corrida que se corta por timeout y no avisa nada.
    const TOPE_DETALLE = 25;
    const detallePorNumero = new Map<string, { producto: string; cantidad: number }[]>();
    for (const h of facturadoHoy.slice(0, TOPE_DETALLE)) {
      const id = idPorNumero.get(claveNum(h.numero)) || 0;
      if (!id) continue;
      try {
        const bean: any = await leerComprobante(id);
        const items: any[] = Array.isArray(bean?.transaccionProductoItems) ? bean.transaccionProductoItems : [];
        if (!items.length) continue;
        // Se agrupa por producto: Xubio puede traer el mismo artículo en varios renglones y
        // lo que se quiere leer de un vistazo es cuánto de cada cosa, no cuántas líneas.
        const porProd = new Map<string, number>();
        for (const it of items) {
          const nombre = String(it?.producto?.nombre || it?.descripcion || '—').trim();
          porProd.set(nombre, (porProd.get(nombre) || 0) + (Number(it?.cantidad) || 0));
        }
        detallePorNumero.set(claveNum(h.numero), [...porProd.entries()]
          .map(([producto, cantidad]) => ({ producto, cantidad }))
          .sort((a, b) => b.cantidad - a.cantidad));
      } catch { /* sin detalle, el resto del aviso sale igual */ }
    }

    // Por qué salió cada uno. No es un adorno: "lo emitió la app hoy" y "estaba sin enviar
    // de hace cuatro días y lo destrabó el barrido" son dos situaciones distintas, y la
    // segunda es la que hay que mirar.
    const porQue = (h: { numero: string; esNC: boolean }) => {
      if (destrabadoHoy.has(claveNum(h.numero))) {
        const d = hechos.find((x) => claveNum(x.numero) === claveNum(h.numero));
        const cuando = d && String(d.fecha || '') < hoy ? ` del ${fmtDia(d.fecha)}` : '';
        return `estaba sin CAE o sin enviar${cuando} y lo destrabó este barrido`;
      }
      if (fueraDeLaApp.includes(h.numero)) return 'se emitió directo en Xubio, fuera de la app';
      if (reenviadas.has(claveNum(h.numero))) return 'ya estaba emitida: se le volvió a mandar';
      return h.esNC ? 'nota de crédito emitida desde la app' : 'se emitió desde la app';
    };

    // Cada comprobante, linkeado a su detalle. Marcos, 10-dic-2026: "dejame hacer click en
    // cada una para ver qué tiene". Sin el id no hay link: se muestra el número pelado en
    // vez de un link roto.
    const linkDe = (numero: string) => {
      const id = idPorNumero.get(claveNum(numero)) || 0;
      return id ? `${BASE_APP}/facturacion/comprobante/${id}` : '';
    };
    // Lo que este barrido destrabó ya está en `hechos`: si un comprobante de hoy aparece en
    // los dos lados, se marca y no se lista dos veces.
    const destrabadoHoy = new Set(hechos.map((h) => claveNum(h.numero)));

    let reporte: 'enviado' | 'fallo' | 'no' = 'no';
    if (mandaReporte && (hechos.length || errores.length || facturadoHoy.length) && process.env.RESEND_API_KEY) {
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
      const res = await fetch('https://api.resend.com/emails', {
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
              Todo lo que salió desde el reporte anterior.
            </p>
            ${errores.length ? `<div style="background:#fef2f2;border:1px solid #fecaca;border-radius:8px;padding:12px 14px;margin-bottom:14px">
              <div style="font-size:14px;font-weight:800;color:#b91c1c;margin-bottom:6px">${errores.length} para mirar</div>
              <ul style="margin:0;padding-left:18px;font-size:12.5px;color:#7f1d1d;line-height:1.6">${errores.map((e) => `<li>${e}</li>`).join('')}</ul>
            </div>` : ''}
            ${facturadoHoy.length ? `<p style="margin:0 0 6px;font-size:13px;color:#374151">
              <strong>Comprobantes del día — ${facturadoHoy.length}.</strong>
              Abajo de cada uno, por qué salió y qué lleva. Tocá el número para abrirlo entero.
            </p>
            <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;font-size:12.5px;margin:0 0 14px">
              ${facturadoHoy.map((h) => {
                const url = linkDe(h.numero);
                const etiqueta = h.esNC
                  ? `<span style="background:#fef2f2;color:#b91c1c;font-weight:800;padding:1px 5px;border-radius:4px;font-size:11px">NC</span> `
                  : '';
                const det = detallePorNumero.get(claveNum(h.numero)) || [];
                return `<tr>
                  <td colspan="3" style="padding:8px 4px 2px;border-top:1px solid #e5e7eb">
                    ${etiqueta}${url
                      ? `<a href="${url}" style="color:#1d4ed8;font-weight:700;text-decoration:none;font-size:13px">${h.numero}</a>`
                      : `<strong style="font-size:13px">${h.numero}</strong>`}
                    <span style="color:#374151"> — ${h.cliente}</span>
                    <strong style="float:right">${h.importe ? fmt$(h.importe) : '—'}</strong>
                  </td>
                </tr>
                <tr>
                  <td colspan="3" style="padding:0 4px 3px;font-size:11.5px;color:#9ca3af">
                    ${porQue(h)}${h.mail
                      ? ` · enviado a ${h.mail}`
                      : (fueraDeLaApp.includes(h.numero)
                        ? ' · sin registro de envío de este lado'
                        : ' · <span style="color:#b45309">no se le envió</span>')}
                  </td>
                </tr>
                ${det.length ? `<tr><td colspan="3" style="padding:0 4px 8px">
                  <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;font-size:12px">
                    ${det.map((d) => `<tr>
                      <td style="padding:1px 10px 1px 0;color:#111;font-weight:700;white-space:nowrap;text-align:right">${d.cantidad.toLocaleString('es-AR')}</td>
                      <td style="padding:1px 0;color:#4b5563">${d.producto}</td>
                    </tr>`).join('')}
                  </table>
                </td></tr>` : `<tr><td colspan="3" style="padding:0 4px 8px;font-size:11.5px;color:#9ca3af">
                  (no se pudo leer el detalle de este comprobante en Xubio)
                </td></tr>`}`;
              }).join('')}
            </table>
            ${facturadoHoy.length > TOPE_DETALLE ? `<p style="margin:-6px 0 12px;font-size:11.5px;color:#9ca3af">
              El detalle se muestra de los primeros ${TOPE_DETALLE}. El resto está en su link.
            </p>` : ''}` : '<p style="margin:0 0 12px;font-size:13px;color:#6b7280">Hoy no se emitió ningún comprobante.</p>'}

            ${enEspera.length ? `<p style="margin:0 0 12px;font-size:12.5px;color:#1e3a8a;background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;padding:9px 11px;line-height:1.55">
              <strong>${enEspera.length} nota(s) de crédito esperan tu aprobación.</strong> Este barrido NO les pidió el CAE
              ni se las mandó al cliente: desde el 14-dic-2026 ninguna nota sale sola.<br>${enEspera.join('<br>')}
            </p>` : ''}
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
      }).catch((e) => { console.error('[cron/cae-y-mail] no se pudo avisar:', e); return null; });
      reporte = res?.ok ? 'enviado' : 'fallo';
      if (res && !res.ok) console.error('[cron/cae-y-mail] Resend rechazó el reporte:', res.status);
      // Solo si salió: con un reporte fallido, el de mañana tiene que contar también lo de hoy.
      if (reporte === 'enviado') {
        const valor = inicio.toISOString();
        try {
          if (!(await updateRow('Configuracion', 'clave', CLAVE_ULTIMO_REPORTE, { valor }))) {
            await appendRowObj('Configuracion', { clave: CLAVE_ULTIMO_REPORTE, valor, descripcion: 'Hasta cuándo contó el último reporte de comprobantes. Lo escribe la app.' });
          }
        } catch (e) { console.error('[cron/cae-y-mail] no se pudo anotar el reporte:', e); }
      }
    }

    return NextResponse.json({ ok: true, hoy, autorizadas: hechos.length, errores, hechos, reporte });
  } catch (err: any) {
    console.error('[cron/cae-y-mail]', err);
    return NextResponse.json({ error: err?.message || 'server_error' }, { status: 500 });
  }
}
