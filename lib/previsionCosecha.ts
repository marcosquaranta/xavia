import type { Lote, VentaDia } from './types';
import { cicloRealPorVariedad, f2RealPorVariedad } from './estadisticas';
import { gramajeDeRango } from './estadisticasVentas';
import { unidadesVendidasDe, type CultivoProy } from './proyeccionStock';

// ── Previsión de cosecha: qué sale, cuándo, y contra qué se vende ─────────────────────
//
// El problema que resuelve, en palabras de Marcos (15-dic-2026): "estamos teniendo muchos
// problemas por falta de previsión de cosecha vs venta... o sea no sabemos cuánto vamos a
// cosechar". Lo que termina pasando es que se compra afuera lo que había en la nave tres
// días antes, o se tira lo que sobró.
//
// Lo que se midió sobre 320 cosechas reales de los últimos seis meses:
//
//   · EL CUÁNTO ES PREDECIBLE. El rendimiento se repite lote tras lote: 0,97 unidades por
//     planta estimada en lechuga, 1 paquete cada 3 plantas en rúcula.
//   · EL CUÁNDO NO. Estimando la fecha como "F2 + la mediana de días en F2", el error medio
//     es de 5,5 días en lechuga (solo 38% de los lotes cae dentro de ±3) y 3,0 en rúcula.
//
// Cinco días no cambian la semana, pero SÍ cambian el bloque. Por eso la previsión es
// asistida: la app pone la cantidad —que es lo que sabe medir— y una persona que miró las
// naves pone la fecha, que es lo que la app no sabe. Marcos, 16-dic-2026: "cuando Marcelo
// confirme, no va a confirmar cantidades, sino más bien lo que podría ir diciendo si los
// distintos lotes ya están listos o si les faltan X días... y que con eso se hace el
// cálculo".
//
// Por eso la respuesta no es una fecha ni una cantidad: es "cuántos días le faltan", que es
// como se mira un lote parado delante de la mesada. Marcelo ve una semana o diez días antes
// cuándo va a salir una cosecha, así que las opciones llegan hasta los 10 días y ahí se
// cortan: más lejos que eso ya no lo sabe nadie, y fingir precisión sería peor que decir
// "falta".

export type CultivoPrev = 'rucula' | 'lechuga' | 'albahaca';

// Las opciones que ve el que confirma. Son días que FALTAN desde el momento en que
// responde, no una fecha: nadie mira una mesada y piensa "esto sale el 23".
// El último no es "no sale": el lote va a salir igual, pero más lejos de lo que se puede
// ver parado en la mesada. Por eso no tiene días —no hay número que inventar— y queda fuera
// de las dos semanas hasta que alguien lo vuelva a mirar más cerca de la fecha.
// (El valor guardado sigue siendo 'no_sale' para no partir el historial de la hoja.)
export type RespuestaPrevision = 'ya' | 'd3' | 'd5' | 'd7' | 'd10' | 'no_sale';
export const OPCIONES_PREVISION: { valor: RespuestaPrevision; label: string; dias: number | null }[] = [
  { valor: 'ya', label: 'Ya', dias: 0 },
  { valor: 'd3', label: '3 días', dias: 3 },
  { valor: 'd5', label: '5 días', dias: 5 },
  { valor: 'd7', label: '7 días', dias: 7 },
  { valor: 'd10', label: '10 días', dias: 10 },
  { valor: 'no_sale', label: 'Más adelante', dias: null },
];
export function diasDeRespuesta(r: string): number | null {
  const o = OPCIONES_PREVISION.find((x) => x.valor === r);
  return o ? o.dias : null;
}

