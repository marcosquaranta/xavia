// ── Caché local de comprobantes y cobranzas de Xubio ─────────────────────────────────
//
// Xubio devuelve como máximo 100 resultados por consulta, así que pedirle un año se
// resuelve partiendo el rango por la mitad una y otra vez hasta que cada pedazo entre en
// 100 (ver comprobantesEnRango en lib/xubio.ts). Son decenas de llamadas encadenadas: por
// eso abrir Cobranzas, o elegir un cliente para marcarle facturas, tardaba una eternidad.
//
// Es el mismo problema que ya tenía CrossChex y se resuelve igual (ver lib/fichajesCache):
// un cron le habla a Xubio una vez por día y guarda acá lo que trajo; las pantallas leen
// esta hoja, que es una lectura de Sheets normal.
//
// ── Por qué no alcanza con lo que la app ya sabe ──
//
// Tentador: la app registra sus propias ventas y sus propios cobros, ¿para qué ir a Xubio?
// Porque lo que NO pasó por la app es justamente lo que importa acá. Las facturas cargadas
// a mano en Xubio no existen del lado de la app, y —sobre todo— los cobros cargados allá
// son los que permiten dar por cubiertas las facturas viejas. Sin eso, todo cliente con
// historia aparece debiendo cientos de facturas que en realidad pagó, que es exactamente el
// estado del que se salió hace unos días.
//
// Se guarda lo mínimo que usan las pantallas, no el bean entero: el resto es ruido que
// engorda la planilla y hace más lenta justamente la lectura que se quiere rápida.

import { asegurarHoja, asegurarColumnas, readSheet, appendRowsObj, batchUpdateRows } from './sheets';
import { getComprobantes, getCobranzas, importeCobranza, getClientesXubio } from './xubio';
import { nombreClienteComprobante } from './recordatoriosCobro';

export const HOJA_COMPROBANTES = 'XubioComprobantes';
export const HEADERS_COMPROBANTES = ['transaccionid', 'fecha', 'cliente', 'tipo', 'numero', 'importe', 'actualizado', 'baja'];

export const HOJA_COBRANZAS_CACHE = 'XubioCobranzas';
export const HEADERS_COBRANZAS_CACHE = ['transaccionid', 'fecha', 'cliente', 'importe', 'cuenta', 'numero', 'actualizado'];

export interface ComprobanteCache {
  transaccionid: string | number;
  fecha: string;
  cliente: string;
  tipo: number | string;
  numero: string;
  importe: number | string;
  actualizado: string;
  // Cuándo dejó de estar en Xubio. Ver `bajasDelSnapshot`: un comprobante borrado allá deja
  // de venir en la consulta, y hasta diciembre de 2026 se quedaba acá para siempre.
  baja?: string;
}

export interface CobranzaCache {
  transaccionid: string | number;
  fecha: string;
  cliente: string;
  importe: number | string;
  // Dónde entró la plata. Es el "medio de cobro" con el que se quiere filtrar después, y no
  // se puede reconstruir del importe: una cobranza puede tener varios instrumentos (parte
  // en efectivo, parte transferencia) y en ese caso van los dos nombres.
  cuenta: string;
  numero: string;  // número de recibo, para poder encontrarlo en Xubio
  actualizado: string;
}

// El nombre de la cuenta donde entró una cobranza, tal como viene del bean.
// El nombre del cliente de una cobranza. Xubio manda el ID y nada más, así que se busca en
// el padrón; si viniera el nombre (otro endpoint, otra versión) se usa ese.
export function nombreDeCobranza(cob: any, nombres: Map<string, string>): string {
  const cl = cob?.cliente;
  if (!cl) return '';
  if (typeof cl === 'string') return cl.trim();
  const directo = String(cl.nombre || cl.name || '').trim();
  if (directo) return directo;
  const id = cl.ID ?? cl.id ?? cl.clienteId;
  return id !== undefined ? (nombres.get(String(id)) || '') : '';
}

