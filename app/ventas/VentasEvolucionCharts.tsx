'use client';
import { useState } from 'react';
import {
  ResponsiveContainer, BarChart, Bar, Line, LineChart, XAxis, YAxis,
  CartesianGrid, Tooltip, Legend, LabelList,
} from 'recharts';
import type { PuntoArticulo, EvolucionClientes, PuntoPrecio, ResumenMesActual, ClientePrecioVolumen } from '@/lib/estadisticasVentas';
import { GR_PAQ_RUCULA, GR_PAQ_LECHUGA } from '@/lib/estadisticasVentas';
// Los kilos del cajon: es el dato que convierte cajones en paquetes, y el que nadie se
// acuerda de memoria. Sale de la misma constante que usa el calculo, no de un numero
// escrito a mano en el texto.
import { KG_POR_CAJON } from '@/lib/articulos';
import GraficoValorComercial from './GraficoValorComercial';
import EnsaladasMes from '@/components/EnsaladasMes';
import type { PuntoEnsaladas, TipoEnsalada } from '@/lib/ensaladas';

// Paleta categórica (orden fijo, validada — ver skill de dataviz). Los slots aqua/
// amarillo/magenta quedan bajo 3:1 de contraste sobre blanco, por eso cada gráfico
// con esos colores tiene su tabla de datos como respaldo (relief rule).
const CATEGORICOS = ['#2a78d6', '#1baf7a', '#eda100', '#008300', '#4a3aa7', '#e34948', '#e87ba4', '#eb6834'];
// El mismo producto que sale a granel en cajón, en el tono claro del color de su cultivo:
// se lee como "esto es rúcula igual, pero por el otro canal" en vez de como otra cosa.
// Los labels de esos tramos van en tinta oscura — blanco sobre estos tonos no se lee.
const CAJON_RUCULA = '#a8c9ef';
const CAJON_LECHUGA = '#a2dcc5';
const INK_SECUNDARIA = '#52514e';
const INK_MUTED = '#898781';
const GRID = '#e1e0d9';

const fmtMiles = (n: number) => n >= 1000 ? `${Math.round(n / 1000)}k` : String(Math.round(n));
const fmtEntero = (n: number) => Math.round(n).toLocaleString('es-AR');
const fmtMoneda = (n: number) => '$' + Math.round(n).toLocaleString('es-AR');