export const HOJA_PREVISION = 'PrevisionCosecha';
// Append-only: cada confirmación es una fila nueva y la última gana. No es por prolijidad
// —es lo único que después permite comparar lo confirmado contra lo que salió de verdad, y
// esa comparación es lo único que hace que la previsión mejore sola. Si cada confirmación
// pisara a la anterior, el historial de aciertos no existiría.
export const HEADERS_PREVISION = [
  'id_prevision', 'fecha_confirmacion', 'id_lote', 'variedad', 'cultivo',
  'plantas', 'fecha_estimada_app', 'respuesta', 'dias_falta',
  'fecha_estimada_confirmada', 'unidades_previstas', 'semana', 'bloque', 'usuario',
];
export interface FilaPrevision {
  id_prevision: string; fecha_confirmacion: string; id_lote: string; variedad: string;
  cultivo: string; plantas: number | ''; fecha_estimada_app: string; respuesta: string;
  dias_falta: number | ''; fecha_estimada_confirmada: string; unidades_previstas: number | '';
  semana: string; bloque: string; usuario: string;
}

// ── Bloques ───────────────────────────────────────────────────────────────────────────
//
// Marcos pidió "los primeros días de la semana (domingo lunes y martes) y el fin de la
// semana (jueves viernes y sábado)". Así planteado el miércoles quedaba afuera de los dos,
// y el miércoles es el día de MÁS unidades de toda la semana (9.864 en los últimos 120
// días, más que el viernes). Un día de esos no puede quedar sin bloque, así que el corte va
// después del miércoles.
//
// El domingo, en cambio, ya es el día sin cosecha: cero lotes en 120 días. Queda dentro del
// bloque 1 igual porque es ahí donde empieza la semana de venta, pero en los hechos el
// bloque 1 es lunes a miércoles.
export type Bloque = 1 | 2;
export function bloqueDe(fechaISO: string): Bloque {
  const dow = new Date(fechaISO + 'T12:00:00').getDay(); // 0 = domingo
  return (dow === 0 || dow === 1 || dow === 2 || dow === 3) ? 1 : 2;
}
export const LABEL_BLOQUE: Record<Bloque, string> = { 1: 'Domingo a miércoles', 2: 'Jueves a sábado' };

const num = (v: any) => { const n = Number(v); return isNaN(n) ? 0 : n; };
const soloFecha = (v: any) => String(v || '').split(/[T ]/)[0];
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const masDias = (f: string, n: number): string => {
  const d = new Date(f + 'T12:00:00'); d.setDate(d.getDate() + n); return iso(d);
};
// El domingo de la semana a la que pertenece una fecha. La semana de venta arranca el
// domingo, no el lunes: es el corte que usan los bloques.
export function domingoDe(fechaISO: string): string {
  const d = new Date(fechaISO + 'T12:00:00');
  d.setDate(d.getDate() - d.getDay());
  return iso(d);
}

export function cultivoDe(variedad: string): CultivoPrev {
  const v = String(variedad || '').toLowerCase();
  if (v.includes('rucula') || v.includes('rúcula')) return 'rucula';
  if (v.includes('albahaca')) return 'albahaca';
  return 'lechuga';
}
export const LABEL_CULTIVO: Record<CultivoPrev, string> = { rucula: 'Rúcula', lechuga: 'Lechuga', albahaca: 'Albahaca' };

// Unidades por planta estimada, MEDIDO sobre las cosechas reales del cultivo. No es el
// `plantas_por_unidad_esperado` de Variedades: ese es lo que se espera, y lo que se espera
// en rúcula (3 plantas por paquete) no es lo que pasó (3,4 de mediana en seis meses).
// La mediana y no el promedio: una cosecha mal cargada no puede mover el rendimiento de
// todas las demás.
const FALLBACK_REND: Record<CultivoPrev, number> = { lechuga: 0.97, rucula: 0.34, albahaca: 0.88 };
export function rendimientoMedido(lotes: Lote[], desdeISO: string): Record<CultivoPrev, number> {
  const acum: Record<CultivoPrev, number[]> = { rucula: [], lechuga: [], albahaca: [] };
  for (const l of lotes) {
    if (String(l.estado) !== 'cosechado') continue;
    if (soloFecha(l.fecha_cosecha) < desdeISO) continue;
    const plantas = num(l.plantas_estimadas_actual);
    const unidades = num(l.unidades_cosechadas);
    if (plantas <= 0 || unidades <= 0) continue;
    acum[cultivoDe(l.variedad)].push(unidades / plantas);
  }
  const out = { ...FALLBACK_REND };
  (Object.keys(acum) as CultivoPrev[]).forEach((c) => {
    const xs = acum[c].sort((a, b) => a - b);
    // Con menos de cinco cosechas la mediana es anécdota, no medición: se usa el fallback.
    if (xs.length >= 5) out[c] = xs[Math.floor(xs.length / 2)];
  });
  return out;
}

