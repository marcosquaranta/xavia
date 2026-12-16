import { NextRequest, NextResponse } from 'next/server';
import { isAdmin } from '@/lib/auth';
import { readSheet } from '@/lib/sheets';
import { destinatariosDe } from '@/lib/avisosConfig';
import { fechaArgentinaHoy } from '@/lib/ocupacion';
import {
  HOJA_PREVISION, DIAS_HORIZONTE, estimadorFechaApp, masDias,
  type FilaPrevision,
} from '@/lib/previsionCosecha';
import type { Lote, ConfigItem } from '@/lib/types';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// ── Cuando la previsión lleva una semana sin hacerse ─────────────────────────────────
//
// Marcos, 16-dic-2026: "si pasan más de 7 días sin previsión, manda mail a Marcelo".
//
// El panel ya avisa todos los días desde el lunes, pero el panel hay que abrirlo. El que
// releva las naves no es el mismo que entra al panel a la mañana, así que un aviso que vive
// solo ahí adentro le llega al que no tiene que hacer nada con él.
//
// POR QUÉ ESTE MAIL SE PUEDE MANDAR Y OTROS NO:
// una semana sin previsión no es una tarea atrasada, es la app diciendo que los números de
// las dos semanas que viene son todos supuestos. Con eso se decide qué se le promete a un
// cliente y qué se compra afuera.
const CLAVE_CONFIG = 'email_prevision_cosecha';
const DIAS = 7;
const URL_PREVISION = 'https://xavia-self.vercel.app/prevision';

// Desde cuándo se cuenta si NUNCA se confirmó nada. Sin esto, el primer día que existiera la
// hoja vacía el mail saldría como si se llevaran años de atraso, y arrancar una función
// nueva con un reproche es la mejor forma de que se ignore desde el principio.
const DESDE = '2026-12-16';

