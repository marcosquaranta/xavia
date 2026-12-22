import { NextRequest, NextResponse } from 'next/server';
import { isAdmin } from '@/lib/auth';
import { readSheet, batchUpdateRows, filaDe } from '@/lib/sheets';
import { leerVentasConIdsUnicos } from '@/lib/ventasIds';
import type { ClienteVenta, PrecioVenta, ConfigItem, VentaDia } from '@/lib/types';
import { clavesDeVenta, tieneCantidad } from '@/lib/clavesVenta';
import {
  sinConfirmarAlCierre, atrasadasSinFacturar, DIAS_ARRASTRE_CIERRE, trabadasEnPendiente,
  diferenciasDe, patronesPedidoViejo, soloDia, etiquetaMotivo, type Entrega,
} from '@/lib/entregas';
import { getComprobantes } from '@/lib/xubio';
import { nombreClienteComprobante } from '@/lib/recordatoriosCobro';
import { leerEntregas } from '@/lib/entregasServer';
import { emitirPendientes } from '@/lib/facturacionEmitir';
import { fechaArgentinaHoy } from '@/lib/ocupacion';
import { destinatariosDe } from '@/lib/avisosConfig';
import { precioFinal } from '@/lib/estadisticasVentas';
import { LABELS_LARGOS } from '@/lib/articulos';
import { nombreClienteVisible } from '@/lib/clientes';

export const dynamic = 'force-dynamic';
// ── Por qué 300 y no 60 ────────────────────────────────────────────────────────────
//
// Esto emite facturas en serie, y cada una es una llamada a Xubio para emitir, otra para el
// CAE y otra para el mail. Con seis clientes pendientes se pasa del minuto sin esfuerzo, y
// al pasarse Vercel MATA la función a mitad de la cola. Lo que queda es lo peor de los dos
// mundos: las filas ya quedaron marcadas 'PENDIENTE' —eso se escribe de una, antes de
// emitir— y las que no llegaron a emitirse se quedan así para siempre, porque la red de
// seguridad saltea todo lo que tenga algo escrito en `exportado`.
//
// Pasó el 11-dic-2026: las ventas del 10 se cargaron 23:07, el cierre del 11 las tomó,
// emitió La Reina y las dos de La Esperanza, y se cortó antes de Pacheco y CARNES SRL. Al
// otro día el aviso de "ventas sin facturar" las reclamó —con razón— y hubo que facturarlas
// a mano. 300 es el máximo que admite el plan.
export const maxDuration = 300;

const BASE = 'https://xavia-self.vercel.app';

