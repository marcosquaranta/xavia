import { NextRequest, NextResponse } from 'next/server';
import { isAdmin } from '@/lib/auth';
import { readSheet, filaDe, renombrarCeldas } from '@/lib/sheets';
import type { Lote, Movimiento } from '@/lib/types';
import { generarIdDivision } from '@/lib/loteId';
import { planDeDuplicados, type PlanDuplicado } from '@/lib/duplicadosLote';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// ── Lotes con el mismo número: ver el plan y aplicarlo ───────────────────────────────
//
// GET  = qué se va a cambiar, celda por celda. No escribe nada.
// POST = lo aplica.
//
// El POST recalcula el plan y lo compara contra el que el navegador vio. Si no coinciden,
// no escribe nada: lo que se aplica tiene que ser exactamente lo que se mostró. Es el mismo
// criterio que el `esperado` de la carga de ventas, y por el mismo motivo — acá se está
// reescribiendo el número de un lote, y a medio aplicar queda peor que como estaba.
//
// La lógica de qué fila se renombra y qué movimiento se lleva vive en lib/duplicadosLote.ts.
async function armarPlan(): Promise<PlanDuplicado[]> {
  const [lotes, movs] = await Promise.all([
    readSheet<Lote>('Lotes'),
    readSheet<Movimiento>('Movimientos').catch(() => [] as Movimiento[]),
  ]);

  // Los números nuevos se calculan antes y se van reservando: dos lotes repetidos del mismo
  // padre no pueden terminar proponiendo el mismo número. Se usa el MISMO generador que la
  // app, así que no puede proponer uno que vuelva a chocar.
  const ocupados = lotes.map((l) => String(l.id_lote));
  const cuenta = new Map<string, number>();
  for (const id of ocupados) cuenta.set(id, (cuenta.get(id) || 0) + 1);
  const nuevos = new Map<string, string>();
  for (const [id, n] of cuenta) {
    if (n < 2) continue;
    const nuevo = await generarIdDivision(id, ocupados);
    ocupados.push(nuevo);
    nuevos.set(id, nuevo);
  }

  return planDeDuplicados(
    lotes, movs,
    (l) => filaDe(l) || 0,
    (m) => filaDe(m) || 0,
    (id) => nuevos.get(id) || id,
  );
}

export async function GET(_req: NextRequest) {
  if (!(await isAdmin())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    const planes = await armarPlan();
    return NextResponse.json({
      ok: true,
      repetidos: planes.length,
      automaticos: planes.filter((p) => !p.manual).length,
      aviso: 'Esto no escribe nada. Los números de fila son los de la planilla, contando el encabezado.',
      planes,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'server_error' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  if (!(await isAdmin())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    const body = await req.json().catch(() => ({}));
    const esperado: { id_lote: string; idNuevo: string; fila: number }[] = Array.isArray(body?.esperado) ? body.esperado : [];

    const planes = (await armarPlan()).filter((p) => !p.manual && p.renombrar);
    if (!planes.length) return NextResponse.json({ ok: true, aplicados: 0, motivo: 'No hay nada que se pueda corregir solo.' });

    // ── Lo que se aplica tiene que ser lo que se vio ──
    if (!esperado.length) {
      return NextResponse.json({ error: 'Falta la lista de lo que se mostró en pantalla. Volvé a cargar el plan.' }, { status: 400 });
    }
    const aqui = planes.map((p) => `${p.id_lote}|${p.idNuevo}|${p.renombrar!.fila}`).sort().join(' ');
    const alla = esperado.map((e) => `${e.id_lote}|${e.idNuevo}|${e.fila}`).sort().join(' ');
    if (aqui !== alla) {
      return NextResponse.json({
        error: 'El plan cambió desde que lo viste: no se escribió nada. Volvé a cargarlo y revisalo.',
        ahora: planes.map((p) => ({ id_lote: p.id_lote, idNuevo: p.idNuevo, fila: p.renombrar!.fila })),
      }, { status: 409 });
    }

    // Las dos hojas se escriben por separado y la de Lotes va PRIMERO: si algo fallara en
    // el medio, un movimiento apuntando a un lote que todavía no se renombró se arregla
    // reintentando, mientras que al revés quedaría un movimiento huérfano.
    const cambiosLotes = planes.map((p) => ({ fila: p.renombrar!.fila, de: p.id_lote, a: p.idNuevo }));
    const rL = await renombrarCeldas('Lotes', 'id_lote', cambiosLotes);
    if (!rL.ok) return NextResponse.json({ error: rL.error }, { status: 409 });

    const cambiosMovs = planes.flatMap((p) => p.movimientosAMover.map((m) => ({ fila: m.fila, de: p.id_lote, a: p.idNuevo })));
    const rM = await renombrarCeldas('Movimientos', 'id_lote', cambiosMovs);

    return NextResponse.json({
      ok: true,
      aplicados: planes.length,
      lotesEscritos: rL.escritas,
      movimientosEscritos: rM.escritas,
      // Si los movimientos fallaron, los lotes YA se renombraron: hay que decirlo, no
      // devolver un ok a secas.
      avisoMovimientos: rM.ok ? null : rM.error,
      detalle: planes.map((p) => ({
        id_lote: p.id_lote, idNuevo: p.idNuevo,
        filaRenombrada: p.renombrar!.fila,
        movimientos: p.movimientosAMover.map((m) => m.fila),
      })),
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'server_error' }, { status: 500 });
  }
}
