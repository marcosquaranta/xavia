import { NextRequest, NextResponse } from 'next/server';
import { isAdmin } from '@/lib/auth';
import { delReloj } from '@/lib/cronAuth';
import { readSheet } from '@/lib/sheets';
import { leerListas, leerAutomatico, emitirListas } from '@/lib/facturasListasServer';
import { destinatariosDe } from '@/lib/avisosConfig';
import { enviarMail } from '@/lib/recordatoriosCobro';
import { BASE_APP } from '@/lib/notasPendientes';
import type { VentaLista } from '@/lib/facturasListas';
import type { ConfigItem } from '@/lib/types';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

// ── El mail de las facturas que esperan el OK ────────────────────────────────────────
//
// A las 14, y si quedó algo, otra vez a las 18 y a las 8. A la mañana no entran las de hoy:
// se cargaron ayer y todavía no se entregaron. Sin nada pendiente no sale.
//
// El botón abre la pantalla, no emite: los programas de correo abren los links solos para
// previsualizarlos, y un link que emite facturas se dispararía sin que nadie lo toque.
//
// Con el automático prendido (se prende en Facturación), antes del mail salen solas todas
// menos las dudosas, y el mail cuenta qué salió y qué quedó.
const TOPE_MS = 200000;
const esc = (s: any) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;');
const plata = (n: number) => `$${Math.round(n).toLocaleString('es-AR')}`;
const ddmm = (f: string) => { const [, m, d] = f.split('-'); return `${d}/${m}`; };

