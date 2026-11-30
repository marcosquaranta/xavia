import { NextRequest, NextResponse } from 'next/server';
import { isAdmin } from '@/lib/auth';
import { readSheet } from '@/lib/sheets';
import type { ClienteVenta } from '@/lib/types';
import { getClientesXubio, matchClienteXubio, comprobantesAsociables } from '@/lib/xubio';
import { claveComprobante } from '@/lib/comprobantes';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// ── Por qué una nota de crédito sale sin comprobante asociado ────────────────────────
//
// La NC manda `comprobanteAsociado` con el transaccionid de la factura, que se busca por
// número entre los comprobantes asociables del cliente (ver idDeFacturaParaAsociar). Si esa
// búsqueda no encuentra nada, la NC sale igual pero sin vincular, y ARCA después la rechaza.
//
// Hasta ahora, cuando eso pasaba, no había forma de saber POR QUÉ: si Xubio no devolvía la
// lista, si la factura no estaba en ella, o si estaba con el número escrito de otra forma.
// Esto muestra las tres cosas. Solo lectura: no emite ni cambia nada.
//
//   /api/xubio/asociables?cliente=<id_control>&numero=A-00002-00001055
export async function GET(req: NextRequest) {
  if (!(await isAdmin())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    const url = new URL(req.url);
    const idControl = String(url.searchParams.get('cliente') || '').trim();
    const numero = String(url.searchParams.get('numero') || '').trim();
    if (!idControl) return NextResponse.json({ error: 'Falta ?cliente=<id_control>' }, { status: 400 });

    const clientes = await readSheet<ClienteVenta>('Clientes');
    const cli = clientes.find((c) => String(c.id_control) === idControl);
    if (!cli) return NextResponse.json({ error: `No existe el cliente ${idControl} en la hoja.` }, { status: 404 });

    const nombreLocal = String(cli.nombre_xubio || cli.nombre_display || '');
    const clientesXubio = await getClientesXubio();
    const clienteId = matchClienteXubio(nombreLocal, clientesXubio);
    if (!clienteId) {
      return NextResponse.json({
        ok: false,
        motivo: 'El cliente de la app no matchea con ninguno de Xubio por nombre.',
        nombreLocal,
      });
    }

    const lista = await comprobantesAsociables(clienteId, 1);
    const clave = claveComprobante(numero);
    const encontrado = clave ? lista.find((c) => claveComprobante(c.numeroComprobante) === clave) : undefined;

    return NextResponse.json({
      ok: true,
      cliente: { id_control: idControl, nombreLocal, clienteIdXubio: clienteId },
      numeroBuscado: numero,
      claveBuscada: clave,
      // Si la lista viene vacía, el problema es de Xubio o del cliente, no del número.
      cuantosDevuelveXubio: lista.length,
      encontrado: encontrado || null,
      // Las últimas, con su clave normalizada al lado: con esto se ve de una si el número
      // está escrito de otra forma o si directamente no es de este cliente.
      ultimos: lista.slice(-15).map((c) => ({
        idComprobante: c.idComprobante,
        numeroComprobante: c.numeroComprobante,
        clave: claveComprobante(c.numeroComprobante),
      })),
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'server_error' }, { status: 500 });
  }
}
