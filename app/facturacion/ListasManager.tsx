'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { VentaLista } from '@/lib/facturasListas';

// ── Las facturas del día, para aprobar ───────────────────────────────────────────────
//
// Tres grupos y tres botones (Marcos, 29-dic-2026): emitir las correctas, emitir todas, o
// emitir las correctas y borrar las repetidas. Una por una se puede emitir, corregir o borrar.
//
// Borrar en bloque alcanza SOLO a las que pueden estar repetidas. "Sin confirmar" no es un
// motivo para borrar: en diciembre fueron 40 de 93 entregas, y casi todas existieron.

interface Borrada { id: string; fecha: string; cliente: string; sucursal: string; usuario: string; motivo: string; detalle: string }
interface Datos { automatico: boolean; hoy: string; listas: VentaLista[]; borradas: Borrada[]; productos: { key: string; label: string }[] }

const plata = (n: number) => `$${Math.round(n).toLocaleString('es-AR')}`;
const ddmm = (f: string) => { const [, m, d] = f.split('-'); return `${d}/${m}`; };
const lugar = (l: { cliente: string; sucursal: string }) => (l.sucursal && l.sucursal !== l.cliente ? `${l.cliente} (${l.sucursal})` : l.cliente);
const suma = (ls: VentaLista[]) => ls.reduce((a, l) => a + l.total, 0);
const linea = (l: VentaLista) => `• ${lugar(l)} ${ddmm(l.fecha)} — ${plata(l.total)}${l.motivos.length ? `\n   ${l.motivos.map((m) => m.texto).join(' ')}` : ''}`;

const GRUPOS = [
  { id: 'correcta', titulo: 'Correctas', sub: 'El reparto confirmó la entrega y no hay nada raro.', color: '#166534', fondo: '#f0fdf4', borde: '#bbf7d0' },
  { id: 'sin_confirmar', titulo: 'Falta confirmar la entrega', sub: 'El reparto todavía no dijo qué dejó. Si las emitís, salen con lo que se cargó.', color: '#92400e', fondo: '#fffbeb', borde: '#fcd34d' },
  { id: 'dudosa', titulo: 'Dudosas', sub: 'Mirá el motivo antes de emitirlas.', color: '#b91c1c', fondo: '#fef2f2', borde: '#fca5a5' },
] as const;

