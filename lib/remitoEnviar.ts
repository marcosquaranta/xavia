// ══ Mandarle el remito al cliente ═════════════════════════════════════════════════════
//
// Estaba adentro de app/api/ventas/remitos (el POST que manda los elegidos a mano). Lo
// saqué afuera porque Marcos pidió (1-dic-2026) que a los clientes que lo tienen marcado
// en la ficha el remito les salga solo al facturar, y dos copias del mismo mail terminan
// diciendo cosas distintas en cuanto alguien toca una.
//
// Lo que sale es exactamente el mismo PDF y el mismo texto, se apriete el botón o salga
// solo: para el cliente no hay dos clases de remito.

import { totalDe, type ArticuloRemito, type Remito } from './remitos';
import { remitoPdf, nombreArchivo } from './remitoPdf';
import { ARTICULOS } from './articulos';
import { leerArticulosExtra } from './articulosVenta';

// Los artículos con los que se arma cualquier remito: los del código y los dados de alta
// desde Admin. Si fuera solo la lista del código, un artículo nuevo saldría con cantidad
// cero y la entrega quedaría documentada de menos.
export async function catalogoRemito(): Promise<ArticuloRemito[]> {
  const extras = await leerArticulosExtra().catch(() => []);
  return [...ARTICULOS, ...extras.filter((e) => !ARTICULOS.some((a) => a.key === e.key))]
    .map((a) => ({ key: a.key, label: a.label, unidad: a.unidad === 'kg' ? 'kg' : 'u' }));
}

export async function enviarRemitoPorMail(r: Remito): Promise<{ ok: boolean; error?: string }> {
  if (!process.env.RESEND_API_KEY) return { ok: false, error: 'RESEND_API_KEY no configurada' };
  // Sin dirección no se manda. Mandarle el remito de un cliente a la casilla de otro es
  // peor que no mandarlo.
  const destinos = r.emails?.length ? r.emails : (r.email ? [r.email] : []);
  if (!destinos.length) return { ok: false, error: 'el cliente no tiene mail cargado (ni general ni de cobranzas)' };

  try {
    const pdf = await remitoPdf(r);
    const t = totalDe(r);
    const detalle = r.porSucursal.map((s) => {
      const items = s.lineas.map((l) => `${l.cantidad} ${l.unidad === 'kg' ? 'kg' : 'u'} de ${l.articulo}`).join(', ');
      return s.sucursal && s.sucursal !== r.cliente ? `<li><strong>${s.sucursal}</strong>: ${items}</li>` : `<li>${items}</li>`;
    }).join('');

    const html = `
      <div style="font-family:system-ui,Arial,sans-serif;color:#111;max-width:600px">
        <p style="margin:0 0 12px">Hola,</p>
        <p style="margin:0 0 12px">
          Va adjunto el remito de la entrega del <strong>${r.fecha.split('-').reverse().join('/')}</strong>,
          correspondiente a la factura <strong>${r.numeroFactura}</strong>.
        </p>
        <ul style="margin:0 0 12px;padding-left:18px;color:#374151;font-size:14px">${detalle}</ul>
        <p style="margin:0 0 12px;color:#374151;font-size:14px">
          Total entregado: ${[t.unidades > 0 ? `${t.unidades} unidades` : '', t.kilos > 0 ? `${t.kilos} kg` : ''].filter(Boolean).join(' + ')}.
        </p>
        <p style="margin:0 0 4px;color:#6b7280;font-size:13px">Cualquier diferencia, avisanos y lo revisamos.</p>
        <p style="margin:16px 0 0;color:#6b7280;font-size:13px">Xavia</p>
      </div>`;

    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'Xavia <ventas@xavia.com.ar>',
        to: destinos,
        subject: `Remito de la entrega del ${r.fecha.split('-').reverse().join('/')} — factura ${r.numeroFactura}`,
        html,
        attachments: [{ filename: nombreArchivo(r), content: Buffer.from(pdf).toString('base64') }],
      }),
    });
    if (!res.ok) {
      const err = await res.text().catch(() => '');
      return { ok: false, error: `Resend ${res.status}: ${err.slice(0, 150)}` };
    }
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: e?.message || 'no se pudo enviar' };
  }
}
