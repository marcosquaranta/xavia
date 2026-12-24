import { NextResponse } from 'next/server';
import { getCurrentUser, getSession } from '@/lib/auth';

export const dynamic = 'force-dynamic';

// Vuelve a escribir la cookie, y con eso los 400 días arrancan de nuevo. Existe como ruta
// aparte porque Next no deja escribir cookies mientras arma una pantalla.
//
// getCurrentUser ya miró que la persona siga activa: a alguien dado de baja no se le renueva.
export async function POST() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ ok: false }, { status: 401 });
  const session = await getSession();
  session.email = user.email; session.rol = user.rol; session.nombre = user.nombre; session.loggedIn = true;
  await session.save();
  return NextResponse.json({ ok: true });
}
