// ══ Lotes con el mismo número ═════════════════════════════════════════════════════════
//
// Lo abrió Leo (30-nov-2026): N1L-066B figuraba cosechado el 25/09 en su ficha y a la vez
// como un lote de F2 disponible. No eran dos pantallas en desacuerdo — eran DOS FILAS con
// el mismo número, una cosechada y otra viva.
//
// La causa ya está cortada (ver app/api/lotes/trasplante): al dividir un lote que YA era un
// hijo, el generador de ids no veía el sufijo del propio lote y lo volvía a usar. Por eso
// los seis repetidos de la planilla terminan todos en B.
//
// ── Por qué hay que separarlas y no alcanza con ignorarlo ──
//
// Porque cada escritura por `id_lote` pega en la PRIMERA fila que matchea. Si se cosecha el
// lote vivo, la cosecha se le escribe a la fila que ya estaba cosechada y el lote vivo sigue
// ahí como si nada. El lote con número repetido no se puede operar.
//
// Y cuando las dos filas están vivas, además, la ocupación las cuenta a las dos: tubos y
// plantas que no existen.

import type { Lote, Movimiento } from './types';

export const soloDia = (v: any) => String(v || '').split(/[T ]/)[0];
const num = (v: any) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const cerrado = (l: Lote) => String(l.estado || '') !== 'activo';

export interface MovimientoPlan {
  fila: number;
  id_movimiento: any;
  fecha: string;
  tipo: string;
  de: string;
  a: string;
  plantas: number;
}

export interface FilaPlan {
  fila: number;
  estado: string;
  fase: string;
  ubicacion: string;
  tubos: number;
  plantas: number;
  fecha_cosecha: string;
  fecha_ult_movimiento: string;
  // El movimiento que es suyo sin lugar a dudas: el que la creó o el que la cerró.
  propio: MovimientoPlan | null;
}

export interface PlanDuplicado {
  id_lote: string;
  idNuevo: string;
  situacion: string;
  // La fila que se renombra, y la que se queda con el número original.
  renombrar: FilaPlan | null;
  queda: FilaPlan | null;
  todasLasFilas: FilaPlan[];
  movimientos: MovimientoPlan[];
  // Los movimientos que se mudan con la fila renombrada. Solo el suyo: el resto se deja
  // donde está (ver la nota de abajo).
  movimientosAMover: MovimientoPlan[];
  // Cuando no se puede decidir solo.
  manual: boolean;
}

const mov = (m: Movimiento, fila: number): MovimientoPlan => ({
  fila,
  id_movimiento: m.id_movimiento,
  fecha: soloDia(m.fecha),
  tipo: String(m.tipo || ''),
  de: String(m.ubicacion_origen || ''),
  a: String(m.ubicacion_destino || ''),
  plantas: num(m.plantas_estimadas),
});

// ── Cuál movimiento es de cuál fila ──────────────────────────────────────────────────
//
// Solo se busca el movimiento PROPIO de cada fila, el que no admite discusión:
//
//  · una fila cerrada tiene su cosecha o su descarte, en la fecha en que se cerró;
//  · una fila viva tiene el trasplante que la dejó donde está: misma fecha que su último
//    movimiento y, cuando se puede, la misma cantidad de plantas.
//
// Los trasplantes viejos NO se reparten. En varios de los seis casos las ubicaciones no
// cierran con ninguna de las dos filas, así que no se puede saber de cuál era cada uno, y
// mover uno mal falsearía los ciclos y el descarte de las estadísticas. Dejarlos quietos no
// tiene costo operativo: solo afectan las fechas por fase que muestra la ficha del lote ya
// cerrado, que no se usa para nada.
function movimientoPropio(l: Lote, movs: MovimientoPlan[]): MovimientoPlan | null {
  const plantas = num(l.plantas_estimadas_actual);
  if (cerrado(l)) {
    const f = soloDia(l.fecha_cosecha) || soloDia(l.fecha_ult_movimiento);
    return movs.find((m) => m.fecha === f && (m.tipo === 'cosecha' || m.tipo === 'descarte')) || null;
  }
  // Se acepta también 'division', no solo 'trasplante': cuando un lote se parte, la fila
  // que SE QUEDA no tiene un trasplante propio — su movimiento es el de la división, con
  // la cantidad que le quedó. Pedir siempre un trasplante dejaba afuera justo esas filas.
  const f = soloDia(l.fecha_ult_movimiento);
  const candidatos = movs.filter((m) => m.fecha === f && (m.tipo === 'trasplante' || m.tipo === 'division'));
  return candidatos.find((m) => m.plantas === plantas)
    || candidatos.find((m) => m.a === String(l.ubicacion_actual || ''))
    || null;
}

