import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser, isAdmin } from '@/lib/auth';
import { enviarInformesDelMes } from '@/lib/informesDelMes';

// Los tres informes de fin de mes: EERR, ventas y operaciones. Lo dispara el tilde de
// "Dar el mes por cerrado" en el checklist del cierre — ver lib/informesDelMes.ts.
//
// Devuelve el resultado de cada uno por separado y nunca un 500 genérico: si el de ventas
// falla y los otros dos salen, la pantalla tiene que poder decir exactamente cuál faltó
// para volver a mandar ese y no los tres.
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'no_auth' }, { status: 401 });
  if (!(await isAdmin())) return NextResponse.json({ error: 'solo_admin' }, { status: 403 });

  try {
    const { anio, mes } = await req.json();
    const a = Number(anio), m = Number(mes);
    if (!a || !m || m < 1 || m > 12) return NextResponse.json({ error: 'mes_invalido' }, { status: 400 });

    const { resultados } = await enviarInformesDelMes(a, m);
    return NextResponse.json({ ok: resultados.every((r) => r.ok), resultados });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'server_error' }, { status: 500 });
  }
}