export interface LotePrevision {
  id_lote: string; variedad: string; cultivo: CultivoPrev; plantas: number;
  fase: string; ubicacion: string; fechaSiembra: string;
  fechaApp: string;            // lo que calcula la app: F2 + mediana de días en F2
  fecha: string;               // la que vale: la confirmada si hay, si no la de la app
  respuesta: RespuestaPrevision | '';
  confirmadoPor: string; confirmadoEl: string;
  unidades: number;
  atrasado: boolean;           // la fecha de la app ya pasó y nadie lo tocó
  masAdelante: boolean;
}

export interface BloquePrevision {
  bloque: Bloque; desde: string; hasta: string;
  // La cosecha del bloque se abre en dos, y la diferencia entre las dos columnas es la
  // diferencia entre una previsión y una propuesta:
  //  · confirmada   = alguien miró la mesada y dijo cuántos días faltan.
  //  · sinConfirmar = la app lo pone acá por su cuenta, con la mediana de días en F2. El
  //    error medio de esa cuenta es de 5,5 días en lechuga, o sea que estos lotes pueden
  //    terminar en el otro bloque, o en la otra semana.
  // Sumarlos en un solo número sería mezclar lo que sabemos con lo que suponemos.
  confirmada: Record<CultivoPrev, number>;
  sinConfirmar: Record<CultivoPrev, number>;
  cosecha: Record<CultivoPrev, number>;   // la suma de las dos
  venta: Record<CultivoPrev, number>;
  lotes: string[];
}
export interface SemanaPrevision {
  domingo: string; sabado: string; label: string;
  esEstaSemana: boolean;
  bloques: BloquePrevision[];
  // Cuántos de los lotes de la semana ya tienen respuesta. Mientras falte uno, el número de
  // arriba es una propuesta, no una previsión: la pantalla tiene que poder decirlo.
  lotesTotal: number; lotesConfirmados: number;
}
export interface Prevision {
  hoy: string;
  semanas: SemanaPrevision[];
  lotes: LotePrevision[];
  rendimiento: Record<CultivoPrev, number>;
  // El 6% de los lotes que LLEGAN a F2 se pierden enteros ahí (24 de 397 en el histórico).
  // Esa es la banda honesta de la previsión. No el 18% de lotes descartados sobre el total:
  // la enorme mayoría de ésos se muere en plantinera, meses antes, y un lote que ya está en
  // una mesada de F2 no corre ese riesgo.
  bandaPct: number;
}

export const BANDA_PCT = 6;

