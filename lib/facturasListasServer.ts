// ══ Las facturas que esperan el OK: lectura, corrección y descarte ════════════════════
//
// La cuenta vive en lib/facturasListas.ts. Acá está el acceso a la planilla.

import { readSheet, batchUpdateRows, appendRowObj, asegurarHoja, updateRow, filaDe } from './sheets';
import { leerVentasConIdsUnicos } from './ventasIds';
import { leerEntregas } from './entregasServer';
import { clavesDeVenta } from './clavesVenta';
import { leerArticulosExtra } from './articulosVenta';
import { LABELS_LARGOS } from './articulos';
import { esperaLaManana, emitirPendientes } from './facturacionEmitir';
import { claveEntrega, HOJA_ENTREGAS } from './entregas';
import { fechaArgentinaHoy } from './ocupacion';
import { facturasListas, firmaDe, type VentaLista } from './facturasListas';
import type { VentaDia, ClienteVenta, PrecioVenta } from './types';

// Todo lo que se corrige o se borra desde la pantalla queda acá, con lo que decía antes: es
// lo que permite recuperar una venta borrada por error.
export const HOJA_CAMBIOS = 'CambiosPorFacturar';
const HEADERS_CAMBIOS = [
  'id', 'fecha_hora', 'usuario', 'accion', 'id_venta', 'fecha', 'id_control', 'cliente',
  'sucursal', 'antes', 'despues', 'motivo', 'estado',
];
export interface CambioPorFacturar {
  id: string; fecha_hora: string; usuario: string; accion: 'editar' | 'borrar' | 'real' | string;
  id_venta: string; fecha: string; id_control: string; cliente: string; sucursal: string;
  antes: string; despues: string; motivo: string; estado: 'hecho' | 'recuperado' | string;
}

const leerJson = (s: any): Record<string, number> => {
  try { const o = JSON.parse(String(s || '{}')); return o && typeof o === 'object' ? o : {}; } catch { return {}; }
};

// Las que al cargarlas se dijo que son reales. Si después se borró, esa respuesta ya no vale.
export function confirmadasReales(cambios: CambioPorFacturar[]): Set<string> {
  const ultima = new Map<string, CambioPorFacturar>();
  for (const c of cambios) {
    if (c.accion !== 'real' && !(c.accion === 'borrar' && c.estado === 'hecho')) continue;
    const u = ultima.get(String(c.id_venta));
    if (!u || String(c.fecha_hora) >= String(u.fecha_hora)) ultima.set(String(c.id_venta), c);
  }
  return new Set([...ultima.values()].filter((c) => c.accion === 'real').map((c) => String(c.id_venta)));
}

export async function leerListas() {
  const [ventas, clientes, precios, entregas, claves, extras, cambios] = await Promise.all([
    leerVentasConIdsUnicos(),
    readSheet<ClienteVenta>('Clientes'),
    readSheet<PrecioVenta>('Precios'),
    leerEntregas(),
    clavesDeVenta(),
    leerArticulosExtra().catch(() => []),
    readSheet<CambioPorFacturar>(HOJA_CAMBIOS).catch(() => [] as CambioPorFacturar[]),
  ]);
  const largos: Record<string, string> = {
    ...LABELS_LARGOS, rucula_kg: 'Rúcula (kg)', lechuga_kg: 'Lechuga (kg)',
    lechuga_kg_crespa: 'Lechuga crespa (kg)', lechuga_kg_roble: 'Lechuga roble (kg)',
  };
  for (const a of extras) if (a.key) largos[a.key] = a.labelLargo || a.label || a.key;
  const etiqueta = (k: string) => largos[k] || k;
  const hoy = fechaArgentinaHoy();
  const listas = facturasListas({
    ventas, clientes, precios, entregas, claves, hoy, etiqueta, salenSolas: (c) => esperaLaManana(c),
    reales: confirmadasReales(cambios),
  });

  // ── La venta tiene que decir lo que dijo el reparto ──
  //
  // Si alguien pisó las cantidades después de la confirmación —una pantalla vieja abierta que
  // guarda sola—, la factura saldría con lo cargado y no con lo entregado. Una corrección
  // hecha a propósito desde esta pantalla no se marca.
  const porEntrega = new Map(entregas.map((e) => [claveEntrega(e.fecha, e.id_control, e.sucursal), e]));
  for (const l of listas) {
    if (!l.confirmada) continue;
    const editada = cambios.some((c) => c.accion === 'editar' && String(c.id_venta) === l.id_venta && firmaDe(leerJson(c.despues), claves) === l.firma);
    if (editada) continue;
    const e = porEntrega.get(claveEntrega(l.fecha, l.id_control, l.sucursal));
    const v = ventas.find((x) => String(x.id_venta) === l.id_venta) as any;
    for (const x of e?.lineas || []) {
      if (x.id_venta !== l.id_venta || (Number(v?.[x.key]) || 0) === x.entregado) continue;
      l.motivos.push({ tipo: 'rara', texto: `El reparto dijo ${x.entregado} ${etiqueta(x.key)} y la venta dice ${Number(v?.[x.key]) || 0}.` });
      l.grupo = 'dudosa';
    }
  }
  return { hoy, ventas, clientes, claves, etiqueta, cambios, listas };
}

