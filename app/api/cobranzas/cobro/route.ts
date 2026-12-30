import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { readSheet, updateRow } from '@/lib/sheets';
import { borrarCobranza } from '@/lib/xubio';
import { guardarEdicion } from '@/lib/cobranzasEdit';
import { HOJA_COBROS, registrarCobro, registrarCobroEnPartes, type CobroRegistrado, type ParteCobro } from '@/lib/cobros';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Carga manual de un cobro. La lógica está en lib/cobros.ts porque la bandeja de cobranzas
// registra por el mismo camino.
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'no_auth' }, { status: 401 });
  if (user.rol !== 'admin') return NextResponse.json({ error: 'Solo un administrador puede registrar cobros.' }, { status: 403 });
  try {
    const body = await req.json();

    // Cobro en varias fechas (un cheque a 30 días, media entrega ahora y media después).
    // La suma la valida el servidor y no el formulario: si las partes no dan el total, la
    // factura queda cancelada por un monto que nadie transfirió nunca.
    const partes: ParteCobro[] = Array.isArray(body.partes) ? body.partes : [];
    if (partes.length > 1) {
      const total = Math.round(Number(body.importe) * 100) / 100;
      const suma = Math.round(partes.reduce((a, x) => a + (Number(x?.importe) || 0), 0) * 100) / 100;
      if (Math.abs(suma - total) > 0.01) {
        return NextResponse.json({ error: `Las partes suman $${suma.toLocaleString('es-AR')} y el cobro es de $${total.toLocaleString('es-AR')}. Tienen que dar lo mismo.` }, { status: 400 });
      }
      const rp = await registrarCobroEnPartes({
        idControl: String(body.id_control || ''),
        cuentaId: Number(body.cuentaId),
        observacion: String(body.observacion || ''),
        comprobantes: Array.isArray(body.comprobantes) ? body.comprobantes : [],
        retencion: Number(body.retencion) || 0,
        usuario: user.email,
        // Un cobro en partes son varias cobranzas, así que era el caso que MÁS esperaba:
        // tres o cuatro lecturas a Xubio por cada parte. Va diferido como el resto.
        diferido: body.ahora !== true,
      }, partes);
      if (!rp.ok) return NextResponse.json({ error: rp.error, partesHechas: rp.partes.filter((x) => x.ok).length }, { status: rp.status || 500 });
      return NextResponse.json({
        ok: true, partes: rp.partes.length,
        id_cobro: rp.partes[0].idCobro,
        numeroRecibo: rp.partes.map((x) => x.numeroRecibo).filter(Boolean).join(', '),
      });
    }

    // ── Se registra acá y se manda a Xubio de noche ────────────────────────────────
    //
    // Por defecto diferido: lo que hacía esperar no era escribir en Xubio sino las tres o
    // cuatro lecturas que hay que hacerle antes para armar la cobranza (ver
    // lib/cobrosDiferidos.ts). La factura se da por cobrada igual — eso sale de la hoja de
    // la app — y el comprobante sale en la tanda de la noche.
    //
    // `ahora: true` fuerza el camino completo contra Xubio, para cuando hace falta el
    // recibo en el momento.
    const r = await registrarCobro({
      idControl: String(body.id_control || ''),
      fecha: String(body.fecha || ''),
      importe: Number(body.importe),
      cuentaId: Number(body.cuentaId),
      observacion: String(body.observacion || ''),
      comprobantes: Array.isArray(body.comprobantes) ? body.comprobantes : [],
      retencion: Number(body.retencion) || 0,
      parciales: String(body.parciales || ''),
      usuario: user.email,
      diferido: body.ahora !== true,
    });
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status || 500 });
    return NextResponse.json({
      ok: true, id_cobro: r.idCobro, transaccionid: r.transaccionid,
      numeroRecibo: r.numeroRecibo, circuito: r.circuito,
      pendienteXubio: r.pendienteXubio || false, mensaje: r.mensaje || '',
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'server_error' }, { status: 500 });
  }
}