// ── Qué lotes entran en la previsión ──────────────────────────────────────────────────
//
// Solo los que están en FASE 2, y solo los que según la mediana medida salen dentro de los
// próximos 15 días. Marcos, 16-dic-2026: "no tiene sentido mirar lotes a los que les falta
// tanto tiempo".
//
// Las dos condiciones son la misma: que la pregunta se pueda contestar. Mirando una mesada
// de F2 se ve si la planta está para cortar; un lote en F1 todavía tiene que trasplantarse,
// y nadie —ni la app ni Marcelo— puede decir en qué día de qué semana va a salir. Una fila
// que no se puede contestar no es información de más: es ruido que hace que se deje de mirar
// la pantalla, y entonces tampoco se contestan las que sí importan.
//
// Menos de 11 días, y nada más que eso (Marcos, 16-dic-2026). El número no es arbitrario: es
// exactamente hasta donde llegan los botones. Si la respuesta más lejana que se puede dar es
// "10 días", un lote que la app da para dentro de 14 no tiene respuesta posible, y una fila
// sin respuesta posible es una fila que sobra.
//
// Queda corto contra las dos semanas de arriba —la segunda semana se estira hasta el día 13—
// y está bien que así sea: el final de esa semana todavía no lo puede ver nadie, y mostrarlo
// vacío dice la verdad. Se va llenando solo a medida que los lotes entran en los 10 días.
export const DIAS_HORIZONTE = 10;

// Días que un lote pasa en F1 antes de ir a F2, por cultivo. Solo se usa para los lotes que
// todavía están en F1: la fecha que sale de ahí arrastra dos estimaciones encadenadas y es
// mucho más floja que la que sale de F2. La pantalla lo marca.
const DIAS_F1: Record<CultivoPrev, number> = { lechuga: 24, rucula: 8, albahaca: 10 };

// La fecha que propone la app para un lote, y de dónde salió. Se devuelve como una función
// ya cargada con los promedios de la planilla para no recalcularlos por lote: la usan la
// pantalla y la ruta que confirma, y tienen que dar lo mismo — si la pantalla dijera "sale
// el martes" y lo guardado dijera otra cosa, el historial de aciertos mediría otra cuenta.
export function estimadorFechaApp(lotes: Lote[]): (l: Lote) => { fecha: string; base: 'F2' | 'F1' | '' } {
  const f2Map = f2RealPorVariedad(lotes, 5);
  const ciclos = cicloRealPorVariedad(lotes, [], 5);

  // Días en F2 de la variedad, medidos. Si la variedad todavía no tiene cosechas propias se
  // cae a una fracción del ciclo total, y en última instancia a 33, que es la mediana de
  // lechuga y de rúcula por igual.
  function diasEnF2(variedad: string, c: CultivoPrev): number {
    const real = f2Map.get(variedad);
    if (real && real > 0) return Math.round(real);
    const ciclo = ciclos.get(variedad);
    if (ciclo && ciclo > 0) return Math.max(10, Math.round(ciclo * 0.4));
    return c === 'albahaca' ? 42 : 33;
  }

  return (l: Lote) => {
    const c = cultivoDe(l.variedad);
    const f2 = soloFecha(l.fecha_f2);
    if (f2) return { fecha: masDias(f2, diasEnF2(l.variedad, c)), base: 'F2' };
    const f1 = soloFecha(l.fecha_f1);
    if (f1) return { fecha: masDias(f1, DIAS_F1[c] + diasEnF2(l.variedad, c)), base: 'F1' };
    // Todavía en plantinera: faltan dos trasplantes y más de un mes. Ponerlo en la previsión
    // de la semana que viene sería inventar.
    return { fecha: '', base: '' };
  };
}

