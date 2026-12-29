import { NextRequest, NextResponse } from 'next/server';
import { textoMailComprobante } from '@/lib/completarComprobante';
import { getCurrentUser } from '@/lib/auth';
import { batchUpdateRows, filaDe, readSheet, updateRow } from '@/lib/sheets';
import { leerPendientes, marcarResuelta, type NotaPendiente } from '@/lib/notasPendientes';
import { emitirNCPorCorreccion, HOJA_NOTAS, ORIGEN_NC } from '@/lib/notaCredito';
import { emitirFacturaPorCorreccion } from '@/lib/facturaCorreccion';
import { solicitarCae, enviarComprobantePorMail, transaccionidPorNumero } from '@/lib/xubio';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

// ── Aprobar o rechazar una nota de crédito ───────────────────────────────────────────
//
// Esta es la única puerta por la que una nota de crédito llega al cliente desde que la
// emisión automática se cortó (ver lib/notasPendientes.ts y el reclamo de DAR del
// 14-dic-2026). Lo que pasa acá, en orden, y por qué ese orden:
//
//   1. Se emite en Xubio, si todavía no existe.
//   2. Se le pide el CAE.
//   3. Recién con el CAE se le manda el mail al cliente.
//
// Mandarle al cliente un comprobante sin CAE es mandarle algo que no es un comprobante. Y
// si algo falla en el medio, se corta ahí y queda anotado el error: la fila vuelve a quedar
// pendiente, no se marca hecha. Lo peor que puede pasar es tener que apretar de nuevo.
//
// RECHAZAR no toca Xubio. Una nota ya emitida allá sigue emitida: lo único que dice el
// rechazo es que no se le manda al cliente. Para sacarla de la cuenta está el botón del
// historial, que escribe `estado = anulada` y es otra decisión.
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'no_auth' }, { status: 401 });
  if (user.rol !== 'admin') {
    return NextResponse.json({ error: 'Solo un administrador puede aprobar notas de crédito.' }, { status: 403 });
  }

  try {
    const { id, aprobar, motivo } = await req.json();
    const idPedido = String(id || '').trim();
    if (!idPedido) return NextResponse.json({ error: 'Falta el id del pedido.' }, { status: 400 });

    const todas = await leerPendientes();
    const nota = todas.find((n) => String(n.id).trim() === idPedido);
    if (!nota) return NextResponse.json({ error: 'No se encontró ese pedido.' }, { status: 404 });
    // Dos pestañas abiertas, o el botón apretado dos veces. Emitir de nuevo sería emitir
    // una segunda nota de crédito por la misma entrega — pasó con Refinería el 12-dic.
    if (String(nota.estado || 'pendiente').trim() !== 'pendiente') {
      return NextResponse.json({ error: `Este pedido ya está ${nota.estado}.` }, { status: 409 });
    }

    const ahora = new Date().toISOString();

    if (!aprobar) {
      await marcarResuelta(idPedido, {
        estado: 'rechazada', motivo: String(motivo || ''),
        resuelto_por: user.email, fecha_resuelto: ahora,
        resultado: 'No se emitió nada y no se le mandó nada al cliente.',
      });
      return NextResponse.json({ ok: true, estado: 'rechazada' });
    }

    // Se cierra ANTES de emitir. Si el pedido se corta por la mitad no queda abierto para
    // apretarlo de nuevo: la factura pudo haber salido.
    if (String(nota.tipo).trim() === 'factura_extra') {
      if (!(await marcarResuelta(idPedido, { estado: 'emitiendo', resuelto_por: user.email, fecha_resuelto: ahora }))) {
        return NextResponse.json({ error: 'No se pudo anotar en la planilla, así que no se emitió nada. Probá de nuevo.' }, { status: 500 });
      }
      const payload = parse(nota.payload);
      const f = await emitirFacturaPorCorreccion({
        numeroOriginal: String(nota.numero_factura || ''), altas: Array.isArray(payload?.altas) ? payload.altas : [], usuario: user.email,
      }).catch((e: any) => ({ ok: false, error: e?.message || 'error' } as any));
      if (f.ok) await actualizarVentas(payload?.ventas);
      const detalle = f.ok
        ? `Factura ${f.numero} emitida por la diferencia. El CAE y el mail al cliente salen solos a las 15.`
        : `No se pudo emitir: ${f.error}. Antes de volver a hacerla, fijate en Xubio que no haya salido.`;
      await marcarResuelta(idPedido, { estado: f.ok ? 'aprobada' : 'error', resultado: detalle, motivo: f.ok ? '' : detalle });
      return f.ok ? NextResponse.json({ ok: true, estado: 'aprobada', detalle }) : NextResponse.json({ error: detalle }, { status: 400 });
    }

    const r = await ejecutar(nota, user.email);

    // ── Si la nota YA salió y falló lo de después ───────────────────────────────
    //
    // Marcos, 17-dic-2026: la NC de Poly quedó en "El comprobante no tiene transaccionid"
    // y en Xubio ya figuraba. El pedido se marcaba `error` y moría ahí: la nota existía,
    // sin CAE y sin mandar, y la única salida era esperar al barrido de la noche.
    //
    // Ahora el pedido queda ABIERTO pero convertido en `enviar`, con el número y el
    // transaccionid guardados. Apretar de nuevo le pide el CAE y la manda; emitir otra ya
    // no es posible, porque `enviar` no emite nada. Es lo contrario de lo que hacía antes:
    // cerrar en error era perder el único rastro de que el comprobante existe.
    if (!r.ok && r.rescate) {
      await marcarResuelta(idPedido, {
        ...r.rescate,
        estado: 'pendiente',
        motivo: r.detalle,
        resultado: r.detalle,
      });
      return NextResponse.json({
        error: `${r.detalle} La nota ya está emitida en Xubio: el pedido quedó abierto para terminar de autorizarla y mandarla, sin volver a emitir.`,
      }, { status: 400 });
    }

    await marcarResuelta(idPedido, {
      estado: r.ok ? 'aprobada' : 'error',
      resuelto_por: user.email,
      fecha_resuelto: r.ok ? ahora : '',
      resultado: r.detalle,
      motivo: r.ok ? '' : r.detalle,
    });
    if (!r.ok) return NextResponse.json({ error: r.detalle }, { status: 400 });
    return NextResponse.json({ ok: true, estado: 'aprobada', detalle: r.detalle });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'error' }, { status: 500 });
  }
}

