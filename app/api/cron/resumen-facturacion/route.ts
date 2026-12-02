import { NextRequest, NextResponse } from 'next/server';
import { isAdmin } from '@/lib/auth';
import { readSheet } from '@/lib/sheets';
import type { VentaDia, ClienteVenta, ConfigItem } from '@/lib/types';
import { armarResumen, valeLaPena, pendientesVencidos, cantidadesEnTexto, DIAS_PARA_AVISAR } from '@/lib/resumenFacturacion';
import { LABELS_LARGOS } from '@/lib/articulos';
import { leerArticulosExtra } from '@/lib/articulosVenta';
import { destinatariosDe } from '@/lib/avisosConfig';
import { fechaArgentinaHoy } from '@/lib/ocupacion';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// ── Las ventas que quedaron sin facturar ─────────────────────────────────────────────
//
// Antes esto era un resumen diario de los últimos 10 días, con todo lo facturado al lado.
// Marcos lo cortó (2-dic-2026): llegaba casi todos los días, casi siempre por una venta
// cargada que se iba a facturar sola a las 14, y un mail que llega siempre deja de
// abrirse — justo el día que trae algo de verdad.
//
// Ahora sale SOLO cuando una venta lleva más de 48 horas sin facturar. Y antes de
// reclamarla mira el día anterior y el siguiente: si ese cliente tiene una factura ahí con
// cantidades parecidas, probablemente sea la misma entrega con la fecha corrida, y
// reclamarla sería mandar a emitir la segunda factura a mano. El parecido va en el mail,
// con las dos cantidades a la vista, para que lo decida quien lo lee.
//
// ── Lo que había antes, por qué estaba, y qué queda ──
//
// El aviso de ventas sin facturar miraba una franja de dos días —entre 2 y 3 de
// antigüedad—, así que una venta de ayer era "demasiado nueva" y una de hace nueve días
// "demasiado vieja". Las dos que estaban sin facturar no salían en ningún mail. Un aviso
// con una rendija así no avisa: tranquiliza.
//
// Y le faltaba la otra mitad. Ver solo lo que NO se facturó no deja detectar lo que se
// facturó de más, que es el error caro: la misma venta cargada dos veces sale dos veces y
// el cliente recibe dos facturas. Acá van las dos columnas del mismo día, juntas.
//
// Va a Juan Pablo, que es quien carga las ventas. Es el que puede mirar un pendiente y
// decir si falta facturarlo o si es una carga repetida que hay que borrar — que son dos
// acciones opuestas sobre filas que se ven iguales.
const CLAVE_CONFIG = 'email_resumen_facturacion';
const DIAS_VENTANA = 10;
const URL_FACTURACION = 'https://xavia-self.vercel.app/facturacion';

