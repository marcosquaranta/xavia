import { solicitarCae, enviarComprobantePorMail } from './xubio';
import { mailDelCliente } from './remitos';
import { direccionesDeMail } from './recordatoriosCobro';
import type { ClienteVenta } from './types';

// ══ Un comprobante no esta terminado hasta que tiene CAE y llego al cliente ═══════════
//
// Esto vivia adentro de la facturacion. Lo saque afuera porque Marcos pidio lo mismo para
// las notas de credito (30-nov-2026) y copiarlo habria sido tener dos versiones de la
// misma regla: el dia que cambie una —otra condicion para el mail, otro orden— la otra
// queda vieja y nadie se entera hasta que un cliente no recibe algo.
//
// Vale igual para facturas y para notas de credito: son el mismo comprobante electronico
// visto desde AFIP. Las dos se autorizan, las dos se le mandan al cliente.
//
// ── Las reglas, en un solo lugar ──
//
//  · Solo las A. Las B salen por un punto de venta que no es electronico: no llevan CAE ni
//    se le mandan al cliente (Marcos, 30-nov-2026).
//  · Primero el CAE, despues el mail, y el mail SOLO si el CAE salio: mandarle al cliente
//    un PDF sin autorizar es mandarle algo que no es un comprobante.
//  · No se vuelve a pedir un CAE que ya esta. Pedirlo dos veces es pedirle a AFIP que
//    autorice algo que ya autorizo.
//  · El mail va UNICAMENTE a la direccion de la ficha del cliente. Mandarle el comprobante
//    de un cliente a la casilla de otro es peor que no mandarlo.
//  · No tira error hacia afuera NUNCA. Cuando esto corre, el comprobante ya existe en AFIP
//    y eso no se deshace: abortar dejaria el comprobante emitido y nuestra planilla sin
//    marcar, que es el peor de los dos mundos. Lo que falla queda anotado y lo levanta la
//    red de seguridad (ver api/cron/cae-y-mail).
export interface ComprobanteCompletado {
  cae: string;
  mailEnviado: string;   // la direccion, si se envio; '' si no
  problemas: string[];   // lo que no se pudo hacer, dicho en castellano
  // Por que NO se hizo algo, cuando no fue una falla sino una decision. Un comprobante B
  // no lleva CAE y no se envia; a un cliente con el mail diferido se le manda a la manana.
  // Sin esto las dos cosas se ven iguales en pantalla: sin CAE, sin mail y sin una palabra,
  // que se lee como que fallo. Marcos lo reporto asi (3-dic-2026): "cuando emito NC desde
  // Historial de facturacion no se genera el cae solo y no se envia al cliente".
  omitido?: string;
}

