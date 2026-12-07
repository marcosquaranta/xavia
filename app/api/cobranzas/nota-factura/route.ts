import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { readSheet, appendRowObj, updateRow, asegurarHoja, asegurarColumnas } from '@/lib/sheets';
import { HOJA_NOTAS, HEADERS_NOTAS, type NotaCreditoRegistrada } from '@/lib/notaCredito';
import { claveComprobante } from '@/lib/comprobantes';

export const dynamic = 'force-dynamic';

// ── Decir a qué factura va una nota de crédito ───────────────────────────────────────
//
// Para las notas que se emitieron directo en Xubio: están en los comprobantes, el cliente
// las descuenta del pago, y la app no sabe de qué factura son porque Xubio no guarda ese
// vínculo de forma que se pueda leer (ver notasHuerfanas.ts).
//
// Esto NO toca Xubio ni emite nada: escribe en la hoja de la app el vínculo que faltaba.
// A partir de ahí la factura figura por lo que de verdad hay que cobrar en todas las
// pantallas, porque todas preguntan lo mismo (correccionesFactura.ts).
//
// El importe no se toma de lo que mande la pantalla: el que vale es el de Xubio, y se lee
// de nuevo del comprobante al restar. Acá se guarda solo para poder mostrarlo.
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'no_auth' }, { status: 401 });
  if (user.rol !== 'admin') return NextResponse.json({ error: 'Solo un administrador puede asignar una nota de crédito.' }, { status: 403 });

  try {
    const { numero_nc, numero_factura, id_control, cliente, importe, fecha, mover } = await req.json();
    const nc = String(numero_nc || '').trim();
    const fact = String(numero_factura || '').trim();
    if (!nc) return NextResponse.json({ error: 'Falta el número de la nota de crédito.' }, { status: 400 });
    if (!fact) return NextResponse.json({ error: 'Falta la factura a la que se aplica.' }, { status: 400 });
    if (claveComprobante(nc) === claveComprobante(fact)) {
      return NextResponse.json({ error: 'La nota y la factura no pueden ser el mismo comprobante.' }, { status: 400 });
    }

    await asegurarHoja(HOJA_NOTAS, HEADERS_NOTAS);
    await asegurarColumnas(HOJA_NOTAS, ['mail_enviado', 'importe_neto']).catch(() => null);

    const filas = await readSheet<NotaCreditoRegistrada>(HOJA_NOTAS).catch(() => []);
    const ya = filas.find((f) => claveComprobante(f?.numero_nc) === claveComprobante(nc));

    // Si ya hay una fila de esta nota, se le completa la factura en vez de agregar otra:
    // dos filas de la misma nota la restarían dos veces.
    if (ya) {
      // Moverla es cambiar de cuál factura se descuenta, no cuánto debe el cliente: el
      // total es el mismo. Se pide explícito igual —`mover`— porque la pantalla tiene que
      // haber dicho de dónde sale, y porque una reasignación silenciosa haría que una
      // factura que figuraba corregida vuelva a su importe sin que nadie lo haya pedido.
      const actual = String(ya.numero_factura || '').trim();
      if (claveComprobante(actual)) {
        if (!mover) {
          return NextResponse.json({
            error: `${nc} ya está aplicada a ${actual}.`, yaEn: actual,
          }, { status: 409 });
        }
        if (claveComprobante(actual) === claveComprobante(fact)) {
          return NextResponse.json({ ok: true, numero_nc: nc, numero_factura: fact, via: 'sin cambios' });
        }
      }
      await updateRow(HOJA_NOTAS, 'numero_nc', String(ya.numero_nc), {
        numero_factura: fact,
        id_control: String(id_control || ya.id_control || ''),
        usuario: user.email,
        estado: 'emitida',
      });
      return NextResponse.json({
        ok: true, numero_nc: nc, numero_factura: fact,
        via: actual ? 'movida' : 'completada', desde: actual,
      });
    }

    await appendRowObj(HOJA_NOTAS, {
      numero_nc: nc,
      numero_factura: fact,
      id_control: String(id_control || ''),
      cliente: String(cliente || ''),
      fecha: String(fecha || '').split(/[T ]/)[0],
      importe: Math.abs(Math.round(Number(importe) || 0)),
      cae: '',
      mail_enviado: '',
      transaccionid: '',
      detalle: 'Emitida en Xubio — asignada a la factura desde la app',
      usuario: user.email,
      fecha_carga: new Date().toISOString(),
      estado: 'emitida',
    });

    return NextResponse.json({ ok: true, numero_nc: nc, numero_factura: fact, via: 'agregada' });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'server_error' }, { status: 500 });
  }
}
