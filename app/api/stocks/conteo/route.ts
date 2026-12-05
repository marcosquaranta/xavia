import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { guardarStockMes } from '@/lib/stockMes';

// El conteo del celular: una sola cantidad por artículo, la que se ve en el estante. No
// manda compras ni precio ni stock inicial — lo que no viene no se pisa (ver lib/stockMes.ts),
// así contar con el celular nunca puede borrar lo que se cargó desde la compu.
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'no_auth' }, { status: 401 });
  try {
    const { id_articulo, anio, mes, cantidad } = await req.json();
    const crudo = String(cantidad ?? '').trim();
    if (crudo === '') return NextResponse.json({ error: 'sin_cantidad' }, { status: 400 });
    const n = Number(crudo.replace(',', '.'));
    if (isNaN(n) || n < 0) return NextResponse.json({ error: 'cantidad_invalida' }, { status: 400 });

    const r = await guardarStockMes({ id_articulo, anio, mes, stock_final: n, usuario: user.email });
    return NextResponse.json({ ok: true, accion: r.accion, uso: r.uso });
  } catch (err: any) {
    const msg = err?.message || 'error';
    const code = msg === 'articulo_no_encontrado' ? 404 : msg === 'datos_incompletos' ? 400 : 500;
    return NextResponse.json({ error: msg }, { status: code });
  }
}