export default function ListasManager() {
  const router = useRouter();
  const [datos, setDatos] = useState<Datos | null>(null);
  const [error, setError] = useState('');
  const [haciendo, setHaciendo] = useState('');
  const [resultado, setResultado] = useState<{ ok: boolean; texto: string }[]>([]);
  const [editando, setEditando] = useState<{ id: string; cantidades: Record<string, string> } | null>(null);

  async function cargar() {
    try {
      const r = await fetch('/api/facturacion/listas', { cache: 'no-store' });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'No se pudo cargar.');
      setDatos(j); setError('');
    } catch (e: any) { setError(e?.message || 'No se pudo cargar.'); }
  }
  useEffect(() => { cargar(); }, []);

  async function pedir(body: any) {
    const r = await fetch('/api/facturacion/listas', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const j = await r.json().catch(() => null);
    // Sin una respuesta legible no se sabe si salió o no: no es lo mismo que un "no".
    if (!j) { const e: any = new Error('La app no contestó.'); e.incierto = true; throw e; }
    if (!r.ok) throw new Error(j.error || 'No se pudo.');
    return j;
  }
  const ref = (l: VentaLista) => ({ id_venta: l.id_venta, firma: l.firma });

  // Una factura por pedido, de la más vieja a la más nueva. Si una se corta se frena ahí: no
  // se sabe si salió, y seguir o reintentar es como se duplican.
  async function emitir(items: VentaLista[], dudosas: boolean, borrar: VentaLista[] = []) {
    const grupos = new Map<string, VentaLista[]>();
    for (const l of [...items].sort((a, b) => a.fecha.localeCompare(b.fecha))) {
      const k = `${l.id_control}||${l.fecha}`;
      grupos.set(k, [...(grupos.get(k) || []), l]);
    }
    const res: { ok: boolean; texto: string }[] = [];
    setResultado([]);
    let n = 0;
    let corto = false;
    for (const ls of grupos.values()) {
      n++;
      setHaciendo(`Emitiendo ${n} de ${grupos.size}: ${ls[0].cliente}… No cierres la pantalla.`);
      try {
        const j = await pedir({ accion: 'emitir', ventas: ls.map(ref), dudosas });
        for (const e of j.emitidas || []) {
          res.push({ ok: true, texto: `${e.cliente}${e.sucursal ? ` (${e.sucursal})` : ''}: factura ${e.numero}, ${plata(e.total)}${e.mailEnviado ? `, enviada a ${e.mailEnviado}` : ''}` });
          for (const p of e.problemas || []) res.push({ ok: false, texto: `${e.numero}: ${p}` });
        }
        for (const e of j.errores || []) res.push({ ok: false, texto: `${e.cliente}: no salió. ${e.error}` });
        for (const a of j.avisos || []) res.push({ ok: false, texto: a });
      } catch (e: any) {
        if (e?.message && !e.incierto && !(e instanceof TypeError)) { res.push({ ok: false, texto: `${ls[0].cliente}: ${e.message}` }); }
        else {
          res.push({ ok: false, texto: `${ls[0].cliente}: se cortó la conexión y no se sabe si salió. Frené acá. Esperá un par de minutos, actualizá y mirá abajo, en la cola de Xubio.` });
          corto = true;
        }
      }
      setResultado([...res]);
      if (corto) break;
    }
    if (borrar.length && !corto) {
      setHaciendo('Borrando las repetidas…');
      try {
        const j = await pedir({ accion: 'borrar', ventas: borrar.map(ref) });
        res.push({ ok: true, texto: `Se borraron ${j.borradas}. Se pueden recuperar abajo.` });
        for (const a of j.avisos || []) res.push({ ok: false, texto: a });
      } catch (e: any) { res.push({ ok: false, texto: `No se borraron las repetidas: ${e?.message}` }); }
    }
    setResultado([...res]); setHaciendo('');
    await cargar(); router.refresh();
  }

  async function simple(texto: string, body: any, listo: string) {
    setHaciendo(texto); setResultado([]);
    try {
      const j = await pedir(body);
      setResultado([{ ok: true, texto: listo }, ...(j.avisos || []).map((t: string) => ({ ok: false, texto: t }))]);
      setEditando(null);
    } catch (e: any) { setResultado([{ ok: false, texto: e?.message || 'No se pudo.' }]); }
    setHaciendo(''); await cargar();
  }

  if (error) return <div className="alert-box error" style={{ marginBottom: '14px' }}>{error} <button className="btn small" onClick={cargar}>Probar de nuevo</button></div>;
  if (!datos) return <div className="card" style={{ marginBottom: '14px', color: '#6b7280' }}>Buscando lo que falta facturar…</div>;

  const { listas, borradas, productos, automatico } = datos;
  const correctas = listas.filter((l) => l.grupo === 'correcta');
  const sinConfirmar = listas.filter((l) => l.grupo === 'sin_confirmar');
  const dudosas = listas.filter((l) => l.grupo === 'dudosa');
  // Una que el reparto confirmó se entregó: esa se borra de a una, mirándola.
  const repetidas = listas.filter((l) => l.repetida && !l.confirmada);
  const ocupado = !!haciendo;

  const botonGrande = (color: string, lleno: boolean) => ({
    background: lleno ? color : 'white', color: lleno ? 'white' : color, border: `1.5px solid ${color}`, borderRadius: '9px',
    padding: '12px 16px', fontSize: '14px', fontWeight: 800, cursor: ocupado ? 'wait' : 'pointer', opacity: ocupado ? 0.6 : 1, flex: '1 1 210px',
  } as const);
  const chico = (color: string) => ({
    background: 'white', color, border: '1px solid #d1d5db', borderRadius: '7px', padding: '8px 12px', fontSize: '13px', fontWeight: 700, cursor: ocupado ? 'wait' : 'pointer',
  } as const);

  function emitirCorrectas() {
    if (!confirm(`Se emiten ${correctas.length} por ${plata(suma(correctas))} y se le manda la factura a cada cliente:\n\n${correctas.map(linea).join('\n')}\n\n¿Confirmás?`)) return;
    emitir(correctas, false);
  }
  function emitirTodas() {
    const otras = [...sinConfirmar, ...dudosas];
    if (!confirm(`Se emiten TODAS: ${listas.length} por ${plata(suma(listas))}.\n\nOjo, estas no están revisadas:\n${otras.map(linea).join('\n')}\n\nUna factura emitida solo se corrige con nota de crédito. ¿Confirmás?`)) return;
    emitir(listas, true);
  }
  function emitirYBorrar() {
    if (!confirm(`Se emiten las ${correctas.length} correctas por ${plata(suma(correctas))} y se BORRAN estas ventas por repetidas:\n\n${repetidas.map(linea).join('\n')}\n\nLo borrado se puede recuperar abajo. Lo demás queda esperando. ¿Confirmás?`)) return;
    emitir(correctas, false, repetidas);
  }
  function cambiarModo() {
    if (!confirm(automatico
      ? 'Volver a manual: ninguna factura sale hasta que la apruebes acá. ¿Confirmás?'
      : 'Pasar a automático: todos los días a las 14 salen solas las correctas y también las que el reparto no confirmó, con lo que se cargó. Las dudosas siguen esperando tu OK. ¿Confirmás?')) return;
    simple('Guardando…', { accion: 'modo', automatico: !automatico }, automatico ? 'Quedó en manual.' : 'Quedó en automático.');
  }
  async function copiarParaReparto() {
    const t = `Hola! Me falta que confirmes en la app estas entregas:\n${sinConfirmar.map((l) =>
      `• ${lugar(l)} ${ddmm(l.fecha)}: ${l.renglones.map((r) => `${r.cantidad} ${r.producto}`).join(', ')}`).join('\n')}`;
    try { await navigator.clipboard.writeText(t); setResultado([{ ok: true, texto: 'Mensaje copiado. Pegalo en WhatsApp.' }]); }
    catch { setResultado([{ ok: false, texto: 'No se pudo copiar.' }]); }
  }

  return (
    <div style={{ marginBottom: '18px' }}>
      <div className="card" style={{ marginBottom: '14px' }}>
        {!listas.length ? (
          <p style={{ margin: 0, fontSize: '14px', color: '#166534', fontWeight: 700 }}>No hay nada esperando tu OK.</p>
        ) : (<>
          <p style={{ margin: '0 0 12px', fontSize: '15px' }}>
            <strong>{listas.length} {listas.length === 1 ? 'entrega' : 'entregas'} para facturar</strong>, {plata(suma(listas))} con IVA
          </p>
          <div style={{ display: 'flex', gap: '9px', flexWrap: 'wrap' }}>
            {correctas.length > 0 && (
              <button disabled={ocupado} onClick={emitirCorrectas} style={botonGrande('#166534', true)}>
                Emitir solo las correctas ({correctas.length})
              </button>
            )}
            {listas.length > correctas.length && (
              <button disabled={ocupado} onClick={emitirTodas} style={botonGrande('#b45309', false)}>
                Emitir todas, también las dudosas ({listas.length})
              </button>
            )}
            {correctas.length > 0 && repetidas.length > 0 && (
              <button disabled={ocupado} onClick={emitirYBorrar} style={botonGrande('#b91c1c', false)}>
                Emitir correctas y borrar repetidas ({repetidas.length})
              </button>
            )}
          </div>
        </>)}
        {haciendo && <p style={{ margin: '12px 0 0', fontSize: '13.5px', fontWeight: 700, color: '#1d4ed8' }}>{haciendo}</p>}
        {resultado.length > 0 && (
          <ul style={{ margin: '12px 0 0', padding: 0, listStyle: 'none', fontSize: '13px', lineHeight: 1.6 }}>
            {resultado.map((r, i) => <li key={i} style={{ color: r.ok ? '#166534' : '#b91c1c' }}>{r.ok ? '✓' : '⚠'} {r.texto}</li>)}
          </ul>
        )}
      </div>

      {GRUPOS.map((g) => {
        const suyas = listas.filter((l) => l.grupo === g.id);
        if (!suyas.length) return null;
        return (
          <section key={g.id} style={{ marginBottom: '16px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: '10px', flexWrap: 'wrap', marginBottom: '7px' }}>
              <div>
                <h2 style={{ margin: 0, fontSize: '15px', color: g.color }}>{g.titulo} ({suyas.length})</h2>
                <p style={{ margin: 0, fontSize: '12.5px', color: '#6b7280' }}>{g.sub}</p>
              </div>
              {g.id === 'sin_confirmar' && <button onClick={copiarParaReparto} style={chico('#92400e')}>Copiar mensaje para el repartidor</button>}
            </div>
            {suyas.map((l) => {
              const ed = editando?.id === l.id_venta ? editando : null;
              const hermanas = listas.filter((x) => x !== l && x.id_control === l.id_control && x.fecha === l.fecha && x.grupo !== l.grupo);
              return (
                <div key={l.id_venta} style={{ border: `1px solid ${g.borde}`, background: g.fondo, borderRadius: '10px', padding: '12px 14px', marginBottom: '8px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '10px' }}>
                    <div style={{ fontWeight: 800, fontSize: '15px' }}>
                      {l.cliente}
                      <span style={{ fontWeight: 500, fontSize: '12.5px', color: '#6b7280' }}> · {ddmm(l.fecha)}{l.sucursal && l.sucursal !== l.cliente ? ` · ${l.sucursal}` : ''}</span>
                    </div>
                    <strong style={{ fontSize: '15px', whiteSpace: 'nowrap' }}>{plata(l.total)}</strong>
                  </div>
                  {l.motivos.map((m, i) => <p key={i} style={{ margin: '5px 0 0', fontSize: '13px', fontWeight: 600, color: '#b91c1c' }}>{m.texto}</p>)}

                  {!ed ? (<>
                    <ul style={{ margin: '7px 0 0', padding: 0, listStyle: 'none', fontSize: '13.5px', lineHeight: 1.6 }}>
                      {l.renglones.map((r) => (
                        <li key={r.key}>
                          <strong>{r.cantidad}</strong> {r.producto}
                          {r.cargado !== undefined && <span style={{ color: '#b45309', fontSize: '12.5px' }}> (se había cargado {r.cargado})</span>}
                        </li>
                      ))}
                    </ul>
                    {hermanas.length > 0 && (
                      <p style={{ margin: '6px 0 0', fontSize: '12px', color: '#6b7280' }}>
                        De este cliente y día también {hermanas.length === 1 ? 'espera' : 'esperan'} {hermanas.map((h) => h.sucursal).join(', ')}. Si las emitís por separado, son facturas distintas.
                      </p>
                    )}
                    <div style={{ display: 'flex', gap: '7px', flexWrap: 'wrap', marginTop: '10px' }}>
                      <button disabled={ocupado} style={chico('#166534')} onClick={() => {
                        if (confirm(`Se emite y se le manda al cliente:\n\n${linea(l)}\n\n¿Confirmás?`)) emitir([l], true);
                      }}>Emitir esta</button>
                      <button disabled={ocupado} style={chico('#1d4ed8')} onClick={() => setEditando({
                        id: l.id_venta, cantidades: Object.fromEntries(l.renglones.map((r) => [r.key, String(r.cantidad)])),
                      })}>Corregir</button>
                      <button disabled={ocupado} style={chico('#b91c1c')} onClick={() => {
                        if (confirm(`Se borra esta venta y no se factura:\n\n${linea(l)}\n\nSe puede recuperar abajo. ¿Confirmás?`)) {
                          simple('Borrando…', { accion: 'borrar', ventas: [ref(l)] }, `Se borró ${lugar(l)}. Se puede recuperar abajo.`);
                        }
                      }}>Borrar</button>
                    </div>
                  </>) : (
                    <div style={{ marginTop: '9px' }}>
                      {Object.keys(ed.cantidades).map((k) => (
                        <label key={k} style={{ display: 'flex', alignItems: 'center', gap: '9px', fontSize: '13.5px', marginBottom: '6px' }}>
                          <input type="number" min={0} step="any" inputMode="decimal" value={ed.cantidades[k]} style={{ width: '90px', fontSize: '16px', padding: '6px 8px' }}
                            onChange={(e) => setEditando({ ...ed, cantidades: { ...ed.cantidades, [k]: e.target.value } })} />
                          {productos.find((p) => p.key === k)?.label || k}
                        </label>
                      ))}
                      <select value="" style={{ fontSize: '13px', padding: '7px', marginTop: '3px', maxWidth: '100%' }}
                        onChange={(e) => e.target.value && setEditando({ ...ed, cantidades: { ...ed.cantidades, [e.target.value]: '' } })}>
                        <option value="">+ Agregar un producto</option>
                        {productos.filter((p) => !(p.key in ed.cantidades)).map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
                      </select>
                      <div style={{ display: 'flex', gap: '7px', marginTop: '10px' }}>
                        <button disabled={ocupado} style={chico('#166534')} onClick={() => simple('Guardando…', {
                          accion: 'editar', ventas: [ref(l)], cantidades: Object.fromEntries(Object.entries(ed.cantidades).map(([k, v]) => [k, Number(v) || 0])),
                        }, `${lugar(l)} quedó corregida. Todavía no se facturó.`)}>Guardar</button>
                        <button disabled={ocupado} style={chico('#6b7280')} onClick={() => setEditando(null)}>Cancelar</button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </section>
        );
      })}

      <div className="card" style={{ marginBottom: '14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
        <p style={{ margin: 0, fontSize: '13px', flex: '1 1 240px' }}>
          <strong>Facturación {automatico ? 'automática' : 'manual'}.</strong>{' '}
          {automatico
            ? 'A las 14 salen solas, menos las dudosas, que esperan tu OK.'
            : 'Ninguna sale hasta que la apruebes acá.'}{' '}La de La Gallega sale sola siempre.
        </p>
        <button disabled={ocupado} style={chico('#374151')} onClick={cambiarModo}>{automatico ? 'Volver a manual' : 'Pasar a automático'}</button>
      </div>

      {borradas.length > 0 && (
        <details className="card">
          <summary style={{ cursor: 'pointer', fontSize: '13.5px', fontWeight: 700 }}>Borradas en los últimos 30 días ({borradas.length})</summary>
          {borradas.map((b) => (
            <div key={b.id} style={{ display: 'flex', justifyContent: 'space-between', gap: '10px', alignItems: 'center', borderTop: '1px solid #f3f4f6', padding: '9px 0', fontSize: '13px' }}>
              <div><strong>{lugar(b)}</strong> · {ddmm(b.fecha)} · {b.detalle}{b.motivo && <div style={{ color: '#6b7280', fontSize: '12px' }}>{b.motivo}</div>}</div>
              <button disabled={ocupado} style={chico('#1d4ed8')} onClick={() => simple('Recuperando…', { accion: 'recuperar', id: b.id }, `${lugar(b)} volvió a la lista.`)}>Recuperar</button>
            </div>
          ))}
        </details>
      )}
    </div>
  );
}