// ── Deshacer un cobro ────────────────────────────────────────────────────────────────
//
// Dos caminos distintos, y la diferencia importa:
//
//  · Por defecto: el cobro nunca existió —se cargó por error— así que se borra también en
//    Xubio.
//  · `sin_xubio: true`: el asiento de Xubio está bien, o ya lo borraron a mano allá, y lo
//    que está mal es NUESTRO registro. Pedido de Marcos (3-dic-2026): "una opción que sea
//    ELIMINAR (sin xubio), para sacarlo de nuestro registro... sin hacer nada en xubio".
//    Ahí no se llama a Xubio ni una vez.
//
// En los dos casos la fila NO se borra: se marca anulada, para que quede el rastro de que
// existió y se dio de baja. Un cobro que desaparece sin dejar nada no se puede discutir.
//
// Y en el segundo caso hace falta algo más: la cuenta corriente del cliente no se arma con
// nuestra hoja, se arma con lo que Xubio devuelve. Marcar la fila anulada y dejar ahí el
// movimiento de Xubio no cambiaría nada de lo que se ve. Por eso se saca también de esa
// cuenta (lib/cobranzasEdit.ts), que es lo único que la app puede hacer sin tocar Xubio.
export async function DELETE(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'no_auth' }, { status: 401 });
  if (user.rol !== 'admin') return NextResponse.json({ error: 'Solo un administrador puede anular cobros.' }, { status: 403 });
  try {
    const body = await req.json();
    const id_cobro = body?.id_cobro;
    // ── Borrar una cobranza que la app no registró ────────────────────────────────────
    //
    // Desde "Cobranzas del mes" —que es el espejo de Xubio— lo único que hay es el
    // transaccionid: esa lista muestra TODAS las cobranzas, también las que alguien cargó a
    // mano en Xubio y que nunca pasaron por la app. Pedido de Marcos (4-dic-2026): "en
    // cobranzas dejame cambiar la fecha, o eliminar la cobranza esa".
    //
    // Es la misma operación y por eso vive acá y no en una ruta nueva: borrar un cobro tiene
    // que hacer siempre las mismas dos cosas —sacarlo de Xubio y sacarlo de nuestra cuenta—
    // y dos rutas que borran cobros son dos formas de olvidarse de una de las dos.
    const tidPedido = Number(body?.transaccionid) || 0;
    const sinXubio = body?.sin_xubio === true;
    const motivo = String(body?.motivo || '').trim();
    if (!id_cobro && !(tidPedido > 0)) return NextResponse.json({ error: 'Falta el cobro.' }, { status: 400 });
    // El motivo es obligatorio solo acá: un cobro anulado en los dos lados no deja
    // pregunta abierta, pero uno que sigue en Xubio y no está en nuestra cuenta sí, y
    // dentro de seis meses no se puede reconstruir de ningún otro lado.
    if (sinXubio && !motivo) {
      return NextResponse.json({ error: 'Escribí por qué se saca de nuestro registro.' }, { status: 400 });
    }

    const previos = await readSheet<CobroRegistrado>(HOJA_COBROS).catch(() => []);
    // Por id de cobro si vino, y si no por la transacción de Xubio. Lo segundo puede no
    // encontrar nada y está bien: significa que la cobranza existe en Xubio pero nunca la
    // registró la app, y entonces solo hay que borrarla de allá.
    const cobro = id_cobro
      ? previos.find((c) => String(c.id_cobro) === String(id_cobro))
      : previos.find((c) => Number(c.transaccionid) === tidPedido && String(c.estado) !== 'anulado');
    if (id_cobro && !cobro) return NextResponse.json({ error: 'No se encontró el cobro.' }, { status: 404 });
    if (cobro && String(cobro.estado) === 'anulado') return NextResponse.json({ error: 'Ese cobro ya está anulado.' }, { status: 400 });

    const tid = Number(cobro?.transaccionid) || tidPedido;
    if (sinXubio) {
      // Primero se saca de la cuenta y después se anula la fila. En ese orden, si algo
      // falla a la mitad queda un cobro que no se ve pero sigue vivo en el registro —que
      // es raro pero inofensivo—, y no uno anulado que igual sigue sumando en la cuenta
      // corriente, que es un saldo mal.
      if (tid > 0) {
        await guardarEdicion({
          transaccionid: String(tid), oculta: true,
          nota: `eliminado del registro de la app sin tocar Xubio: ${motivo}`,
          usuario: user.email,
        });
      }
      if (cobro) await updateRow(HOJA_COBROS, 'id_cobro', String(cobro.id_cobro), { estado: 'anulado' });
      return NextResponse.json({
        ok: true, sinXubio: true,
        mensaje: tid > 0
          ? '✓ Sacado de nuestro registro y de la cuenta corriente. En Xubio no se tocó nada.'
          : '✓ Sacado de nuestro registro. No tenía movimiento en Xubio.',
      });
    }

    if (tid > 0) {
      const r = await borrarCobranza(tid);
      if (!r.ok) return NextResponse.json({ error: `Xubio no pudo borrarlo: ${r.error}` }, { status: 502 });
    }
    if (cobro) await updateRow(HOJA_COBROS, 'id_cobro', String(cobro.id_cobro), { estado: 'anulado' });
    // Y se saca de esta lista. Borrarla en Xubio no alcanza: la caché local todavía la
    // tiene y se reescribe recién a la noche, así que hasta entonces la pantalla seguiría
    // mostrando —y sumando— una cobranza que ya no existe.
    if (tid > 0) {
      await guardarEdicion({
        transaccionid: String(tid), oculta: true,
        nota: `borrada de Xubio desde la app${motivo ? `: ${motivo}` : ''}`,
        usuario: user.email,
      }).catch(() => null);
    }
    return NextResponse.json({ ok: true, mensaje: '✓ Cobro anulado, acá y en Xubio.' });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'server_error' }, { status: 500 });
  }
}

