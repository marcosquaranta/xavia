import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { guardarStockMes } from '@/lib/stockMes';

export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'no_auth' }, { status: 401 });

  try {
    const body = await req.json();
    const { id_articulo, anio, mes, stock_inicial, compras, stock_final, notas, precio_unitario } = body;

    // Esta pantalla manda la fila completa, así que los vacíos SÍ significan cero: si el
    // usuario borra las compras del mes, quedan en cero. Para una carga parcial (el conteo
    // del celular, que sólo manda el stock final) está /api/stocks/conteo.
    const r = await guardarStockMes({
      id_articulo, anio, mes, usuario: user.email,
      stock_inicial: Number(stock_inicial) || 0,
      compras: Number(compras) || 0,
      stock_final: Number(stock_final) || 0,
      precio_unitario, notas: notas || '',
    });
    return NextResponse.json({ ok: true, accion: r.accion, id_stock: r.id_stock });
  } catch (err: any) {
    const msg = err?.message || 'error';
    const code = msg === 'articulo_no_encontrado' ? 404 : msg === 'datos_incompletos' ? 400 : 500;
    return NextResponse.json({ error: msg }, { status: code });
  }
}
