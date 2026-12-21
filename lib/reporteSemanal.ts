import { readSheet } from './sheets';
import type { Lote, Movimiento, Ubicacion, Variedad, VentaDia, PrecioVenta, ClienteVenta, VentaHistorica, StockCamara, RegistroProtocolo, ProductividadDiaria, KilometrajeVehiculo, CajonMovimiento, ConfigItem } from './types';
import { tubosPorMesada, mesadasVaciasEnLaSemana, ocupacionSemanalPorNave, mesadasBajasSemana, DIAS_HUECO_PERDONADOS, type OcupacionHistorialRow, type MesadaVacia } from './ocupacion';
import { cosechasEstimadasPorLote, ciclosPorSemana, pesoPromedioRango, pesoPromedioMes, mesAnteriorClamp, cicloMesPromedio, type PesoPromedioMes } from './estadisticas';
import { nombreClienteVisible } from './clientes';
import { POSPAQ } from './planificacion'; // 3 posiciones (plantas) por paquete de rúcula
import { ventasPorCultivoUltimasSemanas, resumenMesActual, ventasEnRango, gramajeDeRango, paquetesDeKg, esKeyKg, GRAMAJE_NOMINAL, type Gramaje, type PuntoVentaCultivoSemana, type VentasRango, type ResumenMesActual } from './estadisticasVentas';
import { plantasPerdidasPorSubocupacion, type PlantasPerdidasSubocupacion } from './kpisOperativos';
import { getComprobantes } from './xubio';
import { KEYS_UNIDAD_HISTORICAS } from './articulos';
import { leerConfigProtocolo, tareasVencidas, tareasDelDia as tareasProtocoloDelDia, cumplimientoProtocolo, detalleFueraDeRango, type InstanciaTarea, type FueraDeRangoDetalle } from './protocoloTareas';
import { fechaArgentinaHoy } from './ocupacion';
import { germinacionYSupervivenciaMes } from './germinacion';
import { productividadDeMes, plantasCosechadasEnRango } from './productividad';
import { kmEnRango, VEHICULO_PARTNER } from './kilometraje';

import { comprobantesParaMirar } from './xubioLectura';
import { leerArticulosExtra } from './articulosVenta';
// Las alertas de venta del reporte salen de los MISMOS generadores que la pantalla de
// Ventas y el mail diario por área. No se recalcula nada acá: si se recalculara, el
// reporte del viernes y la pantalla del viernes podrían decir cosas distintas del mismo día.
import { saldoPorCliente, alertasCajones } from './cajones';
import { clientesSinPedir } from './clientesSinPedir';
import { destinatariosDe } from './avisosConfig';
import { guardarAlertasDeLaSemana } from './respuestasSemanales';
const MESES_CORTO = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];

function lunesDe(d: Date): Date {
  const r = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const dow = r.getDay();
  r.setDate(r.getDate() - (dow === 0 ? 6 : dow - 1));
  return r;
}
const fmtISO = (d: Date) => d.toISOString().slice(0, 10);
const esRuculaV = (v: string) => { const x = String(v || '').toLowerCase(); return x.includes('rucula') || x.includes('rúcula'); };

// Unidades vendidas totales de una fila de Ventas (todo lo que factura, kg convertidos a
// paquete-equivalente con el mismo factor que el resto de la app) — para comparar
// clientes en volumen real, no en kg crudo (que los haría ver artificialmente chicos).
function unidadesVentaFila(v: VentaDia, gramaje: Gramaje = GRAMAJE_NOMINAL): number {
  // Todos los artículos por unidad, incluidos los dados de baja: es volumen vendido, y una
  // venta vieja de bandeja de rúcula fue volumen igual. Al salir del catálogo, un artículo
  // nuevo entra solo en vez de quedar sin contar hasta que alguien se acuerde.
  const directas = KEYS_UNIDAD_HISTORICAS.reduce((a, k) => a + (Number((v as any)[k]) || 0), 0);
  // Los kilos, por la misma división que el resto de la app (ver paquetesDeKg). Acá el
  // gramaje por defecto solo lo usa el chequeo de "esta fila tiene algo cargado", donde el
  // valor exacto no cambia la respuesta.
  const enCajon = ['rucula_kg', 'lechuga_kg', 'lechuga_kg_crespa', 'lechuga_kg_roble']
    .reduce((a, k) => a + paquetesDeKg(k, Number((v as any)[k]) || 0, gramaje), 0);
  return directas + enCajon;
}
function sumaPorClienteEnRango(ventas: VentaDia[], desde: string, hasta: string, lotes: Lote[]): Map<string, number> {
  const gramaje = gramajeDeRango(lotes, new Date(desde + 'T00:00:00'), new Date(hasta + 'T23:59:59'));
  const map = new Map<string, number>();
  for (const v of ventas) {
    const f = String(v.fecha || '').split(/[T ]/)[0];
    if (!f || f < desde || f > hasta) continue;
    const t = unidadesVentaFila(v, gramaje); if (t <= 0) continue;
    map.set(v.id_control, (map.get(v.id_control) || 0) + t);
  }
  return map;
}
export interface ClienteVariacionSemana {
  nombre: string; actual: number; anterior: number; deltaUnidades: number; deltaPct: number | null;
  // Cuántas facturas le corresponden a este cliente en la semana, y cuántas la semana
  // pasada. Sirve para el control que no da ningún total: si un cliente que siempre tiene
  // tres entregas esta semana tiene dos, probablemente faltó cargar una venta — y en
  // unidades no se nota, porque una entrega de menos se confunde con una semana floja.
  facturas: number; facturasAnterior: number;
}

// Una factura por cliente y por día de entrega — y además por sucursal cuando el cliente
// factura separado. Es exactamente como agrupa la pantalla de facturación, para que el
// número del reporte y el de la facturación real no digan cosas distintas.
function facturasPorClienteEnRango(
  ventas: VentaDia[], clientes: ClienteVenta[], desde: string, hasta: string,
): Map<string, number> {
  const porSucursal = new Set(
    clientes.filter((c) => String((c as any).facturar_por_sucursal || '').trim().toUpperCase() === 'SI')
      .map((c) => String(c.id_control)),
  );
  const claves = new Map<string, Set<string>>();
  for (const v of ventas) {
    const f = String(v.fecha || '').split(/[T ]/)[0];
    if (!f || f < desde || f > hasta) continue;
    if (unidadesVentaFila(v) <= 0) continue;
    const id = String(v.id_control);
    const k = porSucursal.has(id) ? `${f}||${v.sucursal || ''}` : f;
    if (!claves.has(id)) claves.set(id, new Set());
    claves.get(id)!.add(k);
  }
  return new Map([...claves.entries()].map(([id, set]) => [id, set.size]));
}
// Principales clientes de la semana (por volumen), con cuánto subieron/bajaron en
// cantidad y % vs. la semana anterior — mismas ventanas de fecha que "Ventas — últimos 7 días".
function clientesConVariacionSemana(ventas: VentaDia[], clientes: ClienteVenta[], desde: string, hasta: string, desdeAnt: string, hastaAnt: string, topN = 6, lotes: Lote[] = []): ClienteVariacionSemana[] {
  const actual = sumaPorClienteEnRango(ventas, desde, hasta, lotes);
  const anterior = sumaPorClienteEnRango(ventas, desdeAnt, hastaAnt, lotes);
  const facturas = facturasPorClienteEnRango(ventas, clientes, desde, hasta);
  const facturasAnt = facturasPorClienteEnRango(ventas, clientes, desdeAnt, hastaAnt);
  const nombreMap = new Map(clientes.map(c => [c.id_control, nombreClienteVisible(c)]));
  const filas = Array.from(actual.entries()).map(([id_control, act]) => {
    const ant = anterior.get(id_control) || 0;
    const deltaUnidades = Math.round(act - ant);
    const deltaPct = ant > 0 ? Math.round(((act - ant) / ant) * 100) : null;
    return {
      nombre: nombreMap.get(id_control) || id_control, actual: Math.round(act), anterior: Math.round(ant), deltaUnidades, deltaPct,
      facturas: facturas.get(String(id_control)) || 0,
      facturasAnterior: facturasAnt.get(String(id_control)) || 0,
    };
  });
  return filas.sort((a, b) => b.actual - a.actual).slice(0, topN);
}

export interface DescarteFaseReporte {
  cultivo: string; plantinF1: number; f1F2: number; f2Cosecha: number; total: number;
  // Cámara: producto ya empaquetado que se TIRÓ. No es el faltante de un ajuste de stock
  // — eso es otra cosa y tiene su propia sección— sino lo que alguien decidió descartar.
  // Se carga en paquetes y se convierte a plantas para poder sumarlo con las otras etapas.
  camara: number;         // paquetes, que es como se carga
  camaraPlantas: number;  // los mismos, en plantas
  baseCamara: number;     // lo que salió vivo de la cosecha en la ventana
  // Base = lo que PASÓ por esa fase (descartado + lo que siguió vivo). El % se calcula
  // sobre eso: un descarte de 1.200 plantas puede ser grave o irrelevante según si por ahí
  // pasaron 3.000 o 300.000, y el número suelto no lo dice.
  basePlantinF1: number; baseF1F2: number; baseF2Cosecha: number;
  // Lotes con descarte > 0 en esa fase durante la ventana, del que más aportó al que menos
  // — para que la alerta de "Descarte alto" diga CUÁLES lotes mirar, no solo el % agregado.
  lotesPlantinF1: string[]; lotesF1F2: string[]; lotesF2Cosecha: string[];
  // Lo mismo pero completo y con el número de cada uno: TODOS los lotes, no los seis
  // primeros, y cuánto descartó cada uno. No va al mail —ahí seis alcanzan— pero es lo que
  // contesta "¿qué lotes figuran descartados esta semana?" sin tener que abrir la planilla,
  // que es justo lo que no se podía (Marcos, 4-dic-2026).
  detallePlantinF1: { id_lote: string; descarte: number }[];
  detalleF1F2: { id_lote: string; descarte: number }[];
  detalleF2Cosecha: { id_lote: string; descarte: number }[];
  // ── Lotes dados de baja ────────────────────────────────────────────────────────
  //
  // Un lote que se pierde entero (se pasó de ciclo, se enfermó) se da de baja desde
  // /api/lotes/descartar, y eso escribe un movimiento de tipo 'cosecha' con CERO unidades
  // y todas las plantas como descarte. Es la forma correcta de registrarlo —la pérdida
  // tiene que quedar— pero NO es descarte de cosecha: de ese lote nadie cosechó nada, y
  // en tres de cada cuatro casos el lote ni siquiera había llegado a F2.
  //
  // Mezclarlos con F2→Cosecha rompe el indicador por los dos lados: suman al descarte y
  // suman a la base, y como la baja es 100% pérdida empujan el porcentaje hacia 100.
  // El 4-dic-2026 el reporte dijo "43,1% de descarte en rúcula" y eran tres lotes de
  // plantinera dados de baja (N1-144, N1-136, N1-142). Marcelo dijo que esos niveles no
  // eran reales y tenía razón: no hubo descarte de cosecha, hubo lotes perdidos.
  //
  // Van aparte y en plantas, sin porcentaje. Un porcentaje necesita una base —"de lo que
  // pasó por acá, esto se perdió"— y una baja no tiene base: no pasó por ninguna fase,
  // se terminó. Un número absoluto con los lotes nombrados dice todo lo que hay que saber.
  bajas: number;
  bajasLotes: { id_lote: string; plantas: number; fase: string }[];
}
// Descarte (plantas) de las últimas N semanas, por cultivo (rúcula vs. lechuga
// combinada, mismo criterio esRuculaV que el resto de este reporte) Y por la etapa donde
// se pierde — Plantín→F1, F1→F2 (Movimientos tipo "trasplante") y F2→Cosecha (Movimientos
// tipo "cosecha") — para poder ver DÓNDE se concentra la pérdida, no solo cuánta hay.
// Cómo se llama cada fase en castellano, para poder decir DÓNDE estaba el lote que se dio
// de baja. "N1-144 (plantinera)" y "N2L-090 (F2)" son dos problemas distintos: uno es
// semilla que no prendió, el otro es un lote hecho que se perdió a punto de cosechar.
const FASE_LEGIBLE: Record<string, string> = {
  plantin: 'plantinera', fase_1: 'F1', fase_2: 'F2',
};

function descartePorFaseUltimasSemanas(
  lotes: Lote[], movimientos: Movimiento[], registrosCamara: StockCamara[], nSemanas = 4,
  // Rango explícito, para poder pedir una semana puntual o un mes en vez de "las últimas N
  // semanas". El descarte se venía mirando solo por mes, y un mes esconde la semana que se
  // fue de rango: para cuando el promedio mensual se mueve, el problema ya pasó.
  rango?: { desde: Date; hasta: Date },
): DescarteFaseReporte[] {
  const hoy = new Date();
  const lunesActual = lunesDe(hoy);
  const inicio = rango ? rango.desde : (() => { const d = new Date(lunesActual); d.setDate(d.getDate() - (nSemanas - 1) * 7); return d; })();
  const fin = rango ? rango.hasta : (() => { const d = new Date(hoy); d.setHours(23, 59, 59); return d; })();
  const lotesMap = new Map(lotes.map(l => [l.id_lote, l]));
  const cero = () => ({
    plantinF1: 0, f1F2: 0, f2Cosecha: 0, camara: 0, basePlantinF1: 0, baseF1F2: 0, baseF2Cosecha: 0,
    lotesPlantinF1: new Map<string, number>(), lotesF1F2: new Map<string, number>(), lotesF2Cosecha: new Map<string, number>(),
    bajas: 0, bajasLotes: [] as { id_lote: string; plantas: number; fase: string }[],
  });
  const acc = { rucula: cero(), lechuga: cero() };
  const sumarLote = (mapa: Map<string, number>, id_lote: string, descarte: number) => {
    if (descarte <= 0) return;
    mapa.set(id_lote, (mapa.get(id_lote) || 0) + descarte);
  };
  for (const m of movimientos) {
    if (!m.fecha) continue;
    const descarte = Number(m.descarte_calculado) || 0;
    const plantas = Number(m.plantas_estimadas) || 0;
    const f = new Date(String(m.fecha) + 'T12:00:00');
    if (isNaN(f.getTime()) || f < inicio || f > fin) continue;
    const lote = lotesMap.get(String(m.id_lote || '')); if (!lote) continue;
    const key = esRuculaV(lote.variedad) ? 'rucula' : 'lechuga';
    if (m.tipo === 'trasplante') {
      // plantas_estimadas son las que SIGUIERON (el descarte va aparte) -> base = suma.
      const base = plantas + descarte;
      if (base <= 0) continue;
      if (m.fase_origen === 'plantin' && m.fase_destino === 'fase_1') {
        acc[key].plantinF1 += descarte; acc[key].basePlantinF1 += base;
        sumarLote(acc[key].lotesPlantinF1, lote.id_lote, descarte);
      } else if (m.fase_origen === 'fase_1' && m.fase_destino === 'fase_2') {
        acc[key].f1F2 += descarte; acc[key].baseF1F2 += base;
        sumarLote(acc[key].lotesF1F2, lote.id_lote, descarte);
      }
    } else if (m.tipo === 'cosecha') {
      // En cosecha plantas_estimadas YA incluye el descarte -> es la base directamente.
      const base = plantas > 0 ? plantas : descarte;
      if (base <= 0) continue;
      // Una baja de lote: no salió ni una unidad. Va a su propio renglón y no toca el
      // indicador de cosecha — ver el comentario de `bajas` arriba.
      if ((Number(m.unidades_cosechadas) || 0) <= 0 && descarte > 0) {
        acc[key].bajas += descarte;
        acc[key].bajasLotes.push({
          id_lote: lote.id_lote, plantas: Math.round(descarte),
          fase: FASE_LEGIBLE[String(m.fase_origen || '')] || String(m.fase_origen || '') || 'sin fase',
        });
        continue;
      }
      acc[key].f2Cosecha += descarte; acc[key].baseF2Cosecha += base;
      sumarLote(acc[key].lotesF2Cosecha, lote.id_lote, descarte);
    }
  }
  // Descarte de cámara de la misma ventana. Solo lo que se cargó COMO descarte: la
  // diferencia que revela un ajuste de stock es un faltante y se mira en Stocks, el día que
  // se cuenta la cámara. Son dos cosas distintas — el faltante es producto que no se
  // sabe dónde está, el descarte es producto que se decidió tirar— y mezclarlas haría que
  // ninguno de los dos números sirva.
  for (const r of registrosCamara) {
    if (String(r.tipo) !== 'descarte') continue;
    const paq = Number(r.descarte_paq) || 0;
    if (paq <= 0) continue;
    const f = new Date(String(r.fecha).split(/[T ]/)[0] + 'T12:00:00');
    if (isNaN(f.getTime()) || f < inicio || f > fin) continue;
    const key = esRuculaV(String(r.cultivo)) ? 'rucula' : 'lechuga';
    acc[key].camara += paq;
  }

  // Del lote que más descartó al que menos — así si hay muchos, los primeros de la lista
  // son justo los que conviene mirar primero.
  const topLotes = (mapa: Map<string, number>, max = 6) =>
    Array.from(mapa.entries()).sort((a, b) => b[1] - a[1]).map(([id]) => id).slice(0, max);
  const detalle = (mapa: Map<string, number>) =>
    Array.from(mapa.entries()).sort((a, b) => b[1] - a[1])
      .map(([id_lote, descarte]) => ({ id_lote, descarte: Math.round(descarte) }));
  return (['rucula', 'lechuga'] as const).map((k) => {
    // En rúcula el paquete son 3 plantas; en lechuga el paquete ES una planta. Sin convertir,
    // el total sumaría paquetes con plantas y en rúcula mostraría un tercio del descarte real.
    const camaraPlantas = Math.round(acc[k].camara * (k === 'rucula' ? POSPAQ : 1));
    return {
    cultivo: k === 'rucula' ? 'Rúcula' : 'Lechuga',
    plantinF1: Math.round(acc[k].plantinF1), f1F2: Math.round(acc[k].f1F2), f2Cosecha: Math.round(acc[k].f2Cosecha),
    camara: Math.round(acc[k].camara), camaraPlantas,
    // Lo que pasó por la cámara es lo que salió vivo de la cosecha en la misma ventana.
    baseCamara: Math.max(0, Math.round(acc[k].baseF2Cosecha - acc[k].f2Cosecha)),
    // Las bajas suman al total: son pérdida real, y el total es "cuántas plantas se
    // perdieron", no "cuántas se descartaron en alguna fase".
    total: Math.round(acc[k].plantinF1 + acc[k].f1F2 + acc[k].f2Cosecha + acc[k].bajas) + camaraPlantas,
    bajas: Math.round(acc[k].bajas),
    bajasLotes: acc[k].bajasLotes.slice().sort((a, b) => b.plantas - a.plantas),
    basePlantinF1: Math.round(acc[k].basePlantinF1), baseF1F2: Math.round(acc[k].baseF1F2), baseF2Cosecha: Math.round(acc[k].baseF2Cosecha),
    lotesPlantinF1: topLotes(acc[k].lotesPlantinF1), lotesF1F2: topLotes(acc[k].lotesF1F2), lotesF2Cosecha: topLotes(acc[k].lotesF2Cosecha),
    detallePlantinF1: detalle(acc[k].lotesPlantinF1), detalleF1F2: detalle(acc[k].lotesF1F2), detalleF2Cosecha: detalle(acc[k].lotesF2Cosecha),
    };
  });
}

