import { NextRequest, NextResponse } from 'next/server';
import { isAdmin } from '@/lib/auth';
import { readSheet, filaDe } from '@/lib/sheets';
import type { Lote, Movimiento } from '@/lib/types';
import { generarIdDivision } from '@/lib/loteId';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// ── Qué tocar para desarmar un lote con id repetido ──────────────────────────────────
//
// Seis lotes de la planilla tienen DOS filas con el mismo número (lo abrió Leo con
// N1L-066B). La causa ya está cortada —el trasplante de un lote hijo regeneraba el sufijo,
// ver app/api/lotes/trasplante— pero las filas que ya están así hay que separarlas.
//
// Esto NO escribe nada. Dice, celda por celda, qué cambiar: qué fila renombrar, con qué
// número, y qué movimientos se van con ella. Se corrige a mano en la planilla.
//
// ── Por qué no lo escribe la app ──
//
// Porque repartir los movimientos entre dos lotes que comparten número es una decisión que
// depende de qué pasó de verdad en la mesada, y eso lo sabe Leo, no la planilla. Lo que sí
// puede hacer la app es proponer el reparto evidente y marcar cuál no lo es.
//
// ── Por qué se renombra la fila CERRADA y no la viva ──
//
// La cerrada (cosechada, descartada o borrada) ya no va a recibir más operaciones: su
// historia terminó. La viva todavía se va a cosechar, y mientras tenga el número repetido
// NO SE PUEDE OPERAR sobre ella: cada escritura por id_lote pega en la primera fila que
// encuentra, que es la otra. Ese es el daño real, más que lo que se ve en pantalla.
export async function GET(_req: NextRequest) {
  if (!(await isAdmin())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    const [lotes, movs] = await Promise.all([
      readSheet<Lote>('Lotes'),
      readSheet<Movimiento>('Movimientos').catch(() => [] as Movimiento[]),
    ]);

    const idsOcupados = lotes.map((l) => String(l.id_lote));
    const porId = new Map<string, Lote[]>();
    for (const l of lotes) {
      const id = String(l.id_lote || '').trim();
      if (!id) continue;
      if (!porId.has(id)) porId.set(id, []);
      porId.get(id)!.push(l);
    }

    const cerrado = (l: Lote) => String(l.estado) !== 'activo';
    const dia = (v: any) => String(v || '').split(/[T ]/)[0];
    const planes: any[] = [];

    for (const [id, filas] of porId) {
      if (filas.length < 2) continue;

      const cerradas = filas.filter(cerrado);
      const vivas = filas.filter((l) => !cerrado(l));
      // El número libre lo elige el mismo generador que usa la app, así que no puede
      // proponer uno que vuelva a chocar.
      const idNuevo = await generarIdDivision(id, idsOcupados);
      idsOcupados.push(idNuevo);

      const delLote = movs.filter((m) => String(m.id_lote) === id)
        .sort((a, b) => dia(a.fecha).localeCompare(dia(b.fecha)));

      // La fila que se renombra: la cerrada, si hay exactamente una. Con dos vivas no se
      // decide solo — son dos lotes de verdad y hay que saber cuál es cuál.
      const aRenombrar = cerradas.length === 1 && vivas.length === 1 ? cerradas[0] : null;

      // Qué movimientos se van con ella. Para una fila cerrada por cosecha o descarte, el
      // suyo es el de esa fecha: el hijo de una cosecha parcial nace con UN movimiento.
      const fechaCierre = dia(aRenombrar?.fecha_cosecha) || dia(aRenombrar?.fecha_ult_movimiento);
      const movsDeLaCerrada = aRenombrar
        ? delLote.filter((m) => dia(m.fecha) === fechaCierre && (String(m.tipo) === 'cosecha' || String(m.tipo) === 'descarte'))
        : [];

      planes.push({
        id_lote: id,
        situacion: vivas.length === 2
          ? 'DOS FILAS VIVAS — las dos siguen en la mesada y las dos ocupan tubos. La ocupación las está contando a las dos.'
          : `Una fila ${String(cerradas[0]?.estado)} y una activa. La activa no se puede cosechar ni editar mientras compartan número.`,
        filas: filas.map((l) => ({
          filaEnLaHoja: filaDe(l),
          estado: String(l.estado || ''),
          fase: String(l.fase_actual || ''),
          ubicacion: String(l.ubicacion_actual || ''),
          tubos: Number(l.tubos_ocupados_actual) || 0,
          plantas: Number(l.plantas_estimadas_actual) || 0,
          fecha_cosecha: dia(l.fecha_cosecha),
          fecha_ult_movimiento: dia(l.fecha_ult_movimiento),
        })),
        movimientos: delLote.map((m) => ({
          filaEnLaHoja: filaDe(m),
          id_movimiento: m.id_movimiento,
          fecha: dia(m.fecha),
          tipo: String(m.tipo),
          de: String(m.ubicacion_origen || ''),
          a: String(m.ubicacion_destino || ''),
          plantas: m.plantas_estimadas,
        })),
        queHacer: aRenombrar
          ? [
              `1. En la hoja Lotes, fila ${filaDe(aRenombrar)} (la ${aRenombrar.estado}): cambiar id_lote de ${id} a ${idNuevo}.`,
              movsDeLaCerrada.length
                ? `2. En la hoja Movimientos, fila(s) ${movsDeLaCerrada.map((m) => filaDe(m)).join(', ')} `
                  + `(${movsDeLaCerrada.map((m) => `${m.tipo} del ${dia(m.fecha)}`).join(', ')}): cambiar id_lote de ${id} a ${idNuevo}.`
                : `2. Ningún movimiento coincide con la fecha de cierre (${fechaCierre || 'sin fecha'}). `
                  + 'Mirá la lista de movimientos de arriba y llevá con la fila renombrada los que sean suyos.',
              '3. Listo. La fila activa se queda con el número original y vuelve a ser operable.',
            ]
          : [
              'Las dos filas están vivas: son dos lotes distintos que quedaron con el mismo número, '
              + 'y cuál es cuál lo sabe quien las trasplantó.',
              `Cuando lo sepas: en la hoja Lotes, cambiar el id_lote de UNA de las dos a ${idNuevo}, `
              + 'y llevar con ella sus movimientos (mirá la lista de arriba: la ubicación y la fase los separan).',
            ],
        numeroLibrePropuesto: idNuevo,
      });
    }

    return NextResponse.json({
      ok: true,
      repetidos: planes.length,
      aviso: 'Esto no escribe nada. Los números de fila son los de la planilla, contando el encabezado.',
      planes,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'server_error' }, { status: 500 });
  }
}
