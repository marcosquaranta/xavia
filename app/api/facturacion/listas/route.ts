import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { batchUpdateRows, filaDe } from '@/lib/sheets';
import { leerListas, borrarVentas, recuperarVenta, anotarCambio, cantidadesDe, emitirListas, leerAutomatico, guardarAutomatico } from '@/lib/facturasListasServer';
import type { VentaLista } from '@/lib/facturasListas';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

// Las facturas que esperan el OK (ver lib/facturasListas.ts). Solo admin: acá se decide qué
// sale a AFIP.
async function soloAdmin() {
  const user = await getCurrentUser();
  if (!user) return { error: NextResponse.json({ error: 'no_auth' }, { status: 401 }) };
  if (user.rol !== 'admin') return { error: NextResponse.json({ error: 'Solo un administrador puede facturar.' }, { status: 403 }) };
  return { user };
}

export async function GET() {
  const { error } = await soloAdmin();
  if (error) return error;
  try {
    const [{ hoy, listas, claves, etiqueta, cambios }, automatico] = await Promise.all([leerListas(), leerAutomatico()]);
    const desde = Date.now() - 30 * 86400000;
    return NextResponse.json({
      hoy, listas, automatico,
      productos: claves.map((key) => ({ key, label: etiqueta(key) })),
      borradas: cambios
        .filter((c) => c.accion === 'borrar' && c.estado === 'hecho' && Date.parse(c.fecha_hora) >= desde)
        .sort((a, b) => String(b.fecha_hora).localeCompare(String(a.fecha_hora)))
        .map((c) => {
          let antes: Record<string, number> = {};
          try { antes = JSON.parse(String(c.antes || '{}')); } catch { /* se muestra sin detalle */ }
          return {
            id: c.id, fecha: String(c.fecha).slice(0, 10), cliente: c.cliente, sucursal: c.sucursal, usuario: c.usuario, motivo: c.motivo,
            detalle: Object.entries(antes).map(([k, n]) => `${n} ${etiqueta(k)}`).join(' · '),
          };
        }),
    });
  } catch (e: any) {
    console.error('[facturacion/listas]', e);
    return NextResponse.json({ error: e?.message || 'error' }, { status: 500 });
  }
}

// `ventas` son las que se vieron en la pantalla, con su firma: si las cantidades cambiaron
// desde entonces —el reparto corrigió, o alguien las editó— esa no se toca y se avisa.
export async function POST(req: NextRequest) {
  const { user, error } = await soloAdmin();
  if (error) return error;
  try {
    const body = await req.json();
    const accion = String(body?.accion || '');

    if (accion === 'modo') {
      if (typeof body?.automatico !== 'boolean') return NextResponse.json({ error: 'No entendí el modo.' }, { status: 400 });
      await guardarAutomatico(body.automatico);
      return NextResponse.json({ ok: true });
    }

    if (accion === 'recuperar') {
      const r = await recuperarVenta(String(body?.id || ''));
      return r.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: r.error }, { status: 409 });
    }

    const pedidas: { id_venta: string; firma: string }[] = (Array.isArray(body?.ventas) ? body.ventas : [])
      .map((v: any) => ({ id_venta: String(v?.id_venta || ''), firma: String(v?.firma || '') }));
    if (!pedidas.length) return NextResponse.json({ error: 'No vino ninguna venta.' }, { status: 400 });

    const { listas, ventas, claves } = await leerListas();
    const items: VentaLista[] = [];
    const avisos: string[] = [];
    for (const p of pedidas) {
      const l = listas.find((x) => x.id_venta === p.id_venta);
      if (!l) { avisos.push('Una venta ya no está en la lista: se facturó o se borró desde otro lado.'); continue; }
      const nombre = `${l.cliente}${l.sucursal && l.sucursal !== l.cliente ? ` (${l.sucursal})` : ''}`;
      if (l.firma !== p.firma) { avisos.push(`${nombre}: cambió desde que la viste. No se tocó; revisala de nuevo.`); continue; }
      // Una dudosa sale solo si se la pidió sabiendo que lo es. Cubre la pantalla que quedó
      // abierta mientras aparecía el motivo.
      if (accion === 'emitir' && l.grupo === 'dudosa' && !body?.dudosas) {
        avisos.push(`${nombre}: no se emitió. ${l.motivos.map((m) => m.texto).join(' ')}`); continue;
      }
      items.push(l);
    }
    if (!items.length) return NextResponse.json({ error: avisos.join('\n') || 'No quedó nada para hacer.' }, { status: 409 });

    if (accion === 'borrar') {
      await borrarVentas(items, ventas, claves, user!.email, String(body?.motivo || '').slice(0, 200));
      return NextResponse.json({ ok: true, borradas: items.length, avisos });
    }

    if (accion === 'editar') {
      const l = items[0];
      const v = ventas.find((x) => String(x.id_venta) === l.id_venta)!;
      const antes = cantidadesDe(v, claves);
      const updates: Record<string, number> = {};
      for (const [k, n] of Object.entries(body?.cantidades || {})) {
        const q = Number(n);
        if (!claves.includes(k) || !Number.isFinite(q) || q < 0) return NextResponse.json({ error: 'Hay una cantidad que no es válida.' }, { status: 400 });
        updates[k] = q;
      }
      const despues = Object.fromEntries(Object.entries({ ...antes, ...updates }).filter(([, n]) => n > 0));
      if (!Object.keys(despues).length) return NextResponse.json({ error: 'Quedaría sin nada. Si no va, usá Borrar.' }, { status: 400 });
      await anotarCambio(l, { usuario: user!.email, accion: 'editar', antes, despues, motivo: '' });
      await batchUpdateRows('Ventas', 'id_venta', [{ keyValue: l.id_venta, fila: filaDe(v), updates }]);
      return NextResponse.json({ ok: true, avisos });
    }

    if (accion !== 'emitir') return NextResponse.json({ error: 'No entendí qué hacer.' }, { status: 400 });

    const { emitidas, errores } = await emitirListas(items, ventas);
    return NextResponse.json({ ok: true, emitidas, errores, avisos });
  } catch (e: any) {
    console.error('[facturacion/listas]', e);
    return NextResponse.json({ error: e?.message || 'error' }, { status: 500 });
  }
}
