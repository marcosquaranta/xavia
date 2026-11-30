import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { descartarAlerta, descartarParaSiempre } from '@/lib/alertasDescartadas';

export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'no_auth' }, { status: 401 });

  try {
    const { clave, anio, mes, siempre } = await req.json();
    if (!clave) return NextResponse.json({ error: 'datos_incompletos' }, { status: 400 });

    // `siempre` para las alertas que describen un hecho y no una situación: una factura que
    // ya salió dos veces no deja de haber salido dos veces el mes que viene.
    if (siempre) {
      await descartarParaSiempre(String(clave), user.email);
      return NextResponse.json({ ok: true });
    }

    const a = Number(anio), m = Number(mes);
    if (!a || !m || m < 1 || m > 12) return NextResponse.json({ error: 'datos_incompletos' }, { status: 400 });

    await descartarAlerta(String(clave), a, m, user.email);
    return NextResponse.json({ ok: true });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'server_error' }, { status: 500 });
  }
}
