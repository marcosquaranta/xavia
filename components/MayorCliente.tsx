'use client';

import { useState } from 'react';
import type { LibroMayor, MovimientoMayor, AccionMayor } from '@/lib/libroMayorCliente';

// ── La cuenta corriente, en orden ────────────────────────────────────────────────────
//
// La tabla de impagas dice cuánto debe el cliente. Esto contesta la pregunta que viene
// después, la que aparece cuando el cliente discute: cómo se llegó a ese número. Facturas
// y cobros en orden, con el saldo corriendo al lado.
//
// Se pide al abrirlo, no viene con la página: el detalle de todos los clientes es lo que
// hacía lenta esta pantalla, y un mayor se mira de a uno cuando hay algo que revisar.

const fmt = (n: number) => '$' + Math.round(Math.abs(n)).toLocaleString('es-AR');
const fmtFecha = (f: string) => {
  const [y, m, d] = String(f || '').split('-');
  return d ? `${d}/${m}` : f;
};

const COLOR: Record<string, string> = {
  factura: '#b45309',
  nota_credito: '#6d28d9',
  cobro: '#15803d',
  saldada: '#6b7280',
};

// El texto del botón dice lo que pasa, no "borrar". Las cuatro cosas que se pueden hacer
// son distintas entre sí —una anula en Xubio, otra solo saca de esta cuenta— y un botón que
// diga lo mismo para las cuatro invita a apretarlas como si fueran lo mismo.
const BOTON: Record<string, string> = {
  anular_cobro: '✕ Anular (y en Xubio)',
  eliminar_local: '🗑 Eliminar (sin Xubio)',
  sacar_cobro: '✕ Sacar de la cuenta',
  volver_cobro: '↩ Volver a poner',
  restaurar_cobro: '↩ Volver a poner',
  revertir_saldada: '↩ Quitar la marca',
  excluir_comprobante: '🗑 Que no cuente',
  restaurar_comprobante: '↩ Que vuelva a contar',
};

// El que toca Xubio va en rojo fuerte; el que solo toca lo nuestro, en gris. Son dos cosas
// distintas y el color es lo primero que se lee.
const COLOR_BOTON: Record<string, string> = {
  anular_cobro: '#dc2626',
  eliminar_local: '#6b7280',
  sacar_cobro: '#6b7280',
  excluir_comprobante: '#6b7280',
};

const ETIQUETA: Record<string, string> = {
  factura: 'Factura',
  nota_credito: 'Nota de crédito',
  cobro: 'Cobro',
  saldada: 'Saldada a mano',
};

