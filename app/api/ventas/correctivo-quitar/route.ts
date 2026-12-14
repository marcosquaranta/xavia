import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { updateRowDonde } from '@/lib/sheets';
import { HOJA_NOTAS } from '@/lib/notaCredito';
import { HOJA_FACT_CORRECCION } from '@/lib/facturaCorreccion';

export const dynamic = 'force-dynamic';

// ── Sacar de la cuenta una nota de crédito o una factura por corrección ──────────────
//
// Para qué existe: el 12-dic-2026 salieron DOS notas de crédito idénticas a Refinería por
// la misma entrega que faltó (A-82 y A-83, $112.710 cada una, 52 segundos de diferencia:
// el celular reenvió la confirmación del reparto antes de que la primera terminara). Marcos
// borró una en Xubio y en la app no tenía dónde: la hoja seguía restando las dos y el
// cliente figuraba con $112.710 de crédito que no existe.
//
// Qué hace y qué NO hace. NO toca Xubio, no anula nada en AFIP, no emite ni borra
// comprobantes. Escribe `estado = anulada` en la fila de la app, que es exactamente la
// marca que ya miran `facturasConNota` (lib/notaCredito.ts) y lib/correccionesFactura.ts
// para decidir si una factura está corregida y por cuánto. Desde que queda anulada, la
// deuda del cliente vuelve a contar sin ella en todas las pantallas, porque todas
// preguntan por el mismo lado.
//
// La fila NO se borra: queda con el rastro de que existió y de que se sacó. Una fila
// borrada no se puede auditar, y acá lo que se está moviendo es plata que se le cobra o no
// se le cobra a un cliente.
//
// Por qué la clave es `transaccionid` y no el número. Hay tres filas con el número
// A-00002-00000073 (quedaron de un intento que se repitió el 30-nov-2026). Con el número
// solo, updateRow se queda con la primera y uno termina anulando una que estaba bien.
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'no_auth' }, { status: 401 });
  if (user.rol !== 'admin') {
    return NextResponse.json({ error: 'Solo un administrador puede sacar un comprobante de la cuenta.' }, { status: 403 });
  }

  try {
    const { tipo, numero, transaccionid, deshacer } = await req.json();
    const num = String(numero || '').trim();
    const tx = String(transaccionid || '').trim();
    if (!num) return NextResponse.json({ error: 'Falta el número del comprobante.' }, { status: 400 });
    if (!tx) {
      return NextResponse.json({
        error: 'Esa fila no tiene id de transacción de Xubio, así que no se puede distinguir de otra con el mismo número. Hay que tocarla en la planilla.',
      }, { status: 400 });
    }

    const esNC = String(tipo || 'nc') === 'nc';
    const hoja = esNC ? HOJA_NOTAS : HOJA_FACT_CORRECCION;
    const columna = esNC ? 'numero_nc' : 'numero_nuevo';
    const estado = deshacer ? 'emitida' : 'anulada';

    const ok = await updateRowDonde(hoja, columna, num, { columna: 'transaccionid', valor: tx }, { estado });
    if (!ok) return NextResponse.json({ error: `No se encontró ${num} en ${hoja}.` }, { status: 404 });

    return NextResponse.json({
      ok: true, numero: num, estado,
      mensaje: deshacer
        ? `${num} vuelve a contar.`
        : `${num} ya no se descuenta de la cuenta del cliente. En Xubio no se tocó nada: si todavía está emitida allá, hay que anularla ahí también.`,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
