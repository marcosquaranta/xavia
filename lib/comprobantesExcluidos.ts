// ══ Comprobantes que la app deja de contar ════════════════════════════════════════════
//
// Pedido de Marcos (3-dic-2026): "necesito también poder borrar facturas o NC de la app".
//
// Una factura emitida no se borra: está en AFIP. Lo que sí se puede es dejar de contarla
// acá, y hay casos reales donde eso es lo correcto:
//
//  · El comprobante se borró en Xubio y nuestra foto se quedó con él. Pasó en noviembre con
//    Refinería: tres facturas del 26/11 por el mismo importe, dos borradas del otro lado
//    hacía días, y la app seguía reclamando $646.000 que no existían. La caché ya aprende a
//    olvidarlas sola (ver `bajasDelSnapshot`), pero eso corrige recién al día siguiente.
//  · Está a nombre de un cliente y es de otro. Cuenta en la cuenta corriente equivocada.
//  · Es un duplicado que ya se resolvió por fuera y que acá sigue sumando.
//
// ── Por qué no alcanza con "darla por saldada" ──
//
// Son dos afirmaciones distintas. Saldada dice "esta factura está, y decidimos no
// perseguirla": baja el saldo pero el total facturado queda intacto, porque la venta
// existió. Excluida dice "esta factura no cuenta para nosotros": sale del facturado
// también. Para un comprobante que no existe, decir que se dio por saldado sería inventar
// una venta y después perdonarla.
//
// ── Por qué una hoja aparte y no la caché ──
//
// Misma razón que las correcciones de cobranzas (ver lib/cobranzasEdit.ts): la caché se
// reescribe entera desde Xubio en cada actualización, así que una marca puesta ahí duraría
// hasta la noche y después desaparecería sin dejar rastro. Eso es peor que no poder
// excluir, porque uno cree que quedó arreglado.
//
// ── Esto no toca Xubio ni AFIP ──
//
// Ni una llamada. El comprobante sigue existiendo del otro lado exactamente igual. Lo
// único que cambia es que las pantallas y los avisos de la app dejan de verlo — y como eso
// es una decisión sobre plata que se deja de reclamar, el motivo es obligatorio y se puede
// deshacer.

import { asegurarHoja, readSheet, updateRow, appendRowObj } from './sheets';
import { claveComprobante } from './comprobantes';

export const HOJA_EXCLUIDOS = 'ComprobantesExcluidos';
export const HEADERS_EXCLUIDOS = ['numero', 'motivo', 'usuario', 'fecha', 'activo', 'restaurado_por', 'restaurado_en'];

export interface ComprobanteExcluido {
  numero: string;
  motivo: string;
  usuario: string;
  fecha: string;
  // 'SI' mientras está excluido. Al restaurar pasa a '' — la fila NO se borra, para que
  // quede el rastro de que alguien lo excluyó y de por qué.
  activo: string;
  restaurado_por: string;
  restaurado_en: string;
}

export async function leerExcluidos(): Promise<ComprobanteExcluido[]> {
  return readSheet<ComprobanteExcluido>(HOJA_EXCLUIDOS).catch(() => []);
}

// Los activos, indexados por la clave normalizada: el mismo número se escribe de seis
// formas distintas y comparar el texto crudo dejaría la exclusión sin efecto.
export function mapaExcluidos(filas: ComprobanteExcluido[]): Map<string, ComprobanteExcluido> {
  const out = new Map<string, ComprobanteExcluido>();
  for (const f of filas || []) {
    if (String(f.activo || '').toUpperCase() !== 'SI') continue;
    const k = claveComprobante(f.numero);
    if (k) out.set(k, f);
  }
  return out;
}

export async function excluirComprobante(args: {
  numero: string; motivo: string; usuario: string;
}): Promise<{ ok: boolean; error?: string }> {
  const numero = String(args.numero || '').trim();
  const motivo = String(args.motivo || '').trim();
  if (!numero) return { ok: false, error: 'Falta el comprobante.' };
  // Dentro de seis meses, "por qué esta factura no cuenta" no se puede reconstruir de
  // ningún otro lado. Es el único registro que va a quedar.
  if (!motivo) return { ok: false, error: 'Escribí por qué este comprobante deja de contar.' };

  await asegurarHoja(HOJA_EXCLUIDOS, HEADERS_EXCLUIDOS);
  const previas = await leerExcluidos();
  const k = claveComprobante(numero);
  const previa = previas.find((f) => claveComprobante(f.numero) === k);
  const campos = {
    numero, motivo, usuario: args.usuario, fecha: new Date().toISOString(),
    activo: 'SI', restaurado_por: '', restaurado_en: '',
  };
  // Si ya estuvo excluido y se restauró, se reusa la fila: dos filas del mismo comprobante
  // obligarían a mirar cuál manda.
  if (previa) await updateRow(HOJA_EXCLUIDOS, 'numero', String(previa.numero), campos);
  else await appendRowObj(HOJA_EXCLUIDOS, campos);
  return { ok: true };
}

export async function restaurarComprobante(numero: string, usuario: string): Promise<{ ok: boolean; error?: string }> {
  const n = String(numero || '').trim();
  if (!n) return { ok: false, error: 'Falta el comprobante.' };
  const previas = await leerExcluidos();
  const k = claveComprobante(n);
  const previa = previas.find((f) => claveComprobante(f.numero) === k && String(f.activo || '').toUpperCase() === 'SI');
  if (!previa) return { ok: false, error: 'Ese comprobante no está excluido.' };
  await updateRow(HOJA_EXCLUIDOS, 'numero', String(previa.numero), {
    activo: '', restaurado_por: usuario, restaurado_en: new Date().toISOString(),
  });
  return { ok: true };
}
