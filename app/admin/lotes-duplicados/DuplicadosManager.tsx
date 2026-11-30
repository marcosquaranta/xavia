'use client';
import { useCallback, useEffect, useState } from 'react';

interface Fila {
  fila: number; estado: string; fase: string; ubicacion: string;
  tubos: number; plantas: number; fecha_cosecha: string; fecha_ult_movimiento: string;
  propio: { fila: number; fecha: string; tipo: string; plantas: number; a: string } | null;
}
interface Plan {
  id_lote: string; idNuevo: string; situacion: string;
  renombrar: Fila | null; queda: Fila | null;
  todasLasFilas: Fila[];
  movimientosAMover: { fila: number; fecha: string; tipo: string; plantas: number }[];
  manual: boolean;
}

const fmtDia = (iso: string) => { const [, m, d] = String(iso || '').split('-'); return d ? `${d}/${m}` : '—'; };

export default function DuplicadosManager() {
  const [planes, setPlanes] = useState<Plan[] | null>(null);
  const [cargando, setCargando] = useState(true);
  const [aplicando, setAplicando] = useState(false);
  const [msg, setMsg] = useState<{ t: 'ok' | 'err'; s: string } | null>(null);

  const cargar = useCallback(async () => {
    setCargando(true); setMsg(null);
    try {
      const r = await fetch('/api/lotes/plan-duplicados', { cache: 'no-store' });
      const j = await r.json();
      if (!r.ok) throw new Error(j?.error || 'No se pudo leer el plan.');
      setPlanes(j.planes || []);
    } catch (e: any) {
      setMsg({ t: 'err', s: e?.message || 'No se pudo leer el plan.' });
    }
    setCargando(false);
  }, []);

  useEffect(() => { cargar(); }, [cargar]);

  const automaticos = (planes || []).filter((p) => !p.manual && p.renombrar);
  const manuales = (planes || []).filter((p) => p.manual || !p.renombrar);

  // ── Aplicar ────────────────────────────────────────────────────────────────────────
  //
  // Se manda lo que la pantalla MOSTRÓ. El servidor recalcula y, si no coincide, no escribe
  // nada: acá se está reescribiendo el número de un lote, y aplicar la mitad deja la
  // planilla peor que como estaba.
  async function aplicar() {
    if (!automaticos.length) return;
    const texto = `Se van a renombrar ${automaticos.length} filas de la planilla:\n\n`
      + automaticos.map((p) => `• ${p.id_lote} → ${p.idNuevo} (Lotes fila ${p.renombrar!.fila}`
        + `${p.movimientosAMover.length ? `, Movimientos fila ${p.movimientosAMover.map((m) => m.fila).join(', ')}` : ''})`).join('\n')
      + '\n\nEsto escribe en la planilla. ¿Confirmás?';
    if (!window.confirm(texto)) return;
    setAplicando(true); setMsg(null);
    try {
      const r = await fetch('/api/lotes/plan-duplicados', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          esperado: automaticos.map((p) => ({ id_lote: p.id_lote, idNuevo: p.idNuevo, fila: p.renombrar!.fila })),
        }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j?.error || 'No se pudo aplicar.');
      setMsg({
        t: 'ok',
        s: `✓ ${j.aplicados} lote(s) separados. ${j.lotesEscritos} fila(s) de Lotes y ${j.movimientosEscritos} de Movimientos.`
          + (j.avisoMovimientos ? `\n\n⚠ Los lotes se renombraron pero los movimientos no: ${j.avisoMovimientos}` : ''),
      });
      cargar();
    } catch (e: any) {
      setMsg({ t: 'err', s: e?.message || 'No se pudo aplicar.' });
    }
    setAplicando(false);
  }

  if (cargando) return <p style={{ fontSize: '13.5px', color: '#6b7280' }}>Leyendo la planilla…</p>;

  return (
    <>
      {msg && (
        <div className={`alert-box ${msg.t === 'ok' ? 'success' : 'error'}`} style={{ whiteSpace: 'pre-line', marginBottom: '14px' }}>
          {msg.s}
        </div>
      )}

      {planes && planes.length === 0 && (
        <div className="card">
          <p style={{ margin: 0, fontSize: '14px', color: '#166534', fontWeight: 600 }}>
            ✓ No hay ningún lote con el número repetido.
          </p>
        </div>
      )}

      {automaticos.length > 0 && (
        <div className="card" style={{ marginBottom: '14px' }}>
          <p className="card-title">{automaticos.length} se pueden separar solos</p>
          <p className="card-sub">
            En cada uno, la fila que se renombra es la que <strong>nació después</strong>: la que el error duplicó.
            Se lleva su propio movimiento. Los trasplantes viejos quedan donde están.
          </p>

          <div style={{ overflowX: 'auto', marginTop: '10px' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12.5px', minWidth: '640px' }}>
              <thead>
                <tr style={{ background: '#f9fafb', color: '#6b7280' }}>
                  <th style={{ textAlign: 'left', padding: '6px 8px', fontWeight: 600 }}>Lote</th>
                  <th style={{ textAlign: 'left', padding: '6px 8px', fontWeight: 600 }}>Se renombra</th>
                  <th style={{ textAlign: 'left', padding: '6px 8px', fontWeight: 600 }}>Queda con el número</th>
                  <th style={{ textAlign: 'left', padding: '6px 8px', fontWeight: 600 }}>Nuevo número</th>
                </tr>
              </thead>
              <tbody>
                {automaticos.map((p) => (
                  <tr key={p.id_lote} style={{ borderTop: '1px solid #f3f4f6' }}>
                    <td style={{ padding: '8px', fontFamily: 'monospace', fontWeight: 700 }}>{p.id_lote}</td>
                    <td style={{ padding: '8px', color: '#374151' }}>
                      fila {p.renombrar!.fila} · <strong>{p.renombrar!.estado}</strong> · {p.renombrar!.plantas} pl · {p.renombrar!.tubos} tubos
                      <div style={{ fontSize: '11px', color: '#9ca3af' }}>
                        {p.renombrar!.ubicacion}
                        {p.renombrar!.propio && ` · ${p.renombrar!.propio.tipo} del ${fmtDia(p.renombrar!.propio.fecha)} (mov. fila ${p.renombrar!.propio.fila})`}
                      </div>
                    </td>
                    <td style={{ padding: '8px', color: '#374151' }}>
                      fila {p.queda!.fila} · <strong>{p.queda!.estado}</strong> · {p.queda!.plantas} pl · {p.queda!.tubos} tubos
                      <div style={{ fontSize: '11px', color: '#9ca3af' }}>{p.queda!.ubicacion}</div>
                    </td>
                    <td style={{ padding: '8px', fontFamily: 'monospace', fontWeight: 700, color: '#166534' }}>{p.idNuevo}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <button type="button" onClick={aplicar} disabled={aplicando}
            style={{
              marginTop: '14px', background: '#166534', color: 'white', border: 'none',
              borderRadius: '8px', padding: '12px 20px', fontSize: '14px', fontWeight: 800,
              cursor: aplicando ? 'wait' : 'pointer',
            }}>
            {aplicando ? 'Aplicando…' : `Separar ${automaticos.length} lote(s)`}
          </button>
          <p style={{ margin: '8px 0 0', fontSize: '11.5px', color: '#9ca3af', lineHeight: 1.5 }}>
            Antes de escribir, la app comprueba que cada celda diga lo que espera. Si una sola no coincide, no escribe
            ninguna: media corrección aplicada sería peor que ninguna.
          </p>
        </div>
      )}

      {manuales.length > 0 && (
        <div className="card">
          <p className="card-title">{manuales.length} hay que mirar a mano</p>
          <p className="card-sub">
            Acá la app no puede decidir cuál fila es cuál sin saber qué pasó en la mesada.
          </p>
          {manuales.map((p) => (
            <div key={p.id_lote} style={{ marginTop: '10px', paddingTop: '10px', borderTop: '1px solid #f3f4f6' }}>
              <p style={{ margin: '0 0 4px', fontFamily: 'monospace', fontWeight: 700 }}>{p.id_lote}</p>
              <p style={{ margin: '0 0 6px', fontSize: '12.5px', color: '#b45309' }}>{p.situacion}</p>
              <ul style={{ margin: 0, paddingLeft: '18px', fontSize: '12px', color: '#374151', lineHeight: 1.6 }}>
                {p.todasLasFilas.map((f) => (
                  <li key={f.fila}>
                    fila {f.fila} · {f.estado} · {f.fase} · {f.plantas} pl · {f.tubos} tubos · {f.ubicacion}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