export default function MayorCliente({ idControl, nombre, deuda }: {
  idControl: string;
  nombre: string;
  // Lo que dice la lista de facturas abiertas. Va solo para comparar: si los dos números
  // no coinciden hay que decirlo, no elegir uno.
  deuda?: number;
}) {
  const [abierto, setAbierto] = useState(false);
  const [datos, setDatos] = useState<LibroMayor | null>(null);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Qué línea se está tocando, y qué contestó el servidor.
  const [tocando, setTocando] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [verSacados, setVerSacados] = useState(false);

  async function recargar() {
    setCargando(true); setError(null);
    try {
      const qs = new URLSearchParams({ id_control: idControl });
      if (deuda !== undefined) qs.set('deuda', String(Math.round(deuda)));
      const r = await fetch(`/api/cobranzas/mayor?${qs}`, { cache: 'no-store' });
      const j = await r.json();
      if (!r.ok) throw new Error(j?.error || 'No se pudo armar el libro mayor');
      setDatos(j);
    } catch (e: any) {
      setError(e?.message || 'No se pudo armar el libro mayor');
    }
    setCargando(false);
  }

  async function abrir() {
    if (abierto) { setAbierto(false); return; }
    setAbierto(true);
    if (datos || cargando) return;
    await recargar();
  }

  // ── Borrar un movimiento a mano ───────────────────────────────────────────────────
  //
  // Qué se puede hacer con cada línea lo decidió el servidor y viene en `m.accion` (ver
  // `AccionMayor` en lib/libroMayorCliente.ts). Acá no se decide nada: se pregunta, se
  // llama a la misma ruta que ya hace ese trabajo en su pantalla, y se vuelve a pedir el
  // mayor. Ninguna de estas acciones tiene una versión propia acá.
  async function ejecutar(m: MovimientoMayor, a: AccionMayor, clave: string) {
    if (a.que === 'ninguna') return;
    const plata = fmt(m.debe || m.haber);

    let url = '', opts: RequestInit = {}, pregunta = '';
    if (a.que === 'anular_cobro') {
      pregunta = `¿Anular el cobro de ${plata} del ${fmtFecha(m.fecha)}?

${a.explica}

Si lo que querés es solo sacarlo de nuestro registro, cancelá y usá "Eliminar (sin Xubio)".`;
      url = '/api/cobranzas/cobro';
      opts = { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id_cobro: a.id }) };
    } else if (a.que === 'eliminar_local') {
      // Mismo motivo obligatorio que al sacar una cobranza de Xubio, y por la misma razón:
      // queda un movimiento en Xubio que no está en nuestra cuenta, y eso sin explicación
      // es una pregunta abierta para siempre.
      const motivo = prompt(`¿Por qué sacar de nuestro registro el cobro de ${plata} del ${fmtFecha(m.fecha)}?

${a.explica}`, '');
      if (motivo === null) return;
      if (!motivo.trim()) { setAviso('Hace falta el motivo: en Xubio el movimiento queda, así que sin esto nadie va a entender la diferencia.'); return; }
      url = '/api/cobranzas/cobro';
      opts = { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id_cobro: a.id, sin_xubio: true, motivo: motivo.trim() }) };
    } else if (a.que === 'restaurar_cobro') {
      pregunta = `¿Volver a poner el cobro de ${plata} del ${fmtFecha(m.fecha)}?

${a.explica}`;
      url = '/api/cobranzas/cobro';
      opts = { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id_cobro: a.id }) };
    } else if (a.que === 'sacar_cobro') {
      // El motivo es obligatorio a propósito: dentro de seis meses, "por qué este cobro no
      // está en la cuenta" no se puede reconstruir de ningún otro lado.
      const motivo = prompt(`¿Por qué sacar de la cuenta el cobro de ${plata} del ${fmtFecha(m.fecha)}?

${a.explica}`, '');
      if (motivo === null) return;
      if (!motivo.trim()) { setAviso('Hace falta el motivo: sin eso, dentro de seis meses nadie va a saber por qué este cobro no está.'); return; }
      url = '/api/cobranzas/editar';
      opts = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ transaccionid: a.id, oculta: true, nota: motivo.trim() }) };
    } else if (a.que === 'volver_cobro') {
      pregunta = `¿Volver a poner en la cuenta el cobro de ${plata} del ${fmtFecha(m.fecha)}?`;
      url = '/api/cobranzas/editar';
      opts = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ transaccionid: a.id, oculta: false }) };
    } else if (a.que === 'excluir_comprobante') {
      // Motivo obligatorio, igual que al sacar un cobro: el comprobante sigue en AFIP y
      // acá no cuenta. Esa diferencia, sin explicación, es una pregunta abierta para
      // siempre — y es exactamente la que uno se hace cuando un total no cierra.
      const motivo = prompt(`¿Por qué ${a.id} deja de contar en la app?

${a.explica}`, '');
      if (motivo === null) return;
      if (!motivo.trim()) { setAviso('Hace falta el motivo: el comprobante sigue en AFIP, así que sin esto nadie va a entender por qué no está en la cuenta.'); return; }
      url = '/api/cobranzas/excluir';
      opts = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ numero: a.id, motivo: motivo.trim() }) };
    } else if (a.que === 'restaurar_comprobante') {
      pregunta = `¿Que ${a.id} vuelva a contar en la app?

${a.explica}`;
      url = '/api/cobranzas/excluir';
      opts = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ numero: a.id, accion: 'restaurar' }) };
    } else if (a.que === 'revertir_saldada') {
      pregunta = `¿Quitar la marca de saldada de ${a.id}?

${a.explica}`;
      url = '/api/cobranzas/saldadas';
      opts = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accion: 'revertir', numero: a.id }) };
    }
    if (pregunta && !confirm(pregunta)) return;

    setTocando(clave); setAviso(null);
    try {
      const r = await fetch(url, opts);
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j?.error || 'No se pudo.');
      setAviso(j?.mensaje || '✓ Listo.');
      // Se vuelve a pedir entero en vez de tocar la fila en pantalla: el saldo corre de
      // arriba abajo, así que sacar un movimiento cambia todas las líneas que siguen.
      setDatos(null);
      await recargar();
    } catch (e: any) { setAviso(e?.message || 'No se pudo.'); }
    setTocando(null);
  }

  return (
    <div style={{ marginTop: '10px' }}>
      <button
        type="button"
        className="btn secondary"
        style={{ fontSize: '12px', padding: '5px 12px' }}
        onClick={abrir}
      >
        {abierto ? '▲ Ocultar libro mayor' : '📒 Ver libro mayor'}
      </button>

      {abierto && (
        <div style={{ marginTop: '10px', background: '#fff', border: '1px solid #e5e7eb', borderRadius: '8px', padding: '12px' }}>
          {cargando && <p style={{ margin: 0, fontSize: '12px', color: '#6b7280' }}>Buscando las facturas y los cobros de {nombre} en Xubio…</p>}
          {error && <p style={{ margin: 0, fontSize: '12px', color: '#dc2626' }}>{error}</p>}

          {datos && datos.movimientos.length === 0 && (datos.sacados || []).length === 0 && (
            <p style={{ margin: 0, fontSize: '12px', color: '#6b7280' }}>
              No hay ni facturas ni cobros de {nombre} en los últimos {datos.desde ? '365 días' : 'meses mirados'}.
            </p>
          )}

          {datos && (datos.movimientos.length > 0 || (datos.sacados || []).length > 0) && (
            <>
              <p style={{ margin: '0 0 8px', fontSize: '11px', color: '#9ca3af' }}>
                Desde el {fmtFecha(datos.desde)} hasta el {fmtFecha(datos.hasta)} · {datos.movimientos.length} movimiento(s)
              </p>
              {aviso && (
                <p style={{ margin: '0 0 8px', fontSize: '11.5px', color: '#374151', background: '#f9fafb', border: '1px solid #e5e7eb', borderRadius: '6px', padding: '6px 9px' }}>{aviso}</p>
              )}

              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
                  <thead>
                    <tr style={{ color: '#6b7280', textAlign: 'left' }}>
                      <th style={{ padding: '4px 6px', fontWeight: 600 }}>Fecha</th>
                      <th style={{ padding: '4px 6px', fontWeight: 600 }}>Movimiento</th>
                      <th style={{ padding: '4px 6px', fontWeight: 600, textAlign: 'right' }}>Debe</th>
                      <th style={{ padding: '4px 6px', fontWeight: 600, textAlign: 'right' }}>Haber</th>
                      <th style={{ padding: '4px 6px', fontWeight: 600, textAlign: 'right' }}>Saldo</th>
                      <th style={{ padding: '4px 6px', fontWeight: 600 }}></th>
                    </tr>
                  </thead>
                  <tbody>
                    {datos.movimientos.map((m: MovimientoMayor, i: number) => (
                      <tr key={`${m.tipo}-${m.numero}-${i}`} style={{ borderTop: '1px solid #f3f4f6' }}>
                        <td style={{ padding: '4px 6px', color: '#6b7280', whiteSpace: 'nowrap' }}>{fmtFecha(m.fecha)}</td>
                        <td style={{ padding: '4px 6px' }}>
                          <span style={{ color: COLOR[m.tipo], fontWeight: 600 }}>{ETIQUETA[m.tipo]}</span>
                          {m.numero && <span style={{ fontFamily: 'ui-monospace, monospace', fontSize: '11px', color: '#374151' }}> {m.numero}</span>}
                          {/* Lo que NO es plata se dice en la fila. Una factura dada por
                              saldada baja el saldo igual que un cobro, y sin esto se lee
                              como que el cliente pagó. */}
                          {!m.esPlata && (
                            <span style={{ marginLeft: '6px', fontSize: '10px', color: '#6b7280', border: '1px solid #e5e7eb', borderRadius: '999px', padding: '1px 6px' }}>
                              no es plata
                            </span>
                          )}
                          {m.nota && <div style={{ fontSize: '10.5px', color: '#9ca3af' }}>{m.nota}</div>}
                        </td>
                        <td style={{ padding: '4px 6px', textAlign: 'right', color: m.debe ? '#b45309' : '#d1d5db' }}>{m.debe ? fmt(m.debe) : '—'}</td>
                        <td style={{ padding: '4px 6px', textAlign: 'right', color: m.haber ? '#15803d' : '#d1d5db' }}>{m.haber ? fmt(m.haber) : '—'}</td>
                        <td style={{ padding: '4px 6px', textAlign: 'right', fontWeight: 700, whiteSpace: 'nowrap' }}>
                          {m.saldo < 0 ? `-${fmt(m.saldo)}` : fmt(m.saldo)}
                        </td>
                        {/* Lo que se puede hacer con esta línea lo decidió el servidor.
                            Cuando no se puede hacer nada se dice por qué, en vez de dejar
                            el lugar vacío: "esta factura no se borra" es la respuesta, y
                            una celda en blanco parece un botón que falta. */}
                        <td style={{ padding: '4px 6px', whiteSpace: 'nowrap' }}>
                          {(m.acciones || []).filter((a) => a.que !== 'ninguna').length > 0 ? (
                            <span style={{ display: 'inline-flex', gap: '4px' }}>
                              {(m.acciones || []).filter((a) => a.que !== 'ninguna').map((a) => (
                                <button key={a.que} type="button"
                                  onClick={() => ejecutar(m, a, `${m.tipo}-${m.numero}-${i}-${a.que}`)}
                                  disabled={tocando !== null}
                                  title={a.explica}
                                  style={{ background: 'none', border: `1px solid ${COLOR_BOTON[a.que] === '#dc2626' ? '#fca5a5' : '#d1d5db'}`, borderRadius: '6px', padding: '2px 8px', fontSize: '10.5px', cursor: 'pointer', color: COLOR_BOTON[a.que] || '#1e40af' }}>
                                  {tocando === `${m.tipo}-${m.numero}-${i}-${a.que}` ? '…' : BOTON[a.que]}
                                </button>
                              ))}
                            </span>
                          ) : (
                            <span title={(m.acciones || [])[0]?.explica || ''} style={{ fontSize: '10.5px', color: '#d1d5db', cursor: 'help' }}>no se borra</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr style={{ borderTop: '2px solid #e5e7eb' }}>
                      <td colSpan={2} style={{ padding: '6px', fontWeight: 700 }}>
                        Saldo del período
                        <div style={{ fontSize: '10.5px', fontWeight: 400, color: '#9ca3af' }}>
                          Facturado {fmt(datos.totalFacturado)}
                          {datos.totalNotas ? ` · notas de crédito ${fmt(datos.totalNotas)}` : ''}
                          {' '}· cobrado {fmt(datos.totalCobrado)}
                          {datos.totalSaldadoAMano ? ` · dado por saldado ${fmt(datos.totalSaldadoAMano)}` : ''}
                        </div>
                      </td>
                      <td colSpan={2} />
                      <td style={{ padding: '6px', textAlign: 'right', fontWeight: 800, fontSize: '14px', whiteSpace: 'nowrap' }}>
                        {datos.saldo < 0 ? `-${fmt(datos.saldo)}` : fmt(datos.saldo)}
                      </td>
                      <td />
                    </tr>
                  </tfoot>
                </table>
              </div>

              {datos.saldo < 0 && (
                <p style={{ margin: '8px 0 0', fontSize: '11.5px', color: '#15803d' }}>
                  Saldo a favor de {nombre}: en esta ventana pagó más de lo que se le facturó.
                </p>
              )}

              {/* ── Lo que se sacó a mano ──────────────────────────────────────────
                  No entra en el saldo, pero tampoco desaparece. Un movimiento borrado sin
                  rastro no se puede discutir con el cliente ni deshacer: lo único que se
                  sabría es que el número cambió. */}
              {(datos.sacados || []).length > 0 && (
                <div style={{ marginTop: '10px', border: '1px solid #e5e7eb', borderRadius: '6px', padding: '8px 10px', background: '#fafafa' }}>
                  <button type="button" onClick={() => setVerSacados((v) => !v)}
                    style={{ background: 'none', border: 'none', padding: 0, fontSize: '11.5px', fontWeight: 700, color: '#6b7280', cursor: 'pointer' }}>
                    {verSacados ? '▾' : '▸'} {datos.sacados.length} movimiento(s) sacado(s) de esta cuenta a mano
                  </button>
                  {verSacados && (
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '11.5px', marginTop: '6px' }}>
                      <tbody>
                        {datos.sacados.map((m: MovimientoMayor, i: number) => (
                          <tr key={`sac-${m.tipo}-${m.numero}-${i}`} style={{ borderTop: '1px solid #f3f4f6' }}>
                            <td style={{ padding: '4px 6px', color: '#6b7280', whiteSpace: 'nowrap' }}>{fmtFecha(m.fecha)}</td>
                            <td style={{ padding: '4px 6px', color: '#6b7280' }}>
                              <s>{ETIQUETA[m.tipo]} {m.numero}</s>
                              {m.nota && <div style={{ fontSize: '10.5px', color: '#9ca3af' }}>{m.nota}</div>}
                            </td>
                            <td style={{ padding: '4px 6px', textAlign: 'right', color: '#9ca3af', whiteSpace: 'nowrap' }}>{fmt(m.debe || m.haber)}</td>
                            <td style={{ padding: '4px 6px', whiteSpace: 'nowrap' }}>
                              {(m.acciones || []).filter((a) => a.que !== 'ninguna').map((a) => (
                                <button key={a.que} type="button"
                                  onClick={() => ejecutar(m, a, `sac-${m.tipo}-${m.numero}-${i}-${a.que}`)}
                                  disabled={tocando !== null}
                                  title={a.explica}
                                  style={{ background: 'none', border: '1px solid #bfdbfe', borderRadius: '6px', padding: '2px 8px', fontSize: '10.5px', cursor: 'pointer', color: '#1e40af' }}>
                                  {tocando === `sac-${m.tipo}-${m.numero}-${i}-${a.que}` ? '…' : BOTON[a.que]}
                                </button>
                              ))}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              )}

              {/* Los dos números pueden no coincidir, y taparlo sería peor que mostrarlo:
                  el mayor existe justamente para poder discutir el otro número. */}
              {datos.diferencia.length > 0 && (
                <div style={{ marginTop: '10px', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '6px', padding: '9px 11px' }}>
                  <p style={{ margin: '0 0 5px', fontSize: '12px', fontWeight: 700, color: '#92400e' }}>
                    El saldo del mayor ({datos.saldo < 0 ? '-' : ''}{fmt(datos.saldo)}) no coincide con la deuda abierta ({fmt(datos.deudaAbierta || 0)}).
                  </p>
                  <ul style={{ margin: 0, paddingLeft: '18px', fontSize: '11.5px', color: '#92400e', lineHeight: 1.45 }}>
                    {datos.diferencia.map((d: string, i: number) => <li key={i}>{d}</li>)}
                  </ul>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
