import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { readSheet } from '@/lib/sheets';
import type { VentaDia, ClienteVenta } from '@/lib/types';
import { remitosDeFacturas, totalDe, type Remito } from '@/lib/remitos';
import { remitoPdf, nombreArchivo } from '@/lib/remitoPdf';
import { enviarRemitoPorMail, catalogoRemito } from '@/lib/remitoEnviar';
import { claveComprobante } from '@/lib/comprobantes';
import { fechaArgentinaHoy } from '@/lib/ocupacion';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

// ── Remitos de lo ya facturado ───────────────────────────────────────────────────────
//
// GET  = las facturas de los últimos días, con su remito armado. No manda nada.
// POST = genera los PDF y se los manda por mail a cada cliente.
//
// El remito sale DESPUÉS de facturar, así que la fuente es la factura emitida: lo que dice
// el remito es exactamente lo que se facturó (ver lib/remitos.ts).

const DIAS_DEFECTO = 7;
const DIAS_MAX = 30;

async function armar(dias: number): Promise<Remito[]> {
  const [ventas, clientes, arts] = await Promise.all([
    readSheet<VentaDia>('Ventas'),
    readSheet<ClienteVenta>('Clientes'),
    catalogoRemito(),
  ]);
  return remitosDeFacturas({ ventas, clientes, articulos: arts, hoy: fechaArgentinaHoy(), dias });
}

export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'no_auth' }, { status: 401 });
  if (user.rol !== 'admin') return NextResponse.json({ error: 'solo_admin' }, { status: 403 });

  const url = new URL(req.url);
  const dias = Math.min(DIAS_MAX, Math.max(1, Number(url.searchParams.get('dias')) || DIAS_DEFECTO));

  try {
    const remitos = await armar(dias);

    // Un remito puntual, para poder mirarlo antes de mandarlo. Se descarga, no se manda.
    const uno = String(url.searchParams.get('numero') || '').trim();
    if (uno) {
      const r = remitos.find((x) => claveComprobante(x.numeroFactura) === claveComprobante(uno));
      if (!r) return NextResponse.json({ error: `No se encontró la factura ${uno} en los últimos ${dias} días.` }, { status: 404 });
      const pdf = await remitoPdf(r);
      return new NextResponse(Buffer.from(pdf), {
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `inline; filename="${nombreArchivo(r)}"`,
        },
      });
    }

    return NextResponse.json({
      ok: true, dias,
      remitos: remitos.map((r) => ({
        numeroFactura: r.numeroFactura,
        fecha: r.fecha,
        cliente: r.cliente,
        sucursales: r.porSucursal.map((s) => s.sucursal),
        renglones: r.porSucursal.reduce((a, s) => a + s.lineas.length, 0),
        total: totalDe(r),
        email: r.emails.join(', '),
        emailDe: r.emailDe,
      })),
    });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'server_error' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'no_auth' }, { status: 401 });
  if (user.rol !== 'admin') return NextResponse.json({ error: 'solo_admin' }, { status: 403 });
  if (!process.env.RESEND_API_KEY) return NextResponse.json({ error: 'RESEND_API_KEY no configurada' }, { status: 500 });

  try {
    const { numeros, dias } = await req.json();
    const pedidos: string[] = Array.isArray(numeros) ? numeros.map((n: any) => String(n)) : [];
    if (!pedidos.length) return NextResponse.json({ error: 'No elegiste ninguna factura.' }, { status: 400 });

    const todos = await armar(Math.min(DIAS_MAX, Math.max(1, Number(dias) || DIAS_DEFECTO)));
    const claves = new Set(pedidos.map((n) => claveComprobante(n)));
    const aMandar = todos.filter((r) => claves.has(claveComprobante(r.numeroFactura)));

    const enviados: { numero: string; cliente: string; email: string }[] = [];
    const fallados: { numero: string; cliente: string; error: string }[] = [];

    for (const r of aMandar) {
      const env = await enviarRemitoPorMail(r);
      if (env.ok) enviados.push({ numero: r.numeroFactura, cliente: r.cliente, email: r.emails.join(', ') });
      // Sin dirección, o si Resend lo rechazó, se dice CUÁL falló: un "se enviaron 6 de 8"
      // sin nombres deja a alguien revisando ocho clientes para encontrar los dos que faltaron.
      else fallados.push({ numero: r.numeroFactura, cliente: r.cliente, error: env.error || 'no se pudo enviar' });
    }

    // Las pedidas que no se encontraron: son facturas fuera de la ventana o sin ventas
    // cargadas detrás. Decirlo evita que se cuenten como enviadas por omisión.
    const noEncontradas = pedidos.filter((n) => !aMandar.some((r) => claveComprobante(r.numeroFactura) === claveComprobante(n)));

    return NextResponse.json({ ok: true, enviados, fallados, noEncontradas });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'server_error' }, { status: 500 });
  }
}