// Se manda el día 7, el 14, el 21... y no todos los días a partir del séptimo. Un reclamo
// diario se convierte en ruido en menos de una semana, y después no se lee el que importa.
// La contra, dicha: si justo ese día el cron falla, el reclamo se corre a la semana
// siguiente. Es el precio de no guardar estado para algo que se arregla entrando dos
// minutos a una pantalla.
export async function GET(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  const cronSecret = process.env.CRON_SECRET;
  const esCron = !cronSecret || authHeader === `Bearer ${cronSecret}`;
  if (!esCron && !(await isAdmin())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const hoy = fechaArgentinaHoy();
    const [lotes, confs, config] = await Promise.all([
      readSheet<Lote>('Lotes'),
      readSheet<FilaPrevision>(HOJA_PREVISION).catch(() => [] as FilaPrevision[]),
      readSheet<ConfigItem>('Configuracion').catch(() => [] as ConfigItem[]),
    ]);

    // La última vez que alguien contestó algo, sea el lote que sea.
    let ultima = DESDE;
    for (const f of confs) {
      const d = String(f.fecha_confirmacion || '').split(/[T ]/)[0];
      if (d && d > ultima) ultima = d;
    }
    const diasSin = Math.round(
      (new Date(hoy + 'T12:00:00').getTime() - new Date(ultima + 'T12:00:00').getTime()) / 86400000,
    );

    // Los lotes que estarían esperando respuesta: los mismos que muestra la pantalla, con el
    // mismo estimador. Si el mail contara distinto, diría un número que la pantalla no tiene.
    const estimar = estimadorFechaApp(lotes);
    const tope = masDias(hoy, DIAS_HORIZONTE);
    const esperando = lotes.filter((l) => {
      if (String(l.estado) !== 'activo') return false;
      const { fecha, base } = estimar(l);
      return !!fecha && base === 'F2' && fecha <= tope;
    });

    if (new URL(req.url).searchParams.get('ver') === '1') {
      return NextResponse.json({ hoy, ultima, diasSin, esperando: esperando.length });
    }

    if (diasSin < DIAS || diasSin % DIAS !== 0) {
      return NextResponse.json({ ok: true, enviado: false, motivo: `hace ${diasSin} días`, ultima });
    }
    // Sin lotes en F2 no hay nada que contestar: el silencio no es un atraso.
    if (!esperando.length) {
      return NextResponse.json({ ok: true, enviado: false, motivo: 'no hay lotes en F2 por contestar' });
    }
    if (!process.env.RESEND_API_KEY) {
      return NextResponse.json({ ok: false, error: 'RESEND_API_KEY no configurada' }, { status: 500 });
    }

    const destinatarios = destinatariosDe(CLAVE_CONFIG, config);
    if (!destinatarios.length) {
      return NextResponse.json({ ok: false, error: `${CLAVE_CONFIG} no tiene ningún mail válido` }, { status: 500 });
    }

    const plantas = esperando.reduce((a, l) => a + (Number(l.plantas_estimadas_actual) || 0), 0);
    const filas = esperando
      .map((l) => ({ id: String(l.id_lote), ub: String(l.ubicacion_actual || ''), p: Number(l.plantas_estimadas_actual) || 0, f: estimar(l).fecha }))
      .sort((a, b) => a.f.localeCompare(b.f))
      .slice(0, 20)
      .map((l) => `<tr>
        <td style="padding:7px 10px;border-bottom:1px solid #f0f0f0"><strong>${l.id}</strong></td>
        <td style="padding:7px 10px;border-bottom:1px solid #f0f0f0;color:#6b7280">${l.ub}</td>
        <td style="padding:7px 10px;border-bottom:1px solid #f0f0f0;text-align:right">${l.p.toLocaleString('es-AR')} pl.</td>
        <td style="padding:7px 10px;border-bottom:1px solid #f0f0f0;text-align:right;color:#6b7280">${l.f.split('-').reverse().slice(0, 2).join('/')}</td>
      </tr>`).join('');

    const html = `
      <div style="font-family:system-ui,Arial,sans-serif;color:#111;max-width:620px">
        <h2 style="margin:0 0 4px">Hace ${diasSin} días que no se hace la previsión de cosecha</h2>
        <p style="margin:0 0 16px;color:#6b7280;font-size:13px">
          Hay <strong>${esperando.length} lote${esperando.length === 1 ? '' : 's'} en fase 2</strong>
          (${plantas.toLocaleString('es-AR')} plantas) que salen dentro de los próximos ${DIAS_HORIZONTE} días.
          Mientras nadie diga cuántos días le faltan a cada uno, la app los ubica sola por promedio —
          y esa cuenta se equivoca unos 5 días, que es lo que hace falta para que una cosecha caiga
          en el otro bloque, o en la otra semana.
        </p>
        <table style="border-collapse:collapse;width:100%;font-size:13px">
          <thead><tr style="background:#f5f5f5">
            <th style="padding:6px 10px;text-align:left">Lote</th>
            <th style="padding:6px 10px;text-align:left">Dónde</th>
            <th style="padding:6px 10px;text-align:right">Plantas</th>
            <th style="padding:6px 10px;text-align:right">La app dice</th>
          </tr></thead>
          <tbody>${filas}</tbody>
        </table>
        ${esperando.length > 20 ? `<p style="margin:8px 0 0;font-size:11.5px;color:#9ca3af">y ${esperando.length - 20} más.</p>` : ''}
        <p style="margin:14px 0 0;font-size:11.5px;color:#9ca3af">
          Son dos minutos: se abre la pantalla parado en la nave y se toca, por cada lote, Ya / 3d / 5d / 7d / 10d
          o Más adelante. No hay que cargar cantidades: ésas las pone la app.
        </p>
        <p style="margin:18px 0 0">
          <a href="${URL_PREVISION}" style="background:#4d7c0f;color:white;text-decoration:none;padding:9px 16px;border-radius:6px;font-weight:700;display:inline-block">
            Hacer la previsión
          </a>
        </p>
      </div>`;

    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'Xavia App <ventas@xavia.com.ar>',
        to: destinatarios,
        subject: `Previsión de cosecha — ${diasSin} días sin relevar, ${esperando.length} lote(s) en F2`,
        html,
      }),
    });
    if (!res.ok) {
      const err = await res.text().catch(() => '');
      return NextResponse.json({ ok: false, error: `Resend ${res.status}: ${err.slice(0, 200)}` }, { status: 500 });
    }

    return NextResponse.json({ ok: true, enviado: true, diasSin, lotes: esperando.length, destinatarios });
  } catch (err: any) {
    console.error('[cron/prevision-cosecha] error:', err);
    return NextResponse.json({ error: err?.message || 'server_error' }, { status: 500 });
  }
}