export function cuentaDeCobranza(cob: any): string {
  const items = cob?.transaccionInstrumentoDeCobro;
  if (!Array.isArray(items)) return '';
  const nombres: string[] = [];
  for (const i of items) {
    const c = i?.cuenta;
    const n = String(typeof c === 'string' ? c : (c?.nombre || c?.name || '')).trim();
    if (n && !nombres.includes(n)) nombres.push(n);
  }
  return nombres.join(' + ');
}

const soloFecha = (v: any) => String(v || '').split(/[T ]/)[0];

// Vuelve a darle a lo cacheado la forma que devuelve la API, para que todo lo que ya
// trabaja sobre comprobantes de Xubio —facturasPorCliente, calcularSaldos, compararFacturado—
// siga funcionando sin tocarse. Si mañana hace falta un campo más, se agrega a la hoja; lo
// que no se quiere es dos formas distintas del mismo dato dando vueltas por el código.
export function comprobantesDesdeCache(filas: ComprobanteCache[], desde: string, hasta: string): any[] {
  return (filas || [])
    .filter((f) => {
      // Lo dado de baja no se devuelve: ya no está en Xubio. Ver `bajasDelSnapshot`.
      if (String(f.baja || '').trim()) return false;
      const d = soloFecha(f.fecha);
      return !!d && d >= desde && d <= hasta;
    })
    .map((f) => ({
      transaccionid: Number(f.transaccionid) || 0,
      fecha: soloFecha(f.fecha),
      cliente: { nombre: String(f.cliente || '') },
      tipo: Number(f.tipo) || 1,
      numeroDocumento: String(f.numero || ''),
      importetotal: Number(f.importe) || 0,
    }));
}

export function cobranzasDesdeCache(filas: CobranzaCache[], desde: string, hasta: string): any[] {
  return (filas || [])
    .filter((f) => {
      const d = soloFecha(f.fecha);
      return !!d && d >= desde && d <= hasta;
    })
    .map((f) => ({
      transaccionid: Number(f.transaccionid) || 0,
      fecha: soloFecha(f.fecha),
      cliente: { nombre: String(f.cliente || '') },
      numeroDocumento: String(f.numero || ''),
      // El importe ya viene sumado de los instrumentos de cobro. Se devuelve con la misma
      // forma que la API para que importeCobranza() siga dando lo mismo sobre el caché.
      transaccionInstrumentoDeCobro: [{ importe: Number(f.importe) || 0, cuenta: { nombre: String(f.cuenta || '') } }],
    }));
}

export async function leerComprobantesCache(desde: string, hasta: string): Promise<any[]> {
  const filas = await readSheet<ComprobanteCache>(HOJA_COMPROBANTES).catch(() => []);
  return comprobantesDesdeCache(filas, desde, hasta);
}

export async function leerCobranzasCache(desde: string, hasta: string): Promise<any[]> {
  const filas = await readSheet<CobranzaCache>(HOJA_COBRANZAS_CACHE).catch(() => []);
  return cobranzasDesdeCache(filas, desde, hasta);
}

export interface ResultadoSnapshot {
  comprobantes: { nuevos: number; actualizados: number; total: number; bajas: number };
  cobranzas: { nuevos: number; actualizados: number; total: number };
}