export function preverCosecha(
  lotes: Lote[], ventas: VentaDia[], confirmaciones: FilaPrevision[], hoyISO: string,
): Prevision {
  const rendimiento = rendimientoMedido(lotes, masDias(hoyISO, -180));
  const estimar = estimadorFechaApp(lotes);

  // La última respuesta de cada lote. Append-only: la que vale es la de más abajo.
  const ultima = new Map<string, FilaPrevision>();
  for (const f of confirmaciones) {
    const id = String(f.id_lote || '').trim();
    if (id) ultima.set(id, f);
  }

  const activos = lotes.filter((l) => String(l.estado) === 'activo');
  const out: LotePrevision[] = [];
  for (const l of activos) {
    const c = cultivoDe(l.variedad);
    const { fecha: fechaApp, base } = estimar(l);
    // Solo fase 2: ver DIAS_HORIZONTE. En la práctica ningún lote de F1 llega a entrar en
    // estas dos semanas igual —le faltan el trasplante y un mes— así que no se pierde nada
    // de la cuenta; lo que se evita es una fila que nadie puede contestar.
    if (!fechaApp || base !== 'F2') continue;
    if (fechaApp > masDias(hoyISO, DIAS_HORIZONTE)) continue;

    const conf = ultima.get(String(l.id_lote).trim());
    const respuesta = (conf?.respuesta || '') as RespuestaPrevision | '';
    const masAdelante = respuesta === 'no_sale';
    const fechaConf = soloFecha(conf?.fecha_estimada_confirmada);
    const plantas = num(l.plantas_estimadas_actual) || num(l.plantines_iniciales);

    out.push({
      id_lote: String(l.id_lote), variedad: String(l.variedad || ''), cultivo: c, plantas,
      fase: String(l.fase_actual || ''), ubicacion: String(l.ubicacion_actual || ''),
      fechaSiembra: soloFecha(l.fecha_siembra),
      fechaApp,
      fecha: fechaConf && !masAdelante ? fechaConf : fechaApp,
      respuesta,
      confirmadoPor: String(conf?.usuario || ''), confirmadoEl: soloFecha(conf?.fecha_confirmacion),
      unidades: Math.round(plantas * rendimiento[c]),
      atrasado: !respuesta && fechaApp < hoyISO,
      masAdelante,
    });
  }
  out.sort((a, b) => a.fecha.localeCompare(b.fecha) || a.id_lote.localeCompare(b.id_lote));

  // ── Las dos semanas ─────────────────────────────────────────────────────────────────
  //
  // Esta y la que viene. Dos y no una porque la decisión que se toma con esto —qué se le
  // promete a un cliente, qué se compra afuera— se toma con más de siete días de aire; y dos
  // y no cuatro porque a partir de la tercera semana los lotes todavía están en F1 o en
  // plantinera y el número sería una ilusión.
  const dom0 = domingoDe(hoyISO);
  const semanas: SemanaPrevision[] = [0, 1].map((i) => {
    const domingo = masDias(dom0, i * 7);
    const sabado = masDias(domingo, 6);
    const bloques: BloquePrevision[] = ([1, 2] as Bloque[]).map((b) => ({
      bloque: b,
      desde: b === 1 ? domingo : masDias(domingo, 4),
      hasta: b === 1 ? masDias(domingo, 3) : sabado,
      confirmada: { rucula: 0, lechuga: 0, albahaca: 0 },
      sinConfirmar: { rucula: 0, lechuga: 0, albahaca: 0 },
      cosecha: { rucula: 0, lechuga: 0, albahaca: 0 },
      venta: { rucula: 0, lechuga: 0, albahaca: 0 },
      lotes: [],
    }));
    let total = 0, confirmados = 0;
    for (const lp of out) {
      if (lp.masAdelante) continue;
      if (lp.fecha < domingo || lp.fecha > sabado) continue;
      total++;
      if (lp.respuesta) confirmados++;
      const b = bloques[bloqueDe(lp.fecha) - 1];
      (lp.respuesta ? b.confirmada : b.sinConfirmar)[lp.cultivo] += lp.unidades;
      b.cosecha[lp.cultivo] += lp.unidades;
      b.lotes.push(lp.id_lote);
    }
    return {
      domingo, sabado,
      label: `${dm(domingo)} al ${dm(sabado)}`,
      esEstaSemana: i === 0,
      bloques, lotesTotal: total, lotesConfirmados: confirmados,
    };
  });

  // ── La venta esperada de cada bloque ────────────────────────────────────────────────
  //
  // Promedio de las dos últimas semanas COMPLETAS, separado por bloque — no el total
  // semanal dividido en dos. Y es justamente lo que importa: la semana puede cerrar casi en
  // cero y aun así sobrar 300 unidades el lunes y faltar 500 el viernes. Eso es lo que se
  // termina comprando afuera.
  const domRef = masDias(dom0, -14);
  const gramaje = gramajeDeRango(lotes, new Date(domRef + 'T00:00:00'), new Date(masDias(dom0, -1) + 'T23:59:59'));
  const vent: Record<string, Record<CultivoPrev, number>> = {
    '1': { rucula: 0, lechuga: 0, albahaca: 0 },
    '2': { rucula: 0, lechuga: 0, albahaca: 0 },
  };
  for (const v of ventas) {
    const f = soloFecha(v.fecha);
    if (f < domRef || f >= dom0) continue;
    const k = String(bloqueDe(f));
    (['rucula', 'lechuga', 'albahaca'] as CultivoPrev[]).forEach((c) => {
      vent[k][c] += unidadesVendidasDe(v, c as CultivoProy, gramaje);
    });
  }
  for (const s of semanas) {
    for (const b of s.bloques) {
      (['rucula', 'lechuga', 'albahaca'] as CultivoPrev[]).forEach((c) => {
        b.venta[c] = Math.round(vent[String(b.bloque)][c] / 2); // dos semanas
      });
    }
  }

  return { hoy: hoyISO, semanas, lotes: out, rendimiento, bandaPct: BANDA_PCT };
}

