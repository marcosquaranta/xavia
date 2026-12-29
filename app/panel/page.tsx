import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth';
import { readSheet } from '@/lib/sheets';
import { ocupacionPorNave, tubosPorMesada } from '@/lib/ocupacion';
import { plantasPorCultivo, proyeccionCosechaSemanal, ciclosPorSemana, cicloRealPorVariedad, pesoPromedioMes, mesAnteriorClamp, cicloMesPromedio } from '@/lib/estadisticas';
import { codigoCultivo } from '@/lib/lotes';
import type { Lote, Movimiento, Ubicacion, Variedad, VentaDia, ClienteVenta, PrecioVenta, VentaHistorica, StockCamara, CajonMovimiento, KilometrajeVehiculo, ProductividadDiaria, Articulo, StockMes, RegistroProtocolo } from '@/lib/types';
import { calcularPlan, tareasDelDia, siembraDelDia, parseReparto, REPARTO_DEFAULT, MARGEN_SIEMBRA, type SiembraHoy } from '@/lib/planificacion';
import { calcularCapacidad, diasCicloDefault, trasplantesAgrupados, cosechasAgrupadas, type GrupoLotes } from '@/lib/planificacionServer';
import { evolucionVentaPorArticulo, resumenMesActual } from '@/lib/estadisticasVentas';
import { generarAlertas, motivoAlertaCosecha, alertasStockBajo, alertaEnergiaPendiente, type MotivoAlertaCosecha } from '@/lib/alertasPanel';
import { HOJA_ENERGIA, type ConsumoEnergiaRow } from '@/lib/consumoEnergia';
import { leerPendientes } from '@/lib/notasPendientes';
import { leerListas } from '@/lib/facturasListasServer';
import { leerDescartes, sinDescartadas } from '@/lib/alertasDescartadas';
import DescartarAlerta from '@/components/DescartarAlerta';
import { calcularDriversMes } from '@/lib/usoTeorico';
import { calcularCamara, diferenciaAjustesMes, ventasDeHoyYaDescontadas, DIAS_CAMARA_ALERTA } from '@/lib/camara';

const NOMBRE_CULTIVO_CAMARA: Record<string, string> = {
  rucula: 'Rúcula', lechuga_crespa: 'Lechuga crespa', lechuga_roble: 'Lechuga roble', albahaca: 'Albahaca',
};
import { descartePorFaseMes } from '@/lib/descarte';
import { germinacionYSupervivenciaMes } from '@/lib/germinacion';
import { hayQueAvisarKm, esDiaDeAvisoKm, ultimaLectura, kmEnRango, VEHICULO_PARTNER, diasSinCargarKm, DIAS_ATRASO_INSISTENTE } from '@/lib/kilometraje';
import { productividadDeMes, plantasCosechadasEnRango } from '@/lib/productividad';
import Header from '@/components/Header';
import GraficoCiclosSemanas from '@/components/GraficoCiclosSemanas';
import GraficoDistribucionMesadas from '@/components/GraficoDistribucionMesadas';
import BuscadorLote from '@/components/BuscadorLote';
import AsistenteChat from '@/components/AsistenteChat';
import GruposLotes from '@/components/GruposLotes';
import AjusteStockCard from '@/components/AjusteStockCard';
import KilometrajeReminder from '@/components/KilometrajeReminder';
import TardanzasHoyBanner from '@/components/TardanzasHoyBanner';
import { GraficoVentaPorArticulo } from '@/app/ventas/VentasEvolucionCharts';
import EnsaladasMes from '@/components/EnsaladasMes';
import { evolucionEnsaladas, tiposDeEnsalada } from '@/lib/ensaladas';
import TareasProtocolo from '@/components/TareasProtocolo';
import { leerConfigProtocolo, tareasDelDia as tareasProtocoloDelDia, tareasVencidas as tareasProtocoloVencidas, alertasProtocolo } from '@/lib/protocoloTareas';
import { fechaArgentinaHoy } from '@/lib/ocupacion';
import { leerArticulosExtra } from '@/lib/articulosVenta';
import { previsionPendiente, lotesVencidos, DIAS_GRACIA_VENCIDO, HOJA_PREVISION, type FilaPrevision } from '@/lib/previsionCosecha';

export const dynamic = 'force-dynamic';
// Ya no le pide nada a CrossChex acá adentro (ver TardanzasHoyBanner.tsx) — se deja el
// timeout generoso igual, de margen, por si alguna de las hojas de Sheets tarda.
export const maxDuration = 60;

function fmtFecha(s: any) {
  const str = String(s||'').split(/[\sT]/)[0];
  if (!str || str === 'undefined') return '—';
  const [y,m,d] = str.split('-'); return `${d}/${m}`;
}
function fmtISODate(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}
const MESES_CORTO_PANEL = ['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic'];
// Suma la proyección semanal (paquetes esperados por semana) en totales por mes calendario
// — cada semana se atribuye al mes de su lunes (mismo criterio que el resto de la app para
// "semana → mes"). Para el panel de datos al lado del gráfico de Proyección de cosecha.
function proyeccionPorMes(datos: { semana: string; rucula: number; lechuga: number; albahaca: number }[]) {
  const map = new Map<string, { label: string; rucula: number; lechuga: number; albahaca: number }>();
  for (const d of datos) {
    const mk = d.semana.slice(0, 7); // YYYY-MM
    if (!map.has(mk)) {
      const [y, m] = mk.split('-').map(Number);
      map.set(mk, { label: `${MESES_CORTO_PANEL[m - 1]} ${String(y).slice(2)}`, rucula: 0, lechuga: 0, albahaca: 0 });
    }
    const e = map.get(mk)!;
    e.rucula += d.rucula; e.lechuga += d.lechuga; e.albahaca += d.albahaca;
  }
  return [...map.keys()].sort().map((k) => map.get(k)!);
}
interface ItemIndicador { label: string; valor: string; pct: number | null; mejorSiSube: boolean; detalle?: string }

// Tarjeta chica por métrica: valor grande destacado + delta color-coded (verde/rojo
// según si subir es bueno o malo para esa métrica en particular) — reemplaza la fila
// de lista plana anterior para que los números "salten" más a la vista. `detalle`
// opcional agrega una línea chica debajo (ej. desglose por fase de Descartes).
function TileIndicador({ label, valor, pct, mejorSiSube, detalle }: ItemIndicador) {
  const bueno = pct === null ? null : mejorSiSube ? pct > 0 : pct < 0;
  return (
    <div style={{ background:'#fafafa', border:'1px solid #f1f0eb', borderRadius:'8px', padding:'9px 11px', display:'flex', flexDirection:'column', gap:'3px', minWidth:0 }}>
      <span style={{ fontSize:'10.5px', color:'#6b7280', fontWeight:600, lineHeight:1.25 }}>{label}</span>
      <div style={{ display:'flex', alignItems:'baseline', gap:'6px', flexWrap:'wrap' }}>
        <strong style={{ fontSize:'18px', color:'#111827', fontWeight:800, lineHeight:1 }}>{valor}</strong>
        {pct !== null && (
          <span style={{ fontSize:'10.5px', fontWeight:700, color: bueno===null?'#9ca3af':bueno?'#059669':'#dc2626' }}>
            {pct > 0 ? '↑' : pct < 0 ? '↓' : '·'} {Math.abs(pct)}%
          </span>
        )}
      </div>
      {detalle && <span style={{ fontSize:'9.5px', color:'#9ca3af', lineHeight:1.3 }}>{detalle}</span>}
    </div>
  );
}

// Grupo de indicadores relacionados (Ventas / Ciclos / Pesos / Ocupación), cada uno
// en su propia tarjeta con header con ícono — más moderno que la lista única de antes.
// `link` opcional agrega un "Ver detalle →" en el header, para grupos que tienen su
// propia página con más profundidad (ej. Ocupación → /ocupacion) sin duplicar esa
// información en una tarjeta aparte en el home.
function GrupoIndicadores({ titulo, icono, color, items, link }: { titulo: string; icono: string; color: string; items: ItemIndicador[]; link?: { href: string; texto: string } }) {
  return (
    <div style={{ background:'white', border:'1px solid #e5e7eb', borderRadius:'10px', padding:'12px' }}>
      <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', gap:'6px', marginBottom:'9px' }}>
        <div style={{ display:'flex', alignItems:'center', gap:'6px' }}>
          <span style={{ fontSize:'14px' }}>{icono}</span>
          <p style={{ margin:0, fontSize:'11px', fontWeight:800, color, textTransform:'uppercase', letterSpacing:'0.4px' }}>{titulo}</p>
        </div>
        {link && <Link href={link.href} style={{ fontSize:'10.5px', color:'#9ca3af', textDecoration:'none', fontWeight:600 }}>{link.texto}</Link>}
      </div>
      <div style={{ display:'flex', flexDirection:'column', gap:'7px' }}>
        {items.map(it => <TileIndicador key={it.label} {...it} />)}
      </div>
    </div>
  );
}

