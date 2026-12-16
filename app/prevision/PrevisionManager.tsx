'use client';
import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  LABEL_CULTIVO, OPCIONES_PREVISION, bloqueDe,
  type CultivoPrev, type LotePrevision, type Prevision, type RespuestaPrevision,
} from '@/lib/previsionCosecha';

// ── Esta pantalla se usa parado en la nave, con el celular en una mano ─────────────────
//
// Marcos, 16-dic-2026: "es para celu así que tiene que ser bien minimalista", "sacame
// párrafos de explicaciones", "es muy largo el listado". Todo lo que está acá sigue de eso:
//
//  · Los bloques arrancan cerrados. Lo que se viene a hacer es relevar, no leer números: los
//    totales son la consecuencia, y están a un toque.
//  · Se releva UNA nave por vez, en el orden en que se camina: por mesada, y dentro de la
//    mesada por fecha. Mirar las dos naves juntas no le sirve a nadie que esté caminando una.
//  · Un lote ya contestado se encoge a una línea. Después de la primera pasada la lista es
//    casi toda líneas de una altura, y lo que queda abierto es justo lo que falta contestar.
//    Ese es el verdadero recorte: la lista no se acorta escondiendo lotes, se acorta porque
//    lo contestado deja de ocupar lugar.
//  · Cero texto explicativo. Si un botón necesita un párrafo, el botón está mal.

const CULTIVOS: CultivoPrev[] = ['lechuga', 'rucula', 'albahaca'];
const DOW = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const fmt = (n: number) => Math.round(n).toLocaleString('es-AR');
function diaCorto(f: string): string {
  if (!f) return '—';
  const d = new Date(f + 'T12:00:00');
  return `${DOW[d.getDay()]} ${d.getDate()}/${d.getMonth() + 1}`;
}
// Etiquetas cortas para los botones: en un celular "10+ días" no entra seis veces en una
// fila, y parado en la mesada se lee igual.
const CORTO: Record<RespuestaPrevision, string> = {
  ya: 'Ya', d3: '3d', d5: '5d', d7: '7d', d10: '10d+', no_sale: 'No',
};
function naveDe(ubicacion: string): number {
  const m = /nave\s*(\d)/i.exec(ubicacion || '');
  return m ? Number(m[1]) : 0;
}
function mesadaDe(ubicacion: string): string {
  return String(ubicacion || '')
    .replace(/^\s*nave\s*\d\s*-\s*/i, '')
    .replace(/\s*\([^)]*\)\s*$/, '')
    .trim() || 'Sin ubicación';
}

