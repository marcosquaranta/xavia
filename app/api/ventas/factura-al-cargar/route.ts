import { NextRequest, NextResponse } from 'next/server';
import { isAdmin } from '@/lib/auth';
import { readSheet } from '@/lib/sheets';
import type { ClienteVenta } from '@/lib/types';
import { getClientesXubio } from '@/lib/xubio';
import { mailDelCliente } from '@/lib/remitos';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// ── ¿Está lista la factura que sale al cargar? ───────────────────────────────────────
//
// Hay clientes que se facturan al cargar la venta, sin esperar el remito (La Gallega: ver
// api/ventas/cargar). Esa factura sale sola, de noche, con CAE y mail al cliente — así que
// cuando algo está mal, se descubre con la factura ya emitida en AFIP.
//
// Esto revisa, sin tocar nada, las tres cosas que pueden fallar y que no se ven hasta el
// momento de emitir:
//
//   1. que la marca esté puesta en la ficha,
//   2. que el cliente exista en Xubio con ESE nombre (si no, la factura falla entera),
//   3. que tenga una dirección de mail (si no, se factura y no se le envía).
//
// Va aparte del endpoint de carga a propósito. Ahí vivía antes, y tenía dos problemas: no
// contestaba si no había una venta cargada ese día —justo lo que uno quiere probar la
// tarde anterior— y leía la hoja de Ventas entera para no usarla, lo que hacía saltar el
// límite de consultas de Google al probar dos veces seguidas.
//
// Emitir + CAE + mail no se prueba acá: eso ya se probó el 30-nov-2026 con la factura
// A-00002-00001056, que salió autorizada y llegó por mail.
export async function GET(_req: NextRequest) {
  if (!(await isAdmin())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    const fichas = await readSheet<ClienteVenta>('Clientes');
    const marcados = fichas.filter(
      (c) => String((c as any).factura_al_cargar || '').trim().toUpperCase() === 'SI',
    );

    if (!marcados.length) {
      return NextResponse.json({
        ok: true,
        listos: 0,
        problemas: ['Ningún cliente tiene puesta la marca. En Admin → Clientes de venta, "¿Cuándo se le factura?" → "Al cargar la venta, sin esperar el remito".'],
        clientes: [],
      });
    }

    // El nombre con el que se factura, comparado como lo compara el resto de la app: sin
    // acentos, sin mayúsculas y sin espacios de más.
    const norm = (x: string) => String(x || '').trim().toUpperCase()
      .normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ');
    const enXubio = await getClientesXubio().catch(() => [] as any[]);
    const nombresXubio = new Set(enXubio.map((c: any) => norm(c?.nombre)));

    const clientes = marcados.map((c) => {
      const m = mailDelCliente(c);
      const nombreXubio = String(c.nombre_xubio || c.nombre_display || '');
      return {
        id_control: String(c.id_control),
        cliente: c.nombre_display || c.nombre_xubio || String(c.id_control),
        nombreEnXubio: nombreXubio,
        estaEnXubio: nombresXubio.has(norm(nombreXubio)),
        mailDestino: m.emails.join(', ') || null,
        mailDe: m.de,
        tipoFactura: String(c.tipo_factura || ''),
      };
    });

    const problemas = [
      ...(enXubio.length ? [] : ['No se pudo leer la lista de clientes de Xubio, así que no se pudo verificar el nombre.']),
      ...clientes.filter((c) => enXubio.length && !c.estaEnXubio)
        .map((c) => `${c.cliente}: en Xubio no hay ningún cliente que se llame "${c.nombreEnXubio}". La factura fallaría.`),
      ...clientes.filter((c) => !c.mailDestino)
        .map((c) => `${c.cliente}: no tiene mail cargado. Se facturaría pero no se le enviaría.`),
    ];

    return NextResponse.json({
      ok: problemas.length === 0,
      listos: clientes.filter((c) => c.estaEnXubio && c.mailDestino).length,
      problemas,
      // Lo que va a pasar, dicho en una línea, para no tener que deducirlo de los campos.
      resumen: clientes.map((c) => `${c.cliente} → se factura al cargar`
        + `${c.estaEnXubio ? '' : ' · NO está en Xubio'}`
        + `${c.mailDestino ? ` · se envía a ${c.mailDestino}` : ' · SIN mail'}`),
      clientes,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'server_error' }, { status: 500 });
  }
}