// Trae de Xubio un rango y lo guarda. Se vuelve a traer una ventana que ya se había traído
// —no solo lo nuevo— porque un comprobante se puede anular o corregir después de emitido, y
// una caché que solo crece se queda con la versión vieja para siempre.
export async function guardarSnapshotXubio(desde: string, hasta: string): Promise<ResultadoSnapshot> {
  await asegurarHoja(HOJA_COMPROBANTES, HEADERS_COMPROBANTES);
  await asegurarHoja(HOJA_COBRANZAS_CACHE, HEADERS_COBRANZAS_CACHE);
  // Columnas agregadas después de la primera versión: las filas ya guardadas las completan
  // solas la próxima vez que esa fecha entre en la ventana del snapshot.
  await asegurarColumnas(HOJA_COBRANZAS_CACHE, ['cuenta', 'numero']);
  await asegurarColumnas(HOJA_COMPROBANTES, ['baja']);
  const ahora = new Date().toISOString();

  const [comps, cobs, filasComp, filasCob] = await Promise.all([
    getComprobantes(desde, hasta),
    getCobranzas(desde, hasta).catch(() => [] as any[]),
    readSheet<ComprobanteCache>(HOJA_COMPROBANTES).catch(() => []),
    readSheet<CobranzaCache>(HOJA_COBRANZAS_CACHE).catch(() => []),
  ]);

  const res: ResultadoSnapshot = {
    comprobantes: { nuevos: 0, actualizados: 0, total: comps.length, bajas: 0 },
    cobranzas: { nuevos: 0, actualizados: 0, total: cobs.length },
  };

  const yaComp = new Set(filasComp.map((f) => String(f.transaccionid)));
  const nuevosComp: Record<string, any>[] = [];
  const updComp: { keyValue: string; updates: Record<string, any> }[] = [];
  for (const c of comps) {
    const id = String(c?.transaccionid || '');
    if (!id) continue;
    const fila = {
      transaccionid: id,
      fecha: soloFecha(c?.fecha),
      cliente: nombreClienteComprobante(c),
      tipo: Number(c?.tipo) || 1,
      numero: String(c?.numeroDocumento || '').trim(),
      importe: Number(c?.importetotal) || 0,
      actualizado: ahora,
      // Si estaba dada de baja y volvió a aparecer, deja de estarlo.
      baja: '',
    };
    if (yaComp.has(id)) { updComp.push({ keyValue: id, updates: fila }); res.comprobantes.actualizados++; }
    else { nuevosComp.push(fila); yaComp.add(id); res.comprobantes.nuevos++; }
  }

  // ── Lo que ya no está en Xubio ──────────────────────────────────────────────────────
  //
  // El caché sabía agregar y actualizar, pero no olvidar. Un comprobante borrado en Xubio
  // simplemente deja de venir en la consulta, así que la fila vieja se quedaba acá para
  // siempre y la app lo seguía mostrando como una factura abierta del cliente.
  //
  // Es lo que vio Marcos el 2-dic-2026 con Refinería (Avalle): en Xubio tiene una sola
  // factura del 26/11 y la app le mostraba tres, todas por el mismo importe. Las otras dos
  // eran la facturación duplicada de ese día, borradas en Xubio y nunca borradas acá.
  //
  // Solo se dan de baja las que caen DENTRO de la ventana que se acaba de leer: fuera de
  // ella "no vino" no significa nada. Y solo si la lectura trajo algo: una respuesta vacía
  // por un problema de Xubio no puede borrar el caché entero.
  if (comps.length) {
    const vivos = new Set(comps.map((c: any) => String(c?.transaccionid || '')));
    for (const f of filasComp) {
      const d = soloFecha(f.fecha);
      if (!d || d < desde || d > hasta) continue;
      if (String(f.baja || '').trim()) continue;
      const id = String(f.transaccionid || '');
      if (!id || vivos.has(id)) continue;
      updComp.push({ keyValue: id, updates: { baja: ahora } });
      res.comprobantes.bajas++;
    }
  }

  // El padrón de clientes, para ponerle nombre al ID que trae la cobranza. Una sola consulta
  // para todas; si falla, las cobranzas se guardan igual y sin nombre — vale muchísimo más
  // tener la cobranza con el cliente en blanco que no tenerla.
  const nombresClientes = new Map<string, string>();
  try {
    for (const cli of await getClientesXubio()) nombresClientes.set(String(cli.cliente_id), cli.nombre);
  } catch { /* se sigue sin nombres */ }

  const yaCob = new Set(filasCob.map((f) => String(f.transaccionid)));
  const nuevosCob: Record<string, any>[] = [];
  const updCob: { keyValue: string; updates: Record<string, any> }[] = [];
  for (const c of cobs) {
    const id = String(c?.transaccionid || '');
    if (!id) continue;
    const fila = {
      transaccionid: id,
      fecha: soloFecha(c?.fecha),
      cliente: nombreDeCobranza(c, nombresClientes),
      importe: importeCobranza(c),
      cuenta: cuentaDeCobranza(c),
      numero: String(c?.numeroRecibo || c?.numeroDocumento || '').trim(),
      actualizado: ahora,
    };
    if (yaCob.has(id)) { updCob.push({ keyValue: id, updates: fila }); res.cobranzas.actualizados++; }
    else { nuevosCob.push(fila); yaCob.add(id); res.cobranzas.nuevos++; }
  }

  // En lote y no de a una fila: son cientos de filas y Sheets corta por cuota por minuto.
  if (nuevosComp.length) await appendRowsObj(HOJA_COMPROBANTES, nuevosComp);
  if (updComp.length) await batchUpdateRows(HOJA_COMPROBANTES, 'transaccionid', updComp);
  if (nuevosCob.length) await appendRowsObj(HOJA_COBRANZAS_CACHE, nuevosCob);
  if (updCob.length) await batchUpdateRows(HOJA_COBRANZAS_CACHE, 'transaccionid', updCob);

  return res;
}