export async function GET(req: NextRequest) {
  const reloj = delReloj(req);
  const admin = !reloj.es && await isAdmin();
  if (!reloj.es && !admin) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const turno = req.nextUrl.searchParams.get('turno') || '';
  const soloVer = req.nextUrl.searchParams.get('ver') === '1';
  const inicio = Date.now();
  try {
    let leido = await leerListas();
    const delTurno = () => (turno === 'manana' ? leido.listas.filter((l) => l.fecha < leido.hoy) : leido.listas);
    const automatico = await leerAutomatico();
    const salieron: string[] = [];
    const fallaron: string[] = [];
    // Emitir pide la clave de verdad, no solo que el pedido parezca venir del reloj.
    if (automatico && !soloVer && !reloj.conClave && !admin) {
      if (delTurno().some((l) => l.grupo !== 'dudosa')) fallaron.push('La facturación está en automático, pero falta cargar CRON_SECRET en Vercel. Sin esa clave no se emite sola: aprobalas a mano.');
    } else if (automatico && !soloVer) {
      // De a una factura, mirando el reloj: lo que no entra queda en la lista, sin marcar.
      const grupos = new Map<string, VentaLista[]>();
      for (const l of delTurno()) if (l.grupo !== 'dudosa') {
        const k = `${l.id_control}||${l.fecha}`;
        grupos.set(k, [...(grupos.get(k) || []), l]);
      }
      for (const ls of grupos.values()) {
        if (Date.now() - inicio > TOPE_MS) break;
        try {
          const r = await emitirListas(ls, leido.ventas);
          for (const e of r.emitidas) salieron.push(`${e.cliente}${e.sucursal ? ` (${e.sucursal})` : ''}: ${e.numero}, ${plata(e.total)}${e.mailEnviado ? '' : ' (sin mail al cliente)'}`);
          for (const e of r.errores) if (!e.enCurso) fallaron.push(`${e.cliente}: ${e.error}`);
        } catch (e: any) { fallaron.push(`${ls[0].cliente}: ${e?.message || 'error'}`); }
      }
      if (grupos.size) leido = await leerListas();
    }
    const listas = delTurno();
    const de = (g: VentaLista['grupo']) => listas.filter((l) => l.grupo === g);
    const correctas = de('correcta'), sinConfirmar = de('sin_confirmar'), dudosas = de('dudosa');
    const resumen = { correctas: correctas.length, sinConfirmar: sinConfirmar.length, dudosas: dudosas.length };
    if ((!listas.length && !salieron.length && !fallaron.length) || soloVer) return NextResponse.json({ ok: true, enviado: false, automatico, ...resumen, ...(soloVer ? { listas } : {}) });

    const fila = (l: VentaLista) => `<tr>
      <td style="padding:8px 9px;border-bottom:1px solid #f3f4f6;vertical-align:top"><strong>${esc(l.cliente)}</strong><br>
        <span style="color:#6b7280;font-size:12px">${ddmm(l.fecha)}${l.sucursal && l.sucursal !== l.cliente ? ` · ${esc(l.sucursal)}` : ''}</span></td>
      <td style="padding:8px 9px;border-bottom:1px solid #f3f4f6">${l.renglones.map((r) =>
        `${r.cantidad} ${esc(r.producto)}${r.cargado !== undefined ? ` <span style="color:#b45309">(cargado ${r.cargado})</span>` : ''}`).join('<br>')}
        ${l.motivos.map((m) => `<div style="color:#b91c1c;font-size:12px;margin-top:4px">${esc(m.texto)}</div>`).join('')}</td>
      <td style="padding:8px 9px;border-bottom:1px solid #f3f4f6;text-align:right;font-weight:700;white-space:nowrap;vertical-align:top">${plata(l.total)}</td>
    </tr>`;
    const bloque = (titulo: string, sub: string, arr: VentaLista[], color: string) => !arr.length ? '' : `
      <h3 style="margin:18px 0 2px;font-size:15px;color:${color}">${titulo} (${arr.length})</h3>
      <p style="margin:0 0 6px;color:#6b7280;font-size:12.5px">${sub}</p>
      <table style="border-collapse:collapse;width:100%;font-size:13px">${arr.map(fila).join('')}</table>`;

    const total = listas.reduce((a, l) => a + l.total, 0);
    const html = `<div style="font-family:system-ui,Arial,sans-serif;color:#111;max-width:640px">
      ${salieron.length ? `<h2 style="margin:0 0 4px;font-size:19px">Salieron solas (${salieron.length})</h2><p style="margin:0 0 16px;font-size:13px;line-height:1.6">${salieron.map(esc).join('<br>')}</p>` : ''}
      ${fallaron.length ? `<p style="margin:0 0 16px;font-size:13px;line-height:1.6;color:#b91c1c"><strong>No salieron:</strong><br>${fallaron.map(esc).join('<br>')}</p>` : ''}
      ${listas.length ? `<h2 style="margin:0 0 4px;font-size:19px">${turno || automatico ? 'Esperan tu OK' : 'Entregas para facturar'}</h2>
      <p style="margin:0 0 14px;color:#6b7280;font-size:13px">${listas.length} ${listas.length === 1 ? 'entrega' : 'entregas'} por ${plata(total)}, con IVA. Estas todavía no se facturaron.</p>` : ''}
      <p style="margin:0 0 6px"><a href="${BASE_APP}/facturacion" style="display:inline-block;background:#166534;color:white;text-decoration:none;font-weight:700;font-size:15px;padding:12px 22px;border-radius:8px">Revisar y emitir</a></p>
      ${bloque('Correctas', 'El reparto confirmó la entrega y no hay nada raro.', correctas, '#166534')}
      ${bloque('Falta confirmar la entrega', 'Con lo que se cargó: el reparto todavía no dijo qué dejó.', sinConfirmar, '#b45309')}
      ${bloque('Dudosas', 'Mirá el motivo antes de emitirlas.', dudosas, '#b91c1c')}
    </div>`;
    const texto = (salieron.length ? `Salieron solas:\n${salieron.join('\n')}\n\n` : '') + (fallaron.length ? `No salieron:\n${fallaron.join('\n')}\n\n` : '')
      + `${listas.length} entregas para facturar por ${plata(total)}.\n`
      + listas.map((l) => `- ${l.cliente} ${ddmm(l.fecha)} ${plata(l.total)}${l.motivos.length ? ` (dudosa: ${l.motivos[0].texto})` : ''}`).join('\n')
      + `\n\nRevisar y emitir: ${BASE_APP}/facturacion`;

    const config = await readSheet<ConfigItem>('Configuracion').catch(() => [] as ConfigItem[]);
    const partes = [
      salieron.length ? `${salieron.length} ${salieron.length === 1 ? 'salió sola' : 'salieron solas'}` : '',
      fallaron.length ? `${fallaron.length} CON ERROR` : '',
      correctas.length ? `${correctas.length} ${correctas.length === 1 ? 'correcta' : 'correctas'}` : '',
      sinConfirmar.length ? `${sinConfirmar.length} sin confirmar` : '',
      dudosas.length ? `${dudosas.length} ${dudosas.length === 1 ? 'dudosa' : 'dudosas'}` : '',
    ].filter(Boolean).join(' · ');
    const r: any = await enviarMail({
      to: destinatariosDe('email_facturas_listas', config),
      asunto: `${automatico ? 'Facturación' : turno ? 'Siguen esperando tu OK' : 'Para facturar'}: ${partes}`, html, texto,
    });
    return NextResponse.json({ ok: r?.ok !== false, enviado: r?.ok !== false, error: r?.error, ...resumen });
  } catch (e: any) {
    console.error('[cron/facturas-listas]', e);
    return NextResponse.json({ error: e?.message || 'error' }, { status: 500 });
  }
}
