import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { appendRowObj, asegurarHoja, readSheet } from '@/lib/sheets';
import { fechaArgentinaHoy } from '@/lib/ocupacion';
import {
  HEADERS_PREVISION, HOJA_PREVISION, bloqueDe, cultivoDe, diasDeRespuesta,
  domingoDe, estimadorFechaApp, masDias, rendimientoMedido, OPCIONES_PREVISION,
} from '@/lib/previsionCosecha';
import type { Lote } from '@/lib/types';

export const dynamic = 'force-dynamic';

// ── Confirmar un lote de la previsión ─────────────────────────────────────────────────
//
// Lo que entra es "cuántos días le faltan a este lote", que es lo único que se puede saber
// mirando una mesada. Lo que se guarda es la FECHA, ya resuelta. Esa diferencia importa:
// "faltan 5 días" dicho un martes y dicho el jueves siguiente son dos fechas distintas, y si
// se guardara la respuesta cruda la previsión se correría sola cada vez que alguien la
// leyera. Se resuelve una vez, acá, contra el día en que se responde.
//
// La cantidad también se congela en la fila. Es a propósito: si mañana se corrige el
// estimado de plantas del lote, la previsión que se confirmó el martes tiene que seguir
// diciendo lo que decía el martes. Sin eso no hay con qué comparar después, y comparar lo
// confirmado contra lo que salió de verdad es lo único que hace que esto mejore solo.
//
// Va para todos los roles, no solo admin: el que mira las naves y sabe cuándo sale un lote
// no es el que mira la plata.

export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'no_auth' }, { status: 401 });

  try {
    const { id_lote, respuesta } = await req.json();
    const idLote = String(id_lote || '').trim();
    if (!idLote) return NextResponse.json({ error: 'Falta el lote.' }, { status: 400 });
    if (!OPCIONES_PREVISION.some((o) => o.valor === respuesta)) {
      return NextResponse.json({ error: 'Respuesta inválida.' }, { status: 400 });
    }

    const lotes = await readSheet<Lote>('Lotes');
    const lote = lotes.find((l) => String(l.id_lote).trim() === idLote);
    if (!lote) return NextResponse.json({ error: `No existe el lote ${idLote}.` }, { status: 404 });
    if (String(lote.estado) !== 'activo') {
      return NextResponse.json({ error: `El lote ${idLote} ya no está activo (está ${lote.estado}).` }, { status: 409 });
    }

    const hoy = fechaArgentinaHoy();
    const dias = diasDeRespuesta(String(respuesta));
    const cultivo = cultivoDe(lote.variedad);
    const plantas = Number(lote.plantas_estimadas_actual) || Number(lote.plantines_iniciales) || 0;
    const rend = rendimientoMedido(lotes, masDias(hoy, -180))[cultivo];

    // "No sale": no hay fecha ni unidades. El lote sigue activo —no se descarta, que es otra
    // cosa y tiene su propio botón— pero sale de la cuenta de la semana.
    const fecha = dias === null ? '' : masDias(hoy, dias);
    const unidades = dias === null ? 0 : Math.round(plantas * rend);

    await asegurarHoja(HOJA_PREVISION, HEADERS_PREVISION);
    await appendRowObj(HOJA_PREVISION, {
      id_prevision: `${idLote}-${Date.now()}`,
      fecha_confirmacion: hoy,
      id_lote: idLote,
      variedad: String(lote.variedad || ''),
      cultivo,
      plantas,
      fecha_estimada_app: estimadorFechaApp(lotes)(lote).fecha,
      respuesta: String(respuesta),
      dias_falta: dias === null ? '' : dias,
      fecha_estimada_confirmada: fecha,
      unidades_previstas: unidades,
      semana: fecha ? domingoDe(fecha) : '',
      bloque: fecha ? bloqueDe(fecha) : '',
      usuario: user.email,
    });

    return NextResponse.json({ ok: true, fecha, unidades });
  } catch (err: any) {
    console.error('Error confirmando previsión:', err);
    return NextResponse.json({ error: err?.message || 'server_error' }, { status: 500 });
  }
}
