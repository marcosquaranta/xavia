// ── De un mail a un candidato de la bandeja ──────────────────────────────────────────
//
// Lo usan los dos caminos que traen avisos de pago: el que pega el texto a mano y el
// webhook del correo reenviado. Vive acá para que los dos entren EXACTAMENTE igual — si
// se comportaran distinto, la bandeja tendría dos clases de filas y ninguna confiable.
//
// SEGURIDAD: el contenido de un mail es texto que manda un tercero. De acá nunca sale una
// acción: sale un CANDIDATO que una persona confirma. Nada de lo que diga el mail puede
// registrar un cobro en Xubio, elegir un cliente por sí solo ni cambiar una configuración.
// Esa es toda la protección que hace falta y es la razón por la que la bandeja existe.

import { appendRowObj, asegurarHoja, asegurarColumnas, readSheet } from './sheets';
import { parsearAvisoPago, textoConCitasMarcadas } from './avisosPago';
import { extraerAvisoConIA, clientesParaIA, type AdjuntoIA, type ClienteParaIA } from './extraerAvisoIA';
import { hashMovimiento } from './importacionBanco';
import { fechaArgentinaHoy } from './ocupacion';
import {
  HOJA_BANDEJA, HEADERS_BANDEJA, HOJA_ALIAS,
  proponerCliente, nuevoIdItem, type ItemBandeja, type AliasCobranza,
} from './bandejaCobranzas';
import { marcarCuentaDeclarada } from './cuentasCobro';
import { nombreClienteVisible } from './clientes';
import { HOJA_COMPROBANTES, type ComprobanteCache } from './xubioCache';
import { claveComprobante } from './comprobantes';
import { enCorto, facturaMasNueva, fechaDelCobro } from './fechaDelAviso';
import { esDireccionNuestra } from './recordatoriosCobro';
import { EMAILS_ALARMA_DEFAULT } from './protocoloTareas';
import type { ClienteVenta } from './types';

// Gmail no reenvía a una dirección nueva hasta que se confirma con un código que manda a
// esa misma dirección. Ese mail cae en el webhook como cualquier otro, y si se lo tratara
// como aviso de pago el código quedaría enterrado en una fila de $0. Se detecta y se
// guarda aparte para poder leerlo desde la pantalla, que es el único lugar donde se lo
// puede ver: nadie tiene acceso a la casilla de Resend.
const PISTAS_CONFIRMACION = [
  'forwarding confirmation', 'confirmacion de reenvio', 'confirmación de reenvío',
  'verify your forwarding', 'reenvío de gmail', 'reenvio de gmail', 'confirm forwarding',
];

const sinAcentos = (s: string) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

export function esConfirmacionDeReenvio(asunto: string, texto: string): boolean {
  const t = sinAcentos(`${asunto} ${texto}`);
  return PISTAS_CONFIRMACION.some(p => t.includes(sinAcentos(p)));
}

// ── Los mails que manda la app y vuelven ────────────────────────────────────
//
// El reenvío de Gmail es ciego: manda TODO lo que entra a la casilla, y ahí adentro
// también están los mails que manda la app misma —el backup diario, las alertas, los
// acuses de esta misma función—. Cada uno de esos entra al webhook como un aviso de pago
// más.
//
// El backup fue el caso que lo hizo visible: su texto dice "5.253 filas en total", la IA
// leyó ese número como un importe y quedó una fila de $5.253 sin cliente en la bandeja.
// No es un error de lectura — es un mail que nunca tenía que haber llegado hasta la IA.
//
// Se corta por el remitente, que es el dato duro: ventas@xavia.com.ar somos nosotros, y
// nosotros no nos pagamos a nosotros. El asunto del backup queda como segunda red por si
// algún día el reenvío reescribe el From.
const REMITENTE_APP = 'ventas@xavia.com.ar';

export function esMailDeLaApp(remitente: string, asunto: string): boolean {
  if (sinAcentos(remitente).includes(REMITENTE_APP)) return true;
  return sinAcentos(asunto).includes('backup de datos');
}

