'use client';
import { useState } from 'react';
import type { AnalisisDiferencia, ExpedienteDiferencia } from '@/lib/analisisDiferencia';

// ── "Buscá vos la diferencia" ────────────────────────────────────────────────────────
//
// Acá había un instructivo de cinco pasos, siempre el mismo, que no mirabe los datos del
// mes. Marcos: «no me es claro... me gustaría que pudieses buscar vos con IA analizando toda
// la info y decirme qué puede ser».
//
// El problema del instructivo no era el orden de los pasos: era que le dejaba al lector todo
// el trabajo de cruzar los números, que es justamente el trabajo. "Revisá los movimientos
// entre cuentas" no es una pista. "El pase de $412.000 del 14/11 no tiene punta de entrada y
// el residuo es $411.800" sí lo es.
//
// Se dispara con un botón y no al abrir la pantalla: es una llamada al modelo de varios
// segundos. Y muestra las DOS cosas —lo que dice el modelo y el legajo de datos duros con el
// que lo dijo— porque una conclusión que no se puede verificar no sirve para cerrar un mes.

const fmt = (n: number) => (n < 0 ? '−' : '') + '$' + Math.abs(Math.round(n)).toLocaleString('es-AR');

const COLOR_CONFIANZA: Record<string, { fondo: string; borde: string; texto: string; label: string }> = {
  alta: { fondo: '#ecfdf5', borde: '#a7f3d0', texto: '#065f46', label: 'Lo demuestran los datos' },
  media: { fondo: '#fffbeb', borde: '#fde68a', texto: '#92400e', label: 'Encaja, puede ser casualidad' },
  baja: { fondo: '#f9fafb', borde: '#e5e7eb', texto: '#4b5563', label: 'Sospechoso habitual' },
};

const MOTIVO: Record<string, string> = {
  parecido: 'se parece al residuo (o a su mitad)',
  repetido: 'el mismo importe aparece más de una vez',
  sin_destino: 'transferencia sin cuenta de destino',
};

