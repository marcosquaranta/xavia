import { NextRequest, NextResponse } from 'next/server';
import { isAdmin } from '@/lib/auth';
import { readSheet } from '@/lib/sheets';
import type { Lote } from '@/lib/types';

export const dynamic = 'force-dynamic';

// ── Lotes que dicen dos cosas a la vez ───────────────────────────────────────────────
//
// Lo abrió el caso de N1L-066B (Leo, 30-nov-2026): la ficha del lote decía "Cosechado el
// 25/09" y al mismo tiempo seguía apareciendo como un lote de F2 disponible. Las dos
// pantallas leen la misma fila, así que si muestran cosas distintas es porque la fila (o
// las filas) dicen cosas distintas.
//
// Esto no arregla nada: lista los lotes en los que eso puede pasar, para poder ir a la
// planilla a mirar la fila exacta. Son tres formas, y cada una se corrige distinto:
//
//   1. ID repetido      → hay DOS filas con el mismo número de lote. Una pantalla toma la
//                         primera y otra la última, y cada una muestra un estado distinto.
//   2. Activo con fecha de cosecha → figura vivo pero con fecha de cosecha cargada. Los días
//                         de la ficha quedan congelados en esa fecha.
//   3. Cosechado ocupando tubos → ya se cosechó pero sigue reservando lugar en la mesada.
//
// Solo lectura y solo admin.
export async function GET(_req: NextRequest) {
  if (!(await isAdmin())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    const lotes = await readSheet<Lote>('Lotes');

    const porId = new Map<string, Lote[]>();
    for (const l of lotes) {
      const id = String(l.id_lote || '').trim();
      if (!id) continue;
      if (!porId.has(id)) porId.set(id, []);
      porId.get(id)!.push(l);
    }

    const resumen = (l: Lote) => ({
      id_lote: String(l.id_lote),
      estado: String(l.estado || ''),
      fase_actual: String(l.fase_actual || ''),
      ubicacion: String(l.ubicacion_actual || ''),
      tubos: Number(l.tubos_ocupados_actual) || 0,
      plantas: Number(l.plantas_estimadas_actual) || 0,
      fecha_siembra: String(l.fecha_siembra || ''),
      fecha_cosecha: String(l.fecha_cosecha || ''),
      fecha_ult_movimiento: String(l.fecha_ult_movimiento || ''),
    });

    const repetidos = [...porId.entries()]
      .filter(([, filas]) => filas.length > 1)
      .map(([id, filas]) => ({ id_lote: id, filas: filas.map(resumen) }));

    const activosConCosecha = lotes
      .filter((l) => String(l.estado) === 'activo' && String(l.fecha_cosecha || '').trim())
      .map(resumen);

    const cosechadosOcupando = lotes
      .filter((l) => String(l.estado) !== 'activo' && (Number(l.tubos_ocupados_actual) || 0) > 0)
      .map(resumen);

    return NextResponse.json({
      ok: true,
      total: lotes.length,
      repetidos,
      activosConCosecha,
      cosechadosOcupando,
      // Para el caso puntual que se esté mirando: todas las filas de un id, tal como están.
      // Sin esto hay que abrir la planilla y buscar a mano.
      ejemplo: repetidos[0] || activosConCosecha[0] || cosechadosOcupando[0] || null,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'server_error' }, { status: 500 });
  }
}