// ── Manual o automático ──
//
// Arranca en manual. Marcos (29-dic-2026): "si voy bien un tiempo y no hay errores vuelvo al
// automático full". En automático, a las 14 salen solas las correctas y las que nadie
// confirmó, como antes; las dudosas esperan el OK igual, que es lo que faltaba antes.
// Cualquier valor que no sea SI es manual.
export const CLAVE_AUTOMATICO = 'facturacion_automatica';

export async function leerAutomatico(): Promise<boolean> {
  const filas = await readSheet<{ clave: string; valor: any }>('Configuracion').catch(() => []);
  return String(filas.find((f) => String(f.clave).trim() === CLAVE_AUTOMATICO)?.valor || '').trim().toUpperCase() === 'SI';
}

export async function guardarAutomatico(si: boolean): Promise<void> {
  const valor = si ? 'SI' : 'NO';
  if (await updateRow('Configuracion', 'clave', CLAVE_AUTOMATICO, { valor })) return;
  await appendRowObj('Configuracion', { clave: CLAVE_AUTOMATICO, valor, descripcion: 'SI: a las 14 las facturas salen solas, menos las dudosas. NO: todas esperan el OK.' });
}

// Emite estas ventas y ninguna otra. La usan la pantalla y el automático.
export async function emitirListas(items: VentaLista[], ventas: VentaDia[]) {
  const ids = new Set(items.map((l) => l.id_venta));
  const filas = new Map(ventas.map((v) => [String(v.id_venta), v]));
  await batchUpdateRows('Ventas', 'id_venta', [...ids].map((id) => ({
    keyValue: id, fila: filaDe(filas.get(id)), updates: { exportado: 'PENDIENTE' },
  })));
  const { emitidas, errores } = await emitirPendientes(null, { idsVenta: [...ids] });

  const despues = (await readSheet<VentaDia>('Ventas')).filter((v) => ids.has(String(v.id_venta)));
  // Las que ni se llegaron a mandar a Xubio (falta el cliente, no coincide el nombre)
  // vuelven a la lista. Las otras quedan en la cola: si Xubio no contestó, la factura pudo
  // haber salido igual, y devolverlas acá sería invitar a emitirla dos veces.
  const vuelven = new Set(errores.filter((e) => e.noSalio).flatMap((e) => e.idsVenta || []));
  const aVolver = despues.filter((v) => v.exportado === 'PENDIENTE' && vuelven.has(String(v.id_venta)));
  if (aVolver.length) await batchUpdateRows('Ventas', 'id_venta', aVolver.map((v) => ({
    keyValue: String(v.id_venta), fila: filaDe(v), updates: { exportado: '' },
  })));
  await anotarFacturaEnEntregas(despues).catch((e) => console.error('[facturasListas] entregas:', e));
  return { emitidas, errores };
}