async function actualizarVentas(upds: any): Promise<void> {
  if (!Array.isArray(upds) || !upds.length) return;
  try {
    const ventas = await readSheet<any>('Ventas');
    const filas = new Map(ventas.map((v: any) => [String(v.id_venta), v]));
    await batchUpdateRows('Ventas', 'id_venta', upds.map((u: any) => ({
      keyValue: String(u.id_venta),
      fila: filaDe(filas.get(String(u.id_venta))),
      updates: u.updates || {},
    })));
  } catch (e: any) {
    // El comprobante ya salió: eso es lo irreversible y salió bien. Que la venta no se haya
    // podido actualizar es un arreglo de planilla, no un motivo para dar todo por fallado y
    // que alguien apriete de nuevo y emita otro.
    console.error('[notas-pendientes] comprobante emitido pero no se pudo actualizar la venta:', e?.message || e);
  }
}

async function ejecutar(nota: NotaPendiente, usuario: string): Promise<{ ok: boolean; detalle: string; rescate?: Partial<NotaPendiente> }> {
  let numeroNC = String(nota.numero_nc || '').trim();
  let transaccionid = Number(nota.transaccionid) || 0;
  // Lo que hay que guardar si algo falla DESPUÉS de que la nota salió en Xubio. Mientras
  // sea undefined, nada se emitió todavía y un error puede cerrar el pedido tranquilo.
  let rescate: Partial<NotaPendiente> | undefined;

  // ── 1. Emitirla, si todavía no existe en Xubio ──────────────────────────────────
  if (String(nota.tipo).trim() === 'emitir') {
    const payload = parse(nota.payload);
    const bajas = Array.isArray(payload?.bajas) ? payload.bajas : [];
    if (!bajas.length) return { ok: false, detalle: 'El pedido quedó sin el detalle de qué acreditar.' };

    const nc: any = await emitirNCPorCorreccion({
      numeroFactura: String(nota.numero_factura || ''),
      bajas,
      usuario,
      origen: ORIGEN_NC.reparto,
    }).catch((e: any) => ({ ok: false, error: e?.message || 'error' }));
    if (!nc.ok) return { ok: false, detalle: `No se pudo emitir en Xubio: ${nc.error || 'error'}` };

    numeroNC = String(nc.numeroNC || '');
    transaccionid = Number(nc.transaccionid) || 0;

    // Xubio devuelve el comprobante creado y a veces sin el transaccionid (pasó con la NC
    // de Poly sobre B-00001-00000667). La nota existe igual: se busca por número antes de
    // darse por vencido. Ver transaccionidPorNumero en lib/xubio.ts.
    if (!transaccionid && numeroNC) {
      transaccionid = await transaccionidPorNumero(numeroNC).catch(() => 0);
    }

    // Desde acá la nota EXISTE en Xubio. Cualquier error que siga no puede volver a
    // emitirla: el pedido pasa a `enviar` y conserva con qué terminarla.
    rescate = { tipo: 'enviar', numero_nc: numeroNC, transaccionid };

    // Las cantidades de la venta pasan a decir lo que se entregó de verdad, y recién ahora:
    // si la nota no sale, la venta tiene que seguir coincidiendo con la factura. Dejarla
    // con lo entregado y la factura con lo viejo es la forma de que nadie vuelva a
    // encontrar la diferencia. (Misma regla que tenía el reparto antes de la compuerta.)
    await actualizarVentas(payload?.ventas);
  }

  if (!transaccionid) {
    return {
      ok: false, rescate,
      detalle: numeroNC
        ? `Se emitió ${numeroNC} pero Xubio no devolvió su transaccionid y tampoco apareció buscándola por número: no se puede autorizar ni enviar todavía.`
        : 'El comprobante no tiene transaccionid: no se puede autorizar ni enviar.',
    };
  }

  // ── 2. El CAE ───────────────────────────────────────────────────────────────────
  const cae = await solicitarCae(transaccionid);
  if (!cae.ok) return { ok: false, rescate, detalle: `Se emitió ${numeroNC || 'la nota'} pero AFIP no la autorizó: ${cae.error}` };

  // ── 3. Y recién ahora el mail al cliente ────────────────────────────────────────
  const destinos = String(nota.mails || '').split(/[,;]/).map((x) => x.trim()).filter((x) => x.includes('@'));
  let aviso = '';
  if (destinos.length) {
    const mail: any = await enviarComprobantePorMail({
      transaccionid, destinatarios: destinos,
      ...textoMailComprobante(String(nota.numero_nc || ''), 'nota de credito'),
    })
      .catch((e: any) => ({ ok: false, error: e?.message || 'error' }));
    if (!mail.ok) aviso = ` El CAE salió (${cae.cae}) pero el mail falló: ${mail.error}. Se puede reenviar desde Xubio.`;
    else {
      const llegoA = (mail.enviados?.length ? mail.enviados : destinos).join(', ');
      // Queda anotado para que el barrido de CAE no lo vuelva a mandar mañana.
      await updateRow(HOJA_NOTAS, 'numero_nc', numeroNC, { cae: cae.cae, mail_enviado: llegoA }).catch(() => false);
      return { ok: true, detalle: `${numeroNC} autorizada (CAE ${cae.cae}) y enviada a ${llegoA}.` };
    }
  } else {
    aviso = ' El cliente no tiene mail cargado, así que no se envió.';
  }
  await updateRow(HOJA_NOTAS, 'numero_nc', numeroNC, { cae: cae.cae }).catch(() => false);
  return { ok: true, detalle: `${numeroNC} autorizada (CAE ${cae.cae}).${aviso}` };
}

function parse(s: any): any {
  try { return JSON.parse(String(s || '{}')); } catch { return {}; }
}
