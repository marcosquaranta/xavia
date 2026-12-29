import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { readSheet, batchUpdateRows, appendRowObj, asegurarHoja, asegurarColumna, filaDe } from '@/lib/sheets';
import { leerVentasConIdsUnicos } from '@/lib/ventasIds';
import type { ClienteVenta } from '@/lib/types';
import { clavesDeVenta } from '@/lib/clavesVenta';
import { entregasDelDia, claveEntrega, nuevoIdEntrega, diferenciasDe, soloDia, esMotivo, type LineaEntrega, type Entrega, type MotivoEntrega } from '@/lib/entregas';
import { leerEntregas, guardarEntrega } from '@/lib/entregasServer';
import { esperaLaManana } from '@/lib/facturacionEmitir';
import { ventasEnEmision } from '@/lib/emisionReserva';
import { encolarNota, avisarPendientes, reemplazarPedidosDelReparto } from '@/lib/notasPendientes';
import { mailParaNotaCredito } from '@/lib/remitos';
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
//   3. la factura queda lista para que administración le dé el OK (lib/facturasListas.ts).
//
// Acá no se emite ningún comprobante, ni factura ni nota de crédito (Marcos, 29-dic-2026).
// Lo que dijo el repartidor es lo único que no se puede volver a averiguar: va primero.
// ── Quién puede entrar ───────────────────────────────────────────────
//
// Cualquiera que tenga usuario. Decisión de Marcos (28-nov-2026): los repartidores ya
// tenían cuenta y arrancar cambiándole el rol a cada uno frenaba el lanzamiento por un
// trámite.
//
// Confirmar cambia las cantidades de la venta, pero no emite nada: eso es solo de admin.
// Lo que faltó, en castellano, para que el aviso y la pantalla digan de qué se trata sin
// que haya que ir a buscar la venta. El mismo formato que usa la nota de crédito.
const resumenBajas = (ls: { key: string; cantidad: number }[]) => 'Faltó: ' + ls.map((l) => `${l.cantidad} ${l.key}`).join(' · ');
const resumenAltas = (ls: { key: string; cantidad: number }[]) => 'Se entregó de más: ' + ls.map((l) => `${l.cantidad} ${l.key}`).join(' · ');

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
    // Si la factura de esta entrega se está emitiendo justo ahora, cambiar las cantidades la
    // dejaría distinta de lo que salió. El celular guarda la confirmación y la reintenta.
    const enEmision = await ventasEnEmision();
    // Lo mismo si quedó en la cola sin terminar: puede tener ya un comprobante en Xubio.
    const seFacturaSolo = esperaLaManana(clientes.find((c) => String(c.id_control) === idControl));
    const enCola = new Set(ventas.filter((v) => String(v.exportado || '').trim() === 'PENDIENTE').map((v) => String(v.id_venta)));
    if (grupo.lineas.some((l) => enEmision.has(l.id_venta) || (!seFacturaSolo && enCola.has(l.id_venta)))) {
      return NextResponse.json({ error: 'La factura se está haciendo en este momento. Probá de nuevo en un minuto.' }, { status: 409 });
    }

    // Se parte de las líneas del grupo (que traen el pedido original) y solo se pisa el
    // `entregado`. El `pedido` NUNCA sale de lo que manda el celular: si viniera de ahí,
    // un bug del cliente podría borrar el único dato que prueba que hubo una diferencia.
    const entradas = new Map<string, number>();
    for (const l of (Array.isArray(body?.lineas) ? body.lineas : [])) {
      const key = String(l?.key || '');
      if (!key) continue;
      entradas.set(`${String(l?.id_venta || '')}||${key}`, Math.max(0, Number(l?.entregado) || 0));
    }

    const previa = entregas.find((e) => claveEntrega(e.fecha, e.id_control, e.sucursal) === clave);
    const filaVenta = new Map(ventas.map((v) => [String(v.id_venta), v]));
    const facturaDe = (id: string) => {
      const e = String(filaVenta.get(id)?.exportado || '').trim();
      return e.toUpperCase() === 'PENDIENTE' ? '' : e;
    };
    // El pedido contra el que se compara. Ya facturada: lo que dice la venta, que es lo que
    // dice la factura. Sin facturar: el original, aunque se confirme por segunda vez y la
    // venta ya diga lo entregado; si no, la diferencia desaparecería.
    const pedidoDe = (id: string, key: string, siNo: number) => {
      if (facturaDe(id)) return Number((filaVenta.get(id) as any)?.[key]) || 0;
      return previa?.lineas.find((l) => l.id_venta === id && l.key === key)?.pedido ?? siNo;
    };
    const idBase = grupo.lineas.find((l) => l.id_venta)?.id_venta || '';
    const dichas = new Set(entradas.keys());
    const lineas: LineaEntrega[] = [];
    for (const l of grupo.lineas) {
      const id = `${l.id_venta}||${l.key}`;
      const dicho = entradas.get(id);
      entradas.delete(id);
      // Anotada sin venta por la versión anterior, y ya cargada aparte.
      if (!l.id_venta && grupo.lineas.some((x) => x.id_venta && x.key === l.key)) continue;
      const id_venta = l.id_venta || idBase;
      lineas.push({
        id_venta, key: l.key, pedido: pedidoDe(id_venta, l.key, l.id_venta ? l.pedido : 0),
        entregado: dicho === undefined ? l.entregado : dicho,
      });
    }
    // ── Lo que dejó y no estaba en la lista ──
    //
    // Se suma a la venta de esa entrega, con pedido 0. Antes quedaba solo anotado en la
    // entrega y no lo facturaba nadie: el 18-dic-2026 fueron 120 hojas de roble en cuatro
    // sucursales, que hubo que facturar a mano después.
    for (const [k, entregado] of entradas) {
      const key = k.split('||')[1];
      if (!key || !claves.includes(key) || entregado <= 0) continue;
      const ya = lineas.find((l) => l.id_venta === idBase && l.key === key);
      if (!ya) lineas.push({ id_venta: idBase, key, pedido: pedidoDe(idBase, key, 0), entregado });
      // El celular reenvía la misma confirmación si no le contestaron: lo agregado ya está en
      // la venta y sumarlo otra vez lo duplicaría. Solo se suma si mandó los dos renglones.
      else if (dichas.has(`${idBase}||${key}`)) ya.entregado += entregado;
      else ya.entregado = entregado;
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
    // La factura no se toca. La diferencia queda pedida para que administración la apruebe:
    // menos de lo facturado es una nota de crédito, más es otra factura por lo que faltaba.
    // Si sube una cosa y baja otra son los dos pedidos, cada uno con su OK.
    //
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
      return NextResponse.json({ ok: true, estado: 'ya_facturada', comprobante: grupo.comprobante, nota_pendiente: false, error: '', diferencias: [] });
    }

    if (grupo.yaFacturada) {
      const difs = diferenciasDe(lineas);
      let error = '';
      const avisos: { cliente: string; detalle: string; numero_factura: string; importe: any; tipo: string }[] = [];
      const FALLO = 'No se pudo anotar la diferencia. Avisá a administración.';

      // Una entrega puede tener una venta facturada y otra que todavía no: a esa se le
      // corrige la cantidad y listo.
      const sinFactura = new Map<string, Record<string, number>>();
      for (const d of difs) if (!facturaDe(d.id_venta)) sinFactura.set(d.id_venta, { ...(sinFactura.get(d.id_venta) || {}), [d.key]: d.entregado });
      if (sinFactura.size) await batchUpdateRows('Ventas', 'id_venta', [...sinFactura].map(([id, updates]) => ({
        keyValue: id, fila: filaDe(filaVenta.get(id)), updates,
      })));

      // Las cantidades de lo facturado NO se tocan todavía: tienen que seguir coincidiendo con
      // la factura hasta que la diferencia se cierre con un comprobante. Cada pedido lleva cómo
      // quedan SUS renglones, así aprobar uno solo no da por cerrado el otro.
      const quedan = (ds: typeof difs) => {
        const porVenta = new Map<string, Record<string, number>>();
        for (const d of ds) porVenta.set(d.id_venta, { ...(porVenta.get(d.id_venta) || {}), [d.key]: d.entregado });
        return [...porVenta].map(([id_venta, updates]) => ({ id_venta, updates }));
      };
      const ids = [...new Set(lineas.map((l) => l.id_venta))];
      for (const numero_factura of new Set(ids.map(facturaDe).filter(Boolean))) {
        const suyas = ids.filter((id) => facturaDe(id) === numero_factura);
        const base = {
          numero_factura, id_control: idControl, cliente: String(grupo.cliente || ''), pedido_por: user.email,
          mails: mailParaNotaCredito(clientes.find((c) => String(c.id_control) === idControl)).emails,
        };
        // El que se corrige dos veces manda dos diferencias contra la MISMA factura. Vale la
        // última: dejar las dos acreditaría dos veces lo mismo.
        if (!(await reemplazarPedidosDelReparto(numero_factura, suyas))) { error = FALLO; continue; }
        const menos = difs.filter((d) => suyas.includes(d.id_venta) && d.delta < 0);
        const mas = difs.filter((d) => suyas.includes(d.id_venta) && d.delta > 0);
        const como = (ds: typeof difs) => ds.map((d) => ({ id_venta: d.id_venta, key: d.key, cantidad: Math.abs(d.delta) }));
        if (menos.length) {
          const detalle = resumenBajas(como(menos));
          const id = await encolarNota({ ...base, tipo: 'emitir', detalle, payload: { bajas: como(menos), ventas: quedan(menos) } });
          if (id) avisos.push({ ...base, detalle, importe: '', tipo: 'emitir' }); else error = FALLO;
        }
        if (mas.length) {
          const detalle = resumenAltas(como(mas));
          const id = await encolarNota({ ...base, tipo: 'factura_extra', detalle, payload: { altas: como(mas), ventas: quedan(mas) } });
          if (id) avisos.push({ ...base, detalle, importe: '', tipo: 'factura_extra' }); else error = FALLO;
        }
      }
      await avisarPendientes(avisos);

      return NextResponse.json({
        ok: true, estado: 'ya_facturada', comprobante: grupo.comprobante,
        nota_pendiente: avisos.length > 0, error, diferencias: difs,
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
    const diferido = seFacturaSolo;
    const porVenta = new Map<string, Record<string, any>>();
    for (const l of lineas) {
      if (!l.id_venta) continue;
      const upd = porVenta.get(l.id_venta) || {};
      upd[l.key] = l.entregado;
      porVenta.set(l.id_venta, upd);
    }
    const updates = [...porVenta.entries()].map(([idVenta, upd]) => ({
      keyValue: idVenta,
      fila: filaDe(filaVenta.get(idVenta)),
      // La cola es solo de los que se facturan solos. Los demás no llevan nada: la factura
      // aparece en la lista de administración con lo que se entregó.
      updates: diferido ? { ...upd, exportado: nadaEntregado ? '' : 'PENDIENTE' } : upd,
    }));
    if (updates.length) await batchUpdateRows('Ventas', 'id_venta', updates);

    if (nadaEntregado) {
      return NextResponse.json({
        ok: true, estado: 'rechazada', comprobante: '', motivo,
        diferencias: diferenciasDe(lineas),
      });
    }

    return NextResponse.json({
      ok: true, estado: diferido ? 'diferida' : 'espera_ok', diferido,
      comprobante: '', error: '', diferencias: diferenciasDe(lineas),
    });
  } catch (err: any) {
    console.error('[api/reparto/confirmar]', err);
    return NextResponse.json({ error: err?.message || 'server_error' }, { status: 500 });
  }
}