export default function PrevisionManager({ prevision, lotes }: {
  prevision: Prevision; lotes: LotePrevision[];
}) {
  const router = useRouter();
  const [guardando, setGuardando] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [abierta, setAbierta] = useState('');       // qué semana está desplegada
  const [nave, setNave] = useState<number | null>(null);
  const [reabierto, setReabierto] = useState<Record<string, boolean>>({});

  const naves = useMemo(
    () => Array.from(new Set(lotes.map((l) => naveDe(l.ubicacion)))).filter((n) => n > 0).sort(),
    [lotes],
  );
  const visibles = useMemo(
    () => lotes
      .filter((l) => nave === null || naveDe(l.ubicacion) === nave)
      .sort((a, b) =>
        naveDe(a.ubicacion) - naveDe(b.ubicacion)
        || mesadaDe(a.ubicacion).localeCompare(mesadaDe(b.ubicacion))
        || a.fecha.localeCompare(b.fecha)),
    [lotes, nave],
  );
  // Agrupado por mesada, que es como se camina la nave.
  const grupos = useMemo(() => {
    const g: { mesada: string; nave: number; lotes: LotePrevision[] }[] = [];
    for (const l of visibles) {
      const mesada = mesadaDe(l.ubicacion);
      const ult = g[g.length - 1];
      if (ult && ult.mesada === mesada && ult.nave === naveDe(l.ubicacion)) ult.lotes.push(l);
      else g.push({ mesada, nave: naveDe(l.ubicacion), lotes: [l] });
    }
    return g;
  }, [visibles]);

  const faltan = lotes.filter((l) => !l.respuesta).length;

  async function responder(id_lote: string, respuesta: RespuestaPrevision) {
    setGuardando(id_lote); setError(null);
    try {
      const res = await fetch('/api/prevision/confirmar', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id_lote, respuesta }),
      });
      if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error || 'Error'); }
      setReabierto((r) => ({ ...r, [id_lote]: false }));
      router.refresh();
    } catch (e: any) { setError(e?.message || 'Error'); }
    finally { setGuardando(''); }
  }

  const chip = (activo: boolean, on: boolean) => ({
    border: `1px solid ${activo ? (on ? '#166534' : '#991b1b') : '#d1d5db'}`,
    background: activo ? (on ? '#166534' : '#991b1b') : '#fff',
    color: activo ? '#fff' : '#374151',
    // Seis botones tienen que entrar en una sola fila en el celular más angosto que hay.
    // En 320 px quedan 44 px para cada uno: por eso van sin padding lateral y con minWidth 0,
    // que es lo que deja que flex los achique en vez de desbordar la fila.
    borderRadius: '7px', padding: 0, height: '38px', minWidth: 0,
    fontSize: '13px', fontWeight: activo ? 700 : 500, cursor: 'pointer', flex: 1,
  });

  return (
    <>
      {error && <div className="alert-box error" style={{ marginBottom: '12px' }}>{error}</div>}

      {/* ── Semanas, cerradas ──────────────────────────────────────────────────────── */}
      {prevision.semanas.map((s) => {
        const open = abierta === s.domingo;
        const sinConf = s.lotesTotal - s.lotesConfirmados;
        return (
          <div key={s.domingo} style={{ border: '1px solid #e5e7eb', borderRadius: '10px', marginBottom: '8px', overflow: 'hidden', background: '#fff' }}>
            <button
              type="button"
              onClick={() => setAbierta(open ? '' : s.domingo)}
              style={{
                width: '100%', border: 0, background: s.esEstaSemana ? '#1f2937' : '#4b5563', color: '#fff',
                padding: '11px 14px', display: 'flex', alignItems: 'center', gap: '8px',
                cursor: 'pointer', textAlign: 'left',
              }}
            >
              <span style={{ fontSize: '14px', fontWeight: 600, flex: 1 }}>
                {s.esEstaSemana ? 'Esta semana' : 'Semana que viene'}
                <span style={{ color: '#9ca3af', fontWeight: 400 }}> · {s.label}</span>
              </span>
              {sinConf > 0 && <span style={{ fontSize: '11px', color: '#fcd34d' }}>faltan {sinConf}</span>}
              <span style={{ fontSize: '12px', color: '#9ca3af' }}>{open ? '▲' : '▼'}</span>
            </button>

            {open && s.bloques.map((b) => {
              const filas = CULTIVOS.filter((c) => b.cosecha[c] > 0 || b.venta[c] > 0);
              return (
                <div key={b.bloque} style={{ padding: '9px 14px', borderTop: '1px solid #f3f4f6' }}>
                  <div style={{ fontSize: '11px', color: '#6b7280', marginBottom: '4px' }}>
                    Bloque {b.bloque} · {diaCorto(b.desde)} a {diaCorto(b.hasta)}
                  </div>
                  {filas.length === 0 ? (
                    <div style={{ fontSize: '13px', color: '#9ca3af' }}>Sin cosecha ni venta.</div>
                  ) : (
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}><tbody>
                      {filas.map((c) => {
                        const dif = b.cosecha[c] - b.venta[c];
                        return (
                          <tr key={c}>
                            <td style={{ padding: '2px 0' }}>{LABEL_CULTIVO[c]}</td>
                            <td style={{ padding: '2px 0', textAlign: 'right', fontWeight: 600 }}>{fmt(b.cosecha[c])}</td>
                            <td style={{ padding: '2px 0', textAlign: 'right', color: '#9ca3af' }}>/ {fmt(b.venta[c])}</td>
                            <td style={{ padding: '2px 0', textAlign: 'right', width: '56px', fontWeight: 700, color: dif < 0 ? '#b91c1c' : dif > 0 ? '#b45309' : '#059669' }}>
                              {dif > 0 ? '+' : ''}{fmt(dif)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody></table>
                  )}
                </div>
              );
            })}
          </div>
        );
      })}

      {/* ── Selector de nave ───────────────────────────────────────────────────────── */}
      {naves.length > 1 && (
        <div style={{ display: 'flex', gap: '6px', margin: '14px 0 10px' }}>
          {[null, ...naves].map((n) => (
            <button
              key={String(n)}
              type="button"
              onClick={() => setNave(n)}
              style={{
                flex: 1, height: '38px', borderRadius: '8px', fontSize: '13px', cursor: 'pointer',
                border: `1px solid ${nave === n ? '#4d7c0f' : '#d1d5db'}`,
                background: nave === n ? '#4d7c0f' : '#fff',
                color: nave === n ? '#fff' : '#374151',
                fontWeight: nave === n ? 700 : 500,
              }}
            >{n === null ? 'Todas' : `Nave ${n}`}</button>
          ))}
        </div>
      )}

      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', margin: '0 0 6px' }}>
        <span style={{ fontSize: '13px', fontWeight: 600 }}>¿Cuántos días le faltan?</span>
        <span style={{ fontSize: '12px', color: faltan ? '#d97706' : '#059669' }}>
          {faltan ? `${faltan} sin contestar` : 'todo contestado'}
        </span>
      </div>

      {grupos.length === 0 && (
        <div style={{ fontSize: '13px', color: '#6b7280', padding: '10px 0' }}>Nada en fase 2 para los próximos días.</div>
      )}

      {grupos.map((g) => (
        <div key={g.nave + g.mesada} style={{ marginBottom: '10px' }}>
          <div style={{
            fontSize: '11px', textTransform: 'uppercase', letterSpacing: '.05em', color: '#6b7280',
            padding: '5px 0', borderBottom: '1px solid #e5e7eb',
          }}>
            {g.nave > 0 ? `N${g.nave} · ` : ''}{g.mesada}
          </div>

          {g.lotes.map((l) => {
            const esperando = guardando === l.id_lote;
            const cerrado = !!l.respuesta && !reabierto[l.id_lote];
            return (
              <div key={l.id_lote} style={{ borderBottom: '1px solid #f9fafb', padding: '7px 0', opacity: esperando ? 0.45 : 1 }}>
                <div
                  onClick={cerrado ? () => setReabierto((r) => ({ ...r, [l.id_lote]: true })) : undefined}
                  style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: cerrado ? 'pointer' : 'default' }}
                >
                  {cerrado && <span style={{ color: l.noSale ? '#991b1b' : '#166534', fontSize: '13px' }}>{l.noSale ? '✕' : '✓'}</span>}
                  <span style={{ fontSize: '14px', fontWeight: 600 }}>{l.id_lote}</span>
                  <span style={{ fontSize: '12px', color: '#9ca3af', flex: 1 }}>{fmt(l.plantas)}</span>
                  {cerrado ? (
                    <span style={{ fontSize: '12px', textAlign: 'right' }}>
                      {l.noSale
                        ? <span style={{ color: '#991b1b' }}>no sale</span>
                        : <>{diaCorto(l.fecha)} <span style={{ color: '#9ca3af' }}>· B{bloqueDe(l.fecha)} · {fmt(l.unidades)}</span></>}
                    </span>
                  ) : (
                    <span style={{ fontSize: '12px', color: l.atrasado ? '#b91c1c' : '#4b5563', textAlign: 'right' }}>
                      {diaCorto(l.fechaApp)} <span style={{ color: '#9ca3af' }}>· {fmt(l.unidades)}</span>
                    </span>
                  )}
                </div>

                {!cerrado && (
                  <div style={{ display: 'flex', gap: '4px', marginTop: '6px' }}>
                    {OPCIONES_PREVISION.map((o) => (
                      <button
                        key={o.valor} type="button" disabled={esperando}
                        onClick={() => responder(l.id_lote, o.valor)}
                        style={chip(l.respuesta === o.valor, o.valor !== 'no_sale')}
                      >{CORTO[o.valor]}</button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ))}
    </>
  );
}
