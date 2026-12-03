import { leerComprobantesCache, leerCobranzasCache } from './xubioCache';
import { getComprobantes, getCobranzas } from './xubio';
import { leerExcluidos, mapaExcluidos } from './comprobantesExcluidos';
import { claveComprobante } from './comprobantes';

// Comprobantes y cobranzas para MIRAR (no para facturar): salen de la caché local que llena
// el cron diario, y solo se le pide a Xubio si la caché está vacía.
//
// El respaldo existe para el único caso en que importa: el día que se estrena esto, antes de
// que el cron corra por primera vez. Sin él la pantalla aparecería vacía y parecería que se
// perdieron las facturas. Una vez que la caché tiene datos no se consulta más a Xubio desde
// las pantallas, que es todo el punto: Xubio corta en 100 resultados por consulta y un año
// se resuelve con decenas de llamadas encadenadas.
//
// OJO: esto es para leer. Emitir una factura o registrar un cobro le sigue hablando a Xubio
// directo, y tiene que seguir siendo así — ahí lo que importa es el estado real de este
// instante, no una foto de esta mañana.
// ── Los comprobantes excluidos a mano salen de acá ───────────────────────────────────
//
// El filtro va en esta función y no en cada pantalla a propósito. Las facturas que se
// miran las leen ocho lugares —la cuenta corriente, las impagas, los reclamos, el informe
// de facturación, el aviso de cobro en la entrega— y si cada uno decidiera por su cuenta,
// excluir una factura la sacaría de una pantalla y la dejaría en las otras. Eso ya pasó
// con las cobranzas sacadas a mano, que el libro mayor seguía sumando.
//
// `incluirExcluidos` es para UNA pantalla: la que tiene que poder mostrarlas tachadas y
// ofrecer deshacer. Ahí llegan marcadas con `excluido` y `motivoExcluido`, no mezcladas.
export async function comprobantesParaMirar(
  desde: string, hasta: string, opciones: { incluirExcluidos?: boolean } = {},
): Promise<any[]> {
  const cache = await leerComprobantesCache(desde, hasta).catch(() => [] as any[]);
  const base = cache.length ? cache : await getComprobantes(desde, hasta).catch(() => [] as any[]);

  const excl = mapaExcluidos(await leerExcluidos());
  if (!excl.size) return base;

  const salida: any[] = [];
  for (const c of base) {
    const e = excl.get(claveComprobante(c?.numeroDocumento ?? c?.numero));
    if (!e) { salida.push(c); continue; }
    if (opciones.incluirExcluidos) {
      salida.push({ ...c, excluido: true, motivoExcluido: String(e.motivo || '') });
    }
  }
  return salida;
}

export async function cobranzasParaMirar(desde: string, hasta: string): Promise<any[]> {
  const cache = await leerCobranzasCache(desde, hasta).catch(() => [] as any[]);
  if (cache.length) return cache;
  return getCobranzas(desde, hasta).catch(() => [] as any[]);
}
