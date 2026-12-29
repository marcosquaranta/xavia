import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { readSheet, batchUpdateRows, appendRowObj, asegurarHoja, asegurarColumna, filaDe } from '@/lib/sheets';
import { leerVentasConIdsUnicos } from '@/lib/ventasIds';
import type { ClienteVenta } from '@/lib/types';
import { clavesDeVenta } from '@/lib/clavesVenta';
import { entregasDelDia, claveEntrega, nuevoIdEntrega, diferenciasDe, soloDia, esMotivo, type LineaEntrega, type Entrega, type MotivoEntrega } from '@/lib/entregas';
import { leerEntregas, guardarEntrega, marcarComprobante } from '@/lib/entregasServer';
import { emitirPendientes, esperaLaManana } from '@/lib/facturacionEmitir';
import { encolarNota, avisarPendientes } from '@/lib/notasPendientes';
import { mailParaNotaCredito } from '@/lib/remitos';
import { emitirFacturaPorCorreccion } from '@/lib/facturaCorreccion';
import { fechaArgentinaHoy } from '@/lib/ocupacion';

export const dynamic = 'force-dynamic';
// 120 y no 60: corregir una entrega ya facturada emite acá mismo la nota de crédito, le
// pide el CAE y se la manda al cliente. Es lo mismo que dejó notas de crédito sin CAE en
// /api/ventas/guardar cuando esa ruta corría con el tope por defecto.
export const maxDuration = 120;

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
// Lo que faltó, en castellano, para que el aviso y la pantalla digan de qué se trata sin
// que haya que ir a buscar la venta. El mismo formato que usa la nota de crédito.
function resumenBajas(difs: { key: string; delta: number }[]): string {
  const faltantes = difs.filter((d) => d.delta < 0);
  if (!faltantes.length) return 'Se entregó menos de lo facturado.';
  return 'Faltó: ' + faltantes.map((d) => String(-d.delta) + ' ' + d.key).join(' · ');
}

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

    // ── La entrega de una venta YA FACTURADA ────────────────────────────────────────
    //
    // Antes esto sólo dejaba anotada la diferencia y le avisaba a administración, que la
    // corregía a mano desde Historial. Pedido de Marcos: que el reparto pueda volver un día
    // atrás a arreglar una entrega, y que si cambia algo la nota de crédito salga sola.
    //
    // La factura NO se toca —lo que salió a AFIP no se edita— y la diferencia se cierra con
    // el comprobante que corresponda: menos de lo facturado es una nota de crédito, más es
    // otra factura por lo que faltaba. El criterio es el MISMO que el de corregir desde
    // Historial (ver app/api/ventas/guardar/route.ts): si sube y baja a la vez no se emite
    // nada solo, porque no es una diferencia, son dos movimientos, y partirlos en una NC más
    // una factura es una decisión contable que no se toma sin mirar.
    // ── La MISMA confirmación dos veces no emite dos comprobantes ───────────────────
    //
    // El 12-dic-2026 Refinería recibió DOS notas de crédito idénticas por los mismos 12 kg
    // de lechuga crespa —A-00002-00000082 y A-00002-00000083, $112.710 cada una, con 52
    // segundos de diferencia—: se le acreditó dos veces una entrega que faltó una sola vez.
    //
    // Por qué pasa: el celular guarda la confirmación en una cola y la reenvía si la
    // primera no contestó. Emitir una NC es lento —Xubio, el CAE, el mail— y la corrida que
    // llega segunda lee la planilla ANTES de que la primera haya escrito las cantidades
    // nuevas. Las dos ven la misma diferencia y las dos la cierran.
    //
    // El freno no puede ser "esta entrega ya se confirmó": el repartidor TIENE que poder
    // volver y corregirse, y eso es justamente otra confirmación sobre la misma entrega. Lo
    // que distingue un reintento de una corrección es el contenido: un reintento manda
    // exactamente los mismos números. Si son los mismos, no hay nada nuevo que facturar.
    const mismaQueAntes = (() => {
      const previa = entregas.find((e) => claveEntrega(e.fecha, e.id_control, e.sucursal) === clave);
      if (!previa || previa.estado !== 'validada') return false;
      const firma = (ls: LineaEntrega[]) => ls
        .map((l) => `${l.id_venta}||${l.key}||${Number(l.entregado) || 0}`)
        .sort().join(';');
      return firma(previa.lineas || []) === firma(lineas);
    })();

    if (grupo.yaFacturada && mismaQueAntes) {
      // No es un error: es la misma confirmación llegando de nuevo. Se contesta que salió
      // bien —para el repartidor salió bien, y la primera vez de verdad salió— y no se
      // emite nada.
      console.warn('[reparto/confirmar] confirmación repetida sin cambios, no se emite:', clave);
    }

    if (grupo.yaFacturada && !mismaQueAntes) {
      const difs = diferenciasDe(lineas);
      // Sólo las líneas que vienen de una venta de ESTA factura: una línea extra que el
      // repartidor agregó a mano no tiene venta ni precio facturado contra el que comparar.
      const bajas = difs.filter((d) => d.id_venta && d.delta < 0).map((d) => ({ id_venta: d.id_venta, key: d.key, cantidad: -d.delta }));
      const altas = difs.filter((d) => d.id_venta && d.delta > 0).map((d) => ({ id_venta: d.id_venta, key: d.key, cantidad: d.delta }));

      let notaCredito = '', facturaExtra = '', errorComprobante = '';
      // La nota quedó esperando el OK de administración. Para el repartidor no es un error
      // —él hizo lo suyo— pero tampoco es "ya está".
      let pendienteAviso = false;
      if (bajas.length && altas.length) {
        errorComprobante = 'La corrección sube y baja a la vez: no se emite nada solo. Queda para administración.';
      } else if (bajas.length) {
        // ── La nota de crédito ya no sale sola ──────────────────────────────
        //
        // Hasta el 14-dic-2026 acá se emitía, se autorizaba y se le mandaba al cliente sin
        // que nadie la mirara. Ese día Compras de DAVID ROSENTAL pidió por escrito que
        // dejaran de llegarles notas de crédito que no piden, y Marcos pidió la compuerta:
        // que avise y que no salga nada hasta que él apriete.
        //
        // Queda anotado el pedido con TODO lo que hace falta para emitirla después: las
        // bajas y cómo quedan las ventas. Reconstruir eso más tarde sería adivinar lo que
        // el repartidor dijo.
        //
        // Las cantidades de la venta NO se tocan todavía: la venta tiene que seguir
        // coincidiendo con la factura mientras la diferencia no esté cerrada con un
        // comprobante. Es la misma regla de antes, con el comprobante llegando más tarde.
        const upsVenta: { id_venta: string; updates: Record<string, any> }[] = [];
        const porVentaPend = new Map<string, Record<string, any>>();
        for (const l of lineas) {
          if (!l.id_venta) continue;
          const upd = porVentaPend.get(l.id_venta) || {};
          upd[l.key] = l.entregado;
          porVentaPend.set(l.id_venta, upd);
        }
        for (const [idVenta, upd] of porVentaPend) upsVenta.push({ id_venta: idVenta, updates: upd });

        const idPedido = await encolarNota({
          tipo: 'emitir',
          numero_factura: String(grupo.comprobante || ''),
          id_control: String(idControl),
          cliente: String(grupo.cliente || ''),
          detalle: resumenBajas(difs),
          payload: { bajas, ventas: upsVenta },
          mails: mailParaNotaCredito(clientes.find((c) => String(c.id_control) === String(idControl))).emails,
          pedido_por: user.email,
        });
        if (idPedido) {
          notaCredito = '';
          pendienteAviso = true;
          await avisarPendientes([{
            cliente: String(grupo.cliente || ''), detalle: resumenBajas(difs),
            numero_factura: String(grupo.comprobante || ''), importe: '', tipo: 'emitir',
          }]);
        } else {
          errorComprobante = 'No se pudo anotar la diferencia para que administración la apruebe. Avisá a administración.';
        }
      } else if (altas.length) {
        const f = await emitirFacturaPorCorreccion({ numeroOriginal: String(grupo.comprobante || ''), altas, usuario: user.email })
          .catch((e: any) => ({ ok: false, error: e?.message || 'error' } as any));
        if (f.ok) facturaExtra = String((f as any).numero || '');
        else errorComprobante = String((f as any).error || 'no se pudo emitir la factura por la diferencia');
      }

      // Las cantidades de la venta pasan a decir lo que de verdad se entregó, pero SÓLO si
      // la diferencia quedó cerrada con un comprobante. Si no salió, la venta tiene que
      // seguir coincidiendo con la factura: dejarla con lo entregado y la factura con lo
      // viejo es la forma de que nadie vuelva a encontrar la diferencia.
      //
      // `exportado` no se toca en ningún caso: esa venta es de esa factura, y la nota de
      // crédito o la factura extra son comprobantes aparte.
      // Solo la factura extra: la nota de crédito pasó a la cola de aprobación, y la venta
      // se actualiza recién cuando la nota se emite de verdad (ver el resolver).
      if (facturaExtra && difs.length) {
        const porVentaFact = new Map<string, Record<string, any>>();
        for (const l of lineas) {
          if (!l.id_venta) continue;
          const upd = porVentaFact.get(l.id_venta) || {};
          upd[l.key] = l.entregado;
          porVentaFact.set(l.id_venta, upd);
        }
        const filas = new Map(ventas.map((v) => [String(v.id_venta), v]));
        const ups = [...porVentaFact.entries()].map(([idVenta, upd]) => ({
          keyValue: idVenta, fila: filaDe(filas.get(idVenta)), updates: upd,
        }));
        if (ups.length) await batchUpdateRows('Ventas', 'id_venta', ups);
      }

      return NextResponse.json({
        ok: true, estado: 'ya_facturada', comprobante: grupo.comprobante,
        nota_credito: notaCredito, factura_extra: facturaExtra,
        nota_pendiente: pendienteAviso,
        error: errorComprobante,
        diferencias: difs,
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
    // Las sucursales de un cliente se confirman una atrás de la otra: la factura de esta la
    // puede estar haciendo la confirmación anterior. No es un error.
    const enCurso = !emitida && r.errores.some((e) => e.enCurso);
    if (emitida?.numero) await marcarComprobante(entrega, String(emitida.numero));

    return NextResponse.json({
      ok: true,
      estado: emitida ? 'facturada' : diferido ? 'diferida' : enCurso ? 'en_curso' : 'sin_facturar',
      diferido,
      comprobante: emitida?.numero || '',
      // Un error de Xubio NO es un error de la confirmación: lo que dijo el repartidor ya
      // está guardado y la venta quedó en la cola. Se informa para que la pantalla lo
      // pueda decir sin asustar, y para que quede en los logs.
      error: r.errores.find((e) => !e.enCurso)?.error || '',
      diferencias: diferenciasDe(lineas),
    });
  } catch (err: any) {
    console.error('[api/reparto/confirmar]', err);
    return NextResponse.json({ error: err?.message || 'server_error' }, { status: 500 });
  }
}
