// ══ La respuesta del cliente vuelve al mismo aviso ════════════════════════════════════
//
// Le preguntamos al cliente a qué facturas aplicar su pago (ver consultaImputacion.ts). El
// cliente contesta. Esa respuesta cae en administracion@, que es la casilla que Gmail
// reenvía al webhook de la bandeja, así que entraba por el mismo camino que un aviso de
// pago nuevo: la IA la leía, encontraba el total de la tabla que nosotros mismos le
// habíamos mandado citada abajo, y dejaba una fila de cobro fantasma por ese importe.
//
// Peor que el ruido: la respuesta quedaba desconectada del pago que la motivó. Alguien
// tenía que acordarse de que había preguntado, encontrar el aviso original y cruzarlos a
// mano. Marcos lo preguntó de entrada (2-dic-2026): "¿a quién se lo contesta, y que no se
// pierda esa respuesta, no?".
//
// ── Cómo se reconoce ──
//
// El asunto del mail que mandamos lleva una etiqueta `[XV-<id del aviso>]`. Los clientes de
// correo conservan el asunto al responder (con "Re:" adelante), así que la etiqueta vuelve
// sola. No depende de que el cliente cite nada ni de leer encabezados que Resend puede no
// pasar.
//
// Con la etiqueta se sabe DOS cosas, y las dos importan:
//  · si el remitente es una dirección nuestra, es nuestra propia copia volviendo por el
//    reenvío ciego de Gmail: se descarta sin gastar un token.
//  · si es cualquier otro, es la respuesta del cliente: se guarda en el aviso original.
//
// No se imputa nada solo. Lo que diga el cliente es texto escrito por un tercero: se
// guarda, se muestra y una persona decide. Lo mismo que vale para un aviso de pago.

import { updateRow, asegurarColumnas } from './sheets';
import { HOJA_BANDEJA } from './bandejaCobranzas';
import { esDireccionNuestra } from './recordatoriosCobro';
import { comprobantesDeTexto } from './avisosPago';

export const COLS_RESPUESTA = ['respuesta', 'respuesta_fecha', 'respuesta_de'];

// La etiqueta que viaja en el asunto y vuelve en la respuesta.
export function etiquetaConsulta(idItem: string): string {
  return `[XV-${String(idItem || '').trim()}]`;
}

export function itemDeAsunto(asunto: string): string {
  const m = String(asunto || '').match(/\[XV-([A-Za-z0-9_-]+)\]/);
  return m ? m[1] : '';
}

export interface RespuestaGuardada {
  idItem: string;
  propia: boolean;            // era nuestra propia copia, no una respuesta
  comprobantes: string[];     // las facturas que nombra, si nombra alguna
  guardada: boolean;
  // Si los números de arriba se pueden usar para imputar sola. Ver `SEPARABLE`.
  confiable: boolean;
  error?: string;
}

// El texto de una respuesta, sin la parte citada. Casi todos los clientes de correo pegan
// el mail original abajo, y ahí está la tabla entera de facturas: dejarla haría que la
// celda guarde tres pantallas de lo que nosotros mismos escribimos y que lo único que
// importa —las dos líneas que escribió el cliente— quede enterrado.
//
// Se corta en la primera marca de cita. Si no se encuentra ninguna, se guarda todo: cortar
// de más sería perder la respuesta, que es justo lo que esto viene a evitar.
const MARCAS_CITA = [
  /^\s*El .+ escribi[óo]:/mi,
  /^\s*On .+ wrote:/mi,
  /^\s*-{2,}\s*(Mensaje original|Original Message|Forwarded message)/mi,
  /^\s*De:\s.+\nEnviado:/mi,
  /^\s*From:\s.+\nSent:/mi,
];

export function textoDeRespuesta(texto: string): string {
  let t = String(texto || '');
  let corte = t.length;
  for (const re of MARCAS_CITA) {
    const m = t.match(re);
    if (m && m.index !== undefined && m.index < corte) corte = m.index;
  }
  // Las líneas que empiezan con ">" son cita en texto plano.
  const limpio = t.slice(0, corte)
    .split('\n').filter((l) => !/^\s*>/.test(l)).join('\n')
    .trim();
  return limpio || t.trim();
}

// Lo que cabe en una celda sin volverla ilegible. El texto completo del mail sigue estando
// en la casilla; acá va lo que hay que leer para decidir.
const MAX_RESPUESTA = 1500;

// Hasta acá se da por separada la respuesta de la cita. Ver `confiable`.
const SEPARABLE = 600;

export async function guardarRespuestaConsulta(args: {
  idItem: string;
  texto: string;
  remitente: string;
}): Promise<RespuestaGuardada> {
  const idItem = String(args.idItem || '').trim();
  const base: RespuestaGuardada = { idItem, propia: false, comprobantes: [], guardada: false, confiable: false };
  if (!idItem) return { ...base, error: 'La etiqueta no trae el aviso.' };

  // Nuestra propia copia volviendo. No es una respuesta de nadie.
  if (esDireccionNuestra(String(args.remitente || ''))) return { ...base, propia: true };

  const limpio = textoDeRespuesta(args.texto).slice(0, MAX_RESPUESTA);
  // Las facturas que nombra.
  const comprobantes = comprobantesDeTexto(limpio);

  // ── Cuándo esos números sirven para imputar sola ─────────────────────────────────
  //
  // El mail que le mandamos lleva la tabla con TODAS sus facturas impagas. Si la cita no se
  // pudo separar, esos números quedan adentro de `limpio` y parecerían dichos por el
  // cliente cuando en realidad los escribimos nosotros.
  //
  // Una respuesta de verdad es corta: "sí, son la 1048 y la 1052". Si lo que quedó después
  // de sacar la cita sigue siendo largo, es que no se pudo separar — se guarda igual, se
  // muestra igual, pero no se imputa sola. Que una persona lo mire es barato; imputar un
  // cobro contra la lista que mandamos nosotros no se ve hasta el reclamo.
  const confiable = limpio.length <= SEPARABLE && comprobantes.length > 0;

  try {
    await asegurarColumnas(HOJA_BANDEJA, COLS_RESPUESTA);
    // Las facturas que nombró pasan a la columna del aviso. Es lo que lee el registro
    // automático para saber qué dice pagar este cobro, y ahora quien lo dice es el cliente
    // contestando —el dato más directo que puede tener este aviso—. Nada se imputa por
    // escribirlas: lo que decide es la verificación de autoCobro (que existan, que sean de
    // este cliente, que estén abiertas y que sumen exacto).
    const campos: Record<string, any> = {
      respuesta: limpio,
      respuesta_fecha: new Date().toISOString(),
      respuesta_de: String(args.remitente || '').slice(0, 200),
    };
    if (confiable) campos.comprobantes = comprobantes.join(',');
    const ok = await updateRow(HOJA_BANDEJA, 'id_item', idItem, campos);
    return { ...base, comprobantes, confiable, guardada: ok, error: ok ? undefined : 'No se encontró ese aviso en la bandeja.' };
  } catch (e: any) {
    return { ...base, comprobantes, confiable, error: e?.message || 'No se pudo guardar la respuesta.' };
  }
}
