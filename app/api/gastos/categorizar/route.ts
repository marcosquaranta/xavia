import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser, isAdmin } from '@/lib/auth';
import { readSheet } from '@/lib/sheets';
import type { Gasto } from '@/lib/types';
import { categorizarConIA, type ClasificacionPrevia } from '@/lib/categorizarGastosIA';

// Proponer una categoría para cada descripción de un resumen, aprendiendo de cómo ya se
// clasificó en Xavia. El historial se lee acá y no se recibe del navegador: lo que el cliente
// manda es editable, y el criterio de clasificación no puede venir del cliente.
//
// Solo admin: los gastos son plata.
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'no_auth' }, { status: 401 });
  if (!(await isAdmin())) return NextResponse.json({ error: 'solo_admin' }, { status: 403 });

  try {
    const { descripciones } = await req.json();
    const lista: string[] = Array.isArray(descripciones)
      ? descripciones.map((d) => String(d || '').trim()).filter(Boolean).slice(0, 120)
      : [];
    if (!lista.length) return NextResponse.json({ error: 'sin_descripciones' }, { status: 400 });

    // El historial: los gastos ya cargados, de lo más nuevo a lo más viejo. Los movimientos
    // internos quedan afuera — no son un rubro, y si entran el modelo aprende a mandar
    // consumos de tarjeta a "movimiento interno", que descuadra las dos cuentas.
    const gastos = await readSheet<Gasto>('Gastos').catch(() => [] as Gasto[]);
    const previas: ClasificacionPrevia[] = gastos
      .filter((g) => g.categoria && g.categoria !== 'movimiento_interno' && String(g.descripcion || '').trim())
      .sort((a, b) => String(b.fecha || '').localeCompare(String(a.fecha || '')))
      .map((g) => ({ descripcion: String(g.descripcion).trim(), categoria: String(g.categoria) }));

    const r = await categorizarConIA(lista, previas);
    if (r.error) return NextResponse.json({ error: r.error }, { status: 502 });
    return NextResponse.json({ ok: true, categorias: r.categorias });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'server_error' }, { status: 500 });
  }
}
