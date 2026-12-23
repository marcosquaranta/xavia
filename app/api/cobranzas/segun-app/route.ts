import { NextRequest, NextResponse } from 'next/server';
import { isAdmin } from '@/lib/auth';
import { readSheet } from '@/lib/sheets';
import { comprobantesParaMirar } from '@/lib/xubioLectura';
import { nombreClienteComprobante, sumarDias } from '@/lib/recordatoriosCobro';
import { fechaArgentinaHoy } from '@/lib/ocupacion';
import { clavesDeVenta } from '@/lib/clavesVenta';
import { leerNotas } from '@/lib/notaCredito';
import { notasDeLaCuenta } from '@/lib/notasHuerfanas';
import { saldoSegunApp } from '@/lib/saldoSegunApp';
import type { ClienteVenta, PrecioVenta, VentaDia } from '@/lib/types';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const norm = (s: any) => String(s || '').toLowerCase().normalize('NFD')
  .replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');

// ── Lo entregado contra lo facturado, para un cliente ────────────────────────────────
//
// La cuenta corriente se arma con Xubio y así tiene que quedar (ver lib/saldoSegunApp.ts).
// Esto no la reemplaza: la contrasta contra la planilla de Ventas, que es lo único que
// sabe qué salió de la planta.
//
// Ventana corta a propósito. La cuenta corriente mira 365 días porque tiene que arrastrar
// deuda vieja; esto busca otra cosa —que lo de estos días esté facturado— y con un año de
// ventana entran todos los huecos ya conocidos y el número deja de significar algo.
export async function GET(req: NextRequest) {
  if (!(await isAdmin())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const url = new URL(req.url);
  const idControl = url.searchParams.get('id_control') || '';
  if (!idControl) return NextResponse.json({ error: 'Falta el cliente.' }, { status: 400 });
  const dias = Math.min(365, Math.max(7, Number(url.searchParams.get('dias')) || 90));

  try {
    const hoy = fechaArgentinaHoy();
    const desde = sumarDias(hoy, -dias);

    const [clientes, ventas, precios, claves, notasRaw] = await Promise.all([
      readSheet<ClienteVenta>('Clientes'),
      readSheet<VentaDia>('Ventas'),
      readSheet<PrecioVenta>('Precios').catch(() => [] as PrecioVenta[]),
      clavesDeVenta(),
      leerNotas(),
    ]);
    const cli = clientes.find((c) => String(c.id_control) === idControl);
    if (!cli) return NextResponse.json({ error: 'No se encontró el cliente.' }, { status: 404 });

    const app = saldoSegunApp(ventas, precios, cli, claves, desde, hoy);

    // Lo facturado del otro lado. Las notas de crédito se restan: una factura anulada por
    // NC no es mercadería facturada, y dejarlas afuera hacía que un cliente con una
    // corrección figurara facturado de más contra lo que entregó.
    const comps = await comprobantesParaMirar(desde, hoy);
    const k = norm(cli.nombre_xubio || cli.nombre_display);
    const delCliente = comps.filter((c: any) => norm(nombreClienteComprobante(c)) === k);
    const facturas = delCliente.filter((c: any) => Number(c?.tipo) === 1)
      .reduce((a: number, c: any) => a + (Number(c?.importetotal) || 0), 0);
    // Con las que emitió la app hoy, que todavía no están en la foto de Xubio.
    const notas = notasDeLaCuenta(delCliente, notasRaw).reduce((a, n) => a + n.importe, 0);
    const facturado = Math.round(facturas - notas);

    return NextResponse.json({
      ok: true,
      cliente: cli.nombre_display || cli.nombre_xubio,
      dias,
      ...app,
      facturado,
      facturasXubio: Math.round(facturas),
      notasXubio: Math.round(notas),
      // Lo entregado menos lo facturado. Positivo = salió mercadería que no se facturó.
      // Negativo = se facturó más de lo que salió (un comprobante duplicado, por ejemplo).
      diferencia: app.entregado - facturado,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'server_error' }, { status: 500 });
  }
}
