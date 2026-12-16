'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  LABEL_CULTIVO, OPCIONES_PREVISION, bloqueDe,
  type CultivoPrev, type LotePrevision, type Prevision, type RespuestaPrevision,
} from '@/lib/previsionCosecha';

const CULTIVOS: CultivoPrev[] = ['lechuga', 'rucula', 'albahaca'];
const DOW = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const fmt = (n: number) => Math.round(n).toLocaleString('es-AR');
function diaCorto(f: string): string {
  if (!f) return '—';
  const d = new Date(f + 'T12:00:00');
  return `${DOW[d.getDay()]} ${d.getDate()}/${d.getMonth() + 1}`;
}

export default function PrevisionManager({ prevision, lotes, usuario }: {
  prevision: Prevision; lotes: LotePrevision[]; usuario: string;
}) {
  const router = useRouter();
  const [guardando, setGuardando] = useState<string>('');
  const [error, setError] = useState<string | null>(null);

  async function responder(id_lote: string, respuesta: RespuestaPrevision) {
    setGuardando(id_lote); setError(null);
    try {
      const res = await fetch('/api/prevision/confirmar', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id_lote, respuesta }),
      });
      if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error || 'Error'); }
      router.refresh();
    } catch (e: any) { setError(e?.message || 'Error'); }
    finally { setGuardando(''); }
  }

  return (
    <>
      {error && <div className="alert-box error" style={{ marginBottom: '14px' }}>{error}</div>}

      {/* ── Las dos semanas ──────────────────────────────────────────────────────────
          Esta y la que viene, una al lado de la otra. Ver las dos juntas es el punto: el
          problema casi nunca es que falte producción en el total, es que la misma semana
          sobra en un bloque y falta en el otro, o que todo cae junto la semana siguiente. */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '14px', marginBottom: '18px' }}>
        {prevision.semanas.map((s) => (
          <div key={s.domingo} className="card" style={{ padding: 0, overflow: 'hidden' }}>
            <div style={{ background: s.esEstaSemana ? '#1f2937' : '#374151', color: '#fff', padding: '10px 14px' }}>
              <div style={{ fontSize: '15px', fontWeight: 600 }}>{s.esEstaSemana ? 'Esta semana' : 'La semana que viene'}</div>
              <div style={{ fontSize: '12px', color: '#9ca3af', marginTop: '2px' }}>
                {s.label}
                {s.lotesTotal > 0 && (
                  <> · {s.lotesConfirmados === s.lotesTotal
                    ? <span style={{ color: '#86efac' }}>confirmada</span>
                    : <span style={{ color: '#fcd34d' }}>falta confirmar {s.lotesTotal - s.lotesConfirmados} de {s.lotesTotal}</span>}</>
                )}
              </div>
            </div>
            {s.bloques.map((b) => {
              const algo = CULTIVOS.some((c) => b.cosecha[c] > 0 || b.venta[c] > 0);
              return (
                <div key={b.bloque} style={{ padding: '10px 14px', borderTop: '1px solid #e5e7eb' }}>
                  <div style={{ fontSize: '11px', letterSpacing: '.05em', textTransform: 'uppercase', color: '#6b7280', marginBottom: '6px' }}>
                    Bloque {b.bloque} · {diaCorto(b.desde)} a {diaCorto(b.hasta)}
                  </div>
                  {!algo ? (
                    <div style={{ fontSize: '13px', color: '#9ca3af' }}>Sin cosecha prevista y sin venta de referencia.</div>
                  ) : (
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
                      <tbody>
                        {CULTIVOS.filter((c) => b.cosecha[c] > 0 || b.venta[c] > 0).map((c) => {
                          const dif = b.cosecha[c] - b.venta[c];
                          const banda = Math.round(b.cosecha[c] * prevision.bandaPct / 100);
                          return (
                            <tr key={c}>
                              <td style={{ padding: '3px 0' }}>{LABEL_CULTIVO[c]}</td>
                              <td style={{ padding: '3px 0', textAlign: 'right', fontWeight: 600 }}>
                                {fmt(b.cosecha[c])}
                                {banda > 0 && <span style={{ color: '#9ca3af', fontWeight: 400 }}> ± {fmt(banda)}</span>}
                              </td>
                              <td style={{ padding: '3px 0', textAlign: 'right', color: '#6b7280' }}>vende {fmt(b.venta[c])}</td>
                              <td style={{ padding: '3px 0', textAlign: 'right', fontWeight: 600, width: '64px', color: dif < 0 ? '#b91c1c' : dif > 0 ? '#b45309' : '#059669' }}>
                                {dif > 0 ? '+' : ''}{fmt(dif)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>

      {/* ── Lo que confirma la persona ───────────────────────────────────────────────── */}
      <div className="card">
        <p className="card-title">Lote por lote: ¿cuántos días le faltan?</p>
        <p style={{ margin: '0 0 14px', fontSize: '12px', color: '#6b7280' }}>
          No hace falta poner cantidades ni fechas. Con los días que le faltan a cada lote, la app calcula
          cuántas unidades salen y en qué bloque caen. La fecha de la app sale de la fase 2 más los días
          reales que ese cultivo tarda en F2 — se equivoca por unos 5 días en lechuga y 3 en rúcula, que es
          justo lo que hace falta corregir.
        </p>

        {lotes.length === 0 && (
          <div style={{ fontSize: '13px', color: '#6b7280' }}>No hay lotes en fase 1 o 2 con cosecha estimada para las próximas tres semanas.</div>
        )}

        {lotes.map((l) => {
          const esperando = guardando === l.id_lote;
          return (
            <div key={l.id_lote} style={{
              borderTop: '1px solid #f3f4f6', padding: '12px 0',
              opacity: esperando ? 0.5 : 1,
              background: l.noSale ? '#f9fafb' : undefined,
            }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'baseline', marginBottom: '8px' }}>
                <strong style={{ fontSize: '14px' }}>{l.id_lote}</strong>
                <span style={{ fontSize: '12px', color: '#6b7280' }}>
                  {l.variedad} · {fmt(l.plantas)} plantas · {l.ubicacion}
                </span>
                {l.base === 'F1' && (
                  <span style={{ fontSize: '11px', background: '#fef3c7', color: '#92400e', padding: '2px 7px', borderRadius: '10px' }}>
                    todavía en F1 — la fecha es gruesa
                  </span>
                )}
                {l.atrasado && (
                  <span style={{ fontSize: '11px', background: '#fee2e2', color: '#991b1b', padding: '2px 7px', borderRadius: '10px' }}>
                    la app lo daba para {diaCorto(l.fechaApp)}
                  </span>
                )}
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '14px', alignItems: 'center' }}>
                <div style={{ fontSize: '12px', color: '#4b5563', minWidth: '150px' }}>
                  La app dice <strong>{diaCorto(l.fechaApp)}</strong>
                  <div style={{ color: '#9ca3af', fontSize: '11px' }}>
                    {l.noSale ? 'marcado como que no sale' : `${fmt(l.unidades)} unidades`}
                  </div>
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', flex: 1 }}>
                  {OPCIONES_PREVISION.map((o) => {
                    const activo = l.respuesta === o.valor;
                    const esNo = o.valor === 'no_sale';
                    return (
                      <button
                        key={o.valor}
                        type="button"
                        disabled={esperando}
                        onClick={() => responder(l.id_lote, o.valor)}
                        style={{
                          border: `1px solid ${activo ? (esNo ? '#991b1b' : '#166534') : '#d1d5db'}`,
                          background: activo ? (esNo ? '#991b1b' : '#166534') : '#fff',
                          color: activo ? '#fff' : (esNo ? '#991b1b' : '#374151'),
                          borderRadius: '7px', padding: '7px 12px', fontSize: '13px',
                          fontWeight: activo ? 600 : 400, cursor: esperando ? 'default' : 'pointer',
                          minHeight: '36px',
                        }}
                      >{o.label}</button>
                    );
                  })}
                </div>

                <div style={{ fontSize: '12px', minWidth: '130px', textAlign: 'right' }}>
                  {l.respuesta ? (
                    l.noSale
                      ? <span style={{ color: '#991b1b' }}>Fuera de la semana</span>
                      : <>
                          <strong>{diaCorto(l.fecha)}</strong>
                          <div style={{ color: '#9ca3af', fontSize: '11px' }}>
                            bloque {bloqueDe(l.fecha)} · lo marcó {l.confirmadoPor === usuario ? 'vos' : l.confirmadoPor.split('@')[0]}
                          </div>
                        </>
                  ) : <span style={{ color: '#d97706' }}>sin confirmar</span>}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <p style={{ margin: '14px 0 0', fontSize: '11px', color: '#6b7280' }}>
        El rendimiento usado es el medido sobre las cosechas de los últimos seis meses:
        {' '}{CULTIVOS.map((c) => `${LABEL_CULTIVO[c].toLowerCase()} ${prevision.rendimiento[c].toFixed(2)}`).join(' · ')} unidades por planta.
        La banda ± es el {prevision.bandaPct}% de lotes que llegan a fase 2 y se pierden enteros ahí.
        La venta de cada bloque es el promedio de las dos últimas semanas completas, con los kilos sueltos
        pasados a paquetes.
      </p>
    </>
  );
}
