'use client';

export interface SerieEvo {
  nombre: string;
  color: string;
  puntos: [number, number][]; // [bucketIndex, valor]
}

export default function GraficoEvolucion({ series, pesoSeries, labels, hoyIdx, unidad = 'd', yMin, yMax, unidadSecundaria = 'g', labelSecundaria = 'peso →' }: {
  series: SerieEvo[]; pesoSeries?: SerieEvo[]; labels: string[]; hoyIdx: number; unidad?: string;
  yMin?: number; yMax?: number; // eje Y fijo — si no vienen, se auto-escala al rango real de los datos
  unidadSecundaria?: string; labelSecundaria?: string; // eje derecho (pesoSeries) — por defecto gramos, pero sirve para cualquier otra magnitud (ej. °C)
}) {
  const todos = series.flatMap(s => s.puntos.map(p => p[1]));
  if (!todos.length) return (
    <div style={{ background: '#fafafa', border: '1px solid #f3f4f6', borderRadius: '8px', padding: '40px', textAlign: 'center', color: '#9ca3af', fontSize: '13px' }}>
      No hay cosechas registradas en este período.
    </div>
  );

  const todosPeso = (pesoSeries || []).flatMap(s => s.puntos.map(p => p[1]));
  const hayPeso = todosPeso.length > 0;
  // Eje ajustado al rango real de los datos (no siempre arrancando en 0) — así las
  // variaciones se ven mejor en vez de quedar todas apretadas arriba del gráfico. El paso
  // de redondeo se adapta a la magnitud (de a 10 para gramos, de a 1 para algo como °C
  // que se mueve en un rango mucho más chico) para no perder toda la resolución del eje.
  const pesoStep = hayPeso && Math.max(...todosPeso) < 50 ? 1 : 10;
  const minPeso = hayPeso ? Math.floor(Math.min(...todosPeso) * 0.9 / pesoStep) * pesoStep : 0;
  const maxPeso = hayPeso ? Math.max(Math.ceil(Math.max(...todosPeso) * 1.1 / pesoStep) * pesoStep, minPeso + pesoStep) : 0;

  const minV = yMin !== undefined ? yMin : Math.max(0, Math.floor(Math.min(...todos) * 0.9));
  const maxV = yMax !== undefined ? yMax : Math.max(Math.ceil(Math.max(...todos) * 1.1), minV + 10, 10);
  const n = labels.length;
  // ── Por qué los números son tan grandes acá adentro ────────────────────────────────
  //
  // El viewBox es de 700 de ancho y el gráfico se dibuja dentro de una tarjeta que en el
  // informe mide 380. Todo lo que está acá se achica a la mitad al mostrarse: un texto de
  // 10 llegaba a la pantalla como 5 y no se leía. Las medidas de este archivo son unidades
  // del viewBox, no píxeles — para que un número se lea, acá tiene que estar escrito
  // grande. (Marcos, 9-dic-2026: "no se ven nada en los gráficos".)
  const W = 700, H = 320, L = 66, R = hayPeso ? 620 : 656, T = 34, Bot = 248;
  const px = (i: number) => n <= 1 ? (L + R) / 2 : L + i * (R - L) / (n - 1);
  const py = (d: number) => Bot - ((d - minV) / (maxV - minV || 1)) * (Bot - T);
  const pyPeso = (g: number) => Bot - ((g - minPeso) / (maxPeso - minPeso || 1)) * (Bot - T);
  function pathLine(pts: [number, number][], y: (v: number) => number) {
    if (!pts.length) return '';
    return [...pts].sort((a, b) => a[0] - b[0]).map(([i, d], k) => `${k === 0 ? 'M' : 'L'} ${px(i)} ${y(d)}`).join(' ');
  }

  const yRefs = [minV, Math.round((minV + maxV) / 2), maxV];
  const yRefsPeso = hayPeso ? [minPeso, Math.round((minPeso + maxPeso) / 2), maxPeso] : [];
  // Para muchos labels (semanas) mostrar uno de cada N para no amontonar
  const stepLbl = n > 14 ? 2 : 1;

  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: 'auto' }}>
        {yRefs.map((v, i) => (
          <g key={i}>
            <line x1={L} x2={R} y1={py(v)} y2={py(v)} stroke="#f0f0f0" strokeWidth={1} />
            <text x={L - 8} y={py(v) + 6} textAnchor="end" fontSize={16} fill="#6b7280">{v}{unidad}</text>
          </g>
        ))}
        <line x1={L} x2={R} y1={Bot} y2={Bot} stroke="#e5e7eb" strokeWidth={1} />
        {labels.map((m, i) => (i % stepLbl === 0) && (
          <text key={i} x={px(i)} y={Bot + 24} textAnchor="middle" fontSize={16} fill="#4b5563">{m}</text>
        ))}
        {hoyIdx >= 0 && hoyIdx < n && (
          <>
            <line x1={px(hoyIdx)} x2={px(hoyIdx)} y1={T} y2={Bot} stroke="#bfdbfe" strokeWidth={1.5} strokeDasharray="3 2" />
            <text x={px(hoyIdx)} y={T - 10} textAnchor="middle" fontSize={14} fill="#3b82f6" fontWeight={600}>hoy</text>
          </>
        )}

        {/* Eje derecho (peso) */}
        {hayPeso && (
          <>
            {yRefsPeso.map((v, i) => (
              <text key={i} x={R + 7} y={pyPeso(v) + 5} textAnchor="start" fontSize={14} fill="#9ca3af">{v}{unidadSecundaria}</text>
            ))}
            <line x1={R} x2={R} y1={T} y2={Bot} stroke="#f3f4f6" strokeWidth={1} strokeDasharray="3 2" />
            <text x={W - 4} y={T - 10} textAnchor="end" fontSize={12} fill="#9ca3af" fontWeight={600}>{labelSecundaria}</text>
          </>
        )}

        {series.map((s) => {
          const pts = [...s.puntos].sort((a, b) => a[0] - b[0]);
          if (!pts.length) return null;
          return (
            <g key={s.nombre}>
              <path d={pathLine(pts, py)} fill="none" stroke={s.color} strokeWidth={3} />
              {pts.map(([i, d]) => (
                <g key={i}>
                  <circle cx={px(i)} cy={py(d)} r={5} fill={s.color} />
                  {/* El contorno blanco es para que el número se lea cuando pasa por encima
                      de la línea de otra serie. Con letra chica casi no hacía falta; con
                      letra grande, dos series que se cruzan se tapan el número. */}
                  <text x={px(i)} y={py(d) - 11} textAnchor="middle" fontSize={15} fill={s.color} fontWeight={800}
                    stroke="white" strokeWidth={3.5} paintOrder="stroke">{d}{unidad}</text>
                </g>
              ))}
            </g>
          );
        })}

        {/* Líneas de peso — punteadas, mismo color que el cultivo, eje derecho */}
        {(pesoSeries || []).map((s) => {
          const pts = [...s.puntos].sort((a, b) => a[0] - b[0]);
          if (!pts.length) return null;
          return (
            <g key={`peso-${s.nombre}`}>
              <path d={pathLine(pts, pyPeso)} fill="none" stroke={s.color} strokeWidth={2} strokeDasharray="5 4" opacity={0.85} />
              {pts.map(([i, g]) => (
                <circle key={i} cx={px(i)} cy={pyPeso(g)} r={3} fill="white" stroke={s.color} strokeWidth={1.5} />
              ))}
            </g>
          );
        })}
      </svg>

      {/* Leyenda */}
      <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap', justifyContent: 'center', marginTop: '10px', fontSize: '12px' }}>
        {series.map((s) => (
          <div key={s.nombre} style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <svg width={24} height={10} viewBox="0 0 24 10" style={{ width: 24, height: 10, flex: 'none' }}>
              <line x1={0} y1={5} x2={24} y2={5} stroke={s.color} strokeWidth={3} />
              <circle cx={12} cy={5} r={3.5} fill={s.color} />
            </svg>
            <span style={{ color: '#374151' }}>{s.nombre}</span>
          </div>
        ))}
        {(pesoSeries || []).filter(s => s.puntos.length > 0).map((s) => (
          <div key={`leyenda-peso-${s.nombre}`} style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <svg width={24} height={10} viewBox="0 0 24 10" style={{ width: 24, height: 10, flex: 'none' }}>
              <line x1={0} y1={5} x2={24} y2={5} stroke={s.color} strokeWidth={2} strokeDasharray="5 4" />
              <circle cx={12} cy={5} r={3} fill="white" stroke={s.color} strokeWidth={1.5} />
            </svg>
            <span style={{ color: '#374151' }}>{s.nombre} ({unidadSecundaria}, eje derecho)</span>
          </div>
        ))}
      </div>
    </div>
  );
}