const fmtDia = (f: string) => { const [, m, d] = String(f || '').split('-'); return d ? `${d}/${m}` : String(f || ''); };

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  const cronSecret = process.env.CRON_SECRET;
  const esCron = !cronSecret || authHeader === `Bearer ${cronSecret}`;
  if (!esCron && !(await isAdmin())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const [ventas, clientes, config, extras] = await Promise.all([
      readSheet<VentaDia>('Ventas'),
      readSheet<ClienteVenta>('Clientes'),
      readSheet<ConfigItem>('Configuracion').catch(() => [] as ConfigItem[]),
      leerArticulosExtra().catch(() => [] as { key: string }[]),
    ]);

    const hoy = fechaArgentinaHoy();
    const r = armarResumen({
      ventas, clientes, hoy,
      dias: DIAS_VENTANA,
      clavesExtra: extras.map((a) => a.key),
    });

    // `ver=1` muestra qué saldría, sin mandar nada. Lo primero que hay que poder ver es
    // si el mail sale o no y por qué.
    if (new URL(req.url).searchParams.get('ver') === '1') {
      const v = pendientesVencidos(r);
      return NextResponse.json({
        hoy,
        saldria: v.length > 0,
        diasParaAvisar: DIAS_PARA_AVISAR,
        vencidos: v,
        pendientesTotales: r.totalPendientes,
        ...r,
      });
    }

    const vencidos = pendientesVencidos(r);
    if (!valeLaPena(r)) {
      return NextResponse.json({
        ok: true, enviado: false, hoy,
        motivo: `no hay ninguna venta sin facturar de hace más de ${DIAS_PARA_AVISAR} días`,
        pendientesTotales: r.totalPendientes,
      });
    }
    if (!process.env.RESEND_API_KEY) return NextResponse.json({ ok: false, error: 'RESEND_API_KEY no configurada' }, { status: 500 });

    const destinatarios = destinatariosDe(CLAVE_CONFIG, config);
    if (!destinatarios.length) return NextResponse.json({ ok: false, error: `${CLAVE_CONFIG} no tiene ningún mail válido` }, { status: 500 });

    const { variosComprobantes, pendienteConFactura } = r.sospechas;

    const etiqueta = (k: string) => LABELS_LARGOS[k] || k;

    // Un bloque por venta vencida. Lo que decide es la comparación de cantidades: por eso
    // van las dos, una debajo de la otra, y no un "parecido 87%" suelto.
    const bloque = (p: typeof vencidos[number]) => `
      <div style="border:1px solid ${p.quizas && p.quizas.parecido >= 80 ? '#fde68a' : '#fecaca'};background:${p.quizas && p.quizas.parecido >= 80 ? '#fffbeb' : '#fef2f2'};border-radius:8px;padding:12px 14px;margin-bottom:10px">
        <div style="font-size:14.5px;font-weight:800;color:${p.quizas && p.quizas.parecido >= 80 ? '#92400e' : '#b91c1c'}">
          ${p.cliente} — venta del ${fmtDia(p.fecha)}, hace ${p.dias} días
        </div>
        <div style="font-size:12.5px;color:#374151;margin-top:5px">
          Sin facturar: <strong>${cantidadesEnTexto(p.cantidades, etiqueta)}</strong>
          ${p.filas > 1 ? ` <span style="color:#9ca3af">(${p.filas} filas)</span>` : ''}
        </div>
        ${p.tambienFacturado ? `
        <div style="font-size:12.5px;color:#92400e;margin-top:5px">
          Ese MISMO día ese cliente ya tiene factura. Puede ser una segunda entrega real, o la misma venta cargada dos veces.
        </div>` : ''}
        ${p.quizas ? `
        <div style="margin-top:8px;padding:9px 11px;background:white;border:1px solid #e5e7eb;border-radius:6px">
          <div style="font-size:12.5px;font-weight:700;color:#1e3a8a">
            ${p.quizas.parecido >= 80 ? 'Probablemente ya se facturó' : 'Hay una factura cerca, pero no se parece'}
            — ${p.quizas.parecido}% parecido
          </div>
          <div style="font-size:12.5px;color:#374151;margin-top:3px">
            El ${fmtDia(p.quizas.fecha)} se le facturó
            <span style="font-family:ui-monospace,monospace;font-size:11.5px">${p.quizas.numeros.join(', ')}</span>:
            <strong>${cantidadesEnTexto(p.quizas.cantidades, etiqueta)}</strong>
          </div>
          <div style="font-size:11.5px;color:#6b7280;margin-top:4px;line-height:1.5">
            ${p.quizas.parecido >= 80
              ? 'Si es la misma entrega con la fecha corrida, esta carga se BORRA en vez de facturarse: facturarla emitiría la segunda factura a mano.'
              : 'Las cantidades no coinciden, así que lo más probable es que sea otra entrega y esta siga faltando.'}
          </div>
        </div>` : `
        <div style="font-size:12px;color:#6b7280;margin-top:6px">
          Ni el día anterior ni el siguiente tiene factura de este cliente: no parece estar facturada con otra fecha.
        </div>`}
      </div>`;

    const probables = vencidos.filter((p) => p.quizas && p.quizas.parecido >= 80).length;

    const html = `
      <div style="font-family:system-ui,Arial,sans-serif;color:#111;max-width:720px">
        <h2 style="margin:0 0 4px">${vencidos.length === 1 ? 'Una venta sin facturar' : `${vencidos.length} ventas sin facturar`} hace más de ${DIAS_PARA_AVISAR * 24} horas</h2>
        <p style="margin:0 0 16px;color:#6b7280;font-size:13px;line-height:1.55">
          Antes de reclamar cada una se miró el día anterior y el siguiente: si ese cliente tiene ahí una factura con
          cantidades parecidas, probablemente sea la misma entrega con la fecha corrida.
          ${probables ? `<strong style="color:#92400e">${probables} de estas ya pueden estar facturadas.</strong>` : ''}
        </p>

        ${vencidos.map(bloque).join('')}

        ${(variosComprobantes.length || pendienteConFactura.length) ? `
        <div style="margin:16px 0 0;padding:11px 13px;background:#fef2f2;border:1px solid #fecaca;border-radius:7px">
          <p style="margin:0 0 5px;font-size:13.5px;font-weight:800;color:#b91c1c">De paso — puede haber algo duplicado</p>
          ${variosComprobantes.map((x) => `<p style="margin:0 0 3px;font-size:12.5px;color:#7f1d1d">
            <strong>${x.cliente}</strong> tiene ${x.numeros.length} comprobantes del ${fmtDia(x.fecha)}:
            <span style="font-family:ui-monospace,monospace">${x.numeros.join(', ')}</span>
          </p>`).join('')}
          ${pendienteConFactura.map((x) => `<p style="margin:0 0 3px;font-size:12.5px;color:#7f1d1d">
            <strong>${x.cliente}</strong> tiene una carga sin facturar del ${fmtDia(x.fecha)} y ese mismo día ya se le facturó.
          </p>`).join('')}
          <p style="margin:6px 0 0;font-size:11.5px;color:#991b1b">
            Esto solo no manda el mail: aparece porque ya se estaba escribiendo por lo de arriba.
          </p>
        </div>` : ''}

        <p style="margin:14px 0 0;font-size:11.5px;color:#9ca3af;line-height:1.5">
          Lo de hoy y lo de ayer no entra: una venta recién cargada se factura sola a las 14 cuando el reparto confirma,
          y reclamarla sería un mail por día. ${r.totalPendientes > vencidos.length ? `Hay ${r.totalPendientes - vencidos.length} cargada${r.totalPendientes - vencidos.length === 1 ? '' : 's'} más sin facturar, todas de menos de ${DIAS_PARA_AVISAR} días.` : ''}
        </p>

        <p style="margin:18px 0 0">
          <a href="${URL_FACTURACION}" style="background:#166534;color:white;text-decoration:none;padding:9px 16px;border-radius:6px;font-weight:700;display:inline-block">
            Abrir Facturación
          </a>
        </p>
      </div>`;

    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'Xavia App <ventas@xavia.com.ar>',
        to: destinatarios,
        subject: `Sin facturar hace más de ${DIAS_PARA_AVISAR * 24} h — `
          + `${vencidos.length === 1 ? vencidos[0].cliente : `${vencidos.length} ventas`}`
          + `${probables ? ` (${probables} puede${probables === 1 ? '' : 'n'} estar ya facturada${probables === 1 ? '' : 's'})` : ''}`,
        html,
      }),
    });
    if (!res.ok) {
      const err = await res.text().catch(() => '');
      return NextResponse.json({ ok: false, error: `Resend ${res.status}: ${err.slice(0, 200)}` }, { status: 500 });
    }

    return NextResponse.json({
      ok: true, enviado: true, hoy,
      vencidos: vencidos.length, probablementeFacturadas: probables,
      pendientes: r.totalPendientes, facturados: r.totalFacturados,
      sospechas: variosComprobantes.length + pendienteConFactura.length,
      destinatarios,
    });
  } catch (err: any) {
    console.error('[cron/resumen-facturacion] error:', err);
    return NextResponse.json({ error: err?.message || 'server_error' }, { status: 500 });
  }
}
