import { readSheet } from './sheets';
import { OBJETIVOS_MARCE } from './objetivosMarce';
import type { EntradaAlertas } from './alertasInforme';
import { descartePorFaseMes } from './descarte';
import { ocupacionMensualPorCultivo, eficienciaSiembraCosechaPorMes } from './kpisOperativos';
import { productividadPlantasDeMes } from './productividad';
import { cicloMesPromedio } from './estadisticas';
import { evolucionVentaPorArticulo, evolucionVentaPorCliente, resumenMesActual } from './estadisticasVentas';
import { leerArticulosExtra } from './articulosVenta';
import { POSPAQ } from './planificacion';
import { calcularCamara } from './camara';
import { calcularDriversMes, calcularUsoTeorico } from './usoTeorico';
import type { OcupacionHistorialRow } from './ocupacion';
import type {
  Lote, Movimiento, Ubicacion, VentaDia, ClienteVenta, PrecioVenta,
  VentaHistorica, StockCamara, ProductividadDiaria, Articulo, StockMes,
} from './types';

// ══ Los números del mes, sin pantalla ═════════════════════════════════════════════════
//
// Esto existe porque los informes de fin de mes se mandan por mail, y un mail no puede
// pedirle los números a un componente de React. /estadisticas/mensual los arma dentro de
// la página; acá se arman para quien no tiene navegador.
//
// ── Lo que se comparte y lo que no ───────────────────────────────────────────────────
//
// Se comparten los CÁLCULOS: descartePorFaseMes, ocupacionMensualPorCultivo,
// eficienciaSiembraCosechaPorMes, evolucionVentaPorArticulo, cicloMesPromedio y
// productividadPlantasDeMes son exactamente las mismas funciones que llama la pantalla, con
// los mismos argumentos. Eso es lo que importa: el mail y la pantalla no pueden decir
// números distintos del mismo mes, porque los dos preguntan al mismo lugar.
//
// No se comparte el armado —qué campos se eligen y cómo se presentan—, que acá es un objeto
// plano y allá es JSX. Es duplicación real y la digo en vez de disimularla: si mañana se
// agrega un KPI, hay que tocar los dos lados. El trato es ese a cambio de no reescribir mil
// líneas de pantalla a ciegas; lo que NO se duplica es ninguna cuenta.

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

export interface DatosMes {
  anio: number; mes: number; label: string;
  entradaAlertas: EntradaAlertas;
  ventas: {
    rucula: number; lechuga: number; albahaca: number;
    varRucula: number | null; varLechuga: number | null;
    cajones: number; pctCajones: number;
    facturado: number; varFacturado: number | null;
    topClientes: { nombre: string; unidades: number; varPct: number | null }[];
  };
  // Stocks y usos salieron del informe de operaciones: son de Franco, no de Marcelo. Un
  // informe que mezcla dos responsables se lee a medias — cada uno saltea la mitad que no
  // es suya y termina sin mirar ninguna.
  stocks: {
    camara: { label: string; paquetes: number }[];
    // Solo los insumos que se despegan de la teoría más de UMBRAL_USO_PCT. Un artículo que
    // usa lo que tiene que usar no necesita revisión, y listarlos todos hace que las tres
    // diferencias que importan se pierdan entre veinte filas correctas.
    desvios: { articulo: string; unidad: string; real: number; teorico: number; pct: number }[];
    revisados: number;
  };
  operaciones: {
    ocupacionPct: number | null; ocupacionObjetivo: number | null;
    eficienciaPct: number | null; eficienciaObjetivo: number | null;
    plantasPorHora: number | null;
    cicloRucula: number; cicloLechuga: number;
    // Todo en PLANTAS, cámara incluida. En rúcula un paquete son 3 plantas: dejar la cámara
    // en paquetes hacía que el descarte más caro —producto terminado, que ya pagó semilla,
    // agua, cosecha y empaque— pareciera el más chico de la tabla.
    descarte: { plantinF1: number; f1F2: number; f2Cosecha: number; camara: number; bajas: number; total: number };
  };
}

