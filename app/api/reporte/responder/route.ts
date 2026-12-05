import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { readSheet } from '@/lib/sheets';
import type { ConfigItem } from '@/lib/types';
import { guardarRespuestas, alertasPendientes } from '@/lib/respuestasSemanales';
import { destinatariosDe } from '@/lib/avisosConfig';
import type { AreaDestacado } from '@/lib/reporteSemanal';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const TITULO: Record<string, string> = {
  ventas: 'Juan Pablo — Ventas',
  operaciones: 'Marcelo — Operaciones',
};

// Guarda lo que contestó el responsable y manda el resumen por mail.
//
// El mail va a Marcos (el aviso de reporte semanal) y no solo queda guardado: el punto de
// contestar es que alguien lo lea. Una respuesta que solo entra en una planilla es una
// respuesta que nadie pidió.
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'no_auth' }, { status: 401 });

  try {
    const body = await req.json();
    const area = String(body?.area || '') as AreaDestacado;
    if (area !== 'ventas' && area !== 'operaciones') {
      return NextResponse.json({ error: 'Área desconocida.' }, { status: 400 });
    }
    const respuestas: { id_fila: string; respuesta: string }[] = Array.isArray(body?.respuestas) ? body.respuestas : [];
    const n = await guardarRespuestas(respuestas, user.email);
    if (!n) return NextResponse.json({ error: 'No escribiste ninguna respuesta.' }, { status: 400 });

    // Se relee de la planilla en vez de usar lo que vino del navegador: así el mail dice
    // lo que quedó guardado de verdad. Si una fila no se pudo escribir, no sale en el mail
    // afirmando que sí.
    const { semana, filas } = await alertasPendientes(area);
    const contestadas = filas.filter((f) => String(f.respuesta || '').trim());
    const sinContestar = filas.filter((f) => !String(f.respuesta || '').trim());

    const config = await readSheet<ConfigItem>('Configuracion').catch(() => [] as ConfigItem[]);
    const para = destinatariosDe('email_reporte_semanal', config as any);

    let avisado = false;
    if (process.env.RESEND_API_KEY && para.length) {
      const html = `<div style="font-family:system-ui,Arial,sans-serif;color:#111;max-width:620px">
        <h2 style="margin:0 0 2px;font-size:18px">${TITULO[area]} — respuestas de la semana</h2>
        <p style="margin:0 0 16px;font-size:12.5px;color:#9ca3af">
          Reporte del ${semana} · contestado por ${user.nombre || user.email}
        </p>
        ${contestadas.map((f) => `<div style="border-left:3px solid #166534;padding:0 0 0 11px;margin:0 0 14px">
          <p style="margin:0 0 3px;font-size:13px;font-weight:700;color:#111">${f.titulo}</p>
          <p style="margin:0 0 5px;font-size:11.5px;color:#9ca3af">${f.detalle}</p>
          <p style="margin:0;font-size:13px;color:#166534;white-space:pre-wrap">${f.respuesta}</p>
        </div>`).join('')}
        ${sinContestar.length ? `<p style="margin:16px 0 0;font-size:12px;color:#b45309">
          Quedaron ${sinContestar.length} sin contestar: ${sinContestar.map((f) => f.titulo).join(' · ')}.
        </p>` : ''}
      </div>`;
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: 'Xavia App <ventas@xavia.com.ar>',
          to: para,
          subject: `${TITULO[area]} — ${contestadas.length} ${contestadas.length === 1 ? 'tema contestado' : 'temas contestados'}`,
          html,
        }),
      }).catch(() => null);
      avisado = !!res?.ok;
    }

    return NextResponse.json({
      ok: true, guardadas: n, avisado, destinatarios: avisado ? para : [],
      mensaje: avisado
        ? `✓ ${n} ${n === 1 ? 'respuesta guardada' : 'respuestas guardadas'} y enviadas.`
        : `✓ ${n} ${n === 1 ? 'respuesta guardada' : 'respuestas guardadas'}. El mail no salió — avisale a Marcos.`,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'server_error' }, { status: 500 });
  }
}
