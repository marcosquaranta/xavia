import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { leerPendientes } from '@/lib/notasPendientes';

export const dynamic = 'force-dynamic';

// Las notas de crédito que esperan aprobación. Solo admin: acá se decide si se le acredita
// plata a un cliente y si le llega un comprobante fiscal, que es exactamente lo que el
// resto de la app reserva para administración.
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'no_auth' }, { status: 401 });
  if (user.rol !== 'admin') {
    return NextResponse.json({ error: 'Solo un administrador puede aprobar notas de crédito.' }, { status: 403 });
  }

  try {
    const todas = await leerPendientes();
    // Las resueltas también se devuelven, pero pocas y al final: sirven para contestar
    // "¿esta salió?" sin abrir la planilla. Lo que importa arriba es lo que falta decidir.
    const pendientes = todas.filter((n) => String(n.estado || 'pendiente').trim() === 'pendiente');
    const resueltas = todas
      .filter((n) => String(n.estado || 'pendiente').trim() !== 'pendiente')
      .sort((a, b) => String(b.fecha_resuelto || '').localeCompare(String(a.fecha_resuelto || '')))
      .slice(0, 30);
    return NextResponse.json({
      pendientes: pendientes.sort((a, b) => String(a.fecha_pedido || '').localeCompare(String(b.fecha_pedido || ''))),
      resueltas,
    });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'error' }, { status: 500 });
  }
}