export default function BuscarDiferencia({ anio, mes }: { anio: number; mes: number }) {
  const [buscando, setBuscando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [analisis, setAnalisis] = useState<AnalisisDiferencia | null>(null);
  const [exp, setExp] = useState<ExpedienteDiferencia | null>(null);

  async function buscar() {
    setBuscando(true); setError(null);
    try {
      const r = await fetch('/api/eerr/diferencia', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ anio, mes }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setAnalisis(j.analisis || null);
      setExp(j.expediente || null);
    } catch (e: any) {
      setError(e?.message || 'No se pudo analizar');
    } finally { setBuscando(false); }
  }

  return (
    <div style={{ marginTop: '10px', borderTop: '1px solid #fde68a', paddingTop: '9px' }}>
      {!analisis && (
        <>
          <button onClick={buscar} disabled={buscando} className="btn" style={{ fontSize: '12px', fontWeight: 700 }}>
            {buscando ? 'Analizando el mes…' : 'Buscá la diferencia por mí'}
          </button>
          <p style={{ margin: '5px 0 0', fontSize: '10.5px', color: '#9ca3af', lineHeight: 1.45 }}>
            Mira las cuentas que no cierran con todos sus movimientos, los importes del mes parecidos a la diferencia,
            los repetidos y las transferencias sin destino, y dice qué puede ser. Tarda unos segundos.
          </p>
        </>
      )}
      {error && <p style={{ margin: '6px 0 0', fontSize: '11.5px', color: '#dc2626' }}>{error}</p>}

      {analisis && (
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' }}>
            <p style={{ margin: '0 0 6px', fontSize: '11.5px', fontWeight: 700, color: '#92400e' }}>
              Qué puede ser
            </p>
            <button onClick={buscar} disabled={buscando} className="btn secondary" style={{ fontSize: '10.5px', padding: '2px 7px' }}>
              {buscando ? 'Analizando…' : 'Volver a analizar'}
            </button>
          </div>

          {/* El error del modelo se dice, no se esconde: abajo igual está el legajo, que es
              casi todo lo valioso y se calcula sin IA. Lo que no puede pasar es que el
              bloque aparezca vacío y nadie sepa si falló o si no hay nada que decir. */}
          {analisis.error && (
            <p style={{ margin: '0 0 7px', fontSize: '11.5px', color: '#b45309', lineHeight: 1.5 }}>{analisis.error}</p>
          )}

          {analisis.veredicto && (
            <p style={{ margin: '0 0 9px', fontSize: '12.5px', color: '#1f2937', lineHeight: 1.55, fontWeight: 600 }}>
              {analisis.veredicto}
            </p>
          )}

          {analisis.hipotesis.map((h, i) => {
            const c = COLOR_CONFIANZA[h.confianza] || COLOR_CONFIANZA.baja;
            return (
              <div key={i} style={{ background: c.fondo, border: `1px solid ${c.borde}`, borderRadius: '7px', padding: '8px 10px', marginBottom: '6px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', alignItems: 'baseline' }}>
                  <span style={{ fontSize: '12.5px', fontWeight: 700, color: c.texto }}>{h.titulo}</span>
                  {h.monto !== 0 && (
                    <span style={{ fontSize: '12.5px', fontWeight: 800, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', color: c.texto }}>
                      {fmt(h.monto)}
                    </span>
                  )}
                </div>
                {h.porQue && (
                  <p style={{ margin: '3px 0 0', fontSize: '11.5px', color: '#374151', lineHeight: 1.5 }}>{h.porQue}</p>
                )}
                {h.comoVerificar && (
                  <p style={{ margin: '3px 0 0', fontSize: '11.5px', color: '#4b5563', lineHeight: 1.5 }}>
                    <strong>Para confirmarlo:</strong> {h.comoVerificar}
                  </p>
                )}
                <p style={{ margin: '3px 0 0', fontSize: '10px', color: '#9ca3af' }}>{c.label}</p>
              </div>
            );
          })}

          {!analisis.error && analisis.hipotesis.length === 0 && (
            <p style={{ margin: '0 0 7px', fontSize: '11.5px', color: '#4b5563', lineHeight: 1.5 }}>
              No encontró ninguna hipótesis que explique el número. El legajo de abajo es lo que se miró.
            </p>
          )}

          {/* ── El legajo ─────────────────────────────────────────────────────────────
              Los datos duros con los que se armó el análisis. Van siempre y van completos:
              una conclusión de un modelo que no se puede verificar contra nada no sirve
              para cerrar un mes. Además es lo que queda cuando el modelo falla. */}
          {exp && (
            <details style={{ marginTop: '8px' }}>
              <summary style={{ cursor: 'pointer', fontSize: '11px', fontWeight: 700, color: '#92400e' }}>
                Con qué datos lo dijo
              </summary>

              {exp.cuentasSinReal.length > 0 && (
                <p style={{ margin: '7px 0 0', fontSize: '11.5px', color: '#92400e', lineHeight: 1.5 }}>
                  <strong>{exp.cuentasSinReal.join(', ')}</strong> sin saldo del resumen cargado, y entre todas movieron{' '}
                  <strong>{fmt(exp.movimientoSinConfirmar)}</strong> sin confirmar.
                </p>
              )}

              {exp.cuentasQueNoCierran.length > 0 && (
                <div style={{ marginTop: '7px' }}>
                  <p style={{ margin: '0 0 3px', fontSize: '11px', fontWeight: 700, color: '#6b7280' }}>Cuentas que no cierran</p>
                  <ul style={{ margin: 0, paddingLeft: '17px' }}>
                    {exp.cuentasQueNoCierran.map((c) => (
                      <li key={c.medio} style={{ fontSize: '11.5px', color: '#374151', lineHeight: 1.5 }}>
                        <strong>{c.medio}</strong>: la app dice {fmt(c.calculado)}, el resumen {fmt(c.real)} —{' '}
                        <span style={{ color: '#991b1b', fontWeight: 700 }}>{fmt(c.diferencia)}</span>{' '}
                        <span style={{ color: '#9ca3af' }}>({c.movimientos.length} movimientos en el mes)</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {exp.internosSinDestino.length > 0 && (
                <div style={{ marginTop: '7px' }}>
                  <p style={{ margin: '0 0 3px', fontSize: '11px', fontWeight: 700, color: '#6b7280' }}>
                    Transferencias sin cuenta de destino
                  </p>
                  <ul style={{ margin: 0, paddingLeft: '17px' }}>
                    {exp.internosSinDestino.map((x, i) => (
                      <li key={i} style={{ fontSize: '11.5px', color: '#374151', lineHeight: 1.5 }}>
                        {x.fecha.slice(8, 10)}/{x.fecha.slice(5, 7)} · {x.cuenta} · {x.descripcion} — <strong>{fmt(x.monto)}</strong>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {exp.sospechosos.length > 0 && (
                <div style={{ marginTop: '7px' }}>
                  <p style={{ margin: '0 0 3px', fontSize: '11px', fontWeight: 700, color: '#6b7280' }}>
                    Importes del mes que llamaron la atención
                  </p>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '11px' }}>
                    <tbody>
                      {exp.sospechosos.map((x, i) => (
                        <tr key={i} style={{ borderTop: '1px solid #f3f4f6' }}>
                          <td style={{ padding: '2px 5px 2px 0', whiteSpace: 'nowrap', color: '#9ca3af' }}>
                            {x.fecha.slice(8, 10)}/{x.fecha.slice(5, 7)}
                          </td>
                          <td style={{ padding: '2px 5px 2px 0', whiteSpace: 'nowrap', color: '#6b7280' }}>{x.cuenta}</td>
                          <td style={{ padding: '2px 5px 2px 0', color: '#374151' }}>{x.descripcion}</td>
                          <td style={{ padding: '2px 5px 2px 0', textAlign: 'right', fontWeight: 700, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                            {fmt(x.monto)}
                          </td>
                          <td style={{ padding: '2px 0', color: '#9ca3af', fontSize: '10px' }}>{MOTIVO[x.motivo] || x.motivo}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <p style={{ margin: '4px 0 0', fontSize: '10px', color: '#9ca3af', lineHeight: 1.45 }}>
                    Son candidatos, no hallazgos: un importe repetido puede ser un alquiler pagado en dos partes.
                    Sirven para descartar, que es como se encuentra el que sí está.
                  </p>
                </div>
              )}
            </details>
          )}
        </div>
      )}
    </div>
  );
}
