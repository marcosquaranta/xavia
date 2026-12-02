'use client';
import { useEffect, useRef, useState } from 'react';

// ── El asistente, en el panel ─────────────────────────────────────────────────────────
//
// Preguntas en castellano sobre los datos de la app. Lo que contesta sale de las mismas
// funciones que calculan las pantallas, no de la planilla ni de lo que el modelo crea
// recordar: ver lib/asistente/herramientas.ts.
//
// Va plegado. Abierto de entrada competiría con el trabajo del día, que es lo que el panel
// tiene que mostrar primero; pero plegado y con atajos arriba, el que lo quiere usar lo
// encuentra sin buscar.

interface Msg { rol: 'user' | 'assistant'; texto: string }

// Lo que el asistente propone hacer. Llega armado del servidor: la pantalla no calcula ni
// un numero de esto, solo lo muestra y lo devuelve tal cual al confirmar.
interface Propuesta {
  accion: string;
  args: Record<string, any>;
  titulo: string;
  detalles: string[];
  advertencias: string[];
  boton: string;
}

// Las dos primeras son acciones, a propósito: es lo único que nadie va a adivinar que se
// puede pedir. Las de abajo son las preguntas de siempre.
const SUGERENCIAS_ADMIN = [
  'Hacele una NC a La Gallega por 2 rúculas en la última factura',
  'Le cobré 975.000 a Poly en Caja MQ, asignalo a las últimas 3 facturas',
  'Cargame 85.000 de flete de hoy, pagado con Macro',
  '¿Cuánto nos debe cada cliente?',
  '¿Qué falta para cerrar el mes?',
  '¿Qué cuenta no cierra contra el banco?',
  '¿Cuánto dio el resultado del mes pasado?',
  '¿Qué insumo se consumió más que el mes pasado?',
  '¿Cuánto le debemos a proveedores?',
  '¿Cómo viene el precio de los cubos?',
];
const SUGERENCIAS_OPERACION = [
  '¿Qué tareas hay hoy?',
  '¿Cuántas planchas sembramos hoy y de qué?',
  '¿Qué lotes de rúcula hay en F2?',
  '¿Cuánto lugar libre hay en la nave 2?',
  '¿Cuánto cosechamos esta semana?',
  '¿Dónde se nos está yendo más planta por descarte?',
  '¿Cuántos cubos quedan en stock?',
];

