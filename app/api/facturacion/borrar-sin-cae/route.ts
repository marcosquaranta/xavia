import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { readSheet } from '@/lib/sheets';
import { claveComprobante } from '@/lib/comprobantes';
import { borrarComprobanteVenta, leerComprobante } from '@/lib/xubio';
import type { VentaDia } from '@/lib/types';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Borra de Xubio una factura A que se emitió de más y que todavía NO tiene CAE. Con CAE ya
// existe para ARCA y no se borra: se anula con una nota de crédito.
//
// Pide el id Y el número, y los dos tienen que ser del mismo comprobante. Tampoco borra una
// factura que alguna venta tenga anotada como suya: esa venta quedaría sin factura.
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'no_auth' }, { status: 401 });
  if (user.rol !== 'admin') return NextResponse.json({ error: 'Solo un administrador puede borrar comprobantes.' }, { status: 403 });
  const no = (error: string) => NextResponse.json({ error }, { status: 400 });
  try {
    const { numero, transaccionid } = await req.json();
    const id = Number(transaccionid) || 0;
    const clave = claveComprobante(String(numero || ''));
    if (!id || !clave) return no('Faltan el número y el id del comprobante.');

    const c = await leerComprobante(id);
    if (!c) return no('Xubio no devolvió ese comprobante.');
    if (claveComprobante(String(c.numeroDocumento || '')) !== clave) return no(`Ese id es de ${c.numeroDocumento}, no de ${numero}.`);
    if (Number(c.tipo) !== 1 || !/^A/i.test(String(c.numeroDocumento))) return no('Solo se borran facturas A.');
    if (String(c.CAE || c.cae || '').trim()) return no('Ya tiene CAE: hay que anularla con una nota de crédito.');

    const ventas = await readSheet<VentaDia>('Ventas');
    if (ventas.some((v) => claveComprobante(String(v.exportado || '')) === clave)) {
      return no('Hay ventas anotadas en esa factura: no se borra.');
    }

    const r = await borrarComprobanteVenta(id);
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: 502 });
    console.warn(`[borrar-sin-cae] ${user.email} borró ${c.numeroDocumento} (${id}), $${c.importetotal}`);
    return NextResponse.json({ ok: true, numero: c.numeroDocumento, importe: c.importetotal });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'Error' }, { status: 500 });
  }
}