// ── Buscar comprobantes sin barrer Xubio ─────────────────────────────────────────────
//
// `getComprobantes` pide un rango y, como Xubio corta en 100 resultados, parte el rango a
// la mitad hasta que cada pedazo entre: con 120 días son varias rondas de llamadas
// encadenadas, diez o quince segundos. Buscar UNA factura por número no justifica eso, y
// menos dos veces en la misma operación —que es lo que pasaba al confirmar una nota de
// crédito desde el asistente: una vez al rearmar la propuesta y otra al ejecutarla
// (Marcos, 2-dic-2026: "tarda muchísimo en emitirse la NC").
//
// El caché ya tiene lo único que hace falta para encontrarla: número, tipo, fecha, importe
// y el transaccionid con el que después se pide el detalle.
//
// Si alguna no está —una factura de hoy, emitida después del último snapshot— se cae a
// Xubio como antes. Esa consulta es la lenta, pero es la correcta: no está en el caché no
// significa que no exista, y dar por inexistente una factura que sí está sería peor que
// tardar. Se acota a los últimos días, que es donde puede estar el hueco del snapshot.
const DIAS_HUECO_SNAPSHOT = 10;

export async function buscarComprobantes(
  numeros: string[], claveDe: (n: any) => string, dias = 120,
): Promise<Map<string, any>> {
  const buscadas = new Set(numeros.map((n) => claveDe(n)).filter(Boolean));
  const out = new Map<string, any>();
  if (!buscadas.size) return out;

  const hoy = new Date();
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const hasta = iso(hoy);
  const desde = iso(new Date(hoy.getTime() - dias * 86400000));

  for (const c of await leerComprobantesCache(desde, hasta)) {
    const k = claveDe(c?.numeroDocumento);
    if (k && buscadas.has(k) && !out.has(k)) out.set(k, c);
  }
  if (out.size === buscadas.size) return out;

  // El hueco: lo que el snapshot de anoche todavía no vio.
  const desdeHueco = iso(new Date(hoy.getTime() - DIAS_HUECO_SNAPSHOT * 86400000));
  const { getComprobantes } = await import('./xubio');
  for (const c of await getComprobantes(desdeHueco, hasta)) {
    const k = claveDe(c?.numeroDocumento);
    if (k && buscadas.has(k) && !out.has(k)) out.set(k, c);
  }
  if (out.size === buscadas.size) return out;

  // Sigue faltando alguna: recién ahora se barre el rango entero.
  for (const c of await getComprobantes(desde, hasta)) {
    const k = claveDe(c?.numeroDocumento);
    if (k && buscadas.has(k) && !out.has(k)) out.set(k, c);
  }
  return out;
}

// Una sola, por comodidad: es el caso de lejos más común.
export async function buscarComprobante(
  numero: string, claveDe: (n: any) => string, dias = 120,
): Promise<any | undefined> {
  return (await buscarComprobantes([numero], claveDe, dias)).get(claveDe(numero));
}
