// ── Lo facturado y lo que quedó sin facturar ─────────────────────────────────────────
//
// Los tipos y el agrupado de la pantalla de historial. Viven acá y no en la ruta porque los
// usan tres lugares: la API que arma la pantalla, el aviso por mail de lo que quedó sin
// facturar, y la sección de alertas de Ventas. Tres lecturas distintas de la misma cosa es
// exactamente cómo se termina con tres definiciones de "está sin facturar".

// Las cuatro columnas de siempre ya salen agrupadas aparte (rúcula y lechuga suman sus
// variedades, los kg suman la columna vieja y las dos nuevas). Todo lo demás —albahaca,
// ensaladas, microgreens, lo que se dé de alta mañana— va al bolsón de `otros`.
export const KEYS_ROLLUP = new Set([
  'rucula', 'lechuga_crespa', 'hoja_roble',
  'rucula_kg', 'lechuga_kg', 'lechuga_kg_crespa', 'lechuga_kg_roble',
]);

export interface EntradaExpCliente {
  id_exportacion: string; fecha: string; fecha_exportacion: string; cliente: string; id_control: string;
  // Las sucursales que entraron en esa factura. La línea sigue siendo por cliente —así se
  // factura—, pero sin esto no se puede filtrar por sucursal, que es como se busca cuando
  // el reclamo viene de una sucursal puntual.
  sucursales: string[];
  rucula: number; lechuga: number; rucula_kg: number; lechuga_kg: number;
  otros: Record<string, number>;
}

export interface EntradaPend {
  fecha: string;
  id_control: string;
  cliente: string;
  filas: number;
  sucursales: string[];
  rucula: number; lechuga: number; rucula_kg: number; lechuga_kg: number;
  otros: Record<string, number>;
  // Las facturas que SÍ salieron a ese cliente ese mismo día. Es la primera pregunta cuando
  // aparece algo sin facturar: casi siempre el cliente se facturó en otra tanda y lo que
  // quedó suelto es una fila cargada dos veces. Sin este dato hay que ir a buscarlo a la
  // otra tabla y cruzarlo a ojo.
  facturadoMismoDia: { id_exportacion: string; fecha_exportacion: string }[];
  // Se marcó para facturar (exportado = PENDIENTE) pero Xubio no llegó a emitirla. No está
  // facturada: se reintenta desde Facturación.
  marcada?: boolean;
  // Todavía le toca al reparto. No es algo que haya quedado sin facturar: es el estado
  // normal mientras el camión está en la calle. Ver `esperaElReparto`.
  espera?: boolean;
  // Cuándo se cargó esta venta: el día siempre, la hora solo en las filas nuevas (ver
  // VentaDia.momento_carga). Es la diferencia entre "entró a la mañana y el reparto todavía
  // no confirmó" y "entró a las 16:40, con el cierre de las 14 ya pasado".
  fecha_carga?: string;
  momento_carga?: number;
  // La ficha del cliente dice que no se le factura hasta la mañana siguiente
  // (`comprobante_diferido`, ver `esperaLaManana` en lib/facturacionEmitir.ts). No quedó
  // colgada: está esperando a propósito, y la pasada de las 8 la va a emitir sola. Sin esto
  // aparecía en la lista de las que hay que mirar, que es exactamente al revés.
  diferido?: boolean;
  // El cierre de las 14 de mañana la va a levantar sola: entra en la ventana de arrastre
  // (ver `atrasadasSinFacturar` en lib/entregas.ts). Fuera de esa ventana no la toma nadie
  // y hay que facturarla a mano. No es lo mismo y no se dice igual.
  arrastre?: boolean;
}

// ══ Lo que espera al reparto NO es lo que quedó sin facturar ══════════════════════════
//
// Desde que la factura sale después de la entrega (ver lib/entregas.ts), una venta de hoy
// sin facturar es lo esperable casi todo el día: se carga a la mañana, el repartidor
// confirma a media mañana y recién ahí sale la factura; lo que nadie confirmó se factura
// solo a las 14.
//
// Mezcladas en una sola lista, esas filas normales hacen bulto arriba de todo —son las más
// nuevas— y empujan hacia abajo las que de verdad hay que mirar. Marcos lo pidió así
// (3-dic-2026): "todas estas facturas no se emitieron pero porque están esperando la regla
// del repartidor... deberíamos diferenciar esas de las que no se emitieron por otro
// problema".
//
// ── Por qué el día de ayer ya no espera a nadie ──
//
// El cierre de las 14 (app/api/cron/cierre-entregas) solo mira las ventas cuya fecha es
// HOY. Una venta que quedó sin confirmar y sin facturar en un día anterior no la vuelve a
// tomar nadie: se quedó ahí. Por eso la raya no es "¿la confirmó el reparto?" sino "¿ya
// pasó su cierre?".

// Las 14 h de Argentina. El cron está programado a las 17 UTC, que es la misma hora.
export const HORA_CIERRE_ENTREGAS = 14;

export function horaArgentina(momento: Date = new Date()): number {
  return Number(new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Argentina/Buenos_Aires', hour: 'numeric', hour12: false,
  }).format(momento));
}

// `hora` se pasa para que la decida el servidor una sola vez: el reloj del navegador puede
// estar en otro huso y decir que ya pasó el cierre cuando el camión todavía está saliendo.
export function esperaElReparto(
  p: { fecha: string; marcada?: boolean }, hoy: string, hora: number,
): boolean {
  // Ya salió del circuito del reparto: está en la cola de Xubio, que es otro problema.
  if (p.marcada) return false;
  const f = String(p.fecha || '');
  if (!f) return false;
  // Cargada para un día que todavía no llegó.
  if (f > hoy) return true;
  // El cierre de ese día ya pasó y no vuelve.
  if (f < hoy) return false;
  return hora < HORA_CIERRE_ENTREGAS;
}

// Suma al acumulador lo cargado en los artículos que no son de las cuatro columnas fijas.
// Solo lo que tiene cantidad: una venta de rúcula no tiene por qué arrastrar quince ceros.
export function otrosDeVenta(v: any, keys: string[], acc: Record<string, number>): Record<string, number> {
  for (const k of keys) {
    const n = Number(v?.[k]) || 0;
    if (n) acc[k] = (acc[k] || 0) + n;
  }
  return acc;
}

// Cuántos días pasaron desde una fecha ISO hasta otra.
export function diasEntreISO(desde: string, hasta: string): number {
  const a = new Date(String(desde) + 'T12:00:00').getTime();
  const b = new Date(String(hasta) + 'T12:00:00').getTime();
  return Number.isFinite(a) && Number.isFinite(b) ? Math.round((b - a) / 86400000) : 0;
}
