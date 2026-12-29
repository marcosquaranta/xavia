import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { batchUpdateRows, filaDe } from '@/lib/sheets';
import { leerVentasConIdsUnicos } from '@/lib/ventasIds';
import { emitirPendientes } from '@/lib/facturacionEmitir';
import { leerListas } from '@/lib/facturasListasServer';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const soloDia = (f: any) => String(f || '').split(/[T ]/)[0];

// ══ "Facturar así" ════════════════════════════════════════════════════════════════════
//
// Emitir ya, con lo que está cargado, sin esperar a que el reparto confirme ni a que den
// las 14. Es exactamente lo que hace el cierre de las 14 (app/api/cron/cierre-entregas),
// adelantado a mano por alguien que ya sabe que esa entrega salió tal cual.
//
// Pedido de Marcos (3-dic-2026), junto con separar lo que espera al reparto de lo que
// quedó sin facturar: ver la lista y no poder hacer nada desde ahí obliga a ir a otra
// pantalla a repetir la misma decisión.
//
// ── Por qué marca PENDIENTE antes de emitir ──
//
// `emitirPendientes` es por donde salen TODAS las facturas de la app, y solo mira las
// filas que están en 'PENDIENTE'. Marcarlas acá y llamarla es el mismo camino que usan la
// carga de ventas, la confirmación del reparto y el cierre de las 14. Un atajo que emitiera
// por su cuenta sería una segunda forma de facturar, con su propio criterio de precios,
// numeración y duplicados.
//
// ── Lo que NO hace ──
//
// No registra una entrega. Nadie confirmó nada: se factura lo cargado, igual que a las 14.
// Inventar una entrega "validada" acá sería escribir que el repartidor dijo algo que no
// dijo, y es justo el dato con el que después se miran las diferencias.
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'no_auth' }, { status: 401 });
  // Esto emite comprobantes en AFIP. Misma puerta que el resto de la facturación.
  if (user.rol !== 'admin') return NextResponse.json({ error: 'Solo un administrador puede facturar.' }, { status: 403 });

  try {
    const body = await req.json().catch(() => ({}));
    const pares = (Array.isArray(body?.pares) ? body.pares : [])
      .map((p: any) => ({ id_control: String(p?.id_control || ''), fecha: soloDia(p?.fecha) }))
      .filter((p: any) => p.id_control && p.fecha);
    // Claves `id_control||fecha` que el que factura ya vio advertidas como posible carga
    // repetida y autorizó a mano. Llegan de un click, nunca de un default.
    const permitirDuplicados: string[] = Array.isArray(body?.permitirDuplicados)
      ? body.permitirDuplicados.map(String) : [];
    if (!pares.length) return NextResponse.json({ error: 'No vino ninguna venta para facturar.' }, { status: 400 });

    // Lo dudoso se decide en Facturación, con el motivo a la vista. Esta puerta es para lo
    // que está bien.
    const { listas } = await leerListas();
    const dudosas = listas.filter((l) => l.grupo === 'dudosa'
      && pares.some((p: any) => p.id_control === l.id_control && p.fecha === l.fecha)
      && !permitirDuplicados.includes(`${l.id_control}||${l.fecha}`));
    if (dudosas.length) {
      return NextResponse.json({
        error: 'No se emitió nada. Revisalo en Facturación: '
          + dudosas.map((l) => `${l.cliente}${l.sucursal && l.sucursal !== l.cliente ? ` (${l.sucursal})` : ''} — ${l.motivos.map((m) => m.texto).join(' ')}`).join(' · '),
      }, { status: 409 });
    }

    const ventas = await leerVentasConIdsUnicos();
    const pedidos = new Set(pares.map((p: any) => `${p.id_control}||${p.fecha}`));
    const filas = new Map(ventas.map((v) => [String(v.id_venta), v]));

    // Solo lo que todavía no salió. Una fila ya facturada no se vuelve a mandar aunque la
    // pantalla esté vieja: el que mira una lista de hace diez minutos no tiene por qué
    // emitir dos veces.
    const aMarcar = ventas.filter((v) =>
      !String(v.exportado || '').trim()
      && pedidos.has(`${String(v.id_control)}||${soloDia(v.fecha)}`));
    if (!aMarcar.length) {
      return NextResponse.json({
        error: 'Esas ventas ya no están sin facturar: o salieron recién, o están en la cola de Xubio. Actualizá la pantalla.',
      }, { status: 409 });
    }

    await batchUpdateRows('Ventas', 'id_venta', aMarcar.map((v) => ({
      keyValue: String(v.id_venta),
      fila: filaDe(filas.get(String(v.id_venta))),
      updates: { exportado: 'PENDIENTE' },
    })));

      // Un click de Marcos manda sobre el diferido: "esta sale ahora" es una decision,
      // no un olvido. Ver `esperaLaManana` en lib/facturacionEmitir.ts.
    const { emitidas, errores } = await emitirPendientes(null, { pares, permitirDuplicados, incluirDiferidos: true });
    return NextResponse.json({ ok: true, emitidas, errores, marcadas: aMarcar.length, usuario: user.email });
  } catch (e: any) {
    console.error('[api/ventas/facturar-ahora]', e);
    return NextResponse.json({ error: e?.message || 'server_error' }, { status: 500 });
  }
}