export default async function PanelPage() {
  const user = await getCurrentUser();
  if (!user) redirect('/login');

  let lotes: Lote[] = [], movimientos: Movimiento[] = [], ubicaciones: Ubicacion[] = [], variedades: Variedad[] = [];
  let ventasPanel: VentaDia[] = [], clientesPanel: ClienteVenta[] = [], preciosPanel: PrecioVenta[] = [], historicasPanel: VentaHistorica[] = [];
  let configRows: { clave: string; valor: any }[] = [];
  let registrosCamara: StockCamara[] = [];
  let movimientosCajones: CajonMovimiento[] = [];
  let registrosKm: KilometrajeVehiculo[] = [];
  let articulosPanel: Articulo[] = [], stocksPanel: StockMes[] = [];
  let registrosProtocolo: RegistroProtocolo[] = [];
  try {
    [lotes, movimientos, ubicaciones, variedades, ventasPanel, clientesPanel, preciosPanel, historicasPanel, configRows, registrosCamara, movimientosCajones, registrosKm, articulosPanel, stocksPanel, registrosProtocolo] = await Promise.all([
      readSheet<Lote>('Lotes'), readSheet<Movimiento>('Movimientos'),
      readSheet<Ubicacion>('Ubicaciones'), readSheet<Variedad>('Variedades'),
      readSheet<VentaDia>('Ventas'),
      readSheet<ClienteVenta>('Clientes').catch(() => []),
      readSheet<PrecioVenta>('Precios').catch(() => []),
      readSheet<VentaHistorica>('VentasHistoricas').catch(() => []),
      readSheet<{ clave: string; valor: any }>('Configuracion').catch(() => []),
      readSheet<StockCamara>('StockCamara').catch(() => []),
      readSheet<CajonMovimiento>('CajonesMovimientos').catch(() => []),
      readSheet<KilometrajeVehiculo>('Kilometraje').catch(() => []),
      readSheet<Articulo>('Articulos').catch(() => []),
      readSheet<StockMes>('Stocks').catch(() => []),
      readSheet<RegistroProtocolo>('ProtocoloRegistros').catch(() => []),
    ]);
  } catch {}

  // ── Tareas de hoy (planificación) ──
  let tareasHoy: { icon: string; txt: string; color: string; href?: string }[] = [];
  let gruposTrasplante: GrupoLotes[] = [];
  let gruposCosecha: GrupoLotes[] = [];
  let siembraHoy: SiembraHoy | null = null;
  try {
    const naves = calcularCapacidad(ubicaciones);
    const plan = calcularPlan(naves, diasCicloDefault(lotes, movimientos));
    const cfgRep = configRows.find(i => i.clave === 'plan_reparto');
    const reparto = cfgRep ? parseReparto(cfgRep.valor) : REPARTO_DEFAULT;
    const diaSemana = new Date().getDay();
    // "Cosechar ~X plantas" (🥬/🌿) es una ESTIMACIÓN teórica del reparto semanal
    // configurado (cuánto tocaría cosechar hoy según el plan), mientras que el cuadro
    // "🌾 Cosechar" de abajo (gruposCosecha) son los LOTES REALES que ya están listos —
    // dos cosas distintas que no tienen por qué coincidir en cantidad ni en lotes. En el
    // home mostrar las dos juntas confundía ("por qué habla de lotes distintos"), así que
    // acá solo queda la estimación teórica si no es de cosecha (ej. el aviso de stock de
    // los sábados); el detalle de la estimación semanal completa sigue en Planificación.
    tareasHoy = tareasDelDia(plan, reparto, diaSemana).filter(t => t.icon !== '🥬' && t.icon !== '🌿');
    siembraHoy = siembraDelDia(plan, reparto, diaSemana);
    if (diaSemana >= 1 && diaSemana <= 6) {
      gruposTrasplante = trasplantesAgrupados(lotes, movimientos);
      gruposCosecha = cosechasAgrupadas(lotes, movimientos);
    }
  } catch {}

  // Datos del panel
  let navesOcup: any[] = [], tubosMesadas: any[] = [];
  let resumen = { lechuga: { plantinera:0,fase_1:0,fase_2:0,total:0 }, rucula: { plantinera:0,fase_1:0,fase_2:0,total:0 }, albahaca: { plantinera:0,fase_1:0,fase_2:0,total:0 } };
  let proyeccionCosecha: any[] = [];
  let ciclosSemanas: any[] = [];
  let ciclosRealesMap = new Map<string,number>();

  try {
    navesOcup     = ocupacionPorNave(ubicaciones, lotes);
    tubosMesadas  = tubosPorMesada(ubicaciones, lotes);
    resumen       = plantasPorCultivo(lotes);
    // Bloques de 10 días (en vez de 7) — a pedido explícito: la proyección semana a
    // semana variaba mucho de una columna a la otra (las siembras van en tandas, así que
    // un desvío chico en el ciclo corre TODA una tanda de semana), agrupar de a 10 días
    // amortigua ese ruido sin perder toda la resolución. 6 períodos ≈ mismo horizonte de
    // ~2 meses que antes (8 semanas).
    proyeccionCosecha = proyeccionCosechaSemanal(lotes, variedades, 6, 10);
    ciclosSemanas  = ciclosPorSemana(lotes, movimientos);
    ciclosRealesMap = cicloRealPorVariedad(lotes, [], 5);
  } catch {}

  // ── Evolución de venta por artículo + indicadores del mes (mismo cálculo que Ventas) ──
  const evolArticuloPanel = evolucionVentaPorArticulo(ventasPanel, 12, historicasPanel, undefined, lotes);
  // Ensaladas vendidas por mes. Lo pidió Fran para poder presionar a Producción y a
  // Ventas: el número tiene que estar donde se entra todos los días, no en un informe.
  const ensaladasPanel = evolucionEnsaladas(ventasPanel, 12);
  const tiposEnsalada = tiposDeEnsalada();
  const ahora = new Date();
  const mesPasadoRef = mesAnteriorClamp(ahora);
  const clavesExtraVenta = (await leerArticulosExtra()).map((a) => a.key);
  const resumenMesPanel = resumenMesActual(ventasPanel, preciosPanel, clientesPanel, ahora, undefined, lotes, clavesExtraVenta);
  // Mes pasado completo, para comparar contra la proyección (que estima un mes entero).
  // OJO: sin el diaCorte explícito acá, resumenMesActual usa mesPasadoRef.getDate() como
  // corte (el mismo día que hoy) en vez del mes completo — quedaba idéntico al
  // "comparable" de abajo e inflaba la variación de la proyección.
  const diasEnMesPasado = new Date(mesPasadoRef.getFullYear(), mesPasadoRef.getMonth() + 1, 0).getDate();
  const resumenMesPasadoCompleto = resumenMesActual(ventasPanel, preciosPanel, clientesPanel, mesPasadoRef, diasEnMesPasado, lotes, clavesExtraVenta);
  // Referencia para "venta al día": el RITMO de todo el mes pasado (total real / días del mes),
  // prorrateado a los días que ya pasaron este mes — NO el total real de "mes pasado, mismos
  // primeros N días", que quedaba a merced de en qué día cayó algún pedido grande de un
  // cliente (un pedido grande cayendo del lado equivocado del corte disparaba el % de forma
  // errática, igual que ya pasaba con las ventas por kg — ver KEYS_EXCLUIDAS_UNIDADES).
  const corteHoy = ahora.getDate();
  const ventaEsperadaAlDia = diasEnMesPasado > 0 ? resumenMesPasadoCompleto.unidadesMes * (corteHoy / diasEnMesPasado) : 0;
  const pesoMesPanel = pesoPromedioMes(lotes, ahora);
  const pesoMesPasadoPanel = pesoPromedioMes(lotes, mesPasadoRef, ahora.getDate());

  // ── Stock en cámara + diferencia acumulada de ajustes del mes ──
  const camaraRucula = calcularCamara('rucula', registrosCamara, lotes, ventasPanel);
  const camaraLechugaCrespa = calcularCamara('lechuga_crespa', registrosCamara, lotes, ventasPanel);
  const camaraLechugaRoble = calcularCamara('lechuga_roble', registrosCamara, lotes, ventasPanel);
  const camaraAlbahaca = calcularCamara('albahaca', registrosCamara, lotes, ventasPanel);
  const ajusteMesRucula = diferenciaAjustesMes('rucula', registrosCamara, lotes, ventasPanel, ahora);
  const ajusteMesLechugaCrespa = diferenciaAjustesMes('lechuga_crespa', registrosCamara, lotes, ventasPanel, ahora);
  const ajusteMesLechugaRoble = diferenciaAjustesMes('lechuga_roble', registrosCamara, lotes, ventasPanel, ahora);
  const ajusteMesAlbahaca = diferenciaAjustesMes('albahaca', registrosCamara, lotes, ventasPanel, ahora);

  const ocupNaves = tubosMesadas.map((n: any) => {
    const f2 = (n.mesadas || []).filter((m: any) => m.sector_fase !== 'fase_1');
    const tot = f2.reduce((s: number, m: any) => s + m.tubos_totales, 0);
    const ocu = f2.reduce((s: number, m: any) => s + m.tubos_ocupados, 0);
    return { nave: n.nave, pct: tot > 0 ? Math.round(ocu / tot * 100) : 0 };
  });
  // % de variación vs. la referencia de "mes pasado" que corresponda a cada indicador.
  function pctVs(actual: number, ref: number): number | null {
    if (!ref) return null;
    return Math.round(((actual - ref) / ref) * 100);
  }

  // Ocupación solo F2
  const mesadasF2 = tubosMesadas.flatMap((n:any) => (n.mesadas||[]).filter((m:any) => m.sector_fase !== 'fase_1'));
  const ocGlobal = mesadasF2.length > 0
    ? Math.round(mesadasF2.reduce((a:number,m:any)=>a+m.tubos_ocupados,0) /
      Math.max(1, mesadasF2.reduce((a:number,m:any)=>a+m.tubos_totales,0)) * 100)
    : 0;

  // ── PROTOCOLO DE APLICACIONES (tareas fijas de la temporada) ──
  // Lo que el operario tiene que hacer HOY, más lo que quedó sin registrar de días
  // anteriores. La lógica de qué toca cada día vive en lib/protocoloTareas.
  const cfgProtocolo = leerConfigProtocolo(configRows);
  const hoyArg = fechaArgentinaHoy();
  const tareasProtocoloHoy = tareasProtocoloDelDia(hoyArg, cfgProtocolo, registrosProtocolo, hoyArg);
  const protocoloVencidas = tareasProtocoloVencidas(cfgProtocolo, registrosProtocolo, hoyArg, 14);

  // ── ALERTAS ──
  const hoy = new Date();
  // En el home se excluyen las alertas de atraso puntual de trasplante/cosecha — ese
  // detalle ya se ve más abajo en "Cosechar"/"Trasplantar", con su propio color por
  // tiempo transcurrido. El resto (mesadas vacías, sin siembras recientes, ocupación, etc.)
  // sí se muestra acá.
  let alertas = generarAlertas(lotes, tubosMesadas, ciclosRealesMap, ocGlobal).filter(a => a.categoria !== 'lote_atraso');
  // ── Lo que ya NO sale en las alertas de "Tareas de hoy" ────────────────────────────
  //
  // Los cajones que un cliente debe, y los cobros avisados sin imputar. Los dos estaban acá
  // por pedido explícito en su momento, y los dos los sacó Marcos el 7-dic-2026.
  //
  // El motivo es lo que es este bloque: son las tareas de HOY, lo que hay que hacer en el
  // galpón antes de que termine el día. Un cajón que no volvió hace nueve días y un cobro
  // esperando imputación son cosas ciertas, pero no se resuelven hoy ni las resuelve quien
  // mira esta pantalla, y mezcladas con "sembrar" y "sacar lo viejo de la cámara" le bajan
  // el precio a todo lo demás: una lista donde la mitad no es para hoy se deja de leer.
  //
  // Ninguna de las dos se perdió, y es importante que siga siendo así:
  //  · los cajones están en la sección Cajones y en el aviso de los lunes a Juan Pablo
  //    (`email_cajones_lunes`);
  //  · los cobros comprometidos están en la bandeja de Cobranzas, que es donde se imputan.
  //    Ese aviso existía porque mientras esperan, sus facturas dejan de salir en el reclamo
  //    del lunes — eso sigue siendo verdad, así que si algún día deja de verse en
  //    Cobranzas hay que volver a avisarlo en algún lado, no dejarlo sin dueño.
  // Insumos con stock estimado por debajo del umbral de pedido (15 días de uso) — mismo
  // motor que ya se usa en Stocks (alertasStockBajo), a pedido explícito para que también
  // salten acá y no solo entrando a Stocks a revisar. Con link directo a Stocks (href).
  try {
    let mesPrevStock = hoy.getMonth(), anioPrevStock = hoy.getFullYear();
    if (mesPrevStock === 0) { mesPrevStock = 12; anioPrevStock--; }
    const diasEnMesPrevStock = new Date(anioPrevStock, mesPrevStock, 0).getDate();
    const driversStockActualPanel = calcularDriversMes(lotes, movimientos, ventasPanel, preciosPanel, clientesPanel, hoy.getFullYear(), hoy.getMonth() + 1);
    const driversStockPasadoPanel = calcularDriversMes(lotes, movimientos, ventasPanel, preciosPanel, clientesPanel, anioPrevStock, mesPrevStock);
    const alertasStockPanel = alertasStockBajo(articulosPanel, stocksPanel, driversStockActualPanel, driversStockPasadoPanel, hoy.getFullYear(), hoy.getMonth() + 1, diasEnMesPrevStock, 15);
    const descartesPanel = await leerDescartes();
    alertas = [
      ...alertas,
      ...sinDescartadas(alertasStockPanel, descartesPanel, hoy.getFullYear(), hoy.getMonth() + 1).map(a => ({ ...a, href: '/stocks' })),
    ];
  } catch {}

  // La boleta de luz sin cargar. Es de las pocas de este bloque que no se resuelve en el
  // galpón, pero sí se resuelve HOY y en dos minutos: es buscar la boleta y tipear dos
  // números. Lo que se pierde si no se hace es el bimestre entero, porque el papel
  // después no aparece.
  try {
    const filasEnergia = await readSheet<ConsumoEnergiaRow>(HOJA_ENERGIA).catch(() => [] as ConsumoEnergiaRow[]);
    const aEnergia = alertaEnergiaPendiente(filasEnergia, hoy.toISOString().slice(0, 10));
    if (aEnergia) alertas = [...alertas, aEnergia];
  } catch {}

  // ── Notas de crédito esperando el OK ────────────────────────────────────
  //
  // Desde que ninguna nota de crédito sale sola (ver lib/notasPendientes.ts), si nadie
  // aprueba no pasa nada: el cliente sigue viendo la factura entera y el repartidor ya
  // confirmó que dejó menos. El mail avisa, pero un mail se pierde — acá queda a la
  // vista todos los días hasta que se resuelva.
  //
  // Solo para admin: solo un admin puede aprobarlas, y al resto le sería una alerta que
  // no puede sacar.
  if (user.rol === 'admin') {
    try {
      const { listas, hoy } = await leerListas();
      // Las de hoy sin confirmar no son una tarea: todavía se están entregando.
      const paraOk = listas.filter((l) => l.fecha < hoy || l.grupo !== 'sin_confirmar');
      if (paraOk.length) {
        alertas = [...alertas, {
          tipo: 'warn' as const,
          msg: `${paraOk.length === 1 ? 'Hay una entrega' : `Hay ${paraOk.length} entregas`} para facturar esperando tu OK.`,
          href: '/facturacion',
          categoria: 'general' as const,
        }];
      }
    } catch {}
    try {
      const esperando = (await leerPendientes()).filter((n) => String(n.estado || 'pendiente').trim() === 'pendiente');
      if (esperando.length) {
        alertas = [...alertas, {
          tipo: 'warn' as const,
          msg: esperando.length === 1
            ? `Hay una corrección de una factura esperando tu aprobación (${esperando[0].cliente}). Al cliente todavía no le llegó nada.`
            : `Hay ${esperando.length} correcciones de facturas esperando tu aprobación. A los clientes todavía no les llegó nada.`,
          href: '/notas-pendientes',
          categoria: 'general' as const,
        }];
      }
    } catch {}
  }


  // Producto viejo en cámara. El stock de cámara ya se muestra abajo, pero el número que
  // ahí se ve es el total: 500 paquetes de ayer y 40 de hace ocho días se leen como stock
  // sano, y esos 40 se tiran. Lo que hay que mirar es la punta vieja de la cola, y eso
  // merece una alerta porque tiene fecha de vencimiento — mañana ya es tarde.
  try {
    for (const c of [camaraRucula, camaraLechugaCrespa, camaraLechugaRoble, camaraAlbahaca]) {
      if (c.cantidadMasVieja > 0 && c.diasMasViejo >= DIAS_CAMARA_ALERTA) {
        alertas = [...alertas, {
          tipo: c.diasMasViejo >= DIAS_CAMARA_ALERTA * 2 ? 'error' as const : 'warn' as const,
          msg: `${NOMBRE_CULTIVO_CAMARA[c.cultivo]}: ${c.cantidadMasVieja} paquetes en cámara de hace ${c.diasMasViejo} días — sacarlos primero`,
          categoria: 'general' as const,
          href: '/ventas',
          clave: `camara_viejo_${c.cultivo}`,
        }];
      }
      // Los cajones avisan con la misma regla y por separado: son otro bulto y se sacan
      // aparte, así que "hay paquetes viejos" no dice nada sobre los cajones.
      if (c.cajones.cantidadMasVieja > 0 && c.cajones.diasMasViejo >= DIAS_CAMARA_ALERTA) {
        alertas = [...alertas, {
          tipo: c.cajones.diasMasViejo >= DIAS_CAMARA_ALERTA * 2 ? 'error' as const : 'warn' as const,
          msg: `${NOMBRE_CULTIVO_CAMARA[c.cultivo]}: ${c.cajones.cantidadMasVieja} cajón(es) en cámara de hace ${c.cajones.diasMasViejo} días — sacarlos primero`,
          categoria: 'general' as const,
          href: '/ventas',
          clave: `camara_viejo_cajones_${c.cultivo}`,
        }];
      }
    }
  } catch {}

  // ── Lotes vencidos ─────────────────────────────────────────────────────────────────
  //
  // Propuesto a Marcelo el 15-dic y aceptado por él el 17-dic-2026, a partir de N1L-051B:
  // un lote activo cuya fecha estimada de cosecha pasó hace más de 10 días. El link va a la
  // ficha, que es donde están los dos botones que corresponden: darlo de baja o corregir la
  // fecha.
  //
  // Va acá arriba de todo en la lista de alertas y no entre las de `lote_atraso` —que el
  // panel esconde— justamente porque esconderlas fue lo que dejó a ese lote cuatro meses y
  // medio ocupando una mesada sin que nadie lo viera.
  try {
    for (const v of lotesVencidos(lotes, fechaArgentinaHoy())) {
      alertas = [...alertas, {
        tipo: v.diasAtraso > DIAS_GRACIA_VENCIDO * 3 ? 'error' as const : 'warn' as const,
        msg: `${v.id_lote} vencido: ${v.diasAtraso} días pasado de la fecha estimada (${v.plantas} plantas en ${v.ubicacion || 'sin ubicación'}) — cosecharlo, darlo de baja o corregir la fecha`,
        lote: v.id_lote,
        categoria: 'general' as const,
      }];
    }
  } catch {}

  // La previsión de cosecha de la semana, sin hacer. Para todos los roles: la pantalla la
  // puede contestar cualquiera que esté parado en la nave, y el que la contesta no es el
  // mismo que decide qué se compra afuera.
  try {
    const confs = await readSheet<FilaPrevision>(HOJA_PREVISION).catch(() => []);
    const pend = previsionPendiente(lotes, confs, fechaArgentinaHoy());
    if (pend) {
      alertas = [...alertas, {
        tipo: 'warn' as const,
        msg: `Falta la previsión de cosecha de esta semana — ${pend.lotes} lote${pend.lotes === 1 ? '' : 's'} en F2 esperando que alguien diga cuántos días les faltan`,
        categoria: 'general' as const,
        href: '/prevision',
        // Sin `clave` a propósito: no se puede silenciar con la X. Este aviso se apaga
        // haciendo el relevamiento, que lleva dos minutos, y no de otra forma.
      }];
    }
  } catch {}

  // Agua de ósmosis fuera de límite en la última medición cargada: además del mail que se
  // manda al registrarla (ver /api/protocolo/registrar), queda a la vista en el Panel hasta
  // que una medición nueva vuelva a estar en rango — un mail se pierde, el tablero no.
  try {
    for (const a of alertasProtocolo(registrosProtocolo)) {
      alertas = [...alertas, { tipo: a.tipo, msg: a.msg, categoria: 'general' as const, href: a.href, clave: a.clave }];
    }
  } catch {}

  // Tardanzas de hoy: se movió a TardanzasHoyBanner (cliente, fetch a
  // /api/panel/tardanzas-hoy) — depende de CrossChex, que ahora respeta su límite real de
  // 1 pedido/15s (ver lib/crosschex.ts), y calcularlo acá adentro bloqueaba la carga de
  // TODA la página ~15-20s. Con esto el Panel renderiza al toque y el banner aparece
  // aparte unos segundos después si hubo alguna tardanza.

  // Productividad, Descarte del mes y Plantas/km — arman el bloque "Producción" de
  // Indicadores (home, solo admin).
  const mesAnteriorRef = new Date(hoy.getFullYear(), hoy.getMonth() - 1, 1);
  const desdeActualStr = fmtISODate(new Date(hoy.getFullYear(), hoy.getMonth(), 1));
  const hastaActualStr = fmtISODate(hoy);
  const desdePasadoStr = fmtISODate(new Date(mesAnteriorRef.getFullYear(), mesAnteriorRef.getMonth(), 1));
  // Solo para Plantas/km más abajo (comparación día a día tiene sentido ahí, no es un
  // análisis de horas de personal) — Productividad usa el mes pasado COMPLETO, ver abajo.
  const hastaPasadoStr = fmtISODate(new Date(mesAnteriorRef.getFullYear(), mesAnteriorRef.getMonth(), hoy.getDate()));

  // Productividad = paquetes cosechados ÷ horas-hombre reales, SIEMPRE acumulado del mes
  // (nunca un día suelto) — sumadas desde la caché diaria ProductividadDiaria (ver
  // lib/types.ts) en vez de pedirle a CrossChex en vivo. "Mes en curso" = acumulado hasta
  // hoy (parcial, crece día a día a medida que el cron suma jornadas); "mes pasado" = el
  // mes calendario ANTERIOR COMPLETO (no truncado al mismo día — es un análisis mensual de
  // personal, no un comparativo día a día). productividadDeMes ya restringe la cosecha a
  // los mismos días que la caché de horas cubre, así que el número no se dispara mientras
  // la caché todavía esté incompleta (ver lib/productividad.ts). Sin try/catch porque ya
  // no depende de una API externa que pueda fallar — a lo sumo readSheet devuelve [].
  let productividad: { actual: number | null; pasado: number | null } = { actual: null, pasado: null };
  if (user.rol === 'admin') {
    const productividadCache = await readSheet<ProductividadDiaria>('ProductividadDiaria').catch(() => []);
    const puntoActual = productividadDeMes(lotes, productividadCache, hoy.getFullYear(), hoy.getMonth() + 1, hoy.getDate());
    const puntoPasado = productividadDeMes(lotes, productividadCache, mesAnteriorRef.getFullYear(), mesAnteriorRef.getMonth() + 1);
    productividad = { actual: puntoActual.productividad, pasado: puntoPasado.productividad };
  }

  // Descarte del mes (plantas, 3 etapas Plantín→F1 / F1→F2 / F2→Cosecha, sin cámara —
  // mismo criterio que "Eficiencia Siembra → Cosecha", cámara queda afuera por acuerdo con
  // Marcelo). Meses calendario completos — actual = mes en curso hasta ahora, pasado = mes
  // calendario anterior completo. Guarda también el desglose por fase (sumado entre
  // cultivos) para mostrarlo en letra chica debajo del número total.
  let descarteMes: { actual: number | null; pasado: number | null; porFase: { plantinF1: number; f1F2: number; f2Cosecha: number } | null } = { actual: null, pasado: null, porFase: null };
  if (user.rol === 'admin') {
    try {
      const [mesPasadoDF, mesActualDF] = descartePorFaseMes(lotes, movimientos, registrosCamara, 2);
      const sumaFases = (m: typeof mesActualDF) => (['rucula', 'lechuga_crespa', 'lechuga_roble', 'albahaca'] as const)
        .reduce((a, c) => a + m[c].plantinF1 + m[c].f1F2 + m[c].f2Cosecha, 0);
      const cultivosDF = ['rucula', 'lechuga_crespa', 'lechuga_roble', 'albahaca'] as const;
      const porFase = {
        plantinF1: Math.round(cultivosDF.reduce((a, c) => a + mesActualDF[c].plantinF1, 0)),
        f1F2: Math.round(cultivosDF.reduce((a, c) => a + mesActualDF[c].f1F2, 0)),
        f2Cosecha: Math.round(cultivosDF.reduce((a, c) => a + mesActualDF[c].f2Cosecha, 0)),
      };
      descarteMes = { actual: Math.round(sumaFases(mesActualDF)), pasado: Math.round(sumaFases(mesPasadoDF)), porFase };
    } catch {}
  }

  // Plantas cosechadas ÷ km recorridos por el vehículo de reparto — mismo rango "hasta
  // hoy vs. hasta el mismo día del mes pasado" que productividad, para que sea comparable.
  // Si todavía no hay 2 cargas de kilometraje, kmEnRango da 0 y el indicador queda en null
  // (no hay con qué calcular la diferencia de odómetro) — no es un error, es esperable
  // hasta que haya más de una lectura cargada.
  let plantasPorKm: { actual: number | null; pasado: number | null } = { actual: null, pasado: null };
  if (user.rol === 'admin') {
    try {
      const plantasActual = plantasCosechadasEnRango(lotes, desdeActualStr, hastaActualStr);
      const plantasPasado = plantasCosechadasEnRango(lotes, desdePasadoStr, hastaPasadoStr);
      const kmActual = kmEnRango(registrosKm, VEHICULO_PARTNER, desdeActualStr, hastaActualStr);
      const kmPasado = kmEnRango(registrosKm, VEHICULO_PARTNER, desdePasadoStr, hastaPasadoStr);
      plantasPorKm = {
        actual: kmActual > 0 ? Math.round((plantasActual / kmActual) * 10) / 10 : null,
        pasado: kmPasado > 0 ? Math.round((plantasPasado / kmPasado) * 10) / 10 : null,
      };
    } catch {}
  }

  // Germinación (proxy: % que llega vivo al primer trasplante Plantín→F1 — no es
  // germinación pura, mezcla semillas que no germinaron con plantines perdidos en
  // plantinera antes del trasplante, pero es el dato más cercano sin sumar un paso de
  // carga nuevo) y Supervivencia post-trasplante (esto sí preciso: % que entra a F1 y
  // llega vivo a cosecha, sumando F1→F2 + F2→Cosecha) — mes en curso vs. mes pasado.
  let germinacionMes: { actual: number | null; pasado: number | null } = { actual: null, pasado: null };
  let supervivenciaMes: { actual: number | null; pasado: number | null } = { actual: null, pasado: null };
  if (user.rol === 'admin') {
    try {
      const gActual = germinacionYSupervivenciaMes(lotes, movimientos, hoy);
      const gPasado = germinacionYSupervivenciaMes(lotes, movimientos, mesAnteriorRef);
      germinacionMes = { actual: gActual.pctGerminacion, pasado: gPasado.pctGerminacion };
      supervivenciaMes = { actual: gActual.pctSupervivenciaPostTrasplante, pasado: gPasado.pctSupervivenciaPostTrasplante };
    } catch {}
  }

  // ── ÚLTIMOS MOVIMIENTOS, separados por tipo (definido acá arriba porque también
  // hace falta para clasificar cultivo en "Desvíos de cosecha", justo abajo) ──
  const lotesMap = new Map(lotes.map(l => [l.id_lote, l]));

  // Desvíos de cosecha (antes en la sección "Alertas" propia, ahora solo en el home) —
  // solo admin, últimos 30 días, sin revisar primero. Además del desvío de cantidad
  // (nivel_alerta ya calculado en /api/lotes/cosecha), suma dos alertas de calidad
  // puntuales pedidas explícitamente: descarte de lechuga > 10% de la cosecha del lote
  // (descarte_calculado / plantas_estimadas, mismo % que se usa en el formulario de
  // cosecha), y rúcula armada con más de 3 plantas por paquete (paquetes más chicos).
  // Ventana de 3 días y orden estrictamente por fecha (más reciente primero) — antes eran
  // 30 días agrupados por revisada/nivel, pero eso alejaba lo más reciente de la vista.
  const DIAS_ALERTA_COSECHA = 3;
  const cosechasConAlerta: { mov: Movimiento; motivo: MotivoAlertaCosecha }[] = movimientos
    .filter((m) => m.tipo === 'cosecha')
    .map((m) => {
      const esR = codigoCultivo(lotesMap.get(String(m.id_lote || ''))?.variedad) === 'R';
      const motivo = motivoAlertaCosecha(m, esR);
      return motivo ? { mov: m, motivo } : null;
    })
    .filter((x): x is { mov: Movimiento; motivo: MotivoAlertaCosecha } => x !== null)
    .filter(({ mov }) => { try { const f = new Date(String(mov.fecha)); return (hoy.getTime() - f.getTime()) / 86400000 <= DIAS_ALERTA_COSECHA; } catch { return true; } })
    .sort((a, b) => String(b.mov.fecha || '').localeCompare(String(a.mov.fecha || '')));

  // ── KPIs F2 — rúcula y lechuga desglosada en Crespa/Roble (cada una con su propia
  // última semana con datos, no una sola pareja compartida) ──
  function varPctSem(a:number,b:number){if(!b||!a)return null;return Math.round(((a-b)/b)*100);}
  function ultimoYAnterior(campo: 'rucula'|'lechugaCrespaF2'|'lechugaRobleF2') {
    const conDato = ciclosSemanas.filter((s:any) => s[campo] > 0);
    return { ult: conDato.slice(-1)[0], ant: conDato.slice(-2,-1)[0] };
  }
  const { ult: ultSemRucula, ant: antSemRucula } = ultimoYAnterior('rucula');
  const { ult: ultSemCrespa, ant: antSemCrespa } = ultimoYAnterior('lechugaCrespaF2');
  const { ult: ultSemRoble, ant: antSemRoble } = ultimoYAnterior('lechugaRobleF2');
  // Respaldo cuando no hay comparación semana a semana (0 cosechas esa semana puntual —
  // muy común en lechuga, que tiene un ciclo mucho más largo que rúcula): comparar contra
  // el promedio del mes pasado en vez de dejar el indicador sin ningún %.
  const cicloMesPasado = cicloMesPromedio(lotes, movimientos, mesPasadoRef);

  const hoyStr = new Date().toLocaleDateString('es-AR', { weekday:'long', day:'numeric', month:'long' });
  // Recordatorio de stock físico en cámara (paquetes) — después del mediodía, y solo si
  // hace 3 días o más que no se hace. Antes salía TODOS los días aunque el conteo se
  // hubiera hecho esa misma mañana, y un aviso que aparece siempre deja de leerse.
  // La hora se calcula en huso de Argentina explícitamente (no new Date().getHours(), que
  // en el server corre en UTC y dispararía 3 horas antes de tiempo).
  const horaArg = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Argentina/Buenos_Aires', hour: 'numeric', hour12: false }).format(new Date()));
  const DIAS_SIN_STOCK_PARA_AVISAR = 3;
  // Último conteo de CUALQUIER cultivo: el stock se hace de todos juntos, así que alcanza
  // con el registro más reciente de la hoja para saber hace cuánto no se cuenta.
  const ultimoStockStr = registrosCamara
    .map(r => String(r.fecha || '').split(/[T ]/)[0])
    .filter(f => /^\d{4}-\d{2}-\d{2}$/.test(f))
    .sort()
    .pop() || null;
  const diasSinStock = ultimoStockStr
    ? Math.max(0, Math.round((new Date(fmtISODate(hoy) + 'T12:00:00').getTime() - new Date(ultimoStockStr + 'T12:00:00').getTime()) / 86400000))
    : null; // null = nunca se hizo un conteo
  const esDiaStockCamara = horaArg >= 12 && (diasSinStock === null || diasSinStock >= DIAS_SIN_STOCK_PARA_AVISAR);

  // Recordatorio de kilometraje del Partner — se pide los jueves, y queda pendiente
  // (se sigue mostrando) todos los días de la semana hasta que se cargue una lectura.
  // Pendiente de cargar, y además día de avisar (jueves o viernes): son dos cosas
  // distintas. La carga está siempre disponible; el banner grande solo esos dos días.
  // El día que toca, o cualquier día si ya pasaron más de dos semanas sin cargar (ver
  // lib/kilometraje.ts). La regla vive allá para que no haya una versión por pantalla.
  const faltaKm = hayQueAvisarKm(registrosKm, VEHICULO_PARTNER, hoy);
  // Viernes o sabado. Fuera de esos dos dias el recordatorio no se dibuja: la linea chica
  // que salia todos los dias era ruido con forma de informacion, arriba de todo el panel.
  const diaDeAvisoKm = esDiaDeAvisoKm(hoy);
  const diasSinKm = diasSinCargarKm(registrosKm, VEHICULO_PARTNER, hoy);
  const ultimaLecturaKm = ultimaLectura(registrosKm, VEHICULO_PARTNER);

  return (
    <>
      <Header user={user} current="panel" />
      <div className="container">
        <div style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start', flexWrap:'wrap', gap:'10px' }}>
          <div>
            <h1 className="page-title">Panel de control</h1>
            <p className="page-subtitle">{hoyStr.charAt(0).toUpperCase()+hoyStr.slice(1)} · Bienvenido, {user.nombre}</p>
          </div>
          {/* Arriba de todo, a pedido explícito: son las cargas que se hacen todos los días,
              y bajar el Panel entero (o buscar la sección en el menú) cada vez era el paso
              de más. Van juntas porque todas son "cargar algo", no mirar algo. */}
          <div style={{ display:'flex', gap:'7px', flexWrap:'wrap' }}>
            <Link href="/cultivos/nuevo" className="btn" style={{ whiteSpace:'nowrap' }}>+ Nuevo lote</Link>
            {/* Gasto y cobranza son plata: solo admin. Un usuario básico entra al Panel igual
                que todos, y un botón que lo manda a una pantalla que lo rebota no es un
                atajo, es una puerta cerrada con cartel. */}
            {user.rol === 'admin' && (
              <>
                <Link href="/gastos" className="btn" style={{ whiteSpace:'nowrap', background:'#92400e' }}>+ Nuevo gasto</Link>
                <Link href="/cobranzas" className="btn" style={{ whiteSpace:'nowrap', background:'#1d4ed8' }}>+ Nueva cobranza</Link>
                {/* La cuarta carga diaria. Estaba a dos clicks por el menú, siendo la que
                    más veces por día se hace. */}
                <Link href="/ventas" className="btn" style={{ whiteSpace:'nowrap', background:'#166534' }}>+ Nueva venta</Link>
              </>
            )}
          </div>
        </div>

        <BuscadorLote baseUrl="/cultivos" />

        {/* Preguntas en castellano sobre los datos de la app. Va plegado: abierto de entrada
            competiria con el trabajo del dia, que es lo que el panel tiene que mostrar
            primero. Lo que contesta sale de las mismas funciones que calculan las pantallas
            (ver lib/asistente/herramientas.ts), y el rol decide que puede consultar. */}
        <AsistenteChat esAdmin={user.rol === 'admin'} nombre={user.nombre} />

        {user.rol === 'admin' && <TardanzasHoyBanner />}

        {esDiaStockCamara && (
          <div style={{ background:'#fef3c7', border:'2px solid #f59e0b', borderRadius:'10px', padding:'16px 18px', marginBottom:'14px', display:'flex', alignItems:'center', gap:'14px', flexWrap:'wrap' }}>
            <span style={{ fontSize:'28px', lineHeight:1 }}>📦</span>
            <div style={{ flex:1, minWidth:'260px' }}>
              <p style={{ margin:'0 0 4px', fontSize:'15px', fontWeight:800, color:'#92400e' }}>
                Recordá hacer el stock de paquetes en cámara
                {diasSinStock === null
                  ? ' — nunca se hizo un conteo'
                  : ` — hace ${diasSinStock} día${diasSinStock === 1 ? '' : 's'} que no se hace`}
              </p>
              <p style={{ margin:0, fontSize:'12.5px', color:'#78350f' }}>
                Hacelo <strong>una vez que ya se cargaron las cosechas/ventas del día</strong> — nunca a la mitad, porque el conteo queda comparado contra un stock esperado a medio actualizar.
              </p>
            </div>
            <a href="#stock-camara" className="btn secondary" style={{ fontSize:'12px', whiteSpace:'nowrap' }}>Ir a Stock en cámara ↓</a>
          </div>
        )}

        <KilometrajeReminder
          ultimoKm={ultimaLecturaKm ? Number(ultimaLecturaKm.km_acumulado) : null}
          ultimaFecha={ultimaLecturaKm ? ultimaLecturaKm.fecha : null}
          ultimoIdKm={ultimaLecturaKm ? String(ultimaLecturaKm.id_km) : null}
          faltaCargar={faltaKm}
          diasSinCargar={diasSinKm}
          umbralAtraso={DIAS_ATRASO_INSISTENTE}
          esDiaDeAviso={diaDeAvisoKm}
        />

        {/* ══ TAREAS DE HOY ══ */}
        <div style={{ background:'linear-gradient(135deg,#eff6ff,#f0fdf4)', border:'1px solid #bfdbfe', borderRadius:'10px', padding:'14px', marginBottom:'14px' }}>
            <div style={{ display:'flex', justifyContent:'space-between', alignItems:'baseline', marginBottom:'8px', flexWrap:'wrap', gap:'4px' }}>
              <p style={{ margin:0, fontSize:'14px', fontWeight:800 }}>📋 Tareas de hoy</p>
              <Link href="/planificacion" style={{ fontSize:'11px', color:'#6b7280', textDecoration:'none' }}>Planificación →</Link>
            </div>
            <div style={{ background:'white', borderRadius:'7px', padding:'10px 12px', border:'1px solid #e5e7eb', marginBottom:'10px' }}>
                <p style={{ margin:'0 0 8px', fontSize:'13px', fontWeight:700 }}>⚠️ Alertas</p>
                {alertas.length === 0 ? (
                  <p style={{ margin:0, color:'#059669', fontSize:'12px', fontWeight:600 }}>✓ Sin alertas activas</p>
                ) : (
                  <div style={{ display:'flex', flexDirection:'column', gap:'6px', maxHeight:'180px', overflowY:'auto' }}>
                    {alertas.map((a,i) => (
                      <div key={i} style={{ fontSize:'11px', padding:'5px 8px', borderRadius:'5px', background:a.tipo==='error'?'#fef2f2':a.tipo==='warn'?'#fffbeb':'#eff6ff', color:a.tipo==='error'?'#dc2626':a.tipo==='warn'?'#92400e':'#1d4ed8', display:'flex', alignItems:'center', gap:'5px' }}>
                        {a.tipo==='error'?'🔴':a.tipo==='warn'?'🟡':'🔵'}
                        {a.lote ? (
                          <Link href={`/cultivos/${encodeURIComponent(a.lote)}`} style={{ textDecoration:'none', color:'inherit', fontWeight:600 }}>{a.msg}</Link>
                        ) : a.href ? (
                          <Link href={a.href} style={{ textDecoration:'none', color:'inherit', fontWeight:600 }}>{a.msg}</Link>
                        ) : a.msg}
                        {(a as any).clave && (
                          <span style={{ marginLeft:'auto' }}>
                            <DescartarAlerta clave={(a as any).clave} anio={hoy.getFullYear()} mes={hoy.getMonth() + 1} color="inherit" />
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                <div style={{ marginTop:'10px', paddingTop:'8px', borderTop:'1px solid #f3f4f6', fontSize:'11px', color:'#6b7280' }}>
                  Ocup. global (F2): <strong>{ocGlobal}%</strong>
                  {tubosMesadas.map((n:any) => { const f2=(n.mesadas||[]).filter((m:any)=>m.sector_fase!=='fase_1'); const tot=f2.reduce((s:number,m:any)=>s+m.tubos_totales,0); const ocu=f2.reduce((s:number,m:any)=>s+m.tubos_ocupados,0); const pct=tot>0?Math.round(ocu/tot*100):0; return <span key={n.nave}> · N{n.nave}: <strong>{pct}%</strong></span>; })}
                </div>
            </div>
            {/* Protocolo de aplicaciones — las tareas fijas de la temporada, con su
                formulario de registro al lado: el operario las ve donde ya mira todos los
                días, no en una pantalla aparte a la que habría que acordarse de entrar. */}
            {(tareasProtocoloHoy.length > 0 || protocoloVencidas.length > 0) && (
              <div style={{ background:'white', borderRadius:'7px', padding:'10px 12px', border:'1px solid #e5e7eb', marginBottom:'10px' }}>
                <div style={{ display:'flex', justifyContent:'space-between', alignItems:'baseline', flexWrap:'wrap', gap:'4px', marginBottom:'8px' }}>
                  <p style={{ margin:0, fontSize:'13px', fontWeight:700 }}>🧪 Protocolo de aplicaciones</p>
                  <Link href="/protocolo" style={{ fontSize:'11px', color:'#6b7280', textDecoration:'none' }}>Ver protocolo y cumplimiento →</Link>
                </div>
                <TareasProtocolo
                  tareas={tareasProtocoloHoy}
                  vencidas={protocoloVencidas}
                  esAdmin={user.rol === 'admin'}
                  nombreUsuario={user.nombre}
                />
              </div>
            )}
            {siembraHoy && (
              <div style={{ background:'white', borderRadius:'7px', padding:'10px 12px', border:'1px solid #e5e7eb', marginBottom:'10px' }}>
                <p style={{ margin:'0 0 8px', fontSize:'13px', fontWeight:700 }}>🌱 Sembrar hoy</p>
                <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit,minmax(140px,1fr))', gap:'10px' }}>
                  <div style={{ background:'#fffbeb', border:'1px solid #fde68a', borderRadius:'7px', padding:'8px 12px', textAlign:'center' }}>
                    <p style={{ margin:0, fontSize:'26px', fontWeight:900, color:'#ca8a04', lineHeight:1 }}>{siembraHoy.rucPl}</p>
                    <p style={{ margin:'2px 0 0', fontSize:'10px', color:'#92400e', fontWeight:600, textTransform:'uppercase' }}>planchas rúcula</p>
                  </div>
                  <div style={{ background:'#f0fdf4', border:'1px solid #bbf7d0', borderRadius:'7px', padding:'8px 12px', textAlign:'center' }}>
                    <p style={{ margin:0, fontSize:'26px', fontWeight:900, color:'#4d7c0f', lineHeight:1 }}>{siembraHoy.lecPl}</p>
                    <p style={{ margin:'2px 0 0', fontSize:'10px', color:'#166534', fontWeight:600, textTransform:'uppercase' }}>planchas lechuga</p>
                  </div>
                  <div style={{ background:'#f0fdf4', border:'1px solid #bbf7d0', borderRadius:'7px', padding:'8px 12px', textAlign:'center' }}>
                    <p style={{ margin:0, fontSize:'26px', fontWeight:900, color:'#15803d', lineHeight:1 }}>{siembraHoy.albPl}</p>
                    <p style={{ margin:'2px 0 0', fontSize:'10px', color:'#166534', fontWeight:600, textTransform:'uppercase' }}>planchas albahaca</p>
                  </div>
                </div>
                <p style={{ margin:'8px 0 0', fontSize:'11px', color:'#6b7280', lineHeight:1.45 }}>
                  Incluye un <strong>{Math.round(MARGEN_SIEMBRA * 100)}% de margen</strong> por plantines que no sirven.
                  Lo justo para llenar los perfiles son {siembraHoy.rucBase} de rúcula y {siembraHoy.lecBase} de lechuga;
                  los de más son repuesto y no cambian los trasplantes ni la cosecha.
                </p>
              </div>
            )}
            {tareasHoy.length > 0 && (
              <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit,minmax(260px,1fr))', gap:'7px', marginBottom: (gruposTrasplante.length > 0 || gruposCosecha.length > 0) ? '10px' : 0 }}>
                {tareasHoy.map((t,i) => {
                  const contenido = (<><span style={{ fontSize:'14px' }}>{t.icon}</span><span style={{ color:'#374151' }}>{t.txt}</span></>);
                  const estilo: React.CSSProperties = { display:'flex', gap:'8px', alignItems:'flex-start', fontSize:'12.5px', lineHeight:1.4, background:'white', borderRadius:'7px', padding:'7px 10px', border:'1px solid #e5e7eb' };
                  return t.href
                    ? <Link key={i} href={t.href} style={{ ...estilo, textDecoration:'none' }}>{contenido}</Link>
                    : <div key={i} style={estilo}>{contenido}</div>;
                })}
              </div>
            )}
            {(gruposCosecha.length > 0 || gruposTrasplante.length > 0 || (user.rol === 'admin' && cosechasConAlerta.length > 0)) && (
              <div style={{ background:'white', borderRadius:'7px', padding:'10px 12px', border:'1px solid #e5e7eb', display:'flex', flexDirection:'column', gap:'14px' }}>
                {gruposCosecha.length > 0 && <GruposLotes grupos={gruposCosecha} icono="🌾" etiqueta="Cosechar" />}
                {user.rol === 'admin' && cosechasConAlerta.length > 0 && (
                  <div>
                    <p style={{ margin:'0 0 8px', fontSize:'13px', fontWeight:700, display:'flex', alignItems:'center', gap:'6px' }}>⚠️ Desvíos y calidad de cosecha <span style={{ fontWeight:400, fontSize:'11px', color:'#9ca3af' }}>({DIAS_ALERTA_COSECHA} días)</span></p>
                    <div style={{ display:'flex', flexDirection:'column', gap:'6px', maxHeight:'220px', overflowY:'auto' }}>
                      {cosechasConAlerta.map(({ mov: m, motivo }) => {
                        const esRoja = motivo === 'descarte' || m.nivel_alerta === 'rojo';
                        const esRev = m.alerta_revisada === 'SI';
                        const descartePct = Number(m.plantas_estimadas) > 0 ? Math.round((Number(m.descarte_calculado) / Number(m.plantas_estimadas)) * 100) : 0;
                        const badgeTxt = motivo === 'descarte' ? `${descartePct}% desc.`
                          : motivo === 'densidad' ? `${Number(m.plantas_por_unidad_real)||0} pl/paq`
                          : `+${Math.round(Number(m.desvio_porcentaje) || 0)}%`;
                        const detalleTxt = motivo === 'descarte' ? `descarte del ${descartePct}% (>10%)`
                          : motivo === 'densidad' ? `rúcula con más de 3 plantas/paquete`
                          : `${Number(m.descarte_calculado)||0} s/id`;
                        return (
                          <div key={m.id_movimiento} style={{ display:'flex', alignItems:'center', gap:'8px', padding:'6px 8px', borderRadius:'6px', background: esRev ? '#f9fafb' : esRoja ? '#fef2f2' : '#fffbeb', opacity: esRev ? 0.7 : 1 }}>
                            <span style={{ background: esRev ? '#e5e7eb' : esRoja ? '#dc2626' : '#d97706', color: esRev ? '#6b7280' : 'white', padding:'1px 7px', borderRadius:'8px', fontSize:'10px', fontWeight:700, flexShrink:0 }}>
                              {badgeTxt}
                            </span>
                            <Link href={`/cultivos/${encodeURIComponent(String(m.id_lote||''))}`} style={{ textDecoration:'none', fontFamily:'monospace', fontWeight:700, fontSize:'11px', color:'#111827' }}>
                              {m.id_lote}
                            </Link>
                            <span style={{ fontSize:'11px', color:'#6b7280', flex:1 }}>
                              {fmtFecha(String(m.fecha||''))} · {Number(m.unidades_cosechadas)||0}u · {detalleTxt}
                              {esRev && <span style={{ color:'#059669', marginLeft:'6px' }}>✓ Revisada</span>}
                            </span>
                            {!esRev && <Link href={`/cultivos/${encodeURIComponent(String(m.id_lote||''))}`} className="btn secondary small" style={{ flexShrink:0 }}>Revisar</Link>}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
                {gruposTrasplante.length > 0 && <GruposLotes grupos={gruposTrasplante} icono="🔄" etiqueta="Trasplantar" />}
              </div>
            )}
        </div>

        {/* ══ FILA 1: INDICADORES, banda a todo el ancho ══
            Antes iban en una columna al lado del gráfico de ventas: la columna de
            indicadores quedaba el doble de alta que el gráfico y dejaba un hueco blanco
            enorme abajo a la izquierda. A todo el ancho entran las 5 tarjetas en una fila
            pareja, y los dos gráficos (que sí tienen alturas parecidas) quedan juntos abajo. */}
        <div style={{ marginBottom:'14px' }}>
            {/* minmax(185px): con 230px entraban 4 tarjetas por fila y la quinta quedaba
                sola abajo, con tres huecos al lado (la banda medía 595px de alto). Con
                185px las 5 entran en una sola fila y quedan todas de la misma altura. */}
            <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit,minmax(185px,1fr))', gap:'10px' }}>
              <GrupoIndicadores titulo="Ventas" icono="💰" color="#059669" items={[
                { label: 'Total mes al día', valor: `${resumenMesPanel.unidadesMes.toLocaleString('es-AR')} u`,
                  pct: pctVs(resumenMesPanel.unidadesMes, ventaEsperadaAlDia), mejorSiSube: true },
                { label: 'Total mes proyectada', valor: `${resumenMesPanel.proyeccionMes.toLocaleString('es-AR')} u`,
                  pct: pctVs(resumenMesPanel.proyeccionMes, resumenMesPasadoCompleto.unidadesMes), mejorSiSube: true },
                { label: 'Precio promedio', valor: `$${Math.round(resumenMesPanel.precioPromedioMes).toLocaleString('es-AR')}`,
                  pct: pctVs(resumenMesPanel.precioPromedioMes, resumenMesPasadoCompleto.precioPromedioMes), mejorSiSube: true },
              ]} />
              <GrupoIndicadores titulo="Ciclos" icono="🔄" color="#2563eb" items={[
                { label: 'Rúcula', valor: ultSemRucula?.rucula ? `${ultSemRucula.rucula}d` : '—',
                  pct: varPctSem(ultSemRucula?.rucula, antSemRucula?.rucula) ?? varPctSem(ultSemRucula?.rucula, cicloMesPasado.rucula), mejorSiSube: false },
                { label: 'Lechuga crespa', valor: ultSemCrespa?.lechugaCrespaF2 ? `${ultSemCrespa.lechugaCrespaF2}d` : '—',
                  pct: varPctSem(ultSemCrespa?.lechugaCrespaF2, antSemCrespa?.lechugaCrespaF2) ?? varPctSem(ultSemCrespa?.lechugaCrespaF2, cicloMesPasado.lechugaCrespa), mejorSiSube: false },
                { label: 'Lechuga hoja de roble', valor: ultSemRoble?.lechugaRobleF2 ? `${ultSemRoble.lechugaRobleF2}d` : '—',
                  pct: varPctSem(ultSemRoble?.lechugaRobleF2, antSemRoble?.lechugaRobleF2) ?? varPctSem(ultSemRoble?.lechugaRobleF2, cicloMesPasado.lechugaRoble), mejorSiSube: false },
              ]} />
              <GrupoIndicadores titulo="Pesos" icono="⚖️" color="#d97706" items={[
                { label: 'Rúcula (paq)', valor: pesoMesPanel.rucula > 0 ? `${pesoMesPanel.rucula}g` : '—',
                  pct: pctVs(pesoMesPanel.rucula, pesoMesPasadoPanel.rucula), mejorSiSube: true },
                { label: 'Lechuga crespa (paq)', valor: pesoMesPanel.lechugaCrespa > 0 ? `${pesoMesPanel.lechugaCrespa}g` : '—',
                  pct: pctVs(pesoMesPanel.lechugaCrespa, pesoMesPasadoPanel.lechugaCrespa), mejorSiSube: true },
                { label: 'Lechuga hoja de roble (paq)', valor: pesoMesPanel.lechugaRoble > 0 ? `${pesoMesPanel.lechugaRoble}g` : '—',
                  pct: pctVs(pesoMesPanel.lechugaRoble, pesoMesPasadoPanel.lechugaRoble), mejorSiSube: true },
              ]} />
              <GrupoIndicadores titulo="Ocupación" icono="🏠" color="#7c3aed" link={{ href: '/ocupacion', texto: 'Ver por mesada →' }} items={[
                { label: 'Nave 1', valor: `${ocupNaves.find((n:any)=>n.nave===1)?.pct ?? 0}%`, pct: null, mejorSiSube: true },
                { label: 'Nave 2', valor: `${ocupNaves.find((n:any)=>n.nave===2)?.pct ?? 0}%`, pct: null, mejorSiSube: true },
              ]} />
              {user.rol === 'admin' && (
                <GrupoIndicadores titulo="Producción" icono="📊" color="#0f766e" items={[
                  ...(productividad.actual !== null ? [{
                    label: 'Productividad (paq/hs hombre)', valor: `${productividad.actual.toLocaleString('es-AR')} paq/h`,
                    pct: productividad.pasado !== null ? pctVs(productividad.actual, productividad.pasado) : null, mejorSiSube: true,
                  }] : []),
                  ...(descarteMes.actual !== null ? [{
                    label: 'Descartes (mes)', valor: `${descarteMes.actual.toLocaleString('es-AR')} pl`,
                    pct: descarteMes.pasado !== null ? pctVs(descarteMes.actual, descarteMes.pasado) : null, mejorSiSube: false,
                    detalle: descarteMes.porFase
                      ? `Plantín→F1 ${descarteMes.porFase.plantinF1.toLocaleString('es-AR')} · F1→F2 ${descarteMes.porFase.f1F2.toLocaleString('es-AR')} · F2→Cosecha ${descarteMes.porFase.f2Cosecha.toLocaleString('es-AR')}`
                      : undefined,
                  }] : []),
                  ...(plantasPorKm.actual !== null ? [{
                    label: 'Plantas cosechadas / km', valor: `${plantasPorKm.actual.toLocaleString('es-AR')} pl/km`,
                    pct: plantasPorKm.pasado !== null ? pctVs(plantasPorKm.actual, plantasPorKm.pasado) : null, mejorSiSube: true,
                  }] : []),
                  ...(germinacionMes.actual !== null ? [{
                    label: 'Germinación (proxy)', valor: `${germinacionMes.actual}%`,
                    pct: germinacionMes.pasado !== null ? pctVs(germinacionMes.actual, germinacionMes.pasado) : null, mejorSiSube: true,
                    detalle: '% que llega vivo al primer trasplante — mezcla no-germinó + pérdida temprana en plantinera',
                  }] : []),
                  ...(supervivenciaMes.actual !== null ? [{
                    label: 'Supervivencia post-trasplante', valor: `${supervivenciaMes.actual}%`,
                    pct: supervivenciaMes.pasado !== null ? pctVs(supervivenciaMes.actual, supervivenciaMes.pasado) : null, mejorSiSube: true,
                    detalle: '% que entra a F1 y llega vivo a cosecha (F1→F2 + F2→Cosecha)',
                  }] : []),
                ]} />
              )}
            </div>
            <p style={{ margin:'8px 0 0', fontSize:'10px', color:'#9ca3af' }}>% vs. mes pasado (ocupación: sin histórico para comparar · descartes y producción: hasta hoy vs. hasta el mismo día del mes pasado)</p>
        </div>

        {/* ══ FILA 2: LOS DOS GRÁFICOS, uno al lado del otro ══
            Sin alignItems:'start' a propósito: las dos tarjetas se estiran a la misma
            altura (grid stretch) y la fila queda derecha en vez de escalonada. */}
        {/* El número de ensaladas del mes, arriba de los gráficos: es un indicador que se
            mira para empujar, no para analizar, así que va en grande y sin serie. La
            evolución completa está en Ventas. */}
        <div style={{ marginBottom: '14px' }}>
          <EnsaladasMes datos={ensaladasPanel} tipos={tiposEnsalada} compacto />
        </div>

        <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit,minmax(320px,1fr))', gap:'12px', marginBottom:'14px' }}>
            <GraficoVentaPorArticulo datos={evolArticuloPanel} />
            <div className="card" style={{ margin:0 }}>
              <p className="card-title">Ciclos en mesadas — 8 semanas</p>
              <p className="card-sub">Días promedio F2 por semana · sin plantinera</p>
              <GraficoCiclosSemanas datos={ciclosSemanas} />
              {(() => {
                const semanaActual = ciclosSemanas[ciclosSemanas.length - 1];
                // Cada serie usa su propia "última semana con cosecha" (no una compartida) —
                // el % solo se muestra si esa última cosecha fue justo esta semana; si es de
                // una semana más vieja, se avisa en vez de mostrar un % que compararía dos
                // semanas salteadas entre sí.
                const crespaPct = ultSemCrespa === semanaActual ? (varPctSem(ultSemCrespa?.lechugaCrespaF2, antSemCrespa?.lechugaCrespaF2) ?? varPctSem(ultSemCrespa?.lechugaCrespaF2, cicloMesPasado.lechugaCrespa)) : null;
                const roblePct = ultSemRoble === semanaActual ? (varPctSem(ultSemRoble?.lechugaRobleF2, antSemRoble?.lechugaRobleF2) ?? varPctSem(ultSemRoble?.lechugaRobleF2, cicloMesPasado.lechugaRoble)) : null;
                const ruculaPct = ultSemRucula === semanaActual ? (varPctSem(ultSemRucula?.rucula, antSemRucula?.rucula) ?? varPctSem(ultSemRucula?.rucula, cicloMesPasado.rucula)) : null;
                const badges = [
                  { key: 'crespa', label: 'Lechuga Crespa F2', val: ultSemCrespa?.lechugaCrespaF2 ?? 0, pct: crespaPct, bg: '#f7fee7', color: '#4d7c0f' },
                  { key: 'roble', label: 'Lechuga Roble F2', val: ultSemRoble?.lechugaRobleF2 ?? 0, pct: roblePct, bg: '#f0fdf4', color: '#166534' },
                  { key: 'rucula', label: 'Rúcula F2', val: ultSemRucula?.rucula ?? 0, pct: ruculaPct, bg: '#ecfdf5', color: '#065f46' },
                ].filter(b => b.val > 0);
                if (!badges.length) return null;
                return (
                  <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit,minmax(130px,1fr))', gap:'8px', marginTop:'10px', paddingTop:'10px', borderTop:'1px solid #f3f4f6' }}>
                    {badges.map(b => (
                      <div key={b.key} style={{ textAlign:'center', padding:'8px', background:b.bg, borderRadius:'7px' }}>
                        <p style={{ margin:'0 0 1px', fontSize:'10px', color:b.color, fontWeight:700 }}>{b.label}</p>
                        <p style={{ margin:'0 0 1px', fontSize:'22px', fontWeight:800, color:'#14532d' }}>{b.val}d</p>
                        {b.pct !== null ? (
                          <p style={{ margin:0, fontSize:'10px', fontWeight:600, color:b.pct<=0?'#059669':'#dc2626' }}>
                            {b.pct<=0?'↓':'↑'} {Math.abs(b.pct)}%
                          </p>
                        ) : (
                          <p style={{ margin:0, fontSize:'10px', color:'#9ca3af' }}>sin cosecha esta sem.</p>
                        )}
                      </div>
                    ))}
                  </div>
                );
              })()}
            </div>

        </div>

        {/* ══ FILA 3: STOCK EN CÁMARA, banda a todo el ancho ══
            A todo el ancho los 4 cultivos entran en una sola fila y queda una banda baja y
            pareja, en vez de la columna alta y angosta de antes. El detalle completo
            (diferencia acumulada del mes, formulario largo) sigue en /stocks. */}
        <div id="stock-camara" style={{ marginBottom:'14px' }}>
          <AjusteStockCard
            compact
            rucula={{ actual: camaraRucula.stockActual, ajusteMes: ajusteMesRucula.acumulado , cajones: camaraRucula.cajones}}
            lechugaCrespa={{ actual: camaraLechugaCrespa.stockActual, ajusteMes: ajusteMesLechugaCrespa.acumulado , cajones: camaraLechugaCrespa.cajones}}
            lechugaRoble={{ actual: camaraLechugaRoble.stockActual, ajusteMes: ajusteMesLechugaRoble.acumulado , cajones: camaraLechugaRoble.cajones}}
            albahaca={{ actual: camaraAlbahaca.stockActual, ajusteMes: ajusteMesAlbahaca.acumulado , cajones: camaraAlbahaca.cajones}}
            ventasHoyYaDescontadas={ventasDeHoyYaDescontadas()}
          />
        </div>

        {/* ══ FILA 4: PROYECCIÓN DE COSECHA — gráfico angosto + datos al lado
            (antes ocupaba todo el ancho, quedaba enorme) ══ */}
        <div style={{ background:'white', border:'1px solid #e5e7eb', borderRadius:'10px', padding:'14px', marginBottom:'14px' }}>
          <p style={{ margin:'0 0 3px', fontSize:'11px', color:'#6b7280', textTransform:'uppercase', letterSpacing:'0.3px' }}>Proyección de cosecha — cada 10 días</p>
          <p style={{ margin:'0 0 10px', fontSize:'10px', color:'#9ca3af' }}>Paquetes esperados por período de 10 días · rúcula vs. lechuga — agrupado así (no semana a semana) porque las siembras van en tandas y una semana sola puede variar mucho de la siguiente</p>
          <div style={{ display:'grid', gridTemplateColumns:'minmax(280px,420px) 1fr', gap:'20px', alignItems:'start' }}>
            <GraficoDistribucionMesadas datos={proyeccionCosecha} />
            <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit,minmax(160px,1fr))', gap:'16px' }}>
              <div>
                <p style={{ margin:'0 0 6px', fontSize:'10px', color:'#9ca3af', fontWeight:700, textTransform:'uppercase' }}>Por período (10 días)</p>
                <table style={{ fontSize:'11px', width:'100%', borderCollapse:'collapse' }}>
                  <thead><tr style={{ color:'#9ca3af' }}>
                    <th style={{ textAlign:'left', padding:'2px 4px', fontWeight:600 }}>Período</th>
                    <th style={{ textAlign:'right', padding:'2px 4px', fontWeight:600, color:'#134e4a' }}>Rúc.</th>
                    <th style={{ textAlign:'right', padding:'2px 4px', fontWeight:600, color:'#84cc16' }}>Lech.</th>
                    <th style={{ textAlign:'right', padding:'2px 4px', fontWeight:600, color:'#15803d' }}>Alb.</th>
                  </tr></thead>
                  <tbody>
                    {proyeccionCosecha.map((d: any, i: number) => (
                      <tr key={d.semana} style={{ borderTop:'1px solid #f3f4f6', fontWeight:i===0?700:400, color:i===0?'#111827':'#374151' }}>
                        <td style={{ padding:'3px 4px' }}>{d.label}</td>
                        <td style={{ textAlign:'right', padding:'3px 4px' }}>{d.rucula > 0 ? d.rucula.toLocaleString('es-AR') : '—'}</td>
                        <td style={{ textAlign:'right', padding:'3px 4px' }}>{d.lechuga > 0 ? d.lechuga.toLocaleString('es-AR') : '—'}</td>
                        <td style={{ textAlign:'right', padding:'3px 4px' }}>{d.albahaca > 0 ? d.albahaca.toLocaleString('es-AR') : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div>
                <p style={{ margin:'0 0 6px', fontSize:'10px', color:'#9ca3af', fontWeight:700, textTransform:'uppercase' }}>Total acumulado por mes</p>
                <table style={{ fontSize:'11px', width:'100%', borderCollapse:'collapse' }}>
                  <thead><tr style={{ color:'#9ca3af' }}>
                    <th style={{ textAlign:'left', padding:'2px 4px', fontWeight:600 }}>Mes</th>
                    <th style={{ textAlign:'right', padding:'2px 4px', fontWeight:600, color:'#134e4a' }}>Rúc.</th>
                    <th style={{ textAlign:'right', padding:'2px 4px', fontWeight:600, color:'#84cc16' }}>Lech.</th>
                    <th style={{ textAlign:'right', padding:'2px 4px', fontWeight:600, color:'#15803d' }}>Alb.</th>
                  </tr></thead>
                  <tbody>
                    {proyeccionPorMes(proyeccionCosecha).map((m) => (
                      <tr key={m.label} style={{ borderTop:'1px solid #f3f4f6' }}>
                        <td style={{ padding:'3px 4px', fontWeight:600 }}>{m.label}</td>
                        <td style={{ textAlign:'right', padding:'3px 4px' }}>{Math.round(m.rucula).toLocaleString('es-AR')}</td>
                        <td style={{ textAlign:'right', padding:'3px 4px' }}>{Math.round(m.lechuga).toLocaleString('es-AR')}</td>
                        <td style={{ textAlign:'right', padding:'3px 4px' }}>{Math.round(m.albahaca).toLocaleString('es-AR')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>

      </div>
    </>
  );
}
