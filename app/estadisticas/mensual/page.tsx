import { redirect } from 'next/navigation';
import Link from 'next/link';
import CumplimientoObjetivo from '@/components/CumplimientoObjetivo';
import { OBJETIVOS_MARCE } from '@/lib/objetivosMarce';
import { alertasDelInforme } from '@/lib/alertasInforme';
import { getCurrentUser } from '@/lib/auth';
import { readSheet } from '@/lib/sheets';
import { calcularDiasPorFase } from '@/lib/lotes';
import { calcularCapacidadProductiva, resumenCiclosPorCultivoYNave } from '@/lib/capacidadProductiva';
import { calcularCamara, diferenciaAjustesMes } from '@/lib/camara';
import { calcularDriversMes, calcularUsoTeorico } from '@/lib/usoTeorico';
import { type OcupacionHistorialRow } from '@/lib/ocupacion';
import { productividadDeMes, productividadPlantasDeMes } from '@/lib/productividad';
import { ocupacionMensualPorCultivo, eficienciaSiembraCosechaPorMes, plantasPerdidasPorSubocupacion } from '@/lib/kpisOperativos';
import { cicloMesPromedio } from '@/lib/estadisticas';
import { evolucionVentaPorArticulo, evolucionVentaPorCliente, evolucionPrecioPromedio, clientesPrecioVsVolumen, resumenMesActual, ventasEnRango } from '@/lib/estadisticasVentas';
import { nombreClienteVisible } from '@/lib/clientes';
import type { Lote, Movimiento, Ubicacion, VentaDia, ClienteVenta, PrecioVenta, VentaHistorica, Articulo, StockMes, StockCamara, ProductividadDiaria } from '@/lib/types';
import ProductividadTabla from '@/components/ProductividadTabla';
import { tablaProductividad } from '@/lib/productividadTabla';
import Header from '@/components/Header';
import GraficoEvolucion from '../GraficoEvolucion';
import GraficoPesaje from '../GraficoPesaje';
import { GraficoVentaPorArticulo, GraficoVentaPorCliente, GraficoPrecioPromedio } from '@/app/ventas/VentasEvolucionCharts';
import GraficoValorComercial from '@/app/ventas/GraficoValorComercial';
import { ultimaSubaPorClienteRecord } from '@/lib/preciosHistoricoServer';
import CopiarInformeBoton from './CopiarInformeBoton';
import { descartePorFaseMes, bajasTotal } from '@/lib/descarte';
import { PROD_KEYS } from '@/lib/articulos';

// En rúcula un paquete son 3 posiciones/plantas; en lechuga y albahaca, una.
import { POSPAQ } from '@/lib/planificacion';
import { leerPasosManuales, mesDelInforme, type PasoManual } from '@/lib/cierreManual';
import { saldoPorCliente } from '@/lib/cajones';
import { kmEnRango, VEHICULO_PARTNER } from '@/lib/kilometraje';
import { leerArticulosExtra } from '@/lib/articulosVenta';
import { clientesSinPedir, DIAS_AVISO, DIAS_DESCARTE, type ClienteSinPedir } from '@/lib/clientesSinPedir';
import { evolucionEnsaladas, tiposDeEnsalada } from '@/lib/ensaladas';
import EnsaladasMes from '@/components/EnsaladasMes';
import type { CajonMovimiento, KilometrajeVehiculo } from '@/lib/types';
export const dynamic = 'force-dynamic';

const esRuculaV = (v: string) => { const x = String(v || '').toLowerCase(); return x.includes('rucula') || x.includes('rúcula'); };
const esCrespaV = (v: string) => String(v || '').toLowerCase().includes('crespa');
const MESES_LARGO = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const MESES_CORTO = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];

// Buckets fijos de 30 días (diarios) y 180 días (mensuales — 180 días son ~6 meses,
// semana a semana queda ilegible), anclados al final del período seleccionado (no
// siempre "hoy") — así al elegir un mes pasado, las ventanas cuentan para atrás desde
// el cierre de ESE mes, sin asomar datos de meses posteriores.
function buckets30(hasta: Date) {
  const nBuckets = 30;
  const start = new Date(hasta); start.setDate(start.getDate() - (nBuckets - 1)); start.setHours(0, 0, 0, 0);
  const bucketDe = (f: Date) => { const idx = Math.floor((f.getTime() - start.getTime()) / 86400000); return idx >= 0 && idx < nBuckets ? idx : -1; };
  const labels = Array.from({ length: nBuckets }, (_, i) => { const d = new Date(start); d.setDate(d.getDate() + i); return `${d.getDate()}/${d.getMonth() + 1}`; });
  return { nBuckets, labels, hoyIdx: nBuckets - 1, bucketDe };
}
function buckets180(hasta: Date, meses = 6) {
  const nBuckets = meses;
  const inicioMes0 = hasta.getMonth() - (nBuckets - 1);
  const startYear = hasta.getFullYear() + Math.floor(inicioMes0 / 12);
  const startMonth = ((inicioMes0 % 12) + 12) % 12;
  const bucketDe = (f: Date) => (f.getFullYear() - startYear) * 12 + (f.getMonth() - startMonth);
  const labels = Array.from({ length: nBuckets }, (_, i) => {
    const m = (startMonth + i) % 12, y = startYear + Math.floor((startMonth + i) / 12);
    return `${MESES_CORTO[m]} ${String(y).slice(2)}`;
  });
  // "YYYY-MM" por bucket, para poder armar una fecha sintética ordenable/agrupable en
  // otros cálculos que agregan por este mismo bucket (ver puntosPesaje180).
  const mesesISO = Array.from({ length: nBuckets }, (_, i) => {
    const m = (startMonth + i) % 12, y = startYear + Math.floor((startMonth + i) / 12);
    return `${y}-${String(m + 1).padStart(2, '0')}`;
  });
  return { nBuckets, labels, hoyIdx: nBuckets - 1, bucketDe, mesesISO };
}
type Buckets = ReturnType<typeof buckets30>;

function evolucionCiclos(lotes: Lote[], movimientos: Movimiento[], b: Buckets) {
  const acc = {
    lechugaCrespa: Array.from({ length: b.nBuckets }, () => [] as number[]),
    lechugaRoble: Array.from({ length: b.nBuckets }, () => [] as number[]),
    rucula: Array.from({ length: b.nBuckets }, () => [] as number[]),
  };
  for (const l of lotes) {
    if (l.estado !== 'cosechado' || !l.fecha_cosecha) continue;
    const f = new Date(String(l.fecha_cosecha) + 'T12:00:00');
    if (isNaN(f.getTime())) continue;
    const idx = b.bucketDe(f); if (idx < 0) continue;
    let f2 = 0; try { f2 = calcularDiasPorFase(l, movimientos).fase_2; } catch {}
    if (f2 <= 0) continue;
    if (esRuculaV(l.variedad)) acc.rucula[idx].push(f2);
    else (esCrespaV(l.variedad) ? acc.lechugaCrespa : acc.lechugaRoble)[idx].push(f2);
  }
  const avgArr = (a: number[][]) => a.map(xs => xs.length ? Math.round(xs.reduce((p, c) => p + c, 0) / xs.length) : 0);
  const lechCrespa = avgArr(acc.lechugaCrespa), lechRoble = avgArr(acc.lechugaRoble), ruc = avgArr(acc.rucula);
  return {
    series: [
      { nombre: 'Lechuga Crespa F2', color: '#84cc16', puntos: lechCrespa.map((v, i) => [i, v] as [number, number]).filter(p => p[1] > 0) },
      { nombre: 'Lechuga Roble F2', color: '#4d7c0f', puntos: lechRoble.map((v, i) => [i, v] as [number, number]).filter(p => p[1] > 0) },
      { nombre: 'Rúcula F2', color: '#134e4a', puntos: ruc.map((v, i) => [i, v] as [number, number]).filter(p => p[1] > 0) },
    ],
    labels: b.labels, hoyIdx: b.hoyIdx,
  };
}

function evolucionPlantasPorPaquete(lotes: Lote[], b: Buckets) {
  const acc: number[][] = Array.from({ length: b.nBuckets }, () => []);
  for (const l of lotes) {
    if (l.estado !== 'cosechado' || !l.fecha_cosecha || !esRuculaV(l.variedad)) continue;
    const f = new Date(String(l.fecha_cosecha) + 'T12:00:00');
    if (isNaN(f.getTime())) continue;
    const idx = b.bucketDe(f); if (idx < 0) continue;
    const ppu = Number(l.plantas_por_unidad_real);
    if (!(ppu > 1)) continue;
    acc[idx].push(ppu);
  }
  const serie = acc.map(xs => xs.length ? Math.round((xs.reduce((a, x) => a + x, 0) / xs.length) * 10) / 10 : 0);
  return { series: [{ nombre: 'Rúcula', color: '#134e4a', puntos: serie.map((v, i) => [i, v] as [number, number]).filter(p => p[1] > 0) }], labels: b.labels, hoyIdx: b.hoyIdx };
}

function evolucionDescartes(lotes: Lote[], b: Buckets) {
  const accCrespa: number[] = Array.from({ length: b.nBuckets }, () => 0);
  const accRoble: number[] = Array.from({ length: b.nBuckets }, () => 0);
  for (const l of lotes) {
    if (l.estado !== 'cosechado' || !l.fecha_cosecha || esRuculaV(l.variedad)) continue;
    const f = new Date(String(l.fecha_cosecha) + 'T12:00:00');
    if (isNaN(f.getTime())) continue;
    const idx = b.bucketDe(f); if (idx < 0) continue;
    const desc = Number(l.descarte_reportado) || 0;
    if (desc <= 0) continue;
    (esCrespaV(l.variedad) ? accCrespa : accRoble)[idx] += desc;
  }
  return {
    series: [
      { nombre: 'Lechuga Crespa', color: '#84cc16', puntos: accCrespa.map((v, i) => [i, v] as [number, number]).filter(p => p[1] > 0) },
      { nombre: 'Lechuga Roble', color: '#4d7c0f', puntos: accRoble.map((v, i) => [i, v] as [number, number]).filter(p => p[1] > 0) },
    ],
    labels: b.labels, hoyIdx: b.hoyIdx,
  };
}

// Unidades vendidas por cliente en el mes seleccionado, con variación % vs. el mes
// anterior y % que representa sobre el total vendido ese mes — para el cuadro que
// acompaña a "Evolución de precio promedio".
const PROD_KEYS_CLI = PROD_KEYS;
function totalVenta(v: VentaDia): number { return PROD_KEYS_CLI.reduce((a, k) => a + (Number((v as any)[k]) || 0), 0); }
function sumaPorClienteEnMes(ventas: VentaDia[], anio: number, mes: number): Map<string, number> {
  const mk = `${anio}-${String(mes).padStart(2, "0")}`;
  const map = new Map<string, number>();
  for (const v of ventas) {
    if (String(v.fecha || '').slice(0, 7) !== mk) continue;
    const t = totalVenta(v); if (t <= 0) continue;
    map.set(v.id_control, (map.get(v.id_control) || 0) + t);
  }
  return map;
}
function clientesMesConVariacion(ventas: VentaDia[], clientes: ClienteVenta[], anio: number, mes: number, topN = 8) {
  let mesPrev = mes - 1, anioPrev = anio; if (mesPrev === 0) { mesPrev = 12; anioPrev--; }
  const actual = sumaPorClienteEnMes(ventas, anio, mes);
  const pasado = sumaPorClienteEnMes(ventas, anioPrev, mesPrev);
  const nombreMap = new Map(clientes.map(c => [c.id_control, nombreClienteVisible(c)]));
  const totalMes = Array.from(actual.values()).reduce((a, b) => a + b, 0);
  const filas = Array.from(actual.entries()).map(([id_control, total]) => {
    const prev = pasado.get(id_control) || 0;
    const variacionPct = prev > 0 ? Math.round(((total - prev) / prev) * 100) : null;
    const pctTotal = totalMes > 0 ? Math.round((total / totalMes) * 100) : 0;
    return { id_control, nombre: nombreMap.get(id_control) || id_control, total, variacionPct, pctTotal };
  }).sort((a, b) => b.total - a.total).slice(0, topN);
  return { filas, totalMes };
}

// Conclusión de una o dos líneas abajo de cada gráfico. Está en el informe porque el que
// lo lee por mail no tiene el gráfico a mano para sacar la tendencia solo: el texto dice
// qué pasó, el gráfico lo muestra.
function Conclusion({ children }: { children: React.ReactNode }) {
  if (!children) return null;
  return (
    <p style={{ margin: '8px 0 0', fontSize: '12.5px', color: '#374151', lineHeight: 1.5, borderLeft: '3px solid #d1d5db', paddingLeft: '9px' }}>
      {children}
    </p>
  );
}

// Primer y último valor de cada serie, para poder decir "de X a Y". Se ignoran los buckets
// vacíos: un mes sin datos no es un cero, es un mes sin datos.
function tendenciaSeries(series: { nombre: string; puntos: [number, number][] }[], unidad: string, decimales = 0): string {
  const partes: string[] = [];
  for (const serie of series) {
    const pts = [...serie.puntos].sort((a, b) => a[0] - b[0]);
    if (pts.length < 2) continue;
    const ini = pts[0][1], fin = pts[pts.length - 1][1];
    const delta = fin - ini;
    const n = (v: number) => v.toFixed(decimales).replace('.', ',');
    const signo = delta > 0 ? '+' : delta < 0 ? '\u2212' : '';
    partes.push(`${serie.nombre} ${n(ini)} \u2192 ${n(fin)}${unidad}${delta !== 0 ? ` (${signo}${n(Math.abs(delta))})` : ' (sin cambio)'}`);
  }
  return partes.join(' \u00b7 ');
}