const pctVar = (a: number, b: number): number | null => (b > 0 ? Math.round(((a - b) / b) * 100) : null);

export async function datosDelMes(anio: number, mes: number): Promise<DatosMes> {
  const [lotes, movimientos, ubicaciones, ventas, clientes, precios, historicas, registrosCamara, productividadCache] =
    await Promise.all([
      readSheet<Lote>('Lotes'),
      readSheet<Movimiento>('Movimientos'),
      readSheet<Ubicacion>('Ubicaciones'),
      readSheet<VentaDia>('Ventas'),
      readSheet<ClienteVenta>('Clientes').catch(() => [] as ClienteVenta[]),
      readSheet<PrecioVenta>('Precios').catch(() => [] as PrecioVenta[]),
      readSheet<VentaHistorica>('VentasHistoricas').catch(() => [] as VentaHistorica[]),
      readSheet<StockCamara>('StockCamara').catch(() => [] as StockCamara[]),
      readSheet<ProductividadDiaria>('ProductividadDiaria').catch(() => [] as ProductividadDiaria[]),
    ]);
  const ocupHistRows = await readSheet<OcupacionHistorialRow>('OcupacionHistorial').catch(() => [] as OcupacionHistorialRow[]);

  // Igual que la pantalla: todo se calcula "hasta el cierre del mes pedido", así que un
  // informe de noviembre mandado en diciembre no se asoma a diciembre.
  const hoy = new Date();
  const esMesActual = anio === hoy.getFullYear() && mes === hoy.getMonth() + 1;
  const refDate = esMesActual ? hoy : new Date(anio, mes, 0, 23, 59, 59);
  const clave = `${anio}-${String(mes).padStart(2, '0')}`;

  const lotesRep = lotes.filter((l) => l.estado !== 'cosechado' || !l.fecha_cosecha || (() => {
    const f = new Date(String(l.fecha_cosecha) + 'T12:00:00'); return isNaN(f.getTime()) || f <= refDate;
  })());
  const ventasRep = ventas.filter((v) => {
    const f = new Date(String(v.fecha || '').split(/[T ]/)[0] + 'T12:00:00');
    return isNaN(f.getTime()) || f <= refDate;
  });

  const articulos = await readSheet<Articulo>('Articulos').catch(() => [] as Articulo[]);
  const stocksRows = await readSheet<StockMes>('Stocks').catch(() => [] as StockMes[]);

  // ── Ventas ────────────────────────────────────────────────────────────────────────
  const evolArt = evolucionVentaPorArticulo(ventasRep, 14, historicas, refDate, lotes);
  const idx = evolArt.findIndex((m) => m.mes === clave);
  const act = idx >= 0 ? evolArt[idx] : null;
  const ant = idx > 0 ? evolArt[idx - 1] : null;

  const extras = (await leerArticulosExtra().catch(() => [])).map((a) => a.key);
  const facturadoDe = (a: number, m: number) => {
    try {
      // Día de corte = el último del mes, para que un mes cerrado traiga el total entero
      // y no lo que iba hasta hoy.
      const ultimoDia = new Date(a, m, 0).getDate();
      const r = resumenMesActual(ventasRep, precios, clientes, new Date(a, m - 1, ultimoDia, 12), ultimoDia, lotes, extras);
      return Number(r.montoMes) || 0;
    } catch { return 0; }
  };
  const facturado = facturadoDe(anio, mes);
  const mesAnt = mes === 1 ? 12 : mes - 1, anioAnt = mes === 1 ? anio - 1 : anio;
  const facturadoAnt = facturadoDe(anioAnt, mesAnt);

  // Los seis que más compraron, con su variación. El mismo `evolucionVentaPorCliente` que
  // dibuja el gráfico: si acá saliera otro orden, el mail y la pantalla se contradirían.
  const evolCli = evolucionVentaPorCliente(ventasRep, clientes, 2, 6, lotes);
  const iAct = evolCli.meses.findIndex((m) => m.mes === clave);
  const topClientes = iAct >= 0
    ? evolCli.series.map((s) => {
        const a = Number(evolCli.puntos[iAct]?.[s.id_control] ?? 0);
        const b = iAct > 0 ? Number(evolCli.puntos[iAct - 1]?.[s.id_control] ?? 0) : 0;
        return { nombre: s.nombre, unidades: Math.round(a), varPct: pctVar(a, b) };
      }).filter((c) => c.unidades > 0).sort((x, y) => y.unidades - x.unidades)
    : [];

  // ── Operaciones ───────────────────────────────────────────────────────────────────
  const ocup = [...ocupacionMensualPorCultivo(ocupHistRows, ubicaciones, 3, refDate)].reverse().find((m) => m.total.pct !== null) ?? null;

  const efiMeses = eficienciaSiembraCosechaPorMes(lotesRep, 6, refDate);
  // De atrás para adelante hasta encontrar un mes que se haya podido medir: un mes entero
  // cosechado por paquete no tiene eficiencia, y mostrar el 0% de un mes sin medir sería
  // peor que no mostrar nada.
  const efi = (() => {
    for (let i = efiMeses.length - 1; i >= 0; i--) {
      const m: any = efiMeses[i];
      if (m?.pctGlobal !== null && m?.pctGlobal !== undefined) return m;
    }
    return null;
  })();

  const prod = productividadPlantasDeMes(lotesRep, productividadCache, anio, mes);
  const ciclo = cicloMesPromedio(lotesRep, movimientos, refDate);

  const descMeses = descartePorFaseMes(lotesRep, movimientos, registrosCamara, 14);
  const descMes = descMeses.find((m) => m.mes === clave) || null;
  const CULTIVOS = ['rucula', 'lechuga_crespa', 'lechuga_roble', 'albahaca'] as const;
  const desc = CULTIVOS.reduce((a, c) => {
    const d = descMes?.[c];
    if (!d) return a;
    // El paquete de rúcula son 3 plantas; el de lechuga y albahaca, una.
    const camara = Math.round((Number(d.camara) || 0) * (c === 'rucula' ? POSPAQ : 1));
    return {
      plantinF1: a.plantinF1 + Math.round(Number(d.plantinF1) || 0),
      f1F2: a.f1F2 + Math.round(Number(d.f1F2) || 0),
      f2Cosecha: a.f2Cosecha + Math.round(Number(d.f2Cosecha) || 0),
      camara: a.camara + camara,
      bajas: a.bajas + Math.round(Number(d.bajas) || 0),
      total: 0,
    };
  }, { plantinF1: 0, f1F2: 0, f2Cosecha: 0, camara: 0, bajas: 0, total: 0 });
  desc.total = desc.plantinF1 + desc.f1F2 + desc.f2Cosecha + desc.camara + desc.bajas;

  const camaraPaq = CULTIVOS.reduce((a, c) => a + (Number(descMes?.[c]?.camara) || 0), 0);

  // Los clientes que vienen cayendo dos meses seguidos. Es la única alerta de ventas que no
  // sale de un total: un cliente que cae dos meses seguidos se está yendo aunque el mes
  // cierre bien, y es exactamente lo que el total tapa.
  const evolCaida = evolucionVentaPorCliente(ventasRep, clientes, 3, 8, lotes);
  const jAct = evolCaida.meses.findIndex((m) => m.mes === clave);
  const clientesEnCaida = jAct >= 2
    ? evolCaida.series.filter((s) => {
        const v = [jAct - 2, jAct - 1, jAct].map((i) => Number(evolCaida.puntos[i]?.[s.id_control] ?? 0));
        return v[0] > 0 && v[1] < v[0] && v[2] < v[1];
      }).map((s) => s.nombre)
    : [];

  // ── Stocks y usos ─────────────────────────────────────────────────────────────────
  const camaraStock = ([
    ['Rúcula', 'rucula'], ['Lechuga Crespa', 'lechuga_crespa'],
    ['Lechuga Roble', 'lechuga_roble'], ['Albahaca', 'albahaca'],
  ] as const).map(([label, k]) => {
    let paquetes = 0;
    try { paquetes = Math.round(Number(calcularCamara(k as any, registrosCamara, lotes, ventas)?.stockActual) || 0); } catch {}
    return { label, paquetes };
  });

  const UMBRAL_USO_PCT = 10;
  const driversMes = calcularDriversMes(lotes, ventas, precios, clientes, anio, mes);
  const catOk = (cat: any) => ['packaging', 'semilla', 'espuma'].some((kw) => String(cat || '').toLowerCase().includes(kw));
  const filasUso = articulos.filter((a) => a.activo === 'SI' && catOk(a.categoria)).map((art) => {
    const row = stocksRows.find((s) => s.id_articulo === art.id_articulo && String(s.anio) === String(anio) && String(s.mes) === String(mes));
    const real = row ? Number(row.uso_calculado) || 0 : null;
    const teorico = art.formula_uso ? calcularUsoTeorico(art.formula_uso, Number(art.factor_uso) || 0, driversMes) : null;
    const pct = real !== null && teorico ? Math.round(((real - teorico) / teorico) * 1000) / 10 : null;
    return { articulo: String(art.articulo), unidad: String(art.unidad_medida || ''), real, teorico, pct };
  }).filter((f) => f.real !== null || f.teorico !== null);

  const desvios = filasUso
    .filter((f) => f.pct !== null && Math.abs(f.pct) >= UMBRAL_USO_PCT)
    .map((f) => ({ articulo: f.articulo, unidad: f.unidad, real: f.real as number, teorico: f.teorico as number, pct: f.pct as number }))
    .sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct));

  return {
    anio, mes,
    label: `${MESES[mes - 1]} ${anio}`.replace(/^./, (c) => c.toUpperCase()),
    entradaAlertas: {
      ventasMes: facturado > 0 ? facturado : null,
      ventasMesAnterior: facturadoAnt > 0 ? facturadoAnt : null,
      plantasPaqPrimero: null, plantasPaqUltimo: null,
      descarteCamaraPaq: camaraPaq,
      eficienciaPct: efi?.pctGlobal ?? null,
      eficienciaObjetivo: OBJETIVOS_MARCE.eficiencia.objetivo ?? null,
      ocupacionPct: ocup?.total.pct ?? null,
      ocupacionObjetivo: OBJETIVOS_MARCE.ocupacion.objetivo ?? null,
      difNaves: [],
      clientesEnCaida,
    },
    ventas: {
      rucula: Math.round(act?.rucula || 0),
      lechuga: Math.round(act?.lechuga || 0),
      albahaca: Math.round(act?.albahaca || 0),
      varRucula: act && ant ? pctVar(act.rucula, ant.rucula) : null,
      varLechuga: act && ant ? pctVar(act.lechuga, ant.lechuga) : null,
      cajones: Math.round(act?.cajones || 0),
      pctCajones: Math.round(act?.pctCajones || 0),
      facturado,
      varFacturado: pctVar(facturado, facturadoAnt),
      topClientes,
    },
    stocks: { camara: camaraStock, desvios, revisados: filasUso.length },
    operaciones: {
      ocupacionPct: ocup?.total.pct ?? null,
      ocupacionObjetivo: OBJETIVOS_MARCE.ocupacion.objetivo ?? null,
      eficienciaPct: efi?.pctGlobal ?? null,
      eficienciaObjetivo: OBJETIVOS_MARCE.eficiencia.objetivo ?? null,
      plantasPorHora: prod?.productividad ?? null,
      cicloRucula: Math.round(ciclo.rucula || 0),
      cicloLechuga: Math.round(ciclo.lechuga || 0),
      descarte: desc,
    },
  };
}
