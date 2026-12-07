import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser, isAdmin } from '@/lib/auth';
import { leerResumenDeImagen, type ImagenResumen } from '@/lib/resumenDesdeImagen';

// Pasar una captura o un PDF del resumen a texto, para que entre al mismo cuadro de pegado
// de siempre. Devuelve TEXTO y no gastos: ver el comentario de lib/resumenDesdeImagen.ts.
//
// Solo admin: los gastos son plata.
export const maxDuration = 120;

// El límite del pedido. Un resumen de tarjeta son una o dos páginas; más que esto es que
// alguien subió el PDF del año y la llamada va a fallar igual, más caro y más tarde.
const MAX_BYTES = 12 * 1024 * 1024;

export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'no_auth' }, { status: 401 });
  if (!(await isAdmin())) return NextResponse.json({ error: 'solo_admin' }, { status: 403 });

  try {
    const { imagenes } = await req.json();
    const lista: ImagenResumen[] = Array.isArray(imagenes) ? imagenes.slice(0, 6) : [];
    if (!lista.length) return NextResponse.json({ error: 'sin_imagenes' }, { status: 400 });
    const bytes = lista.reduce((a, i) => a + Math.round(String(i?.base64 || '').length * 0.75), 0);
    if (bytes > MAX_BYTES) {
      return NextResponse.json({ error: 'El archivo es muy grande. Subí el resumen del mes, no el del año.' }, { status: 413 });
    }

    const r = await leerResumenDeImagen(lista.map((i) => ({
      nombre: String(i?.nombre || ''), base64: String(i?.base64 || ''), tipo: String(i?.tipo || ''),
    })));
    if (r.error) return NextResponse.json({ error: r.error }, { status: 502 });
    return NextResponse.json({ ok: true, texto: r.texto, comentario: r.comentario });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'server_error' }, { status: 500 });
  }
}