const aFilaPlan = (l: Lote, fila: number, propio: MovimientoPlan | null): FilaPlan => ({
  fila,
  estado: String(l.estado || ''),
  fase: String(l.fase_actual || ''),
  ubicacion: String(l.ubicacion_actual || ''),
  tubos: num(l.tubos_ocupados_actual),
  plantas: num(l.plantas_estimadas_actual),
  fecha_cosecha: soloDia(l.fecha_cosecha),
  fecha_ult_movimiento: soloDia(l.fecha_ult_movimiento),
  propio,
});

// ── Cuál de las dos se renombra ──────────────────────────────────────────────────────
//
// La que nació DESPUÉS, que es la que el bug duplicó: la de movimiento propio más reciente.
// A igual fecha, la de menos plantas — en una división, el trozo que se movió es el nuevo.
//
// Este criterio acierta en los seis casos de la planilla, y además es el único que no
// depende de leer la historia entera: se apoya en un solo dato por fila.
export function planDeDuplicados(
  lotes: Lote[], movimientos: Movimiento[],
  filaDeLote: (l: Lote) => number, filaDeMov: (m: Movimiento) => number,
  idLibre: (id: string) => string,
): PlanDuplicado[] {
  const porId = new Map<string, Lote[]>();
  for (const l of lotes) {
    const id = String(l.id_lote || '').trim();
    if (!id) continue;
    if (!porId.has(id)) porId.set(id, []);
    porId.get(id)!.push(l);
  }

  const out: PlanDuplicado[] = [];
  for (const [id, filas] of porId) {
    if (filas.length < 2) continue;

    const movs = movimientos
      .filter((m) => String(m.id_lote) === id)
      .map((m) => mov(m, filaDeMov(m)))
      .sort((a, b) => a.fecha.localeCompare(b.fecha));

    const planFilas = filas.map((l) => aFilaPlan(l, filaDeLote(l), movimientoPropio(l, movs)));

    // ── Cuándo se puede decidir solo ───────────────────────────────────
    //
    // Dos filas, y que se pueda identificar el movimiento de LA QUE SE RENOMBRA — que es la
    // única que se toca. Antes se pedía el de las dos, y eso dejaba a mano casos en los que
    // no hacía falta: a la fila que se queda con el número no se le mueve nada.
    //
    // Con una cerrada y una viva, la que se renombra es la cerrada: su historia terminó y
    // la viva tiene que volver a ser operable con el número de siempre.
    //
    // Con las dos vivas sí hacen falta los dos movimientos, porque ahí lo que hay que
    // decidir es cuál nació después.
    let renombrar: FilaPlan | null = null;
    let queda: FilaPlan | null = null;
    if (planFilas.length === 2) {
      const [a, b] = planFilas;
      const cerradas = planFilas.filter((f) => f.estado !== 'activo');
      if (cerradas.length === 1 && cerradas[0].propio) {
        renombrar = cerradas[0];
        queda = cerradas[0] === a ? b : a;
      } else if (cerradas.length === 0 && a.propio && b.propio) {
        const masNueva = a.propio.fecha !== b.propio.fecha
          ? (a.propio.fecha > b.propio.fecha ? a : b)
          : (a.plantas <= b.plantas ? a : b);
        renombrar = masNueva;
        queda = masNueva === a ? b : a;
      }
    }
    const sePuede = !!renombrar;

    const vivas = planFilas.filter((f) => f.estado === 'activo').length;
    out.push({
      id_lote: id,
      idNuevo: idLibre(id),
      situacion: vivas === planFilas.length
        ? 'Las dos filas siguen vivas y ocupan tubos: la ocupación las está contando a las dos.'
        : 'Una fila cerrada y una viva. La viva no se puede cosechar ni editar mientras compartan número.',
      renombrar,
      queda,
      todasLasFilas: planFilas,
      movimientos: movs,
      movimientosAMover: renombrar?.propio ? [renombrar.propio] : [],
      manual: !sePuede,
    });
  }
  return out;
}