function TooltipCard({ active, payload, label, formatter }: any) {
  if (!active || !payload?.length) return null;
  return (
    <div style={{ background: 'white', border: '1px solid #e5e7eb', borderRadius: '8px', padding: '8px 12px', fontSize: '12px', boxShadow: '0 2px 8px rgba(0,0,0,0.08)' }}>
      <p style={{ margin: '0 0 4px', fontWeight: 700, color: '#111827' }}>{label}</p>
      {payload.filter((p: any) => p.value !== undefined).map((p: any, i: number) => (
        <div key={i} style={{ display: 'flex', justifyContent: 'space-between', gap: '14px', color: INK_SECUNDARIA }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
            <span style={{ width: '8px', height: '8px', borderRadius: '50%', background: p.color, display: 'inline-block' }} />
            {p.name}
          </span>
          <strong style={{ color: '#111827' }}>{formatter ? formatter(p.value) : p.value}</strong>
        </div>
      ))}
    </div>
  );
}

// El tramo de cajón mide paquete-equivalente (para poder apilarlo con los paquetes), pero
// nadie pide "mil doscientos paquetes-equivalentes": pide cajones. Así que en el tooltip va
// la altura de la barra Y los bultos, que es la unidad en la que se carga y se habla.
const CAJONES_DE: Record<string, string> = { ruculaCaj: 'ruculaCajones', lechugaCaj: 'lechugaCajones' };
function TooltipArticulo({ active, payload, label }: any) {
  if (!active || !payload?.length) return null;
  const filas = payload.filter((p: any) => p.value > 0 && !String(p.dataKey).startsWith('proy'));
  if (!filas.length) return null;
  const datum = filas[0]?.payload || {};
  return (
    <div style={{ background: 'white', border: '1px solid #e5e7eb', borderRadius: '8px', padding: '8px 12px', fontSize: '12px', boxShadow: '0 2px 8px rgba(0,0,0,0.08)' }}>
      <p style={{ margin: '0 0 4px', fontWeight: 700, color: '#111827' }}>{label}</p>
      {filas.map((p: any, i: number) => {
        const claveCaj = CAJONES_DE[String(p.dataKey)];
        const cajones = claveCaj ? Number(datum[claveCaj]) || 0 : 0;
        return (
          <div key={i} style={{ display: 'flex', justifyContent: 'space-between', gap: '14px', color: INK_SECUNDARIA }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
              <span style={{ width: '8px', height: '8px', borderRadius: '50%', background: p.color, display: 'inline-block' }} />
              {p.name}
            </span>
            <strong style={{ color: '#111827' }}>
              {fmtEntero(p.value)}{cajones > 0 ? ` · ${fmtEntero(cajones)} cj` : ''}
            </strong>
          </div>
        );
      })}
      {Number(datum.pctCajones) > 0 && (
        <div style={{ margin: '5px 0 0', paddingTop: '5px', borderTop: '1px solid #f1f0eb', fontSize: '11px', color: INK_MUTED }}>
          <p style={{ margin: 0 }}>
            {datum.pctCajones}% del volumen salió en cajón
            {Number(datum.cajones) > 0 ? ` · ${fmtEntero(datum.cajones)} cajones en el mes` : ''}
          </p>
          {/* La equivalencia de ESE mes, no la de hoy: con otro peso de planta el mismo
              cajón son otros paquetes, y es lo que explica la altura del tramo. */}
          {datum.paqPorCajon && (
            <p style={{ margin: '2px 0 0' }}>
              Ese mes: 1 cajón ≈ {datum.paqPorCajon.rucula} paq de rúcula · ≈ {datum.paqPorCajon.lechuga} de lechuga
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function TablaToggle({ children }: { children: () => React.ReactNode }) {
  const [abierta, setAbierta] = useState(false);
  return (
    <div style={{ marginTop: '8px' }}>
      <button onClick={() => setAbierta((v) => !v)} style={{ background: 'none', border: 'none', color: '#2563eb', fontSize: '11px', cursor: 'pointer', padding: 0 }}>
        {abierta ? '▾ Ocultar referencias y tabla' : '▸ Ver referencias y tabla de datos'}
      </button>
      {abierta && <div style={{ overflowX: 'auto', marginTop: '8px' }}>{children()}</div>}
    </div>
  );
}

const cardStyle: React.CSSProperties = { background: 'white', border: '1px solid #e5e7eb', borderRadius: '10px', padding: '16px' };
const titleStyle: React.CSSProperties = { margin: '0 0 12px', fontSize: '13px', fontWeight: 700, color: '#111827' };

// Encima de la barra apilada de lo YA vendido, si el mes está en curso, va el faltante
// hasta la proyección de fin de mes: mismo color de cada producto pero sin relleno (solo
// contorno punteado), para que se lea como "esto todavía no pasó, es una estimación".
//
// El label de arriba de todo usa `dataKey` (no lee `payload` a mano en `content`): LabelList
// resuelve el dataKey contra el payload ANTES de armar las props del `content`, pero esas
// props después pasan por un filtro de atributos SVG que descarta `payload` — un `content`
// que intentara leer `payload.algo` recibiría `undefined` y rompía toda la página (pasó).
const labelProyeccion = ({ x, y, width, value }: any) =>
  value > 0 ? <text x={x + width / 2} y={y - 6} textAnchor="middle" fontSize={10} fontWeight={700} fill={INK_SECUNDARIA}>≈{fmtEntero(value)}</text> : null;

// El total de UNA columna, arriba de ella. Con una columna por cultivo cada una tiene su
// propio total y no hay uno solo que valga para las tres: el de rúcula está en paquetes y
// el de lechuga en plantas, que es exactamente el motivo por el que ahora van separadas.
// El `≈` aparece solo si parte de ese total es proyección del mes en curso.
const labelTotalColumna = (totales: number[], proyecciones: number[]) => ({ x, y, width, index }: any) => {
  const t = totales[index] || 0;
  if (!(t > 0)) return null;
  const hayProy = (proyecciones[index] || 0) > 0;
  return (
    <text x={x + width / 2} y={y - 5} textAnchor="middle" fontSize={10} fontWeight={700} fill={INK_SECUNDARIA}>
      {hayProy ? '≈' : ''}{fmtEntero(t)}
    </text>
  );
};

// ── El label de los tramos de cajón ────────────────────────────────────────────────
//
// Dice los BULTOS y, al lado, la altura de la barra. Las dos, y no solo los bultos.
//
// La altura del tramo ya es el equivalente en paquetes POR PESO —un cajón de 5 kg con
// paquetes de 100 g mide 50, no 1—, así que la proporción siempre estuvo bien. Lo que no
// se podía era verificarlo: el rótulo decía "12 cj" encima de un tramo de 500 de alto, y
// leído así parece que doce cajones ocupan quinientas unidades, o sea que el gráfico está
// mal. Con las dos cifras juntas la escala se lee sola.
//
// Si el tramo es muy finito entra solo el número de cajones: el dato que no está en
// ningún otro lado es ese, la altura se puede medir con el eje.
const labelCajones = (alturas: number[]) => ({ x, y, width, height, value, index }: any) => {
  if (!(value > 0) || height <= 13) return null;
  const paq = alturas[index] || 0;
  const txt = height > 26 && paq > 0 ? `${fmtEntero(value)} cj · ${fmtEntero(paq)} paq` : `${fmtEntero(value)} cj`;
  return (
    <text x={x + width / 2} y={y + height / 2 + 3.5} textAnchor="middle" fontSize={10} fontWeight={700} fill="#1f2937">{txt}</text>
  );
};

export function GraficoVentaPorArticulo({ datos }: { datos: PuntoArticulo[] }) {
  const ultimo = datos[datos.length - 1];

  // ── Un gráfico por unidad de medida, no uno con tres unidades adentro ──────────────
  //
  // Hasta el 9-dic-2026 los tres cultivos iban apilados en una sola barra por mes, y el
  // total de esa barra no significaba nada: en rúcula la unidad es el PAQUETE (3 plantas)
  // y en lechuga y albahaca es la PLANTA. Separarlos en tres columnas lado a lado arregló
  // la suma, pero no la escala: las tres compartían un eje Y, y la albahaca —que vende dos
  // órdenes de magnitud menos— quedaba como una raya pegada al piso, ilegible.
  //
  // Ahora cada cultivo tiene su propio panel con su propio eje. Rúcula y lechuga van lado
  // a lado porque tienen volúmenes comparables y es útil verlas juntas; la albahaca va en
  // una franja aparte, con los números al costado en vez de un gráfico, porque un gráfico
  // de dos valores no dice nada que los dos valores no digan mejor.
  //
  // Lo que SÍ se sigue apilando dentro de cada panel es paquete + cajón: ahí las dos
  // partes son la misma unidad, y el apilado contesta por dónde creció el volumen.
  const panelesPrincipales = [
    {
      key: 'rucula' as const, titulo: 'Rúcula', unidad: 'en paquetes · 1 paq = 3 pl',
      color: CATEGORICOS[0], colorCajon: CAJON_RUCULA, labelPaq: 'Paquetes', labelCaj: 'En cajón (eq. paq)',
      dkPaq: 'ruculaPaq', dkCaj: 'ruculaCaj', dkCajones: 'ruculaCajones', dkProy: 'proyRucula',
      total: (d: PuntoArticulo) => d.rucula, proy: (d: PuntoArticulo) => d.proyRucula,
      caj: (d: PuntoArticulo) => d.ruculaCaj,
    },
    {
      key: 'lechuga' as const, titulo: 'Lechuga', unidad: 'en plantas',
      color: CATEGORICOS[1], colorCajon: CAJON_LECHUGA, labelPaq: 'Plantas', labelCaj: 'En cajón (eq. pl)',
      dkPaq: 'lechugaPaq', dkCaj: 'lechugaCaj', dkCajones: 'lechugaCajones', dkProy: 'proyLechuga',
      total: (d: PuntoArticulo) => d.lechuga, proy: (d: PuntoArticulo) => d.proyLechuga,
      caj: (d: PuntoArticulo) => d.lechugaCaj,
    },
  ];

  // Mismo tope de eje en los dos paneles. Son unidades distintas y no se suman, pero sí se
  // comparan de un vistazo, y con ejes independientes una columna de 3.000 y otra de 8.000
  // se dibujan igual de altas — que es exactamente la lectura equivocada.
  const techo = Math.max(
    ...datos.flatMap((d) => [d.rucula + d.proyRucula, d.lechuga + d.proyLechuga]),
    1,
  );
  const maxEje = Math.ceil(techo / 2000) * 2000;

  const albahacaConDatos = datos.filter((d) => (d.albahaca + d.proyAlbahaca) > 0).slice(-4);

  return (
    <div style={cardStyle}>
      <p style={titleStyle}>Evolución de venta por artículo <span style={{ fontWeight: 400, color: '#9ca3af' }}>· el contorno punteado del mes en curso es la proyección a fin de mes</span></p>
      <p style={{ margin: '-6px 0 10px', fontSize: '11px', color: INK_SECUNDARIA, lineHeight: 1.5 }}>
        Un gráfico por unidad de medida para evitar distorsiones de escala: barras anchas con volumen total arriba y cajones físicos adentro.
      </p>

      {/* ── Las dos conversiones, arriba y a la vista ─────────────────────────────────
          Sin esto, los números de adentro de las barras ("52 cj (1.717)") son un jeroglífico:
          hay que saber de memoria que un cajón de rúcula son 5 kg para entender de dónde
          sale el equivalente en paquetes. Los kilos van explícitos porque es el dato que
          convierte una cosa en la otra, y es el que nadie se acuerda. */}
      {ultimo && (
        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', margin: '0 0 14px' }}>
          <div style={{ flex: '1 1 320px', display: 'flex', alignItems: 'center', gap: '8px', background: '#fafafa', border: '1px solid #f0f0f0', borderRadius: '9px', padding: '9px 13px', fontSize: '12px', color: INK_SECUNDARIA }}>
            <span style={{ width: '7px', height: '7px', borderRadius: '50%', background: '#9ca3af', flexShrink: 0 }} />
            <span>
              <strong style={{ color: '#374151' }}>Conversión actual:</strong>{' '}
              1 cj rúcula ({KG_POR_CAJON.rucula_kg} kg) ≈ {ultimo.paqPorCajon.rucula} paq ({ultimo.paqPorCajon.gramosRucula} g/u)
              {' · '}1 cj lechuga ({KG_POR_CAJON.lechuga_kg_crespa} kg) ≈ {ultimo.paqPorCajon.lechuga} pl ({ultimo.paqPorCajon.gramosLechuga} g/u)
            </span>
          </div>
          <div style={{ flex: '1 1 260px', display: 'flex', alignItems: 'center', gap: '8px', background: '#f5f8ff', border: '1px solid #e3ebfd', borderRadius: '9px', padding: '9px 13px', fontSize: '12px', color: INK_SECUNDARIA }}>
            <span style={{ width: '7px', height: '7px', borderRadius: '50%', background: CATEGORICOS[0], flexShrink: 0 }} />
            <span>
              <strong style={{ color: '#374151' }}>Volumen {ultimo.label} en cajón:</strong>{' '}
              {ultimo.cajones > 0 ? <>{fmtEntero(ultimo.cajones)} cajones ({ultimo.pctCajones}% del volumen)</> : 'sin ventas por kilo'}
            </span>
          </div>
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(330px,1fr))', gap: '12px' }}>
        {panelesPrincipales.map((pnl) => (
          <div key={pnl.key} style={{ border: '1px solid #f0f0f0', borderRadius: '11px', padding: '13px 12px 6px' }}>
            <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap', marginBottom: '6px' }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: '7px' }}>
                <span style={{ width: '9px', height: '9px', borderRadius: '50%', background: pnl.color }} />
                <strong style={{ fontSize: '15px', color: '#111827' }}>{pnl.titulo}</strong>
                <span style={{ fontSize: '11.5px', color: INK_MUTED }}>({pnl.unidad})</span>
              </span>
              <span style={{ display: 'flex', gap: '10px', fontSize: '10.5px', color: INK_SECUNDARIA }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                  <span style={{ width: '8px', height: '8px', borderRadius: '2px', background: pnl.color }} />{pnl.labelPaq}
                </span>
                <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                  <span style={{ width: '8px', height: '8px', borderRadius: '2px', background: pnl.colorCajon }} />{pnl.labelCaj}
                </span>
              </span>
            </div>
            <ResponsiveContainer width="100%" height={250}>
              <BarChart data={datos} margin={{ top: 22, right: 6, left: 0, bottom: 0 }} barCategoryGap="22%">
                <CartesianGrid stroke={GRID} vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 10.5, fill: INK_MUTED }} axisLine={{ stroke: '#c3c2b7' }} tickLine={false} />
                <YAxis domain={[0, maxEje]} tick={{ fontSize: 10.5, fill: INK_MUTED }} axisLine={false} tickLine={false} tickFormatter={fmtMiles} width={34} />
                <Tooltip content={<TooltipArticulo />} />
                <Bar dataKey={pnl.dkPaq} name={pnl.labelPaq} stackId={pnl.key} fill={pnl.color} stroke="#fff" strokeWidth={2}>
                  <LabelList dataKey={pnl.dkPaq} position="inside" fill="#fff" fontSize={10} fontWeight={700} formatter={(v: number) => v > 0 ? fmtEntero(v) : ''} />
                </Bar>
                <Bar dataKey={pnl.dkCaj} name={pnl.labelCaj} stackId={pnl.key} fill={pnl.colorCajon} stroke="#fff" strokeWidth={2}>
                  <LabelList dataKey={pnl.dkCajones} content={labelCajones(datos.map(pnl.caj))} />
                </Bar>
                <Bar dataKey={pnl.dkProy} stackId={pnl.key} fill={pnl.color} fillOpacity={0.12} stroke={pnl.color} strokeWidth={1.5} strokeDasharray="3 3" legendType="none" radius={[4, 4, 0, 0]}>
                  <LabelList content={labelTotalColumna(datos.map((d) => pnl.total(d) + pnl.proy(d)), datos.map(pnl.proy))} />
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        ))}
      </div>

      {/* ── Albahaca, afuera de la escala ─────────────────────────────────────────────
          Vende dos órdenes de magnitud menos que las otras dos. En el eje compartido era
          una raya contra el piso: estaba dibujada y no se podía leer, que es lo mismo que
          no estar. Acá va el número, que es todo lo que hay para decir de dos meses. */}
      {albahacaConDatos.length > 0 && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap', marginTop: '12px', background: '#fffdf5', border: '1px solid #fdf0cf', borderRadius: '11px', padding: '12px 14px' }}>
          <div>
            <span style={{ display: 'flex', alignItems: 'center', gap: '7px' }}>
              <span style={{ width: '9px', height: '9px', borderRadius: '50%', background: CATEGORICOS[2] }} />
              <strong style={{ fontSize: '14px', color: '#111827' }}>Albahaca</strong>
              <span style={{ fontSize: '11.5px', color: INK_MUTED }}>(en plantas)</span>
              <span style={{ fontSize: '10px', fontWeight: 700, color: '#92400e', background: '#fef3c7', borderRadius: '9px', padding: '2px 8px' }}>
                Separada del eje 0–{fmtMiles(maxEje)}
              </span>
            </span>
            <p style={{ margin: '4px 0 0', fontSize: '11.5px', color: INK_SECUNDARIA }}>
              Se muestra en bloque propio para que los volúmenes menores no queden aplastados en la escala principal.
            </p>
          </div>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            {albahacaConDatos.map((d) => (
              <div key={d.mes} style={{ background: 'white', border: '1px solid #f0e6cf', borderRadius: '9px', padding: '7px 13px', fontSize: '12px', color: INK_SECUNDARIA }}>
                {d.label}: <strong style={{ fontSize: '14px', color: '#111827' }}>{fmtEntero(d.albahaca + d.proyAlbahaca)}</strong> pl
              </div>
            ))}
          </div>
        </div>
      )}

      <TablaToggle>
        {() => (
          <table style={{ fontSize: '12px', width: '100%' }}>
            <thead><tr>
              <th style={{ textAlign: 'left' }}>Mes</th>
              {/* La unidad en el encabezado: son columnas que no se suman entre sí. */}
              <th style={{ textAlign: 'right' }}>Rúcula <span style={{ fontWeight: 400, color: INK_MUTED }}>(paq)</span></th><th style={{ textAlign: 'right' }}>· en cajón</th>
              <th style={{ textAlign: 'right' }}>Lechuga <span style={{ fontWeight: 400, color: INK_MUTED }}>(pl)</span></th><th style={{ textAlign: 'right' }}>· en cajón</th>
              <th style={{ textAlign: 'right' }}>Albahaca <span style={{ fontWeight: 400, color: INK_MUTED }}>(pl)</span></th><th style={{ textAlign: 'right' }}>Cajones</th>
            </tr></thead>
            <tbody>{datos.map((d) => (
              <tr key={d.mes}>
                <td>{d.label}</td>
                <td style={{ textAlign: 'right' }}>{fmtEntero(d.rucula)}</td>
                <td style={{ textAlign: 'right', color: INK_MUTED }}>{d.ruculaCajones > 0 ? `${fmtEntero(d.ruculaCajones)} cj` : '—'}</td>
                <td style={{ textAlign: 'right' }}>{fmtEntero(d.lechuga)}</td>
                <td style={{ textAlign: 'right', color: INK_MUTED }}>{d.lechugaCajones > 0 ? `${fmtEntero(d.lechugaCajones)} cj` : '—'}</td>
                <td style={{ textAlign: 'right' }}>{fmtEntero(d.albahaca)}</td>
                <td style={{ textAlign: 'right', fontWeight: 600 }}>{d.cajones > 0 ? `${fmtEntero(d.cajones)} cj` : '—'}</td>
              </tr>
            ))}</tbody>

          </table>
        )}
      </TablaToggle>
    </div>
  );
}

export function GraficoVentaPorCliente({ semanal, mensual, ocultarToggle = false }: { semanal?: EvolucionClientes; mensual: EvolucionClientes; ocultarToggle?: boolean }) {
  const [modo, setModo] = useState<'semana' | 'mes'>(ocultarToggle ? 'mes' : 'semana');
  const datos = modo === 'semana' ? (semanal ?? mensual) : mensual;
  const data = datos.meses.map((m, i) => ({ label: m.label, ...datos.puntos[i] }));
  return (
    <div style={cardStyle}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '8px', marginBottom: '12px' }}>
        <p style={{ ...titleStyle, margin: 0 }}>Evolución de venta por cliente <span style={{ fontWeight: 400, color: '#9ca3af' }}>· top {datos.series.length} · unidades totales{ocultarToggle ? ' · por mes' : ''}</span></p>
        {!ocultarToggle && (
          <div style={{ display: 'flex', gap: '4px' }}>
            {([['semana', 'Por semana'], ['mes', 'Por mes']] as const).map(([v, l]) => (
              <button key={v} onClick={() => setModo(v)}
                style={{ padding: '3px 10px', borderRadius: '5px', fontSize: '11px', fontWeight: modo === v ? 700 : 400, background: modo === v ? '#111827' : '#f3f4f6', color: modo === v ? 'white' : '#6b7280', border: 'none', cursor: 'pointer' }}>
                {l}
              </button>
            ))}
          </div>
        )}
      </div>
      <ResponsiveContainer width="100%" height={280}>
        <LineChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          <CartesianGrid stroke={GRID} vertical={false} />
          <XAxis dataKey="label" tick={{ fontSize: 11, fill: INK_MUTED }} axisLine={{ stroke: '#c3c2b7' }} tickLine={false} />
          <YAxis tick={{ fontSize: 11, fill: INK_MUTED }} axisLine={false} tickLine={false} tickFormatter={fmtMiles} width={36} />
          <Tooltip content={<TooltipCard formatter={fmtEntero} />} />
          <Legend wrapperStyle={{ fontSize: '12px', color: INK_SECUNDARIA }} iconType="circle" iconSize={8} />
          {datos.series.map((s, i) => (
            <Line key={s.id_control} type="monotone" dataKey={s.id_control} name={s.nombre}
              stroke={CATEGORICOS[i % CATEGORICOS.length]} strokeWidth={2} dot={{ r: 4 }} activeDot={{ r: 6 }} />
          ))}
        </LineChart>
      </ResponsiveContainer>
      <TablaToggle>
        {() => (
          <table style={{ fontSize: '12px', width: '100%' }}>
            <thead><tr><th style={{ textAlign: 'left' }}>{modo === 'semana' ? 'Semana' : 'Mes'}</th>{datos.series.map((s) => <th key={s.id_control} style={{ textAlign: 'right' }}>{s.nombre}</th>)}</tr></thead>
            <tbody>{datos.meses.map((m, i) => (
              <tr key={m.mes}><td>{m.label}</td>{datos.series.map((s) => <td key={s.id_control} style={{ textAlign: 'right' }}>{fmtEntero(datos.puntos[i][s.id_control] || 0)}</td>)}</tr>
            ))}</tbody>
          </table>
        )}
      </TablaToggle>
    </div>
  );
}

export function GraficoPrecioPromedio({ datos }: { datos: PuntoPrecio[] }) {
  // ── El eje arranca en $1.800 ───────────────────────────────────────────────────────
  //
  // Pedido de Marcos (9-dic-2026): "achicá la escala Y y que cruce X en $1800". El piso
  // fijo en 1.500 dejaba el tercio de abajo del gráfico vacío y aplastaba las dos líneas
  // contra el techo, que es justo donde se juega lo que se mira acá: un movimiento de
  // cincuenta pesos se veía como una raya recta.
  //
  // El techo sí se adapta a los datos, con un poco de aire arriba para el número del
  // último punto. Si algún mes se fuera abajo de 1.800, la línea se corta contra el piso
  // (allowDataOverflow) en vez de re-escalar el eje entero: es preferible ver "pegado al
  // piso" a que el gráfico cambie de forma solo.
  const valores = datos.flatMap((d) => [Number(d.precioRucula) || 0, Number(d.precioLechuga) || 0]).filter((v) => v > 0);
  const techoPrecio = valores.length ? Math.max(...valores) : 2000;
  const yMaxPrecio = Math.max(1950, Math.ceil((techoPrecio + 40) / 50) * 50);
  const finalLabel = (dataKey: string) => ({ x, y, value, index }: any) =>
    index === datos.length - 1
      ? <text x={x} y={y - 10} textAnchor="middle" fontSize={11} fontWeight={700} fill="#111827">{fmtMoneda(value as number)}</text>
      : null;
  return (
    <div style={cardStyle}>
      <p style={titleStyle}>Evolución del precio promedio <span style={{ fontWeight: 400, color: '#9ca3af' }}>· $ ARS final (IVA incluido), ponderado por unidades</span></p>
      <ResponsiveContainer width="100%" height={220}>
        <LineChart data={datos} margin={{ top: 16, right: 40, left: 0, bottom: 0 }}>
          <CartesianGrid stroke={GRID} vertical={false} />
          <XAxis dataKey="label" tick={{ fontSize: 11, fill: INK_MUTED }} axisLine={{ stroke: '#c3c2b7' }} tickLine={false} />
          {/* allowDataOverflow: SIN esto, Recharts ignora el domain fijo apenas algún punto
              queda afuera del rango — lo re-escala solo para que entre igual. */}
          <YAxis tick={{ fontSize: 11, fill: INK_MUTED }} axisLine={false} tickLine={false} tickFormatter={fmtMoneda} width={56} domain={[1800, yMaxPrecio]} allowDataOverflow />
          <Tooltip content={<TooltipCard formatter={fmtMoneda} />} />
          <Legend wrapperStyle={{ fontSize: '12px', color: INK_SECUNDARIA }} iconType="circle" iconSize={8} />
          <Line type="monotone" dataKey="precioRucula" name="Rúcula" stroke={CATEGORICOS[0]} strokeWidth={2} dot={{ r: 4 }} activeDot={{ r: 6 }}>
            <LabelList dataKey="precioRucula" position="top" content={finalLabel('precioRucula')} />
          </Line>
          <Line type="monotone" dataKey="precioLechuga" name="Lechuga" stroke={CATEGORICOS[1]} strokeWidth={2} dot={{ r: 4 }} activeDot={{ r: 6 }}>
            <LabelList dataKey="precioLechuga" position="top" content={finalLabel('precioLechuga')} />
          </Line>
        </LineChart>
      </ResponsiveContainer>
      <TablaToggle>
        {() => (
          <table style={{ fontSize: '12px', width: '100%' }}>
            {/* El precio por kg se muestra llevado a paquete-equivalente usando el peso real
                de lo cosechado ESE mes, que es lo único que lo hace comparable contra el
                precio por unidad. La columna "dif." es la brecha: casi siempre negativa,
                porque el cajón se vende más barato por unidad. El gramaje del mes se muestra
                al lado, porque parte de la brecha puede venir de plantas más pesadas y no de
                un cambio de precio. */}
            <thead>
              <tr>
                <th style={{ textAlign: 'left' }} rowSpan={2}>Mes</th>
                <th style={{ textAlign: 'center' }} colSpan={3}>Rúcula</th>
                <th style={{ textAlign: 'center' }} colSpan={3}>Lechuga</th>
              </tr>
              <tr style={{ fontSize: '10.5px', color: '#9ca3af' }}>
                <th style={{ textAlign: 'right', fontWeight: 400 }}>x unidad</th>
                <th style={{ textAlign: 'right', fontWeight: 400 }}>x kg (equiv.)</th>
                <th style={{ textAlign: 'right', fontWeight: 400 }}>dif.</th>
                <th style={{ textAlign: 'right', fontWeight: 400 }}>x unidad</th>
                <th style={{ textAlign: 'right', fontWeight: 400 }}>x kg (equiv.)</th>
                <th style={{ textAlign: 'right', fontWeight: 400 }}>dif.</th>
              </tr>
            </thead>
            <tbody>{datos.map((d) => {
              const celdaDif = (dif: number | null) => dif === null
                ? <td style={{ textAlign: 'right', color: '#d1d5db' }}>—</td>
                : <td style={{ textAlign: 'right', fontWeight: 700, color: dif < 0 ? '#dc2626' : '#059669' }}>
                    {dif > 0 ? '+' : ''}{fmtMoneda(dif)}
                  </td>;
              return (
                <tr key={d.mes}>
                  <td>
                    {d.label}
                    <span style={{ color: '#b9b7b1', fontSize: '10px', marginLeft: '5px' }}>
                      {d.gramosRucula} / {d.gramosLechuga} g{d.gramosReales ? '' : '*'}
                    </span>
                  </td>
                  <td style={{ textAlign: 'right' }}>{fmtMoneda(d.precioRucula)}</td>
                  <td style={{ textAlign: 'right', color: '#6b7280' }}>{d.precioRuculaKg > 0 ? fmtMoneda(d.precioRuculaKg) : '—'}</td>
                  {celdaDif(d.difRucula)}
                  <td style={{ textAlign: 'right' }}>{fmtMoneda(d.precioLechuga)}</td>
                  <td style={{ textAlign: 'right', color: '#6b7280' }}>{d.precioLechugaKg > 0 ? fmtMoneda(d.precioLechugaKg) : '—'}</td>
                  {celdaDif(d.difLechuga)}
                </tr>
              );
            })}</tbody>
          </table>
        )}
      </TablaToggle>
      <p style={{ margin: '6px 0 0', fontSize: '10.5px', color: INK_MUTED, lineHeight: 1.5 }}>
        Los kilos se pasan a paquetes con el peso promedio real de las cosechas de cada mes
        (el gramaje rúcula / lechuga va al lado de cada mes). Un asterisco quiere decir que
        ese mes no tenía cosechas con peso cargado y se usó el gramaje nominal de {GR_PAQ_RUCULA} / {GR_PAQ_LECHUGA} g.
      </p>
    </div>
  );
}

export function TarjetaIndicadores({ datos }: { datos: ResumenMesActual }) {
  const items = [
    { label: 'Unidades vendidas este mes', valor: fmtEntero(datos.unidadesMes), pie: '' },
    { label: 'Proyección del mes', valor: fmtEntero(datos.proyeccionMes), pie: '' },
    { label: 'Precio promedio', valor: fmtMoneda(datos.precioPromedioMes), pie: '' },
    // Los cajones van en su propio indicador, en bultos: es la unidad en la que se carga la
    // venta y en la que se habla con el galpón. Dentro de "unidades vendidas" están, pero
    // convertidos a paquete-equivalente, y ahí el dato se pierde.
    {
      label: 'Salido en cajón', valor: `${fmtEntero(datos.cajonesMes)} cj`,
      pie: datos.cajonesMes > 0
        ? `${datos.pctCajones}% del volumen · 1 cj ≈ ${datos.paqPorCajon.rucula} paq de rúcula, ≈ ${datos.paqPorCajon.lechuga} de lechuga`
        : 'sin ventas por kilo este mes',
    },
  ];
  return (
    <div style={{ ...cardStyle, padding: '12px 16px' }}>
      <p style={{ ...titleStyle, marginBottom: '10px' }}>Indicadores <span style={{ fontWeight: 400, color: '#9ca3af' }}>· mes en curso</span></p>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: '10px' }}>
        {items.map((it) => (
          <div key={it.label}>
            <p style={{ margin: '0 0 2px', fontSize: '11px', color: INK_SECUNDARIA, lineHeight: 1.3 }}>{it.label}</p>
            <strong style={{ fontSize: '22px', color: '#111827', lineHeight: 1 }}>{it.valor}</strong>
            {it.pie && <p style={{ margin: '3px 0 0', fontSize: '10.5px', color: INK_MUTED }}>{it.pie}</p>}
          </div>
        ))}
      </div>
    </div>
  );
}

export default function VentasEvolucionCharts({ articulo, clienteSemanal, clienteMensual, precio, resumenMes, clientesPrecioVolumen, ultimaSuba = {}, ensaladas = [], tiposEnsalada = [] }: {
  articulo: PuntoArticulo[]; clienteSemanal: EvolucionClientes; clienteMensual: EvolucionClientes; precio: PuntoPrecio[]; resumenMes: ResumenMesActual;
  clientesPrecioVolumen: ClientePrecioVolumen[];
  ultimaSuba?: Record<string, { fecha: string; diasDesde: number }>;
  // Ensaladas vendidas por mes. Acá va con la serie completa; en el panel va solo el
  // número del mes.
  ensaladas?: PuntoEnsaladas[];
  tiposEnsalada?: TipoEnsalada[];
}) {
  if (!articulo.length && !clienteSemanal.meses.length && !precio.length) return null;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', marginBottom: '16px' }}>
      {/* Las ensaladas a media pantalla: es un número que se mira de reojo, no un
          análisis. A ancho completo empujaba todo lo demás —y el formulario de carga, que
          es para lo que se entra acá— abajo del pliegue. */}
      {ensaladas.length > 0 && tiposEnsalada.length > 0 && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(340px,1fr))', gap: '14px' }}>
          <EnsaladasMes datos={ensaladas} tipos={tiposEnsalada} />
          <div />
        </div>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(340px,1fr))', gap: '14px' }}>
        <GraficoVentaPorArticulo datos={articulo} />
        <GraficoVentaPorCliente semanal={clienteSemanal} mensual={clienteMensual} />
      </div>
      <TarjetaIndicadores datos={resumenMes} />

      {/* ── Precio vs. volumen y evolución del precio: ahora son un vínculo ───────────
          No son datos de la carga diaria: son para decidir aumentos, y esa decisión se
          toma una vez por mes, no todos los días mientras se cargan las ventas. Los dos
          van enteros en el reporte mensual de precios (el del día 20).
          Se dejan accesibles de un click, no escondidos: el que los quiere mirar hoy
          sigue pudiendo. */}
      <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center', fontSize: '12.5px', color: '#6b7280', background: '#fafafa', border: '1px solid #f0f0f0', borderRadius: '9px', padding: '10px 13px' }}>
        <span style={{ fontWeight: 700, color: '#374151' }}>Precios</span>
        <a href="#precio-volumen" style={{ color: '#2563eb', fontWeight: 600 }}>Precio vs. volumen por cliente ↓</a>
        <span style={{ color: '#d1d5db' }}>·</span>
        <a href="#precio-promedio" style={{ color: '#2563eb', fontWeight: 600 }}>Evolución del precio promedio ↓</a>
        <span style={{ marginLeft: 'auto', fontSize: '11px', color: '#9ca3af' }}>
          Los dos van enteros en el reporte de precios del 20 de cada mes.
        </span>
      </div>

      <details>
        <summary style={{ cursor: 'pointer', fontSize: '12.5px', fontWeight: 700, color: '#374151' }}>
          Ver los dos gráficos de precios
        </summary>
        <div id="precio-volumen" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(340px,1fr))', gap: '14px', marginTop: '12px' }}>
          <GraficoValorComercial datos={clientesPrecioVolumen} ultimaSuba={ultimaSuba} />
          <div id="precio-promedio"><GraficoPrecioPromedio datos={precio} /></div>
        </div>
      </details>
    </div>
  );
}