// ── Ciclo por nave, en barras ───────────────────────────────────────────────────────
//
// La misma información que la tabla de abajo, pero lo único que se decide con ella —si una
// nave tarda más que la otra con el mismo cultivo— se ve sin leer ninguna celda. La tabla
// queda, plegada: el día que alguien discute un número, ahí están el peso, las plantas por
// paquete y cuántas cosechas entraron en el promedio.
function BarrasCiclo({ resumen }: { resumen: any[] }) {
  const conDatos = resumen.filter((rc) => rc.porNave.some((n: any) => n.f2 > 0));
  if (!conDatos.length) return <p style={{ color: '#9ca3af', fontSize: '13px', textAlign: 'center', padding: '20px' }}>Sin cosechas registradas.</p>;
  // Una escala común para todos: dos barras de 30 y 45 días tienen que verse distintas de
  // verdad, y con una escala por cultivo las dos llenarían la fila.
  const tope = Math.max(...conDatos.flatMap((rc) => rc.porNave.map((n: any) => Number(n.f2) || 0)), 1);
  const COLOR_NAVE: Record<number, string> = { 1: '#881337', 2: '#7c3aed' };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
      {conDatos.map((rc) => {
        const n1 = rc.porNave.find((x: any) => x.nave === 1);
        const n2 = rc.porNave.find((x: any) => x.nave === 2);
        const dif = n1 && n2 && n1.f2 > 0 && n2.f2 > 0 ? n1.f2 - n2.f2 : null;
        return (
          <div key={rc.cultivo}>
            <p style={{ margin: '0 0 7px', fontSize: '13.5px', fontWeight: 800, color: rc.cultivo === 'Lechuga' ? '#4d7c0f' : '#166534' }}>
              {rc.cultivo === 'Lechuga' ? '🥬' : '🌿'} {rc.cultivo}
              <span style={{ fontWeight: 500, color: '#9ca3af', fontSize: '12px' }}> · días de fase 2</span>
            </p>
            {rc.porNave.filter((n: any) => n.f2 > 0).map((n: any) => (
              <div key={n.nave} style={{ display: 'flex', alignItems: 'center', gap: '9px', marginBottom: '6px' }}>
                <span style={{ flex: 'none', width: '30px', fontSize: '12px', fontWeight: 800, color: 'white', background: COLOR_NAVE[n.nave] || '#6b7280', borderRadius: '5px', padding: '2px 0', textAlign: 'center' }}>N{n.nave}</span>
                <div style={{ flex: 1, background: '#f3f4f6', borderRadius: '5px', height: '26px', position: 'relative', overflow: 'hidden' }}>
                  <div style={{ width: `${Math.round((n.f2 / tope) * 100)}%`, height: '100%', background: COLOR_NAVE[n.nave] || '#6b7280', opacity: 0.88, borderRadius: '5px' }} />
                </div>
                <span style={{ flex: 'none', width: '52px', textAlign: 'right', fontSize: '15px', fontWeight: 800, color: '#111827', fontVariantNumeric: 'tabular-nums' }}>{n.f2}d</span>
                <span style={{ flex: 'none', width: '58px', textAlign: 'right', fontSize: '11px', color: '#9ca3af' }}>{n.n} cos.</span>
              </div>
            ))}
            {dif !== null && (
              <p style={{ margin: '3px 0 0', fontSize: '12px', color: Math.abs(dif) >= 2 ? '#b91c1c' : '#6b7280', fontWeight: Math.abs(dif) >= 2 ? 700 : 500 }}>
                {Math.abs(dif) < 2
                  ? 'Las dos naves van parejas: no hay nada que perseguir acá.'
                  : `La nave ${dif > 0 ? 1 : 2} tarda ${Math.abs(dif)} días más. Con el mismo cultivo, eso es físico: luz, temperatura o solución.`}
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
}

const cardStyle: React.CSSProperties = { background: 'white', border: '1px solid #e5e7eb', borderRadius: '10px', padding: '16px', marginBottom: '14px' };
const tituloSeccion: React.CSSProperties = { fontSize: '16px', fontWeight: 800, margin: '28px 0 12px', color: '#111827', borderBottom: '2px solid #e5e7eb', paddingBottom: '6px' };
const fmt = (n: number) => Math.round(n).toLocaleString('es-AR');
const fmtMoneda = (n: number) => '$' + Math.round(n).toLocaleString('es-AR');

// ── Dos informes, una pantalla ───────────────────────────────────────────────────────
//
// Marcos, 9-dic-2026: "el informe /estadisticas/mensual es operaciones y ventas. ¿Lo
// separamos en 2?". Sí: los lee gente distinta. El de ventas lo mira quien decide precios
// y clientes; el de operaciones, quien está en la nave. Mandados juntos, cada uno recibe
// la mitad que no le toca, y el que recibe ruido deja de abrir el mail — incluidas las
// veces que trae algo suyo.
//
// Son dos URLs, dos títulos, dos botones de copiar y dos mails. Lo que NO son es dos
// archivos: la carga de planillas y los cálculos son los mismos, y duplicarlos haría que
// el mismo número se calculara dos veces. El día que uno de los dos se corrija y el otro
// no, los dos informes dirían cosas distintas del mismo mes y no habría forma de saber a
// cuál creerle. Es el mismo motivo por el que el reporte semanal y la pantalla comparten
// las funciones de lib/.
type Vista = 'operaciones' | 'ventas' | 'stocks';

export default async function AnalisisMensualPage({ searchParams }: { searchParams: { anio?: string; mes?: string; vista?: string } }) {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  if (user.rol !== 'admin') redirect('/panel');

  let lotes: Lote[] = [], movimientos: Movimiento[] = [], ubicaciones: Ubicacion[] = [];
  let ventas: VentaDia[] = [], clientes: ClienteVenta[] = [], precios: PrecioVenta[] = [], historicas: VentaHistorica[] = [];
  let articulos: Articulo[] = [], stocks: StockMes[] = [], registrosCamara: StockCamara[] = [];
  let ocupHistRows: OcupacionHistorialRow[] = [];
  let productividadCache: ProductividadDiaria[] = [];
  let pasosManuales: PasoManual[] = [];
  let cajonesMovs: CajonMovimiento[] = [];
  let registrosKm: KilometrajeVehiculo[] = [];
  let err: string | null = null;
  try {
    [lotes, movimientos, ubicaciones, ventas, clientes, precios, historicas, articulos, stocks, registrosCamara, productividadCache] = await Promise.all([
      readSheet<Lote>('Lotes'), readSheet<Movimiento>('Movimientos'), readSheet<Ubicacion>('Ubicaciones'),
      readSheet<VentaDia>('Ventas'), readSheet<ClienteVenta>('Clientes').catch(() => []),
      readSheet<PrecioVenta>('Precios').catch(() => []), readSheet<VentaHistorica>('VentasHistoricas').catch(() => []),
      readSheet<Articulo>('Articulos'), readSheet<StockMes>('Stocks'),
      readSheet<StockCamara>('StockCamara').catch(() => []),
      readSheet<ProductividadDiaria>('ProductividadDiaria').catch(() => []),
    ]);
    ocupHistRows = await readSheet<OcupacionHistorialRow>('OcupacionHistorial').catch(() => []);
    // Para saber en qué mes abrir. Si la hoja no se puede leer, mesDelInforme cae igual en
    // el mes anterior: lo único que se pierde es adelantarse a un cierre recién tildado.
    pasosManuales = await leerPasosManuales();
    cajonesMovs = await readSheet<CajonMovimiento>('CajonesMovimientos').catch(() => []);
    registrosKm = await readSheet<KilometrajeVehiculo>('Kilometraje').catch(() => []);
  } catch (e: any) { err = e?.message || 'Error cargando datos'; }

  if (err) return (
    <>
      <Header user={user} current="estadisticas" />
      <div className="container"><div className="alert-box error">{err}</div></div>
    </>
  );

  // ── Mes seleccionado. Si se elige un mes pasado, todo el análisis (ventanas de 30/180
  // días, ventas, stocks) se calcula "hasta el cierre de ese mes", sin mostrar nada de
  // meses posteriores. ──
  const hoy = new Date();
  // Abre en el mes CERRADO, no en el actual — misma regla y mismo código que el EERR, en
  // lib/cierreManual.ts. Que los tres informes abran en meses distintos obligaría a mirar
  // el título antes de leer cualquier número.
  const porDefecto = mesDelInforme(pasosManuales, hoy);
  const anioSel = Number(searchParams.anio) || porDefecto.anio;
  const mesSel = Number(searchParams.mes) || porDefecto.mes;
  const esMesActual = anioSel === hoy.getFullYear() && mesSel === (hoy.getMonth() + 1);
  const finMesSel = new Date(anioSel, mesSel, 0, 23, 59, 59);
  const refDate = esMesActual ? hoy : finMesSel;

  let mesAnteriorNav = mesSel - 1, anioAnteriorNav = anioSel;
  if (mesAnteriorNav === 0) { mesAnteriorNav = 12; anioAnteriorNav--; }
  let mesSiguienteNav = mesSel + 1, anioSiguienteNav = anioSel;
  if (mesSiguienteNav === 13) { mesSiguienteNav = 1; anioSiguienteNav++; }
  const haySiguiente = anioSiguienteNav < hoy.getFullYear() || (anioSiguienteNav === hoy.getFullYear() && mesSiguienteNav <= hoy.getMonth() + 1);
  // Operaciones por defecto: es la vista que tiene los KPIs y la que se mira más seguido.
  const vista: Vista = searchParams.vista === 'ventas' ? 'ventas'
    : searchParams.vista === 'stocks' ? 'stocks' : 'operaciones';
  // Qué alerta va en qué informe lo decide lib/alertasInforme.ts, no esta pantalla: el
  // mail tiene que filtrar igual que acá y con el mismo criterio.
  const esVentas = vista === 'ventas';
  // Stocks y usos salieron de operaciones: son de Franco, no de Marcelo. Un informe que
  // mezcla dos responsables se lee a medias — cada uno saltea la mitad que no es suya y
  // termina sin mirar ninguna.
  const esStocks = vista === 'stocks';
  const hrefMes = (a: number, m: number) => `/estadisticas/mensual?anio=${a}&mes=${m}&vista=${vista}`;
  const hrefVista = (v: Vista) => `/estadisticas/mensual?anio=${anioSel}&mes=${mesSel}&vista=${v}`;

  const nombre = `${MESES_LARGO[mesSel - 1]} ${anioSel}`.replace(/^./, c => c.toUpperCase());

  // Lotes/ventas "hasta el cierre del mes seleccionado" — se filtran acá una sola vez y
  // se reutilizan en todos los cálculos de abajo, así ningún gráfico se asoma a datos de
  // meses posteriores al elegido.
  const lotesRep = lotes.filter(l => l.estado !== 'cosechado' || !l.fecha_cosecha || (() => {
    const f = new Date(String(l.fecha_cosecha) + 'T12:00:00'); return isNaN(f.getTime()) || f <= refDate;
  })());
  const ventasRep = ventas.filter(v => {
    const f = new Date(String(v.fecha || '').split(/[T ]/)[0] + 'T12:00:00');
    return isNaN(f.getTime()) || f <= refDate;
  });

  const b180 = buckets180(refDate);
  // El ciclo va a 4 meses y no a 6. Pedido de Marcos (9-dic-2026). Con seis puntos en una
  // tarjeta de 380px los meses se amontonan y lo viejo pesa igual que lo reciente, que es
  // lo único sobre lo que se puede hacer algo.
  const b4m = buckets180(refDate, 4);

  // ── 1. VENTAS ──
  const evolArticulo = evolucionVentaPorArticulo(ventasRep, 12, historicas, undefined, lotes);
  // ── Cuatro meses y no seis ni doce ───────────────────────────────────────────────
  //
  // Marcos, 9-dic-2026. Son series por cliente y por producto: con seis o doce meses son
  // doce barras de seis colores cada una, y lo que se busca mirando esto es si el cliente
  // viene subiendo o bajando AHORA. Cuatro meses contestan eso y entran en una pantalla.
  // El histórico largo vive en /estadisticas, que es la pantalla que existe para eso.
  const MESES_VENTANA_VENTAS = 4;
  const evolClienteMensual = evolucionVentaPorCliente(ventasRep, clientes, MESES_VENTANA_VENTAS, 6, lotes);
  const evolPrecio = evolucionPrecioPromedio(ventasRep, precios, clientes, MESES_VENTANA_VENTAS, lotes);
  const clavesExtraVenta = (await leerArticulosExtra().catch(() => [])).map((a) => a.key);
  const evolEnsaladas = evolucionEnsaladas(ventasRep, 12, refDate);
  const tiposEnsalada = tiposDeEnsalada();

  // ── Cajones que salieron y no volvieron ──────────────────────────────────────────
  //
  // Es plata parada en la calle: el cajón se compra una vez y se usa cien, pero solo si
  // vuelve. Va en el informe de ventas y no en el de operaciones porque el saldo es por
  // CLIENTE — quien puede hacer algo es el que habla con el cliente, no el que los apila.
  //
  // El saldo se lee siempre a hoy, no al cierre del mes: un cajón que sigue afuera sigue
  // afuera, y mostrarlo "como estaba el 30 de noviembre" sería decir que falta algo que a
  // lo mejor ya volvió.
  // Primero los días sin devolver y después la cantidad (pedido de Marcos, 9-dic-2026).
  // Ordenado por cantidad, arriba quedaba el cliente que tiene cuarenta cajones porque
  // mueve cuarenta por semana, y el que tiene ocho hace dos meses —que es el que se
  // pierde— caía al fondo de la lista. El que nunca movió un cajón (diasSinMovimiento
  // null) va al final: no es antigüedad, es falta de dato.
  const saldosCajones = saldoPorCliente(cajonesMovs, clientes, hoy)
    .filter((s) => s.saldo > 0)
    .sort((a, b) => (b.diasSinMovimiento ?? -1) - (a.diasSinMovimiento ?? -1) || b.saldo - a.saldo);
  const cajonesEnLaCalle = saldosCajones.reduce((a, s) => a + s.saldo, 0);
  // Los que hace más de dos semanas que no mueven un cajón: el que entrega y devuelve
  // todas las semanas tiene saldo porque está trabajando, y no es el mismo problema.
  const cajonesQuietos = saldosCajones.filter((s) => (s.diasSinMovimiento ?? 0) >= 14);
  const cajonesPerdidos = saldoPorCliente(cajonesMovs, clientes, hoy)
    .reduce((a, s) => a + (Number(s.perdidaAcumulada) || 0), 0);

  // ── Clientes que dejaron de pedir ────────────────────────────────────────────────
  //
  // Mismo cálculo que el mail diario (lib/clientesSinPedir.ts), para que no puedan decir
  // cosas distintas. Más de DIAS_DESCARTE días ya no entra: a los 20 días sin pedir no es
  // un cliente que se atrasó, es un cliente que se fue, y mezclarlos hace que la lista
  // crezca sola hasta que nadie la mira.
  // ── `ventas` y no `ventasRep`: acá estaba el error ────────────────────────────────
  //
  // Marcos, 9-dic-2026: "La Gallega pidió la semana pasada y figura con 10 días". Tenía
  // razón y no era el cálculo: era que esta lista se alimentaba de las ventas RECORTADAS
  // al mes del informe. Mirando noviembre, la última venta que la app podía ver de
  // cualquier cliente era el 30 de noviembre, así que a todos les contaba los días desde
  // entonces aunque hubieran pedido ayer.
  //
  // El recorte está bien para todo lo demás —el informe de un mes no se asoma a los meses
  // siguientes— pero este cuadro no es del mes: es a hoy, igual que el de cajones, porque
  // sirve para decidir a quién llamar esta semana. Eso se dice en el subtítulo.
  //
  // Se ordena por días sin pedir, de mayor a menor (pedido de Marcos). A igual cantidad de
  // días, primero el que más compraba.
  const sinPedir: ClienteSinPedir[] = clientesSinPedir(ventas, clientes, hoy.toISOString().slice(0, 10))
    .sort((a, b) => b.dias - a.dias || b.unidadesUltimas8Semanas - a.unidadesUltimas8Semanas);
  // Mismo gráfico que en Ventas: ventana móvil de 30 días, pero terminando en el MES DEL
  // INFORME (refDate) y no en hoy — mirando el informe de un mes ya cerrado tiene que
  // mostrar los clientes de ese momento, no los de ahora.
  const clientesPrecioVolumen = clientesPrecioVsVolumen(ventasRep, precios, clientes, lotes, refDate, 30);
  const ultimaSuba = await ultimaSubaPorClienteRecord();
  // Solo los principales: la lista completa de clientes chicos no se decide nada con
  // ella y hace que el informe sea el doble de largo. El resto se resume en una fila.
  const clientesMes = clientesMesConVariacion(ventas, clientes, anioSel, mesSel, 6);

  // ── 2. PRODUCCIÓN ──
  // Todo por MES. Las series diarias se sacaron del informe: un informe mensual que
  // muestra el zigzag de cada día obliga a leer ruido para encontrar la tendencia, que es
  // lo único que se decide una vez por mes.
  // El descarte del mes del informe, con la cámara. Misma función que usa Estadísticas:
  // dos cálculos distintos del mismo descarte darían dos números y nadie sabría cuál mirar.
  const mesesDescarteRep = descartePorFaseMes(lotesRep, movimientos, registrosCamara, 14);
  const descarteMesRep = mesesDescarteRep.find((m) => m.mes === `${anioSel}-${String(mesSel).padStart(2, "0")}`) || null;

  const evoCiclos180 = evolucionCiclos(lotesRep, movimientos, b4m);
  const evoPlantasPaqMes = evolucionPlantasPorPaquete(lotesRep, b180);
  const evoDescartesMes = evolucionDescartes(lotesRep, b180);

  // Pesaje testigo — últimos 180 días hasta el cierre del mes elegido, agregado POR MES
  // (b180 arma 6 buckets mensuales) — antes era un punto por cosecha individual, que con
  // 180 días de datos quedaba ilegible; ahora es un promedio por mes y cultivo. La fecha
  // sintética de cada punto es "YYYY-MM" (mesesISO del bucket), no una cosecha real — así
  // GraficoPesaje (que agrupa/ordena por fecha exacta) colapsa cada bucket a un único punto.
  const puntosPesaje180 = (() => {
    const esRuculaPeso = (v: string) => { const x = String(v || '').toLowerCase(); return x.includes('rucula') || x.includes('rúcula'); };
    const acc = new Map<string, number[]>(); // key = `${bucketIdx}|${cultivo}`
    for (const l of lotesRep) {
      if (l.estado !== 'cosechado' || !l.fecha_cosecha) continue;
      if (!(Number(l.peso_muestra_paquete_gr) > 0 || Number(l.peso_muestra_kg) > 0)) continue;
      const f = new Date(String(l.fecha_cosecha) + 'T12:00:00');
      if (isNaN(f.getTime())) continue;
      const idx = b180.bucketDe(f);
      if (idx < 0 || idx >= b180.nBuckets) continue;
      const cultivo = esRuculaPeso(l.variedad) ? 'rucula' : 'lechuga';
      const peso = Number(l.peso_muestra_paquete_gr) > 0 ? Number(l.peso_muestra_paquete_gr) : Math.round(Number(l.peso_muestra_kg) * 1000);
      const key = `${idx}|${cultivo}`;
      if (!acc.has(key)) acc.set(key, []);
      acc.get(key)!.push(peso);
    }
    const out: { fecha: string; variedad: string; peso_gr: number; paquetes: number }[] = [];
    for (const [key, pesos] of acc) {
      const [idxStr, cultivo] = key.split('|');
      const idx = Number(idxStr);
      out.push({
        fecha: b180.mesesISO[idx],
        variedad: cultivo === 'rucula' ? 'Rúcula' : 'Lechuga',
        peso_gr: Math.round(pesos.reduce((a, b) => a + b, 0) / pesos.length),
        paquetes: 0,
      });
    }
    return out.sort((a, b) => a.fecha.localeCompare(b.fecha));
  })();

  // Productividad por mes — últimos 12 meses hasta el cierre del mes elegido, sumada desde
  // la caché diaria ProductividadDiaria (ver lib/types.ts) en vez de pedirle a CrossChex en
  // vivo acá — CrossChex limita a 1 pedido cada 15 segundos, no da para pedirle 12 meses en
  // cada carga de esta página. La caché la carga /api/cron/productividad-diaria por día.
  // El último día del mes del informe. Es el corte de TODO lo de productividad: la tabla
  // de la tarjeta 3 y la serie de 12 meses del gráfico.
  const ultimoDiaMesSel = new Date(anioSel, mesSel, 0).getDate();
  const NMESES = 12;
  const mesesProd: { anio: number; mes: number; diaHasta?: number }[] = [];
  for (let i = NMESES - 1; i >= 0; i--) {
    const d = new Date(refDate.getFullYear(), refDate.getMonth() - i, 1);
    const esUltimoMes = d.getFullYear() === refDate.getFullYear() && d.getMonth() === refDate.getMonth();
    mesesProd.push({ anio: d.getFullYear(), mes: d.getMonth() + 1, diaHasta: esUltimoMes ? refDate.getDate() : undefined });
  }
  const productividadMensualRep = mesesProd.map(({ anio, mes, diaHasta }) => productividadDeMes(lotesRep, productividadCache, anio, mes, diaHasta));
  const productividadPlantasMensualRep = mesesProd.map(({ anio, mes, diaHasta }) => productividadPlantasDeMes(lotesRep, productividadCache, anio, mes, diaHasta));
  // El gráfico mide lo MISMO que el indicador de arriba: plantas movidas por hora. Antes
  // eran paquetes/hora, que es otra cuenta —deja afuera el trasplante y cuenta el paquete
  // de rúcula como una unidad cuando son tres plantas— así que la tarjeta 3 y este gráfico
  // daban dos números distintos del mismo mes y no había forma de saber cuál mirar.
  // (Marcos, 9-dic-2026.) `productividadMensualRep` se deja calculado: la pantalla de
  // Estadísticas sigue mostrando paquetes/hora, que para empaque es la unidad que importa.
  //
  // La serie sale de tablaProductividad —la MISMA función que arma la tarjeta 3— y no de
  // productividadPlantasDeMes, que cuenta solo cosecha. Si el gráfico usara esa otra, el
  // número del gráfico y el de la tarjeta serían distintos para el mismo mes.
  const serieProd12 = tablaProductividad({
    lotes: lotesRep, movimientos, horas: productividadCache,
    hoy: `${anioSel}-${String(mesSel).padStart(2, '0')}-${String(ultimoDiaMesSel).padStart(2, '0')}`,
    meses: 12,
  });
  const evoProductividad = {
    series: [{ nombre: 'Plantas movidas / hora-hombre', color: '#2563eb', puntos: serieProd12.map((p, i) => [i, Math.round((p.plantasPorHora ?? 0) * 10) / 10] as [number, number]).filter(p => p[1] > 0) }],
    labels: serieProd12.map(p => p.label), hoyIdx: serieProd12.length - 1,
  };

  // Tres meses cortados en el mismo día: cosecha (granel incluido), trasplante y horas.
  // Misma función que la pantalla de estadísticas — si acá se contara distinto, el informe
  // y la pantalla dirían números diferentes del mismo mes.
  // El corte va en el ÚLTIMO DÍA DEL MES DEL INFORME, no en hoy. Mirando el informe de
  // noviembre la tabla mostraba octubre, noviembre y diciembre, con diciembre a medias y
  // en la cabecera: el número grande del informe de un mes era el de otro mes. (Marcos,
  // 9-dic-2026.) Con el mes cerrado el corte es el día 30/31, así que los tres meses se
  // comparan enteros en vez de cortados en el día de hoy.
  const tablaProdRep = tablaProductividad({
    lotes: lotesRep, movimientos, horas: productividadCache,
    hoy: `${anioSel}-${String(mesSel).padStart(2, '0')}-${String(ultimoDiaMesSel).padStart(2, '0')}`,
    meses: 3,
  });

  // ── KPI 1: Ocupación de posiciones — promedio mensual por cultivo, hasta el cierre del mes elegido ──
  // Tres meses. La ocupación se mueve despacio y de a poco: con seis meses, la mitad del
  // ancho del gráfico es historia que ya no se puede cambiar, y el tramo reciente —el
  // único accionable— queda apretado contra el borde derecho. (Marcos, 9-dic-2026.)
  const ocupacionMensualRep = ocupacionMensualPorCultivo(ocupHistRows, ubicaciones, 3, refDate);
  // Plantas perdidas por subocupación este mes — traduce tubos vacíos-día a plantas
  // usando el ciclo F2 ACTUAL del mes elegido como referencia (no un promedio fijo ni
  // un default): un tubo vacío durante todo un ciclo es una cosecha completa perdida.
  // Si el mes no tuvo ninguna cosecha de un cultivo (no hay ciclo real para ese mes),
  // cae a un ciclo de referencia razonable (35d rúcula / 40d lechuga) para no dejar el
  // cálculo en cero solo por falta de dato del ciclo.
  const cicloActualMesRep = cicloMesPromedio(lotesRep, movimientos, refDate);
  const finMesSelStr = new Date(anioSel, mesSel, 0);
  // ── La camioneta, mes contra mes ─────────────────────────────────────────────────
  //
  // Marcos, 18-dic-2026: "lo de la camioneta hagamoslo mensualmente mejor, pasalo al
  // reporte mensual, y pone indicadores de este mes y del anterior".
  //
  // Estaba en el reporte semanal y ahí el número engaña: las unidades por km de una semana
  // dependen de qué clientes tocaron esa semana, no de cómo se está repartiendo. Una
  // semana con La Gallega y otra sin ella no se pueden comparar, y el reporte las ponía
  // una al lado de la otra con una flecha. Al mes eso se promedia solo.
  //
  // Cuando el mes elegido es el que está corriendo, el mes anterior se corta en el MISMO
  // día: comparar 18 días contra 31 da una caída que no existe.
  const camioneta = (() => {
    const dd = (n: number) => String(n).padStart(2, '0');
    const diaCorte = esMesActual ? refDate.getDate() : new Date(anioSel, mesSel, 0).getDate();
    const finAnt = new Date(anioAnteriorNav, mesAnteriorNav, 0).getDate();
    const rango = (a: number, m: number, hastaDia: number) => ({
      desde: `${a}-${dd(m)}-01`,
      hasta: `${a}-${dd(m)}-${dd(Math.min(hastaDia, new Date(a, m, 0).getDate()))}`,
    });
    const rAct = rango(anioSel, mesSel, diaCorte);
    const rAnt = rango(anioAnteriorNav, mesAnteriorNav, esMesActual ? diaCorte : finAnt);

    const unidadesDe = (r: { desde: string; hasta: string }) => {
      const v = ventasEnRango(ventas, precios, clientes, r.desde, r.hasta, lotes);
      return v.rucula.unidades + v.lechuga.unidades + v.albahaca.unidades + v.otros.unidades;
    };
    const arma = (r: { desde: string; hasta: string }) => {
      const km = kmEnRango(registrosKm, VEHICULO_PARTNER, r.desde, r.hasta);
      const u = unidadesDe(r);
      return { km, u, porKm: km > 0 ? Math.round((u / km) * 10) / 10 : null };
    };
    const act = arma(rAct), ant = arma(rAnt);
    const delta = act.porKm !== null && ant.porKm !== null && ant.porKm > 0
      ? Math.round(((act.porKm - ant.porKm) / ant.porKm) * 100) : null;
    return { act, ant, delta, parcial: esMesActual, diaCorte };
  })();

  const plantasPerdidasSubocupacionMes = plantasPerdidasPorSubocupacion(
    ocupHistRows, ubicaciones,
    `${anioSel}-${String(mesSel).padStart(2, '0')}-01`,
    `${anioSel}-${String(mesSel).padStart(2, '0')}-${String(finMesSelStr.getDate()).padStart(2, '0')}`,
    cicloActualMesRep.rucula || 35, cicloActualMesRep.lechuga || 40,
    movimientos, // margen de 24hs post-cosecha: una mesada recién cosechada no es subocupación
  );
  const ocupacionUltimoMesRep = [...ocupacionMensualRep].reverse().find((m) => m.total.pct !== null) ?? null;
  const evoOcupacionCultivoRep = {
    series: [
      { nombre: 'Rúcula', color: '#134e4a', puntos: ocupacionMensualRep.map((m, i) => [i, m.rucula.pct] as [number, number | null]).filter((p): p is [number, number] => p[1] !== null) },
      { nombre: 'Lechuga', color: '#84cc16', puntos: ocupacionMensualRep.map((m, i) => [i, m.lechuga.pct] as [number, number | null]).filter((p): p is [number, number] => p[1] !== null) },
    ],
    labels: ocupacionMensualRep.map((m) => m.label), hoyIdx: ocupacionMensualRep.length - 1,
  };

  // ── KPI 2: Eficiencia Siembra → Cosecha — promedio mensual por cultivo, hasta el cierre del mes elegido ──
  const eficienciaMensualRep = eficienciaSiembraCosechaPorMes(lotesRep, 6, refDate);
  // El global sale del KPI, que promedia SOLO lo medido: la rúcula cosechada por paquete
  // tiene descarte cero por construcción, y meterla en el promedio lo dejaba arriba del 90%
  // aunque la crespa perdiera el 37% de las plantas (ver lib/kpisOperativos.ts).
  const eficienciaUltimoMesRep = (() => {
    for (let i = eficienciaMensualRep.length - 1; i >= 0; i--) {
      const m = eficienciaMensualRep[i];
      if (m.pctGlobal !== null) return { mes: m, pctGlobal: m.pctGlobal };
    }
    return null;
  })();
  const evoEficienciaCultivoRep = {
    series: [
      { nombre: 'Rúcula', color: '#134e4a', puntos: eficienciaMensualRep.map((m, i) => [i, m.rucula.pct] as [number, number | null]).filter((p): p is [number, number] => p[1] !== null) },
      { nombre: 'Lechuga Crespa', color: '#84cc16', puntos: eficienciaMensualRep.map((m, i) => [i, m.lechuga_crespa.pct] as [number, number | null]).filter((p): p is [number, number] => p[1] !== null) },
      { nombre: 'Lechuga Roble', color: '#4d7c0f', puntos: eficienciaMensualRep.map((m, i) => [i, m.lechuga_roble.pct] as [number, number | null]).filter((p): p is [number, number] => p[1] !== null) },
    ],
    labels: eficienciaMensualRep.map((m) => m.label), hoyIdx: eficienciaMensualRep.length - 1,
  };

  // Ciclos promedio por mesada — solo resumen por cultivo y nave (año del mes elegido)
  const capProd = calcularCapacidadProductiva(lotesRep, movimientos, ubicaciones, 'anio', 'todas');
  const resumenCiclos = resumenCiclosPorCultivoYNave(capProd.ciclosMesadas);

  // ── Qué hay que mirar de este informe ────────────────────────────────────────────
  //
  // Va arriba de todo. El informe son cuarenta números bien puestos y eso no dice por
  // dónde empezar: hay que recorrerlo entero para descubrir que lo único raro del mes fue
  // el descarte de cámara. Esto no agrega información —lee los mismos números de abajo—,
  // los ordena por cuánto se movieron.
  const alertasInf = (() => {
    const pp = evoPlantasPaqMes.series[0]?.puntos || [];
    const difNaves = resumenCiclos.flatMap((rc: any) => {
      const n1 = rc.porNave.find((x: any) => x.nave === 1);
      const n2 = rc.porNave.find((x: any) => x.nave === 2);
      if (!n1 || !n2 || !(n1.total > 0) || !(n2.total > 0)) return [];
      return [{ cultivo: rc.cultivo, dias: n2.total - n1.total }];
    });
    const camara = descarteMesRep
      ? (['rucula', 'lechuga_crespa', 'lechuga_roble', 'albahaca'] as const)
          .reduce((a, c) => a + (Number(descarteMesRep[c]?.camara) || 0), 0)
      : 0;
    // El facturado del mes y el del anterior, con el mismo `resumenMesActual` que usa la
    // pantalla de Ventas y el mail. Antes iban en null y por eso el bloque "Qué mirar" del
    // informe de ventas salía siempre vacío: no es que no hubiera nada para avisar, es que
    // no se le pasaba con qué.
    const facturadoDe = (a: number, m: number) => {
      try {
        const ult = new Date(a, m, 0).getDate();
        const r = resumenMesActual(ventasRep, precios, clientes, new Date(a, m - 1, ult, 12), ult, lotes, clavesExtraVenta);
        return Number(r.montoMes) || 0;
      } catch { return 0; }
    };
    const factAct = facturadoDe(anioSel, mesSel);
    const factAnt = facturadoDe(anioAnteriorNav, mesAnteriorNav);

    return alertasDelInforme({
      ventasMes: factAct > 0 ? factAct : null,
      ventasMesAnterior: factAnt > 0 ? factAnt : null,
      // Primer y último punto de la serie de plantas/paquete: es la tendencia del semestre,
      // que es donde el cambio se nota. Mes contra mes se pierde en el ruido.
      plantasPaqPrimero: pp.length > 1 ? pp[0][1] : null,
      plantasPaqUltimo: pp.length > 1 ? pp[pp.length - 1][1] : null,
      descarteCamaraPaq: camara,
      eficienciaPct: eficienciaUltimoMesRep?.pctGlobal ?? null,
      eficienciaObjetivo: OBJETIVOS_MARCE.eficiencia.objetivo ?? null,
      ocupacionPct: ocupacionUltimoMesRep?.total.pct ?? null,
      ocupacionObjetivo: OBJETIVOS_MARCE.ocupacion.objetivo ?? null,
      difNaves,
      // Los que dejaron de pedir, ordenados por lo que compraban: perder al que lleva todas
      // las semanas no es lo mismo que perder al que lleva una vez por mes.
      clientesEnCaida: sinPedir.slice(0, 6).map((c) => `${c.nombre} (${c.dias} días)`),
    });
  })();

  // Solo las alertas del informe que se está mirando. Avisarle a Marcelo que un cliente se
  // está cayendo, o a Juan Pablo que la nave 2 tarda dos días más, es ruido para los dos —
  // y el que recibe ruido deja de leer el bloque entero, incluidas las veces que trae algo
  // suyo. El área la decide lib/alertasInforme.ts, para que el mail filtre igual que acá.
  const alertasVista = alertasInf.filter((a) => a.area === vista);



  // ── 3. STOCKS ──
  const camaraRucula = calcularCamara('rucula', registrosCamara, lotes, ventas);
  const camaraLechugaCrespa = calcularCamara('lechuga_crespa', registrosCamara, lotes, ventas);
  const camaraLechugaRoble = calcularCamara('lechuga_roble', registrosCamara, lotes, ventas);
  const camaraAlbahaca = calcularCamara('albahaca', registrosCamara, lotes, ventas);
  const faltanteRucula = diferenciaAjustesMes('rucula', registrosCamara, lotes, ventas, refDate);
  const faltanteCrespa = diferenciaAjustesMes('lechuga_crespa', registrosCamara, lotes, ventas, refDate);
  const faltanteRoble = diferenciaAjustesMes('lechuga_roble', registrosCamara, lotes, ventas, refDate);
  const faltanteAlbahaca = diferenciaAjustesMes('albahaca', registrosCamara, lotes, ventas, refDate);
  const faltantesStock = [
    { label: 'Rúcula', color: '#134e4a', actual: camaraRucula.stockActual, ajusteMes: faltanteRucula.acumulado },
    { label: 'Lechuga Crespa', color: '#84cc16', actual: camaraLechugaCrespa.stockActual, ajusteMes: faltanteCrespa.acumulado },
    { label: 'Lechuga Roble', color: '#4d7c0f', actual: camaraLechugaRoble.stockActual, ajusteMes: faltanteRoble.acumulado },
    { label: 'Albahaca', color: '#15803d', actual: camaraAlbahaca.stockActual, ajusteMes: faltanteAlbahaca.acumulado },
  ];

  // Uso real vs. uso teórico — Bolsas (Packaging), Semillas y Espuma Fenólica, del MES
  // SELECCIONADO: toma el stock_inicial/compras/stock_final de esa fila puntual de
  // Stocks (anio/mes elegidos), no siempre el mes en curso.
  const driversMesSel = calcularDriversMes(lotes, movimientos, ventas, precios, clientes, anioSel, mesSel);
  const catMatch = (cat: string, kw: string) => String(cat || '').toLowerCase().includes(kw);
  // Cuánto se tiene que despegar el uso real del teórico para que valga la pena
  // mirarlo. Por debajo de esto es merma normal y error de conteo del stock.
  const UMBRAL_DIF_USO_PCT = 10;
  const gruposUso = [
    { titulo: 'Bolsas (Packaging)', kw: 'packaging' },
    { titulo: 'Semillas', kw: 'semilla' },
    { titulo: 'Espuma Fenólica', kw: 'espuma' },
  ].map(({ titulo, kw }) => {
    const arts = articulos.filter(a => a.activo === 'SI' && catMatch(a.categoria, kw));
    const filas = arts.map(art => {
      const stockRow = stocks.find(s => s.id_articulo === art.id_articulo && String(s.anio) === String(anioSel) && String(s.mes) === String(mesSel));
      const usoReal = stockRow ? Number(stockRow.uso_calculado) || 0 : null;
      const usoTeorico = art.formula_uso ? calcularUsoTeorico(art.formula_uso, Number(art.factor_uso) || 0, driversMesSel) : null;
      const diff = usoReal !== null && usoTeorico !== null ? usoReal - usoTeorico : null;
      const pct = diff !== null && usoTeorico ? Math.round((diff / usoTeorico) * 1000) / 10 : null;
      return {
        articulo: art.articulo, unidad: art.unidad_medida, usoReal, usoTeorico, diff, pct,
        detalle: stockRow ? `ini ${fmt(Number(stockRow.stock_inicial) || 0)} + compras ${fmt(Number(stockRow.compras) || 0)} − final ${fmt(Number(stockRow.stock_final) || 0)}` : null,
      };
    }).filter(f => f.usoReal !== null || f.usoTeorico !== null);
    // Se muestran SOLO los que se despegan de la teoría. Un artículo que usa lo que tiene
    // que usar no necesita revisión, y listarlos todos hacía que las tres o cuatro
    // diferencias que importan se perdieran entre veinte filas correctas.
    const grandes = filas.filter(f => f.pct !== null && Math.abs(f.pct) >= UMBRAL_DIF_USO_PCT);
    return { titulo, filas: grandes, revisados: filas.length, sinDatos: filas.filter(f => f.pct === null).length };
  }).filter(g => g.revisados > 0);

  return (
    <>
      <Header user={user} current="estadisticas" />
      <div className="container">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: '8px' }}>
          <div>
            <h1 className="page-title">
              {esVentas ? 'Informe de ventas' : esStocks ? 'Informe de stocks y usos' : 'Informe de operaciones'}
            </h1>
            <p className="page-subtitle">
              {esVentas
                ? 'qué se vendió, a quién y a qué precio — pensado para ver acá y copiar/pegar en un mail'
                : esStocks
                  ? 'qué hay en cámara y si el consumo de insumos da contra la teoría — pensado para ver acá y copiar/pegar en un mail'
                  : 'nave, cosecha y descarte — pensado para ver acá y copiar/pegar en un mail'}
            </p>
          </div>
          <Link href="/estadisticas" style={{ fontSize: '12px', color: '#6b7280', textDecoration: 'none' }}>← Volver a Estadísticas</Link>
        </div>

        {/* Las tres solapas. El informe que no estás mirando tiene que estar a un click y a
            la vista: si hay que saber que existe para encontrarlo, no existe. */}
        <div style={{ display: 'flex', gap: '2px', margin: '12px 0 0', borderBottom: '1px solid #e5e7eb' }}>
          {([['operaciones', 'Operaciones'], ['ventas', 'Ventas'], ['stocks', 'Stocks y usos']] as const).map(([v, txt]) => (
            <Link key={v} href={hrefVista(v)} style={{
              fontSize: '13px', fontWeight: vista === v ? 800 : 500, padding: '7px 16px', textDecoration: 'none',
              color: vista === v ? '#111827' : '#6b7280',
              borderBottom: `2px solid ${vista === v ? '#111827' : 'transparent'}`, marginBottom: '-1px',
            }}>{txt}</Link>
          ))}
        </div>

        {/* Selector de mes */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', margin: '10px 0 4px' }}>
          <Link href={hrefMes(anioAnteriorNav, mesAnteriorNav)} className="btn secondary" style={{ fontSize: '13px', padding: '5px 12px' }}>‹ Mes anterior</Link>
          <span style={{ fontSize: '15px', fontWeight: 800, color: '#111827', minWidth: '160px', textAlign: 'center' }}>{nombre}</span>
          {haySiguiente
            ? <Link href={hrefMes(anioSiguienteNav, mesSiguienteNav)} className="btn secondary" style={{ fontSize: '13px', padding: '5px 12px' }}>Mes siguiente ›</Link>
            : <span className="btn secondary" style={{ fontSize: '13px', padding: '5px 12px', opacity: 0.4, cursor: 'not-allowed' }}>Mes siguiente ›</span>}
          {!esMesActual && <span style={{ fontSize: '11px', color: '#9ca3af' }}>(mes cerrado — no incluye datos posteriores)</span>}
        </div>

        <CopiarInformeBoton contenedorId="informe-contenido" />

        {/* Todo lo de acá para abajo es lo que copia el botón de arriba — ver
            CopiarInformeBoton: clona este div, convierte los gráficos SVG a imagen PNG
            (los mails no renderizan SVG de forma confiable) y lo manda al portapapeles
            como HTML enriquecido, para pegar directo en Gmail/Outlook con Ctrl+V. */}
        <div id="informe-contenido">

        {/* ══ LO QUE HAY QUE MIRAR ══
            Lo primero de la pantalla, arriba hasta de los KPIs. Estaba debajo del bloque
            de indicadores, que son cuatro tarjetas con gráficos: para llegar acá había que
            pasar por todo eso, y lo que decide si vale la pena leer el informe es
            justamente esto. Si el informe no dice por dónde empezar, se lee entero o no se
            lee — y con esa altura de scroll, no se lee. (Marcos, 9-dic-2026.)

            No agrega información: lee los mismos números de abajo. Por eso puede ir
            primero sin que falte contexto. */}
        <div style={{ border: `2px solid ${alertasVista.some(a => a.nivel === 'alta') ? '#fecaca' : '#e5e7eb'}`,
          background: alertasVista.some(a => a.nivel === 'alta') ? '#fef2f2' : '#fafafa',
          borderRadius: '10px', padding: '13px 15px', marginBottom: '16px' }}>
          <p style={{ margin: '0 0 7px', fontSize: '13px', fontWeight: 800, color: '#374151', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
            Qué mirar de este mes
          </p>
          {alertasVista.length === 0 ? (
            <p style={{ margin: 0, fontSize: '13px', color: '#166534' }}>
              ✓ Nada se movió fuera de lo normal. El mes se puede leer tranquilo.
            </p>
          ) : (
            <ul style={{ margin: 0, paddingLeft: '18px' }}>
              {alertasVista.map((a, i) => (
                <li key={i} style={{ marginBottom: '5px', fontSize: '13px', lineHeight: 1.5 }}>
                  <strong style={{ color: a.nivel === 'alta' ? '#991b1b' : a.nivel === 'media' ? '#92400e' : '#1d4ed8' }}>
                    {a.titulo}
                  </strong>
                  {a.detalle && <span style={{ color: '#6b7280' }}> — {a.detalle}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>



        {/* ── Lo de acá abajo es el informe de OPERACIONES ──────────────────────────
            Se oculta entero en la vista de ventas en vez de vivir en otro archivo: ver el
            comentario de `Vista` arriba — los dos informes salen de los mismos cálculos a
            propósito, para que no puedan decir cosas distintas del mismo mes. */}
        {vista === 'operaciones' && (<>
        {/* ══ INDICADORES OPERATIVOS MARCE — mismos 3 KPIs que en Estadísticas, acá
            recalculados hasta el cierre del mes elegido ══ */}
        {/* Fondo blanco y sin degradados: este bloque se copia y se pega en un mail, y los
            degradados no sobreviven al pegado — quedaba un rectángulo gris con texto
            blanco encima, ilegible. */}
        <div style={{ background: 'white', border: '1px solid #e5e7eb', borderRadius: '10px', padding: '16px 16px 18px', margin: '14px 0 18px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '10px', marginBottom: '16px' }}>
            <div>
              <p style={{ margin: 0, fontSize: '11px', fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.6px' }}>KPIs de gestión — {nombre}</p>
              <h2 style={{ margin: '2px 0 0', fontSize: '20px', fontWeight: 800, color: '#111827' }}>Indicadores Operativos Marce</h2>
            </div>
            <Link href="/produccion/puesto" style={{ fontSize: '12px', color: '#1d4ed8', textDecoration: 'underline', fontWeight: 600, whiteSpace: 'nowrap' }}>
              Ver descripción completa del puesto →
            </Link>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '14px' }}>
            <div style={{ ...cardStyle, margin: 0, border: '1px solid #f3f4f6' }}>
              <p style={{ margin: '0 0 2px', fontSize: '12.5px', fontWeight: 700 }}>1. Ocupación de posiciones</p>
              <p style={{ margin: '0 0 6px', fontSize: '11px', color: '#9ca3af' }}>Objetivo: {OBJETIVOS_MARCE.ocupacion.objetivo}% promedio mensual, por cultivo</p>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', marginBottom: '6px' }}>
                <strong style={{ fontSize: '28px', color: ocupacionUltimoMesRep?.total.pct !== null && ocupacionUltimoMesRep?.total.pct !== undefined ? (ocupacionUltimoMesRep.total.pct >= (OBJETIVOS_MARCE.ocupacion.objetivo ?? 95) ? '#059669' : '#d97706') : '#9ca3af' }}>
                  {ocupacionUltimoMesRep?.total.pct !== null && ocupacionUltimoMesRep?.total.pct !== undefined ? `${ocupacionUltimoMesRep.total.pct}%` : '—'}
                </strong>
                <span style={{ fontSize: '11px', color: '#9ca3af' }}>{ocupacionUltimoMesRep?.label ?? 'sin datos'}</span>
              </div>
              <CumplimientoObjetivo valor={ocupacionUltimoMesRep?.total.pct} kpi={OBJETIVOS_MARCE.ocupacion} />
              {ocupacionUltimoMesRep && (
                <p style={{ margin: '0 0 6px', fontSize: '11px', color: '#6b7280' }}>
                  Rúcula {ocupacionUltimoMesRep.rucula.pct ?? '—'}% · Lechuga {ocupacionUltimoMesRep.lechuga.pct ?? '—'}%
                </p>
              )}
              {plantasPerdidasSubocupacionMes.total > 0 && (
                <p style={{ margin: '0 0 10px', fontSize: '11px', color: '#b45309' }} title="Tubos vacíos del mes convertidos a plantas, usando el ciclo F2 actual de este mes como referencia — un tubo vacío durante todo un ciclo es una cosecha completa que no se hizo">
                  🌱 ~<strong>{plantasPerdidasSubocupacionMes.total.toLocaleString('es-AR')}</strong> plantas perdidas por subocupación este mes (Rúcula {plantasPerdidasSubocupacionMes.rucula.toLocaleString('es-AR')} · Lechuga {plantasPerdidasSubocupacionMes.lechuga.toLocaleString('es-AR')})
                </p>
              )}
              {evoOcupacionCultivoRep.series.some((s) => s.puntos.length > 0)
                ? <GraficoEvolucion series={evoOcupacionCultivoRep.series} labels={evoOcupacionCultivoRep.labels} hoyIdx={evoOcupacionCultivoRep.hoyIdx} unidad="%" yMin={50} yMax={100} />
                : <p style={{ color: '#9ca3af', fontSize: '12px', textAlign: 'center', padding: '16px' }}>Sin histórico de ocupación todavía.</p>}
              <Link href="/ocupacion" style={{ fontSize: '11px', color: '#2563eb', textDecoration: 'none', fontWeight: 600, display: 'inline-block', marginTop: '8px' }}>Ver detalle en Ocupación →</Link>
            </div>

            <div style={{ ...cardStyle, margin: 0, border: '1px solid #f3f4f6' }}>
              <p style={{ margin: '0 0 2px', fontSize: '12.5px', fontWeight: 700 }}>2. Eficiencia Siembra → Cosecha</p>
              <p style={{ margin: '0 0 6px', fontSize: '11px', color: '#9ca3af' }}>% que llega vivo a cosecha</p>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', marginBottom: '6px' }}>
                <strong style={{ fontSize: '28px', color: '#111827' }}>{eficienciaUltimoMesRep ? `${eficienciaUltimoMesRep.pctGlobal}%` : '—'}</strong>
                <span style={{ fontSize: '11px', color: '#9ca3af' }}>{eficienciaUltimoMesRep?.mes.label ?? 'sin datos'}</span>
              </div>
              <CumplimientoObjetivo valor={eficienciaUltimoMesRep?.pctGlobal} kpi={OBJETIVOS_MARCE.eficiencia} />
              {eficienciaUltimoMesRep && (
                <>
                <p style={{ margin: '0 0 4px', fontSize: '11px', color: '#6b7280' }}>
                  {(['rucula','lechuga_crespa','lechuga_roble'] as const).map((c, i) => {
                    const nombre = c === 'rucula' ? 'Rúcula' : c === 'lechuga_crespa' ? 'Crespa' : 'Roble';
                    const d = eficienciaUltimoMesRep.mes[c];
                    return (
                      <span key={c}>
                        {i > 0 ? ' · ' : ''}{nombre}{' '}
                        {d.pct !== null
                          ? <strong style={{ color: d.pct < 85 ? '#dc2626' : '#111827' }}>{d.pct}%</strong>
                          : <span style={{ color: '#9ca3af' }}>no se mide</span>}
                      </span>
                    );
                  })}
                </p>
                {/* Esta no se saca aunque sobren aclaraciones: sin ella el numero se lee
                    como si cubriera todo el volumen del mes, y no lo cubre. Es la unica
                    que cambia lo que el numero significa. */}
                {eficienciaUltimoMesRep.mes.pctSinMedir > 0 && (
                  <p style={{ margin: '0 0 10px', fontSize: '10.5px', color: '#b45309', lineHeight: 1.4 }}>
                    No cubre el {eficienciaUltimoMesRep.mes.pctSinMedir}% del volumen: lo cosechado por paquete no se mide.
                  </p>
                )}
                </>
              )}
              {evoEficienciaCultivoRep.series.some((s) => s.puntos.length > 0)
                ? <GraficoEvolucion series={evoEficienciaCultivoRep.series} labels={evoEficienciaCultivoRep.labels} hoyIdx={evoEficienciaCultivoRep.hoyIdx} unidad="%" yMin={0} yMax={100} />
                : <p style={{ color: '#9ca3af', fontSize: '12px', textAlign: 'center', padding: '16px' }}>Sin lotes cosechados en el período.</p>}
              <Link href="/estadisticas#descarte-por-fase" style={{ fontSize: '11px', color: '#2563eb', textDecoration: 'none', fontWeight: 600, display: 'inline-block', marginTop: '8px' }}>Ver desglose de descarte por fase →</Link>
            </div>

            {/* ── Descarte del mes, con la cámara adentro ──────────────────────────────
                La eficiencia de arriba mide SIEMPRE las tres etapas de cultivo y deja la
                cámara afuera a propósito: son plantas que no llegaron vs. producto
                terminado que se tiró, y mezclarlos da un número que no significa nada.
                Pero dejar la cámara sin informar hacía que el descarte más caro —el que ya
                pagó semilla, agua, cosecha y empaque— no apareciera en ningún lado del
                informe del mes. Va acá, en su propio bloque y en su propia unidad. */}
            <div style={{ ...cardStyle, margin: 0, border: '1px solid #f3f4f6' }}>
              <p style={{ margin: '0 0 2px', fontSize: '12.5px', fontWeight: 700 }}>
                2b. Descarte del mes <span style={{ fontWeight: 800, color: '#b45309' }}>— todo en PLANTAS</span>
              </p>
              {/* ── Todo en plantas ──────────────────────────────────────────────────
                  Marcos, 9-dic-2026: "ponelo en cantidad de plantas". La cámara venía en
                  PAQUETES y las tres etapas en plantas, en la misma tabla y sin forma de
                  sumarlas: en rúcula un paquete son 3 plantas, así que la columna mostraba
                  un tercio de la pérdida y al lado de las otras parecía chica. Ahora las
                  cinco columnas son plantas y hay un total, que es el número que se busca
                  cuando se mira esta tabla: cuántas plantas perdió el mes. */}
              {/* Qué es cada columna, escrito. Marcos, 9-dic-2026: "lo de descartes no
                  está claro, y no sé si los números están bien, y si están por plantas o
                  paquetes". Las cinco columnas son plantas —la cámara se convierte— y cada
                  una se nombra por el momento en que se perdió la planta, que es lo que
                  decide a quién preguntarle. */}
              <ul style={{ margin: '0 0 9px', paddingLeft: '15px', fontSize: '10.5px', color: '#6b7280', lineHeight: 1.6 }}>
                <li><strong>Plantín→F1, F1→F2, F2→Cosecha</strong>: plantas que no pasaron a la etapa siguiente.</li>
                <li><strong>Cámara</strong>: paquetes ya armados que se tiraron, pasados a plantas (en rúcula 1 paq = {POSPAQ} pl). Es el descarte más caro: ya pagó semilla, agua, cosecha y empaque.</li>
                <li><strong>De baja</strong>: lotes que se perdieron enteros, sin cosechar ni una unidad. No es descarte de cosecha y por eso no ensucia la eficiencia de al lado.</li>
              </ul>
              {!descarteMesRep ? (
                <p style={{ color: '#9ca3af', fontSize: '12px' }}>Sin descarte cargado en el mes.</p>
              ) : (
                (() => {
                  const CULTIVOS = ['rucula', 'lechuga_crespa', 'lechuga_roble', 'albahaca'] as const;
                  const NOM = { rucula: 'Rúcula', lechuga_crespa: 'Crespa', lechuga_roble: 'Roble', albahaca: 'Albahaca' };
                  // En rúcula el paquete son 3 plantas; en lechuga y albahaca el paquete ES
                  // una planta. Sin convertir, la columna de cámara suma peras con manzanas.
                  const aPlantas = (c: typeof CULTIVOS[number], paq: number) => Math.round(paq * (c === 'rucula' ? POSPAQ : 1));
                  const filas = CULTIVOS.map((c) => {
                    const d = descarteMesRep[c];
                    const camara = aPlantas(c, d.camara);
                    const bajas = Math.round(bajasTotal(d));
                    return {
                      c, nom: NOM[c],
                      plantinF1: Math.round(d.plantinF1), f1F2: Math.round(d.f1F2), f2Cosecha: Math.round(d.f2Cosecha),
                      camara, bajas,
                      total: Math.round(d.plantinF1) + Math.round(d.f1F2) + Math.round(d.f2Cosecha) + camara + bajas,
                    };
                  }).filter((f) => f.total > 0);
                  if (filas.length === 0) return <p style={{ color: '#9ca3af', fontSize: '12px' }}>Sin descarte cargado en el mes.</p>;
                  const sum = (k: 'plantinF1' | 'f1F2' | 'f2Cosecha' | 'camara' | 'bajas' | 'total') => filas.reduce((a, f) => a + f[k], 0);
                  const N = (v: number) => v > 0 ? v.toLocaleString('es-AR') : <span style={{ color: '#e5e7eb' }}>—</span>;
                  const th: React.CSSProperties = { textAlign: 'right', padding: '4px 5px', fontWeight: 600 };
                  const td: React.CSSProperties = { padding: '5px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' };
                  return (
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
                      <thead>
                        <tr style={{ color: '#9ca3af', fontSize: '10px', textTransform: 'uppercase', letterSpacing: '0.3px' }}>
                          <th style={{ textAlign: 'left', padding: '4px 5px', fontWeight: 600 }}>Cultivo</th>
                          <th style={th}>Plantín<br />→F1</th>
                          <th style={th}>F1<br />→F2</th>
                          <th style={th}>F2<br />→Cosecha</th>
                          <th style={{ ...th, color: '#b45309' }}>Cámara</th>
                          <th style={{ ...th, color: '#6b7280' }}>De baja</th>
                          <th style={{ ...th, color: '#374151' }}>Total</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filas.map((f) => (
                          <tr key={f.c} style={{ borderTop: '1px solid #f3f4f6' }}>
                            <td style={{ padding: '5px' }}>{f.nom}</td>
                            <td style={td}>{N(f.plantinF1)}</td>
                            <td style={td}>{N(f.f1F2)}</td>
                            <td style={td}>{N(f.f2Cosecha)}</td>
                            <td style={{ ...td, color: f.camara > 0 ? '#b45309' : undefined, fontWeight: f.camara > 0 ? 700 : 400 }}>{N(f.camara)}</td>
                            <td style={{ ...td, color: f.bajas > 0 ? '#6b7280' : undefined }}>{N(f.bajas)}</td>
                            <td style={{ ...td, fontWeight: 700 }}>{N(f.total)}</td>
                          </tr>
                        ))}
                      </tbody>
                      {/* El total es el número que se busca al mirar esta tabla: cuántas
                          plantas perdió el mes. Sin él hay que sumar veinte celdas de
                          cabeza, y nadie lo hace. */}
                      <tfoot>
                        <tr style={{ borderTop: '2px solid #e5e7eb', fontWeight: 700 }}>
                          <td style={{ padding: '6px 5px' }}>Total</td>
                          <td style={td}>{N(sum('plantinF1'))}</td>
                          <td style={td}>{N(sum('f1F2'))}</td>
                          <td style={td}>{N(sum('f2Cosecha'))}</td>
                          <td style={{ ...td, color: '#b45309' }}>{N(sum('camara'))}</td>
                          <td style={{ ...td, color: '#6b7280' }}>{N(sum('bajas'))}</td>
                          <td style={{ ...td, fontSize: '13px' }}>{N(sum('total'))}</td>
                        </tr>
                      </tfoot>
                    </table>
                  );
                })()
              )}
              {/* Dónde se perdió la plata, en una línea. La tabla tiene veinte celdas y el
                  que la mira quiere saber una sola cosa: cuál de las cinco columnas explica
                  el mes. Sin esto hay que compararlas de memoria. */}
              {descarteMesRep && (() => {
                const CULT = ['rucula', 'lechuga_crespa', 'lechuga_roble', 'albahaca'] as const;
                const NOMC = { rucula: 'rúcula', lechuga_crespa: 'crespa', lechuga_roble: 'roble', albahaca: 'albahaca' };
                const aPl = (c: typeof CULT[number], paq: number) => Math.round(paq * (c === 'rucula' ? POSPAQ : 1));
                const cubos = [
                  { nom: 'plantinera (plantín→F1)', v: CULT.reduce((a, c) => a + Math.round(descarteMesRep[c].plantinF1), 0) },
                  { nom: 'el paso de F1 a F2', v: CULT.reduce((a, c) => a + Math.round(descarteMesRep[c].f1F2), 0) },
                  { nom: 'la cosecha', v: CULT.reduce((a, c) => a + Math.round(descarteMesRep[c].f2Cosecha), 0) },
                  { nom: 'la cámara (producto terminado)', v: CULT.reduce((a, c) => a + aPl(c, descarteMesRep[c].camara), 0) },
                  { nom: 'lotes dados de baja enteros', v: CULT.reduce((a, c) => a + Math.round(bajasTotal(descarteMesRep[c])), 0) },
                ];
                const total = cubos.reduce((a, c) => a + c.v, 0);
                if (total <= 0) return null;
                const mayor = [...cubos].sort((a, b) => b.v - a.v)[0];
                const porCultivo = CULT.map((c) => ({
                  nom: NOMC[c],
                  v: Math.round(descarteMesRep[c].plantinF1) + Math.round(descarteMesRep[c].f1F2) + Math.round(descarteMesRep[c].f2Cosecha)
                    + aPl(c, descarteMesRep[c].camara) + Math.round(bajasTotal(descarteMesRep[c])),
                })).sort((a, b) => b.v - a.v)[0];
                return (
                  <Conclusion>
                    {`${fmt(total)} plantas perdidas en el mes. El ${Math.round((mayor.v / total) * 100)}% se fue en ${mayor.nom} `
                      + `(${fmt(mayor.v)} plantas), y el cultivo que más perdió fue ${porCultivo.nom} con ${fmt(porCultivo.v)}. `
                      + 'Son plantas, no paquetes: la cámara ya viene convertida.'}
                  </Conclusion>
                );
              })()}
              <Link href="/estadisticas#descarte-por-fase" style={{ fontSize: '11px', color: '#2563eb', textDecoration: 'none', fontWeight: 600, display: 'inline-block', marginTop: '8px' }}>Ver la evolución mes a mes →</Link>
            </div>

            {/* Productividad ocupa la fila entera. En una columna de 280px la tabla tiene
                cuatro columnas de números y dos avisos de texto: cada celda se parte en dos
                renglones, el bloque se estira a lo alto y la fila de al lado queda vacía.
                Es la misma tabla, acostada en vez de parada. */}
            <div style={{ ...cardStyle, margin: 0, border: '1px solid #f3f4f6', gridColumn: '1 / -1' }}>
              <p style={{ margin: '0 0 2px', fontSize: '12.5px', fontWeight: 700 }}>3. Productividad de empleados</p>
              <p style={{ margin: '0 0 8px', fontSize: '11px', color: '#9ca3af' }}>Cosecha y trasplante contra horas-hombre · últimos 3 meses.</p>
              <CumplimientoObjetivo valor={tablaProdRep[tablaProdRep.length - 1]?.plantasPorHora ?? null} kpi={OBJETIVOS_MARCE.productividad} />
              <div style={{ marginTop: '8px' }}>
                <ProductividadTabla meses={tablaProdRep} />
              </div>
              <a href="#productividad-paq" style={{ fontSize: '11px', color: '#2563eb', textDecoration: 'none', fontWeight: 600, display: 'inline-block', marginTop: '8px' }}>Ver la evolución mes a mes ↓</a>
            </div>
          </div>
        </div>


        {/* ══ 2. PRODUCCIÓN ══ */}
        <h2 id="produccion" style={tituloSeccion}>1. Producción</h2>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(380px, 1fr))', gap: '14px', marginBottom: '14px' }}>
          <div style={cardStyle}>
            <p className="card-title" style={{ margin: '0 0 2px' }}>Evolución de ciclo</p>
            <p className="card-sub" style={{ margin: '0 0 10px' }}>Días de fase 2 promedio, por mes · últimos 4 meses</p>
            <GraficoEvolucion series={evoCiclos180.series} labels={evoCiclos180.labels} hoyIdx={evoCiclos180.hoyIdx} />
            <Conclusion>
              {tendenciaSeries(evoCiclos180.series, ' d')}
              {'. '}
              Menos días de fase 2 es más vueltas de mesada por año, que es lo que multiplica todo lo demás.
            </Conclusion>
          </div>
          <div id="productividad-paq" style={{ ...cardStyle, scrollMarginTop: '16px' }}>
            <p className="card-title" style={{ margin: '0 0 2px' }}>Productividad — plantas movidas / hora-hombre</p>
            <p className="card-sub" style={{ margin: '0 0 10px' }}>Por mes · últimos 12 meses · el mismo número del indicador 3</p>
            {evoProductividad.series[0].puntos.length > 0
              ? <>
                  <GraficoEvolucion series={evoProductividad.series} labels={evoProductividad.labels} hoyIdx={evoProductividad.hoyIdx} unidad=" pl/h" />
                  <Conclusion>
                    {tendenciaSeries(evoProductividad.series, ' pl/h', 1)}
                    {'. '}
                    Cosechadas más trasplantadas por cada hora pagada: sube con mejor organización del trabajo, no con más gente.
                  </Conclusion>
                </>
              : <p style={{ color: '#9ca3af', fontSize: '13px', textAlign: 'center', padding: '20px' }}>Sin datos de CrossChex disponibles para este período.</p>}
          </div>
          <div style={cardStyle}>
            <p className="card-title" style={{ margin: '0 0 2px' }}>Evolución de pesaje testigo — últimos 180 días</p>
            <p className="card-sub" style={{ margin: '0 0 10px' }}>Gramos por paquete, por mes</p>
            <GraficoPesaje puntos={puntosPesaje180} escala="mes" />
            <Conclusion>
              {(() => {
                const porCultivo = new Map<string, { primero: number; ultimo: number; mes: string }>();
                for (const p of [...puntosPesaje180].sort((a, b) => a.fecha.localeCompare(b.fecha))) {
                  const prev = porCultivo.get(p.variedad);
                  if (!prev) porCultivo.set(p.variedad, { primero: p.peso_gr, ultimo: p.peso_gr, mes: p.fecha });
                  else { prev.ultimo = p.peso_gr; prev.mes = p.fecha; }
                }
                const partes = [...porCultivo.entries()].map(([v, d]) => `${v} ${Math.round(d.primero)} → ${Math.round(d.ultimo)} g`);
                return partes.length ? `${partes.join(' · ')}. El peso del paquete es lo que el cliente recibe de más o de menos por el mismo precio.` : '';
              })()}
            </Conclusion>
          </div>
          <div style={cardStyle}>
            <p className="card-title" style={{ margin: '0 0 2px' }}>Plantas por paquete</p>
            <p className="card-sub" style={{ margin: '0 0 10px' }}>Rúcula · promedio por mes · últimos 6 meses</p>
            <GraficoEvolucion series={evoPlantasPaqMes.series} labels={evoPlantasPaqMes.labels} hoyIdx={evoPlantasPaqMes.hoyIdx} unidad=" pl/paq" yMin={1} yMax={4} />
            <Conclusion>
              {tendenciaSeries(evoPlantasPaqMes.series, ' pl/paq', 2)}
              {'. '}
              Cuantas menos plantas entran en un paquete, más pesada viene cada una: es el mismo paquete con menos material.
            </Conclusion>
          </div>
        </div>

        {/* ── Descarte y ciclo, uno al lado del otro ─────────────────────────────────
            Pedido de Marcos (9-dic-2026). Van juntos porque se leen juntos: un mes con
            más descarte y más días de ciclo es la misma historia contada por dos lados, y
            con la tabla de ciclos a lo ancho debajo de todo había que acordarse del otro
            número para cruzarlos. */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: '14px', marginBottom: '14px', alignItems: 'start' }}>
          <div style={cardStyle}>
            <p className="card-title" style={{ margin: '0 0 2px' }}>Descartes de lechuga</p>
            <p className="card-sub" style={{ margin: '0 0 10px' }}>Plantas de diferencia entre lo estimado y lo cosechado, por mes</p>
            <GraficoEvolucion series={evoDescartesMes.series} labels={evoDescartesMes.labels} hoyIdx={evoDescartesMes.hoyIdx} unidad=" pl" />
            <Conclusion>
              {tendenciaSeries(evoDescartesMes.series, ' pl')}
              {'. '}
              Es la brecha entre lo que se plantó y lo que llegó a venderse: cada planta de esa diferencia se pagó y no se cobró.
            </Conclusion>
          </div>

          <div style={{ ...cardStyle, marginBottom: 0 }}>
            <p className="card-title" style={{ margin: '0 0 2px' }}>Ciclo por nave</p>
            <p className="card-sub" style={{ margin: '0 0 12px' }}>Días de fase 2 promedio por cultivo y nave · año del mes elegido</p>
            <BarrasCiclo resumen={resumenCiclos} />
            {/* El detalle, plegado. Estorba todos los días menos el día que alguien discute
                un número, y ese día está acá. */}
            <details style={{ marginTop: '12px' }}>
              <summary style={{ cursor: 'pointer', fontSize: '11.5px', color: '#2563eb', fontWeight: 600 }}>
                Ver el detalle: F1, días totales, plantas por paquete y peso
              </summary>
              <div style={{ marginTop: '10px' }}>
          {resumenCiclos.length === 0 ? (
            <p style={{ color: '#9ca3af', fontSize: '13px', textAlign: 'center', padding: '20px' }}>Sin datos de cosechas registradas.</p>
          ) : resumenCiclos.map(rc => (
            <div key={rc.cultivo} style={{ marginBottom: '14px' }}>
              <p style={{ margin: '0 0 6px', fontSize: '13px', fontWeight: 700, color: rc.cultivo === 'Lechuga' ? '#4d7c0f' : '#166534' }}>
                {rc.cultivo === 'Lechuga' ? '🥬' : '🌿'} {rc.cultivo}
              </p>
              <table style={{ fontSize: '12px', width: '100%', maxWidth: '560px' }}>
                <thead><tr>
                  <th style={{ textAlign: 'left' }}>Nave</th>
                  {rc.cultivo === 'Lechuga' && <th style={{ textAlign: 'right' }}>F1 prom.</th>}
                  <th style={{ textAlign: 'right' }}>Ciclo F2 prom.</th>
                  <th style={{ textAlign: 'right' }}>Días totales</th>
                  <th style={{ textAlign: 'right' }}>Plantas/paq.</th>
                  <th style={{ textAlign: 'right' }}>Peso prom.</th>
                  <th style={{ textAlign: 'right', color: '#9ca3af' }}>N cosechas</th>
                </tr></thead>
                <tbody>
                  {rc.porNave.map(n => (
                    <tr key={n.nave} style={{ borderBottom: '1px solid #f3f4f6' }}>
                      <td><span style={{ background: n.nave === 1 ? '#881337' : '#7c3aed', color: 'white', padding: '1px 7px', borderRadius: '4px', fontSize: '11px', fontWeight: 700 }}>N{n.nave}</span></td>
                      {rc.cultivo === 'Lechuga' && <td style={{ textAlign: 'right' }}>{n.f1 > 0 ? n.f1 + 'd' : '—'}</td>}
                      <td style={{ textAlign: 'right', fontWeight: 700 }}>{n.f2 > 0 ? n.f2 + 'd' : '—'}</td>
                      <td style={{ textAlign: 'right' }}>{n.total > 0 ? n.total + 'd' : '—'}</td>
                      <td style={{ textAlign: 'right' }}>{n.plantasPorPaq > 0 ? n.plantasPorPaq : '—'}</td>
                      <td style={{ textAlign: 'right', color: '#ea580c' }}>{n.peso > 0 ? n.peso + 'g' : '—'}</td>
                      <td style={{ textAlign: 'right', color: '#9ca3af' }}>{n.n}</td>
                    </tr>
                  ))}
                  <tr style={{ background: '#f8fafc', fontWeight: 700 }}>
                    <td>Total {rc.cultivo}</td>
                    {rc.cultivo === 'Lechuga' && <td style={{ textAlign: 'right' }}>{rc.total.f1 > 0 ? rc.total.f1 + 'd' : '—'}</td>}
                    <td style={{ textAlign: 'right' }}>{rc.total.f2 > 0 ? rc.total.f2 + 'd' : '—'}</td>
                    <td style={{ textAlign: 'right' }}>{rc.total.total > 0 ? rc.total.total + 'd' : '—'}</td>
                    <td style={{ textAlign: 'right' }}>{rc.total.plantasPorPaq > 0 ? rc.total.plantasPorPaq : '—'}</td>
                    <td style={{ textAlign: 'right', color: '#ea580c' }}>{rc.total.peso > 0 ? rc.total.peso + 'g' : '—'}</td>
                    <td style={{ textAlign: 'right', color: '#9ca3af' }}>{rc.total.n}</td>
                  </tr>
                  {/* La diferencia entre naves es lo único de esta tabla sobre lo que se
                      puede hacer algo: si una nave tarda más con el mismo cultivo, hay un
                      motivo físico que se puede ir a buscar. Por eso va como fila propia. */}
                  {(() => {
                    const n1 = rc.porNave.find((x: any) => x.nave === 1);
                    const n2 = rc.porNave.find((x: any) => x.nave === 2);
                    if (!n1 || !n2) return null;
                    const dif = (a: number, b: number) => (a > 0 && b > 0 ? a - b : null);
                    const celda = (d: number | null, suf: string, umbral: number) => {
                      if (d === null) return <td style={{ textAlign: 'right', color: '#9ca3af' }}>—</td>;
                      const fuerte = Math.abs(d) >= umbral;
                      return (
                        <td style={{ textAlign: 'right', fontWeight: fuerte ? 800 : 600, color: fuerte ? '#b91c1c' : '#6b7280' }}>
                          {d > 0 ? '+' : d < 0 ? '−' : ''}{Math.abs(d)}{suf}
                        </td>
                      );
                    };
                    const dF2 = dif(n1.f2, n2.f2);
                    return (
                      <tr style={{ borderTop: '2px solid #e5e7eb' }}>
                        <td style={{ fontWeight: 700, color: '#374151' }}>Diferencia N1 − N2</td>
                        {rc.cultivo === 'Lechuga' && celda(dif(n1.f1, n2.f1), 'd', 2)}
                        {celda(dF2, 'd', 2)}
                        {celda(dif(n1.total, n2.total), 'd', 2)}
                        {celda(dif(n1.plantasPorPaq, n2.plantasPorPaq), '', 1)}
                        {celda(dif(n1.peso, n2.peso), 'g', 15)}
                        <td></td>
                      </tr>
                    );
                  })()}
                </tbody>
              </table>
              <Conclusion>
                {(() => {
                  const n1 = rc.porNave.find((x: any) => x.nave === 1);
                  const n2 = rc.porNave.find((x: any) => x.nave === 2);
                  if (!n1 || !n2 || !(n1.f2 > 0) || !(n2.f2 > 0)) return `${rc.cultivo}: no hay cosechas suficientes en las dos naves para comparar.`;
                  const d = n1.f2 - n2.f2;
                  if (Math.abs(d) < 2) return `${rc.cultivo}: las dos naves van parejas en ciclo (${n1.f2}d y ${n2.f2}d). No hay nada que perseguir acá.`;
                  const lenta = d > 0 ? 1 : 2, rapida = d > 0 ? 2 : 1;
                  return `${rc.cultivo}: la nave ${lenta} tarda ${Math.abs(d)} días más que la nave ${rapida} (${n1.f2}d vs ${n2.f2}d). Con el mismo cultivo esa diferencia es física —luz, temperatura o solución—, y son vueltas de mesada que se pierden todos los meses.`;
                })()}
              </Conclusion>
            </div>
          ))}
              </div>
            </details>
          </div>
        </div>

        {/* ══ LA CAMIONETA ══
            Vino del reporte semanal (Marcos, 18-dic-2026). Acá el número significa algo:
            al mes se promedian las semanas con La Gallega y las que no, que es lo que
            hacía incomparables los números semanales. */}
        <h2 style={tituloSeccion}>Reparto</h2>
        <div style={{ ...cardStyle, marginBottom: '14px' }}>
          <p className="card-title" style={{ margin: '0 0 2px' }}>Camioneta</p>
          <p className="card-sub" style={{ margin: '0 0 12px' }}>
            Cuántas unidades se repartieron por kilómetro recorrido. Más es mejor: el mismo viaje rindió más.
            La lectura del odómetro se carga los viernes desde el Panel.
            {camioneta.parcial && <> Este mes va hasta el día {camioneta.diaCorte}, y el anterior se corta en el mismo día para que se puedan comparar.</>}
          </p>
          {!(camioneta.act.km > 0) ? (
            <p style={{ margin: 0, fontSize: '13px', color: '#6b7280' }}>
              Sin lecturas del odómetro en este mes. Sin ese número no se puede saber cuánto se recorrió.
            </p>
          ) : (
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid #e5e7eb' }}>
                  <th style={{ textAlign: 'left', padding: '5px 4px', fontSize: '10.5px', color: '#6b7280', textTransform: 'uppercase' }}>&nbsp;</th>
                  <th style={{ textAlign: 'right', padding: '5px 4px', fontSize: '10.5px', color: '#6b7280', textTransform: 'uppercase' }}>Este mes</th>
                  <th style={{ textAlign: 'right', padding: '5px 4px', fontSize: '10.5px', color: '#6b7280', textTransform: 'uppercase' }}>Mes anterior</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td style={{ padding: '6px 4px', borderBottom: '1px solid #f3f4f6' }}>Kilómetros recorridos</td>
                  <td style={{ padding: '6px 4px', borderBottom: '1px solid #f3f4f6', textAlign: 'right', fontWeight: 700 }}>{fmt(camioneta.act.km)} km</td>
                  <td style={{ padding: '6px 4px', borderBottom: '1px solid #f3f4f6', textAlign: 'right', color: '#6b7280' }}>{camioneta.ant.km > 0 ? `${fmt(camioneta.ant.km)} km` : '—'}</td>
                </tr>
                <tr>
                  <td style={{ padding: '6px 4px', borderBottom: '1px solid #f3f4f6' }}>Unidades repartidas</td>
                  <td style={{ padding: '6px 4px', borderBottom: '1px solid #f3f4f6', textAlign: 'right', fontWeight: 700 }}>{fmt(camioneta.act.u)} u</td>
                  <td style={{ padding: '6px 4px', borderBottom: '1px solid #f3f4f6', textAlign: 'right', color: '#6b7280' }}>{camioneta.ant.u > 0 ? `${fmt(camioneta.ant.u)} u` : '—'}</td>
                </tr>
                <tr>
                  <td style={{ padding: '8px 4px', fontWeight: 800 }}>Unidades por km</td>
                  <td style={{ padding: '8px 4px', textAlign: 'right', fontWeight: 800, fontSize: '16px', color: camioneta.delta === null ? '#111827' : camioneta.delta >= 0 ? '#059669' : '#b45309' }}>
                    {camioneta.act.porKm === null ? '—' : `${camioneta.act.porKm.toLocaleString('es-AR')} u/km`}
                    {camioneta.delta !== null && (
                      <span style={{ display: 'block', fontSize: '11.5px', fontWeight: 700 }}>
                        {camioneta.delta >= 0 ? '↑' : '↓'} {Math.abs(camioneta.delta)}%
                      </span>
                    )}
                  </td>
                  <td style={{ padding: '8px 4px', textAlign: 'right', color: '#6b7280', fontWeight: 600 }}>
                    {camioneta.ant.porKm === null ? '—' : `${camioneta.ant.porKm.toLocaleString('es-AR')} u/km`}
                  </td>
                </tr>
              </tbody>
            </table>
          )}
        </div>

        </>)}

        {/* ── Lo de acá abajo es el informe de STOCKS Y USOS ────────────────────────
            Salió de operaciones porque es de Franco, no de Marcelo. Un informe que
            mezcla dos responsables se lee a medias: cada uno saltea la mitad que no es
            suya y termina sin mirar ninguna. Los números no se recalculan — son los
            mismos de antes, solo cambió en qué solapa se muestran. */}
        {esStocks && (<>
        {/* ══ 3. STOCKS ══ */}
        <h2 style={tituloSeccion}>2. Stocks</h2>
        <div style={cardStyle}>
          <p className="card-title" style={{ margin: '0 0 10px' }}>Faltante de stock de plantas por cultivo — {nombre}</p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '12px' }}>
            {faltantesStock.map(c => (
              <div key={c.label} style={{ background: '#f9fafb', border: '1px solid #e5e7eb', borderTop: `3px solid ${c.color}`, borderRadius: '8px', padding: '14px' }}>
                <p style={{ margin: '0 0 6px', fontSize: '11px', fontWeight: 700, color: c.color, textTransform: 'uppercase' }}>{c.label}</p>
                <p style={{ margin: 0, fontSize: '13px', color: '#6b7280' }}>Stock actual: <strong style={{ color: '#111827' }}>{c.actual} paq</strong></p>
                <p style={{ margin: '4px 0 0', fontSize: '20px', fontWeight: 800, color: c.ajusteMes < 0 ? '#dc2626' : c.ajusteMes > 0 ? '#059669' : '#9ca3af' }}>
                  {c.ajusteMes >= 0 ? '+' : ''}{c.ajusteMes} paq
                </p>
                <p style={{ margin: 0, fontSize: '10px', color: '#9ca3af' }}>diferencia acumulada de {nombre.toLowerCase()}</p>
              </div>
            ))}
          </div>
        </div>

        <div style={cardStyle}>
          <p className="card-title" style={{ margin: '0 0 10px' }}>Uso real vs. uso teórico — {nombre}</p>
          {gruposUso.length === 0 ? (
            <p style={{ color: '#9ca3af', fontSize: '13px', textAlign: 'center', padding: '20px' }}>Sin artículos con datos cargados este mes en estas categorías.</p>
          ) : gruposUso.map(g => (
            <div key={g.titulo} style={{ marginBottom: '14px' }}>
              <p style={{ margin: '0 0 6px', fontSize: '13px', fontWeight: 700, color: '#374151' }}>
                {g.titulo}
                <span style={{ fontWeight: 400, color: '#9ca3af', fontSize: '11px' }}>
                  {' '}— {g.filas.length} de {g.revisados} con diferencia mayor al {UMBRAL_DIF_USO_PCT}%
                </span>
              </p>
              {g.filas.length === 0 && (
                <p style={{ margin: '0 0 6px', fontSize: '12.5px', color: '#059669' }}>
                  ✓ Todo el grupo usó lo que tenía que usar (diferencias menores al {UMBRAL_DIF_USO_PCT}%).
                </p>
              )}
              <table style={{ fontSize: '12px', width: '100%', maxWidth: '640px' }}>
                <thead><tr>
                  <th style={{ textAlign: 'left' }}>Artículo</th>
                  <th style={{ textAlign: 'right' }}>Uso real</th>
                  <th style={{ textAlign: 'right' }}>Uso teórico</th>
                  <th style={{ textAlign: 'right' }}>Diferencia</th>
                  <th style={{ textAlign: 'right' }}>%</th>
                </tr></thead>
                <tbody>
                  {g.filas.map(f => (
                    <tr key={f.articulo} style={{ borderBottom: '1px solid #f3f4f6' }}>
                      <td>{f.articulo} <span style={{ color: '#9ca3af', fontSize: '10px' }}>{f.unidad}</span>
                        {f.detalle && <div style={{ fontSize: '10px', color: '#9ca3af' }}>{f.detalle}</div>}
                      </td>
                      <td style={{ textAlign: 'right', fontWeight: 700, color: '#059669' }}>{f.usoReal !== null ? fmt(f.usoReal) : '—'}</td>
                      <td style={{ textAlign: 'right', color: '#6b7280' }}>{f.usoTeorico !== null ? fmt(f.usoTeorico) : '—'}</td>
                      <td style={{ textAlign: 'right', fontWeight: 700, color: f.diff === null ? '#9ca3af' : f.diff > 0 ? '#dc2626' : '#059669' }}>
                        {f.diff !== null ? `${f.diff > 0 ? '+' : ''}${fmt(f.diff)}` : '—'}
                      </td>
                      <td style={{ textAlign: 'right', fontWeight: 800, color: f.pct === null ? '#9ca3af' : f.pct > 0 ? '#dc2626' : '#059669' }}>
                        {f.pct !== null ? `${f.pct > 0 ? '+' : ''}${f.pct}%` : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {g.filas.length > 0 && (
                <Conclusion>
                  {(() => {
                    const peor = [...g.filas].sort((a, b) => Math.abs(b.pct || 0) - Math.abs(a.pct || 0))[0];
                    const demas = (peor.pct || 0) > 0;
                    return `${peor.articulo}: se usó ${Math.abs(peor.pct || 0)}% ${demas ? 'más' : 'menos'} de lo que la fórmula dice para la producción del mes. ${demas ? 'O se está desperdiciando, o el stock final quedó mal contado.' : 'O se rindió mejor de lo previsto, o falta cargar consumo.'}`;
                  })()}
                </Conclusion>
              )}
            </div>
          ))}
        </div>

        </>)}

        {/* ── Lo de acá abajo es el informe de VENTAS ──────────────────────────────── */}
        {esVentas && (<>
        {/* ══ 1. VENTAS ══ */}
        <h2 id="ventas" style={tituloSeccion}>Ventas del mes</h2>
        {/* ── Por qué venta por artículo va sola y a todo el ancho ───────────────────
            Adentro tiene dos paneles (rúcula y lechuga) más la franja de albahaca. Metida
            en media fila, esos dos paneles entraban en 190px cada uno y la tarjeta quedaba
            con aire a los costados mientras los gráficos no se leían. (Marcos, 9-dic-2026:
            "quedó mal acomodado todo, con espacios en los laterales".) */}
        <div style={{ marginBottom: '14px' }}>
          <div>
            <GraficoVentaPorArticulo datos={evolArticulo} />
            <Conclusion>
              {(() => {
                const conDatos = evolArticulo.filter(m => (m.rucula + m.lechuga + m.albahaca) > 0);
                if (conDatos.length < 2) return '';
                const ult = conDatos[conDatos.length - 1], ant = conDatos[conDatos.length - 2];
                // Un renglón por cultivo y ningún total: en rúcula la unidad es el paquete
                // (3 plantas) y en lechuga y albahaca es la planta, así que sumarlas da un
                // número que no es ni una cosa ni la otra. Es el mismo motivo por el que el
                // gráfico pasó a una columna por cultivo.
                const partes = ([
                  ['Rúcula', 'rucula', 'paq'],
                  ['Lechuga', 'lechuga', 'pl'],
                  ['Albahaca', 'albahaca', 'pl'],
                ] as const).map(([nom, k, u]) => {
                  const a = Number(ult[k]) || 0, b = Number(ant[k]) || 0;
                  if (a <= 0 && b <= 0) return null;
                  const d = a - b;
                  const pct = b > 0 ? Math.round((d / b) * 100) : null;
                  return `${nom} ${fmt(a)} ${u} (${d >= 0 ? '+' : '−'}${fmt(Math.abs(d))}${pct !== null ? `, ${pct >= 0 ? '+' : ''}${pct}%` : ''})`;
                }).filter(Boolean);
                if (!partes.length) return '';
                return `${ult.label} contra ${ant.label} — ${partes.join(' · ')}.`;
              })()}
            </Conclusion>
          </div>
        </div>
        {/* Dos por fila y no "las que entren": con minmax(380px) una pantalla ancha metía
            tres tarjetas de gráfico por fila y cada una quedaba más angosta que sus propias
            etiquetas. 520 es el ancho mínimo con el que un gráfico de estos se lee. */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(520px, 1fr))', gap: '14px', marginBottom: '14px', alignItems: 'start' }}>
          <div>
            <GraficoVentaPorCliente mensual={evolClienteMensual} ocultarToggle />
            <Conclusion>
              Cada línea es un cliente: lo que importa acá no es el nivel sino el quiebre — un cliente que cae dos meses seguidos se está yendo, aunque el total no se mueva.
            </Conclusion>
          </div>
          <div>
            <GraficoValorComercial datos={clientesPrecioVolumen} subtitulo={`30 días hasta ${nombre}`} ultimaSuba={ultimaSuba} />
          </div>
          <div>
            <GraficoPrecioPromedio datos={evolPrecio} />
            <Conclusion>
              {(() => {
                const conDatos = evolPrecio.filter(m => m.precioRucula > 0 || m.precioLechuga > 0);
                if (conDatos.length < 2) return '';
                const ult = conDatos[conDatos.length - 1], pri = conDatos[0];
                const parte = (nom: string, a: number, b: number) =>
                  a > 0 && b > 0 ? `${nom} ${fmtMoneda(a)} → ${fmtMoneda(b)} (${Math.round(((b - a) / a) * 100)}%)` : '';
                const partes = [parte('Rúcula', pri.precioRucula, ult.precioRucula), parte('Lechuga', pri.precioLechuga, ult.precioLechuga)].filter(Boolean);
                return partes.length ? `${partes.join(' · ')} entre ${pri.label} y ${ult.label}. Comparalo contra la inflación del mismo período: si quedó abajo, el precio bajó en términos reales.` : '';
              })()}
            </Conclusion>
          </div>
          <div style={cardStyle}>
            <p className="card-title" style={{ margin: '0 0 2px' }}>Venta por cliente — {nombre}</p>
            <p className="card-sub" style={{ margin: '0 0 10px' }}>Principales clientes · unidades del mes · variación vs. mes anterior · % del total</p>
            {clientesMes.filas.length === 0 ? (
              <p style={{ color: '#9ca3af', fontSize: '13px', textAlign: 'center', padding: '20px' }}>Sin ventas cargadas este mes.</p>
            ) : (
              <table style={{ fontSize: '12px', width: '100%' }}>
                <thead><tr>
                  <th style={{ textAlign: 'left' }}>Cliente</th>
                  <th style={{ textAlign: 'right' }}>Unidades</th>
                  <th style={{ textAlign: 'right' }}>% vs. mes ant.</th>
                  <th style={{ textAlign: 'right' }}>% del total</th>
                </tr></thead>
                <tbody>
                  {clientesMes.filas.map(c => (
                    <tr key={c.id_control} style={{ borderBottom: '1px solid #f3f4f6' }}>
                      <td>{c.nombre}</td>
                      <td style={{ textAlign: 'right', fontWeight: 700 }}>{fmt(c.total)}</td>
                      <td style={{ textAlign: 'right', fontWeight: 600, color: c.variacionPct === null ? '#9ca3af' : c.variacionPct >= 0 ? '#059669' : '#dc2626' }}>
                        {c.variacionPct !== null ? `${c.variacionPct >= 0 ? '↑' : '↓'} ${Math.abs(c.variacionPct)}%` : '—'}
                      </td>
                      <td style={{ textAlign: 'right', color: '#6b7280' }}>{c.pctTotal}%</td>
                    </tr>
                  ))}
                  {(() => {
                    // Lo que queda afuera del top no se esconde: se muestra junto, para que
                    // el total siga cerrando y se vea cuánto pesa la cola de clientes chicos.
                    const listado = clientesMes.filas.reduce((a: number, c: any) => a + c.total, 0);
                    const resto = clientesMes.totalMes - listado;
                    if (resto <= 0) return null;
                    const pctResto = clientesMes.totalMes > 0 ? Math.round((resto / clientesMes.totalMes) * 100) : 0;
                    return (
                      <tr style={{ borderBottom: '1px solid #f3f4f6', color: '#6b7280' }}>
                        <td>Resto de clientes</td>
                        <td style={{ textAlign: 'right', fontWeight: 600 }}>{fmt(resto)}</td>
                        <td></td>
                        <td style={{ textAlign: 'right' }}>{pctResto}%</td>
                      </tr>
                    );
                  })()}
                  <tr style={{ fontWeight: 700, background: '#f8fafc' }}>
                    <td>Total</td>
                    <td style={{ textAlign: 'right' }}>{fmt(clientesMes.totalMes)}</td>
                    <td></td><td style={{ textAlign: 'right' }}>100%</td>
                  </tr>
                </tbody>
              </table>
            )}
            <Conclusion>
              {(() => {
                if (!clientesMes.filas.length) return '';
                const top = clientesMes.filas[0];
                const suben = clientesMes.filas.filter((c: any) => c.variacionPct !== null && c.variacionPct > 0).length;
                const bajan = clientesMes.filas.filter((c: any) => c.variacionPct !== null && c.variacionPct < 0).length;
                return `${top.nombre} concentra el ${top.pctTotal}% del mes. De los principales, ${suben} ${suben === 1 ? 'creció' : 'crecieron'} y ${bajan} ${bajan === 1 ? 'bajó' : 'bajaron'} contra el mes anterior.`;
              })()}
            </Conclusion>
          </div>
        </div>


        {/* ══ ENSALADAS ══
            Tiene su propia sección y no entra en el gráfico de artículos porque se vende en
            otra unidad y a otro precio: sumarla al resto daría un total que no es de nada. */}
        <h2 style={tituloSeccion}>Ensaladas</h2>
        <div style={cardStyle}>
          {/* Sin `compacto`: con el flag, el componente muestra sólo el número del mes.
              Es lo que corresponde en el panel, donde hay una línea por tema; acá el
              informe es el lugar donde se mira la serie. (Marcos, 9-dic-2026: "poné el
              gráfico que tenemos en VENTAS".) */}
          <EnsaladasMes datos={evolEnsaladas} tipos={tiposEnsalada} />
          <Conclusion>
            {(() => {
              const conDatos = evolEnsaladas.filter((m) => m.total > 0);
              if (!conDatos.length) return 'Todavía no hay ensaladas vendidas en la ventana.';
              const act = evolEnsaladas[evolEnsaladas.length - 1];
              const ant = evolEnsaladas[evolEnsaladas.length - 2];
              const varPct = ant && ant.total > 0 ? Math.round(((act.total - ant.total) / ant.total) * 100) : null;
              const mejor = Object.entries(act.porTipo).sort((a, b) => b[1] - a[1])[0];
              const nombreTipo = tiposEnsalada.find((t) => t.key === mejor?.[0])?.label || mejor?.[0];
              return `${fmt(act.total)} ensaladas en el mes`
                + (varPct !== null ? `, ${varPct >= 0 ? '+' : ''}${varPct}% contra el anterior` : '')
                + `, a ${act.clientes} ${act.clientes === 1 ? 'cliente' : 'clientes'} distintos`
                + (mejor && mejor[1] > 0 ? `. La más vendida: ${nombreTipo} (${fmt(mejor[1])}).` : '.');
            })()}
          </Conclusion>
        </div>

        {/* ══ CAJONES Y CLIENTES QUE SE ESTÁN YENDO ══
            Las dos cosas que el resto del informe no muestra porque no son una venta: plata
            parada en la calle, y plata que dejó de entrar. Un mes puede cerrar bien y tener
            las dos mal. */}
        <h2 style={tituloSeccion}>Cajones y clientes</h2>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(440px, 1fr))', gap: '14px', marginBottom: '14px', alignItems: 'start' }}>
          <div style={cardStyle}>
            <p className="card-title" style={{ margin: '0 0 2px' }}>Cajones entregados y no recuperados</p>
            <p className="card-sub" style={{ margin: '0 0 10px' }}>
              Saldo a hoy, no al cierre del mes: un cajón que sigue afuera sigue afuera.
              Ordenados por tiempo sin devolver; en rojo, más de un mes parados.
            </p>
            {!cajonesEnLaCalle ? (
              <p style={{ margin: 0, fontSize: '13px', color: '#6b7280' }}>No hay cajones en la calle.</p>
            ) : (
              <>
                <p style={{ margin: '0 0 2px', fontSize: '30px', fontWeight: 800, color: cajonesQuietos.length ? '#b45309' : '#111827' }}>
                  {fmt(cajonesEnLaCalle)} <span style={{ fontSize: '14px', fontWeight: 600, color: '#6b7280' }}>cajones en la calle</span>
                </p>
                <p style={{ margin: '0 0 10px', fontSize: '12px', color: '#6b7280' }}>
                  En {saldosCajones.length} {saldosCajones.length === 1 ? 'cliente' : 'clientes'}
                  {cajonesPerdidos > 0 && <> · {fmt(cajonesPerdidos)} dados por perdidos en conteos anteriores</>}
                </p>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12.5px' }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid #e5e7eb' }}>
                      <th style={{ textAlign: 'left', padding: '5px 4px', fontSize: '10.5px', color: '#6b7280', textTransform: 'uppercase' }}>Cliente</th>
                      <th style={{ textAlign: 'right', padding: '5px 4px', fontSize: '10.5px', color: '#6b7280', textTransform: 'uppercase' }}>En la calle</th>
                      <th style={{ textAlign: 'right', padding: '5px 4px', fontSize: '10.5px', color: '#6b7280', textTransform: 'uppercase' }}>Sin mover</th>
                    </tr>
                  </thead>
                  <tbody>
                    {saldosCajones.slice(0, 10).map((c) => {
                      // Dos umbrales y no uno. A las dos semanas ya no es un cliente que
                      // está trabajando con nuestros cajones; al mes, el cajón no vuelve
                      // solo y hay que ir a buscarlo. Rojo es "andá a buscarlos".
                      const d = c.diasSinMovimiento ?? 0;
                      const grave = d >= 30;
                      const quieto = d >= 14;
                      const color = grave ? '#b91c1c' : quieto ? '#b45309' : '#9ca3af';
                      return (
                        <tr key={c.id_control} style={{ borderBottom: '1px solid #f3f4f6', background: grave ? '#fef2f2' : undefined }}>
                          <td style={{ padding: '5px 4px', fontWeight: grave ? 700 : 400, color: grave ? '#b91c1c' : undefined }}>{c.nombre}</td>
                          <td style={{ padding: '5px 4px', textAlign: 'right', fontWeight: 700, color: grave ? '#b91c1c' : undefined }}>{fmt(c.saldo)}</td>
                          <td style={{ padding: '5px 4px', textAlign: 'right', color, fontWeight: quieto ? 800 : 400 }}>
                            {c.diasSinMovimiento === null ? '—' : `${c.diasSinMovimiento} d`}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                <Conclusion>
                  {(() => {
                    if (!cajonesQuietos.length) return 'Ningún cliente tiene cajones parados hace más de dos semanas.';
                    const graves = cajonesQuietos.filter((c) => (c.diasSinMovimiento ?? 0) >= 30);
                    return `${cajonesQuietos.length} ${cajonesQuietos.length === 1 ? 'cliente tiene' : 'clientes tienen'} cajones hace más de dos semanas sin mover `
                      + `(${fmt(cajonesQuietos.reduce((a, c) => a + c.saldo, 0))} cajones). `
                      + (graves.length
                        ? `De esos, ${graves.length} ${graves.length === 1 ? 'pasa' : 'pasan'} el mes y suman ${fmt(graves.reduce((a, c) => a + c.saldo, 0))} cajones: esos no vuelven solos. `
                        : '')
                      + 'El que entrega y devuelve todas las semanas tiene saldo porque está trabajando; estos no.';
                  })()}
                </Conclusion>
              </>
            )}
            <Link href="/cajones" style={{ fontSize: '11px', color: '#2563eb', textDecoration: 'none', fontWeight: 600, display: 'inline-block', marginTop: '8px' }}>Ver el detalle de cajones →</Link>
          </div>

          <div style={cardStyle}>
            <p className="card-title" style={{ margin: '0 0 2px' }}>Clientes que dejaron de pedir</p>
            <p className="card-sub" style={{ margin: '0 0 10px' }}>
              A hoy, no al cierre del mes: sirve para decidir a quién llamar esta semana.
              Entre {DIAS_AVISO} y {DIAS_DESCARTE} días sin pedir — pasados los {DIAS_DESCARTE} ya no es
              un cliente que se atrasó, y deja de contarse acá.
            </p>
            {!sinPedir.length ? (
              <p style={{ margin: 0, fontSize: '13px', color: '#166534' }}>✓ Ninguno. Todos pidieron en los últimos {DIAS_AVISO} días.</p>
            ) : (
              <>
                <p style={{ margin: '0 0 10px', fontSize: '30px', fontWeight: 800, color: '#b91c1c' }}>
                  {sinPedir.length} <span style={{ fontSize: '14px', fontWeight: 600, color: '#6b7280' }}>sin pedir</span>
                </p>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12.5px' }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid #e5e7eb' }}>
                      <th style={{ textAlign: 'left', padding: '5px 4px', fontSize: '10.5px', color: '#6b7280', textTransform: 'uppercase' }}>Cliente</th>
                      <th style={{ textAlign: 'right', padding: '5px 4px', fontSize: '10.5px', color: '#6b7280', textTransform: 'uppercase' }}>Hace</th>
                      <th style={{ textAlign: 'right', padding: '5px 4px', fontSize: '10.5px', color: '#6b7280', textTransform: 'uppercase' }}>Compraba</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sinPedir.slice(0, 10).map((c) => (
                      <tr key={c.id_control} style={{ borderBottom: '1px solid #f3f4f6' }}>
                        <td style={{ padding: '5px 4px' }}>{c.nombre}</td>
                        {/* Más de dos semanas sin pedir se marca: adentro de la ventana de
                            aviso no es lo mismo el que falta hace una semana que el que está
                            por salirse de la lista y pasar a cliente perdido. */}
                        <td style={{ padding: '5px 4px', textAlign: 'right', fontWeight: 800, color: c.dias >= 14 ? '#b91c1c' : '#b45309' }}>{c.dias} d</td>
                        {/* Lo que compraba en las últimas 8 semanas: dice cuál de los que
                            faltan duele más, ya ordenados por días sin pedir. */}
                        <td style={{ padding: '5px 4px', textAlign: 'right', color: '#6b7280' }}>
                          {c.unidadesUltimas8Semanas > 0 ? `${fmt(c.unidadesUltimas8Semanas)} u · ${c.vecesUltimas8Semanas}×` : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <Conclusion>
                  {(() => {
                    const masDias = sinPedir[0];
                    const masGrande = [...sinPedir].sort((a, b) => b.unidadesUltimas8Semanas - a.unidadesUltimas8Semanas)[0];
                    const u = sinPedir.reduce((a, c) => a + c.unidadesUltimas8Semanas, 0);
                    return `Entre todos compraban ${fmt(u)} unidades en las últimas 8 semanas. `
                      + `El que hace más que no pide es ${masDias.nombre} (${masDias.dias} días)`
                      + (masGrande.id_control !== masDias.id_control
                        ? `, y el más grande de la lista es ${masGrande.nombre}, que compraba ${fmt(masGrande.unidadesUltimas8Semanas)} unidades.`
                        : ', y es además el más grande de la lista.');
                  })()}
                </Conclusion>
              </>
            )}
            <Link href="/ventas" style={{ fontSize: '11px', color: '#2563eb', textDecoration: 'none', fontWeight: 600, display: 'inline-block', marginTop: '8px' }}>Ir a Ventas →</Link>
          </div>
        </div>

        </>)}
        </div>{/* /#informe-contenido */}
      </div>
    </>
  );
}
