import { NextRequest, NextResponse } from 'next/server';
import { isAdmin } from '@/lib/auth';
import { readSheet } from '@/lib/sheets';
import type { ClienteVenta, ConfigItem, VentaDia } from '@/lib/types';
import { emitirPendientes, esperaLaManana } from '@/lib/facturacionEmitir';
import { fechaArgentinaHoy } from '@/lib/ocupacion';
import { destinatariosDe } from '@/lib/avisosConfig';
import { nombreClienteVisible } from '@/lib/clientes';
import { clavesDeVenta, tieneCantidad } from '@/lib/clavesVenta';
import { motivosDe } from '@/lib/facturasListas';
import { LABELS_LARGOS } from '@/lib/articulos';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

// ══ Las 7 de la mañana: facturar lo que esperó a propósito ════════════════════════════
//
// La hora la fija SOLO el cron de vercel.json: `esperaLaManana` mira el flag de la ficha,
// no el reloj. Si se cambia el horario, se cambia ahí y se corrigen estos comentarios.
//
// Estuvo a las 8 hasta el 21-dic-2026, cuando Marcos la adelantó una hora. Vercel dispara
// los crons en algún momento DENTRO de la hora programada, no al minuto: con el horario
// anterior la factura de La Gallega salía siempre cerca de las 8:41, así que con este hay
// que esperarla cerca de las 7:40, no a las 7 en punto.
//
// Hay clientes cuya ficha dice `comprobante_diferido = SI` (hoy, La Gallega). Sus ventas no
// se facturan el día que se cargan: al cargarlas quedan marcadas PENDIENTE —en
// /api/ventas/cargar, que es lo único que las pone en esta cola— y el comprobante se crea
// acá, con el CAE y el mail en la misma pasada.
//
// Lo pidió Marcos (3-dic-2026) para tener la tarde y la noche de margen por si el reparto o
// Juan Pablo corrigen algo.
//
// ── Por qué se emite acá y no se difiere solo el CAE ──
//
// Ese fue el primer intento y Marcos lo frenó antes de usarlo: "si se cargó un comprobante
// antes que el de La Gallega va a tener un número posterior al último CAE y va a fallar
// cuando queramos pedir el CAE de La Gallega".
//
// Tenía razón, y es terminal. Xubio le asigna el número al comprobante cuando se CREA, no
// cuando se autoriza, y AFIP autoriza los números de un punto de venta en orden correlativo
// y con fechas que no retroceden. Todos los clientes A comparten el punto de venta 00002
// (ver PV_ID_A en lib/xubio.ts), así que bastaba una venta de cualquier otro cliente cargada
// después: salía con el número siguiente, se autorizaba en el momento, y a la mañana el
// comprobante diferido ya no podía autorizarse nunca más. No es un riesgo, es lo que iba a
// pasar casi todos los días.
//
// No creando el comprobante no hay número reservado y no hay nada fuera de orden: la factura
// sale a la mañana con el número que le toca a esa hora. Y el margen para corregir queda
// igual —se
// corrige la VENTA en la app, que es más fácil que corregir un comprobante en Xubio.
//
// Adelantar la hora no come nada de ese margen: el margen es la tarde y la noche ANTERIORES,
// no la mañana. Entre que cierra el reparto y que sale la factura sigue habiendo toda la
// noche.
//
// ── Por qué `soloDiferidos` ──
//
// A esta hora puede haber otras ventas PENDIENTE por razones que no tienen nada que ver:
// Xubio caído anoche, un cliente sin CUIT, una fila marcada a mano. Facturarlas de rebote
// sería emitir comprobantes que nadie pidió a esta hora. Esas las levanta el cierre de las
// 14, que es su lugar.
//
// `ver=1` muestra qué facturaría sin emitir nada. Es la única forma de probar esto sin
// mandarle comprobantes a AFIP.
export async function GET(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  const cronSecret = process.env.CRON_SECRET;
  const esCron = !cronSecret || authHeader === `Bearer ${cronSecret}`;
  if (!esCron && !(await isAdmin())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const soloVer = new URL(req.url).searchParams.get('ver') === '1';

  try {
    const [clientes, ventas, config, claves] = await Promise.all([
      readSheet<ClienteVenta>('Clientes'),
      readSheet<VentaDia>('Ventas'),
      readSheet<ConfigItem>('Configuracion').catch(() => [] as ConfigItem[]),
      clavesDeVenta(),
    ]);

    // Misma pregunta que hace emitirPendientes, para poder decir qué va a hacer antes de
    // hacerlo. La decisión sigue siendo de allá: acá solo se mira.
    const difieren = new Set(clientes.filter((c) => esperaLaManana(c)).map((c) => c.id_control));
    const nombreDe = new Map(clientes.map((c) => [c.id_control, nombreClienteVisible(c) || c.id_control]));
    // ── Solo lo que ya se entrega hoy o antes ──────────────────────────────────────
    //
    // Las ventas se cargan la tarde anterior, así que a esta hora lo normal es que la fecha de
    // la venta sea HOY: se entrega en un rato y la factura tiene que estar. Pero si alguien
    // carga de madrugada una venta para mañana, emitirla acá sería facturar una entrega que
    // todavía no pasó, y con la fecha de hoy (`fechaDeFactura` no deja poner fechas futuras).
    // Esa espera a su propia mañana.
    const hoy = fechaArgentinaHoy();
    const enCola = ventas.filter((v) => v.exportado === 'PENDIENTE'
      && difieren.has(v.id_control)
      // Una fila en cero no tiene nada que facturar: avisarla como error asusta por una
      // factura que ya salió. El cierre de las 14 la saca de la cola.
      && tieneCantidad(v, claves)
      && String(v.fecha || '').split(/[T ]/)[0] <= hoy);

    // Una línea por cliente y fecha, que es como va a salir cada factura.
    const grupos = new Map<string, { cliente: string; fecha: string; filas: number }>();
    for (const v of enCola) {
      const fecha = String(v.fecha || '').split(/[T ]/)[0];
      const k = `${v.id_control}||${fecha}`;
      if (!grupos.has(k)) grupos.set(k, { cliente: nombreDe.get(v.id_control) || v.id_control, fecha, filas: 0 });
      grupos.get(k)!.filas++;
    }
    const cola = [...grupos.values()].sort((a, b) => a.fecha.localeCompare(b.fecha));

    if (!cola.length) {
      return NextResponse.json({
        ok: true, emitidas: 0,
        mensaje: difieren.size
          ? 'No quedó nada esperando la mañana.'
          : 'Ningún cliente tiene comprobante_diferido = SI en la ficha.',
      });
    }
    // Sale igual —la necesitan en el día—, pero si la venta parece repetida o fuera de lo
    // común el mail lo dice, para corregirla enseguida.
    const dudas = enCola.flatMap((v) => motivosDe(v, ventas, claves, (k) => LABELS_LARGOS[k] || k)
      .map((m) => `${nombreDe.get(v.id_control) || v.id_control}: ${m.texto}`));
    if (soloVer) return NextResponse.json({ ok: true, ver: true, facturaria: cola, dudas });

    // Los días exactos que se miraron, y ninguno más: entre el recuento de arriba y la
    // emisión no puede aparecer una venta para mañana y colarse en esta pasada.
    const pares = [...grupos.keys()].map((k) => {
      const [id_control, fecha] = k.split('||');
      return { id_control, fecha };
    });
    const { emitidas, errores } = await emitirPendientes(null, { soloDiferidos: true, pares });

    // ── El mail ────────────────────────────────────────────────────────────────────
    //
    // Sale SIEMPRE que hubo algo en la cola, salga bien o mal. Estas facturas se emiten
    // solas a una hora en que nadie está mirando la app: si una falla en silencio, el
    // cliente no recibe su comprobante y nadie se entera hasta que lo reclama.
    const destinatarios = destinatariosDe('email_factura_al_cargar', config);
    const fmt = (n: number) => n.toLocaleString('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 });
    const total = emitidas.reduce((a, f) => a + (Number(f.total) || 0), 0);

    const filasOk = emitidas.map((f) => {
      const llego = f.omitido
        ? `<span style="color:#9ca3af">${f.omitido}</span>`
        : f.mailEnviado
          ? `<span style="color:#166534">enviada a ${f.mailEnviado}</span>`
          : '<span style="color:#b45309">emitida, pero NO se le mandó al cliente</span>';
      return `<tr>
        <td style="padding:6px 10px;border-bottom:1px solid #f3f4f6">${f.cliente}</td>
        <td style="padding:6px 10px;border-bottom:1px solid #f3f4f6;font-family:monospace">${f.numero || '—'}</td>
        <td style="padding:6px 10px;border-bottom:1px solid #f3f4f6;text-align:right">${fmt(Number(f.total) || 0)}</td>
        <td style="padding:6px 10px;border-bottom:1px solid #f3f4f6;font-size:12px">${llego}</td>
      </tr>`;
    }).join('');

    const filasMal = errores.map((e) => `<li style="margin:0 0 6px"><strong>${e.cliente}</strong>${e.fechaVenta ? ` (${e.fechaVenta})` : ''} — ${e.error}</li>`).join('');

    const html = `<div style="font-family:system-ui,-apple-system,sans-serif;max-width:640px;margin:0 auto;padding:24px">
      <h2 style="margin:0 0 4px;font-size:18px;color:#111827">Facturas de la ma&ntilde;ana</h2>
      <p style="margin:0 0 20px;font-size:13px;color:#6b7280">
        Ventas que esperaron a la mañana a propósito, como dice la ficha del cliente.
        ${emitidas.length} emitida${emitidas.length === 1 ? '' : 's'} por ${fmt(total)}.
      </p>
      ${emitidas.length ? `<table style="width:100%;border-collapse:collapse;font-size:13px;margin:0 0 20px">
        <tr style="text-align:left;color:#6b7280;font-size:11px;text-transform:uppercase">
          <th style="padding:0 10px 6px">Cliente</th><th style="padding:0 10px 6px">Comprobante</th>
          <th style="padding:0 10px 6px;text-align:right">Total</th><th style="padding:0 10px 6px">¿Le llegó?</th>
        </tr>
        ${filasOk}
      </table>` : ''}
      ${dudas.length ? `<div style="background:#fffbeb;border-left:3px solid #d97706;padding:12px 14px;margin:0 0 20px;font-size:13px;color:#92400e">
        <strong>Salió, pero conviene mirarla:</strong><br>${dudas.join('<br>')}
      </div>` : ''}
      ${errores.length ? `<div style="background:#fef2f2;border-left:3px solid #dc2626;padding:12px 14px;margin:0 0 20px">
        <p style="margin:0 0 8px;font-size:13px;color:#991b1b;font-weight:600">
          ${errores.length} no se pudo emitir — la venta sigue PENDIENTE y se reintenta desde Facturación
        </p>
        <ul style="margin:0;padding-left:18px;font-size:12.5px;color:#7f1d1d">${filasMal}</ul>
      </div>` : ''}
      <p style="margin:0;font-size:11.5px;color:#9ca3af;line-height:1.55">
        Estas facturas no salieron ayer a propósito: el comprobante se crea recién acá, así el número
        y el CAE salen juntos y en orden. Para que una salga en el momento hay que apretar
        “Facturar así” en el historial de ventas.
      </p>
    </div>`;

    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'Xavia App <ventas@xavia.com.ar>',
        to: destinatarios,
        subject: `Facturas de la mañana — ${emitidas.length} emitida${emitidas.length === 1 ? '' : 's'}`
          + `${errores.length ? ` · ${errores.length} CON ERROR` : ''}${dudas.length ? ' · conviene mirarla' : ''}`,
        html,
      }),
    });
    if (!res.ok) {
      const err = await res.text().catch(() => '');
      console.error('[cron/facturar-diferidos] Resend', res.status, err.slice(0, 200));
    }

    return NextResponse.json({
      ok: true,
      emitidas: emitidas.map((f) => ({ cliente: f.cliente, numero: f.numero, total: f.total, mail: f.mailEnviado, omitido: f.omitido })),
      errores,
      avisado: res.ok ? destinatarios : [],
    });
  } catch (err: any) {
    console.error('[cron/facturar-diferidos]', err);
    return NextResponse.json({ error: err?.message || 'server_error' }, { status: 500 });
  }
}