export async function anotarCambio(l: Pick<VentaLista, 'id_venta' | 'fecha' | 'id_control' | 'cliente' | 'sucursal'>, args: {
  usuario: string; accion: 'editar' | 'borrar' | 'real'; antes: Record<string, number>; despues: Record<string, number>; motivo: string;
}): Promise<void> {
  await asegurarHoja(HOJA_CAMBIOS, HEADERS_CAMBIOS);
  await appendRowObj(HOJA_CAMBIOS, {
    id: `CF-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
    fecha_hora: new Date().toISOString(), usuario: args.usuario, accion: args.accion,
    id_venta: l.id_venta, fecha: l.fecha, id_control: l.id_control, cliente: l.cliente, sucursal: l.sucursal,
    antes: JSON.stringify(args.antes), despues: JSON.stringify(args.despues), motivo: args.motivo, estado: 'hecho',
  });
}

export function cantidadesDe(v: any, claves: string[]): Record<string, number> {
  const o: Record<string, number> = {};
  for (const k of claves) { const n = Number(v?.[k]) || 0; if (n > 0) o[k] = n; }
  return o;
}

// Borrar = dejar la venta en cero, que es como la app entiende una venta borrada: sale sola
// de las estadísticas, del stock y de las alertas. Primero se anota lo que decía; si esa
// anotación falla, no se borra nada.
export async function borrarVentas(items: VentaLista[], ventas: VentaDia[], claves: string[], usuario: string, motivo: string): Promise<void> {
  for (const l of items) {
    const v = ventas.find((x) => String(x.id_venta) === l.id_venta);
    if (!v) continue;
    const antes = cantidadesDe(v, claves);
    await anotarCambio(l, { usuario, accion: 'borrar', antes, despues: {}, motivo: motivo || l.motivos.map((m) => m.texto).join(' ') });
    await batchUpdateRows('Ventas', 'id_venta', [{
      keyValue: l.id_venta, fila: filaDe(v), updates: Object.fromEntries(Object.keys(antes).map((k) => [k, 0])),
    }]);
  }
}

export async function recuperarVenta(idCambio: string): Promise<{ ok: boolean; error?: string }> {
  const [cambios, ventas, claves] = await Promise.all([
    readSheet<CambioPorFacturar>(HOJA_CAMBIOS).catch(() => [] as CambioPorFacturar[]), leerVentasConIdsUnicos(), clavesDeVenta(),
  ]);
  const c = cambios.find((x) => String(x.id) === idCambio && x.accion === 'borrar');
  if (!c) return { ok: false, error: 'No se encontró esa venta borrada.' };
  if (c.estado !== 'hecho') return { ok: false, error: 'Esa venta ya se recuperó.' };
  const v = ventas.find((x) => String(x.id_venta) === String(c.id_venta));
  if (!v) return { ok: false, error: 'La fila de esa venta ya no está en la planilla.' };
  if (String(v.exportado || '').trim() || Object.keys(cantidadesDe(v, claves)).length) {
    return { ok: false, error: 'Esa venta se volvió a cargar después de borrarla. Fijate en la lista.' };
  }
  await batchUpdateRows('Ventas', 'id_venta', [{ keyValue: String(c.id_venta), fila: filaDe(v), updates: leerJson(c.antes) }]);
  await updateRow(HOJA_CAMBIOS, 'id', idCambio, { estado: 'recuperado' });
  return { ok: true };
}

// El número de factura en cada entrega confirmada. Antes lo escribía la confirmación, porque
// la factura salía ahí mismo.
export async function anotarFacturaEnEntregas(ventas: VentaDia[]): Promise<void> {
  const nro = new Map<string, string>();
  for (const v of ventas) {
    const e = String(v.exportado || '').trim();
    if (e && e !== 'PENDIENTE') nro.set(claveEntrega(String(v.fecha), String(v.id_control), String(v.sucursal || '')), e);
  }
  if (!nro.size) return;
  const filas = await readSheet<any>(HOJA_ENTREGAS).catch(() => [] as any[]);
  const ups = filas
    .filter((f) => nro.has(claveEntrega(f.fecha, f.id_control, f.sucursal)))
    .map((f) => ({ keyValue: String(f.id_entrega), fila: filaDe(f), updates: { comprobante: nro.get(claveEntrega(f.fecha, f.id_control, f.sucursal)) } }));
  if (ups.length) await batchUpdateRows(HOJA_ENTREGAS, 'id_entrega', ups);
}