export default function AsistenteChat({ esAdmin, nombre }: { esAdmin: boolean; nombre: string }) {
  const [abierto, setAbierto] = useState(false);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [texto, setTexto] = useState('');
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // ── Lo que el asistente quiere hacer ──────────────────────────────────────
  //
  // Una sola propuesta a la vez, y la última pisa a la anterior. Dos tarjetas abiertas
  // en un chat es la forma más rápida de confirmar la que no era.
  const [propuesta, setPropuesta] = useState<Propuesta | null>(null);
  const [haciendo, setHaciendo] = useState(false);
  const [hecho, setHecho] = useState<string | null>(null);
  const finRef = useRef<HTMLDivElement>(null);

  useEffect(() => { finRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }); }, [msgs, cargando]);

  async function preguntar(pregunta: string) {
    const q = pregunta.trim();
    if (!q || cargando) return;
    const nuevos: Msg[] = [...msgs, { rol: 'user', texto: q }];
    setMsgs(nuevos); setTexto(''); setError(null); setCargando(true);
    // Una pregunta nueva deja sin efecto la propuesta anterior: contestar otra cosa es
    // cambiar de tema, y la tarjeta vieja quedaría ahí para confirmarse por error.
    setPropuesta(null); setHecho(null);
    try {
      const r = await fetch('/api/asistente', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mensajes: nuevos }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j?.error || `HTTP ${r.status}`);
      setMsgs([...nuevos, { rol: 'assistant', texto: String(j.texto || '').trim() || (j.propuesta ? 'Mirá si es esto:' : 'No encontré nada para contestar eso.') }]);
      if (j.propuesta) setPropuesta(j.propuesta as Propuesta);
    } catch (e: any) {
      setError(e?.message || 'No se pudo consultar.');
    } finally {
      setCargando(false);
    }
  }

  // La huella de lo que se está mirando. El servidor vuelve a armar la propuesta y la
  // compara contra esto: si cambió algo en el medio, no ejecuta y lo dice.
  const huellaDe = (p: Propuesta) => [p.accion, p.titulo, ...p.detalles].join('|');

  async function confirmar(p: Propuesta) {
    if (haciendo) return;
    setHaciendo(true); setError(null);
    try {
      const r = await fetch('/api/asistente/ejecutar', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accion: p.accion, args: p.args, huella: huellaDe(p) }),
      });
      const j = await r.json().catch(() => ({}));
      if (r.status === 409 && j?.propuesta) {
        // Cambió algo: se muestra lo que queda ahora y se vuelve a pedir el sí.
        setPropuesta(j.propuesta as Propuesta);
        setError(j?.error || 'Cambió algo desde que te lo mostré.');
        return;
      }
      if (!r.ok) throw new Error(j?.error || `HTTP ${r.status}`);
      setPropuesta(null);
      setHecho(String(j.mensaje || 'Listo.'));
      setMsgs((prev) => [...prev, { rol: 'assistant', texto: `✓ ${String(j.mensaje || 'Listo.')}` }]);
    } catch (e: any) {
      setError(e?.message || 'No se pudo hacer.');
    } finally {
      setHaciendo(false);
    }
  }

  const sugerencias = esAdmin ? SUGERENCIAS_ADMIN : SUGERENCIAS_OPERACION;

  return (
    <div className="card" style={{
      marginBottom: '14px', padding: abierto ? '14px 16px' : '12px 15px',
      // Mientras está plegado se destaca: era una línea gris igual a las demás y, desde
      // que además de contestar puede preparar una factura o una nota de crédito, nadie
      // iba a descubrirlo solo. Abierto vuelve a ser una tarjeta normal, porque ahí lo que
      // tiene que destacarse es la conversación.
      ...(abierto ? {} : { border: '2px solid #166534', background: '#f0fdf4' }),
    }}>
      <div
        onClick={() => setAbierto((v) => !v)}
        style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', flexWrap: 'wrap' }}
      >
        <span style={{ fontSize: '20px', lineHeight: 1 }}>💬</span>
        <div style={{ flex: 1, minWidth: '220px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '7px', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '15px', fontWeight: 800, color: abierto ? '#111827' : '#14532d' }}>
              Pedile a la app
            </span>
            {esAdmin && !abierto && (
              <span style={{ fontSize: '10.5px', fontWeight: 800, color: 'white', background: '#166534', borderRadius: '10px', padding: '2px 8px', letterSpacing: '0.02em' }}>
                NUEVO
              </span>
            )}
          </div>
          <div style={{ fontSize: '12.5px', color: abierto ? '#9ca3af' : '#15803d', marginTop: '2px', lineHeight: 1.45 }}>
            {esAdmin
              ? 'Preguntále cualquier dato — y pedile que registre un cobro, que haga una nota de crédito, que facture una venta o que cargue un gasto.'
              : 'tareas, siembra, lotes, cosechas, descarte y stock'}
          </div>
        </div>
        <span style={{
          fontSize: '12px', fontWeight: 700, whiteSpace: 'nowrap',
          color: abierto ? '#9ca3af' : 'white',
          background: abierto ? 'transparent' : '#166534',
          borderRadius: '7px', padding: abierto ? 0 : '7px 13px',
        }}>
          {abierto ? 'cerrar' : 'Abrir'}
        </span>
      </div>

      {abierto && (
        <div style={{ marginTop: '10px' }}>
          {msgs.length === 0 && (
            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '10px' }}>
              {sugerencias.map((s) => (
                <button key={s} type="button" onClick={() => preguntar(s)} disabled={cargando}
                  style={{
                    fontSize: '11.5px', padding: '5px 10px', borderRadius: '14px', cursor: 'pointer',
                    border: '1px solid #e5e7eb', background: '#fafaf9', color: '#374151',
                  }}>
                  {s}
                </button>
              ))}
            </div>
          )}

          {msgs.length > 0 && (
            <div style={{ maxHeight: '340px', overflowY: 'auto', marginBottom: '9px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {msgs.map((m, i) => (
                <div key={i} style={{ display: 'flex', justifyContent: m.rol === 'user' ? 'flex-end' : 'flex-start' }}>
                  <div style={{
                    maxWidth: '86%', fontSize: '13px', lineHeight: 1.5, whiteSpace: 'pre-wrap',
                    padding: '7px 11px', borderRadius: '10px',
                    background: m.rol === 'user' ? '#eff6ff' : '#f8fafc',
                    border: `1px solid ${m.rol === 'user' ? '#bfdbfe' : '#eef2f7'}`,
                    color: '#111827',
                  }}>
                    {m.texto}
                  </div>
                </div>
              ))}
              {cargando && <p style={{ margin: 0, fontSize: '12px', color: '#9ca3af' }}>Buscando el dato…</p>}

              {/* ── La tarjeta ───────────────────────────────────────────────────
                  Esto es lo único que puede escribir, y escribe recién cuando alguien
                  aprieta. Un "sí" escrito en el chat no alcanza: en un chat el sí puede
                  estar contestando otra cosa, y en un mes nadie puede reconstruir a qué se
                  le dijo que sí. El botón con los datos a la vista, sí. */}
              {propuesta && (
                <div style={{ border: '2px solid #b45309', background: '#fffbeb', borderRadius: '10px', padding: '11px 13px' }}>
                  <div style={{ fontSize: '13px', fontWeight: 800, color: '#92400e', marginBottom: '6px' }}>
                    {propuesta.titulo}
                  </div>
                  <ul style={{ margin: '0 0 8px', paddingLeft: '17px', fontSize: '12.5px', color: '#78350f', lineHeight: 1.65 }}>
                    {propuesta.detalles.map((d, i) => <li key={i}>{d}</li>)}
                  </ul>
                  {propuesta.advertencias.length > 0 && (
                    <div style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: '7px', padding: '7px 9px', marginBottom: '9px' }}>
                      {propuesta.advertencias.map((a, i) => (
                        <div key={i} style={{ fontSize: '12px', color: '#b91c1c', fontWeight: i === 0 ? 700 : 400, lineHeight: 1.5 }}>{a}</div>
                      ))}
                    </div>
                  )}
                  <div style={{ display: 'flex', gap: '7px', flexWrap: 'wrap' }}>
                    <button type="button" onClick={() => confirmar(propuesta)} disabled={haciendo}
                      style={{ background: haciendo ? '#d1d5db' : '#b91c1c', color: 'white', border: 'none', borderRadius: '7px', padding: '9px 15px', fontSize: '13px', fontWeight: 800, cursor: haciendo ? 'default' : 'pointer' }}>
                      {haciendo ? 'Haciendo…' : propuesta.boton}
                    </button>
                    <button type="button" onClick={() => setPropuesta(null)} disabled={haciendo}
                      style={{ background: 'white', border: '1px solid #e5e7eb', borderRadius: '7px', padding: '9px 15px', fontSize: '13px', fontWeight: 600, color: '#6b7280', cursor: 'pointer' }}>
                      Cancelar
                    </button>
                  </div>
                </div>
              )}

              {hecho && (
                <div style={{ border: '1px solid #bbf7d0', background: '#f0fdf4', borderRadius: '10px', padding: '9px 12px', fontSize: '12.5px', color: '#166534', fontWeight: 600 }}>
                  ✓ {hecho}
                </div>
              )}

              <div ref={finRef} />
            </div>
          )}

          <form onSubmit={(e) => { e.preventDefault(); preguntar(texto); }} style={{ display: 'flex', gap: '7px' }}>
            <input
              value={texto} onChange={(e) => setTexto(e.target.value)} disabled={cargando}
              placeholder={esAdmin ? 'Ej: ¿cuánto nos debe Heroica?' : 'Ej: ¿qué siembro hoy?'}
              style={{ flex: 1, fontSize: '13px', padding: '8px 11px', border: '1px solid #e5e7eb', borderRadius: '7px' }}
            />
            <button type="submit" className="btn" disabled={cargando || !texto.trim()} style={{ fontSize: '12.5px' }}>
              {cargando ? '…' : 'Preguntar'}
            </button>
            {msgs.length > 0 && (
              <button type="button" onClick={() => { setMsgs([]); setError(null); }} disabled={cargando}
                className="btn secondary" style={{ fontSize: '12.5px' }}>
                Limpiar
              </button>
            )}
          </form>

          {error && <p style={{ margin: '7px 0 0', fontSize: '12px', color: '#dc2626' }}>{error}</p>}

          <p style={{ margin: '8px 0 0', fontSize: '10.5px', color: '#9ca3af', lineHeight: 1.5 }}>
            Contesta leyendo los mismos cálculos que las pantallas, así que los números coinciden. Si un dato no está
            cargado te lo dice, en vez de darte un cero.{esAdmin ? <> <strong>Puede preparar un cobro, una nota de crédito, una factura, un gasto o el borrado de un lote</strong>,
            pero no hace nada solo: te muestra qué va a hacer y pasa recién cuando apretás el botón.</> : <> <strong>No carga ni corrige nada</strong>: para eso están las pantallas.</>}
            {!esAdmin && ' La información de plata (resultados, deudas, sueldos, precios) es solo para administración.'}
          </p>
        </div>
      )}
    </div>
  );
}