// ── Lo que escribimos nosotros y lo que no es un pago ────────────────────────────────
//
// 30-dic-2026: dos respuestas de Marcos a La Reina explicando facturas quedaron en la bandeja
// como cobros por $267.962 y $490.620, y frenaban el reclamo de las facturas que nombraban.
//
// Un mail NUESTRO es un aviso solo si reenvía el de otro ("Fwd:") o trae el comprobante suelto,
// que es como Marcos los manda. Una respuesta ("Re:") o un estado de cuenta son nuestros. "RV:"
// no está en la lista a propósito: en Outlook es reenviar.
//
// La orden de COMPRA de La Gallega pide mercadería; la de PAGO es la que avisa plata.
export function noEsAvisoDePago(remitente: string, asunto: string): 'respuesta_nuestra' | 'orden_de_compra' | null {
  const a = sinAcentos(asunto).trim();
  if (a.includes('orden de compra') && !/\bpagos?\b/.test(a)) return 'orden_de_compra';
  const de = (String(remitente || '').match(/[^\s<>"]+@[^\s<>"]+/)?.[0] || '').toLowerCase();
  const nuestro = !!de && (esDireccionNuestra(de) || EMAILS_ALARMA_DEFAULT.includes(de));
  if (nuestro && (/^(re|rta|resp)\s*:/.test(a) || a.startsWith('estado de cuenta'))) return 'respuesta_nuestra';
  return null;
}

// El código de confirmación de Gmail son 9 dígitos sueltos.
export function codigoConfirmacion(texto: string): string | null {
  const m = String(texto || '').match(/\b(\d{9})\b/);
  return m ? m[1] : null;
}

// HTML a texto plano, para cuando el mail no trae versión de texto. No pretende ser un
// renderizador: solo tiene que dejar los números y las palabras en el orden en que están.
export function htmlATexto(html: string): string {
  return String(html || '')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h\d)>/gi, '\n')
    .replace(/<\/td>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim();
}

export interface ResultadoItemAviso {
  ok: boolean;
  motivo?: 'duplicado' | 'sin_importe' | 'confirmacion' | 'propio' | 'mismo_mail';
  idItem?: string;
  importe?: number | null;
  comprobantes?: string[];
  cliente?: string;
  codigo?: string | null;
  // Cómo se leyó el aviso, para poder decirlo en el acuse: con los patrones de siempre o
  // con la IA. Importa porque la confianza es distinta y el costo también.
  leidoCon?: 'patrones' | 'ia';
  confianza?: 'alta' | 'media' | 'baja';
  comentarioIA?: string;
  // Si el aviso dice que el pago está programado y todavía no se acreditó. Va al acuse: es
  // la diferencia entre "ya está cobrado" y "avisá en la fecha".
  estadoPago?: 'acreditado' | 'pendiente';
  // Los otros pagos del mismo aviso, cuando la captura mostraba varios.
  idsExtra?: string[];
  // Lo que el aviso dijo del pagador y de la cuenta, aunque no haya alcanzado para
  // identificar al cliente. Sin esto, "no reconocí al cliente" tapa dos cosas distintas: que
  // el nombre no esté en nuestra lista, o que se haya leído el nombre equivocado.
  pagador?: string;
  cuentaDestino?: string;
}

