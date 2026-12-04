import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { readSheet, batchUpdateRows, appendRowObj, asegurarHoja, asegurarColumna, filaDe } from '@/lib/sheets';
import { leerVentasConIdsUnicos } from '@/lib/ventasIds';
import type { ClienteVenta } from '@/lib/types';
import { clavesDeVenta } from '@/lib/clavesVenta';
import { entregasDelDia, claveEntrega, nuevoIdEntrega, diferenciasDe, soloDia, esMotivo, type LineaEntrega, type Entrega, type MotivoEntrega } from '@/lib/entregas';
import { leerEntregas, guardarEntrega, marcarComprobante } from '@/lib/entregasServer';
import { emitirPendientes, esperaLaManana } from '@/lib/facturacionEmitir';
import { fechaArgentinaHoy } from '@/lib/ocupacion';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Hasta cuántos días atrás se puede confirmar una entrega.
//
// Un día o dos pasa todo el tiempo: se confirma al volver al depósito, o al otro día a la
// mañana. Más de una semana ya no es una corrección de reparto, es otra conversación — y
// significaría reescribir una venta de hace dos semanas que probablemente ya se facturó.
const DIAS_ATRAS = 7;

const HEADERS_CAJONES = ['id_movimiento', 'fecha', 'id_control', 'nombre_cliente', 'sucursal', 'tipo', 'cantidad', 'usuario', 'notas', 'diferencia_paq'];

