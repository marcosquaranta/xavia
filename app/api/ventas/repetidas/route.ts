import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { readSheet } from '@/lib/sheets';
import { soloDia } from '@/lib/entregas';
import { diaCorrido } from '@/lib/ventaRepetida';
import { HOJA_CAMBIOS, anotarCambio, confirmadasReales, type CambioPorFacturar } from '@/lib/facturasListasServer';
import type { VentaDia } from '@/lib/types';

export const dynamic = 'force-dynamic';

async function noPuede() {
  const user = await getCurrentUser();
  if (!user) return { error: NextResponse.json({ error: 'no_auth' }, { status: 401 }) };
  if (user.rol !== 'admin') return { error: NextResponse.json({ error: 'Solo un administrador puede ver o cambiar esto.' }, { status: 403 }) };
  return { user };
}
const destino = (v: any) => `${String(v.id_control)}__${String(v.sucursal || '')}`;
const esFecha = (f: string) => /^\d{4}-\d{2}-\d{2}$/.test(f);

// Las ventas del día anterior y el siguiente, y cuáles de este día ya se dijo que son reales.
export async function GET(req: NextRequest) {
  const { error } = await noPuede();
  if (error) return error;
  const fecha = req.nextUrl.searchParams.get('fecha') || '';
  if (!esFecha(fecha)) return NextResponse.json({ error: 'fecha requerida' }, { status: 400 });
  try {
    const [ventas, cambios] = await Promise.all([
      readSheet<VentaDia>('Ventas'), readSheet<CambioPorFacturar>(HOJA_CAMBIOS).catch(() => [] as CambioPorFacturar[]),
    ]);
    const lados = new Set([diaCorrido(fecha, -1), diaCorrido(fecha, 1)]);
    const reales = confirmadasReales(cambios);
    return NextResponse.json({
      ventas: ventas.filter((v) => lados.has(soloDia(v.fecha))),
      reales: ventas.filter((v) => soloDia(v.fecha) === fecha && reales.has(String(v.id_venta))).map(destino),
    });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'error' }, { status: 500 });
  }
}

// "Es real": queda anotado para que Facturación no la vuelva a preguntar.
export async function POST(req: NextRequest) {
  const { user, error } = await noPuede();
  if (error) return error;
  try {
    const { fecha, destinos } = await req.json();
    if (!esFecha(String(fecha || '')) || !Array.isArray(destinos)) return NextResponse.json({ error: 'Faltan datos.' }, { status: 400 });
    const pedidos = new Set(destinos.map(String));
    const ventas = (await readSheet<VentaDia>('Ventas')).filter((v) =>
      soloDia(v.fecha) === fecha && !String(v.exportado || '').trim() && pedidos.has(destino(v)));
    for (const v of ventas) {
      await anotarCambio({
        id_venta: String(v.id_venta), fecha, id_control: String(v.id_control),
        cliente: String(v.nombre_cliente || v.id_control), sucursal: String(v.sucursal || ''),
      }, { usuario: user!.email, accion: 'real', antes: {}, despues: {}, motivo: 'Al cargarla se confirmó que no es repetida' });
    }
    return NextResponse.json({ ok: true, anotadas: ventas.length });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'error' }, { status: 500 });
  }
}
