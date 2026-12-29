'use client';

import { useEffect, useState } from 'react';

interface Pendiente {
  id: string;
  tipo: string;
  numero_nc: string;
  numero_factura: string;
  cliente: string;
  importe: number | string;
  detalle: string;
  estado: string;
  motivo: string;
  pedido_por: string;
  fecha_pedido: string;
  resuelto_por: string;
  fecha_resuelto: string;
  resultado: string;
}

const fmt$ = (v: any) => (Number(v) > 0 ? `$${Math.round(Number(v)).toLocaleString('es-AR')}` : '—');

function cuando(iso: string): string {
  const s = String(iso || '').trim();
  if (!s) return '';
  const d = new Date(s);
  if (isNaN(d.getTime())) return s;
  return d.toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

export default function PendientesManager() {
  const [pendientes, setPendientes] = useState<Pendiente[]>([]);
  const [resueltas, setResueltas] = useState<Pendiente[]>([]);
  const [cargando, setCargando] = useState(true);
  const [trabajando, setTrabajando] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null);

  async function cargar() {
    setCargando(true);
    try {
      const r = await fetch('/api/notas-pendientes');
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'error');
      setPendientes(j.pendientes || []);
      setResueltas(j.resueltas || []);
    } catch (e: any) {
      setMsg({ ok: false, texto: e.message || 'No se pudo cargar.' });
    } finally {
      setCargando(false);
    }
  }

  useEffect(() => { cargar(); }, []);

  async function resolver(n: Pendiente, aprobar: boolean) {
    // Lo que se está por hacer, dicho entero y antes. Emitir una nota de crédito mueve
    // plata en la cuenta del cliente y le manda un comprobante fiscal: las dos cosas se
    // deshacen a mano y con otro comprobante.
    const texto = aprobar && n.tipo === 'factura_extra'
      ? `Se va a emitir una factura más a ${n.cliente} por lo que se entregó y no estaba en ${n.numero_factura}.\n\n${n.detalle || ''}\n\n¿Confirmás?`
      : aprobar
      ? `Se va a emitir la nota de crédito de ${n.cliente}${Number(n.importe) > 0 ? ` por ${fmt$(n.importe)}` : ''}`
        + `, pedir el CAE a AFIP y mandársela al cliente por mail.\n\n${n.detalle || ''}\n\n¿Confirmás?`
      : `No se le va a mandar nada al cliente.\n\nOjo: si esta nota ya existe en Xubio, sigue existiendo allá — rechazar acá solo frena el envío.\n\n¿Confirmás?`;
    if (!confirm(texto)) return;
    let motivo = '';
    if (!aprobar) motivo = prompt('¿Por qué se rechaza? (queda anotado)') || '';

    setTrabajando(n.id); setMsg(null);
    try {
      const r = await fetch('/api/notas-pendientes/resolver', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: n.id, aprobar, motivo }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'error');
      setMsg({ ok: true, texto: aprobar ? (j.detalle || 'Listo.') : 'Rechazada. No se le mandó nada al cliente.' });
      await cargar();
    } catch (e: any) {
      setMsg({ ok: false, texto: e.message || 'No se pudo.' });
    } finally {
      setTrabajando(null);
    }
  }

  if (cargando) return <p style={{ color: '#6b7280' }}>Cargando…</p>;

  return (
    <div>
      {msg && (
        <div style={{
          padding: '10px 12px', borderRadius: '8px', marginBottom: '14px', fontSize: '13px',
          background: msg.ok ? '#f0fdf4' : '#fef2f2',
          border: `1px solid ${msg.ok ? '#bbf7d0' : '#fecaca'}`,
          color: msg.ok ? '#166534' : '#b91c1c',
        }}>
          {msg.texto}
        </div>
      )}

      {!pendientes.length && (
        <p style={{ color: '#6b7280', fontSize: '14px' }}>
          No hay ninguna corrección esperando. Cuando el reparto confirme una entrega distinta
          de lo facturado, o aparezca una nota emitida directo en Xubio, va a aparecer acá y te
          llega un mail.
        </p>
      )}

      {pendientes.map((n) => (
        <div key={n.id} style={{
          border: '1px solid #fcd34d', background: '#fffbeb', borderRadius: '10px',
          padding: '12px 14px', marginBottom: '10px',
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px', flexWrap: 'wrap' }}>
            <div style={{ minWidth: '240px' }}>
              <div style={{ fontWeight: 700, fontSize: '15px' }}>{n.cliente}</div>
              <div style={{ fontSize: '13px', color: '#374151', marginTop: '3px' }}>{n.detalle || 'sin detalle'}</div>
              <div style={{ fontSize: '11.5px', color: '#92400e', marginTop: '5px' }}>
                {n.tipo === 'factura_extra'
                  ? 'El reparto dejó más de lo facturado. Aprobar emite otra factura por la diferencia.'
                  : n.tipo === 'enviar'
                  ? 'Se emitió directo en Xubio, no desde la app. Aprobar le pide el CAE y se la manda al cliente.'
                  : 'La pidió el reparto. Todavía no existe en Xubio: aprobar la emite, le pide el CAE y se la manda.'}
              </div>
              <div style={{ fontSize: '11px', color: '#9ca3af', marginTop: '4px', fontFamily: 'monospace' }}>
                {n.numero_factura ? `sobre ${n.numero_factura} · ` : ''}
                {n.numero_nc ? `${n.numero_nc} · ` : ''}
                {n.pedido_por} · {cuando(n.fecha_pedido)}
              </div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <div style={{ fontWeight: 700, fontSize: '16px' }}>{fmt$(n.importe)}</div>
              <div style={{ display: 'flex', gap: '7px', marginTop: '8px' }}>
                <button
                  onClick={() => resolver(n, true)}
                  disabled={trabajando === n.id}
                  style={{
                    background: '#15803d', color: 'white', border: 'none', borderRadius: '7px',
                    padding: '8px 14px', fontSize: '13px', fontWeight: 700,
                    cursor: trabajando === n.id ? 'wait' : 'pointer',
                  }}>
                  {trabajando === n.id ? 'Emitiendo…' : 'Emitir y enviar'}
                </button>
                <button
                  onClick={() => resolver(n, false)}
                  disabled={trabajando === n.id}
                  style={{
                    background: 'white', color: '#b91c1c', border: '1px solid #fca5a5',
                    borderRadius: '7px', padding: '8px 12px', fontSize: '13px', fontWeight: 700,
                    cursor: trabajando === n.id ? 'wait' : 'pointer',
                  }}>
                  No mandar
                </button>
              </div>
            </div>
          </div>
        </div>
      ))}

      {resueltas.length > 0 && (
        <details style={{ marginTop: '18px' }}>
          <summary style={{ cursor: 'pointer', fontSize: '13px', fontWeight: 600, color: '#374151' }}>
            Las últimas {resueltas.length} ya resueltas
          </summary>
          <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: '10px', fontSize: '12px' }}>
            <tbody>
              {resueltas.map((n) => (
                <tr key={n.id} style={{ borderBottom: '1px solid #f3f4f6' }}>
                  <td style={{ padding: '6px 8px', whiteSpace: 'nowrap', color: '#6b7280' }}>{cuando(n.fecha_resuelto || n.fecha_pedido)}</td>
                  <td style={{ padding: '6px 8px', fontWeight: 600 }}>{n.cliente}</td>
                  <td style={{ padding: '6px 8px', color: '#6b7280' }}>{n.detalle}</td>
                  <td style={{ padding: '6px 8px', textAlign: 'right' }}>{fmt$(n.importe)}</td>
                  <td style={{ padding: '6px 8px', whiteSpace: 'nowrap', fontWeight: 700, color: n.estado === 'aprobada' ? '#166534' : n.estado === 'error' ? '#b91c1c' : '#6b7280' }}>
                    {n.estado}
                  </td>
                  <td style={{ padding: '6px 8px', color: '#9ca3af' }}>{n.resultado || n.motivo}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </div>
  );
}
