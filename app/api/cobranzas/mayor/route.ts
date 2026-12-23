import { NextRequest, NextResponse } from 'next/server';
import { isAdmin } from '@/lib/auth';
import { readSheet } from '@/lib/sheets';
import { sumarDias } from '@/lib/recordatoriosCobro';
import { fechaArgentinaHoy } from '@/lib/ocupacion';
import { comprobantesParaMirar, cobranzasParaMirar } from '@/lib/xubioLectura';
import { leerSaldadas } from '@/lib/facturasSaldadas';
import { leerAjustes } from '@/lib/ajusteFactura';
import { leerNotas } from '@/lib/notaCredito';
import { mayorDeCliente } from '@/lib/mayorDeCliente';
import { leerEdiciones } from '@/lib/cobranzasEdit';
import { HOJA_COBROS, type CobroRegistrado } from '@/lib/cobros';
import type { ClienteVenta } from '@/lib/types';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// ── El libro mayor de un cliente, a pedido ───────────────────────────────────────────
//
// A pedido y no precargado: el detalle de todos los clientes es exactamente lo que hacía
// lenta la pantalla de Cobranzas —el peso no está en calcularlo sino en transferirlo— y
// el mayor se mira de a un cliente por vez, cuando hay algo que discutir.
//
// La ventana son los mismos 365 días que usa el resto de la pantalla. No es estético: lo
// que se da por cubierto se calcula imputando los cobros de la factura más vieja a la más
// nueva, y con otra ventana se ven otros cobros y otras facturas. Dos vistas de la misma
// pantalla contradiciéndose es peor que cualquiera de las dos sola.
export async function GET(req: NextRequest) {
  if (!(await isAdmin())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const url = new URL(req.url);
  const idControl = url.searchParams.get('id_control') || '';
  if (!idControl) return NextResponse.json({ error: 'Falta el cliente.' }, { status: 400 });
  const dias = Math.min(365, Math.max(30, Number(url.searchParams.get('dias')) || 365));

  try {
    const clientes = await readSheet<ClienteVenta>('Clientes');
    const cli = clientes.find((c) => String(c.id_control) === idControl);
    if (!cli) return NextResponse.json({ error: 'No se encontró el cliente.' }, { status: 404 });

    const hoy = fechaArgentinaHoy();
    const desde = sumarDias(hoy, -dias);
    const [comps, cobranzas, saldadasFilas, ajustesRaw, notasRaw, ediciones, cobrosApp] = await Promise.all([
      // Con los excluidos adentro, marcados: esta es la pantalla donde se los ve
      // tachados y se los puede volver a poner. En el resto de la app no llegan.
      comprobantesParaMirar(desde, hoy, { incluirExcluidos: true }),
      cobranzasParaMirar(desde, hoy),
      leerSaldadas(),
      leerAjustes(),
      leerNotas(),
      // Las correcciones a mano sobre las cobranzas de Xubio. El mayor las ignoraba: una
      // cobranza sacada de la lista en "Cobranzas del mes" seguia sumando aca, asi que las
      // dos pantallas decian cosas distintas del mismo movimiento.
      leerEdiciones(),
      readSheet<CobroRegistrado>(HOJA_COBROS).catch(() => [] as CobroRegistrado[]),
    ]);

    const mayor = mayorDeCliente({
      cliente: cli, comps, cobranzas, saldadas: saldadasFilas, ajustes: ajustesRaw,
      notas: notasRaw, ediciones, cobrosApp, desde, hoy,
    });
    return NextResponse.json({ ok: true, cliente: cli.nombre_display || cli.nombre_xubio, dias, ...mayor });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'No se pudo armar el libro mayor.' }, { status: 500 });
  }
}
