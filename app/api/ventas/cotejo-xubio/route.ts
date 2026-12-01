import { NextRequest, NextResponse } from 'next/server';
import { isAdmin } from '@/lib/auth';
import { readSheet } from '@/lib/sheets';
import type { VentaDia, ClienteVenta } from '@/lib/types';
import { getComprobantes } from '@/lib/xubio';
import { cotejar, type FacturaApp } from '@/lib/cotejoXubio';
import { fechaArgentinaHoy } from '@/lib/ocupacion';
import { nombreClienteVisible } from '@/lib/clientes';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

// ── Cotejar lo facturado contra Xubio, desde la pantalla ─────────────────────────────
//
// Devuelve las tres listas (ver lib/cotejoXubio.ts) para el rango pedido. Es de solo
// lectura: no corrige nada ni escribe ningún número. Lo que hace es dejar de obligar a
// comparar dos pantallas a ojo.

const DIAS_DEFECTO = 90;
const DIAS_MAX = 365;

const norm = (x: any) => String(x || '').trim().toUpperCase()
  .normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ');

export async function GET(req: NextRequest) {
  if (!(await isAdmin())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const url = new URL(req.url);
  const dias = Math.min(DIAS_MAX, Math.max(1, Number(url.searchParams.get('dias')) || DIAS_DEFECTO));
  // Acotar a un cliente. Del lado de la app es el id_control; del lado de Xubio hay que
  // ir por el nombre con el que se factura, que es lo único que trae el comprobante.
  const idControl = String(url.searchParams.get('cliente') || '').trim();

  try {
    const hoy = fechaArgentinaHoy();
    const desde = new Date(Date.parse(`${hoy}T12:00:00Z`) - dias * 86400000).toISOString().slice(0, 10);

    const [ventas, clientes, comps] = await Promise.all([
      readSheet<VentaDia>('Ventas'),
      readSheet<ClienteVenta>('Clientes').catch(() => [] as ClienteVenta[]),
      getComprobantes(desde, hoy).catch(() => null),
    ]);
    // Sin Xubio no se puede cotejar nada, y devolver listas vacías se leería como "está
    // todo bien", que es la conclusión opuesta a la verdadera.
    if (comps === null) {
      return NextResponse.json({ error: 'No se pudo leer Xubio. Probá de nuevo en un rato.' }, { status: 502 });
    }

    const porId = new Map(clientes.map((c) => [String(c.id_control), c]));
    const nombreXubioDe = (id: string) => norm(porId.get(id)?.nombre_xubio || porId.get(id)?.nombre_display || '');

    const app: FacturaApp[] = [];
    for (const v of ventas) {
      const numero = String(v.exportado || '').trim();
      // PENDIENTE y FACTURADO no son números de comprobante: son estados de la cola.
      if (!numero || numero.toUpperCase() === 'PENDIENTE' || numero.toUpperCase() === 'FACTURADO') continue;
      if (idControl && String(v.id_control) !== idControl) continue;
      const c = porId.get(String(v.id_control));
      app.push({
        numero,
        fecha: String(v.fecha || ''),
        idControl: String(v.id_control || ''),
        cliente: c ? nombreClienteVisible(c) : String(v.nombre_cliente || v.id_control || ''),
      });
    }

    // Con un cliente elegido, del lado de Xubio se filtra por el nombre con el que se le
    // factura. Si la ficha no tiene ese nombre no se filtra nada y se dice: filtrar por un
    // nombre vacío dejaría la lista de Xubio en cero y parecería que no falta nada.
    const nombre = idControl ? nombreXubioDe(idControl) : '';
    const xubio = nombre
      ? comps.filter((c: any) => norm(c?.cliente?.nombre) === nombre)
      : comps;

    const r = cotejar({ app, xubio, desde, hasta: hoy });
    return NextResponse.json({
      ok: true,
      ...r,
      cliente: idControl || '',
      avisoCliente: idControl && !nombre
        ? 'Ese cliente no tiene cargado el nombre con el que se factura en Xubio, así que la lista de Xubio no se pudo acotar a él.'
        : '',
    });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'server_error' }, { status: 500 });
  }
}