function dm(f: string): string { const [, m, d] = f.split('-'); return `${d}/${m}`; }

// Los lotes de la pantalla son todos los de la previsión: el recorte por fase y por
// horizonte ya se hizo al armarla (ver DIAS_HORIZONTE), y tiene que ser el mismo recorte en
// los dos lados. Si la lista mostrara un lote que no está en los totales de arriba, tocarle
// un botón no cambiaría ningún número y nadie entendería por qué.
export function lotesParaConfirmar(p: Prevision): LotePrevision[] {
  return p.lotes;
}

// ── El orden en que se corrige ────────────────────────────────────────────────────────
//
// Marcos, 16-dic-2026: "ordenalas por fecha de edición, de más recientes a más antiguas, y
// si no tienen edición, de lotes más viejos a más nuevos".
//
// Es el orden del error: el que acaba de tocar mal un botón lo encuentra arriba de todo,
// sin buscar. Y lo que nunca se tocó queda ordenado por antigüedad del lote, que es el
// orden en que esos lotes se van a volver un problema.
export function ordenParaCorregir(lotes: LotePrevision[]): LotePrevision[] {
  return [...lotes].sort((a, b) => {
    if (a.confirmadoEl && b.confirmadoEl) return b.confirmadoEl.localeCompare(a.confirmadoEl)
      || a.id_lote.localeCompare(b.id_lote);
    if (a.confirmadoEl) return -1;
    if (b.confirmadoEl) return 1;
    return (a.fechaSiembra || '9999').localeCompare(b.fechaSiembra || '9999')
      || a.id_lote.localeCompare(b.id_lote);
  });
}