// Proyección de cosecha MENSUAL (no semanal — la semanal no se estaba cumpliendo, mucho
// ruido de una semana a la otra). El mes en curso suma lo YA cosechado hasta hoy (real,
// de Movimientos) + lo proyectado para lo que resta del mes (de proyeccionCosechaSemanal,
// que solo proyecta semanas desde la actual en adelante); los meses futuros son 100%
// proyección. Reutiliza el mismo motor semanal por lote, solo cambia el bucket de tiempo.
function proyeccionCosechaMensual(
  lotes: Lote[], variedades: Variedad[], movimientos: Movimiento[], nMeses = 4
): { label: string; rucula: number; lechuga: number }[] {
  const hoy = new Date();
  const meses = Array.from({ length: nMeses }, (_, i) => {
    const d = new Date(hoy.getFullYear(), hoy.getMonth() + i, 1);
    return { label: `${MESES_CORTO[d.getMonth()]} ${String(d.getFullYear()).slice(2)}`, clave: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`, rucula: 0, lechuga: 0 };
  });
  const idxPorMes = new Map(meses.map((m, i) => [m.clave, i]));
  // Se atribuye cada lote al mes de SU fecha estimada. Antes esto sumaba buckets semanales
  // cuyo lunes caía en el mes, y una semana a caballo de dos meses se contaba entera en el
  // mes de su lunes: parada a fin de mes, la semana siguiente (casi toda del mes que viene)
  // engordaba el mes actual. Los lotes VENCIDOS (fecha estimada ya pasada y todavía sin
  // cosechar) se cuentan en el mes en curso, que es cuando realmente se van a levantar.
  const claveMes = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  const claveMesEnCurso = claveMes(hoy);
  for (const est of cosechasEstimadasPorLote(lotes, variedades, hoy)) {
    const idx = idxPorMes.get(est.vencido ? claveMesEnCurso : claveMes(est.fecha));
    if (idx === undefined) continue;
    // La albahaca va sumada a "lechuga" para no agregar una fila al mail — lo importante es
    // que quede del MISMO lado que en la parte ya cosechada de abajo.
    if (est.cultivo === 'rucula') meses[idx].rucula += est.paquetes;
    else meses[idx].lechuga += est.paquetes;
  }
  // Sumar lo ya cosechado este mes hasta hoy, para que el mes en curso muestre el total
  // esperado del mes (no solo lo que falta de acá a fin de mes).
  const iniMesActual = new Date(hoy.getFullYear(), hoy.getMonth(), 1);
  const lotesMap = new Map(lotes.map(l => [l.id_lote, l]));
  const claveMesActual = `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, '0')}`;
  const idxMesActual = idxPorMes.get(claveMesActual);
  if (idxMesActual !== undefined) {
    for (const m of movimientos) {
      if (m.tipo !== 'cosecha' || !m.fecha) continue;
      const f = new Date(String(m.fecha) + 'T12:00:00');
      if (isNaN(f.getTime()) || f < iniMesActual || f > hoy) continue;
      const lote = lotesMap.get(String(m.id_lote)); if (!lote) continue;
      const cant = Number(m.unidades_cosechadas) || 0; if (cant <= 0) continue;
      if (esRuculaV(lote.variedad)) meses[idxMesActual].rucula += cant; else meses[idxMesActual].lechuga += cant;
    }
  }
  return meses.map(({ label, rucula, lechuga }) => ({ label, rucula: Math.round(rucula), lechuga: Math.round(lechuga) }));
}

// Cosechado REAL (Movimientos, no estimado) en un rango de fechas — para "mes pasado
// real completo", comparable contra la proyección total del mes en curso.
function cosechaRealEnRango(lotes: Lote[], movimientos: Movimiento[], desde: Date, hasta: Date): { rucula: number; lechuga: number } {
  const lotesMap = new Map(lotes.map(l => [l.id_lote, l]));
  const acc = { rucula: 0, lechuga: 0 };
  for (const m of movimientos) {
    if (m.tipo !== 'cosecha' || !m.fecha) continue;
    const f = new Date(String(m.fecha) + 'T12:00:00');
    if (isNaN(f.getTime()) || f < desde || f > hasta) continue;
    const lote = lotesMap.get(String(m.id_lote)); if (!lote) continue;
    const cant = Number(m.unidades_cosechadas) || 0; if (cant <= 0) continue;
    if (esRuculaV(lote.variedad)) acc.rucula += cant; else acc.lechuga += cant;
  }
  return acc;
}

// ── Destacados de la semana ─────────────────────────────────────────────────────────
// Lo que se sale de lo normal en los datos que ya trae el reporte, para que quien lo abre
// no tenga que escanear seis tablas buscando qué cambió. NO es un resumen de todo: solo
// entra lo que supera un umbral explícito, y si no hay nada que supere umbral la sección
// dice justamente eso (mejor un "sin novedades" honesto que rellenar con ruido).
//
// Los umbrales son deliberadamente altos: la idea es que si algo aparece acá, valga la
// pena mirarlo. Todo se calcula sobre comparaciones que el reporte ya venía haciendo, no
// hay ninguna fuente de datos nueva.
// 'aviso' es ámbar: ni rojo ni gris. Lo pidió Marcos para los clientes que dejaron de
// pedir (5-dic-2026): "marcámelo en distintas líneas y con distintos colores según la
// gravedad". Un cliente que hace siete días que no pide no es lo mismo que uno que hace
// veinte, y pintarlos iguales obliga a leer el texto de los dos para saber cuál urge.
export type TonoDestacado = 'bueno' | 'malo' | 'aviso' | 'neutro';
// ── De quién es cada tema ────────────────────────────────────────────────────────────
//
// Marcos lo pidió el 5-dic-2026: "que los temas estén separados por responsables". Un
// reporte con dieciséis alertas mezcladas no se acciona — cada uno lee las dieciséis para
// encontrar las tres suyas, y termina no leyendo ninguna.
//
//  · `ventas`      → Juan Pablo. Lo que se vendió, a quién, y los clientes.
//  · `operaciones` → Marcelo. Producción: pesos, ciclos, descarte, protocolo, ocupación.
export type AreaDestacado = 'ventas' | 'operaciones';

export interface Destacado {
  tono: TonoDestacado;
  titulo: string;
  detalle: string;
  area: AreaDestacado;
  // Clave estable del tema dentro de la semana. La usa la pantalla de respuestas para
  // guardar qué contestó cada uno sobre QUÉ: sin esto, una respuesta es un texto suelto
  // que al mes siguiente no se sabe a qué alerta contestaba.
  id?: string;
}

// Para los links del mail. Un mail no tiene origen: una ruta relativa no lleva a ningún
// lado desde Gmail.

const UMBRAL_CLIENTE_PCT = 30;      // % de cambio de un cliente semana vs. semana
const UMBRAL_CLIENTE_UNIDADES = 150; // ...y además tiene que mover volumen, para que un
                                     // cliente chico que pasó de 2 a 5 no ocupe el lugar
// ── Peso y ciclo: 15% ─────────────────────────────────────────────────────────────
//
// Estaban en 8% y 10%, y aparecían casi todas las semanas. Marcos, 18-dic-2026: "no
// alertes sobre cambios en pesos o en ciclos de menos del 15%".
//
// Es un pedido sobre el ruido, no sobre el dato: el peso promedio de una semana lo mueven
// cuántos lotes se pesaron y cuáles, y el ciclo F2 lo mueve un lote que se cosechó dos días
// tarde. Debajo de 15% casi nunca es una señal, y una alerta que aparece siempre deja de
// leerse — con ella, las que sí importan. Los dos números siguen enteros en la tabla de
// "Ciclos y peso de esta semana": lo que cambia es cuándo se sube a los destacados.
const UMBRAL_PESO_PCT = 15;         // % de cambio del peso promedio por paquete
const UMBRAL_CICLO_PCT = 15;        // % de cambio del ciclo F2
const UMBRAL_DESCARTE_PCT = 10;     // % de descarte sobre lo que pasó por la fase
const UMBRAL_VENTA_PCT = 20;        // % de cambio de la venta total de la semana
// Por producto el umbral es más alto que el del total: un producto solo se mueve mucho más
// que el agregado, y con 20% entrarían tres o cuatro todas las semanas.
const UMBRAL_PRODUCTO_PCT = 30;
// ...y además tiene que mover volumen. Sin esto, la albahaca pasando de 8 a 14 unidades
// ocupa el mismo lugar que la rúcula moviendo tres mil.
const UMBRAL_PRODUCTO_UNIDADES = 120;
// Cajones: se cuenta en bultos, no en unidades, así que el umbral de volumen es otro.
const UMBRAL_CAJONES_PCT = 25;
const UMBRAL_CAJONES_BULTOS = 8;
// Cuánto tiene que moverse la proporción de la venta que va por cajón para que valga
// contarlo: es un cambio de cómo se vende, no de cuánto, y eso cambia el precio promedio.
const UMBRAL_MIX_PP = 8;
// Mes contra mes, con el mes todavía abierto: se compara proyectado, así que el umbral es
// alto para no gritar por una proyección de los primeros días.
const UMBRAL_MES_PCT = 25;
// Debajo de esto una mesada F2 entra en el detalle de ocupación del reporte.
export const UMBRAL_MESADA_BAJA = 80;

function destacadosDeLaSemana(d: Omit<ReporteSemanalData, 'destacados'>): Destacado[] {
  const out: Destacado[] = [];
  // El área se estampa sola según en qué tramo de la función estamos, en vez de repetirla
  // en cada push: así agregar un destacado nuevo no exige acordarse de etiquetarlo, que es
  // exactamente lo que se olvida.
  let areaActual: AreaDestacado = 'ventas';
  const push = (x: Omit<Destacado, 'area'>) => { out.push({ ...x, area: areaActual }); };
  const pctCambio = (act: number, ant: number): number | null =>
    ant > 0 ? Math.round(((act - ant) / ant) * 100) : null;
  const signo = (n: number) => (n > 0 ? '+' : '');

  // ── Venta total de la semana ──
  const ventaAct = d.ventasSemana.rucula.unidades + d.ventasSemana.lechuga.unidades + d.ventasSemana.albahaca.unidades;
  const ventaAnt = d.ventasSemanaAnterior.rucula.unidades + d.ventasSemanaAnterior.lechuga.unidades + d.ventasSemanaAnterior.albahaca.unidades;
  const pv = pctCambio(ventaAct, ventaAnt);
  if (pv !== null && Math.abs(pv) >= UMBRAL_VENTA_PCT) {
    push({
      tono: pv > 0 ? 'bueno' : 'malo',
      titulo: `Venta de la semana ${pv > 0 ? 'subió' : 'bajó'} ${Math.abs(pv)}%`,
      detalle: `${fmtN(ventaAct)} u esta semana contra ${fmtN(ventaAnt)} la anterior.`,
    });
  }

  // ── Qué producto se movió ──────────────────────────────────────────────────────────
  //
  // El total de arriba dice que la venta subió o bajó, pero no de qué. Una semana en que
  // la rúcula cae 25% y la lechuga sube 25% da un total plano, y es justamente la semana
  // que hay que mirar.
  //
  // `otros` entra acá y no en el total de arriba a propósito: son los artículos dados de
  // alta desde la app (microgreens, ensaladas) y su venta no estaba en ningún destacado.
  for (const [label, act, ant] of [
    ['Rúcula', d.ventasSemana.rucula, d.ventasSemanaAnterior.rucula],
    ['Lechuga', d.ventasSemana.lechuga, d.ventasSemanaAnterior.lechuga],
    ['Albahaca', d.ventasSemana.albahaca, d.ventasSemanaAnterior.albahaca],
    ['Otros artículos', d.ventasSemana.otros, d.ventasSemanaAnterior.otros],
  ] as const) {
    const delta = act.unidades - ant.unidades;
    const p = pctCambio(act.unidades, ant.unidades);
    if (p === null) {
      // Producto que no se vendió la semana pasada y esta sí (o al revés). No hay % posible
      // pero si mueve volumen es de las cosas más útiles que puede decir el reporte.
      if (ant.unidades === 0 && act.unidades >= UMBRAL_PRODUCTO_UNIDADES) {
        push({ tono: 'bueno', titulo: `${label}: arrancó la venta`, detalle: `${fmtN(act.unidades)} u esta semana, la anterior no se vendió nada.` });
      }
      continue;
    }
    if (Math.abs(p) < UMBRAL_PRODUCTO_PCT || Math.abs(delta) < UMBRAL_PRODUCTO_UNIDADES) continue;
    push({
      tono: p > 0 ? 'bueno' : 'malo',
      titulo: `${label} ${p > 0 ? 'subió' : 'bajó'} ${Math.abs(p)}%`,
      detalle: `${fmtN(act.unidades)} u esta semana contra ${fmtN(ant.unidades)} la anterior (${signo(delta)}${fmtN(delta)} u).`,
    });
  }

  // ── Cajones ────────────────────────────────────────────────────────────────────────
  //
  // Se cuentan en bultos porque es como se carga la venta y como se habla de ella. Van
  // rúcula y lechuga juntos: lo que interesa acá es el movimiento del canal, no de qué
  // cultivo — eso ya lo dice el bloque de arriba.
  const cajAct = d.ventasSemana.rucula.cajones + d.ventasSemana.lechuga.cajones;
  const cajAnt = d.ventasSemanaAnterior.rucula.cajones + d.ventasSemanaAnterior.lechuga.cajones;
  const pc = pctCambio(cajAct, cajAnt);
  const deltaCaj = cajAct - cajAnt;
  if (pc !== null && Math.abs(pc) >= UMBRAL_CAJONES_PCT && Math.abs(deltaCaj) >= UMBRAL_CAJONES_BULTOS) {
    push({
      tono: pc > 0 ? 'bueno' : 'malo',
      titulo: `Venta por cajón ${pc > 0 ? 'subió' : 'bajó'} ${Math.abs(pc)}%`,
      detalle: `${fmtN(cajAct)} cajones esta semana contra ${fmtN(cajAnt)} la anterior (${signo(deltaCaj)}${fmtN(deltaCaj)}).`,
    });
  } else if (cajAnt === 0 && cajAct >= UMBRAL_CAJONES_BULTOS) {
    push({ tono: 'neutro', titulo: 'Volvió la venta por cajón', detalle: `${fmtN(cajAct)} cajones esta semana; la anterior no hubo ninguno.` });
  }

  // ── Cuánto de lo que se vende va por cajón ──────────────────────────────────────────
  //
  // No es cuánto se vendió sino CÓMO. El cajón se cobra por kilo y el paquete por unidad,
  // así que mover diez puntos de un canal al otro cambia el precio promedio y el margen sin
  // que el volumen total se mueva un gramo. Es el cambio que el total esconde.
  const mixDe = (v: VentasRango) => {
    const tot = v.rucula.unidades + v.lechuga.unidades;
    const porKg = v.rucula.unidadesKg + v.lechuga.unidadesKg;
    return tot > 0 ? (porKg / tot) * 100 : null;
  };
  const mixAct = mixDe(d.ventasSemana);
  const mixAnt = mixDe(d.ventasSemanaAnterior);
  if (mixAct !== null && mixAnt !== null) {
    const dpp = Math.round(mixAct - mixAnt);
    if (Math.abs(dpp) >= UMBRAL_MIX_PP) {
      push({
        tono: 'neutro',
        titulo: `${dpp > 0 ? 'Más' : 'Menos'} venta por cajón sobre el total`,
        detalle: `${Math.round(mixAct)}% de la venta fue por cajón, contra ${Math.round(mixAnt)}% la semana anterior `
          + `(${signo(dpp)}${dpp} puntos). El cajón se cobra por kilo: cambia el precio promedio aunque el volumen no se mueva.`,
      });
    }
  }

  // ── El mes, contra el anterior ─────────────────────────────────────────────────────
  //
  // El reporte es semanal pero la pregunta de fin de mes es otra. Se compara lo que va del
  // mes PROYECTADO a mes completo contra el mes anterior cerrado: comparar 12 días contra
  // 30 diría siempre que la venta se derrumbó.
  if (d.ventasMesActual.proyeccionMes > 0 && d.ventasMesAnteriorTotal > 0) {
    const pm = pctCambio(d.ventasMesActual.proyeccionMes, d.ventasMesAnteriorTotal);
    if (pm !== null && Math.abs(pm) >= UMBRAL_MES_PCT) {
      push({
        tono: pm > 0 ? 'bueno' : 'malo',
        titulo: `El mes proyecta ${pm > 0 ? 'cerrar arriba' : 'cerrar abajo'} ${Math.abs(pm)}%`,
        detalle: `Proyectado ${fmtN(d.ventasMesActual.proyeccionMes)} u contra ${fmtN(d.ventasMesAnteriorTotal)} del mes pasado. `
          + 'Es una proyección del ritmo de lo que va del mes, no una venta hecha.',
      });
    }
  }

  // ── Clientes con saltos o caídas fuertes ──
  for (const c of d.clientesVariacion) {
    if (c.deltaPct === null) {
      // Cliente que no compró nada la semana pasada y esta sí: no hay % posible, pero si
      // el volumen es relevante es justamente el tipo de cosa que hay que ver.
      if (c.actual >= UMBRAL_CLIENTE_UNIDADES && c.anterior === 0) {
        push({ tono: 'bueno', titulo: `${c.nombre} volvió a comprar`, detalle: `${fmtN(c.actual)} u esta semana, la anterior no había comprado.` });
      }
      continue;
    }
    if (Math.abs(c.deltaPct) < UMBRAL_CLIENTE_PCT) continue;
    if (Math.abs(c.deltaUnidades) < UMBRAL_CLIENTE_UNIDADES) continue;
    push({
      tono: c.deltaPct > 0 ? 'bueno' : 'malo',
      titulo: `${c.nombre} ${c.deltaPct > 0 ? 'subió' : 'bajó'} ${Math.abs(c.deltaPct)}%`,
      detalle: `${fmtN(c.actual)} u esta semana contra ${fmtN(c.anterior)} la anterior (${signo(c.deltaUnidades)}${fmtN(c.deltaUnidades)} u).`,
    });
  }

  // ── De acá para abajo es producción: pesos, ciclos, descarte, protocolo y ocupación ──
  areaActual = 'operaciones';

  // ── Peso promedio por paquete (más pesado es mejor: mismo paquete, más producto) ──
  for (const [label, act, ant] of [
    ['Rúcula', d.pesoSemana.rucula, d.pesoMesAnterior.rucula],
    ['Lechuga crespa', d.pesoSemana.lechugaCrespa, d.pesoMesAnterior.lechugaCrespa],
    ['Lechuga roble', d.pesoSemana.lechugaRoble, d.pesoMesAnterior.lechugaRoble],
  ] as const) {
    if (!(act > 0) || !(ant > 0)) continue;
    const p = pctCambio(act, ant);
    if (p === null || Math.abs(p) < UMBRAL_PESO_PCT) continue;
    push({
      tono: p > 0 ? 'bueno' : 'malo',
      titulo: `Peso de ${label.toLowerCase()} ${p > 0 ? 'subió' : 'bajó'} ${Math.abs(p)}%`,
      detalle: `${act}g por paquete esta semana contra ${ant}g de promedio el mes pasado.`,
    });
  }

  // ── Ciclos F2 (menos días es mejor) ──
  for (const [label, act, ant] of [
    ['Rúcula', d.cicloSemana.rucula, d.cicloMesAnterior.rucula],
    ['Lechuga', d.cicloSemana.lechuga, d.cicloMesAnterior.lechuga],
  ] as const) {
    if (!(act > 0) || !(ant > 0)) continue;
    const p = pctCambio(act, ant);
    if (p === null || Math.abs(p) < UMBRAL_CICLO_PCT) continue;
    push({
      tono: p < 0 ? 'bueno' : 'malo',
      titulo: `Ciclo de ${label.toLowerCase()} ${p < 0 ? 'bajó' : 'subió'} ${Math.abs(p)}%`,
      detalle: `${act} días en F2 esta semana contra ${ant} de promedio el mes pasado${p < 0 ? ' — se cosecha más rápido' : ' — tarda más en estar listo'}.`,
    });
  }

  // ── Lotes dados de baja esta semana ───────────────────────────────────────────────
  //
  // Va antes del descarte y separado de él porque son cosas distintas, y hasta el
  // 9-dic-2026 estaban juntas: la baja se registra como un movimiento de cosecha con cero
  // unidades, y el cálculo de descarte contaba TODA cosecha como F2→Cosecha. Tres lotes de
  // plantinera dados de baja aparecían como "43,1% de descarte en rúcula", que es un
  // número que no se puede accionar porque describe algo que no pasó.
  //
  // Un lote perdido es grave y tiene que salir en el reporte — pero como lo que es: tantas
  // plantas, en estos lotes, en esta fase. Sin porcentaje: no hay base contra la cual
  // medirlo, porque el lote no pasó por una fase, se terminó.
  for (const f of d.descarteSemana) {
    if (!(f.bajas > 0) || f.bajasLotes.length === 0) continue;
    const n = f.bajasLotes.length;
    push({
      tono: 'malo',
      id: `bajas-${f.cultivo}`,
      titulo: `${n} ${n === 1 ? 'lote dado de baja' : 'lotes dados de baja'} en ${f.cultivo} — ${fmtN(f.bajas)} plantas`,
      detalle: `${f.bajasLotes.slice(0, 8).map((x) => `${x.id_lote} (${fmtN(x.plantas)} en ${x.fase})`).join(' · ')}`
        + `${f.bajasLotes.length > 8 ? ` y ${f.bajasLotes.length - 8} más` : ''}. `
        + 'Son lotes que se perdieron enteros, no descarte de cosecha: de estos no salió ni una unidad. '
        + 'El motivo quedó escrito al darlos de baja, en las notas del lote.',
    });
  }

  // ── Descarte alto, de ESTA SEMANA ─────────────────────────────────────────────────
  //
  // Antes el título era el acumulado de cuatro semanas y abajo aparecían tres ventanas
  // más. Marcos lo cortó el 5-dic-2026: "en lo que es descarte me estás poniendo
  // indicadores de acumulado del mes, yo quiero que me digas absolutamente lo que pasó
  // esta semana".
  //
  // Tiene razón y además era lo que hacía ilegible el renglón: un promedio de cuatro
  // semanas no se puede accionar un viernes — para cuando se mueve, lo que lo movió ya
  // pasó. Ahora el número del título es el de la semana, los lotes son los de la semana, y
  // las otras ventanas quedan en una frase corta al final, solo para saber si es un pico o
  // viene así.
  for (const f of d.descarteSemana) {
    for (const [fase, desc, base, campo] of [
      ['Plantín→F1', f.plantinF1, f.basePlantinF1, 'plantinF1'],
      ['F1→F2', f.f1F2, f.baseF1F2, 'f1F2'],
      ['F2→Cosecha', f.f2Cosecha, f.baseF2Cosecha, 'f2Cosecha'],
    ] as const) {
      if (base <= 0) continue;
      const p = Math.round((desc / base) * 1000) / 10;
      if (p < UMBRAL_DESCARTE_PCT) continue;

      // Qué lotes, con cuánto descartó cada uno. Es lo primero que se pregunta cuando el
      // número salta, y hasta ahora había que ir a buscarlo a la planilla.
      const det = (campo === 'plantinF1' ? f.detallePlantinF1
        : campo === 'f1F2' ? f.detalleF1F2 : f.detalleF2Cosecha) || [];
      const lotesTxt = det.length
        ? ` Lotes: ${det.slice(0, 8).map((x) => `${x.id_lote} (${fmtN(x.descarte)})`).join(', ')}${det.length > 8 ? ` y ${det.length - 8} más` : ''}.`
        : '';

      // Las otras ventanas, para distinguir el pico de la tendencia. Van al final y en una
      // frase, no compitiendo con el número de la semana.
      const pctDe = (lista: DescarteFaseReporte[]) => {
        const x = lista.find((y) => y.cultivo === f.cultivo);
        if (!x) return null;
        const b = campo === 'plantinF1' ? x.basePlantinF1 : campo === 'f1F2' ? x.baseF1F2 : x.baseF2Cosecha;
        if (b <= 0) return null;
        return Math.round((x[campo] / b) * 1000) / 10;
      };
      const pAnt = pctDe(d.descarteSemanaAnterior);
      const pMes = pctDe(d.descarteMes);
      const contexto = [
        pAnt !== null ? `la semana pasada ${pAnt}%` : null,
        pMes !== null ? `el mes pasado ${pMes}%` : null,
      ].filter(Boolean).join(' · ');

      push({
        tono: 'malo',
        id: `descarte-${f.cultivo}-${campo}`,
        titulo: `Descarte alto en ${f.cultivo} — ${fase}: ${p}% esta semana`,
        // "de lo que se cosechó" y no "de lo que pasó por esa fase": los lotes dados de
        // baja salen de esta cuenta (van en su propio renglón), así que la base es lo que
        // de verdad se levantó.
        detalle: `${fmtN(desc)} plantas descartadas de ${fmtN(base)} que pasaron por esa fase esta semana.${lotesTxt}`
          + (contexto ? ` Para comparar: ${contexto}.` : ''),
      });
    }
  }

  // ── Protocolo de aplicaciones sin registrar ──
  // Una aplicación que no se hizo no se recupera: si el lunes no se aplicó Calborón, ese
  // lunes ya pasó. Por eso va como destacado y no solo como tabla al pie.
  if (d.protocoloPendientes.length > 0) {
    const porTarea = new Map<string, string[]>();
    for (const p of d.protocoloPendientes) {
      if (!porTarea.has(p.tarea.nombre)) porTarea.set(p.tarea.nombre, []);
      porTarea.get(p.tarea.nombre)!.push(fmtDiaCorto(p.fecha));
    }
    const detalle = [...porTarea.entries()].map(([nombre, dias]) => `${nombre} (${dias.join(', ')})`).join(' · ');
    push({
      tono: 'malo',
      titulo: `Protocolo: ${d.protocoloPendientes.length} ${d.protocoloPendientes.length === 1 ? 'tarea sin registrar' : 'tareas sin registrar'} esta semana`,
      detalle: `${detalle}. Sin registro no se puede verificar si se aplicó ni en qué condiciones.`,
    });
  }

  // ── Mesadas muy vacías ──
  const muyBajas = d.mesadasBajas.filter((m) => m.pct < 70);
  if (muyBajas.length > 0) {
    push({
      tono: 'malo',
      titulo: `${muyBajas.length} mesada(s) por debajo del 70% de ocupación`,
      // Con los días, no solo el promedio: un 60% de un día suelto de recambio y un 60%
      // sostenido toda la semana se ven igual en el promedio y no son lo mismo.
      detalle: muyBajas
        .map((m) => `N${m.nave} ${m.nombre} (${m.pct}%${m.diasConDatos ? `, ${m.diasBajo} de ${m.diasConDatos} días` : ''})`)
        .join(' · '),
    });
  }

  // Primero lo malo (es lo que hay que accionar), después lo bueno. Tope de 8 para que la
  // sección siga siendo un titular y no otra tabla larga.
  //
  // Las alertas de venta van ARRIBA y fuera del tope. Todo lo demás de esta lista es un
  // número que se movió más de lo normal — información. Una alerta de venta es una tarea
  // concreta con nombre y apellido: llamar a un cliente que dejó de pedir, ir a buscar
  // cajones, borrar una venta cargada dos veces. Si el tope la empuja afuera porque esa
  // semana la lechuga subió 30%, se pierde lo único accionable del bloque.
  const orden = (t: TonoDestacado) => (t === 'malo' ? 0 : t === 'aviso' ? 1 : t === 'bueno' ? 2 : 3);
  // El tope es por área y no global. Con un tope único, una semana con muchas alertas de
  // ventas dejaba a Marcelo sin ninguna —o al revés— y el que no tiene alertas no es que no
  // tenga temas: es que se las comió el otro.
  const porArea = (a: AreaDestacado) => out
    .filter((x) => x.area === a)
    .sort((x, y) => orden(x.tono) - orden(y.tono))
    .slice(0, 8);
  return [...d.alertasVenta, ...porArea('ventas'), ...porArea('operaciones')];
}

export interface ReporteSemanalData {
  destacados: Destacado[];
  // Las alertas de venta del día que se genera el reporte: cajones que no volvieron,
  // clientes que dejaron de pedir, ventas o facturas cargadas dos veces. Se arman en
  // `obtenerDatosReporteSemanal` porque necesitan leer hojas (cajones, comprobantes), y
  // `destacadosDeLaSemana` solo las antepone al resto.
  alertasVenta: Destacado[];
  fechaGenerado: string;
  ventasSemana: VentasRango;
  ventasSemanaAnterior: VentasRango;
  ventasMesActual: ResumenMesActual;
  ventasMesAnteriorTotal: number;
  ventasMesAnteriorMonto: number;
  // El precio promedio del mes pasado, para poder comparar el de este. Estaba calculado
  // pero no salia de la funcion, asi que el dato existia y no se podia mostrar.
  precioPromedioMesAnterior: number;
  clientesVariacion: ClienteVariacionSemana[];
  // Las dos ventanas que compara el reporte, en dd/mm. Van en los datos y no se arman en el
  // HTML para que el mail diga exactamente el rango que se usó en la cuenta: "esta semana"
  // son los últimos 7 días corridos contando hoy, no lunes a domingo, y eso cambia qué
  // entra en cada columna.
  rangoSemana: { desde: string; hasta: string };
  rangoSemanaAnterior: { desde: string; hasta: string };
  proyeccionMesActual: { rucula: number; lechuga: number };
  cosechaRealMesAnterior: { rucula: number; lechuga: number };
  cicloSemana: { rucula: number; lechuga: number };
  cicloSemanaAnterior: { rucula: number; lechuga: number };
  cicloMesAnterior: { rucula: number; lechuga: number };
  pesoSemana: PesoPromedioMes;
  pesoMesAnterior: PesoPromedioMes;
  // Promedio de la SEMANA, no la foto del día que se genera el reporte.
  ocupacion: { nave: number; pct: number }[];
  diasOcupacion: number;  // sobre cuántos días se promedió (0 = es la foto de hoy)
  mesadasBajas: { nombre: string; nave: number; pct: number; diasBajo?: number; diasConDatos?: number }[];
  mesadasVacias: MesadaVacia[];
  plantasPerdidasSubocupacion: PlantasPerdidasSubocupacion;
  ventasSemanas: PuntoVentaCultivoSemana[];
  descartePorFase: DescarteFaseReporte[];
  // Protocolo de aplicaciones: lo que quedó sin registrar (la semana pasa y una aplicación
  // que no se hizo no se recupera, así que el reporte del viernes es el último momento útil
  // para verlo) y el cumplimiento de las últimas 4 semanas.
  descarteSemana: DescarteFaseReporte[];
  descarteSemanaAnterior: DescarteFaseReporte[];
  descarteMes: DescarteFaseReporte[];
  // Del 1 del mes a hoy. Es la ventana que pidió Marcos para el resumen de pérdida
  // (18-dic-2026): la semana sola no dice si viene así, y el mes pasado solo no dice cómo
  // viene este. Las tres juntas sí.
  descarteMesActual: DescarteFaseReporte[];
  protocoloPendientes: InstanciaTarea[];
  protocoloHoy: InstanciaTarea[];
  // Indicadores de gestión del MES (no de la semana): germinación, supervivencia,
  // productividad y plantas por km se miden mes contra mes — una semana suelta de estos
  // números es ruido. Van igual en el reporte semanal porque es lo que se lee cada viernes.
  indicadoresMes: { label: string; valor: string; pct: number | null; mejorSiSube: boolean; detalle?: string }[];
  // ── El resumen de arriba de todo, en tarjetas ──────────────────────────────────────
  //
  // Es la misma lectura rápida que la pantalla de estadísticas: cinco bloques con los
  // números que se miran primero y su variación. No calcula nada nuevo — toma los valores
  // que el reporte ya tenía, repartidos en seis tablas —; lo que agrega es poder verlos
  // juntos sin bajar.
  resumenTarjetas: { titulo: string; icono: string; items: { label: string; valor: string; pct: number | null; mejorSiSube: boolean; detalle?: string }[] }[];
  // Qué midió y contra qué, para cada registro fuera de rango de la semana. El contador
  // solo no deja decidir: no distingue un pH una décima arriba de una conductividad al triple.
  protocoloFueraDeRango: FueraDeRangoDetalle[];
  protocoloCumplimiento: { nombre: string; correspondian: number; cerradas: number; pendientes: number; fueraDeRango: number; pct: number | null }[];
  // Ventas cargadas que no llegaron a la factura. Va en el reporte del viernes porque es
  // el último momento en que todavía se puede corregir la semana.
  // Lo facturado según la app contra lo que hay en Xubio, últimos 30 días.
}

export async function obtenerDatosReporteSemanal(): Promise<ReporteSemanalData> {
  const [lotes, movimientos, ubicaciones, variedades, ventas, precios, clientes, historicas, registrosCamara, ocupacionHistorial, registrosProtocolo, configRows, productividadCache, registrosKm, movCajones] = await Promise.all([
    readSheet<Lote>('Lotes'), readSheet<Movimiento>('Movimientos'), readSheet<Ubicacion>('Ubicaciones'),
    readSheet<Variedad>('Variedades'), readSheet<VentaDia>('Ventas'), readSheet<PrecioVenta>('Precios'),
    readSheet<ClienteVenta>('Clientes'),
    readSheet<VentaHistorica>('VentasHistoricas').catch(() => []),
    readSheet<StockCamara>('StockCamara').catch(() => []),
    readSheet<OcupacionHistorialRow>('OcupacionHistorial').catch(() => []),
    readSheet<RegistroProtocolo>('ProtocoloRegistros').catch(() => []),
    readSheet<{ clave: string; valor: any }>('Configuracion').catch(() => []),
    readSheet<ProductividadDiaria>('ProductividadDiaria').catch(() => []),
    readSheet<KilometrajeVehiculo>('Kilometraje').catch(() => []),
    readSheet<CajonMovimiento>('CajonesMovimientos').catch(() => []),
  ]);
  void historicas; // no se usa en la evolución semanal (los históricos son totales mensuales)

  const hoy = new Date();
  const mesPasadoRef = mesAnteriorClamp(hoy);

  // ── Ventas: últimos 7 días vs los 7 días anteriores a esos ──
  const hastaHoy = fmtISO(hoy);
  // El contraste contra Xubio se fue a su propio informe (lib/informeFacturacion.ts), así
  // que este reporte dejó de pedirle comprobantes: era lo más lento que hacía.

  const desdeSemana = fmtISO(new Date(hoy.getTime() - 6 * 86400000));
  const hastaAnt = fmtISO(new Date(hoy.getTime() - 7 * 86400000));
  const desdeAnt = fmtISO(new Date(hoy.getTime() - 13 * 86400000));
  // Los artículos de alta propia: su plata es facturación del mes como cualquier otra.
  const extrasVenta = (await leerArticulosExtra()).map((a) => ({ key: a.key, unidad: a.unidad as string }));
  const ventasSemana = ventasEnRango(ventas, precios, clientes, desdeSemana, hastaHoy, lotes, extrasVenta);
  const ventasSemanaAnterior = ventasEnRango(ventas, precios, clientes, desdeAnt, hastaAnt, lotes, extrasVenta);

  // ── Descarte: esta semana, la anterior y el mes ──
  //
  // Se venía mirando solo el acumulado de cuatro semanas, y ese promedio tapa justo lo que
  // hay que ver: una semana mala se diluye entre tres buenas, y para cuando el acumulado se
  // mueve el problema ya pasó. Las tres ventanas juntas dicen si el número de esta semana es
  // un pico o la tendencia.
  const diaDe = (iso: string, finDelDia = false) => {
    const d = new Date(iso + (finDelDia ? 'T23:59:59' : 'T00:00:00'));
    return d;
  };
  const descarteSemana = descartePorFaseUltimasSemanas(lotes, movimientos, registrosCamara, 1, {
    desde: diaDe(desdeSemana), hasta: diaDe(hastaHoy, true),
  });
  const descarteSemanaAnterior = descartePorFaseUltimasSemanas(lotes, movimientos, registrosCamara, 1, {
    desde: diaDe(desdeAnt), hasta: diaDe(hastaAnt, true),
  });
  // ── Por qué el mes PASADO y no el mes en curso ────────────────────────────────────
  //
  // Esto era el 1 del mes a hoy. El reporte sale los viernes, así que el primer viernes de
  // cada mes "el mes" eran tres o cuatro días: el 4-dic-2026 salió "esta semana 43% · el
  // mes 0%" en el mismo renglón, que no es una contradicción —la semana va del 28/11 al
  // 4/12 y el descarte cayó el 28, 29 o 30, fuera de diciembre— pero se lee como un error
  // y hace dudar del número entero. Lo marcó Marcos ese día.
  //
  // El mes pasado completo es una base estable: dice si este número es nuevo o viene así,
  // que es para lo único que sirve la comparación. Mismo criterio que `cicloMesAnterior`.
  const descarteMes = descartePorFaseUltimasSemanas(lotes, movimientos, registrosCamara, 1, {
    desde: new Date(hoy.getFullYear(), hoy.getMonth() - 1, 1),
    hasta: new Date(hoy.getFullYear(), hoy.getMonth(), 0, 23, 59, 59),
  });
  // El mes en curso, del 1 a hoy. No reemplaza al de arriba: el mes pasado es la base
  // estable y este es el que se está formando.
  const descarteMesActual = descartePorFaseUltimasSemanas(lotes, movimientos, registrosCamara, 1, {
    desde: new Date(hoy.getFullYear(), hoy.getMonth(), 1),
    hasta: diaDe(hastaHoy, true),
  });

  // ── La camioneta se fue al reporte mensual ───────────────────────────────────────
  //
  // Marcos, 18-dic-2026: "lo de la camioneta hagamoslo mensualmente mejor, pasalo al
  // reporte mensual, y pone indicadores de este mes y del anterior".
  //
  // Tiene razón y el motivo está en el número: las unidades por km de una semana dependen
  // de qué clientes tocaron esa semana, no de cómo se está repartiendo. Una semana con La
  // Gallega y otra sin ella dan números que no se pueden comparar, y el reporte los ponía
  // uno al lado del otro con una flecha. Al mes eso se promedia solo.
  //
  // Vive ahora en /estadisticas/mensual, con este mes contra el anterior.

  // ── Ventas del mes en curso: acumulado a hoy, proyección a fin de mes y total real del mes pasado ──
  const ventasMesActual = resumenMesActual(ventas, precios, clientes, hoy, undefined, lotes, extrasVenta.map((a) => a.key));
  const diasEnMesPasado = new Date(mesPasadoRef.getFullYear(), mesPasadoRef.getMonth() + 1, 0).getDate();
  const resumenMesPasado = resumenMesActual(ventas, precios, clientes, mesPasadoRef, diasEnMesPasado, lotes, extrasVenta.map((a) => a.key));

  // ── El mes pasado CORTADO EN EL MISMO DÍA ────────────────────────────────────────
  //
  // "Total mes al día" se comparaba contra el mes pasado entero: veinte días contra
  // treinta. Ese −37% no decía que se vendiera menos, decía que falta un tercio del mes —
  // y empeoraba a principio de mes para recuperarse sola el día 1 del siguiente.
  //
  // Es el mismo error que tenía el indicador de productividad y se arregla igual: lo
  // parcial contra lo parcial. La proyección sigue comparándose contra el mes entero, que
  // ahí sí corresponde: una proyección a fin de mes contra un mes cerrado.
  const resumenMesPasadoAlDia = resumenMesActual(
    ventas, precios, clientes, mesPasadoRef,
    Math.min(hoy.getDate(), diasEnMesPasado),
    lotes, extrasVenta.map((a) => a.key),
  );
  const ventasMesAnteriorTotal = resumenMesPasado.unidadesMes;
  const ventasMesAnteriorMonto = resumenMesPasado.montoMes;

  // ── Proyección de cosecha MENSUAL (no semanal — la semanal no se estaba cumpliendo),
  // SOLO el mes en curso (a pedido: nada de proyección de meses futuros, muy poco
  // confiable a esa distancia) vs. lo realmente cosechado el mes pasado completo ──
  const [proyeccionMesActual] = proyeccionCosechaMensual(lotes, variedades, movimientos, 1);
  const inicioMesPasado = new Date(mesPasadoRef.getFullYear(), mesPasadoRef.getMonth(), 1);
  const finMesPasado = new Date(mesPasadoRef.getFullYear(), mesPasadoRef.getMonth() + 1, 0, 23, 59, 59);
  const cosechaRealMesAnterior = cosechaRealEnRango(lotes, movimientos, inicioMesPasado, finMesPasado);

  // ── Principales clientes de la semana, con variación vs. semana anterior ──
  const clientesVariacion = clientesConVariacionSemana(ventas, clientes, desdeSemana, hastaHoy, desdeAnt, hastaAnt, 6);

  // ── Descarte por cultivo Y por fase (dónde se pierde), últimas 4 semanas ──
  const descartePorFase = descartePorFaseUltimasSemanas(lotes, movimientos, registrosCamara, 4);

  // ── Indicadores de gestión del mes en curso vs. mes pasado ──
  // Mismo cálculo que las tarjetas del Panel (se reusan las mismas funciones, no se
  // recalcula nada aparte): mes en curso HASTA HOY contra el mes pasado hasta el mismo día,
  // para que la comparación sea de tramos iguales y no de un mes entero contra medio mes.
  const hoyInd = new Date();
  const mesAntInd = new Date(hoyInd.getFullYear(), hoyInd.getMonth() - 1, 1);
  const pctVsInd = (act: number | null, ant: number | null): number | null =>
    act === null || ant === null || !ant ? null : Math.round(((act - ant) / ant) * 100);
  const indicadoresMes: ReporteSemanalData['indicadoresMes'] = [];
  try {
    const gAct = germinacionYSupervivenciaMes(lotes, movimientos, hoyInd);
    const gAnt = germinacionYSupervivenciaMes(lotes, movimientos, mesAntInd);
    if (gAct.pctGerminacion !== null) indicadoresMes.push({
      label: 'Germinación (proxy)', valor: `${gAct.pctGerminacion}%`,
      pct: pctVsInd(gAct.pctGerminacion, gAnt.pctGerminacion), mejorSiSube: true,
      detalle: '% que llega vivo al primer trasplante — mezcla lo que no germinó con lo que se perdió en plantinera',
    });
    if (gAct.pctSupervivenciaPostTrasplante !== null) indicadoresMes.push({
      label: 'Supervivencia post-trasplante', valor: `${gAct.pctSupervivenciaPostTrasplante}%`,
      pct: pctVsInd(gAct.pctSupervivenciaPostTrasplante, gAnt.pctSupervivenciaPostTrasplante), mejorSiSube: true,
      detalle: '% que entra a F1 y llega vivo a cosecha',
    });

    const prodAct = productividadDeMes(lotes, productividadCache, hoyInd.getFullYear(), hoyInd.getMonth() + 1, hoyInd.getDate());
    const prodAnt = productividadDeMes(lotes, productividadCache, mesAntInd.getFullYear(), mesAntInd.getMonth() + 1);
    if (prodAct.productividad !== null) indicadoresMes.push({
      label: 'Mano de obra (paq/hs hombre)', valor: `${prodAct.productividad.toLocaleString('es-AR')} paq/h`,
      pct: pctVsInd(prodAct.productividad, prodAnt.productividad), mejorSiSube: true,
      detalle: 'paquetes cosechados ÷ horas-hombre reales · mes pasado completo como referencia',
    });

    const desdeAct = fmtISO(new Date(hoyInd.getFullYear(), hoyInd.getMonth(), 1));
    const hastaAct = fmtISO(hoyInd);
    const desdeAnt = fmtISO(new Date(mesAntInd.getFullYear(), mesAntInd.getMonth(), 1));
    const hastaAnt = fmtISO(new Date(mesAntInd.getFullYear(), mesAntInd.getMonth(), hoyInd.getDate()));
    const kmAct = kmEnRango(registrosKm, VEHICULO_PARTNER, desdeAct, hastaAct);
    const kmAnt = kmEnRango(registrosKm, VEHICULO_PARTNER, desdeAnt, hastaAnt);
    if (kmAct > 0) {
      const plkAct = Math.round((plantasCosechadasEnRango(lotes, desdeAct, hastaAct) / kmAct) * 10) / 10;
      const plkAnt = kmAnt > 0 ? Math.round((plantasCosechadasEnRango(lotes, desdeAnt, hastaAnt) / kmAnt) * 10) / 10 : null;
      indicadoresMes.push({
        label: 'Plantas cosechadas / km', valor: `${plkAct.toLocaleString('es-AR')} pl/km`,
        pct: pctVsInd(plkAct, plkAnt), mejorSiSube: true,
        detalle: `${fmtN(kmAct)} km recorridos en el mes`,
      });
    }
  } catch { /* un indicador que no se puede calcular no puede tumbar el reporte entero */ }

  // ── Protocolo de aplicaciones ──
  const cfgProtocolo = leerConfigProtocolo(configRows);
  const hoyProtocolo = fechaArgentinaHoy();
  const protocoloPendientes = tareasVencidas(cfgProtocolo, registrosProtocolo, hoyProtocolo, 7);
  const protocoloHoy = tareasProtocoloDelDia(hoyProtocolo, cfgProtocolo, registrosProtocolo, hoyProtocolo)
    .filter((i) => i.estado === 'pendiente' || i.estado === 'sin_decidir');
  const protocoloCumplimiento = cumplimientoProtocolo(
    fmtISO(new Date(new Date(hoyProtocolo + 'T12:00:00').getTime() - 27 * 86400000)), hoyProtocolo,
    cfgProtocolo, registrosProtocolo, hoyProtocolo,
  ).filter((c) => c.correspondian > 0).map((c) => ({
    nombre: c.tarea.nombre,
    correspondian: c.correspondian,
    cerradas: c.hechas + c.noAplica,
    pendientes: c.pendientes,
    fueraDeRango: c.fueraDeRango,
    pct: c.pct,
  }));

  // ── Ciclos F2: esta semana vs. semana pasada (rolling, mismo criterio que el Panel) y vs. mes pasado ──
  const ciclosSemanas = ciclosPorSemana(lotes, movimientos);
  const ultSem = ciclosSemanas[ciclosSemanas.length - 1] || { rucula: 0, lechugaF2: 0 };
  const antSem = ciclosSemanas[ciclosSemanas.length - 2] || { rucula: 0, lechugaF2: 0 };
  const cicloSemana = { rucula: ultSem.rucula || 0, lechuga: ultSem.lechugaF2 || 0 };
  const cicloSemanaAnterior = { rucula: antSem.rucula || 0, lechuga: antSem.lechugaF2 || 0 };
  const cicloMesAnterior = cicloMesPromedio(lotes, movimientos, mesPasadoRef);

  // ── Plantas perdidas por subocupación esta semana — traduce los tubos vacíos F2 a
  // plantas usando el ciclo ACTUAL de la semana (cicloSemana, recién calculado arriba)
  // como referencia, para darle dimensión real a lo que se dejó de producir. Si esta
  // semana no tuvo ninguna cosecha (sin ciclo real), cae a un ciclo de referencia
  // razonable (35d rúcula / 40d lechuga) para no dejar el cálculo en cero solo por eso. ──
  const plantasPerdidasSubocupacion = plantasPerdidasPorSubocupacion(
    ocupacionHistorial, ubicaciones, desdeSemana, hastaHoy,
    cicloSemana.rucula || 35, cicloSemana.lechuga || 40,
    movimientos, // margen de 24hs post-cosecha
  );

  // ── Peso promedio de esta semana vs. promedio del mes pasado completo ──
  const desde7 = new Date(hoy); desde7.setDate(desde7.getDate() - 7);
  const pesoSemana = pesoPromedioRango(lotes, desde7, hoy);
  const pesoMesAnterior = pesoPromedioMes(lotes, mesPasadoRef);

  // ── Ocupación de la SEMANA por nave + mesadas por debajo del 80% en promedio ──
  //
  // El corte del detalle bajó de 90 a 80 (Marcos, nov-2026). Al 90 entraba media granja:
  // una mesada recién trasplantada o a punto de cosecharse está abajo del 90 por el ciclo,
  // no por un problema, y una lista de veinte nombres donde diecisiete son normales se
  // deja de leer. Abajo del 80 ya es un hueco que se podría estar usando.
  //
  // Antes esto era la foto del momento en que se genera el reporte, y eso hacía que todo
  // el informe dependiera del día que le tocó: cosechar una mesada grande un viernes
  // mostraba la semana entera con mala ocupación aunque hubiera estado llena de lunes a
  // jueves. Ahora se promedia sobre el historial diario, ponderado por tubos, perdonando
  // el hueco de un día del recambio entre cosecha y trasplante (ver DIAS_HUECO_PERDONADOS).
  const tubosMesadas = tubosPorMesada(ubicaciones, lotes);
  const ocupacionSemana = ocupacionSemanalPorNave(ocupacionHistorial, desdeSemana, hastaHoy);
  const mesadasBajasSem = mesadasBajasSemana(ocupacionHistorial, desdeSemana, hastaHoy, UMBRAL_MESADA_BAJA);
  // Si el historial diario todavía no tiene datos de la semana, se cae a la foto de hoy —
  // es peor no mostrar nada que mostrar un número de un solo día, aclarándolo.
  const hayHistorialSemana = ocupacionSemana.length > 0;
  const ocupacion = hayHistorialSemana ? ocupacionSemana.map(o => ({ nave: o.nave, pct: o.pct })) : tubosMesadas.map((n: any) => {
    const f2 = (n.mesadas || []).filter((m: any) => m.sector_fase !== 'fase_1');
    const tot = f2.reduce((s: number, m: any) => s + m.tubos_totales, 0);
    const ocu = f2.reduce((s: number, m: any) => s + m.tubos_ocupados, 0);
    return { nave: n.nave, pct: tot > 0 ? Math.round((ocu / tot) * 100) : 0 };
  });
  const mesadasBajas = hayHistorialSemana
    ? mesadasBajasSem.map(m => ({ nombre: m.nombre, nave: m.nave, pct: m.pct, diasBajo: m.diasBajo, diasConDatos: m.diasConDatos }))
    : tubosMesadas.flatMap((n: any) => (n.mesadas || [])
        .filter((m: any) => m.sector_fase !== 'fase_1' && m.tubos_totales > 10 && m.ocupacion_pct < UMBRAL_MESADA_BAJA)
        .map((m: any) => ({ nombre: String(m.nombre).replace(/^Nave \d+ - /, ''), nave: n.nave, pct: m.ocupacion_pct })))
        .sort((a: any, b: any) => a.pct - b.pct);
  const diasOcupacion = hayHistorialSemana ? Math.max(...ocupacionSemana.map(o => o.diasConDato)) : 0;
  // "mesadasBajas" es la foto de HOY; esto es la película de la SEMANA — qué mesada estuvo
  // sin una sola planta más de 2 días seguidos, aunque para cuando se genera el reporte ya
  // se haya vuelto a sembrar y el snapshot de arriba no lo muestre más.
  const mesadasVacias = mesadasVaciasEnLaSemana(ocupacionHistorial, desdeSemana, hastaHoy, 2);

  // ── Ventas por cultivo, últimas 4 semanas calendario completas (lunes a domingo) ──
  const ventasSemanas = ventasPorCultivoUltimasSemanas(ventas, precios, clientes, 4, hoy, lotes);

  // El stock en cámara y el faltante de los ajustes salieron del reporte (nov-2026). No
  // es un dato de la semana: el stock de cámara se mira el día que se cuenta, en Stocks,
  // y una foto del viernes no dice nada que se pueda accionar el lunes. El descarte de
  // cámara —lo que efectivamente se tiró— sigue en "Dónde se está perdiendo producto".

  // ── Resumen en tarjetas ────────────────────────────────────────────────────────────
  //
  // Todo sale de variables que ya están calculadas arriba. Si alguno de estos números se
  // recalculara acá con otro criterio, el resumen y la tabla de más abajo dirían cosas
  // distintas sobre lo mismo en el mismo mail.
  const pctT = (act: number | null, ant: number | null): number | null =>
    act === null || ant === null || !ant ? null : Math.round(((act - ant) / ant) * 100);

  // ── El total de la semana ─────────────────────────────────────────────────────────
  //
  // Es el período DEL REPORTE y no estaba: el bloque de ventas empezaba por el mes, así que
  // el reporte semanal no decía cuánto se vendió esa semana. Las dos puntas, unidades y
  // plata: el mismo volumen a otro precio es otra semana, y con una sola de las dos no se
  // distingue.
  //
  // Sale de `ventasSemana` / `ventasSemanaAnterior`, las mismas variables que ya alimentan
  // el detalle por producto de más abajo. Si acá se recalculara con otro criterio, el total
  // y la suma de sus productos no darían lo mismo en el mismo mail.
  const unidadesDe = (r: typeof ventasSemana) =>
    r.rucula.unidades + r.lechuga.unidades + r.albahaca.unidades + r.otros.unidades;
  const montoDe = (r: typeof ventasSemana) =>
    r.rucula.monto + r.lechuga.monto + r.albahaca.monto + r.otros.monto;

  const uSem = unidadesDe(ventasSemana), uSemAnt = unidadesDe(ventasSemanaAnterior);
  const mSem = montoDe(ventasSemana), mSemAnt = montoDe(ventasSemanaAnterior);

  const itemsVentas: ReporteSemanalData['indicadoresMes'] = [
    { label: 'Esta semana', valor: `${fmtN(uSem)} u`,
      pct: pctT(uSem, uSemAnt), mejorSiSube: true,
      detalle: `contra ${fmtN(uSemAnt)} u de la semana anterior` },
    { label: 'Esta semana en $', valor: `$${fmtN(mSem)}`,
      pct: pctT(mSem, mSemAnt), mejorSiSube: true,
      detalle: `contra $${fmtN(mSemAnt)} de la semana anterior` },
    // El mes NO va acá. Estaba repetido: estos mismos números salen abajo en "Ventas —
    // mes en curso", y ahí además están en plata y con la proyección. Dos lugares que
    // dicen lo mismo obligan a compararlos para confirmar que dicen lo mismo.
    { label: 'Precio promedio del mes', valor: `$${fmtN(ventasMesActual.precioPromedioMes)}`,
      pct: pctT(ventasMesActual.precioPromedioMes, resumenMesPasado.precioPromedioMes), mejorSiSube: true,
      detalle: 'el único dato del mes que no se repite abajo' },
  ];
  // ── La venta por producto, que era lo que no se veía ──────────────────────────────
  //
  // El total dice que la venta se movió, no de qué. Una semana con rúcula −25% y lechuga
  // +25% da un total plano y es la semana que hay que mirar. Va la SEMANA contra la
  // anterior, que es el período del reporte.
  for (const [label, act, ant] of [
    ['Rúcula (sem)', ventasSemana.rucula, ventasSemanaAnterior.rucula],
    ['Lechuga (sem)', ventasSemana.lechuga, ventasSemanaAnterior.lechuga],
    ['Albahaca (sem)', ventasSemana.albahaca, ventasSemanaAnterior.albahaca],
    ['Otros artículos (sem)', ventasSemana.otros, ventasSemanaAnterior.otros],
  ] as const) {
    // Un producto que no se vendió en ninguna de las dos semanas no ocupa una tarjeta.
    if (act.unidades === 0 && ant.unidades === 0) continue;
    itemsVentas.push({
      label, valor: `${fmtN(act.unidades)} u`,
      pct: pctT(act.unidades, ant.unidades), mejorSiSube: true,
    });
  }
  const cajonesSem = ventasSemana.rucula.cajones + ventasSemana.lechuga.cajones;
  const cajonesSemAnt = ventasSemanaAnterior.rucula.cajones + ventasSemanaAnterior.lechuga.cajones;
  if (cajonesSem > 0 || cajonesSemAnt > 0) {
    itemsVentas.push({
      label: 'Cajones (sem)', valor: `${fmtN(cajonesSem)} caj`,
      pct: pctT(cajonesSem, cajonesSemAnt), mejorSiSube: true,
      detalle: `${ventasMesActual.pctCajones}% del volumen del mes salió en cajón`,
    });
  }

  const resumenTarjetas: ReporteSemanalData['resumenTarjetas'] = [
    { titulo: 'Ventas', icono: '💰', items: itemsVentas },
    { titulo: 'Ciclos', icono: '🔁', items: [
      // Menos días de ciclo es mejor: la planta sale antes y la mesada se libera antes.
      { label: 'Rúcula', valor: `${fmtN(cicloSemana.rucula)}d`, pct: pctT(cicloSemana.rucula, cicloMesAnterior.rucula), mejorSiSube: false },
      { label: 'Lechuga', valor: `${fmtN(cicloSemana.lechuga)}d`, pct: pctT(cicloSemana.lechuga, cicloMesAnterior.lechuga), mejorSiSube: false },
    ].filter((x) => !x.valor.startsWith('0')) },
    { titulo: 'Pesos', icono: '⚖️', items: [
      // Más pesado es mejor: el mismo paquete lleva más producto.
      { label: 'Rúcula (paq)', valor: `${fmtN(pesoSemana.rucula)}g`, pct: pctT(pesoSemana.rucula, pesoMesAnterior.rucula), mejorSiSube: true },
      { label: 'Crespa (paq)', valor: `${fmtN(pesoSemana.lechugaCrespa)}g`, pct: pctT(pesoSemana.lechugaCrespa, pesoMesAnterior.lechugaCrespa), mejorSiSube: true },
      { label: 'Roble (paq)', valor: `${fmtN(pesoSemana.lechugaRoble)}g`, pct: pctT(pesoSemana.lechugaRoble, pesoMesAnterior.lechugaRoble), mejorSiSube: true },
    ].filter((x) => !x.valor.startsWith('0')) },
    { titulo: 'Ocupación', icono: '🏠', items: ocupacion.map((o) => ({
      label: `Nave ${o.nave}`, valor: `${o.pct}%`, pct: null, mejorSiSube: true,
    })) },
    { titulo: 'Producción', icono: '📊', items: indicadoresMes },
  ].filter((g) => g.items.length > 0);

  // ── Alertas de venta ────────────────────────────────────────────────
  //
  // Hasta acá, "Para mirar" eran todos números que se movieron más de lo normal. Faltaba
  // lo otro: las cosas que hay que ir a hacer, que vivían solo en la pantalla de Ventas y
  // en el mail diario del área. El reporte semanal lo leen los cuatro, y es donde se mira
  // la semana completa — es el lugar donde una de estas todavía se puede resolver.
  //
  // Son los mismos generadores que usan la pantalla y el mail diario, importados. Cada una
  // va agrupada en UN renglón y no en uno por cliente: acá es un titular, el detalle
  // entero está en la pantalla que linkea cada alerta.
  //
  // Si algo de esto falla —una hoja que no se puede leer, el caché de Xubio vacío— el
  // reporte sale igual sin esas alertas: un reporte entero no se cae por un bloque.
  const alertasVenta: Destacado[] = [];
  try {
    const cajones = alertasCajones(saldoPorCliente(movCajones, clientes, hoy), 7);
    if (cajones.length) {
      const top = cajones.slice(0, 5);
      alertasVenta.push({
        area: 'ventas',
        id: 'cajones',
        tono: 'malo',
        titulo: `${cajones.length} ${cajones.length === 1 ? 'cliente tiene' : 'clientes tienen'} cajones sin devolver`,
        detalle: top.map((c) => `${c.nombre} (${c.saldo} caj, ${c.diasSinMovimiento} días)`).join(' · ')
          + (cajones.length > top.length ? ` y ${cajones.length - top.length} más.` : '.'),
      });
    }

    // ── Un renglón por cliente, con el color de su gravedad ────────────────────────────
    //
    // Antes era una sola línea con cinco clientes separados por puntos. Marcos lo pidió al
    // revés (5-dic-2026): "marcámelo en distintas líneas y con distintos colores según la
    // gravedad". Tiene razón y no es estética: un cliente que hace siete días que no pide
    // puede estar de vacaciones, y uno que hace veinte y compraba tres mil unidades ya se
    // fue a otro proveedor. Apelotonados en un renglón gris los dos pesan igual, y el que
    // urge se lee último.
    //
    // La gravedad sale de las dos cosas juntas, no de una: los días sin pedir y lo que
    // compraba. Perder a alguien que movía 3.000 unidades es otra cosa que perder a uno
    // que movía 60, y que haga tres semanas no es lo mismo que que haga una.
    //
    // Y van solo los de MÁS DE UNA SEMANA (pedido de Marcos, 10-dic-2026). El cálculo de
    // base entra a los 7 días, que para un cliente que pide dos veces por semana es una
    // sola vez que no pidió: puede ser un feriado, un stock que le sobró o que pidió el
    // jueves en vez del martes. Nombrarlo igual llena la lista de clientes que la semana
    // que viene van a estar pidiendo de nuevo, y es así como se deja de leer el bloque
    // entero. Pasada la semana ya no es una salteada: dejó de pedir.
    const DIAS_MINIMO_SEMANAL = 7;
    const sinPedir = clientesSinPedir(ventas, clientes, hastaHoy).filter((c) => c.dias > DIAS_MINIMO_SEMANAL);
    for (const c of sinPedir.slice(0, 8)) {
      const grande = c.unidadesUltimas8Semanas >= 500;
      const tono: TonoDestacado = (c.dias >= 14 || (c.dias >= 10 && grande)) ? 'malo' : 'aviso';
      alertasVenta.push({
        area: 'ventas',
        id: `sin-pedir-${c.id_control}`,
        tono,
        titulo: `${c.nombre} — ${c.dias} días sin pedir`,
        detalle: `Compraba ${fmtN(c.unidadesUltimas8Semanas)} u en 8 semanas.`
          + (c.dias >= 14 ? ' Hace más de dos semanas: conviene llamar.' : ''),
      });
    }
    if (sinPedir.length > 8) {
      alertasVenta.push({
        area: 'ventas', id: 'sin-pedir-resto', tono: 'neutro',
        titulo: `y ${sinPedir.length - 8} clientes más sin pedir`,
        detalle: 'Están todos en Ventas → clientes que dejaron de pedir.',
      });
    }

    // ── Lo que ya NO va acá: ventas y facturas cargadas dos veces ──────────────────────
    //
    // Salió el 5-dic-2026, a pedido de Marcos: "sacame las alertas de facturación o
    // cobros". Este reporte pasó a estar partido por responsable —Juan Pablo ventas,
    // Marcelo operaciones— y una factura duplicada no es de ninguno de los dos: es de
    // administración, y ya tiene dos mails propios que salen TODOS los días (el resumen
    // de facturación por día y el de ventas sin facturar). Repetirlo acá, una vez por
    // semana y más tarde, no agregaba un día de reacción: agregaba una tercera copia, que
    // es como se desactiva un aviso.
    } catch (e) {
    console.error('[reporteSemanal] alertas de venta:', e);
  }

  // Los destacados se arman al final, sobre todo lo demás ya calculado — no leen nada por
  // su cuenta, solo marcan lo que se sale de lo normal en esos mismos números.
  const datosSinDestacados = {
    fechaGenerado: fmtISO(hoy),
    ventasSemana, ventasSemanaAnterior, ventasMesActual, ventasMesAnteriorTotal, ventasMesAnteriorMonto, clientesVariacion,
    rangoSemana: { desde: fmtDiaCorto(desdeSemana), hasta: fmtDiaCorto(hastaHoy) },
    rangoSemanaAnterior: { desde: fmtDiaCorto(desdeAnt), hasta: fmtDiaCorto(hastaAnt) },
    precioPromedioMesAnterior: resumenMesPasado.precioPromedioMes,
    proyeccionMesActual, cosechaRealMesAnterior,
    cicloSemana, cicloSemanaAnterior, cicloMesAnterior,
    pesoSemana, pesoMesAnterior,
    ocupacion, diasOcupacion, mesadasBajas, mesadasVacias, plantasPerdidasSubocupacion, ventasSemanas, alertasVenta,
    descarteSemana, descarteSemanaAnterior, descarteMes, descarteMesActual,
    protocoloPendientes, protocoloHoy, protocoloCumplimiento, indicadoresMes, resumenTarjetas,
    protocoloFueraDeRango: detalleFueraDeRango(registrosProtocolo, desdeSemana, hastaHoy),
    descartePorFase,
  };
  return { ...datosSinDestacados, destacados: destacadosDeLaSemana(datosSinDestacados) };
}

// ── Armado del mail y envío (Resend) ──

const fmtN = (n: number) => Math.round(n).toLocaleString('es-AR');
const fmtMoneda = (n: number) => '$' + Math.round(n).toLocaleString('es-AR');
const fmtDiaCorto = (iso: string) => { const [, m, dd] = iso.split('-'); return `${dd}/${m}`; };
function pct(actual: number, ref: number): number | null { return ref ? Math.round(((actual - ref) / ref) * 100) : null; }
function flechaHtml(p: number | null, mejorSiSube: boolean): string {
  if (p === null) return '<span style="color:#9ca3af">—</span>';
  const bueno = mejorSiSube ? p > 0 : p < 0;
  const color = p === 0 ? '#9ca3af' : bueno ? '#059669' : '#dc2626';
  const flecha = p > 0 ? '↑' : p < 0 ? '↓' : '·';
  return `<span style="color:${color};font-weight:700">${flecha} ${Math.abs(p)}%</span>`;
}
// Igual que flechaHtml pero en paquetes en vez de %, para valores que pueden cruzar cero
// (un % ahí no dice nada útil — ej. pasar de -10 a +3 no es "-130%").
function flechaPaqHtml(delta: number, mejorSiSube: boolean): string {
  const bueno = mejorSiSube ? delta > 0 : delta < 0;
  const color = delta === 0 ? '#9ca3af' : bueno ? '#059669' : '#dc2626';
  const flecha = delta > 0 ? '↑' : delta < 0 ? '↓' : '·';
  return `<span style="color:${color};font-weight:700">${flecha} ${Math.abs(delta)} paq</span>`;
}

function filaVentas(label: string, actual: { unidades: number; monto: number }, ref: { unidades: number; monto: number }): string {
  return `<tr>
    <td style="padding:6px 10px;border-bottom:1px solid #eee;font-weight:600">${label}</td>
    <td style="padding:6px 10px;border-bottom:1px solid #eee;text-align:right">${fmtN(actual.unidades)} u</td>
    <td style="padding:6px 10px;border-bottom:1px solid #eee;text-align:right">${fmtMoneda(actual.monto)}</td>
    <td style="padding:6px 10px;border-bottom:1px solid #eee;text-align:right">${flechaHtml(pct(actual.unidades, ref.unidades), true)}</td>
  </tr>`;
}

// Gráfico de barras "email-safe": dos series por columna, con altura real (no
// acumulada a 100%) — para proyección de cosecha. Usa tablas anidadas con una celda
// "espaciadora" arriba de cada barra en vez de flexbox: Outlook (y varios clientes de
// mail más) no soporta display:flex, así que las barras quedaban colgando desde arriba
// en vez de crecer desde una base común abajo. Con tablas, cada <td> apila de forma
// predecible en cualquier cliente.
function graficoBarrasHtml(
  puntos: { label: string; a: number; b: number }[],
  colorA: string, colorB: string, nombreA: string, nombreB: string
): string {
  const max = Math.max(...puntos.flatMap(p => [p.a, p.b]), 1);
  const ALTO = 70;
  const barraHtml = (valor: number, color: string, nombre: string) => {
    const h = Math.max(1, Math.round((valor / max) * ALTO));
    const espacio = Math.max(0, ALTO - h);
    return `<table cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse"><tr>
        <td style="height:${espacio}px;line-height:${espacio}px;font-size:1px">&nbsp;</td>
      </tr><tr>
        <td width="14" style="width:14px;height:${valor > 0 ? h : 0}px;line-height:${valor > 0 ? h : 0}px;background:${color};border-radius:2px 2px 0 0;font-size:1px" title="${nombre} ${valor}">&nbsp;</td>
      </tr></table>`;
  };
  const cols = puntos.map(p => `<td style="text-align:center;vertical-align:bottom;padding:0 6px">
      <table cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse"><tr>
        <td style="vertical-align:bottom;padding:0 1px">${barraHtml(p.a, colorA, nombreA)}</td>
        <td style="vertical-align:bottom;padding:0 1px">${barraHtml(p.b, colorB, nombreB)}</td>
      </tr></table>
      <div style="font-size:9px;color:#9ca3af;margin-top:3px;white-space:nowrap">${p.label}</div>
      <div style="font-size:9px;color:${colorA};font-weight:700;white-space:nowrap">${fmtN(p.a)}</div>
      <div style="font-size:9px;color:${colorB};font-weight:700;white-space:nowrap">${fmtN(p.b)}</div>
    </td>`).join('');
  return `<table cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse"><tr>${cols}</tr></table>
    <p style="font-size:11px;color:#9ca3af;margin:6px 0 0">
      <span style="color:${colorA}">■</span> ${nombreA} · <span style="color:${colorB}">■</span> ${nombreB}
    </p>`;
}

function filaCliente(c: ClienteVariacionSemana): string {
  // ── Esta columna es un % y nada más ──────────────────────────────────────────────
  //
  // Marcos, 18-dic-2026: "la variacion de clientes esta en % en algunos clientes y en
  // paquetes en otras".
  //
  // Pasaba cuando la semana pasada era cero: no hay % contra cero, y la celda caía a
  // paquetes. Quedaba una columna con "↑ 94%" arriba de "↑ 300 paq", que además decía
  // paquetes donde el resto de la tabla dice unidades, y repetía la columna Diferencia
  // que ya tiene ese mismo +300 u al lado.
  //
  // Un cliente que no compró la semana pasada no subió un porcentaje: es nuevo esta
  // semana. Eso se dice con esa palabra, que no se confunde con un número.
  const deltaTxt = c.deltaPct !== null
    ? flechaHtml(c.deltaPct, true)
    : (c.actual > 0
      ? '<span style="color:#059669;font-weight:700">nuevo</span>'
      : '<span style="color:#9ca3af">—</span>');
  // Menos facturas que la semana pasada se marca: es el caso que hay que mirar, porque
  // una entrega que no se cargó se ve igual que una semana floja si solo se miran unidades.
  const menos = c.facturas < c.facturasAnterior;
  return `<tr>
    <td style="padding:6px 10px;border-bottom:1px solid #eee;font-weight:600">${c.nombre}</td>
    <td style="padding:6px 10px;border-bottom:1px solid #eee;text-align:right;${menos ? 'color:#b45309;font-weight:700' : ''}">
      ${c.facturas}${menos ? ` <span style="font-weight:400;font-size:11px">(tenía ${c.facturasAnterior})</span>` : ''}
    </td>
    <td style="padding:6px 10px;border-bottom:1px solid #eee;text-align:right">${fmtN(c.actual)} u</td>
    <td style="padding:6px 10px;border-bottom:1px solid #eee;text-align:right">${c.deltaUnidades >= 0 ? '+' : ''}${c.deltaUnidades} u</td>
    <td style="padding:6px 10px;border-bottom:1px solid #eee;text-align:right">${deltaTxt}</td>
  </tr>`;
}

export function construirHtml(d: ReporteSemanalData): string {
  // ── El total sumaba solo rúcula y lechuga ──────────────────────────────────────
  //
  // La albahaca y los artículos dados de alta desde Admin quedaban afuera del total y
  // tampoco tenían fila: su venta aparecía únicamente en las tarjetas de arriba. O sea que
  // el "Total" de la semana no era el total, y nada lo decía — 195 u de albahaca se
  // perdían entre una tabla y la otra.
  const sumar = (r: VentasRango) => ({
    unidades: r.rucula.unidades + r.lechuga.unidades + r.albahaca.unidades + r.otros.unidades,
    monto: r.rucula.monto + r.lechuga.monto + r.albahaca.monto + r.otros.monto,
  });
  const totalActual = sumar(d.ventasSemana);
  const totalAnterior = sumar(d.ventasSemanaAnterior);
  // Los cajones de la semana: lo unico de las tarjetas viejas que ninguna tabla tenia.
  const cajSem = d.ventasSemana.rucula.cajones + d.ventasSemana.lechuga.cajones;
  const cajSemAnt = d.ventasSemanaAnterior.rucula.cajones + d.ventasSemanaAnterior.lechuga.cajones;
  // Albahaca y "otros" solo si hubo algo: una fila en cero todas las semanas es ruido.
  const hubo = (k: 'albahaca' | 'otros') =>
    d.ventasSemana[k].unidades > 0 || d.ventasSemanaAnterior[k].unidades > 0;
  const ventasFilas = filaVentas('Rúcula', d.ventasSemana.rucula, d.ventasSemanaAnterior.rucula)
    + filaVentas('Lechuga', d.ventasSemana.lechuga, d.ventasSemanaAnterior.lechuga)
    + (hubo('albahaca') ? filaVentas('Albahaca', d.ventasSemana.albahaca, d.ventasSemanaAnterior.albahaca) : '')
    + (hubo('otros') ? filaVentas('Otros artículos', d.ventasSemana.otros, d.ventasSemanaAnterior.otros) : '')
    + `<tr style="background:#fafafa"><td style="padding:6px 10px;font-weight:800">Total</td>
        <td style="padding:6px 10px;text-align:right;font-weight:800">${fmtN(totalActual.unidades)} u</td>
        <td style="padding:6px 10px;text-align:right;font-weight:800">${fmtMoneda(totalActual.monto)}</td>
        <td style="padding:6px 10px;text-align:right">${flechaHtml(pct(totalActual.unidades, totalAnterior.unidades), true)}</td>
      </tr>`;

  const clientesFilas = d.clientesVariacion.map(filaCliente).join('');

  const cosechaFilas = (['rucula', 'lechuga'] as const).map((c) => {
    const label = c === 'rucula' ? 'Rúcula' : 'Lechuga';
    const proy = d.proyeccionMesActual[c];
    const real = d.cosechaRealMesAnterior[c];
    return `<tr>
      <td style="padding:6px 10px;border-bottom:1px solid #eee;font-weight:600">${label}</td>
      <td style="padding:6px 10px;border-bottom:1px solid #eee;text-align:right">${fmtN(proy)} paq/u</td>
      <td style="padding:6px 10px;border-bottom:1px solid #eee;text-align:right">${fmtN(real)} paq/u</td>
      <td style="padding:6px 10px;border-bottom:1px solid #eee;text-align:right">${flechaHtml(pct(proy, real), true)}</td>
    </tr>`;
  }).join('');

  // Vs. sem./mes ant.: además de la flecha con el %, muestra el valor anterior (de dónde
  // viene) — "↓ 6%" solo no dice si venía de 30d o de 300d.
  const cicloVsHtml = (actual: number, ref: number) => ref > 0
    ? `${ref}d <span style="color:#d1d5db">·</span> ${flechaHtml(pct(actual, ref), false)}`
    : '<span style="color:#9ca3af">—</span>';
  const ciclosPesoFilas = (['rucula', 'lechuga'] as const).map((c) => {
    const label = c === 'rucula' ? 'Rúcula' : 'Lechuga';
    const ciclo = d.cicloSemana[c], cicloAntSem = d.cicloSemanaAnterior[c], cicloAntMes = d.cicloMesAnterior[c];
    const peso = d.pesoSemana[c], pesoAnt = d.pesoMesAnterior[c];
    return `<tr>
      <td style="padding:6px 10px;border-bottom:1px solid #eee;font-weight:600">${label}</td>
      <td style="padding:6px 10px;border-bottom:1px solid #eee;text-align:right">${ciclo > 0 ? ciclo + 'd' : '—'}</td>
      <td style="padding:6px 10px;border-bottom:1px solid #eee;text-align:right">${cicloVsHtml(ciclo, cicloAntSem)}</td>
      <td style="padding:6px 10px;border-bottom:1px solid #eee;text-align:right">${cicloVsHtml(ciclo, cicloAntMes)}</td>
      <td style="padding:6px 10px;border-bottom:1px solid #eee;text-align:right">${peso > 0 ? peso + 'g' : '—'}</td>
      <td style="padding:6px 10px;border-bottom:1px solid #eee;text-align:right">${flechaHtml(pct(peso, pesoAnt), true)}</td>
    </tr>`;
  }).join('');


  const ocupacionHtml = d.ocupacion.map(o =>
    `<div style="display:inline-block;background:#f9fafb;border:1px solid #e5e7eb;border-radius:6px;padding:8px 16px;margin-right:10px">
      <div style="font-size:11px;color:#6b7280">NAVE ${o.nave}</div>
      <div style="font-size:20px;font-weight:800;color:#111827">${o.pct}%</div>
    </div>`
  ).join('');
  const mesadasBajasHtml = d.mesadasBajas.length === 0
    ? '<p style="color:#059669;font-size:13px;margin:10px 0 0">✓ Ninguna mesada F2 por debajo del 90%.</p>'
    : `<ul style="margin:10px 0 0;padding-left:18px;font-size:13px;color:#374151">${d.mesadasBajas.map(m =>
        `<li style="margin-bottom:4px">N${m.nave} · ${m.nombre}: <strong style="color:${m.pct < 70 ? '#dc2626' : '#d97706'}">${m.pct}%</strong>${m.diasConDatos ? ` <span style="color:#9ca3af;font-size:11.5px">— ${m.diasBajo} de ${m.diasConDatos} días por debajo</span>` : ''}</li>`
      ).join('')}</ul>`;
  // La foto de arriba (mesadasBajas) es HOY. Esto es la semana: qué mesada estuvo sin una
  // sola planta varios días seguidos, aunque para el momento del reporte ya se haya vuelto
  // a sembrar y la foto de hoy no la muestre más. Dos problemas distintos: 'vacia' es
  // operación (había dónde plantar y no se hizo), 'sin_capacidad' es una Ubicación mal
  // cargada en Admin → Naves (capacidad en cero, no una mesada dada de baja a propósito).
  const textoMesadaVacia = (m: MesadaVacia) => m.tipo === 'sin_capacidad'
    ? `⚠️ <strong>N${m.nave} · ${m.nombre}</strong> figura con <strong>capacidad en cero</strong> hace <strong>${m.diasSeguidos} días seguidos</strong> (hasta el ${fmtDiaCorto(m.ultimoDiaVacio)}) — revisá módulos y perfiles por módulo en Admin → Naves.`
    : `⏳ <strong>N${m.nave} · ${m.nombre}</strong> estuvo <strong>${m.diasSeguidos} días seguidos</strong> sin una sola planta esta semana (hasta el ${fmtDiaCorto(m.ultimoDiaVacio)}).`;
  const mesadasVaciasHtml = d.mesadasVacias.length === 0 ? '' : `<p style="margin:10px 0 0;font-size:12px;color:#b45309;line-height:1.6">
    ${d.mesadasVacias.map(textoMesadaVacia).join('<br>')}
  </p>`;

  // Gráfico de líneas SVG anterior no se veía en Gmail (quedaba como texto suelto) — se
  // reemplaza por el mismo gráfico de barras "email-safe" (tablas) que ya funcionaba bien
  // en Proyección de cosecha.
  const ventasSemanasChart = graficoBarrasHtml(
    d.ventasSemanas.map(p => ({ label: p.enCurso ? `${p.label} (en curso)` : p.label, a: p.rucula, b: p.lechuga })),
    '#134e4a', '#84cc16', 'Rúcula', 'Lechuga'
  );
  // Descarte por cultivo Y por fase — tabla en vez de gráfico de barras, para poder abrir
  // las 3 etapas (Plantín→F1, F1→F2, F2→Cosecha) y ver DÓNDE se pierde, no solo cuánto.
  // La rúcula se cuenta en PLANTAS en todo lo que es descarte y pérdidas, pero se vende
  // en paquetes de ~3 plantas — un número en plantas no se compara de memoria contra lo
  // que se factura. Se agrega el equivalente en paquetes entre paréntesis. La lechuga va
  // 1 planta = 1 paquete, así que ahí no aporta nada y no se muestra.
  const esRuculaFila = (cultivo: string) => cultivo.toLowerCase().startsWith('rúc') || cultivo.toLowerCase().startsWith('ruc');
  const enPaq = (plantas: number) => `${fmtN(Math.round(plantas / POSPAQ))} paq`;

  // ── Descarte: una fila por lugar donde SE PIERDE algo ────────────────────────────────
  //
  // Antes era una grilla de cuatro fases × cuatro cultivos, con tres sub-filas cada uno
  // (esta semana, la anterior, el mes). La mayoría de las celdas eran "—": el cuadro era
  // enorme y había que recorrerlo entero para encontrar los dos o tres lugares donde
  // realmente se tira producto. Y tres ventanas de tiempo que se pisan entre sí —el mes
  // incluye las dos semanas— no agregaban nada que el acumulado y la comparación semanal no
  // dijeran ya.
  //
  // Ahora: una fila por cada par cultivo+fase que tuvo descarte, ordenadas por cuánto se
  // perdió, y tres números que contestan las dos preguntas que importan —cuánto se pierde
  // ahí, y está subiendo o bajando—. Las fases sin descarte no ocupan una fila: que no
  // aparezcan ES el dato.
  const FASES_DESCARTE = [
    { k: 'plantinF1', b: 'basePlantinF1', label: 'Plantín→F1' },
    { k: 'f1F2', b: 'baseF1F2', label: 'F1→F2' },
    { k: 'f2Cosecha', b: 'baseF2Cosecha', label: 'F2→Cosecha' },
    { k: 'camaraPlantas', b: 'baseCamara', label: 'Cámara' },
  ] as const;
  const pctDe = (x: DescarteFaseReporte | undefined, k: string, b: string): number | null => {
    if (!x) return null;
    const base = Number((x as any)[b]) || 0;
    if (base <= 0) return null;
    return Math.round((Number((x as any)[k]) || 0) / base * 1000) / 10;
  };
  const pctTxt = (v: number | null) => v === null ? '<span style="color:#c8c8c8">—</span>' : `${v}%`;

  const lineasDescarte = d.descartePorFase.flatMap((f) =>
    FASES_DESCARTE.map((fase) => {
      const plantas = Number((f as any)[fase.k]) || 0;
      const sem = d.descarteSemana.find((y) => y.cultivo === f.cultivo);
      const ant = d.descarteSemanaAnterior.find((y) => y.cultivo === f.cultivo);
      return {
        cultivo: f.cultivo, fase: fase.label, plantas,
        pct4: pctDe(f, fase.k, fase.b),
        pctSem: pctDe(sem, fase.k, fase.b),
        pctAnt: pctDe(ant, fase.k, fase.b),
        paqTirados: fase.k === 'camaraPlantas' ? (Number(f.camara) || 0) : 0,
        esRucula: esRuculaFila(f.cultivo),
      };
    }),
  ).filter((x) => x.plantas > 0).sort((a, b) => b.plantas - a.plantas);

  const totalDescarte = d.descartePorFase.reduce((a, f) => a + (Number(f.total) || 0), 0);

  // ── Cuánto se perdió, en una línea ────────────────────────────────────────────────
  //
  // Marcos, 18-dic-2026: "pone cuantas plantas perdimos esta semana, en unidades y %, y
  // comparalo con el acumulado del mes y el mes anterior".
  //
  // La tabla de abajo contesta DÓNDE se pierde, etapa por etapa, y eso está bien. Lo que
  // no contestaba es CUÁNTO: el único total era "6.654 plantas" de las últimas 4 semanas,
  // al pie y en gris, que no es ni el de la semana ni comparable con nada.
  //
  // El % es la suma de los descartes sobre la suma de las bases de las cuatro etapas: de
  // cada 100 plantas que pasaron por una etapa, cuántas se perdieron ahí. Se calcula así
  // y no sobre los plantines que entraron porque el descarte de F2→Cosecha de esta semana
  // viene de lotes sembrados hace un mes: dividirlo por los plantines de ESTA semana da
  // un número que puede pasar el 100% y no significa nada. Con esta cuenta está siempre
  // entre 0 y 100 y es la misma que ya usa cada fila de la tabla, agregada.
  const resumenPerdida = (filas: DescarteFaseReporte[]) => {
    let plantas = 0, base = 0;
    for (const f of filas) {
      for (const fase of FASES_DESCARTE) {
        plantas += Number((f as any)[fase.k]) || 0;
        base += Number((f as any)[fase.b]) || 0;
      }
    }
    return { plantas, pct: base > 0 ? Math.round((plantas / base) * 1000) / 10 : null };
  };
  const perdSem = resumenPerdida(d.descarteSemana);
  const perdMes = resumenPerdida(d.descarteMesActual);
  const perdMesAnt = resumenPerdida(d.descarteMes);

  // La comparación que importa es contra el mes pasado completo, que es la base estable
  // (mismo criterio que el resto del reporte). Menos descarte es mejor, así que la flecha
  // va al revés que en ventas.
  const difPerdida = perdSem.pct !== null && perdMesAnt.pct !== null
    ? Math.round((perdSem.pct - perdMesAnt.pct) * 10) / 10
    : null;

  const cuadroPerdida = (titulo: string, v: { plantas: number; pct: number | null }, destacado: boolean, extra = '') =>
    `<td style="padding:0 8px 0 0;vertical-align:top">
      <div style="background:${destacado ? '#fff' : '#f9fafb'};border:1px solid ${destacado ? '#d1d5db' : '#e5e7eb'};border-radius:6px;padding:8px 14px">
        <div style="font-size:10.5px;color:#6b7280;text-transform:uppercase;letter-spacing:.03em">${titulo}</div>
        <div style="font-size:20px;font-weight:800;color:#111827;white-space:nowrap">
          ${fmtN(v.plantas)} <span style="font-size:12px;font-weight:600;color:#6b7280">pl</span>
        </div>
        <div style="font-size:12.5px;font-weight:700;color:${v.pct !== null && v.pct >= 10 ? '#dc2626' : '#374151'}">
          ${v.pct === null ? '—' : `${v.pct}%`}${extra}
        </div>
      </div>
    </td>`;

  const perdidaResumenHtml = `
    <table cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;margin:0 0 12px">
      <tr>
        ${cuadroPerdida('Esta semana', perdSem, true, difPerdida === null || difPerdida === 0 ? '' :
          ` <span style="font-weight:700;color:${difPerdida < 0 ? '#059669' : '#dc2626'}">${difPerdida < 0 ? '↓' : '↑'} ${Math.abs(difPerdida)} pts</span>`)}
        ${cuadroPerdida('Mes en curso', perdMes, false)}
        ${cuadroPerdida('Mes anterior', perdMesAnt, false)}
      </tr>
    </table>`;

  const descarteFaseFilas = lineasDescarte.length === 0
    ? `<tr><td colspan="4" style="padding:10px;color:#9ca3af">Sin descarte cargado en las últimas 4 semanas.</td></tr>`
    : lineasDescarte.map((x) => {
        // Rojo sobre el nivel (10% es mucho en cualquier fase) y flecha sobre la tendencia:
        // son dos cosas distintas y un 12% que viene bajando no se mira igual que un 4% que
        // se duplicó.
        const alto = (x.pct4 ?? 0) >= 10;
        const sube = x.pctSem !== null && x.pctAnt !== null && x.pctSem > x.pctAnt + 0.5;
        const baja = x.pctSem !== null && x.pctAnt !== null && x.pctSem < x.pctAnt - 0.5;
        return `<tr>
          <td style="padding:7px 10px;border-bottom:1px solid #f0f0f0">
            <strong>${x.cultivo}</strong> <span style="color:#9ca3af">·</span> ${x.fase}
          </td>
          <td style="padding:7px 10px;border-bottom:1px solid #f0f0f0;text-align:right;font-weight:800;color:${alto ? '#dc2626' : '#111'}">
            ${x.pct4 === null ? '—' : `${x.pct4}%`}
            <br><span style="font-weight:400;font-size:11px;color:#9ca3af">${fmtN(x.plantas)} pl${x.esRucula ? ` · ${enPaq(x.plantas)}` : ''}${x.paqTirados > 0 ? ` · ${fmtN(x.paqTirados)} paq tirados` : ''}</span>
          </td>
          <td style="padding:7px 10px;border-bottom:1px solid #f0f0f0;text-align:right;color:${sube ? '#dc2626' : baja ? '#059669' : '#6b7280'};font-weight:${sube || baja ? '700' : '400'}">
            ${sube ? '↑ ' : baja ? '↓ ' : ''}${pctTxt(x.pctSem)}
          </td>
          <td style="padding:7px 10px;border-bottom:1px solid #f0f0f0;text-align:right;color:#9ca3af">${pctTxt(x.pctAnt)}</td>
        </tr>`;
      }).join('');

  // ── Indicadores del mes ──
  // ── Los indicadores del mes salieron de acá ───────────────────────────────────────
  //
  // Germinación, supervivencia, productividad y mano de obra se miden mes contra mes: una
  // semana suelta de esos números es ruido, y ponerlos en un reporte semanal invitaba a
  // leerlos como si fueran de la semana. Marcos los sacó el 5-dic-2026: "sacame todos
  // estos indicadores del reporte semanal, que queden solo en el mensual".
  //
  // `indicadoresMes` sigue calculándose porque lo usan el reporte mensual y la versión de
  // texto para Telegram. Lo que se fue es el bloque del mail semanal.

  // ── Protocolo de aplicaciones, en cuadrados ──────────────────────────────────────
  //
  // Marcos, 18-dic-2026: "a la parte de protocolos y aplicaciones ponela en cuadrados como
  // los de ocupacion o en algun formato mas limpio y menos texto".
  //
  // Eran tres párrafos y dos listas con viñetas para decir, casi siempre, que estaba todo
  // bien. Ahora son cuatro números: los tres que tienen que estar en cero y el de las
  // cuatro semanas. Verde es cero; si algo no está en cero, el número se ve de lejos y
  // recién ahí aparece el detalle de qué fue.
  //
  // El cumplimiento tarea por tarea sigue en la pantalla de Protocolo, que es donde se
  // mira cuando se quiere mirar eso (Marcos lo sacó de acá el 5-dic-2026).
  const pendientes4Sem = d.protocoloCumplimiento.reduce((a, c) => a + c.pendientes, 0);

  const cuadroProto = (titulo: string, n: number, pie: string) => {
    const bien = n === 0;
    return `<td style="padding:0 8px 0 0;vertical-align:top">
      <div style="background:${bien ? '#f9fafb' : '#fff7ed'};border:1px solid ${bien ? '#e5e7eb' : '#fed7aa'};border-radius:6px;padding:8px 14px">
        <div style="font-size:10.5px;color:#6b7280;text-transform:uppercase;letter-spacing:.03em;white-space:nowrap">${titulo}</div>
        <div style="font-size:20px;font-weight:800;color:${bien ? '#059669' : '#b45309'}">${n}</div>
        <div style="font-size:10.5px;color:#9ca3af;white-space:nowrap">${pie}</div>
      </div>
    </td>`;
  };

  // El detalle, solo de lo que no está en cero. Una línea por cosa, sin viñetas ni
  // párrafos: el cuadrado ya dijo cuántos, esto dice cuáles.
  const lineaDetalle = (txt: string, color: string) =>
    `<p style="margin:0 0 3px;font-size:12px;color:${color}">${txt}</p>`;

  const detalleProto = [
    ...d.protocoloPendientes.map((x) => lineaDetalle(
      `<strong>${x.tarea.nombre}</strong> — sin registrar del ${fmtDiaCorto(x.fecha)}`, '#dc2626')),
    ...d.protocoloHoy.map((x) => lineaDetalle(
      `<strong>${x.tarea.nombre}</strong> — ${x.estado === 'sin_decidir' ? 'falta que Marcelo defina qué se aplica' : 'pendiente de hoy'}`, '#92400e')),
    ...d.protocoloFueraDeRango.map((f) => lineaDetalle(
      `<strong>${fmtDiaCorto(f.fecha)} · ${f.tarea}</strong>${f.responsable ? ` <span style="color:#9ca3af">(${f.responsable})</span>` : ''}: ${f.motivos.join(' · ')}`, '#b45309')),
  ].join('');

  const protocoloHtml = `
    <h3 style="margin:0 0 8px;font-size:14px">Protocolo de aplicaciones</h3>
    <table cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;margin:0 0 ${detalleProto ? '10px' : '6px'}">
      <tr>
        ${cuadroProto('Sin registrar', d.protocoloPendientes.length, 'esta semana')}
        ${cuadroProto('Pendientes hoy', d.protocoloHoy.length, 'sin hacer')}
        ${cuadroProto('Fuera de rango', d.protocoloFueraDeRango.length, 'mediciones')}
        ${cuadroProto('4 semanas', pendientes4Sem, 'sin registrar')}
      </tr>
    </table>
    ${detalleProto}
    <p style="margin:${detalleProto ? '8px' : '0'} 0 20px;font-size:11px;color:#9ca3af">
      El cumplimiento tarea por tarea está en la pantalla de Protocolo.
    </p>`;

  // Lo que se salió de lo normal esta semana, arriba de todo: si algo aparece acá es
  // porque superó un umbral explícito (ver destacadosDeLaSemana), no es un resumen.
  // Colores planos y tabla en vez de flex/grid, que es lo único que Gmail renderiza bien.
  const COLOR_TONO = { malo: '#dc2626', aviso: '#b45309', bueno: '#059669', neutro: '#6b7280' } as const;
  const ICONO_TONO = { malo: '🔴', aviso: '🟠', bueno: '🟢', neutro: '•' } as const;
  // ── Dos bloques, uno por responsable ──────────────────────────────────────────────
  //
  // Marcos lo pidió así el 5-dic-2026: "que los temas estén separados por responsables,
  // todo lo que sea Juan Pablo abajo de un título que diga Juan Pablo Ventas y todo lo
  // operativo abajo de uno que diga Operaciones Marcelo".
  //
  // Y abajo de cada bloque, cómo contestar. Sin eso el reporte es de una sola dirección —
  // sale, se lee, y lo que cada uno hizo al respecto no vuelve nunca.
  //
  // Hasta el 21-dic-2026 esto era un botón verde que abría /reporte/responder en la app.
  // Marcos lo sacó: "que tenga que entrar a la app para contestar es una cagada". Tenía
  // razón y el costo era invisible desde acá — para contestar una línea había que abrir el
  // navegador, iniciar sesión y encontrar la pantalla, cuando el mail ya estaba abierto.
  //
  // Ahora se contesta respondiendo el mail. Para que eso funcione el envío lleva `reply_to`
  // con los mismos destinatarios del reporte (ver más abajo): el reporte sale de
  // ventas@xavia.com.ar, que ya no recibe —el 18-dic-2026 rebotó con 550 una respuesta de
  // Juan Pablo— así que sin reply_to el "Responder" se pierde.
  const bloqueArea = (area: AreaDestacado, titulo: string, quien: string) => {
    const items = d.destacados.filter((x) => x.area === area);
    if (!items.length) {
      return `<p style="margin:0 0 6px;font-size:13.5px;font-weight:800;color:#111">${titulo}</p>
        <p style="margin:0 0 16px;font-size:12.5px;color:#059669">Sin nada fuera de lo normal esta semana.</p>`;
    }
    return `<p style="margin:0 0 6px;font-size:13.5px;font-weight:800;color:#111">${titulo}</p>
      <table style="border-collapse:collapse;width:100%;font-size:13px;margin-bottom:10px">
        ${items.map((x) => `<tr>
          <td style="padding:4px 8px 4px 0;vertical-align:top;white-space:nowrap">${ICONO_TONO[x.tono]}</td>
          <td style="padding:4px 0">
            <strong style="color:${COLOR_TONO[x.tono]}">${x.titulo}</strong><br>
            <span style="color:#6b7280">${x.detalle}</span>
          </td>
        </tr>`).join('')}
      </table>
      <p style="margin:0 0 20px;padding:8px 12px;border-left:3px solid #166534;background:#f0fdf4;font-size:12.5px;color:#374151">
        <strong>${quien}:</strong> contestá <strong>respondiendo este mail</strong>. La respuesta le llega a todo el equipo.
      </p>`;
  };

  const destacadosHtml = d.destacados.length === 0
    ? `<div style="border-left:4px solid #d1d5db;background:#fafafa;padding:10px 14px;margin-bottom:22px">
         <p style="margin:0;font-size:13px;color:#6b7280">Sin movimientos fuera de lo normal esta semana — todo dentro de los rangos habituales.</p>
       </div>`
    : `<div style="border-left:4px solid #111827;background:#fafafa;padding:12px 14px 2px;margin-bottom:22px">
         <p style="margin:0 0 12px;font-size:14px;font-weight:800">Para mirar esta semana</p>
         ${bloqueArea('ventas', 'Juan Pablo — Ventas', 'Juan Pablo')}
         ${bloqueArea('operaciones', 'Marcelo — Operaciones', 'Marcelo')}
       </div>`;

  // —Producción era idéntica a "Indicadores del mes", Ciclos y Pesos a "Ciclos y peso de
  // esta semana", Ocupación a su propia sección— y lo único que no estaba en ninguna tabla
  // (los cajones de la semana y el precio promedio) se movió al bloque de Ventas.
  //
  // `resumenTarjetas` sigue en los datos porque la versión de texto (Telegram) la usa: ahí
  // es el resumen y no hay tablas que duplicar.

  return `
  <div style="font-family:system-ui,Arial,sans-serif;color:#111;max-width:640px">
    <h2 style="margin:0 0 4px">Reporte semanal — Xavia</h2>
    <p style="margin:0 0 20px;color:#6b7280;font-size:13px">${d.fechaGenerado}</p>

    ${destacadosHtml}

    <h2 style="margin:26px 0 10px;font-size:17px;padding-bottom:5px;border-bottom:2px solid #e5e7eb">Ventas</h2>

    <h3 style="margin:0 0 8px;font-size:14px">Últimos 7 días <span style="font-weight:400;color:#9ca3af">(vs. 7 días anteriores)</span></h3>
    <table style="border-collapse:collapse;width:100%;font-size:13px;margin-bottom:20px">
      <thead><tr style="background:#f5f5f5"><th style="padding:6px 10px;text-align:left">Cultivo</th><th style="padding:6px 10px;text-align:right">Unidades</th><th style="padding:6px 10px;text-align:right">Total $</th><th style="padding:6px 10px;text-align:right">vs. semana ant.</th></tr></thead>
      <tbody>${ventasFilas}</tbody>
    </table>
    <p style="margin:0 0 14px;font-size:11.5px;color:#6b7280;line-height:1.55">
      ${cajSem > 0 || cajSemAnt > 0
        ? `De eso, <strong>${fmtN(cajSem)} cajones</strong> ${flechaHtml(pct(cajSem, cajSemAnt), true)} — ${d.ventasMesActual.pctCajones}% del volumen del mes salió en cajón. `
        : ''}
      Precio promedio del mes: <strong>$${fmtN(d.ventasMesActual.precioPromedioMes)}</strong>
      ${flechaHtml(pct(d.ventasMesActual.precioPromedioMes, d.precioPromedioMesAnterior), true)} contra el mes pasado.
    </p>

    <p style="margin:0 0 8px;font-size:12px;color:#6b7280">Ventas por cultivo — últimas 4 semanas:</p>
    <div style="margin-bottom:20px">${ventasSemanasChart}</div>

    <h3 style="margin:0 0 2px;font-size:14px">Principales clientes</h3>
    <p style="margin:0 0 8px;font-size:11.5px;color:#9ca3af">
      Del <strong>${d.rangoSemana.desde}</strong> al <strong>${d.rangoSemana.hasta}</strong> (7 días, hoy incluido) ·
      contra el <strong>${d.rangoSemanaAnterior.desde}</strong> al <strong>${d.rangoSemanaAnterior.hasta}</strong>.
    </p>
    <table style="border-collapse:collapse;width:100%;font-size:13px;margin-bottom:6px">
      <thead><tr style="background:#f5f5f5"><th style="padding:6px 10px;text-align:left">Cliente</th><th style="padding:6px 10px;text-align:right">Facturas</th><th style="padding:6px 10px;text-align:right">Esta semana</th><th style="padding:6px 10px;text-align:right">Diferencia</th><th style="padding:6px 10px;text-align:right">vs. semana ant.</th></tr></thead>
      <tbody>${clientesFilas || '<tr><td colspan="5" style="padding:10px;color:#9ca3af;text-align:center">Sin ventas cargadas esta semana.</td></tr>'}</tbody>
    </table>
    <p style="margin:0 0 20px;font-size:11px;color:#9ca3af">
      <strong>Facturas</strong> es una por día de entrega (y por sucursal en los clientes que facturan separado), igual que agrupa la pantalla
      de facturación. Si a un cliente le bajaron las facturas respecto de la semana pasada va en ámbar y dice cuántas tenía: puede ser una
      semana con menos entregas, o una venta que quedó sin cargar. En unidades esa diferencia no se ve.
    </p>

    <h3 style="margin:0 0 8px;font-size:14px">Mes en curso</h3>
    <table style="border-collapse:collapse;width:100%;font-size:13px;margin-bottom:20px">
      <thead><tr style="background:#f5f5f5"><th style="padding:6px 10px;text-align:left">&nbsp;</th><th style="padding:6px 10px;text-align:right">Unidades</th><th style="padding:6px 10px;text-align:right">vs. mes ant.</th></tr></thead>
      <tbody>
        <tr><td style="padding:6px 10px;border-bottom:1px solid #eee;font-weight:600">Acumulado al día de hoy</td><td style="padding:6px 10px;border-bottom:1px solid #eee;text-align:right">${fmtN(d.ventasMesActual.unidadesMes)} u</td><td style="padding:6px 10px;border-bottom:1px solid #eee;text-align:right">—</td></tr>
        <tr><td style="padding:6px 10px;font-weight:600">Proyectado a fin de mes</td><td style="padding:6px 10px;text-align:right">${fmtN(d.ventasMesActual.proyeccionMes)} u</td><td style="padding:6px 10px;text-align:right">${flechaHtml(pct(d.ventasMesActual.proyeccionMes, d.ventasMesAnteriorTotal), true)}</td></tr>
        <tr><td style="padding:6px 10px;font-weight:600">Facturado al día de hoy</td><td style="padding:6px 10px;text-align:right">${fmtMoneda(d.ventasMesActual.montoMes)}</td><td style="padding:6px 10px;text-align:right">—</td></tr>
        <tr style="background:#fafafa"><td style="padding:6px 10px;font-weight:800">Proyectado a fin de mes ($)</td><td style="padding:6px 10px;text-align:right;font-weight:800">${fmtMoneda(d.ventasMesActual.proyeccionMonto)}</td><td style="padding:6px 10px;text-align:right">${flechaHtml(pct(d.ventasMesActual.proyeccionMonto, d.ventasMesAnteriorMonto), true)}</td></tr>
        <tr><td style="padding:6px 10px;color:#9ca3af;font-size:11px" colspan="3">Mes pasado (total real): ${fmtN(d.ventasMesAnteriorTotal)} u · ${fmtMoneda(d.ventasMesAnteriorMonto)} — el $ se valoriza con el precio real de cada cliente (IVA incluido), no con un promedio.</td></tr>
      </tbody>
    </table>

    <h2 style="margin:26px 0 10px;font-size:17px;padding-bottom:5px;border-bottom:2px solid #e5e7eb">Producción</h2>

    <h3 style="margin:0 0 8px;font-size:14px">Proyección de cosecha — este mes <span style="font-weight:400;color:#9ca3af">(vs. real cosechado mes pasado)</span></h3>
    <table style="border-collapse:collapse;width:100%;font-size:13px;margin-bottom:20px">
      <thead><tr style="background:#f5f5f5"><th style="padding:6px 10px;text-align:left">Cultivo</th><th style="padding:6px 10px;text-align:right">Este mes (est.)</th><th style="padding:6px 10px;text-align:right">Mes pasado (real)</th><th style="padding:6px 10px;text-align:right">Var.</th></tr></thead>
      <tbody>${cosechaFilas}</tbody>
    </table>
    <p style="margin:-12px 0 20px;font-size:11px;color:#9ca3af;line-height:1.5">
      Es lo que se espera <strong>cosechar</strong> en el mes calendario (lo ya cosechado hasta hoy + lo estimado de los lotes activos,
      cada uno en el mes de su fecha estimada; los lotes atrasados cuentan en el mes en curso).
      No tiene por qué coincidir con "Proyectado a fin de mes" de Ventas: eso es lo que se espera <strong>vender</strong>,
      y además rúcula va en paquetes y lechuga en plantas. La diferencia entre las dos es, a grandes rasgos, lo que se acumula en cámara o se descarta.
    </p>

    <h3 style="margin:0 0 8px;font-size:14px">Ciclos y peso de esta semana</h3>
    <table style="border-collapse:collapse;width:100%;font-size:13px;margin-bottom:20px">
      <thead><tr style="background:#f5f5f5"><th style="padding:6px 10px;text-align:left">Cultivo</th><th style="padding:6px 10px;text-align:right">Ciclo F2</th><th style="padding:6px 10px;text-align:right">Ciclo vs. sem. ant.</th><th style="padding:6px 10px;text-align:right">Ciclo vs. mes ant.</th><th style="padding:6px 10px;text-align:right">Peso prom.</th><th style="padding:6px 10px;text-align:right">Peso vs. mes ant.</th></tr></thead>
      <tbody>${ciclosPesoFilas}</tbody>
    </table>


    <h3 style="margin:0 0 2px;font-size:14px">Pérdida de producto</h3>
    <p style="margin:0 0 8px;font-size:11.5px;color:#9ca3af">
      Plantas descartadas y qué parte son de las que pasaron por cada etapa. Los puntos de la semana se comparan
      contra el mes pasado completo, que es la base estable.
    </p>
    ${perdidaResumenHtml}
    <p style="margin:0 0 6px;font-size:12px;font-weight:600;color:#374151">Dónde se pierde</p>
    <p style="margin:0 0 8px;font-size:11.5px;color:#9ca3af">Solo las etapas con descarte. El % es sobre las plantas que pasaron por esa etapa.</p>
    <table style="border-collapse:collapse;width:100%;font-size:13px;margin-bottom:6px">
      <thead><tr style="background:#f5f5f5">
        <th style="padding:6px 10px;text-align:left">Etapa</th>
        <th style="padding:6px 10px;text-align:right">Últimas 4 sem.</th>
        <th style="padding:6px 10px;text-align:right">Esta semana</th>
        <th style="padding:6px 10px;text-align:right">Anterior</th>
      </tr></thead>
      <tbody>${descarteFaseFilas}</tbody>
    </table>
    <p style="margin:0 0 20px;font-size:11px;color:#9ca3af">
      Total de 4 semanas: <strong style="color:#374151">${fmtN(totalDescarte)} plantas</strong>.
      <strong>Cámara</strong> es producto ya empaquetado que se tiró (cargado desde Stocks), pasado a plantas para poder
      sumarlo con el resto. No incluye el faltante de los ajustes de stock — eso no se tiró, no se sabe dónde está, y se
      mira en Stocks el día que se cuenta la cámara.
    </p>


    ${protocoloHtml}

    <h3 style="margin:0 0 4px;font-size:14px">Ocupación por nave
      <span style="font-weight:400;color:#9ca3af;font-size:12px">${d.diasOcupacion > 0
        ? `— promedio de los últimos ${d.diasOcupacion} días`
        : '— foto de hoy (todavía no hay historial diario de la semana)'}</span>
    </h3>
    ${d.diasOcupacion > 0 ? `<p style="margin:0 0 8px;font-size:11px;color:#9ca3af">Ponderado por tubos. No cuenta el día suelto que una mesada queda vacía entre la cosecha y el trasplante: ese hueco es parte del recambio, no subocupación.</p>` : ''}
    <div style="margin-bottom:6px">${ocupacionHtml}</div>
    <p style="margin:10px 0 0;font-size:12px;color:#6b7280">Mesadas F2 por debajo del 90%${d.diasOcupacion > 0 ? ' en promedio esta semana' : ''}:</p>
    <div style="margin-bottom:10px">${mesadasBajasHtml}</div>
    ${mesadasVaciasHtml}
    ${d.plantasPerdidasSubocupacion.total > 0 ? `<p style="margin:10px 0 0;font-size:12px;color:#b45309">
      🌱 ~<strong>${fmtN(d.plantasPerdidasSubocupacion.total)}</strong> plantas perdidas por subocupación esta semana
      (Rúcula ${fmtN(d.plantasPerdidasSubocupacion.rucula)} pl <span style="color:#9ca3af">(${enPaq(d.plantasPerdidasSubocupacion.rucula)})</span> · Lechuga ${fmtN(d.plantasPerdidasSubocupacion.lechuga)} pl)
      <span style="color:#9ca3af">— tubos vacíos convertidos a plantas, usando el ciclo F2 actual como referencia</span>
    </p>` : ''}
  </div>`;
}

// ── Versión en texto plano, pensada para copiar y pegar en WhatsApp (que no renderiza
// HTML/tablas) — mismos números que el mail, con emojis y saltos de línea en vez de
// tablas/gráficos. Se genera con los mismos `ReporteSemanalData`, así que nunca se
// desincroniza del HTML: ambos salen de la misma consulta fresca a la planilla.
export function construirTexto(d: ReporteSemanalData): string {
  const p2 = (n: number | null) => n === null ? '—' : `${n > 0 ? '+' : ''}${n}%`;
  const L: string[] = [];
  L.push(`📋 *Reporte semanal — Xavia*`);
  L.push(d.fechaGenerado);
  L.push('');

  // El mismo resumen en tarjetas que el mail. Va primero por lo mismo que allá: es lo que
  // se mira antes de decidir si hace falta leer el resto.
  for (const g of d.resumenTarjetas) {
    L.push(`${g.icono} *${g.titulo.toUpperCase()}*`);
    for (const it of g.items) L.push(`  ${it.label}: ${it.valor} ${p2(it.pct)}`);
    L.push('');
  }

  if (d.destacados.length === 0) {
    L.push(`*Para mirar esta semana*`);
    L.push(`Sin movimientos fuera de lo normal — todo dentro de los rangos habituales.`);
  } else {
    L.push(`*Para mirar esta semana*`);
    for (const x of d.destacados) {
      L.push(`${x.tono === 'malo' ? '🔴' : x.tono === 'bueno' ? '🟢' : '•'} ${x.titulo} — ${x.detalle}`);
    }
  }
  L.push('');

  L.push(`🛒 *Ventas — últimos 7 días* (vs. 7 días ant.)`);
  L.push(`Rúcula: ${fmtN(d.ventasSemana.rucula.unidades)} u · ${fmtMoneda(d.ventasSemana.rucula.monto)} (${p2(pct(d.ventasSemana.rucula.unidades, d.ventasSemanaAnterior.rucula.unidades))})`);
  L.push(`Lechuga: ${fmtN(d.ventasSemana.lechuga.unidades)} u · ${fmtMoneda(d.ventasSemana.lechuga.monto)} (${p2(pct(d.ventasSemana.lechuga.unidades, d.ventasSemanaAnterior.lechuga.unidades))})`);
  const totU = d.ventasSemana.rucula.unidades + d.ventasSemana.lechuga.unidades;
  const totM = d.ventasSemana.rucula.monto + d.ventasSemana.lechuga.monto;
  L.push(`Total: ${fmtN(totU)} u · ${fmtMoneda(totM)}`);
  L.push('');
  L.push(`Últimas 4 semanas (u.) — Rúcula / Lechuga:`);
  for (const s of d.ventasSemanas) {
    const marca = s.enCurso ? ` (en curso, ${s.diasTranscurridos} de 7 días)` : '';
    L.push(`  ${s.label}: ${fmtN(s.rucula)} / ${fmtN(s.lechuga)}${marca}`);
  }
  L.push('');

  L.push(`👤 *Principales clientes* (vs. semana ant.)`);
  if (d.clientesVariacion.length === 0) L.push('  Sin ventas cargadas esta semana.');
  for (const c of d.clientesVariacion) {
    L.push(`  ${c.nombre}: ${fmtN(c.actual)} u (${c.deltaUnidades >= 0 ? '+' : ''}${c.deltaUnidades} u, ${p2(c.deltaPct)})`);
  }
  L.push('');

  L.push(`📅 *Ventas — mes en curso*`);
  L.push(`Acumulado a hoy: ${fmtN(d.ventasMesActual.unidadesMes)} u`);
  L.push(`Proyectado a fin de mes: ${fmtN(d.ventasMesActual.proyeccionMes)} u (${p2(pct(d.ventasMesActual.proyeccionMes, d.ventasMesAnteriorTotal))} vs. mes ant.)`);
  L.push(`Facturado al día de hoy: ${fmtMoneda(d.ventasMesActual.montoMes)}`);
  L.push(`Proyectado a fin de mes ($): ${fmtMoneda(d.ventasMesActual.proyeccionMonto)} (${p2(pct(d.ventasMesActual.proyeccionMonto, d.ventasMesAnteriorMonto))} vs. mes ant.)`);
  L.push(`Mes pasado (total real): ${fmtN(d.ventasMesAnteriorTotal)} u · ${fmtMoneda(d.ventasMesAnteriorMonto)}`);
  L.push('');

  L.push(`🌱 *Proyección de cosecha — este mes* (vs. real mes pasado)`);
  L.push(`Rúcula: ${fmtN(d.proyeccionMesActual.rucula)} est. / ${fmtN(d.cosechaRealMesAnterior.rucula)} real`);
  L.push(`Lechuga: ${fmtN(d.proyeccionMesActual.lechuga)} est. / ${fmtN(d.cosechaRealMesAnterior.lechuga)} real`);
  L.push(`(Es lo que se espera COSECHAR en el mes; "Proyectado a fin de mes" de Ventas es lo que se espera VENDER — no tienen por qué coincidir.)`);
  L.push('');

  // Ciclo: al lado del valor de esta semana, de dónde viene (valor de la semana/mes
  // anterior) además de la variación — un "↓6%" solo no dice si venía de 30d o de 300d.
  const cicloVsTxt = (actual: number, ref: number) => ref > 0 ? `${ref}d (${p2(pct(actual, ref))})` : '—';
  L.push(`🔄 *Ciclos y peso de esta semana*`);
  L.push(`Rúcula: ${d.cicloSemana.rucula > 0 ? d.cicloSemana.rucula + 'd' : '—'} ciclo · sem. ant. ${cicloVsTxt(d.cicloSemana.rucula, d.cicloSemanaAnterior.rucula)} · mes ant. ${cicloVsTxt(d.cicloSemana.rucula, d.cicloMesAnterior.rucula)} · ${d.pesoSemana.rucula > 0 ? d.pesoSemana.rucula + 'g' : '—'} peso`);
  L.push(`Lechuga: ${d.cicloSemana.lechuga > 0 ? d.cicloSemana.lechuga + 'd' : '—'} ciclo · sem. ant. ${cicloVsTxt(d.cicloSemana.lechuga, d.cicloSemanaAnterior.lechuga)} · mes ant. ${cicloVsTxt(d.cicloSemana.lechuga, d.cicloMesAnterior.lechuga)} · ${d.pesoSemana.lechuga > 0 ? d.pesoSemana.lechuga + 'g' : '—'} peso`);
  L.push('');


  if (d.indicadoresMes.length > 0) {
    L.push(`📈 *Indicadores del mes* (hasta hoy vs. mes pasado al mismo día)`);
    for (const i of d.indicadoresMes) {
      const flecha = i.pct === null ? '' : ` (${i.pct > 0 ? '↑' : i.pct < 0 ? '↓' : '·'}${Math.abs(i.pct)}%)`;
      L.push(`  ${i.label}: ${i.valor}${flecha}`);
    }
    L.push('');
  }

  L.push(`🧪 *Protocolo de aplicaciones*`);
  if (d.protocoloPendientes.length === 0 && d.protocoloHoy.length === 0) {
    L.push(`  ✓ Todas las tareas de esta semana quedaron registradas.`);
    const pend4 = d.protocoloCumplimiento.reduce((a, c) => a + c.pendientes, 0);
    if (pend4 > 0) L.push(`  ⚠ Hacia atrás no: ${pend4} sin registrar en las últimas 4 semanas.`);
  } else {
    for (const p of d.protocoloPendientes) L.push(`  ✕ ${p.tarea.nombre} — sin registrar del ${fmtDiaCorto(p.fecha)}`);
    for (const p of d.protocoloHoy) L.push(`  • ${p.tarea.nombre} — ${p.estado === 'sin_decidir' ? 'falta que Marcelo defina' : 'pendiente de hoy'}`);
  }
  if (d.protocoloFueraDeRango.length) {
    L.push('  Fuera de rango:');
    for (const f of d.protocoloFueraDeRango) {
      L.push(`    ${fmtDiaCorto(f.fecha)} ${f.tarea}: ${f.motivos.join(' · ')}`);
    }
  }
  for (const c of d.protocoloCumplimiento) {
    L.push(`  ${c.nombre}: ${c.cerradas}/${c.correspondian} (${c.pct === null ? '—' : c.pct + '%'})${c.fueraDeRango > 0 ? ` · ${c.fueraDeRango} fuera de rango` : ''}`);
  }
  L.push('');

  // Mismo criterio que el mail: solo las etapas donde se pierde algo, ordenadas por
  // cuánto, y la comparación contra la semana pasada. Una lista de ceros en WhatsApp es
  // todavía más ilegible que en el mail.
  L.push(`🗑️ *Dónde se está perdiendo producto* (% sobre lo que pasó por esa etapa):`);
  const FASES_TXT = [
    { k: 'plantinF1', b: 'basePlantinF1', label: 'Plantín→F1' },
    { k: 'f1F2', b: 'baseF1F2', label: 'F1→F2' },
    { k: 'f2Cosecha', b: 'baseF2Cosecha', label: 'F2→Cosecha' },
    { k: 'camaraPlantas', b: 'baseCamara', label: 'Cámara' },
  ] as const;
  const pctF = (x: DescarteFaseReporte | undefined, k: string, b: string): number | null => {
    if (!x) return null;
    const base = Number((x as any)[b]) || 0;
    return base > 0 ? Math.round((Number((x as any)[k]) || 0) / base * 1000) / 10 : null;
  };
  const lineasTxt = d.descartePorFase.flatMap((f) =>
    FASES_TXT.map((fase) => ({
      cultivo: f.cultivo, fase: fase.label,
      plantas: Number((f as any)[fase.k]) || 0,
      pct4: pctF(f, fase.k, fase.b),
      pctSem: pctF(d.descarteSemana.find((y) => y.cultivo === f.cultivo), fase.k, fase.b),
      pctAnt: pctF(d.descarteSemanaAnterior.find((y) => y.cultivo === f.cultivo), fase.k, fase.b),
    })),
  ).filter((x) => x.plantas > 0).sort((a, b) => b.plantas - a.plantas);
  if (lineasTxt.length === 0) {
    L.push(`  Sin descarte cargado en las últimas 4 semanas.`);
  } else {
    for (const x of lineasTxt) {
      const flecha = x.pctSem !== null && x.pctAnt !== null
        ? (x.pctSem > x.pctAnt + 0.5 ? ' ↑' : x.pctSem < x.pctAnt - 0.5 ? ' ↓' : '')
        : '';
      L.push(`  ${x.cultivo} · ${x.fase}: ${x.pct4 === null ? '—' : `${x.pct4}%`} en 4 sem (${fmtN(x.plantas)} pl) · esta semana ${x.pctSem === null ? '—' : `${x.pctSem}%`}${flecha} (antes ${x.pctAnt === null ? '—' : `${x.pctAnt}%`})`);
    }
  }
  L.push('');

  L.push(`🏭 *Ocupación por nave*${d.diasOcupacion > 0 ? ` (promedio de ${d.diasOcupacion} días)` : ' (foto de hoy)'}`);
  for (const o of d.ocupacion) L.push(`  Nave ${o.nave}: ${o.pct}%`);
  if (d.mesadasBajas.length > 0) {
    L.push(`Mesadas F2 por debajo del 90%${d.diasOcupacion > 0 ? ' en promedio' : ''}:`);
    for (const m of d.mesadasBajas) L.push(`  N${m.nave} · ${m.nombre}: ${m.pct}%`);
  } else {
    L.push(`✓ Ninguna mesada F2 por debajo del 90%.`);
  }
  for (const m of d.mesadasVacias) {
    L.push(m.tipo === 'sin_capacidad'
      ? `⚠️ N${m.nave} · ${m.nombre} figura con capacidad en cero hace ${m.diasSeguidos} días seguidos (hasta el ${fmtDiaCorto(m.ultimoDiaVacio)}) — revisá Admin → Naves.`
      : `⏳ N${m.nave} · ${m.nombre} estuvo ${m.diasSeguidos} días seguidos sin una sola planta esta semana (hasta el ${fmtDiaCorto(m.ultimoDiaVacio)}).`);
  }
  if (d.plantasPerdidasSubocupacion.total > 0) {
    L.push(`🌱 ~${fmtN(d.plantasPerdidasSubocupacion.total)} plantas perdidas por subocupación esta semana (Rúcula ${fmtN(d.plantasPerdidasSubocupacion.rucula)} pl = ${fmtN(Math.round(d.plantasPerdidasSubocupacion.rucula / POSPAQ))} paq / Lechuga ${fmtN(d.plantasPerdidasSubocupacion.lechuga)} pl) — ref. ciclo F2 actual`);
  }

  return L.join('\n');
}

// ── A quién le llega ──────────────────────────────────────────────────────
//
// Iba fijo a administracion@. Ahora sale de la hoja de configuración como el resto de los
// avisos (Admin → Avisos por mail): los cuatro responsables lo leen, y el día que cambie
// quién mira qué no tiene que haber un deploy para cambiar una dirección.
export async function enviarReporteSemanal(): Promise<{ ok: boolean; error?: string }> {
  if (!process.env.RESEND_API_KEY) return { ok: false, error: 'RESEND_API_KEY no configurada' };
  try {
    const configRows = await readSheet<ConfigItem>('Configuracion').catch(() => [] as ConfigItem[]);
    const destinatarios = destinatariosDe('email_reporte_semanal', configRows as any);
    if (!destinatarios.length) return { ok: false, error: 'email_reporte_semanal no tiene ningún mail válido' };
    const datos = await obtenerDatosReporteSemanal();

    // Las alertas de la semana quedan guardadas antes de mandar el mail. Ya no es para el
    // botón —desde el 21-dic-2026 se contesta respondiendo el mail— pero la pantalla
    // /reporte/responder las sigue leyendo de la planilla, y además es el único registro de
    // qué se marcó cada viernes. Si falla, el reporte sale igual: perder el mail del viernes
    // por no poder escribir una hoja sería peor.
    await guardarAlertasDeLaSemana(datos.fechaGenerado, datos.destacados).catch(() => {});

    const html = construirHtml(datos);
    const text = construirTexto(datos);
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'Xavia App <ventas@xavia.com.ar>',
        to: destinatarios,
        // Sin esto el "Responder" va a ventas@, que no recibe: rebota con 550 y la
        // respuesta se pierde sin que nadie se entere. Van los mismos destinatarios del
        // reporte, así que contestar es responder y le llega al equipo entero.
        reply_to: destinatarios,
        subject: `Reporte semanal — Xavia — ${datos.fechaGenerado}`,
        html,
        text,
      }),
    });
    if (!res.ok) { const err = await res.json().catch(() => ({})); return { ok: false, error: (err as any).message || `HTTP ${res.status}` }; }
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: e?.message || 'Error al generar el reporte' };
  }
}