export async function completarComprobante(args: {
  transaccionid?: number;
  numero: string;
  esA: boolean;
  cae?: string;                      // el que ya vino de la emision, si vino
  cliente: ClienteVenta | undefined;
  etiqueta?: string;                 // 'factura' | 'nota de credito', solo para los logs
  // No terminar el comprobante AHORA: ni CAE ni mail. Los dos los hace la pasada de las 8
  // (ver api/cron/cae-y-mail), que ya busca justamente los A sin CAE o sin enviar.
}): Promise<ComprobanteCompletado> {
  const etiqueta = args.etiqueta || 'comprobante';
  const numero = String(args.numero || '');
  let cae = String(args.cae || '').trim();
  let mailEnviado = '';
  const problemas: string[] = [];

  if (!args.esA) {
    return { cae, mailEnviado, problemas, omitido: `${numero} es un comprobante B: no lleva CAE ni se le manda al cliente.` };
  }
  // ── Por que aca NO hay forma de diferir el CAE ────────────────────────────────────
  //
  // Lo hubo por un rato, y estaba mal. Xubio le asigna el numero al comprobante cuando se
  // CREA, no cuando se autoriza, y AFIP autoriza los numeros de un punto de venta en orden.
  // Entonces alcanzaba con que se cargara una venta de otro cliente despues: esa salia con
  // el numero siguiente, se autorizaba en el momento, y a la manana el comprobante diferido
  // —con numero anterior— ya no podia autorizarse nunca mas. Lo vio Marcos (3-dic-2026)
  // antes de que lo usaramos: "si se cargo un comprobante antes que el de La Gallega va a
  // tener un numero posterior al ultimo CAE y va a fallar".
  //
  // El margen para corregir se consigue sin tocar la numeracion: no CREAR el comprobante
  // hasta la manana. La venta queda PENDIENTE y se corrige en la app, que es mas facil que
  // corregirla en Xubio. Eso vive en `emitirPendientes` (lib/facturacionEmitir.ts), que es
  // el unico lugar donde se decide emitir.
  if (!args.transaccionid) {
    problemas.push(`${numero}: Xubio no devolvio el numero de transaccion, no se puede autorizar.`);
    return { cae, mailEnviado, problemas };
  }

  try {
    if (!cae) {
      const c = await solicitarCae(args.transaccionid);
      if (c.ok) cae = String(c.cae || '').trim();
      else problemas.push(`${numero}: no se pudo sacar el CAE — ${c.error}`);
    }

    const destino = mailDelCliente(args.cliente);
    if (!cae) {
      // Ya quedo anotado arriba por que. No se manda nada sin CAE.
    } else if (!destino.email) {
      problemas.push(`${numero}: autorizado pero el cliente no tiene mail cargado, no se envio.`);
    } else {
      // ── La copia nuestra va en el MISMO envio ─────────────────────────────────────
      //
      // Pedido de Marcos (3-dic-2026): "copiame en las facturas que le enviemos a La
      // Gallega". Va adentro del envio de Xubio y no como un mail aparte, para que lo que
      // llegue sea exactamente el comprobante que recibio el cliente y no una
      // reconstruccion nuestra que podria no coincidir.
      //
      // Las direcciones salen de la ficha, igual que la del cliente: nunca escritas en el
      // codigo. Y no cuentan como "le llego al cliente": `mailEnviado` registra solo la
      // direccion del cliente, que es lo que mira la red de seguridad para decidir si
      // reintentar.
      const copias = direccionesDeMail((args.cliente as any)?.email_copia_comprobante)
        .filter((x) => !destino.emails.includes(x));
      const m = await enviarComprobantePorMail({
        transaccionid: args.transaccionid,
        destinatarios: [...destino.emails, ...copias],
        ...textoMailComprobante(numero, etiqueta),
      });
      // Lo que se anota es a quien llego DE VERDAD, no a quien se intento: con dos
      // direcciones puede llegar a una y a la otra no, y la red de seguridad se guia por
      // este registro para decidir si tiene que reintentar.
      if (m.ok) mailEnviado = (m.enviados?.length ? m.enviados : destino.emails)
        .filter((x) => destino.emails.includes(x)).join(', ');
      if (!m.ok) problemas.push(`${numero}: CAE OK pero el mail fallo — ${m.error}`);
      else if (m.error) problemas.push(`${numero}: ${m.error}`);
    }
  } catch (e: any) {
    problemas.push(`${numero}: error completando el comprobante — ${e?.message || e}`);
  }

  for (const p of problemas) console.error(`[completarComprobante] ${etiqueta} ${p}`);
  return { cae, mailEnviado, problemas };
}

// ── Con qué asunto y qué texto sale el mail al cliente ────────────────────────────────
//
// Marcos, 17-dic-2026: "mirá cómo llega... sin asunto ni comentario". Tenía razón: el mail
// de Xubio llegaba con "(sin asunto)" y el cuerpo con la palabra `null`. No era un bug de
// Xubio — su endpoint acepta `asunto` y `cuerpo` y nosotros no le mandábamos ninguno de los
// dos, así que imprimía el vacío tal cual.
//
// Es lo primero que ve el cliente de nosotros cada vez que le facturamos, y entre un mail
// sin asunto y uno con el número del comprobante hay toda la diferencia de poder
// encontrarlo tres meses después.
//
// El PDF sigue siendo el de Xubio. Acá solo se escribe el sobre.
export function textoMailComprobante(numero: string, etiqueta: string): { asunto: string; cuerpo: string } {
  const esNC = etiqueta.includes('cr'); // 'nota de credito' / 'nota de crédito'
  const que = esNC ? 'Nota de crédito' : 'Factura';
  return {
    asunto: `Xavia — ${que} ${numero}`,
    cuerpo: [
      'Hola,',
      '',
      esNC
        ? `Te adjuntamos la nota de crédito ${numero}.`
        : `Te adjuntamos la factura ${numero}.`,
      '',
      'Por cualquier consulta podés responder a administracion@xavia.com.ar.',
      '',
      'Saludos,',
      'Xavia',
    ].join('\n'),
  };
}