// ── El aviso del panel ────────────────────────────────────────────────────────────────
//
// Marcos, 16-dic-2026: "poné en la home hacer la previsión como alerta, que aparezca si
// todavía no se hizo al menos un día de la semana, desde el lunes en adelante".
//
// Una vez por semana alcanza: no es una tarea diaria, es el relevamiento que ordena la
// semana. Por eso el aviso se apaga con la PRIMERA confirmación de la semana y no vuelve
// hasta el lunes siguiente — si insistiera todos los días después de hecho, en dos semanas
// nadie lo leería, y entonces tampoco se leería el día que de verdad falta.
//
// El domingo no avisa: es el día sin cosecha y sin nadie en las naves. La semana arranca
// el domingo igual (es el corte de los bloques), así que una confirmación hecha ese día
// cuenta como hecha; lo que no se hace es pedirla.
//
// Y no avisa si no hay nada para contestar. Un aviso que manda a una pantalla vacía es
// peor que ningún aviso: enseña a ignorarlo.
export function previsionPendiente(
  lotes: Lote[], confirmaciones: FilaPrevision[], hoyISO: string,
): { lotes: number } | null {
  const dow = new Date(hoyISO + 'T12:00:00').getDay();
  if (dow === 0) return null;

  const domingo = domingoDe(hoyISO);
  const hecha = confirmaciones.some((f) => soloFecha(f.fecha_confirmacion) >= domingo);
  if (hecha) return null;

  // Los mismos lotes que va a mostrar la pantalla: F2 y dentro del horizonte. Es la misma
  // cuenta que preverCosecha, con el mismo estimador, para que el número del aviso no pueda
  // discutir con el de la lista.
  const estimar = estimadorFechaApp(lotes);
  const tope = masDias(hoyISO, DIAS_HORIZONTE);
  let n = 0;
  for (const l of lotes) {
    if (String(l.estado) !== 'activo') continue;
    const { fecha, base } = estimar(l);
    if (!fecha || base !== 'F2') continue;
    if (fecha > tope) continue;
    n++;
  }
  return n > 0 ? { lotes: n } : null;
}

// ── Lotes vencidos: el fantasma dura diez días, no cuatro meses ───────────────────────
//
// Propuesto a Marcelo el 15-dic-2026 y aceptado por él el 17: "un lote activo cuya fecha
// estimada de cosecha pasó hace más de 10 días aparece como «lote vencido», con los días de
// atraso y un botón para darlo de baja o corregir la fecha".
//
// El caso que lo originó: N1L-051B, 59 plantas de roble, en F2 desde el 24 de julio. Nadie
// tocó la ficha en cuatro meses y medio. No importaba por la plata —son 59 plantas— sino
// porque ocupaba una mesada en la pantalla de ocupación, donde el planificador no la ofrece,
// y porque ensuciaba cualquier previsión de cosecha.
//
// Diez días de gracia y no cero: el error medio del estimador es de 5,5 días en lechuga, así
// que avisar al día siguiente de la fecha estimada sería avisar por lotes que están bien. A
// los diez días ya no hay explicación inocente.
//
// Usa el MISMO estimador que la previsión. Si contara distinto, un lote podría estar vencido
// en el panel y en fecha en la previsión, y entonces no se le creería a ninguna de las dos.
export const DIAS_GRACIA_VENCIDO = 10;

export interface LoteVencido {
  id_lote: string; variedad: string; ubicacion: string; plantas: number;
  fechaEstimada: string; diasAtraso: number; diasSinMovimiento: number;
  base: 'F2' | 'F1';
}

export function lotesVencidos(
  lotes: Lote[], hoyISO: string, gracia = DIAS_GRACIA_VENCIDO,
): LoteVencido[] {
  const estimar = estimadorFechaApp(lotes);
  const dias = (desde: string) => Math.round(
    (new Date(hoyISO + 'T12:00:00').getTime() - new Date(desde + 'T12:00:00').getTime()) / 86400000,
  );
  const out: LoteVencido[] = [];
  for (const l of lotes) {
    if (String(l.estado) !== 'activo') continue;
    const { fecha, base } = estimar(l);
    if (!fecha || !base) continue;
    const atraso = dias(fecha);
    if (atraso <= gracia) continue;
    const ult = soloFecha(l.fecha_ult_movimiento);
    out.push({
      id_lote: String(l.id_lote), variedad: String(l.variedad || ''),
      ubicacion: String(l.ubicacion_actual || ''),
      plantas: num(l.plantas_estimadas_actual) || num(l.plantines_iniciales),
      fechaEstimada: fecha, diasAtraso: atraso,
      diasSinMovimiento: ult ? dias(ult) : 0,
      base,
    });
  }
  // El más atrasado primero: es el que más tiempo lleva mintiendo sobre una mesada.
  return out.sort((a, b) => b.diasAtraso - a.diasAtraso);
}
