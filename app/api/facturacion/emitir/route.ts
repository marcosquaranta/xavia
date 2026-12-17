import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { emitirPendientes } from '@/lib/facturacionEmitir';
import { readSheet } from '@/lib/sheets';
import type { VentaDia } from '@/lib/types';

export const dynamic = 'force-dynamic';
// ── Por qué 300 y no el default ───────────────────────────────────────────────────────
//
// Esta ruta no tenía tope propio, así que corría con el de la plataforma. Emitir una
// factura son varias llamadas a Xubio en fila —cliente, comprobante, CAE, mail— y cuando
// Xubio va lento el pedido se corta DESPUÉS de que la factura salió. Ahí el navegador no
// recibe nada, la pantalla no puede confirmar, y lo natural es apretar de nuevo.
//
// Subir el techo no arregla una Xubio lenta, pero saca del medio el corte que convierte una
// emisión buena en un error aparente. El 17-dic-2026 pasó con la NC de La Gallega (salió
// dos veces) y con la factura de Mamina (salió, y la pantalla dijo que no había nada).
export const maxDuration = 300;

// Emite a Xubio las ventas acumuladas (PENDIENTE), una factura por cliente.
// Body opcional { idControls: string[] } para facturar solo esos clientes, o
// { pares: [{ id_control, fecha }] } para facturar día por día — una factura por fecha.
// Sirve como reintento manual para lo que no se haya podido emitir automáticamente
// al cargar ventas (ej. cliente no encontrado en Xubio).
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'no_auth' }, { status: 401 });
    // Plata = solo admin, igual que la pantalla. Cerrar la pantalla y dejar la API abierta
    // no cierra nada: la pantalla es una cortina, la API es la puerta.
  if (user.rol !== 'admin') return NextResponse.json({ error: 'Solo un administrador puede ver o cambiar esto.' }, { status: 403 });
  try {
    let idControls: string[] | null = null;
    let pares: { id_control: string; fecha: string }[] = [];
    // Claves que el que factura ya vio advertidas y autorizó a mano (ver
    // lib/facturaDuplicada.ts). Llegan de un click en la pantalla, nunca de un default.
    let permitirDuplicados: string[] = [];
    try {
      const body = await req.json();
      if (Array.isArray(body?.idControls)) idControls = body.idControls.map(String);
      if (Array.isArray(body?.permitirDuplicados)) permitirDuplicados = body.permitirDuplicados.map(String);
      if (Array.isArray(body?.pares)) {
        pares = body.pares
          .map((p: any) => ({ id_control: String(p?.id_control || ''), fecha: String(p?.fecha || '') }))
          .filter((p: any) => p.id_control && p.fecha);
      }
    } catch {}

      // Un click de Marcos manda sobre el diferido: "esta sale ahora" es una decision,
      // no un olvido. Ver `esperaLaManana` en lib/facturacionEmitir.ts.
    const { emitidas, errores } = await emitirPendientes(idControls, { pares, permitirDuplicados, incluirDiferidos: true });
    if (!emitidas.length && !errores.length) {
      // ── "No hay ventas seleccionadas" casi nunca es lo que pasó ────────────────────
      //
      // Ese mensaje era verdad desde adentro —no quedaba nada en PENDIENTE— y mentira desde
      // afuera: lo más común es que la emisión anterior SÍ haya salido y el pedido se haya
      // cortado antes de contestar. Quien lo leía entendía "no se hizo nada" y volvía a
      // apretar, que es exactamente lo que no hay que hacer con un comprobante fiscal.
      //
      // Así que antes de contestar se mira qué les pasó a esas ventas. Si ya tienen
      // comprobante, la respuesta no es un error: es la confirmación que no llegó a tiempo.
      const ventas = await readSheet<VentaDia>('Ventas').catch(() => [] as VentaDia[]);
      const dia = (v: any) => String(v?.fecha || '').split(/[T ]/)[0];
      const pedidas = ventas.filter((v) => {
        const exp = String(v.exportado || '').trim();
        if (!exp || exp === 'PENDIENTE') return false;
        if (pares.length) return pares.some((p) => p.id_control === String(v.id_control) && p.fecha === dia(v));
        if (idControls) return idControls.includes(String(v.id_control));
        return false;
      });
      const numeros = Array.from(new Set(pedidas.map((v) => String(v.exportado).trim())));
      if (numeros.length) {
        return NextResponse.json({
          ok: true, emitidas: [], errores: [], yaEstaban: numeros,
          mensaje: numeros.length === 1
            ? `Esa venta ya está facturada: ${numeros[0]}. Salió en el intento anterior — la pantalla no llegó a confirmarlo. No hace falta volver a emitir.`
            : `Esas ventas ya están facturadas (${numeros.join(', ')}). Salieron en el intento anterior — la pantalla no llegó a confirmarlo. No hace falta volver a emitir.`,
        });
      }
      return NextResponse.json({ error: 'No hay ventas seleccionadas para facturar' }, { status: 400 });
    }
    return NextResponse.json({ ok: true, emitidas, errores });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'Error' }, { status: 500 });
  }
}
