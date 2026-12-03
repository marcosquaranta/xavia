import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { excluirComprobante, restaurarComprobante } from '@/lib/comprobantesExcluidos';

export const dynamic = 'force-dynamic';

// ── Dejar de contar un comprobante, o volver a contarlo ──────────────────────────────
//
// Es la única forma que tiene la app de "borrar" una factura o una nota de crédito, y no
// borra nada: el comprobante sigue en Xubio y en AFIP exactamente igual. Lo que cambia es
// que las pantallas y los avisos dejan de verlo. El porqué de cada caso está en
// lib/comprobantesExcluidos.ts.
//
// Esta ruta no le habla a Xubio ni una vez. Es a propósito: se usa justamente cuando el
// otro lado está bien y lo que está mal es nuestra foto.
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'no_auth' }, { status: 401 });
  // Sacar una factura de la cuenta no es una preferencia de pantalla: es una decisión
  // sobre plata que se deja de reclamar.
  if (user.rol !== 'admin') return NextResponse.json({ error: 'Solo un administrador puede hacer esto.' }, { status: 403 });

  try {
    const body = await req.json();
    const numero = String(body?.numero || '').trim();

    if (body?.accion === 'restaurar') {
      const r = await restaurarComprobante(numero, user.email);
      if (!r.ok) return NextResponse.json({ error: r.error }, { status: 400 });
      return NextResponse.json({ ok: true, mensaje: `✓ ${numero} vuelve a contar en la app.` });
    }

    const r = await excluirComprobante({ numero, motivo: String(body?.motivo || ''), usuario: user.email });
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: 400 });
    return NextResponse.json({
      ok: true,
      mensaje: `✓ ${numero} deja de contar en la app. En Xubio y en AFIP sigue igual.`,
    });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'No se pudo guardar.' }, { status: 500 });
  }
}
