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
//  · Los bloques arrancan cerrados. Lo que se viene a hacer es relevar, no leer números.
//  · Se releva UNA nave por vez, en el orden en que se camina: por mesada, y dentro de la
//    mesada por fecha.
//  · Un lote contestado SALE de la lista. "Cuando ya marqué a alguno 3 o 5d, ya no se
//    controla de nuevo": lo que queda a la vista es lo que falta, y nada más. Los
//    contestados quedan abajo, en una línea que se abre si hay que corregir alguno.
//  · Cero texto explicativo. Si un botón necesita un párrafo, el botón está mal.

const CULTIVOS: CultivoPrev[] = ['lechuga', 'rucula', 'albahaca'];
const DOW = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const fmt = (n: number) => Math.round(n).toLocaleString('es-AR');
function diaCorto(f: string): string {
  if (!f) return '—';
  const d = new Date(f + 'T12:00:00');
  return `${DOW[d.getDay()]} ${d.getDate()}/${d.getMonth() + 1}`;
}
// Etiquetas cortas: parado en la mesada se lee igual, y los cinco plazos entran en una fila
// aun en el celular más angosto. "Más adelante" va aparte, en su propia línea: no es un
// plazo más, es decir que todavía no se puede ver.
const CORTO: Record<RespuestaPrevision, string> = {
  ya: 'YA', d3: '3d', d5: '5d', d7: '7d', d10: '10d', no_sale: 'Más adelante',
};
const DIAS_OPC = OPCIONES_PREVISION.filter((o) => o.dias !== null);
const OPC_LEJOS = OPCIONES_PREVISION.find((o) => o.dias === null)!;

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
  const [abierta, setAbierta] = useState('');
  const [nave, setNave] = useState<number | null>(null);
  const [verHechos, setVerHechos] = useState(false);
  const [reabierto, setReabierto] = useState<Record<string, boolean>>({});

  const naves = useMemo(
    () => Array.from(new Set(lotes.map((l) => naveDe(l.ubicacion)))).filter((n) => n > 0).sort(),
    [lotes],
  );

  // Un lote vuelve a la lista si la fecha que alguien confirmó ya pasó y el lote sigue
  // activo. No es volver a controlarlo: es que lo que se dijo que iba a pasar no pasó, y ese
  // es justo el lote que después aparece como fantasma en la mesada.
  const vencido = (l: LotePrevision) => !!l.respuesta && !l.masAdelante && l.fecha < prevision.hoy;
  const pendiente = (l: LotePrevision) => !l.respuesta || vencido(l) || reabierto[l.id_lote];

  const porNave = useMemo(
    () => lotes
      .filter((l) => nave === null || naveDe(l.ubicacion) === nave)
      .sort((a, b) =>
        naveDe(a.ubicacion) - naveDe(b.ubicacion)
        || mesadaDe(a.ubicacion).localeCompare(mesadaDe(b.ubicacion))
        || a.fecha.localeCompare(b.fecha)),
    [lotes, nave],
  );
  const aContestar = porNave.filter(pendiente);
  const hechos = porNave.filter((l) => !pendiente(l));

  // Agrupado por mesada, que es como se camina la nave.
  const grupos = useMemo(() => {
    const g: { clave: string; mesada: string; nave: number; lotes: LotePrevision[] }[] = [];
    for (const l of aContestar) {
      const mesada = mesadaDe(l.ubicacion), n = naveDe(l.ubicacion);
      const ult = g[g.length - 1];
      if (ult && ult.mesada === mesada && ult.nave === n) ult.lotes.push(l);
      else g.push({ clave: `${n}|${mesada}`, mesada, nave: n, lotes: [l] });
    }
    return g;
  }, [aContestar]);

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

  const chip = (activo: boolean) => ({
    border: `1px solid ${activo ? '#166534' : '#d1d5db'}`,
    background: activo ? '#166534' : '#fff',
    color: activo ? '#fff' : '#374151',
    borderRadius: '7px', padding: 0, minWidth: 0, height: '38px',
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
                padding: '11px 14px', display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', textAlign: 'left',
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

      {/* ── Qué nave se releva ─────────────────────────────────────────────────────── */}
      {naves.length > 1 && (
        <div style={{ display: 'flex', gap: '6px', margin: '14px 0 12px' }}>
          {[null, ...naves].map((n) => (
            <button
              key={String(n)} type="button" onClick={() => setNave(n)}
              style={{
                flex: 1, height: '40px', borderRadius: '8px', fontSize: '13px', cursor: 'pointer',
                border: `1px solid ${nave === n ? '#4d7c0f' : '#d1d5db'}`,
                background: nave === n ? '#4d7c0f' : '#fff',
                color: nave === n ? '#fff' : '#374151', fontWeight: nave === n ? 700 : 500,
              }}
            >{n === null ? 'Todas' : `Nave ${n}`}</button>
          ))}
        </div>
      )}

      {/* ── Lo que falta contestar ─────────────────────────────────────────────────── */}
      {grupos.length === 0 && (
        <div style={{ fontSize: '13px', color: '#059669', padding: '14px 0', fontWeight: 600 }}>
          Listo: no queda ningún lote por contestar.
        </div>
      )}

      {grupos.map((g) => (
        <div key={g.clave} style={{ marginBottom: '16px' }}>
          <div style={{
            display: 'flex', alignItems: 'center', gap: '8px',
            background: '#1f2937', color: '#fff', borderRadius: '7px',
            padding: '8px 11px', marginBottom: '2px',
          }}>
            {g.nave > 0 && (
              <span style={{
                background: '#4d7c0f', borderRadius: '4px', padding: '1px 6px',
                fontSize: '11px', fontWeight: 700, letterSpacing: '.03em',
              }}>N{g.nave}</span>
            )}
            <span style={{ fontSize: '13px', fontWeight: 700, flex: 1 }}>{g.mesada}</span>
            <span style={{ fontSize: '11px', color: '#9ca3af' }}>{g.lotes.length}</span>
          </div>

          {g.lotes.map((l) => {
            const esperando = guardando === l.id_lote;
            const vencio = vencido(l);
            return (
              <div key={l.id_lote} style={{ padding: '8px 2px 10px', borderBottom: '1px solid #f3f4f6', opacity: esperando ? 0.45 : 1 }}>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px' }}>
                  <span style={{ fontSize: '14px', fontWeight: 600 }}>{l.id_lote}</span>
                  <span style={{ fontSize: '12px', color: '#9ca3af', flex: 1 }}>{fmt(l.plantas)}</span>
                  <span style={{ fontSize: '12px', color: l.atrasado || vencio ? '#b91c1c' : '#4b5563', textAlign: 'right' }}>
                    {diaCorto(vencio ? l.fecha : l.fechaApp)} <span style={{ color: '#9ca3af' }}>· {fmt(l.unidades)}</span>
                  </span>
                </div>
                <div style={{ display: 'flex', gap: '4px', marginTop: '7px' }}>
                  {DIAS_OPC.map((o) => (
                    <button
                      key={o.valor} type="button" disabled={esperando}
                      onClick={() => responder(l.id_lote, o.valor)}
                      style={chip(l.respuesta === o.valor)}
                    >{CORTO[o.valor]}</button>
                  ))}
                </div>
                <button
                  type="button" disabled={esperando}
                  onClick={() => responder(l.id_lote, OPC_LEJOS.valor)}
                  style={{
                    width: '100%', marginTop: '4px', height: '34px', borderRadius: '7px',
                    fontSize: '12.5px', cursor: 'pointer',
                    border: `1px solid ${l.respuesta === OPC_LEJOS.valor ? '#166534' : '#e5e7eb'}`,
                    background: l.respuesta === OPC_LEJOS.valor ? '#166534' : '#fff',
                    color: l.respuesta === OPC_LEJOS.valor ? '#fff' : '#6b7280',
                    fontWeight: l.respuesta === OPC_LEJOS.valor ? 700 : 500,
                  }}
                >{CORTO.no_sale}</button>
              </div>
            );
          })}
        </div>
      ))}

      {/* ── Los ya contestados, fuera del camino ───────────────────────────────────── */}
      {hechos.length > 0 && (
        <div style={{ marginTop: '18px' }}>
          <button
            type="button" onClick={() => setVerHechos(!verHechos)}
            style={{
              width: '100%', border: '1px solid #e5e7eb', background: '#f9fafb', color: '#4b5563',
              borderRadius: '8px', padding: '10px 12px', fontSize: '13px', cursor: 'pointer', textAlign: 'left',
            }}
          >
            ✓ {hechos.length} ya contestados <span style={{ color: '#9ca3af' }}>{verHechos ? '▲' : '▼'}</span>
          </button>
          {verHechos && hechos.map((l) => (
            <div
              key={l.id_lote}
              onClick={() => setReabierto((r) => ({ ...r, [l.id_lote]: true }))}
              style={{ display: 'flex', alignItems: 'baseline', gap: '8px', padding: '9px 4px', borderBottom: '1px solid #f3f4f6', cursor: 'pointer' }}
            >
              <span style={{ fontSize: '13px', fontWeight: 600 }}>{l.id_lote}</span>
              <span style={{ fontSize: '11px', color: '#9ca3af', flex: 1 }}>{mesadaDe(l.ubicacion)}</span>
              <span style={{ fontSize: '12px', textAlign: 'right' }}>
                {l.masAdelante
                  ? <span style={{ color: '#6b7280' }}>más adelante</span>
                  : <>{diaCorto(l.fecha)} <span style={{ color: '#9ca3af' }}>· B{bloqueDe(l.fecha)} · {fmt(l.unidades)}</span></>}
              </span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
