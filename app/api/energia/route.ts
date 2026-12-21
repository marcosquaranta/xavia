import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { appendRowObj, appendRowsObj, asegurarHoja, readSheet, updateRow } from '@/lib/sheets';
import { fechaArgentinaHoy } from '@/lib/ocupacion';
import {
  HOJA_ENERGIA, HEADERS_ENERGIA, HISTORICO_ENERGIA,
  periodoSuperpuesto, labelPeriodo, type ConsumoEnergiaRow,
} from '@/lib/consumoEnergia';

// ── Cargar una boleta de luz ─────────────────────────────────────────────────────────
//
// Ver lib/consumoEnergia.ts para las decisiones. Acá sólo está la escritura.
//
// Es admin: el consumo eléctrico es plata y va al informe de cierre, así que sigue la
// misma regla que el resto de la plata en esta app.

async function leer(): Promise<ConsumoEnergiaRow[]> {
  await asegurarHoja(HOJA_ENERGIA, HEADERS_ENERGIA);
  return readSheet<ConsumoEnergiaRow>(HOJA_ENERGIA).catch(() => []);
}

export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'no_auth' }, { status: 401 });
  if (user.rol !== 'admin') return NextResponse.json({ error: 'no_autorizado' }, { status: 403 });
  try {
    const body = await req.json();

    // ── Precarga de lo que pasó antes de esta pantalla ────────────────────────────
    // Se dispara una sola vez, desde el botón de la pantalla. Si ya hay algo cargado no
    // hace nada: correrlo dos veces duplicaría toda la serie histórica.
    if (body?.accion === 'precargar_historico') {
      const yaHay = await leer();
      if (yaHay.length) {
        return NextResponse.json({ error: `Ya hay ${yaHay.length} períodos cargados. La precarga es solo para arrancar de cero.` }, { status: 400 });
      }
      const hoy = fechaArgentinaHoy();
      await appendRowsObj(HOJA_ENERGIA, HISTORICO_ENERGIA.map((h, i) => ({
        id: `EN-${String(i + 1).padStart(4, '0')}`,
        periodo_desde: h.desde, periodo_hasta: h.hasta,
        kwh: h.kwh,
        // El importe queda vacío a propósito: de estos períodos sólo quedó el consumo.
        importe: h.importe ?? '', medidor: h.medidor ?? '', usuario: user.email, fecha_carga: hoy,
        nota: h.nota || '',
      })));
      return NextResponse.json({ ok: true, cargados: HISTORICO_ENERGIA.length });
    }

    const desde = String(body?.periodo_desde || '').split('T')[0];
    const hasta = String(body?.periodo_hasta || '').split('T')[0];
    const kwh = Number(body?.kwh);
    const importeRaw = String(body?.importe ?? '').trim();
    const importe = importeRaw === '' ? '' : Number(importeRaw);

    if (!desde || !hasta) return NextResponse.json({ error: 'Faltan las fechas del período de la boleta.' }, { status: 400 });
    if (hasta < desde) return NextResponse.json({ error: 'La fecha de fin es anterior a la de inicio.' }, { status: 400 });
    if (!(kwh > 0)) return NextResponse.json({ error: 'Poné los kWh de la boleta.' }, { status: 400 });
    if (importe !== '' && !(Number(importe) >= 0)) return NextResponse.json({ error: 'El importe no es un número.' }, { status: 400 });

    const registros = await leer();
    const id = String(body?.id || '').trim();

    // Dos boletas superpuestas suman el mismo consumo dos veces y el error no se nota
    // nunca: el total queda alto y parece que se gastó de más.
    const choque = periodoSuperpuesto(registros, desde, hasta, id || undefined);
    if (choque) {
      return NextResponse.json({
        error: `Ese período se pisa con ${labelPeriodo(String(choque.periodo_desde), String(choque.periodo_hasta))} `
          + `(${choque.periodo_desde} a ${choque.periodo_hasta}), que ya está cargado con ${Number(choque.kwh).toLocaleString('es-AR')} kWh. `
          + 'Si es la misma boleta, editá esa; si no, revisá las fechas.',
      }, { status: 400 });
    }

    const comun = {
      periodo_desde: desde, periodo_hasta: hasta, kwh,
      importe: importe === '' ? '' : Math.round(Number(importe)),
      medidor: String(body?.medidor || ''),
      nota: String(body?.nota || ''),
      usuario: user.email, fecha_carga: fechaArgentinaHoy(),
    };

    // Editar: es el camino para completar el importe de una boleta ya cargada, que es
    // justo lo que va a pasar con los períodos históricos.
    if (id) {
      const ok = await updateRow(HOJA_ENERGIA, 'id', id, comun);
      if (!ok) return NextResponse.json({ error: 'No se encontró ese período.' }, { status: 404 });
      return NextResponse.json({ ok: true, id });
    }

    const maxId = registros.reduce((a, r) => Math.max(a, parseInt(String(r.id).replace('EN-', '')) || 0), 0);
    const idNuevo = `EN-${String(maxId + 1).padStart(4, '0')}`;
    await appendRowObj(HOJA_ENERGIA, { id: idNuevo, ...comun });
    return NextResponse.json({ ok: true, id: idNuevo });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'server_error' }, { status: 500 });
  }
}