// Deshace un "eliminar sin Xubio": el cobro vuelve a nuestro registro y a la cuenta
// corriente. Las dos cosas juntas, porque eliminarlo fueron las dos: un cobro que vuelve a
// la cuenta pero sigue anulado en el registro deja las facturas que cubría figurando
// impagas, y la pantalla diría una cosa y los reclamos otra.
//
// Tampoco toca Xubio. No hay nada que restaurar allá: nunca se borró.
export async function PATCH(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'no_auth' }, { status: 401 });
  if (user.rol !== 'admin') return NextResponse.json({ error: 'Solo un administrador puede hacer esto.' }, { status: 403 });
  try {
    const { id_cobro } = await req.json();
    if (!id_cobro) return NextResponse.json({ error: 'Falta el cobro.' }, { status: 400 });

    const previos = await readSheet<CobroRegistrado>(HOJA_COBROS).catch(() => []);
    const cobro = previos.find((c) => String(c.id_cobro) === String(id_cobro));
    if (!cobro) return NextResponse.json({ error: 'No se encontró el cobro.' }, { status: 404 });
    if (String(cobro.estado) !== 'anulado') return NextResponse.json({ error: 'Ese cobro no está anulado.' }, { status: 400 });

    const tid = Number(cobro.transaccionid);
    // Esto restaura NUESTRO lado y nada más. Si el cobro se había anulado borrándolo en
    // Xubio, el movimiento de allá ya no existe y esto no lo trae de vuelta: deja el
    // registro afirmando un cobro que Xubio no tiene.
    //
    // Por eso el botón solo aparece en la cuenta corriente, sobre un movimiento que Xubio
    // sigue devolviendo: si está en esa lista, allá está. Llamando a esta ruta a mano esa
    // garantía no existe.
    if (tid > 0) {
      await guardarEdicion({ transaccionid: String(tid), oculta: false, usuario: user.email });
    }
    await updateRow(HOJA_COBROS, 'id_cobro', String(id_cobro), { estado: 'registrado' });
    return NextResponse.json({ ok: true, mensaje: '✓ El cobro vuelve a nuestro registro y a la cuenta corriente.' });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'server_error' }, { status: 500 });
  }
}
