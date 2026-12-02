import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { accionPorNombre, huella, type Propuesta } from '@/lib/asistente/acciones';
import { fechaArgentinaHoy } from '@/lib/ocupacion';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

// ── Ejecutar lo que el asistente propuso ─────────────────────────────────────────────
//
// Esto es lo único del asistente que escribe, y solo se llega acá apretando el botón de
// una propuesta. El modelo no puede llamarlo: no es una herramienta suya.
//
// ── Lo que NO se acepta: el payload ──
//
// La pantalla manda la acción y los MISMOS argumentos que se le mostraron, más la huella
// de la propuesta que se vio. El servidor vuelve a armar la propuesta desde cero y la
// compara. Si no coincide —la factura ya tenía una nota, la venta se corrigió en el
// medio— no se ejecuta: se devuelve la propuesta nueva para que la persona la mire.
//
// Confiar en lo que vuelve del navegador sería dejar que el importe de una nota de
// crédito se edite con las herramientas del navegador. La huella no es seguridad por sí
// sola —se recalcula todo igual— pero es lo que convierte "cambió algo" en una pregunta
// en vez de en una sorpresa.
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'no_auth' }, { status: 401 });

  try {
    const body = await req.json();
    const nombre = String(body?.accion || '');
    const accion = accionPorNombre(nombre, user.rol);
    // Si el rol no la tiene, para este usuario esa acción no existe. Mismo criterio que
    // las herramientas: el permiso no se discute con el modelo ni con el navegador.
    if (!accion) return NextResponse.json({ error: 'Esa acción no está disponible.' }, { status: 403 });

    const args = body?.args && typeof body.args === 'object' ? body.args : {};

    let propuesta: Propuesta;
    try {
      propuesta = await accion.proponer(args, fechaArgentinaHoy());
    } catch (e: any) {
      return NextResponse.json({ error: e?.message || 'No se pudo preparar la acción.' }, { status: 400 });
    }

    const vista = String(body?.huella || '');
    if (vista && vista !== huella(propuesta)) {
      return NextResponse.json({
        ok: false,
        cambio: true,
        propuesta,
        error: 'Cambió algo desde que te lo mostré. Mirá cómo queda ahora y confirmá de nuevo.',
      }, { status: 409 });
    }

    const r = await accion.ejecutar(args, user.email);
    if (!r.ok) return NextResponse.json({ error: r.error || 'No se pudo hacer.' }, { status: 400 });
    return NextResponse.json({ ok: true, mensaje: r.mensaje });
  } catch (e: any) {
    console.error('[api/asistente/ejecutar]', e);
    return NextResponse.json({ error: e?.message || 'server_error' }, { status: 500 });
  }
}