export async function crearItemDesdeAviso(args: {
  texto: string;
  asunto?: string;
  remitente?: string;
  origen?: 'mail' | 'manual';
  usuario: string;
  importeForzado?: number;
  fechaForzada?: string;
  pdfs?: AdjuntoIA[];
  // El id del mail en Resend, para poder volver a pedir los adjuntos al mirarlos.
  emailId?: string;
}): Promise<ResultadoItemAviso> {
  const texto = String(args.texto || '');
  const asunto = String(args.asunto || '');

  // Un mail nuestro no es un aviso de pago. Se corta acá arriba, antes de leer la planilla
  // y antes de llamar a la IA: no hay fila que descartar después ni tokens gastados en un
  // backup.
  if (esMailDeLaApp(String(args.remitente || ''), asunto)) {
    return { ok: false, motivo: 'propio' };
  }

  // Solo lo que llega por correo: un texto pegado a mano lo eligió una persona.
  if (args.origen === 'mail' && noEsAvisoDePago(String(args.remitente || ''), asunto)) {
    return { ok: false, motivo: 'propio' };
  }

  await asegurarHoja(HOJA_BANDEJA, HEADERS_BANDEJA);
  // Las columnas nuevas no existen en una hoja creada antes, y appendRowObj escribe por
  // nombre: sin esto, los datos del aviso se perderían en silencio.
  await asegurarColumnas(HOJA_BANDEJA, ['retencion', 'cuenta_destino', 'confianza', 'remitente']);
  await asegurarColumnas(HOJA_BANDEJA, ['texto_mail', 'email_id', 'adjuntos']);
  const previos = await readSheet<ItemBandeja>(HOJA_BANDEJA).catch(() => [] as ItemBandeja[]);
  const hoy = fechaArgentinaHoy();

  // ── El mismo mail, entregado dos veces ────────────────────────────────────────────
  //
  // El webhook puede llegar repetido por un solo correo. El 23-dic-2026 la orden de pago de
  // Heroica entró dos veces con el mismo email_id: la IA leyó una fecha distinta en cada
  // pasada, el hash dio distinto y quedaron dos avisos de un solo pago. El id del mail no
  // depende de lo que se lea, así que se mira antes de leer nada.
  const mismoMail = (filas: ItemBandeja[]) => !!args.emailId
    && filas.some((p) => String((p as any).email_id || '') === String(args.emailId));
  if (mismoMail(previos)) return { ok: false, motivo: 'mismo_mail' };

  // Confirmación de reenvío: se guarda para poder leer el código, no como cobro.
  if (esConfirmacionDeReenvio(asunto, texto)) {
    // El código puede venir en el asunto —Gmail lo pone como "(#123456789)"— y no en el
    // cuerpo, así que se busca en los dos.
    const codigo = codigoConfirmacion(`${asunto} ${texto}`);
    const hash = hashMovimiento(hoy, 0, `confirmacion ${codigo || asunto}`);
    if (previos.some(p => String(p.hash) === hash)) return { ok: false, motivo: 'duplicado', codigo };
    const idItem = nuevoIdItem(previos);
    await appendRowObj(HOJA_BANDEJA, {
      id_item: idItem, fecha_importacion: hoy, origen: 'setup', fecha: hoy, importe: 0,
      descripcion: `${codigo ? `CÓDIGO: ${codigo} — ` : ''}Confirmación de reenvío de Gmail · ${asunto} · ${texto.replace(/\s+/g, ' ').slice(0, 400)}`,
      hash, id_control: '', cliente: '', comprobantes: '', estado: 'pendiente', id_cobro: '',
      usuario: args.usuario, nota: 'confirmación de reenvío',
    });
    return { ok: true, motivo: 'confirmacion', idItem, codigo };
  }

  // ── Un importe que en realidad es una fecha ──────────────────────────────────────────
//
// Pasó con un aviso del 26/10/2026: el importe leído fue $2.026. No es un error de suma, es
// el AÑO tomado como monto, y de ahí para abajo todo lo que sigue trabaja sobre un número
// inventado — la conciliación busca facturas por $2.026 y propone cualquier cosa.
//
// La regla es angosta a propósito: solo se desconfía de un importe que coincide con un año
// que aparece en el propio aviso. Un umbral tipo "menos de $10.000 es sospechoso" sería más
// amplio y descartaría cobros chicos que son reales.
function pareceUnaFecha(importe: number, textoCompleto: string): boolean {
  const n = Math.round(importe);
  if (!(n >= 1900 && n <= 2100)) return false;
  // Que ese mismo número figure en el aviso como año. Si no está, puede ser un cobro real
  // de $2.026 y no hay por qué dudar.
  return new RegExp(`(^|[^\\d])${n}([^\\d]|$)`).test(textoCompleto);
}

const leido = parsearAvisoPago(`${asunto}\n${texto}`);

  // Los clientes se leen antes que nada: hacen falta para el matcheo por texto y, si hay
  // que llamar a la IA, para que pueda elegir de la lista.
  const [clientes, aliases] = await Promise.all([
    readSheet<ClienteVenta>('Clientes'),
    readSheet<AliasCobranza>(HOJA_ALIAS).catch(() => [] as AliasCobranza[]),
  ]);

  let comprobantes = leido.comprobantes;
  let retencion = leido.retencion;
  let importe = args.importeForzado && args.importeForzado > 0 ? args.importeForzado : leido.importe;
  let leidoCon: 'patrones' | 'ia' = 'patrones';
  let confianza: 'alta' | 'media' | 'baja' | undefined;
  let comentarioIA = '';
  let pagador = '';
  let cuentaDestino = '';
  let fechaIA = '';
  // Lo que decía el cuerpo del mail cuando no coincide con el comprobante adjunto. Se
  // guarda para poder decirlo: un importe corregido en silencio es un número sin dueño.
  let importeDelTexto = 0;
  // Los pagos que el aviso trae ADEMÁS del primero. Una captura de una app de pagos muestra
  // varios, uno abajo del otro: son cobros distintos, con fechas distintas, y cada uno se
  // imputa por separado. Metidos en una sola fila habría que separarlos a mano, y sumarlos
  // sería peor todavía.
  let pagosExtra: { importe: number; fecha: string | null; comprobantes: string[]; retencion: number | null; estado: string }[] = [];
  // Si el aviso dice que el pago está programado y todavía no entró.
  let estadoPago: 'acreditado' | 'pendiente' = 'acreditado';

  // Matcheo por texto primero: alias aprendidos y nombres. Es gratis y determinístico.
  let cand = proponerCliente(`${args.remitente || ''} ${asunto} ${texto}`, clientes, aliases);

  // Si lo que el regex sacó del texto es un año del propio aviso, no es un importe. Se
  // descarta ACÁ, antes de decidir si hace falta la IA: así el aviso entra en el camino de
  // "falta el importe" y la IA —que está mirando el comprobante adjunto— puede darlo.
  let importeEraFecha = false;
  if (Number(importe) > 0 && pareceUnaFecha(Number(importe), `${asunto} ${texto}`)) {
    importeEraFecha = true;
    importe = 0;
  }

  // Se llama a la IA cuando falta el importe O cuando no se reconoció al cliente. Lo
  // segundo importa tanto como lo primero: el nombre del aviso casi nunca es el que usamos
  // —"NAF S.R.L." es Mamina— y ningún matcheo por texto va a unir esas dos cosas.
  const faltaImporte = !(Number(importe) > 0);
  // Tercer motivo para llamarla: hay un PDF adjunto y no se sabe qué facturas se pagan.
  //
  // La orden de pago viene casi siempre como PDF, y ahí está el detalle de comprobantes que
  // el cuerpo del mail no tiene. Con las dos condiciones anteriores, un aviso con importe en
  // el cuerpo y cliente reconocido no abría el adjunto nunca, y el cobro entraba sin saber
  // qué cancela — que es justo el trabajo que hay que hacer después a mano.
  const hayPdfSinDetalle = (args.pdfs?.length || 0) > 0 && comprobantes.length === 0;
  if (faltaImporte || !cand || hayPdfSinDetalle) {
    const paraIA: ClienteParaIA[] = clientesParaIA(clientes);

    const ia = await extraerAvisoConIA({
      texto: textoConCitasMarcadas(texto), asunto, remitente: args.remitente, pdfs: args.pdfs, clientes: paraIA,
    });

    if (ia) {
      comentarioIA = [ia.comentario, ia.razonDelCliente].filter(Boolean).join(' · ');
      // ── Cuándo gana el número de la IA ────────────────────────────────────────────
      //
      // Antes ganaba SIEMPRE el regex sobre el texto: si en el cuerpo del mail había
      // cualquier número que pareciera plata, el importe que la IA sacó del comprobante
      // adjunto se descartaba sin mirarlo. Y el cuerpo de un aviso reenviado casi nunca
      // tiene el monto: tiene la cadena de reenvíos, fechas, números de operación. El monto
      // está en la IMAGEN. Por eso parecía que la IA leía mal los adjuntos: los leía, y
      // después el código tiraba la respuesta.
      //
      // Con un adjunto, el adjunto manda: es el comprobante. Si los dos números no
      // coinciden, se usa el de la IA y se deja dicho el otro, para poder desconfiar.
      const hayAdjunto = (args.pdfs?.length || 0) > 0;
      const iaTieneImporte = Number(ia.importe) > 0;
      const difieren = iaTieneImporte && Number(importe) > 0 && Math.abs(Number(ia.importe) - Number(importe)) > 1;
      if (iaTieneImporte && (faltaImporte || (hayAdjunto && difieren))) {
        if (difieren) importeDelTexto = Number(importe);
        importe = ia.importe;
        if (ia.retencion) retencion = ia.retencion;
        if (ia.fecha) fechaIA = ia.fecha;
        leidoCon = 'ia';
        confianza = ia.confianza;
      }
      // Las facturas se toman aunque el importe ya se supiera: vienen del PDF, que es el
      // único lugar donde están. Antes esto estaba adentro del if de arriba, así que un
      // aviso con importe en el cuerpo perdía el detalle del adjunto.
      if (!comprobantes.length && ia.comprobantes.length) {
        comprobantes = ia.comprobantes;
        if (leidoCon !== 'ia') confianza = confianza || ia.confianza;
      }
      pagador = ia.nombrePagador || '';
      cuentaDestino = ia.cuentaDestino || '';
      if (ia.pagos?.length) {
        estadoPago = ia.pagos[0].estado;
        pagosExtra = ia.pagos.slice(1)
          .filter((x) => Number(x.importe) > 0)
          .map((x) => ({ importe: Number(x.importe), fecha: x.fecha, comprobantes: x.comprobantes, retencion: x.retencion, estado: x.estado }));
      }
      // El cliente que eligió la IA solo se usa si el matcheo por texto no encontró nada:
      // un alias confirmado por una persona vale más que una deducción del modelo.
      if (!cand && ia.idCliente) {
        const cli = clientes.find(c => String(c.id_control) === String(ia.idCliente));
        if (cli) {
          cand = { id_control: String(cli.id_control), cliente: nombreClienteVisible(cli), confianza: 'nombre' };
          leidoCon = 'ia';
        }
      }
    }
  }

  const sinImporte = !(Number(importe) > 0);
  if (sinImporte) importe = 0;

  let fecha = /^\d{4}-\d{2}-\d{2}$/.test(String(args.fechaForzada || ''))
    ? String(args.fechaForzada)
    : (leido.fecha || fechaIA || hoy);

  // Una fecha anterior a la de las facturas que paga es imposible (ver lib/fechaDelAviso.ts).
  // Una fecha escrita por una persona no se toca.
  let fechaDescartada = '';
  if (!args.fechaForzada && comprobantes.length) {
    const cache = await readSheet<ComprobanteCache>(HOJA_COMPROBANTES).catch(() => [] as ComprobanteCache[]);
    const porClave = new Map(cache
      .filter((c) => Number((c as any).tipo) === 1)
      .map((c) => [claveComprobante((c as any).numero), (c as any).fecha] as const));
    const r = fechaDelCobro(fecha, hoy, facturaMasNueva(comprobantes, (k) => porClave.get(k)));
    fecha = r.fecha;
    fechaDescartada = r.descartada;
  }

  // Sin importe, el hash no puede distinguir dos avisos del mismo día: todos serían
  // (fecha, 0, "aviso "). Se le suma un pedazo del asunto y del texto, que es lo que
  // cambia entre un mail y otro y lo que NO cambia entre un reintento y el original.
  const hash = sinImporte
    ? hashMovimiento(fecha, 0, `aviso ${asunto} ${texto}`.replace(/\s+/g, ' ').slice(0, 180))
    : hashMovimiento(fecha, Number(importe), `aviso ${comprobantes.join(',')}`);
  if (previos.some(p => String(p.hash) === hash)) return { ok: false, motivo: 'duplicado' };

  // Último intento por texto con el nombre que sacó la IA del PDF: cuando el pagador figura
  // solo ahí adentro, es el único lugar donde aparece.
  if (!cand && pagador) cand = proponerCliente(pagador, clientes, aliases);

  // La cuenta de destino va en la descripción y no en una columna nueva: la descripción es
  // justo el texto contra el que la pantalla busca la cuenta (ver cuentaSugerida), así que
  // ponerla acá la deja elegida sola, y además queda a la vista en "Dice el aviso" para
  // poder desconfiar.
  const descripcion = [
    sinImporte ? (importeEraFecha ? 'NO SE PUDO LEER EL IMPORTE — lo que se leyó era el año del aviso, no un monto. Completálo a mano' : 'NO SE PUDO LEER EL IMPORTE — completálo a mano') : '',
    estadoPago === 'pendiente' ? 'PAGO PENDIENTE — el aviso dice que todavía no se acreditó' : '',
    args.remitente ? `De ${args.remitente}` : '',
    asunto || 'Aviso de pago',
    comprobantes.length ? `facturas ${comprobantes.join(', ')}` : '',
    retencion ? `retención ${retencion}` : '',
    cuentaDestino ? marcarCuentaDeclarada(cuentaDestino) : '',
    leidoCon === 'ia' ? `leído con IA (confianza ${confianza})` : '',
    importeDelTexto > 0 ? `OJO: el cuerpo del mail decía ${importeDelTexto} y el comprobante adjunto dice ${Math.round(Number(importe))} — se usó el del comprobante` : '',
    fechaDescartada ? `OJO: el aviso dice fecha ${enCorto(fechaDescartada)}, anterior a la factura que paga — se usó el día en que llegó` : '',
    texto.replace(/\s+/g, ' ').slice(0, 140),
  ].filter(Boolean).join(' · ');

  // ══ ¿Es el mismo pago que ya entró? ══════════════════════════════════════════════
  //
  // Marcos, 10-dic-2026: "si llega uno igual a uno ya imputado, no se acepte o se avise que
  // está duplicado".
  //
  // El `hash` ya frena el aviso IDÉNTICO —mismo día, mismo importe, mismo texto—, que es el
  // reenvío del mismo mail. Pero el caso que importa es otro: el cliente avisa el mismo pago
  // dos veces con el mail escrito distinto, o lo reenvía su contadora, o el banco lo manda
  // además del cliente. Ahí el hash es otro y el aviso entra como nuevo. Si además ya se
  // confirmó el primero, confirmar el segundo carga en Xubio plata que nunca entró.
  //
  // No se rechaza: se marca. Rechazar un aviso de pago por parecido es arriesgar perder un
  // cobro real —un cliente que paga dos facturas iguales el mismo día existe— y de eso no
  // queda rastro en ningún lado. Marcado, la fila entra igual, se ve el parecido y el que
  // decide es el que sabe. El candado duro está donde se puede poner sin riesgo: registrar
  // el cobro (ver facturasYaCobradas en lib/cobros.ts).
  const importeRedondo = Math.round(Number(importe));
  const parecidos = previos.filter((q) => {
    if (String(q.estado) === 'descartado') return false;
    if (Math.abs(Math.round(Number(q.importe) || 0) - importeRedondo) > 1) return false;
    if (!importeRedondo) return false;
    // Mismo cliente, cuando los dos lo tienen identificado.
    const mismoCliente = cand?.id_control && String(q.id_control || '') === String(cand.id_control);
    if (!mismoCliente) return false;
    // Las mismas facturas por el mismo importe es el mismo pago, diga la fecha que diga.
    const claves = (v: string[]) => v.map(claveComprobante).filter(Boolean).sort().join(',');
    const deEste = claves(comprobantes);
    if (deEste && deEste === claves(String(q.comprobantes || '').split(','))) return true;
    // Dentro de una semana: un aviso reenviado llega tarde, pero no un mes después.
    const d = Math.abs(Date.parse(`${String(q.fecha || '').slice(0, 10)}T12:00:00`) - Date.parse(`${String(fecha).slice(0, 10)}T12:00:00`));
    return Number.isFinite(d) && d <= 7 * 86400000;
  });
  const yaConfirmado = parecidos.find((q) => String(q.estado) === 'confirmado');
  const avisoDuplicado = yaConfirmado
    ? `POSIBLE DUPLICADO — este mismo importe ya se cobró con el aviso ${yaConfirmado.id_item}`
      + (String(yaConfirmado.id_cobro || '').trim() ? ` (cobro ${String(yaConfirmado.id_cobro).trim()})` : '')
      + ` del ${String(yaConfirmado.fecha || '').slice(0, 10)}. Si el cliente pagó una sola vez, descartá este aviso.`
    : parecidos.length
      ? `POSIBLE DUPLICADO — hay otro aviso pendiente por el mismo importe (${parecidos[0].id_item}, ${String(parecidos[0].fecha || '').slice(0, 10)}).`
      : '';

  // Otra vez, justo antes de escribir: leer con la IA tarda, y la segunda entrega del mismo
  // mail puede haber llegado mientras la primera todavía estaba leyendo.
  if (args.emailId && mismoMail(await readSheet<ItemBandeja>(HOJA_BANDEJA).catch(() => [] as ItemBandeja[]))) {
    return { ok: false, motivo: 'mismo_mail' };
  }

  const idItem = nuevoIdItem(previos);
  // Los ids que ya se usaron en ESTA importación. `previos` es la hoja como estaba antes
  // de empezar, así que el id recién generado no está ahí: sin esta lista, el primer pago
  // extra del mismo aviso volvía a calcular el mismo número y se escribían dos filas con
  // el mismo id_item. Y como updateRow encuentra siempre la primera que coincide, la
  // segunda no se podía confirmar ni descartar nunca: quedaba fija en la bandeja.
  const usados: ItemBandeja[] = [...previos, { id_item: idItem, hash } as ItemBandeja];
  await appendRowObj(HOJA_BANDEJA, {
    id_item: idItem,
    fecha_importacion: hoy,
    origen: args.origen || 'mail',
    fecha,
    importe: Math.round(Number(importe) * 100) / 100,
    descripcion: avisoDuplicado ? `${avisoDuplicado} · ${descripcion}` : descripcion,
    hash,
    id_control: cand?.id_control || '',
    cliente: cand?.cliente || '',
    comprobantes: comprobantes.join(', '),
    estado: 'pendiente',
    id_cobro: '',
    usuario: args.usuario,
    nota: [
      avisoDuplicado ? (yaConfirmado ? 'posible duplicado de uno ya cobrado' : 'posible duplicado') : '',
      sinImporte ? 'falta el importe' : '',
      estadoPago === 'pendiente' ? 'programado, todavía no se acreditó — no se registra solo' : '',
      cand ? `reconocido por ${cand.confianza}${leidoCon === 'ia' ? ' (IA)' : ''}` : 'sin reconocer al cliente',
    ].filter(Boolean).join(' · '),
    // En columnas, para que el registro automático pueda leerlas sin interpretar la
    // descripción (ver lib/autoCobro.ts).
    retencion: Number(retencion) || '',
    cuenta_destino: cuentaDestino || '',
    // Un pago que todavía no se acreditó no se registra solo por más que la lectura sea
    // perfecta: lo que falta no es certeza sobre el dato, es que la plata entre.
    confianza: estadoPago === 'pendiente' ? 'pendiente_de_acreditar' : (confianza || ''),
    remitente: String(args.remitente || ''),
    // El cuerpo entero. Se recorta a 20.000 caracteres porque una celda de Sheets tiene un
    // límite duro de 50.000 y un mail con toda la cadena de reenvíos lo pasa: mejor guardar
    // los primeros 20.000 que perder la fila entera por un error de escritura.
    texto_mail: String(texto || '').slice(0, 20000),
    email_id: String(args.emailId || ''),
    adjuntos: (args.pdfs || []).map((a) => a.nombre).join(', '),
  });

  // ── Los demás pagos del mismo aviso ──────────────────────────────────────────────
  //
  // Una fila por cada uno, con el mismo cliente y la misma cuenta pero su propio importe y su
  // propia fecha. El hash lleva el importe, así que no chocan entre sí ni con el primero.
  const idsExtra: string[] = [];
  for (const extra of pagosExtra) {
    try {
      const fechaExtra = /^\d{4}-\d{2}-\d{2}$/.test(String(extra.fecha || '')) ? String(extra.fecha) : fecha;
      const hashExtra = hashMovimiento(fechaExtra, extra.importe, `aviso ${extra.comprobantes.join(',')} ${asunto}`);
      // También contra las filas de este mismo aviso: `previos` es la hoja como estaba
      // antes, así que no incluye ni el pago principal ni los extras ya escritos. Dos filas
      // con el mismo hash Y el mismo id_item no se pueden distinguir después de ninguna
      // manera, y una de las dos quedaría imposible de tocar.
      if (usados.some((x) => String((x as any).hash) === hashExtra)) continue;
      const idExtra = nuevoIdItem(usados);
      usados.push({ id_item: idExtra, hash: hashExtra } as ItemBandeja);
      idsExtra.push(idExtra);
      await appendRowObj(HOJA_BANDEJA, {
        id_item: idExtra,
        fecha_importacion: hoy,
        origen: args.origen || 'mail',
        fecha: fechaExtra,
        importe: Math.round(extra.importe * 100) / 100,
        descripcion: [
          extra.estado === 'pendiente' ? 'PAGO PENDIENTE — el aviso dice que todavía no se acreditó' : '',
          `Pago ${idsExtra.length + 1} del mismo aviso`,
          args.remitente ? `De ${args.remitente}` : '',
          asunto || 'Aviso de pago',
          extra.comprobantes.length ? `facturas ${extra.comprobantes.join(', ')}` : '',
          extra.retencion ? `retención ${extra.retencion}` : '',
          cuentaDestino ? marcarCuentaDeclarada(cuentaDestino) : '',
        ].filter(Boolean).join(' · '),
        hash: hashExtra,
        id_control: cand?.id_control || '',
        cliente: cand?.cliente || '',
        comprobantes: extra.comprobantes.join(', '),
        estado: 'pendiente',
        id_cobro: '',
        usuario: args.usuario,
        nota: extra.estado === 'pendiente'
          ? 'programado, todavía no se acreditó — no se registra solo'
          : 'segundo pago del mismo aviso',
        retencion: Number(extra.retencion) || '',
        cuenta_destino: cuentaDestino || '',
        confianza: extra.estado === 'pendiente' ? 'pendiente_de_acreditar' : (confianza || ''),
        remitente: String(args.remitente || ''),
      });
    } catch (e) {
      console.error('[bandejaMail] no se pudo crear la fila de un pago adicional:', e);
    }
  }

  return {
    ok: true, idItem, importe: Number(importe),
    comprobantes, cliente: cand?.cliente,
    leidoCon, confianza, comentarioIA,
    estadoPago,
    idsExtra,
    // Qué leyó el aviso, aunque no haya servido para identificar a nadie. Es lo que distingue
    // "el nombre del pagador no está en nuestra lista" de "se leyó el nombre equivocado"
    // —p. ej. la razón social de Xavia, que en un comprobante de transferencia figura
    // primera—, y los dos casos se ven iguales desde afuera: un aviso sin cliente.
    pagador, cuentaDestino,
  };
}