// ── Confirmar una entrega ────────────────────────────────────────────────────────────
//
// El orden importa y no es casual:
//
//   1. se guarda la entrega,
//   2. se actualiza la venta con lo que se entregó,
//   3. recién ahí se emite la factura.
//
// Si Xubio falla, la entrega ya quedó registrada. Al revés —emitir primero— una caída de
// Xubio dejaría al repartidor con la pantalla en rojo y sin rastro de lo que dijo, que es
// lo único acá que no se puede volver a averiguar.
// ── Quién puede entrar ───────────────────────────────────────────────
//
// Cualquiera que tenga usuario. Decisión de Marcos (28-nov-2026): los repartidores ya
// tenían cuenta y arrancar cambiándole el rol a cada uno frenaba el lanzamiento por un
// trámite.
//
// Lo que eso implica, dicho para que no se pierda: confirmar una entrega EMITE UNA FACTURA
// en AFIP, así que esto es lo único que un rol `usuario` puede hacer que mueve plata. El
// resto de la plata sigue siendo solo de admin. El día que se quiera cerrar, se vuelve a
// pedir el rol `reparto` acá y en los dos endpoints, y nada más cambia.
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'no_auth' }, { status: 401 });
  try {
    const body = await req.json();
    const fecha = soloDia(body?.fecha);
    const idControl = String(body?.id_control || '').trim();
    const sucursal = String(body?.sucursal || '');
    const nota = String(body?.nota || '').slice(0, 300);
    const cajonesDevueltos = Math.max(0, Math.round(Number(body?.cajones_devueltos) || 0));
    const cajonesDejados = Math.max(0, Math.round(Number(body?.cajones_dejados) || 0));
    // Por qué se entregó de menos. Solo los de la lista: cualquier otra cosa se descarta en
    // vez de guardarse, para que el motivo siga sirviendo para contar.
    const motivo = esMotivo(body?.motivo) ? (String(body.motivo) as MotivoEntrega) : '';
    if (!fecha || !idControl) return NextResponse.json({ error: 'Faltan datos de la entrega.' }, { status: 400 });

    const hoy = fechaArgentinaHoy();
    const diasAtras = Math.round((Date.parse(`${hoy}T12:00:00Z`) - Date.parse(`${fecha}T12:00:00Z`)) / 86400000);
    if (!(diasAtras >= 0)) return NextResponse.json({ error: 'No se puede confirmar una entrega de una fecha futura.' }, { status: 400 });
    if (diasAtras > DIAS_ATRAS) {
      return NextResponse.json({ error: `Esa entrega es de hace ${diasAtras} días. Avisale a administración.` }, { status: 400 });
    }

    const [ventas, clientes, entregas, claves] = await Promise.all([
      leerVentasConIdsUnicos(),
      readSheet<ClienteVenta>('Clientes'),
      leerEntregas(),
      clavesDeVenta(),
    ]);

    const clave = claveEntrega(fecha, idControl, sucursal);
    const grupo = entregasDelDia(ventas, clientes, entregas, fecha, claves).find((g) => g.clave === clave);
    if (!grupo) return NextResponse.json({ error: 'Esa entrega ya no está en la lista del día.' }, { status: 404 });

    // ── Lo que dijo el repartidor, cruzado contra lo que había ──────────────────────
    //
    // Se parte de las líneas del grupo (que traen el pedido original) y solo se pisa el
    // `entregado`. El `pedido` NUNCA sale de lo que manda el celular: si viniera de ahí,
    // un bug del cliente podría borrar el único dato que prueba que hubo una diferencia.
    const entradas = new Map<string, number>();
    for (const l of (Array.isArray(body?.lineas) ? body.lineas : [])) {
      const key = String(l?.key || '');
      if (!key) continue;
      entradas.set(`${String(l?.id_venta || '')}||${key}`, Math.max(0, Number(l?.entregado) || 0));
    }

    const lineas: LineaEntrega[] = grupo.lineas.map((l) => {
      const dicho = entradas.get(`${l.id_venta}||${l.key}`);
      entradas.delete(`${l.id_venta}||${l.key}`);
      return { ...l, entregado: dicho === undefined ? l.pedido : dicho };
    });
    // Lo que dejó y no estaba en la lista. No crea una venta —cargar sigue siendo del
    // admin— pero queda registrado y sale en el mail del día.
    for (const [k, entregado] of entradas) {
      const key = k.split('||')[1];
      if (!key || !claves.includes(key) || entregado <= 0) continue;
      lineas.push({ id_venta: '', key, pedido: 0, entregado });
    }

    const entrega: Entrega = {
      id_entrega: nuevoIdEntrega(fecha),
      fecha, id_control: idControl, sucursal,
      estado: 'validada',
      motivo,
      validado_por: user.email,
      validado_en: new Date().toISOString(),
      lineas,
      cajones_dejados: cajonesDejados,
      cajones_devueltos: cajonesDevueltos,
      nota,
      comprobante: grupo.comprobante || '',
    };

    // 1. La entrega, primero y pase lo que pase.
    await guardarEntrega(entrega);

    // 2. Los cajones, los dos lados. Se escribe la misma hoja y con la misma forma que
    //    /api/cajones/movimiento: la pantalla de Cajones los lee sin enterarse de que
    //    vinieron de acá. `diferencia_paq` queda en 0 — es solo para los ajustes por
    //    conteo físico, y esto no es un conteo.
    //
    //    Van como DOS movimientos y no como el neto: el saldo sale igual, pero el neto
    //    borra la única información que hay acá —cuántos se dejaron y cuántos volvieron—
    //    y eso es justo lo que se quiere mirar cuando un cliente acumula cajones afuera.
    const movs: { tipo: 'entrega' | 'devolucion'; cantidad: number }[] = [
      ...(cajonesDejados > 0 ? [{ tipo: 'entrega' as const, cantidad: cajonesDejados }] : []),
      ...(cajonesDevueltos > 0 ? [{ tipo: 'devolucion' as const, cantidad: cajonesDevueltos }] : []),
    ];
    if (movs.length) {
      try {
        await asegurarHoja('CajonesMovimientos', HEADERS_CAJONES);
        await asegurarColumna('CajonesMovimientos', 'sucursal');
        for (const m of movs) {
          await appendRowObj('CajonesMovimientos', {
            id_movimiento: `CAJ-${Date.now()}-${m.tipo === 'entrega' ? 'E' : 'D'}`,
            fecha, id_control: idControl,
            nombre_cliente: grupo.cliente,
            sucursal,
            tipo: m.tipo,
            cantidad: m.cantidad,
            usuario: user.email,
            notas: 'Cargado desde el reparto al confirmar la entrega',
            diferencia_paq: 0,
          });
        }
      } catch (e) {
        // Un cajón que no se pudo anotar no puede tumbar la confirmación de la entrega:
        // la entrega decide una factura, el cajón no.
        console.error('[api/reparto/confirmar] cajones:', e);
      }
    }

    // Lo que ya salió a AFIP no se toca. La entrega igual queda registrada: es lo que
    // después permite ver la diferencia y decidir si va una nota de crédito.
    if (grupo.yaFacturada) {
      return NextResponse.json({
        ok: true, estado: 'ya_facturada', comprobante: grupo.comprobante,
        diferencias: diferenciasDe(lineas),
      });
    }

    // ── El pedido rechazado entero ────────────────────────────────────────────────
    //
    // Si no quedó nada, no hay factura que hacer: una factura sin renglones Xubio la
    // rechaza, y marcar la venta PENDIENTE la dejaría dando vueltas para siempre en la
    // cola de facturación, apareciendo como "sin facturar" todos los días.
    //
    // Las cantidades igual se escriben en cero: lo que se entregó es cero, y el stock, el
    // resultado y la deuda del cliente tienen que decir eso. La venta queda sin número de
    // factura porque no hubo factura, que es exactamente lo que pasó.
    const nadaEntregado = lineas.every((l) => (Number(l.entregado) || 0) <= 0);

    // 3. La venta pasa a decir lo que se entregó. A partir de acá, todo lo que lee ventas
    //    —estadísticas, cámara, cobranzas, el reporte— ve la realidad y no el pedido.
    const porVenta = new Map<string, Record<string, any>>();
    for (const l of lineas) {
      if (!l.id_venta) continue;
      const upd = porVenta.get(l.id_venta) || {};
      upd[l.key] = l.entregado;
      porVenta.set(l.id_venta, upd);
    }
    const filasVenta = new Map(ventas.map((v) => [String(v.id_venta), v]));
    const updates = [...porVenta.entries()].map(([idVenta, upd]) => ({
      keyValue: idVenta,
      fila: filaDe(filasVenta.get(idVenta)),
      updates: { ...upd, exportado: nadaEntregado ? '' : 'PENDIENTE' },
    }));
    if (updates.length) await batchUpdateRows('Ventas', 'id_venta', updates);

    if (nadaEntregado) {
      return NextResponse.json({
        ok: true, estado: 'rechazada', comprobante: '', motivo,
        diferencias: diferenciasDe(lineas),
      });
    }

    // 4. Y recién ahora la factura, con lo que se entregó.
    //
    // Salvo que la ficha del cliente diga que se le factura a la mañana siguiente: ahí
    // `emitirPendientes` no emite nada y la venta queda PENDIENTE a propósito (ver
    // `esperaLaManana`). Se avisa para que la pantalla del repartidor pueda decir qué pasó:
    // "Administración la va a facturar" es cierto pero suena a que algo falló.
    const diferido = esperaLaManana(clientes.find((c) => String(c.id_control) === String(idControl)));
    const r = await emitirPendientes(null, { pares: [{ id_control: idControl, fecha }] });
    const emitida = r.emitidas[0];
    if (emitida?.numero) await marcarComprobante(entrega, String(emitida.numero));

    return NextResponse.json({
      ok: true,
      estado: emitida ? 'facturada' : diferido ? 'diferida' : 'sin_facturar',
      diferido,
      comprobante: emitida?.numero || '',
      // Un error de Xubio NO es un error de la confirmación: lo que dijo el repartidor ya
      // está guardado y la venta quedó en la cola. Se informa para que la pantalla lo
      // pueda decir sin asustar, y para que quede en los logs.
      error: r.errores[0]?.error || '',
      diferencias: diferenciasDe(lineas),
    });
  } catch (err: any) {
    console.error('[api/reparto/confirmar]', err);
    return NextResponse.json({ error: err?.message || 'server_error' }, { status: 500 });
  }
}
