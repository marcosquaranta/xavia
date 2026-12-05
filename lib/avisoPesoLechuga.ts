import { destinatariosDe } from './avisosConfig';
import { readSheet } from './sheets';
import { enviarMail } from './recordatoriosCobro';
import type { ConfigItem } from './types';
import { pesoLechugaFueraDeRango, PESO_LECHUGA_MIN_GR, PESO_LECHUGA_MAX_GR } from './pesoLechuga';



// ── El aviso de lechuga fuera de rango de peso ───────────────────────────────────────
//
// La banda y la comparación viven en lib/pesoLechuga.ts, que también usa la pantalla de
// cosecha. Acá sólo está el mail.
//
// Sale en el momento de cargar la cosecha y no en un resumen del día siguiente: a la
// mañana siguiente las plantas ya están en cámara o entregadas, y lo único que queda por
// hacer es lamentarlo. Con el aviso al instante todavía se puede decidir qué hacer con lo
// que se está cosechando hoy.

export interface AvisoPeso {
  id_lote: string;
  variedad: string;
  fecha: string;
  gramos: number;
  unidades: number;
  usuario: string;
}

/**
 * Manda el aviso de peso fuera de rango. No lanza: se llama desde la ruta de cosecha, y una
 * cosecha cargada no se puede perder porque Resend esté caído.
 */
export async function avisarPesoLechuga(a: AvisoPeso): Promise<{ ok: boolean; error?: string; enviado?: boolean }> {
  try {
    const estado = pesoLechugaFueraDeRango(a.variedad, a.gramos);
    if (!estado) return { ok: true, enviado: false };

    const config = await readSheet<ConfigItem>('Configuracion').catch(() => [] as ConfigItem[]);
    const to = destinatariosDe('email_peso_lechuga', config as any);
    if (!to.length) return { ok: false, error: 'email_peso_lechuga sin destinatarios' };

    const chica = estado === 'chica';
    const color = chica ? '#b45309' : '#dc2626';
    const titulo = chica
      ? `Lechuga chica: ${a.gramos} g`
      : `Lechuga pasada: ${a.gramos} g`;
    const porQue = chica
      ? `Está ${PESO_LECHUGA_MIN_GR - a.gramos} g por debajo del mínimo de ${PESO_LECHUGA_MIN_GR} g. La planta salió antes de tiempo o el ciclo vino corto.`
      : `Está ${a.gramos - PESO_LECHUGA_MAX_GR} g por encima del máximo de ${PESO_LECHUGA_MAX_GR} g. La planta salió pasada: es la que el cliente rechaza.`;

    const html = `<!DOCTYPE html><html><body style="margin:0;padding:0;background:#f9fafb">
  <div style="max-width:560px;margin:0 auto;padding:22px 18px;font-family:system-ui,-apple-system,sans-serif">
    <p style="margin:0 0 3px;font-size:11px;font-weight:700;letter-spacing:.6px;text-transform:uppercase;color:${color}">Peso de cosecha fuera de rango</p>
    <h1 style="margin:0 0 10px;font-size:21px;color:#111827">${titulo}</h1>
    <p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#374151">${porQue}</p>
    <table style="width:100%;border-collapse:collapse;font-size:13.5px;color:#374151">
      <tr><td style="padding:6px 0;color:#6b7280;width:120px">Lote</td><td style="padding:6px 0;font-weight:600">${a.id_lote}</td></tr>
      <tr><td style="padding:6px 0;color:#6b7280">Variedad</td><td style="padding:6px 0">${a.variedad}</td></tr>
      <tr><td style="padding:6px 0;color:#6b7280">Fecha</td><td style="padding:6px 0">${a.fecha}</td></tr>
      <tr><td style="padding:6px 0;color:#6b7280">Pesaje testigo</td><td style="padding:6px 0;font-weight:700;color:${color}">${a.gramos} g por planta</td></tr>
      <tr><td style="padding:6px 0;color:#6b7280">Rango</td><td style="padding:6px 0">${PESO_LECHUGA_MIN_GR} a ${PESO_LECHUGA_MAX_GR} g</td></tr>
      <tr><td style="padding:6px 0;color:#6b7280">Cosechado</td><td style="padding:6px 0">${a.unidades} unidades</td></tr>
      <tr><td style="padding:6px 0;color:#6b7280">Lo cargó</td><td style="padding:6px 0">${a.usuario}</td></tr>
    </table>
    <p style="margin:18px 0 0;font-size:12px;color:#9ca3af;line-height:1.6">
      Sale en el momento de cargar la cosecha, no al día siguiente: mañana las plantas ya están
      entregadas. El pesaje se carga en la pantalla de cosecha del lote.
    </p>
  </div></body></html>`;

    const texto = [
      titulo, '', porQue, '',
      `Lote: ${a.id_lote} (${a.variedad})`,
      `Fecha: ${a.fecha}`,
      `Pesaje testigo: ${a.gramos} g por planta (rango ${PESO_LECHUGA_MIN_GR}–${PESO_LECHUGA_MAX_GR} g)`,
      `Cosechado: ${a.unidades} unidades`,
      `Lo cargó: ${a.usuario}`,
    ].join('\n');

    const r = await enviarMail({ to, asunto: `${titulo} — lote ${a.id_lote}`, html, texto });
    return { ok: r.ok, error: r.error, enviado: r.ok };
  } catch (e: any) {
    return { ok: false, error: e?.message || 'error al avisar el peso' };
  }
}
