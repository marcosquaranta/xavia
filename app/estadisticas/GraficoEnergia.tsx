'use client';
import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { periodoComparable, type PuntoEnergia, type DesvioGastos } from '@/lib/consumoEnergia';

// ── El gráfico de consumo eléctrico ──────────────────────────────────────────────────
//
// Ver lib/consumoEnergia.ts para las decisiones de fondo. Acá van las de la pantalla.
//
// Un solo gráfico con tres lecturas y no tres gráficos: las tres contestan la misma
// pregunta —si el consumo que subió está justificado— y separadas hay que ir y volver
// entre ellas para contestarla. Juntas se ve de una que el kWh sube y el kWh por planta
// no, o que sube por los dos lados, que es el caso que importa.

const $ = (n: number) => '$' + Math.round(n).toLocaleString('es-AR');
const n0 = (n: number) => Math.round(n).toLocaleString('es-AR');

interface Props {
  serie: PuntoEnergia[];
  desvios: DesvioGastos[];
  diasSinCargar: number | null;
  esAdmin: boolean;
}

export default function GraficoEnergia({ serie, desvios, diasSinCargar, esAdmin }: Props) {
  const router = useRouter();
  const [abierto, setAbierto] = useState(false);
  const [editando, setEditando] = useState<string | null>(null);
  const [desde, setDesde] = useState('');
  const [hasta, setHasta] = useState('');
  const [kwh, setKwh] = useState('');
  const [importe, setImporte] = useState('');
  const [nota, setNota] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null);

  async function enviar(payload: any) {
    setGuardando(true); setMsg(null);
    try {
      const r = await fetch('/api/energia', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j?.error || 'No se pudo guardar.');
      setMsg({ ok: true, texto: payload.accion === 'precargar_historico' ? `✓ ${j.cargados} períodos cargados.` : '✓ Guardado.' });
      setAbierto(false); setEditando(null);
      setDesde(''); setHasta(''); setKwh(''); setImporte(''); setNota('');
      router.refresh();
    } catch (e: any) {
      setMsg({ ok: false, texto: e?.message || 'No se pudo guardar.' });
    } finally { setGuardando(false); }
  }

  function abrirEdicion(p: PuntoEnergia) {
    setEditando(p.id); setAbierto(true); setMsg(null);
    setDesde(p.desde); setHasta(p.hasta);
    setKwh(String(p.kwh));
    setImporte(p.importe === null ? '' : String(p.importe));
    setNota(p.nota);
  }

  // ── El dibujo ─────────────────────────────────────────────────────────────────────
  //
  // Tres escalas distintas en un mismo cuadro: kWh en barras contra el eje izquierdo, y
  // las dos líneas normalizadas cada una contra su propio máximo. Las líneas no comparten
  // número con las barras y no tendría sentido forzarlas al mismo eje — lo que se lee de
  // ellas es la FORMA, si suben o bajan, y los valores están en la tabla de abajo.
  const g = useMemo(() => {
    if (!serie.length) return null;
    const W = 760, H = 330, L = 58, R = 742, T = 22, B = 252;
    const n = serie.length;
    const topeKwh = Math.max(...serie.map((p) => p.kwh), 1);
    const tarifas = serie.map((p) => p.pesoPorKwh).filter((v): v is number => v !== null);
    const ratios = serie.map((p) => p.kwhPor1000).filter((v): v is number => v !== null);
    const topeTarifa = tarifas.length ? Math.max(...tarifas) : 0;
    const topeRatio = ratios.length ? Math.max(...ratios) : 0;

    const ancho = (R - L) / n;
    const cx = (i: number) => L + ancho * i + ancho / 2;
    const yKwh = (v: number) => B - (v / topeKwh) * (B - T);
    const yNorm = (v: number, tope: number) => B - (tope > 0 ? (v / tope) : 0) * (B - T) * 0.88;

    // Los huecos son el punto: una serie con faltantes se corta y vuelve a empezar, no se
    // interpola. Interpolar dibujaría una tarifa que nadie pagó.
    const tramos = (sel: (p: PuntoEnergia) => number | null, tope: number) => {
      const out: string[] = [];
      let actual: string[] = [];
      serie.forEach((p, i) => {
        const v = sel(p);
        if (v === null) { if (actual.length > 1) out.push(actual.join(' ')); actual = []; return; }
        actual.push(`${actual.length === 0 ? 'M' : 'L'} ${cx(i)} ${yNorm(v, tope)}`);
      });
      if (actual.length > 1) out.push(actual.join(' '));
      return out;
    };

    return {
      W, H, L, R, T, B, n, ancho, cx, yKwh, yNorm, topeKwh, topeTarifa, topeRatio,
      tramosTarifa: tramos((p) => p.pesoPorKwh, topeTarifa),
      tramosRatio: tramos((p) => p.kwhPor1000, topeRatio),
      puntosTarifa: serie.map((p, i) => (p.pesoPorKwh === null ? null : [cx(i), yNorm(p.pesoPorKwh, topeTarifa)] as const)),
      puntosRatio: serie.map((p, i) => (p.kwhPor1000 === null ? null : [cx(i), yNorm(p.kwhPor1000, topeRatio)] as const)),
    };
  }, [serie]);

  const ultimo = serie.length ? serie[serie.length - 1] : null;
  const aConfirmar = serie.filter((p) => /confirmar/i.test(p.nota));
  // Períodos que no duran lo que dura una boleta normal. Su barra no se puede comparar
  // con las de al lado, y es justo lo que uno hace mirando un gráfico de barras.
  const raros = serie.filter((p) => !periodoComparable(p.dias));

  return (
    <div className="card" style={{ margin: 0 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px', flexWrap: 'wrap' }}>
        <div>
          <p className="card-title" style={{ margin: '0 0 2px' }}>Consumo eléctrico</p>
          <p className="card-sub" style={{ margin: 0 }}>
            Por bimestre, como viene la boleta · barras en kWh, línea llena la tarifa ($/kWh),
            línea punteada los kWh por cada 1.000 plantas cosechadas
          </p>
        </div>
        {esAdmin && (
          <button type="button" className="btn secondary" style={{ fontSize: '12px', whiteSpace: 'nowrap' }}
            onClick={() => { setAbierto((v) => !v); setEditando(null); setMsg(null); }}>
            {abierto ? 'Cerrar' : '+ Cargar boleta'}
          </button>
        )}
      </div>

      {/* ── Avisos ─────────────────────────────────────────────────────────────────── */}
      {diasSinCargar !== null && (
        <p style={{ margin: '10px 0 0', fontSize: '12px', padding: '7px 11px', borderRadius: '6px', background: '#fffbeb', border: '1px solid #fde68a', color: '#92400e' }}>
          Hace <strong>{diasSinCargar} días</strong> que terminó el último período cargado. La boleta es bimestral:
          probablemente haya una sin cargar.
        </p>
      )}
      {aConfirmar.length > 0 && (
        <p style={{ margin: '8px 0 0', fontSize: '12px', padding: '7px 11px', borderRadius: '6px', background: '#fff7ed', border: '1px solid #fed7aa', color: '#9a3412' }}>
          <strong>A confirmar contra la boleta:</strong> {aConfirmar.map((p) => p.label).join(' · ')}.
          Esos períodos se cargaron de una planilla, no de la boleta. Hasta que se chequeen, el gráfico
          puede estar torcido justo en ese tramo.
        </p>
      )}
      {raros.length > 0 && (
        <p style={{ margin: '8px 0 0', fontSize: '12px', padding: '7px 11px', borderRadius: '6px', background: '#fffbeb', border: '1px solid #fde68a', color: '#92400e' }}>
          <strong>Ojo con {raros.length === 1 ? 'la barra' : 'las barras'} de{' '}
          {raros.map((p) => `${p.label} (${p.dias} días)`).join(' · ')}:</strong>{' '}
          una boleta normal son ~60. El alto de la barra es el consumo del período entero, no el ritmo, así
          que al lado de las otras se lee {raros.every((p) => p.dias > 60) ? 'más' : 'distinto'} de lo que fue.
          Para comparar, mirá la columna <strong>kWh/día</strong>.
        </p>
      )}
      {/* El control que reemplaza a separar la categoría del EERR. Avisa, no bloquea. */}
      {desvios.length > 0 && (
        <div style={{ margin: '8px 0 0', fontSize: '12px', padding: '7px 11px', borderRadius: '6px', background: '#fef2f2', border: '1px solid #fecaca', color: '#991b1b' }}>
          <strong>El importe cargado no coincide con Gastos:</strong>
          <ul style={{ margin: '4px 0 0', paddingLeft: '18px' }}>
            {desvios.map((d) => (
              <li key={d.periodo} style={{ margin: '2px 0' }}>
                {d.periodo}: acá {$(d.cargado)}, en Gastos {$(d.enGastos)} ({d.difPct > 0 ? '+' : ''}{d.difPct}%)
              </li>
            ))}
          </ul>
          <span style={{ display: 'block', marginTop: '4px', fontSize: '11px', color: '#b91c1c' }}>
            El cruce es contra la categoría energía y agua entera, que también tiene el agua y el gas: una
            diferencia chica es esperable. Una grande es que falta cargar algo de un lado.
          </span>
        </div>
      )}

      {msg && (
        <p style={{ margin: '8px 0 0', fontSize: '12px', padding: '7px 11px', borderRadius: '6px',
          background: msg.ok ? '#f0fdf4' : '#fef2f2', color: msg.ok ? '#166534' : '#b91c1c',
          border: `1px solid ${msg.ok ? '#bbf7d0' : '#fecaca'}` }}>{msg.texto}</p>
      )}

      {/* ── El formulario ──────────────────────────────────────────────────────────── */}
      {esAdmin && abierto && (
        <div style={{ margin: '10px 0 0', padding: '12px', border: '1px solid #e5e7eb', borderRadius: '8px', background: '#fafafa' }}>
          <p style={{ margin: '0 0 8px', fontSize: '12px', fontWeight: 700, color: '#374151' }}>
            {editando ? 'Editar el período' : 'Boleta nueva'}
          </p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '10px' }}>
            <div>
              <label style={{ fontSize: '10px' }}>Desde (fecha de la boleta)</label>
              <input type="date" value={desde} onChange={(e) => setDesde(e.target.value)} style={{ fontSize: '12px', padding: '5px 7px', width: '100%' }} />
            </div>
            <div>
              <label style={{ fontSize: '10px' }}>Hasta</label>
              <input type="date" value={hasta} onChange={(e) => setHasta(e.target.value)} style={{ fontSize: '12px', padding: '5px 7px', width: '100%' }} />
            </div>
            <div>
              <label style={{ fontSize: '10px' }}>kWh</label>
              <input type="number" min="0" value={kwh} onChange={(e) => setKwh(e.target.value)} placeholder="Ej: 8237" style={{ fontSize: '12px', padding: '5px 7px', width: '100%' }} />
            </div>
            <div>
              <label style={{ fontSize: '10px' }}>Importe $ (opcional)</label>
              <input type="number" min="0" value={importe} onChange={(e) => setImporte(e.target.value)} placeholder="Sin cargar" style={{ fontSize: '12px', padding: '5px 7px', width: '100%' }} />
            </div>
            <div>
              <label style={{ fontSize: '10px' }}>Nota</label>
              <input value={nota} onChange={(e) => setNota(e.target.value)} placeholder="opcional" style={{ fontSize: '12px', padding: '5px 7px', width: '100%' }} />
            </div>
          </div>
          <p style={{ margin: '8px 0 0', fontSize: '10.5px', color: '#9ca3af', lineHeight: 1.5 }}>
            Las fechas son las que dice la boleta, no "bimestre 4": el cruce con la cosecha se hace por fecha.
            Un período que se pise con otro ya cargado se rechaza — dos boletas superpuestas suman el mismo
            consumo dos veces y después no se encuentra nunca.
          </p>
          <div style={{ display: 'flex', gap: '8px', marginTop: '10px' }}>
            <button type="button" className="btn" style={{ fontSize: '12px' }} disabled={guardando}
              onClick={() => enviar({ id: editando || undefined, periodo_desde: desde, periodo_hasta: hasta, kwh, importe, nota })}>
              {guardando ? 'Guardando…' : editando ? 'Guardar cambios' : 'Cargar'}
            </button>
            {serie.length === 0 && (
              <button type="button" className="btn secondary" style={{ fontSize: '12px' }} disabled={guardando}
                onClick={() => enviar({ accion: 'precargar_historico' })}>
                Precargar los 15 períodos de 2024-2026
              </button>
            )}
          </div>
        </div>
      )}

      {/* ── El gráfico ─────────────────────────────────────────────────────────────── */}
      {!g || !ultimo ? (
        <div style={{ background: '#fafafa', border: '1px solid #f3f4f6', borderRadius: '8px', padding: '36px', textAlign: 'center', color: '#9ca3af', fontSize: '13px', marginTop: '10px' }}>
          Todavía no hay boletas cargadas.{esAdmin ? ' Abrí "Cargar boleta" y precargá la serie histórica.' : ''}
        </div>
      ) : (
        <>
          <svg viewBox={`0 0 ${g.W} ${g.H}`} style={{ width: '100%', height: 'auto', marginTop: '12px' }}>
            {/* Referencias del eje de kWh */}
            {[0, 0.5, 1].map((f) => {
              const v = g.topeKwh * f;
              return (
                <g key={f}>
                  <line x1={g.L} y1={g.yKwh(v)} x2={g.R} y2={g.yKwh(v)} stroke="#f1f5f9" strokeWidth={1} />
                  <text x={g.L - 6} y={g.yKwh(v) + 4} textAnchor="end" fontSize={11} fill="#94a3b8">{n0(v)}</text>
                </g>
              );
            })}

            {serie.map((p, i) => {
              const x = g.L + g.ancho * i;
              const w = Math.max(6, g.ancho * 0.62);
              const xb = x + (g.ancho - w) / 2;
              const esUlt = i === serie.length - 1;
              return (
                <g key={p.id}>
                  <rect x={xb} y={g.yKwh(p.kwh)} width={w} height={Math.max(1, g.B - g.yKwh(p.kwh))}
                    fill={esUlt ? '#2563eb' : '#bfdbfe'} rx={2} />
                  {/* El importe va de etiqueta arriba de la barra y no de serie: es plata,
                      no tiene nada que ver con la escala de kWh, y como serie necesitaría
                      un cuarto eje para decir algo que se lee mejor escrito. */}
                  {p.importe !== null && (
                    <text x={xb + w / 2} y={g.yKwh(p.kwh) - 5} textAnchor="middle" fontSize={10} fill="#64748b">
                      {$(p.importe)}
                    </text>
                  )}
                  <text x={xb + w / 2} y={g.B + 15} textAnchor="middle" fontSize={10.5} fill="#64748b">{p.label}</text>
                  <text x={xb + w / 2} y={g.B + 28} textAnchor="middle" fontSize={10} fill={esUlt ? '#1d4ed8' : '#94a3b8'} fontWeight={esUlt ? 700 : 400}>
                    {n0(p.kwh)}
                  </text>
                </g>
              );
            })}

            {/* Tarifa: línea llena */}
            {g.tramosTarifa.map((d, i) => <path key={'t' + i} d={d} fill="none" stroke="#f59e0b" strokeWidth={2.4} />)}
            {g.puntosTarifa.map((p, i) => p && <circle key={'tc' + i} cx={p[0]} cy={p[1]} r={3.2} fill="#f59e0b" />)}

            {/* kWh por 1.000 plantas: línea punteada. Es la conclusión del gráfico. */}
            {g.tramosRatio.map((d, i) => <path key={'r' + i} d={d} fill="none" stroke="#059669" strokeWidth={2.4} strokeDasharray="6 4" />)}
            {g.puntosRatio.map((p, i) => p && <circle key={'rc' + i} cx={p[0]} cy={p[1]} r={3.2} fill="#059669" />)}

            <line x1={g.L} y1={g.B} x2={g.R} y2={g.B} stroke="#cbd5e1" strokeWidth={1} />

            {/* Leyenda */}
            <g transform={`translate(${g.L}, ${g.H - 18})`} fontSize={11}>
              <rect x={0} y={-8} width={11} height={11} fill="#2563eb" rx={2} />
              <text x={16} y={2} fill="#475569">kWh</text>
              <line x1={64} y1={-3} x2={86} y2={-3} stroke="#f59e0b" strokeWidth={2.4} />
              <text x={91} y={2} fill="#475569">
                $/kWh{g.topeTarifa > 0 ? ` (máx. ${$(g.topeTarifa)})` : ' — sin importes cargados'}
              </text>
              <line x1={300} y1={-3} x2={322} y2={-3} stroke="#059669" strokeWidth={2.4} strokeDasharray="6 4" />
              <text x={327} y={2} fill="#475569">
                kWh por 1.000 plantas{g.topeRatio > 0 ? ` (máx. ${g.topeRatio})` : ''}
              </text>
            </g>
          </svg>

          <p style={{ margin: '2px 0 10px', fontSize: '10.5px', color: '#9ca3af', lineHeight: 1.5 }}>
            Las dos líneas están en escalas propias —no comparten número con las barras—: lo que se lee de ellas
            es la forma, y los valores exactos están en la tabla. Un corte en una línea es que falta el dato,
            no que valga cero: sin importe no hay tarifa, y sin cosecha suficiente cargada del período no hay kWh
            por planta — los lotes de la app arrancan en marzo de 2026, así que la línea verde empieza ahí.
          </p>

          {/* ── La tabla ─────────────────────────────────────────────────────────────
              El gráfico muestra la tendencia; acá están los números para chequear contra
              la boleta, que es lo que uno hace cuando algo no cierra. */}
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid #e5e7eb' }}>
                  {['Período', 'Días', 'kWh', 'kWh/día', 'Importe', '$/kWh', 'Plantas', 'kWh/1.000 pl', ''].map((h, i) => (
                    <th key={h + i} style={{ padding: '5px 8px', textAlign: i === 0 ? 'left' : 'right', fontSize: '10px', color: '#6b7280', textTransform: 'uppercase' }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {[...serie].reverse().map((p) => (
                  <tr key={p.id} style={{ borderBottom: '1px solid #f8fafc' }}>
                    <td style={{ padding: '5px 8px', fontWeight: 600 }}>
                      {p.label}
                      {p.nota && <span style={{ marginLeft: '6px', fontSize: '10px', color: '#b45309', fontWeight: 400 }}>({p.nota})</span>}
                    </td>
                    <td style={{ padding: '5px 8px', textAlign: 'right', color: periodoComparable(p.dias) ? '#9ca3af' : '#b45309', fontWeight: periodoComparable(p.dias) ? 400 : 700 }}>{p.dias}</td>
                    <td style={{ padding: '5px 8px', textAlign: 'right', fontWeight: 700 }}>{n0(p.kwh)}</td>
                    <td style={{ padding: '5px 8px', textAlign: 'right', fontWeight: 700, color: '#1d4ed8' }}>{n0(p.kwhPorDia)}</td>
                    <td style={{ padding: '5px 8px', textAlign: 'right', color: p.importe === null ? '#cbd5e1' : '#374151' }}>
                      {p.importe === null ? '—' : $(p.importe)}
                    </td>
                    <td style={{ padding: '5px 8px', textAlign: 'right', color: p.pesoPorKwh === null ? '#cbd5e1' : '#b45309' }}>
                      {p.pesoPorKwh === null ? '—' : $(p.pesoPorKwh)}
                    </td>
                    <td style={{ padding: '5px 8px', textAlign: 'right', color: '#9ca3af' }}>{p.plantas > 0 ? n0(p.plantas) : '—'}</td>
                    <td style={{ padding: '5px 8px', textAlign: 'right', fontWeight: 700, color: p.kwhPor1000 === null ? '#cbd5e1' : '#047857' }}>
                      {p.kwhPor1000 === null ? '—' : p.kwhPor1000}
                    </td>
                    <td style={{ padding: '5px 8px', textAlign: 'right' }}>
                      {esAdmin && (
                        <button type="button" onClick={() => abrirEdicion(p)}
                          style={{ background: 'none', border: 'none', padding: 0, color: '#2563eb', cursor: 'pointer', fontSize: '11px' }}>
                          editar
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