// ══ Las 14 h: se cierra el día ════════════════════════════════════════════════════════
//
// Dos cosas, en este orden:
//
//  1. Se factura todo lo que se cargó y nadie confirmó, con las cantidades que se cargaron.
//     Esto es lo que hace que la herramienta no pueda romper nada: el día que el reparto no
//     use el celular, la facturación del día sale igual, como salía antes de que esto
//     existiera. El único costo es que esas facturas salen a las 14 y no a la mañana.
//
//  2. Sale el mail de diferencias.
//
// Se manda lo que se CONFIRMÓ en las últimas 24 h, no lo que tiene fecha de hoy. Así una
// entrega que se confirma tarde (al volver al depósito, o a la mañana siguiente) aparece
// exactamente una vez, y no se repite todos los días hasta que alguien la mire.
const VENTANA_HORAS = 24;

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  const cronSecret = process.env.CRON_SECRET;
  const esCron = !cronSecret || authHeader === `Bearer ${cronSecret}`;
  if (!esCron && !(await isAdmin())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  // `ver=1` muestra qué haría sin facturar ni mandar nada. Es la única forma de probar esto
  // sin emitir comprobantes en AFIP.
  const soloVer = new URL(req.url).searchParams.get('ver') === '1';

    // ── La segunda ronda ──────────────────────────────────────────────────
    //
    // Idea de Marcos (14-dic-2026): si la corrida de las 14 deja algo afuera por tiempo,
    // que pase otra atrás y lo levante, en vez de esperar al día siguiente.
    //
    // Es la misma función con el resumen apagado: el mail del cierre sale una sola vez al
    // día, y dos mails iguales a las 14 y a las 14:15 serían ruido que se aprende a
    // ignorar. Esta ronda factura y se calla; si algo falla, aparece en el resumen de
    // mañana y en el aviso de ventas sin facturar.
    const segundaRonda = req.nextUrl.searchParams.get('solo') === 'facturar';

  try {
    const hoy = fechaArgentinaHoy();
    const [ventas, clientes, precios, entregas, claves, config] = await Promise.all([
      leerVentasConIdsUnicos(),
      readSheet<ClienteVenta>('Clientes'),
      readSheet<PrecioVenta>('Precios'),
      leerEntregas(),
      clavesDeVenta(),
      readSheet<ConfigItem>('Configuracion').catch(() => [] as ConfigItem[]),
    ]);

    // ── 0. Rescatar lo que quedó trabado en PENDIENTE ────────────────────────────────
    //
    // Antes que nada, porque de esto depende qué cuenta como pendiente más abajo. Una fila
    // marcada 'PENDIENTE' de un día anterior es una emisión que se cortó por la mitad (ver
    // trabadasEnPendiente). Hay dos casos y se resuelven al revés:
    //
    //   · La factura SÍ se emitió en Xubio y lo que faltó fue escribir el número. Se busca
    //     el comprobante de ese cliente en esa fecha y se escribe. No se emite nada.
    //   · No hay comprobante. Entonces la fila se devuelve a vacío para que el barrido de
    //     abajo la tome como cualquier otra venta sin facturar.
    //
    // Cruzar contra Xubio antes de decidir no es prolijidad: emitir cuando el comprobante
    // ya existía le manda al cliente una factura duplicada, y deshacer eso es una nota de
    // crédito y una conversación.
    const trabadas = trabadasEnPendiente(ventas, hoy);
    const rescatadas: { numero: string; cliente: string; fecha: string }[] = [];
    const devueltasALaCola: string[] = [];
    if (trabadas.length && !soloVer) {
      const fechas = trabadas.map((t) => t.fecha).sort();
      const comps = await getComprobantes(fechas[0], hoy).catch(() => [] as any[]);
      const norm = (x: any) => String(x || '').trim().toUpperCase()
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ');
      const nombrePorId = new Map(clientes.map((c) => [String(c.id_control), norm(c.nombre_xubio || c.nombre_display)]));
      const filas = new Map(ventas.map((v) => [String(v.id_venta), v]));
      // Un comprobante por cliente y fecha. Si hay varios del mismo día —dos sucursales—
      // se van tomando de a uno para no escribir el mismo número en las dos filas.
      const disponibles = new Map<string, string[]>();
      for (const c of comps as any[]) {
        if (Number(c?.tipo) !== 1) continue;
        const k = `${String(c?.fecha || '').slice(0, 10)}__${norm(nombreClienteComprobante(c))}`;
        if (!disponibles.has(k)) disponibles.set(k, []);
        disponibles.get(k)!.push(String(c?.numeroDocumento || ''));
      }
      // Los números que las OTRAS filas ya tienen escritos no se pueden reasignar.
      const yaUsados = new Set(ventas.map((v) => String(v.exportado || '').trim()).filter((x) => x && x !== 'PENDIENTE'));
      const updatesTrabadas: any[] = [];
      for (const t of trabadas) {
        const k = `${t.fecha}__${nombrePorId.get(t.id_control) || ''}`;
        const libres = (disponibles.get(k) || []).filter((n) => n && !yaUsados.has(n));
        const numero = libres[0];
        if (numero) {
          yaUsados.add(numero);
          updatesTrabadas.push({ keyValue: t.id_venta, fila: filaDe(filas.get(t.id_venta)), updates: { exportado: numero } });
          rescatadas.push({ numero, cliente: t.id_control, fecha: t.fecha });
          // Tambien en memoria: el barrido de abajo usa este mismo array para saber que
          // clientes ya tienen factura ese dia. Sin esto, una segunda fila del mismo
          // cliente y la misma fecha saldria facturada de nuevo en esta misma corrida.
          const fr = filas.get(t.id_venta);
          if (fr) (fr as any).exportado = numero;
        } else {
          updatesTrabadas.push({ keyValue: t.id_venta, fila: filaDe(filas.get(t.id_venta)), updates: { exportado: '' } });
          devueltasALaCola.push(`${t.id_control} ${t.fecha}`);
          // Que el barrido de abajo la vea vacía en esta misma corrida.
          const fv = filas.get(t.id_venta);
          if (fv) (fv as any).exportado = '';
        }
      }
      if (updatesTrabadas.length) await batchUpdateRows('Ventas', 'id_venta', updatesTrabadas);
    }

    // ── 1. Facturar lo que nadie confirmó ──
    const delDia = sinConfirmarAlCierre(ventas, entregas, hoy, (v) => tieneCantidad(v, claves));
    // ── Y lo que se quedó colgado de días anteriores ──
    //
    // Pedido de Marcos (3-dic-2026). Hasta acá el cierre solo miraba las ventas de HOY, así
    // que una venta cargada después de las 14 perdía su cierre y al día siguiente tampoco
    // la tomaba nadie: su fecha ya no era "hoy". Se quedaba colgada hasta que alguien la
    // veía en el historial. Qué entra y qué no —y por qué— está en atrasadasSinFacturar.
    const atrasadas = atrasadasSinFacturar(ventas, entregas, hoy, (v) => tieneCantidad(v, claves));
    const pendientes = [...delDia, ...atrasadas];
    let emitidas: any[] = [];
    let errores: any[] = [];
    // Lo que no entró en el tiempo de esta corrida. No es un error: no se tocó, y la
    // próxima corrida lo factura sola. Se informa igual —si aparece seguido, el problema
    // es que la cola no entra en una corrida y hay que partirla de otra forma.
    let sinTiempo: string[] = [];
    if (pendientes.length && !soloVer) {
      // ── Se marca de a poco, y solo lo que se va a emitir ahora ─────────────────
      //
      // Antes se marcaban TODAS las filas en 'PENDIENTE' de una y después se emitía una por
      // una. El día que Vercel mata la función a mitad de la cola —y la mata, pasó el
      // 11-dic-2026— lo que queda es lo peor posible: las que no se alcanzaron a emitir
      // quedan marcadas igual, y todo lo que busca ventas sin facturar las saltea porque
      // ya tienen algo escrito en `exportado`. Desaparecen.
      //
      // Ese día se cortó antes de Pacheco, CARNES y CARLOS AVALLE. Al otro día hubo que
      // facturarlas a mano, y con Avalle salió peor: terminó con tres facturas por la
      // misma entrega.
      //
      // Ahora se marca y se emite de a tandas chicas, y antes de cada tanda se mira el
      // reloj. Lo que no entra en el presupuesto de tiempo NO se marca: queda con
      // `exportado` vacío, que es la verdad —no se facturó— y lo toma sola la próxima
      // corrida por el camino de siempre (`atrasadasSinFacturar`). Nadie tiene que
      // rescatar nada a mano.
      //
      // El presupuesto es menor que el maxDuration a propósito: tiene que sobrar tiempo
      // para contestar y para mandar el mail que avisa qué quedó afuera.
      const INICIO = Date.now();
      const PRESUPUESTO_MS = 230_000;
      const POR_TANDA = 3;

      const filas = new Map(ventas.map((v) => [String(v.id_venta), v]));

      // ── Nunca dos rondas sobre la misma venta ────────────────────────────
      //
      // Los crons de Vercel no salen puntuales: se los ha visto arrancar 40 minutos tarde
      // (la factura de La Gallega del 10-dic salió 11:41 para un cron de las 11:00). O sea
      // que la ronda de las 14:15 puede empezar con la de las 14 todavía corriendo.
      //
      // Si las dos miran el mismo cliente y la misma fecha, las dos le emiten factura. Eso
      // es exactamente el duplicado que todo esto viene a evitar, así que la regla es
      // simple: un par cliente+fecha que YA tiene alguna fila en 'PENDIENTE' no se toca.
      // O lo está emitiendo la otra ronda, o quedó trabado y lo resuelve el rescate de
      // arriba mañana. En los dos casos, meter mano acá solo puede empeorarlo.
      const yaEnVuelo = new Set(
        ventas.filter((v) => String(v.exportado || '').trim().toUpperCase() === 'PENDIENTE')
          .map((v) => `${String(v.id_control)}||${soloDia(v.fecha)}`),
      );
      const aFacturar = pendientes.filter((p) => !yaEnVuelo.has(`${p.id_control}||${p.fecha}`));

      for (let i = 0; i < aFacturar.length; i += POR_TANDA) {
        const tanda = aFacturar.slice(i, i + POR_TANDA);
        if (Date.now() - INICIO > PRESUPUESTO_MS) {
          sinTiempo = aFacturar.slice(i).map((p) => `${nombreClienteVisible(clientes.find((c) => String(c.id_control) === String(p.id_control)) as any) || p.id_control}${p.sucursal ? ` (${p.sucursal})` : ''} · ${p.fecha}`);
          break;
        }
        // La clave lleva la FECHA además del cliente y la sucursal: sin eso, marcar lo
        // atrasado de ayer arrastraría también la venta de hoy del mismo cliente, que
        // todavía está esperando al reparto.
        const claveSet = new Set(tanda.map((p) => `${p.id_control}||${p.sucursal}||${p.fecha}`));
        const updates = ventas
          .filter((v) => !String(v.exportado || '').trim()
            && tieneCantidad(v, claves)
            && claveSet.has(`${String(v.id_control)}||${String(v.sucursal || '')}||${soloDia(v.fecha)}`))
          .map((v) => ({ keyValue: String(v.id_venta), fila: filaDe(filas.get(String(v.id_venta))), updates: { exportado: 'PENDIENTE' } }));
        if (updates.length) await batchUpdateRows('Ventas', 'id_venta', updates);
        // En memoria también: si no, la tanda siguiente vuelve a ver estas filas vacías.
        for (const u of updates) {
          const f = filas.get(String(u.keyValue));
          if (f) (f as any).exportado = 'PENDIENTE';
        }
        const r = await emitirPendientes(null, { pares: tanda.map((p) => ({ id_control: p.id_control, fecha: p.fecha })) });
        emitidas = [...emitidas, ...r.emitidas];
        errores = [...errores, ...r.errores];
      }
    }

    // ── 2. El resumen del dia ──
    //
    // Pedido de Marcos (1-dic-2026): que a Juan Pablo le llegue TODO lo que pasó en el
    // reparto, no solo las diferencias. Un pedido rechazado, los cajones que se dejaron y
    // los que volvieron, lo que se entregó sin estar en la lista: cada una de esas cosas
    // pide algo distinto al día siguiente, y antes solo se veían las que movían plata.
    const corte = Date.now() - VENTANA_HORAS * 3600 * 1000;
    const enVentana = entregas.filter((e) => {
      const t = Date.parse(e.validado_en || '');
      return Number.isFinite(t) && t >= corte;
    });
    const recientes = enVentana.filter((e) => diferenciasDe(e.lineas).length > 0);
    // Rechazada = se cargó algo y no se entregó nada. Va primero y aparte: no es "una
    // diferencia más", es un cliente que se quedó sin mercadería.
    const rechazos = enVentana.filter((e) =>
      e.lineas.some((l) => l.pedido > 0) && e.lineas.every((l) => (Number(l.entregado) || 0) <= 0));

    const nombreDe = new Map(clientes.map((c) => [String(c.id_control), nombreClienteVisible(c)]));
    const clientePorId = new Map(clientes.map((c) => [String(c.id_control), c]));
    const etiqueta = (k: string) => LABELS_LARGOS[k] || k;

    // Valorizado con el precio real de cada cliente y con el IVA adentro (precioFinal), que
    // es lo que efectivamente se le facturó de más o de menos. Se usa el mismo cálculo que
    // la pantalla de ventas: si acá se recalculara con otro criterio, el mail y la factura
    // dirían cosas distintas del mismo día.
    let totalPlata = 0;
    const filas: { cliente: string; sucursal: string; fecha: string; articulo: string; pedido: number; entregado: number; delta: number; plata: number; motivo: string }[] = [];
    for (const e of recientes) {
      const c = clientePorId.get(e.id_control);
      for (const d of diferenciasDe(e.lineas)) {
        const precio = Number(precioFinal(precios, e.id_control, e.sucursal, d.key, c)) || 0;
        const plata = Math.round(d.delta * precio);
        totalPlata += plata;
        filas.push({
          cliente: nombreDe.get(e.id_control) || e.id_control,
          sucursal: e.sucursal, fecha: e.fecha, articulo: etiqueta(d.key),
          pedido: d.pedido, entregado: d.entregado, delta: d.delta, plata,
          // Lo que dijo el repartidor en la puerta del cliente. Es la diferencia entre
          // un dato y una explicacion: sin esto, dos entregas en cero se leen igual.
          motivo: etiquetaMotivo(e.motivo),
        });
      }
    }
    filas.sort((a, b) => Math.abs(b.plata) - Math.abs(a.plata));

    const patrones = patronesPedidoViejo(entregas).map((p) => ({
      ...p, cliente: nombreDe.get(p.id_control) || p.id_control, articulo: etiqueta(p.key),
    }));

    const autosHoy = soloVer ? pendientes : emitidas.map((x: any) => ({ id_control: String(x.id_control || ''), cliente: x.cliente || '', fecha: hoy }));

    const resumen = {
      hoy,
      sinConfirmar: delDia.length,
      atrasadas: atrasadas.length,
      diasArrastre: DIAS_ARRASTRE_CIERRE,
      emitidas: emitidas.length,
      // Lo que estaba trabado en PENDIENTE y se resolvio en esta corrida. Va en la
      // respuesta porque es la unica huella de una emision que se habia cortado por la
      // mitad: si esto aparece seguido, algo esta fallando antes y hay que mirarlo.
      rescatadas,
      devueltasALaCola,
      // Lo que no entró en el tiempo de esta corrida. Queda sin tocar y lo factura sola la
      // próxima. Si aparece seguido, la cola ya no entra en una corrida.
      sinTiempo,
      errores: [
        ...errores.map((e: any) => `${e.cliente || e.id_control}: ${e.error}`),
        ...rescatadas.map((r) => `Quedo trabada en PENDIENTE y ya estaba emitida en Xubio: se le escribio ${r.numero} (cliente ${r.cliente}, ${r.fecha}).`),
        ...devueltasALaCola.map((d) => `Quedo trabada en PENDIENTE y NO estaba en Xubio: volvio a la cola para facturarse (${d}).`),
        ...(sinTiempo.length
          ? [`No alcanzo el tiempo de esta corrida para ${sinTiempo.length}: ${sinTiempo.join(' · ')}. NO quedaron marcadas, asi que las factura sola la proxima corrida — o se pueden facturar ahora desde Ventas.`]
          : []),
      ],
      confirmadas: enVentana.length,
      rechazadas: rechazos.length,
      conDiferencia: recientes.length,
      diferencias: filas,
      patrones,
      totalPlata,
    };
    if (soloVer) return NextResponse.json({ ok: true, simulacion: true, ...resumen });
    // La segunda ronda facturo y se calla. El resumen del dia ya salio a las 14.
    if (segundaRonda) return NextResponse.json({ ok: true, segundaRonda: true, enviado: false, ...resumen });

    // Sale cuando hubo reparto: alguien confirmó algo, o se facturó solo a las 14. Un día
    // sin nada de eso —un domingo, un feriado— no genera mail.
    if (!enVentana.length && !autosHoy.length) {
      return NextResponse.json({ ok: true, enviado: false, motivo: 'no hubo reparto', ...resumen });
    }
    if (!process.env.RESEND_API_KEY) return NextResponse.json({ ok: false, error: 'RESEND_API_KEY no configurada', ...resumen }, { status: 500 });

    const destinatarios = destinatariosDe('email_diferencias_entrega', config as any);
    const fmt = (n: number) => `$${Math.abs(Math.round(n)).toLocaleString('es-AR')}`;
    const signo = (n: number) => (n > 0 ? '+' : '−');

    const html = `
      <div style="font-family:system-ui,Arial,sans-serif;color:#111;max-width:720px">
        <h2 style="margin:0 0 4px;font-size:20px">Reparto del ${hoy}</h2>
        <p style="margin:0 0 16px;color:#6b7280;font-size:13px">
          ${enVentana.length} ${enVentana.length === 1 ? 'entrega confirmada' : 'entregas confirmadas'} en las últimas 24 horas·
          ${rechazos.length ? `<strong style="color:#b91c1c">${rechazos.length} ${rechazos.length === 1 ? 'rechazada' : 'rechazadas'}</strong> · ` : ''}
          ${recientes.length} con diferencias ·
          ${autosHoy.length} ${autosHoy.length === 1 ? 'se facturó sola' : 'se facturaron solas'} a las 14 porque nadie las confirmó.
        </p>

        ${atrasadas.length ? `
        <div style="background:#fffbeb;border:1px solid #fcd34d;border-radius:8px;padding:13px 15px;margin-bottom:18px">
          <div style="font-size:14px;font-weight:800;color:#92400e;margin-bottom:6px">
            ${atrasadas.length === 1 ? 'Una venta de días anteriores' : `${atrasadas.length} ventas de días anteriores`} que habían quedado sin facturar
          </div>
          <div style="font-size:12.5px;color:#78350f;line-height:1.6">
            Se cargaron después del cierre de su día, así que ese día nadie las tomó. Salieron ahora, con las
            cantidades cargadas. Se barren hasta ${DIAS_ARRASTRE_CIERRE} días para atrás; lo más viejo que eso
            sigue en el historial de Ventas, para mirarlo y facturarlo a mano.
          </div>
          <ul style="margin:8px 0 0;padding-left:18px;font-size:12.5px;color:#78350f;line-height:1.6">
            ${atrasadas.slice(0, 15).map((a) => `<li><strong>${nombreDe.get(a.id_control) || a.id_control}</strong>${a.sucursal ? ` (${a.sucursal})` : ''} — venta del ${a.fecha}</li>`).join('')}
          </ul>
        </div>` : ''}

        ${rechazos.length ? `
        <div style="background:#fef2f2;border:1px solid #fecaca;border-left:4px solid #b91c1c;border-radius:8px;padding:13px 15px;margin-bottom:18px">
          <div style="font-size:15px;font-weight:800;color:#b91c1c;margin-bottom:6px">
            ${rechazos.length === 1 ? 'Un pedido rechazado' : `${rechazos.length} pedidos rechazados`} — no se entregó nada y no se facturó
          </div>
          <ul style="margin:0;padding-left:18px;font-size:13px;color:#7f1d1d;line-height:1.65">
            ${rechazos.map((e) => `<li><strong>${nombreDe.get(e.id_control) || e.id_control}</strong>${e.sucursal ? ` (${e.sucursal})` : ''}: ${
              e.lineas.filter((l) => l.pedido > 0).map((l) => `${l.pedido} ${etiqueta(l.key)}`).join(', ')
            }${etiquetaMotivo(e.motivo) ? ` — <strong>${etiquetaMotivo(e.motivo)}</strong>` : ' — sin motivo cargado'}</li>`).join('')}
          </ul>
        </div>` : ''}

        ${filas.length ? `
        <div style="background:${totalPlata < 0 ? '#fef2f2' : '#f0fdf4'};border:1px solid ${totalPlata < 0 ? '#fecaca' : '#bbf7d0'};border-radius:8px;padding:13px 15px;margin-bottom:18px">
          <div style="font-size:15px;font-weight:800;color:${totalPlata < 0 ? '#b91c1c' : '#166534'}">
            Se facturaron ${fmt(totalPlata)} ${totalPlata < 0 ? 'menos' : 'más'} de lo que se había cargado
          </div>
          <div style="font-size:12.5px;color:#6b7280;line-height:1.5;margin-top:4px">
            Valorizado con el precio de cada cliente, con IVA incluido: es lo que se facturó de más o de menos.
          </div>
        </div>

        <table style="border-collapse:collapse;width:100%;font-size:12.5px;margin-bottom:20px">
          <thead><tr style="background:#f9fafb;color:#6b7280">
            <th style="padding:7px 9px;text-align:left">Cliente</th>
            <th style="padding:7px 9px;text-align:left">Producto</th>
            <th style="padding:7px 9px;text-align:right">Cargado</th>
            <th style="padding:7px 9px;text-align:right">Entregado</th>
            <th style="padding:7px 9px;text-align:right">Dif.</th>
            <th style="padding:7px 9px;text-align:right">$</th>
          </tr></thead>
          <tbody>
            ${filas.map((f) => `<tr>
              <td style="padding:8px 9px;border-bottom:1px solid #f3f4f6"><strong>${f.cliente}</strong>${f.sucursal ? `<br><span style="color:#9ca3af;font-size:11px">${f.sucursal}</span>` : ''}</td>
              <td style="padding:8px 9px;border-bottom:1px solid #f3f4f6">${f.articulo}${f.motivo ? `<br><span style="color:#b45309;font-size:11px">${f.motivo}</span>` : ''}</td>
              <td style="padding:8px 9px;border-bottom:1px solid #f3f4f6;text-align:right;color:#9ca3af">${f.pedido}</td>
              <td style="padding:8px 9px;border-bottom:1px solid #f3f4f6;text-align:right;font-weight:700">${f.entregado}</td>
              <td style="padding:8px 9px;border-bottom:1px solid #f3f4f6;text-align:right;font-weight:700;color:${f.delta < 0 ? '#b91c1c' : '#166534'}">${signo(f.delta)}${Math.abs(f.delta)}</td>
              <td style="padding:8px 9px;border-bottom:1px solid #f3f4f6;text-align:right;color:${f.plata < 0 ? '#b91c1c' : '#166534'}">${signo(f.plata)}${fmt(f.plata)}</td>
            </tr>`).join('')}
          </tbody>
        </table>` : ''}

        ${patrones.length ? `
        <div style="background:#fffbeb;border:1px solid #fcd34d;border-radius:8px;padding:13px 15px;margin-bottom:18px">
          <div style="font-size:14px;font-weight:800;color:#92400e;margin-bottom:6px">Estos pedidos fijos quedaron viejos</div>
          <ul style="margin:0;padding-left:18px;font-size:12.5px;color:#78350f;line-height:1.6">
            ${patrones.slice(0, 6).map((p) => `<li>
              <strong>${p.cliente}${p.sucursal ? ` (${p.sucursal})` : ''}</strong> · ${p.articulo}: le cargamos ${p.promedioPedido} y recibe ${p.promedioEntregado} en promedio
              (${p.veces} de las últimas ${p.de} entregas).
            </li>`).join('')}
          </ul>
          <div style="font-size:12px;color:#a16207;margin-top:8px">
            No es un error del reparto: corrigiendo el pedido fijo deja de pasar.
            <a href="${BASE}/admin/pedidos-fijos" style="color:#92400e;font-weight:700">Abrir pedidos fijos</a>
          </div>
        </div>` : ''}

        ${(() => {
          // Las que salieron tal cual. Una línea, sin tabla: no hay nada que hacer con
          // ellas, pero sin verlas no se sabe si el reparto usó el celular o no.
          const limpias = enVentana.filter((e) => !recientes.includes(e));
          return limpias.length ? `
          <p style="margin:0 0 16px;font-size:12.5px;color:#6b7280;line-height:1.6">
            <strong style="color:#166534">Tal cual se cargó:</strong> ${limpias.map((e) => nombreDe.get(e.id_control) || e.id_control).join(' · ')}
          </p>` : '';
        })()}

        <p style="margin:0;font-size:11.5px;color:#9ca3af;line-height:1.55">
          Lo que se entregó ya quedó en la venta y en la factura: esta lista es para ver si hay algo que corregir
          hacia atrás, no una tarea pendiente. Lo rechazado no se facturó.
        </p>
      </div>`;

    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'Xavia App <ventas@xavia.com.ar>',
        to: destinatarios,
        subject: `Reparto ${hoy} — ${enVentana.length} ${enVentana.length === 1 ? 'entrega' : 'entregas'}`
          + `${rechazos.length ? ` · ${rechazos.length} RECHAZADA${rechazos.length === 1 ? '' : 'S'}` : ''}`
          + `${recientes.length ? ` · ${recientes.length} con diferencias (${fmt(totalPlata)} ${totalPlata < 0 ? 'menos' : 'más'})` : ''}`,
        html,
      }),
    });
    if (!res.ok) {
      const err = await res.text().catch(() => '');
      return NextResponse.json({ ok: false, error: `Resend ${res.status}: ${err.slice(0, 200)}`, ...resumen }, { status: 500 });
    }
    return NextResponse.json({ ok: true, enviado: true, destinatarios, ...resumen });
  } catch (err: any) {
    console.error('[cron/cierre-entregas]', err);
    return NextResponse.json({ error: err?.message || 'server_error' }, { status: 500 });
  }
}
