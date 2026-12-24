import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { lineasDeFactura, emitirNCPorImporte } from '@/lib/ncComercial';
import { lineasPorPrecio, renglonesDeFactura, type PrecioNuevo } from '@/lib/ncPorPrecio';
import { IVA_FACTURA_A } from '@/lib/estadisticasVentas';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

// ── Nota de crédito por el precio de algunos artículos ───────────────────────────────
//
// El caso: la factura salió con el precio de catálogo y hay que cobrar menos por uno o dos
// artículos —un acuerdo puntual, mercadería de calidad inferior, un precio que se pactó
// después—. La NC sale con esas líneas y por la diferencia de precio.
//
// Por qué no alcanza con la NC por importe: esa reparte el descuento entre TODOS los
// renglones. El total daría igual, pero el comprobante diría que se acreditó un poco de
// cada artículo, que no es lo que pasó y no es lo que el cliente va a controlar contra su
// factura.
//
// GET  = los renglones con el precio facturado y, si se le pasan precios, la previa de la
//        NC. No emite nada.
// POST = emite. Sale en AFIP y no se deshace.

// Los precios nuevos viajan como JSON en la query para que la previa sea un GET y no pueda
// emitir nada por error. Son pocos renglones; no hay problema de largo.
function preciosDe(texto: string | null): PrecioNuevo[] {
  if (!texto) return [];
  try {
    const x = JSON.parse(texto);
    if (!Array.isArray(x)) return [];
    return x
      .map((p: any) => ({ key: String(p?.key || ''), sucursal: String(p?.sucursal || ''), precio: Number(p?.precio) }))
      .filter((p) => p.key && Number.isFinite(p.precio) && p.precio >= 0);
  } catch { return []; }
}

export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'no_auth' }, { status: 401 });
  if (user.rol !== 'admin') return NextResponse.json({ error: 'Solo un administrador puede emitir notas de crédito.' }, { status: 403 });

  const url = new URL(req.url);
  const numero = String(url.searchParams.get('numero') || '').trim();
  // `cliente` acota a uno, cuando el mismo número figura en ventas de varios.
  const idControl = String(url.searchParams.get('cliente') || '').trim();

  const base = await lineasDeFactura(numero, idControl || undefined);
  if (!base.ok) {
    return NextResponse.json(
      { ok: false, error: base.error, clientesPosibles: base.clientesPosibles || null },
      { status: 400 },
    );
  }

  // La previa sale del MISMO cálculo que el POST. Si acá se calculara distinto, la pantalla
  // mostraría una cosa y se emitiría otra.
  // Los precios se miran y se escriben SIN IVA. Lo que viajó a Xubio en una factura A lo
  // lleva adentro, así que para mostrarlo y para volver hay que dividir y multiplicar por
  // el mismo número — y eso pasa en lib/ncPorPrecio, no acá.
  const factor = base.esA ? IVA_FACTURA_A : 1;

  const pedidos = preciosDe(url.searchParams.get('precios'));
  let previa = null as any;
  if (pedidos.length) {
    const rep = lineasPorPrecio(base.lineas, pedidos, factor);
    previa = rep.ok
      ? { ok: true, acreditar: rep.importe, porcentaje: rep.porcentaje, renglones: rep.lineas.length }
      : { ok: false, error: rep.error };
  }

  return NextResponse.json({
    ok: true,
    numero,
    importeFactura: Math.round(base.total),
    cliente: base.cliente?.nombre_display || base.cliente?.nombre_xubio || '',
    esA: !!base.esA,
    ivaFactor: factor,
    // De dónde salieron los precios: de la factura emitida, o del catálogo de hoy porque no
    // se pudo leer. Es lo primero que hay que saber antes de acreditar plata.
    preciosReales: !!base.preciosReales,
    avisoPrecios: base.avisoPrecios || '',
    renglones: renglonesDeFactura(base.lineas, factor),
    previa,
  });
}

export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'no_auth' }, { status: 401 });
  if (user.rol !== 'admin') return NextResponse.json({ error: 'Solo un administrador puede emitir notas de crédito.' }, { status: 403 });

  try {
    const { numero, precios, motivo, id_control } = await req.json();
    const nuevos: PrecioNuevo[] = Array.isArray(precios)
      ? precios
        .map((p: any) => ({ key: String(p?.key || ''), sucursal: String(p?.sucursal || ''), precio: Number(p?.precio) }))
        .filter((p) => p.key && Number.isFinite(p.precio) && p.precio >= 0)
      : [];
    if (!nuevos.length) return NextResponse.json({ error: 'No pusiste ningún precio nuevo.' }, { status: 400 });

    const r = await emitirNCPorImporte({
      numeroFactura: String(numero || ''),
      preciosNuevos: nuevos,
      motivo: String(motivo || ''),
      usuario: user.email,
      idControl: String(id_control || '').trim() || undefined,
    });
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: 400 });
    return NextResponse.json(r);
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'server_error' }, { status: 500 });
  }
}
