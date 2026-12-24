import type { VentaDia, ClienteVenta, PrecioVenta, VentaHistorica, Lote } from './types';
import { nombreClienteVisible } from './clientes';
import { pesoPromedioRango } from './estadisticas';

// Gramos por paquete/planta — mismos defaults que /api/stocks/camara cuando no hay
// pesaje testigo reciente. Se usan acá para poder sumar ventas por KG (cajón) al
// mismo total en unidades que rucula/lechuga_crespa+hoja_roble.
export const GR_PAQ_RUCULA = 210;
export const GR_PAQ_LECHUGA = 330;

// ── Una sola cuenta para "cuántos paquetes son estos kilos" ───────────────────────────
//
// La venta por cajón se guarda en kilos, pero el volumen se mira en paquetes: sin convertir,
// un cliente de 50 kg quedaba en "50" al lado de clientes de miles de paquetes y se caía del
// top del gráfico siendo grande.
//
// La conversión necesita un gramaje, y ahí estaba el problema: algunas pantallas usaban el
// peso REAL de lo cosechado en el período y otras el nominal de 210/330 g fijo. Eran dos
// cuentas para el mismo número, y en un mes de plantas pesadas la diferencia pasaba el 15%:
// el mismo cliente tenía volúmenes distintos según desde dónde se lo mirara.
//
// Ahora la división vive en un solo lugar (`paquetesDeKg`) y el gramaje sale de un solo
// lugar (`gramajeDeRango`): peso real del período, arrastrando el último conocido si el
// período no tiene cosechas pesadas, y recién al final el nominal. `reales` dice cuál se usó,
// para poder avisarlo en pantalla en vez de que el número salga sin aclaración.
export interface Gramaje {
  rucula: number; lechugaCrespa: number; lechugaRoble: number; lechuga: number;
  realRucula: boolean; realLechuga: boolean;
  reales: boolean; // los dos cultivos con peso real — es lo que se avisa en pantalla
}
export const GRAMAJE_NOMINAL: Gramaje = {
  rucula: GR_PAQ_RUCULA, lechugaCrespa: GR_PAQ_LECHUGA, lechugaRoble: GR_PAQ_LECHUGA,
  lechuga: GR_PAQ_LECHUGA, realRucula: false, realLechuga: false, reales: false,
};

export function gramajeDeRango(lotes: Lote[], desde: Date, hasta: Date, arrastre: Gramaje = GRAMAJE_NOMINAL): Gramaje {
  const peso = pesoPromedioRango(lotes || [], desde, hasta);
  const tomar = (real: number, previo: number) => real > 0 ? real : previo;
  const realRucula = peso.rucula > 0 || arrastre.realRucula;
  const realLechuga = peso.lechuga > 0 || arrastre.realLechuga;
  return {
    rucula: tomar(peso.rucula, arrastre.rucula),
    lechugaCrespa: tomar(peso.lechugaCrespa, arrastre.lechugaCrespa),
    lechugaRoble: tomar(peso.lechugaRoble, arrastre.lechugaRoble),
    lechuga: tomar(peso.lechuga, arrastre.lechuga),
    realRucula, realLechuga, reales: realRucula && realLechuga,
  };
}

// Gramos por paquete de cada clave de venta por kilo.
export function gramosDeKeyKg(key: string, g: Gramaje): number {
  if (key === 'rucula_kg') return g.rucula;
  if (key === 'lechuga_kg_crespa') return g.lechugaCrespa;
  if (key === 'lechuga_kg_roble') return g.lechugaRoble;
  return g.lechuga; // lechuga_kg legado, cargado antes del split por variedad
}
export const esKeyKg = (key: string) =>
  key === 'rucula_kg' || key === 'lechuga_kg' || key === 'lechuga_kg_crespa' || key === 'lechuga_kg_roble';

// LA división. Si alguna pantalla vuelve a mostrar un volumen distinto de otra, es que no
// pasó por acá.
export function paquetesDeKg(key: string, kg: number, g: Gramaje): number {
  const gr = gramosDeKeyKg(key, g);
  return gr > 0 ? ((Number(kg) || 0) * 1000) / gr : 0;
}

// El rango que cubre una clave de período: "2026-10" es ese mes, "2026-10-12" la semana que
// arranca ese lunes (es lo que devuelve semanaKey). Una clave que no sea ninguna de las dos
// da fechas inválidas, el rango no matchea ninguna cosecha y el gramaje queda en el que se
// venía arrastrando — que es el comportamiento correcto, no un cero.
function rangoDeClave(clave: string): { desde: Date; hasta: Date } {
  if (/^\d{4}-\d{2}$/.test(clave)) {
    const [a, m] = clave.split('-').map(Number);
    return { desde: new Date(a, m - 1, 1), hasta: new Date(a, m, 0, 23, 59, 59) };
  }
  const [a, m, d] = clave.split('-').map(Number);
  return { desde: new Date(a, m - 1, d), hasta: new Date(a, m - 1, d + 6, 23, 59, 59) };
}

// El gramaje de cada período de una serie, en orden, arrastrando el último conocido. Es lo
// que usan todos los gráficos que recorren meses o semanas.
export function gramajePorClave(lotes: Lote[], claves: string[]): Map<string, Gramaje> {
  const out = new Map<string, Gramaje>();
  let arrastre = GRAMAJE_NOMINAL;
  for (const clave of [...claves].sort()) {
    arrastre = gramajeDeRango(lotes, rangoDeClave(clave).desde, rangoDeClave(clave).hasta, arrastre);
    out.set(clave, arrastre);
  }
  return out;
}
export const gramajeDe = (mapa: Map<string, Gramaje>, clave: string) => mapa.get(clave) || GRAMAJE_NOMINAL;

// A cuántos paquetes equivale UN cajón, con el gramaje de ese período. Es la cuenta que hace
// legible todo lo demás: el cajón es un bulto de 5 o 4 kg, y cuántos paquetes son depende de
// cuánto pesa la planta, que cambia mes a mes. Sin este número a la vista, "238 paquetes en
// cajón" y "10 cajones" parecen datos de dos cosas distintas.
export interface PaquetesPorCajon { rucula: number; lechuga: number; gramosRucula: number; gramosLechuga: number }
export function paquetesPorCajon(g: Gramaje): PaquetesPorCajon {
  return {
    rucula: g.rucula > 0 ? Math.round((KG_POR_CAJON.rucula_kg * 1000) / g.rucula) : 0,
    lechuga: g.lechuga > 0 ? Math.round((KG_POR_CAJON.lechuga_kg_crespa * 1000) / g.lechuga) : 0,
    gramosRucula: g.rucula, gramosLechuga: g.lechuga,
  };
}

const MESES_CORTO = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sept', 'oct', 'nov', 'dic'];
// lechuga_kg queda (legacy) para no perder ventas por kg cargadas antes del split crespa/roble.
import { PROD_KEYS, KEYS_UNIDAD_HISTORICAS, cajonesDeKg, KG_POR_CAJON } from './articulos';

function mesKey(fecha: string): string { return String(fecha || '').slice(0, 7); } // YYYY-MM
function mesLabel(mk: string): string {
  const [y, m] = mk.split('-').map(Number);
  return m >= 1 && m <= 12 ? `${MESES_CORTO[m - 1]}-${String(y).slice(2)}` : mk;
}
function ultimosNMeses(ventas: VentaDia[], n: number): string[] {
  const claves = Array.from(new Set(ventas.map((v) => mesKey(v.fecha)).filter((k) => /^\d{4}-\d{2}$/.test(k)))).sort();
  return claves.slice(-n);
}

// Semana = lunes de esa semana, como clave YYYY-MM-DD.
function semanaKey(fecha: string): string {
  const s = String(fecha || '').split(/[T ]/)[0];
  const d = new Date(s + 'T12:00:00');
  if (isNaN(d.getTime())) return '';
  const dow = d.getDay(); // 0=dom..6=sáb
  const diff = dow === 0 ? -6 : 1 - dow;
  d.setDate(d.getDate() + diff);
  return d.toISOString().slice(0, 10);
}
function semanaLabel(sk: string): string {
  const [, m, d] = sk.split('-');
  return `${d}/${m}`;
}
// La semana en curso SE INCLUYE. Antes quedaba afuera por estar incompleta, y el efecto
// era peor que el problema que evitaba: un miércoles, lo más nuevo del gráfico era de hace
// diez días, y el dato de esta semana —el único sobre el que todavía se puede hacer algo—
// no aparecía en ningún lado. Va marcada en la etiqueta para que nadie lea una semana que
// recién empieza como una caída de ventas.
function ultimasNSemanas(ventas: VentaDia[], n: number): string[] {
  const claves = Array.from(new Set(ventas.map((v) => semanaKey(v.fecha)).filter(Boolean))).sort();
  return claves.slice(-n);
}

export function esSemanaActual(clave: string): boolean {
  return clave === semanaKey(new Date().toISOString().slice(0, 10));
}

// Lee un campo tolerando variantes de mayúsculas/acentos en el header de la planilla
// (p. ej. "Rucula" o "Rúcula" en vez de "rucula").
function campo(obj: Record<string, any>, ...nombres: string[]): any {
  for (const n of nombres) if (obj[n] !== undefined && obj[n] !== '') return obj[n];
  const keys = Object.keys(obj);
  for (const n of nombres) {
    const k = keys.find((kk) => kk.trim().toLowerCase() === n.toLowerCase());
    if (k && obj[k] !== undefined && obj[k] !== '') return obj[k];
  }
  return undefined;
}

// Acepta "2026-06", "2026/6" o el mismo formato "jun-26" que se usa en las etiquetas
// del gráfico (y que es lo más natural para tipear a mano en VentasHistoricas).
function normalizarMesHistorico(raw: any): string | null {
  const s = String(raw ?? '').trim().toLowerCase();
  if (/^\d{4}-\d{2}$/.test(s)) return s;
  const m1 = s.match(/^(\d{4})[-/](\d{1,2})$/);
  if (m1) return `${m1[1]}-${m1[2].padStart(2, '0')}`;
  const m2 = s.match(/^([a-záéíóúñ]+)[-/\s]+(\d{2,4})$/);
  if (m2) {
    const idx = MESES_CORTO.findIndex((mc) => mc.startsWith(m2[1]) || m2[1].startsWith(mc));
    if (idx >= 0) {
      const yy = m2[2].length === 4 ? m2[2].slice(2) : m2[2];
      return `20${yy}-${String(idx + 1).padStart(2, '0')}`;
    }
  }
  return null;
}

export function getPrecio(precios: PrecioVenta[], id_control: string, sucursal: string, key: string, clienteSucursales?: string): number {
  let row = precios.find((p) => String(p.id_control) === String(id_control) && p.sucursal_obs === sucursal);
  if (!row && clienteSucursales) {
    for (const s of clienteSucursales.split('|').map((x) => x.trim()).filter(Boolean)) {
      row = precios.find((p) => String(p.id_control) === String(id_control) && p.sucursal_obs === s);
      if (row) break;
    }
  }
  if (!row) row = precios.find((p) => String(p.id_control) === String(id_control));
  if (!row) return 0;
  return Number((row as any)[key] || 0);
}

// Precio final que cobra el cliente (IVA incluido). En Factura A el precio cargado en
// la planilla es neto (se le suma 10,5% de IVA); en Factura B el precio cargado ya es
// el final, no se le suma nada.
export const IVA_FACTURA_A = 1.105;
export function precioFinal(precios: PrecioVenta[], id_control: string, sucursal: string, key: string, cliente?: ClienteVenta): number {
  const base = getPrecio(precios, id_control, sucursal, key, cliente?.sucursales);
  return cliente?.tipo_factura === 'A' ? base * IVA_FACTURA_A : base;
}

// ── Evolución de venta por artículo (unidades: paquetes de rúcula, plantas de lechuga/albahaca) ──
// proy* es SOLO lo que falta para llegar a la proyección de fin de mes (no el total
// proyectado) — así el gráfico lo apila arriba de lo real y queda como el faltante hueco.
// Siempre 0 salvo en el mes en curso (y no en uno cargado a mano en VentasHistoricas: ese
// ya es un cierre, no hay nada "por venir").
// totalConProyeccion viene ya sumado (rucula+lechuga+albahaca+los 3 proy*) y en 0 cuando no
// hay proyección activa — así el label del gráfico solo necesita leer ESTE campo (via
// `dataKey`, que Recharts sí resuelve contra el payload) y no tiene que reconstruir la
// cuenta a mano con un `content` que reciba `payload`, que LabelList filtra antes de
// pasarlo a `content` (ver comentario en VentasEvolucionCharts.tsx).
export interface PuntoArticulo {
  mes: string; label: string; rucula: number; lechuga: number; albahaca: number;
  proyRucula: number; proyLechuga: number; proyAlbahaca: number; totalConProyeccion: number;
  // ── Cuánto del volumen salió en cajones ──────────────────────────────────────────────
  //
  // `rucula` y `lechuga` siguen siendo el total, pero partido en las dos formas en que el
  // producto sale de la planta: armado en paquete, o a granel en cajón. Es la pregunta que
  // el total solo no contesta — un mes puede crecer entero por el canal de cajón y en la
  // barra se ve igual que si hubieran crecido los paquetes.
  //
  // `*Caj` está en paquete-equivalente (para poder apilarlo con los paquetes en la misma
  // barra) y `*Cajones` es el bulto real, que es la unidad en la que se habla y se carga.
  ruculaPaq: number; ruculaCaj: number; ruculaCajones: number;
  lechugaPaq: number; lechugaCaj: number; lechugaCajones: number;
  cajones: number;     // cajones totales del mes (rúcula + lechuga)
  pctCajones: number;  // qué parte del volumen del mes salió en cajón, 0–100
  gramajeReal: boolean; // false = este mes no tenía cosechas pesadas, se usó el nominal
  // A cuántos paquetes equivalió un cajón ESE mes — se dice en texto en la pantalla, porque
  // es lo que vuelve comparables las dos unidades.
  paqPorCajon: PaquetesPorCajon;
}
export function evolucionVentaPorArticulo(ventas: VentaDia[], n = 12, historicas: VentaHistorica[] = [], fechaRef: Date = new Date(), lotes: Lote[] = []): PuntoArticulo[] {
  const historicasNorm = historicas
    .map((h) => ({
      mes: normalizarMesHistorico(campo(h as any, 'mes', 'Mes', 'MES')),
      rucula: Number(campo(h as any, 'rucula', 'Rucula', 'Rúcula', 'RUCULA')) || 0,
      lechuga: Number(campo(h as any, 'lechuga', 'Lechuga', 'Lechugas', 'LECHUGA')) || 0,
    }))
    .filter((h): h is { mes: string; rucula: number; lechuga: number } => !!h.mes);

  const claves = Array.from(new Set([
    ...ventas.map((v) => mesKey(v.fecha)).filter((k) => /^\d{4}-\d{2}$/.test(k)),
    ...historicasNorm.map((h) => h.mes),
  ])).sort();
  const meses = claves.slice(-n);
  const historicasPorMes = new Map(historicasNorm.map((h) => [h.mes, h]));
  const gramajes = gramajePorClave(lotes, meses);

  // Mismo criterio de prorrateo que resumenMesActual: por días de venta habituales, no por
  // días de calendario (si no, la proyección se desploma cada fin de semana). Se calcula acá
  // afuera del .map porque solo hace falta una vez, para el único mes que la usa.
  const mesActual = mesKey(fechaRef.toISOString().slice(0, 10));
  const diasVentaSemana = diasDeVentaHabituales(ventas);

  return meses.map((mes) => {
    const historica = historicasPorMes.get(mes);
    if (historica) {
      // La planilla histórica trae solo los totales por cultivo: no hay desagregado de kg,
      // así que el reparto paquete/cajón de esos meses no se puede inventar.
      const r = Number(historica.rucula) || 0, l = Number(historica.lechuga) || 0;
      return {
        mes, label: mesLabel(mes), rucula: r, lechuga: l, albahaca: 0,
        proyRucula: 0, proyLechuga: 0, proyAlbahaca: 0, totalConProyeccion: 0,
        ruculaPaq: r, ruculaCaj: 0, ruculaCajones: 0,
        lechugaPaq: l, lechugaCaj: 0, lechugaCajones: 0,
        cajones: 0, pctCajones: 0, gramajeReal: false,
        paqPorCajon: paquetesPorCajon(GRAMAJE_NOMINAL),
      };
    }
    const delMes = ventas.filter((v) => mesKey(v.fecha) === mes);
    const g = gramajeDe(gramajes, mes);
    // Los kilos se suman primero y se convierten una sola vez: convertir fila por fila
    // arrastra el redondeo de cada venta al total del mes.
    const kgDe = (key: string) => delMes.reduce((a, v) => a + (Number((v as any)[key]) || 0), 0);
    const KEYS_L_KG = ['lechuga_kg', 'lechuga_kg_crespa', 'lechuga_kg_roble'];

    const ruculaPaq = delMes.reduce((a, v) => a + (Number(v.rucula) || 0) + (Number(v.bandeja_rucula) || 0), 0);
    const ruculaCaj = Math.round(paquetesDeKg('rucula_kg', kgDe('rucula_kg'), g));
    const ruculaCajones = Math.round(cajonesDeKg('rucula_kg', kgDe('rucula_kg')));
    const lechugaPaq = delMes.reduce((a, v) => a + (Number(v.lechuga_crespa) || 0) + (Number(v.hoja_roble) || 0), 0);
    const lechugaCaj = Math.round(KEYS_L_KG.reduce((a, k) => a + paquetesDeKg(k, kgDe(k), g), 0));
    const lechugaCajones = Math.round(KEYS_L_KG.reduce((a, k) => a + cajonesDeKg(k, kgDe(k)), 0));

    const rucula = ruculaPaq + ruculaCaj;
    const lechuga = lechugaPaq + lechugaCaj;
    const albahaca = delMes.reduce((a, v) => a + (Number(v.albahaca) || 0), 0);
    const totalMes = rucula + lechuga + albahaca;
    const corteCajones = {
      ruculaPaq, ruculaCaj, ruculaCajones, lechugaPaq, lechugaCaj, lechugaCajones,
      cajones: ruculaCajones + lechugaCajones,
      pctCajones: totalMes > 0 ? Math.round(((ruculaCaj + lechugaCaj) / totalMes) * 100) : 0,
      gramajeReal: g.reales,
      paqPorCajon: paquetesPorCajon(g),
    };

    if (mes !== mesActual) return { mes, label: mesLabel(mes), rucula, lechuga, albahaca, proyRucula: 0, proyLechuga: 0, proyAlbahaca: 0, totalConProyeccion: 0, ...corteCajones };

    const corte = fechaRef.getDate();
    const diasEnMes = new Date(fechaRef.getFullYear(), fechaRef.getMonth() + 1, 0).getDate();
    const cuentaDiasVenta = (desde: number, hasta: number) => {
      let cnt = 0;
      for (let d = desde; d <= hasta; d++) if (diasVentaSemana.has(new Date(fechaRef.getFullYear(), fechaRef.getMonth(), d).getDay())) cnt++;
      return cnt;
    };
    const transcurridos = cuentaDiasVenta(1, corte);
    const delMesDias = cuentaDiasVenta(1, diasEnMes);
    const factor = transcurridos > 0 && delMesDias > 0 ? delMesDias / transcurridos : (corte > 0 ? diasEnMes / corte : 1);
    const proyRucula = Math.max(0, Math.round(rucula * factor) - rucula);
    const proyLechuga = Math.max(0, Math.round(lechuga * factor) - lechuga);
    const proyAlbahaca = Math.max(0, Math.round(albahaca * factor) - albahaca);
    return {
      mes, label: mesLabel(mes), rucula, lechuga, albahaca, proyRucula, proyLechuga, proyAlbahaca,
      totalConProyeccion: rucula + lechuga + albahaca + proyRucula + proyLechuga + proyAlbahaca,
      ...corteCajones,
    };
  });
}

// ── Evolución de venta por cliente (unidades totales, top N) — mensual o semanal ──
export interface SerieCliente { id_control: string; nombre: string; total: number }
export interface EvolucionClientes { meses: { mes: string; label: string }[]; series: SerieCliente[]; puntos: Record<string, number>[] }

export function evolucionVentaPorCliente(ventas: VentaDia[], clientes: ClienteVenta[], n = 12, topN = 6, lotes: Lote[] = []): EvolucionClientes {
  const mesesKeys = ultimosNMeses(ventas, n);
  return construirEvolucionCliente(ventas, clientes, mesesKeys, mesLabel, mesKey, topN, lotes);
}

export function evolucionVentaPorClienteSemanal(ventas: VentaDia[], clientes: ClienteVenta[], n = 10, topN = 6, lotes: Lote[] = []): EvolucionClientes {
  const semanasKeys = ultimasNSemanas(ventas, n);
  // La semana en curso se etiqueta distinto: comparar media semana contra semanas enteras
  // sin decirlo hace parecer que las ventas se cayeron.
  const etiqueta = (k: string) => esSemanaActual(k) ? `${semanaLabel(k)} (en curso)` : semanaLabel(k);
  return construirEvolucionCliente(ventas, clientes, semanasKeys, etiqueta, semanaKey, topN, lotes);
}

function construirEvolucionCliente(
  ventas: VentaDia[], clientes: ClienteVenta[], claves: string[], etiqueta: (k: string) => string, keyFn: (fecha: string) => string, topN: number, lotes: Lote[] = []
): EvolucionClientes {
  const meses = claves.map((k) => ({ mes: k, label: etiqueta(k) }));
  const gramajes = gramajePorClave(lotes, claves);
  const porCliente = new Map<string, Record<string, number>>();
  for (const v of ventas) {
    const k = keyFn(v.fecha);
    if (!claves.includes(k)) continue;
    // Los campos _kg (venta por cajón) se convierten a paquete-equivalente antes de sumar
    // — si no, un cliente que compra 50 kg quedaba con "total" = 50, invisible al lado de
    // clientes de cientos de paquetes, y se caía del top N del gráfico siendo grande.
    const g = gramajeDe(gramajes, k);
    const total = PROD_KEYS.reduce((a, kk) => {
      const qty = Number((v as any)[kk]) || 0;
      if (qty <= 0) return a;
      return a + (esKeyKg(kk) ? paquetesDeKg(kk, qty, g) : qty);
    }, 0);
    if (total <= 0) continue;
    if (!porCliente.has(v.id_control)) porCliente.set(v.id_control, {});
    const rec = porCliente.get(v.id_control)!;
    rec[k] = (rec[k] || 0) + total;
  }
  const nombreMap = new Map(clientes.map((c) => [c.id_control, nombreClienteVisible(c)]));
  const entradas = Array.from(porCliente.entries()).map(([id_control, valores]) => ({
    id_control, nombre: nombreMap.get(id_control) || id_control, valores,
    total: Object.values(valores).reduce((a, b) => a + b, 0),
  })).sort((a, b) => b.total - a.total).slice(0, topN);

  const series = entradas.map((e) => ({ id_control: e.id_control, nombre: e.nombre, total: e.total }));
  const puntos = claves.map((k) => {
    const punto: Record<string, number> = {};
    for (const e of entradas) punto[e.id_control] = e.valores[k] || 0;
    return punto;
  });
  return { meses, series, puntos };
}

// ── Evolución del precio promedio de venta (ARS final, IVA incluido, ponderado por unidades) — rúcula y lechuga por separado ──
// Solo se promedian ventas en la misma unidad (paquete/planta). Se excluyen bandeja_rucula,
// rucula_kg y lechuga_kg: son otra unidad de venta (bandeja o kg) con precio no comparable
// al de paquete/planta, y mezclarlos en el mismo promedio ponderado lo distorsiona hacia arriba.
const KEYS_RUCULA = ['rucula'] as const;
const KEYS_LECHUGA = ['lechuga_crespa', 'hoja_roble'] as const;
// Además del precio por paquete/planta, el precio de las ventas por KG llevado a
// paquete-equivalente: se divide el importe por las unidades que salen de esos kilos. Así los
// dos números son comparables y se puede ver la brecha, que es lo que interesa (vender por
// cajón suele pagar menos por unidad).
//
// El gramaje con el que se convierten los kilos es el PESO REAL de lo cosechado en ese mes,
// no el nominal de 210/330 g. Con el nominal, un mes en el que las plantas salieron más
// pesadas mostraba una brecha grande sin que nadie hubiera cambiado un precio: el kilo eran
// menos paquetes de los que realmente eran. Además el mapa de clientes ya usaba el peso real,
// así que las dos pantallas podían mostrar precios por kg distintos del mismo cliente.
// Si un mes no tiene cosechas con peso cargado, cae al último mes que sí lo tenga, y recién
// al final al nominal — `gramosReales` avisa cuál de los dos se usó.
export interface PuntoPrecio {
  mes: string; label: string;
  precioRucula: number; precioLechuga: number;
  precioRuculaKg: number; precioLechugaKg: number;   // por paquete-equivalente, 0 = no hubo venta por kg
  difRucula: number | null; difLechuga: number | null; // kg − unidad, null si falta alguno de los dos
  gramosRucula: number; gramosLechuga: number;        // gramaje usado para convertir los kilos
  gramosReales: boolean;                              // false = se usó el nominal por falta de cosechas
}
export function evolucionPrecioPromedio(ventas: VentaDia[], precios: PrecioVenta[], clientes: ClienteVenta[], n = 12, lotes: Lote[] = []): PuntoPrecio[] {
  const meses = ultimosNMeses(ventas, n);
  const clienteMap = new Map(clientes.map((c) => [c.id_control, c]));

  const promedioPonderado = (delMes: VentaDia[], keys: readonly string[]) => {
    let ingresos = 0, unidades = 0;
    for (const v of delMes) {
      const cliente = clienteMap.get(v.id_control);
      for (const key of keys) {
        const qty = Number((v as any)[key]) || 0;
        if (qty <= 0) continue;
        ingresos += qty * precioFinal(precios, v.id_control, v.sucursal, key, cliente);
        unidades += qty;
      }
    }
    return unidades > 0 ? Math.round((ingresos / unidades) * 100) / 100 : 0;
  };

  // Precio por paquete-equivalente de lo vendido por kg: importe total de esas líneas
  // dividido por las unidades que representan esos kilos.
  const promedioKg = (delMes: VentaDia[], keysKg: readonly string[], g: Gramaje) => {
    let ingresos = 0, unidades = 0;
    for (const v of delMes) {
      const cliente = clienteMap.get(v.id_control);
      for (const key of keysKg) {
        const kg = Number((v as any)[key]) || 0;
        if (kg <= 0) continue;
        ingresos += kg * precioFinal(precios, v.id_control, v.sucursal, key, cliente);
        unidades += paquetesDeKg(key, kg, g);
      }
    }
    return unidades > 0 ? Math.round((ingresos / unidades) * 100) / 100 : 0;
  };
  const KEYS_RUCULA_KG = ['rucula_kg'] as const;
  const KEYS_LECHUGA_KG = ['lechuga_kg', 'lechuga_kg_crespa', 'lechuga_kg_roble'] as const;

  // El peso real de cosecha mes a mes, con el arrastre del último conocido, sale del mismo
  // lugar que el de todos los demás gráficos.
  const gramajes = gramajePorClave(lotes, meses);

  return meses.map((mes) => {
    const delMes = ventas.filter((v) => mesKey(v.fecha) === mes);
    const g = gramajeDe(gramajes, mes);
    const gramosRucula = g.rucula, gramosLechuga = g.lechuga, gramosReales = g.reales;

    const precioRucula = promedioPonderado(delMes, KEYS_RUCULA);
    const precioLechuga = promedioPonderado(delMes, KEYS_LECHUGA);
    const precioRuculaKg = promedioKg(delMes, KEYS_RUCULA_KG, g);
    const precioLechugaKg = promedioKg(delMes, KEYS_LECHUGA_KG, g);
    return {
      mes, label: mesLabel(mes),
      precioRucula, precioLechuga, precioRuculaKg, precioLechugaKg,
      gramosRucula, gramosLechuga, gramosReales,
      // Solo hay diferencia si ese mes hubo venta de las dos formas; si no, comparar
      // contra un cero sería inventar una brecha enorme.
      difRucula: precioRucula > 0 && precioRuculaKg > 0 ? Math.round((precioRuculaKg - precioRucula) * 100) / 100 : null,
      difLechuga: precioLechuga > 0 && precioLechugaKg > 0 ? Math.round((precioLechugaKg - precioLechuga) * 100) / 100 : null,
    };
  });
}

// ── Resumen de un mes: unidades vendidas, proyección (por proporción del mes
// transcurrido) y precio promedio — para la tarjeta de Indicadores.
// `fechaRef` fija el mes objetivo (por defecto hoy); `diaCorte` permite recortar ese mes
// hasta un día puntual (para comparar "lo que va del mes" contra el mismo tramo del mes
// pasado). Sin diaCorte usa el día de fechaRef (o el mes completo si fechaRef ya pasó).
// Días de la semana (0=domingo..6=sábado) en los que efectivamente se vende, deducidos de
// las ventas cargadas. Se pide un mínimo de días con venta para considerar que ese día de
// la semana es "de reparto" y no una excepción suelta (una entrega puntual un domingo no
// debería agregar los domingos al prorrateo de todo el mes). Si no hay datos suficientes
// devuelve el set vacío y quien llama cae al prorrateo por días calendario de siempre.
const MIN_DIAS_PARA_CONTAR = 2;
export function diasDeVentaHabituales(ventas: VentaDia[]): Set<number> {
  const fechasPorDow = new Map<number, Set<string>>();
  for (const v of ventas) {
    const f = String(v.fecha || '').split(/[T ]/)[0];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f)) continue;
    const d = new Date(f + 'T12:00:00');
    if (isNaN(d.getTime())) continue;
    const dow = d.getDay();
    if (!fechasPorDow.has(dow)) fechasPorDow.set(dow, new Set());
    fechasPorDow.get(dow)!.add(f);
  }
  const out = new Set<number>();
  for (const [dow, fechas] of fechasPorDow) if (fechas.size >= MIN_DIAS_PARA_CONTAR) out.add(dow);
  return out;
}

// ── Clientes: precio promedio vs. volumen (para el gráfico de dispersión) ──
// Cada cliente es un punto: X = lo que paga en promedio por unidad, Y = cuánto compró.
// Sirve para ver de un vistazo quién compra mucho barato (abajo a la izquierda no
// preocupa; ARRIBA a la izquierda sí: mucho volumen a precio bajo) y quién paga bien.
//
// La ventana es MÓVIL (últimos `dias` hasta `hasta`), no el mes calendario: a principio de
// mes el mes en curso tiene 3 o 4 días cargados y el gráfico quedaba vacío o con un cliente
// suelto arriba de todo. De paso resuelve solo el otro problema: un cliente que hace más de
// un mes que no compra directamente no tiene ventas en la ventana y no aparece — antes se
// arrastraba con el volumen de un mes viejo como si siguiera activo.
//
// Los clientes que compran por KG entran igual: los kilos se pasan a unidades-equivalente
// con el PESO REAL de las plantas cosechadas en la misma ventana (pesoPromedioRango), no
// con el gramaje fijo de la app, y de ahí sale a qué precio por unidad se les estaría
// vendiendo. Antes quedaban afuera del gráfico por no tener un precio comparable — y son
// justo los de más volumen, que es lo que hay que mirar.
//
// La bandeja sí queda afuera del precio promedio (es otra presentación, con su propio
// precio, que no se compara contra un paquete suelto), aunque suma al volumen.
export interface ClientePrecioVolumen {
  id_control: string;
  nombre: string;
  unidades: number;       // volumen de la ventana (todas las presentaciones, kg convertido)
  precioPromedio: number; // $ por unidad comparable (IVA incluido)
  monto: number;          // facturado en la ventana
  ultimaVenta: string;    // YYYY-MM-DD de la última venta dentro de la ventana
  diasSinVenta: number;   // días desde esa última venta hasta el cierre de la ventana
}
export function clientesPrecioVsVolumen(
  ventas: VentaDia[], precios: PrecioVenta[], clientes: ClienteVenta[], lotes: Lote[] = [], hasta: Date = new Date(), dias = 30
): ClientePrecioVolumen[] {
  const fmtDia = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const hastaStr = fmtDia(hasta);
  const desdeD = new Date(hasta.getFullYear(), hasta.getMonth(), hasta.getDate());
  desdeD.setDate(desdeD.getDate() - (dias - 1));
  const desdeStr = fmtDia(desdeD);
  const clienteMap = new Map(clientes.map((c) => [c.id_control, c]));
  const nombreMap = new Map(clientes.map((c) => [String(c.id_control), nombreClienteVisible(c)]));
  const PRICE_KEYS = [...KEYS_RUCULA, ...KEYS_LECHUGA, 'albahaca'] as const;
  const KEYS_KG = ['rucula_kg', 'lechuga_kg', 'lechuga_kg_crespa', 'lechuga_kg_roble'] as const;

  // Gramos por unidad para convertir los kilos, tomados de lo REALMENTE cosechado en la
  // misma ventana: si las plantas vienen más chicas, el mismo kilo son más unidades y el
  // precio por unidad que paga ese cliente baja. Sin cosechas en la ventana (o sin lotes,
  // que es como la llaman los tests) cae al gramaje nominal.
  const gramaje = gramajeDeRango(lotes, desdeD, hasta);

  const acc = new Map<string, { unidades: number; monto: number; ingComparable: number; uComparable: number; ultima: string }>();
  for (const v of ventas) {
    const f = String(v.fecha || '').split(/[T ]/)[0];
    if (!f || f < desdeStr || f > hastaStr) continue;
    const id = String(v.id_control || '');
    if (!id) continue;
    const cliente = clienteMap.get(v.id_control);
    if (!acc.has(id)) acc.set(id, { unidades: 0, monto: 0, ingComparable: 0, uComparable: 0, ultima: '' });
    const a = acc.get(id)!;
    if (f > a.ultima) a.ultima = f;
    for (const key of PROD_KEYS) {
      const qty = Number((v as any)[key]) || 0;
      if (qty <= 0) continue;
      const precio = precioFinal(precios, v.id_control, v.sucursal, key, cliente);
      a.monto += qty * precio;
      if ((KEYS_KG as readonly string[]).includes(key)) {
        // qty son KILOS: se pasan a unidades-equivalente con el peso real de la ventana, y
        // el mismo importe dividido por esas unidades da el precio por unidad equivalente.
        const uEquivalentes = paquetesDeKg(key, qty, gramaje);
        a.unidades += uEquivalentes;
        a.ingComparable += qty * precio;
        a.uComparable += uEquivalentes;
      } else {
        a.unidades += qty;
        if ((PRICE_KEYS as readonly string[]).includes(key)) {
          a.ingComparable += qty * precio;
          a.uComparable += qty;
        }
      }
    }
  }

  const out: ClientePrecioVolumen[] = [];
  for (const [id, a] of acc) {
    const unidades = Math.round(a.unidades);
    if (unidades <= 0) continue;
    // Solo queda afuera un cliente que no tenga NINGUNA venta valorizable (ej. todo en
    // bandeja sin precio cargado): sin eso el punto iría a $0 y rompería la escala del eje.
    if (a.uComparable <= 0 || a.ingComparable <= 0) continue;
    // Días desde la última venta. La ventana ya deja afuera a quien no compró en `dias`,
    // pero el dato se expone igual: si en pantalla aparece un cliente que uno daba por
    // parado, la fecha dice si de verdad compró o si hay una venta cargada con fecha mal.
    const diasSinVenta = a.ultima
      ? Math.round((new Date(hastaStr + 'T12:00:00').getTime() - new Date(a.ultima + 'T12:00:00').getTime()) / 86400000)
      : dias;
    if (diasSinVenta >= dias) continue;
    out.push({
      id_control: id,
      nombre: nombreMap.get(id) || id,
      unidades,
      precioPromedio: Math.round((a.ingComparable / a.uComparable) * 100) / 100,
      monto: Math.round(a.monto),
      ultimaVenta: a.ultima,
      diasSinVenta,
    });
  }
  return out.sort((x, y) => y.unidades - x.unidades);
}

export interface ResumenMesActual {
  unidadesMes: number; proyeccionMes: number; precioPromedioMes: number;
  // Facturado del mes hasta el corte y su proyección a fin de mes, con el MISMO prorrateo
  // por días de venta que las unidades. Se valoriza cada línea con el precio real de ese
  // cliente (IVA incluido según su tipo de factura), incluidas las ventas por kg y las
  // bandejas — no es unidades × precio promedio, que se desviaría según el mix.
  montoMes: number; proyeccionMonto: number;
  // Cuánto del volumen del mes salió en cajón en vez de en paquete. `cajonesMes` es el
  // bulto real (la unidad en la que se carga y se habla) y `unidadesEnCajones` lo mismo en
  // paquete-equivalente, que es lo que suma a `unidadesMes`.
  cajonesMes: number; unidadesEnCajones: number; pctCajones: number;
  paqPorCajon: PaquetesPorCajon;
}
export function resumenMesActual(
  ventas: VentaDia[], precios: PrecioVenta[], clientes: ClienteVenta[], fechaRef: Date = new Date(), diaCorte?: number, lotes: Lote[] = [], clavesExtra: string[] = []
): ResumenMesActual {
  const mk = mesKey(fechaRef.toISOString().slice(0, 10));
  const corte = diaCorte ?? fechaRef.getDate();
  const delMes = ventas.filter((v) => {
    if (mesKey(v.fecha) !== mk) return false;
    const dia = Number(String(v.fecha).split(/[T ]/)[0].split('-')[2]);
    return !dia || dia <= corte;
  });
  const clienteMap = new Map(clientes.map((c) => [c.id_control, c]));
  // Los artículos dados de alta desde Admin cuentan como venta igual que los del código: si
  // salieran solo de PROD_KEYS, su plata no entraría en el total del mes y el indicador
  // diría menos de lo que se facturó, sin que nada falle.
  const clavesConExtra = [...PROD_KEYS, ...clavesExtra.filter((k) => !PROD_KEYS.includes(k))];

  const PRICE_KEYS = [...KEYS_RUCULA, ...KEYS_LECHUGA, 'albahaca'] as const;
  // rucula_kg/lechuga_kg (ventas por cajón) quedan afuera del precio promedio (otra unidad
  // de venta, no comparable a paquete/planta — mismo motivo que evolucionPrecioPromedio),
  // pero SÍ suman a "unidades" convertidas a paquete-equivalente (mismo criterio y mismos
  // factores que el gráfico "Evolución de venta por artículo") para que ambos totales
  // coincidan. Se convierte una sola vez sobre el total del mes (no por venta individual)
  // para no arrastrar error de redondeo fila por fila.
  const KEYS_KG_UNIDADES = ['rucula_kg', 'lechuga_kg', 'lechuga_kg_crespa', 'lechuga_kg_roble'] as const;
  let unidades = 0, ingresosComparables = 0, unidadesComparables = 0;
  let ruculaKgTotal = 0, lechugaKgTotal = 0;
  let monto = 0; // facturado total del mes, TODAS las presentaciones (incluye kg y bandeja)
  for (const v of delMes) {
    const cliente = clienteMap.get(v.id_control);
    for (const key of clavesConExtra) {
      const qty = Number((v as any)[key]) || 0;
      if (qty <= 0) continue;
      // El monto se valoriza siempre, con el precio de ESA presentación para ESE cliente:
      // las ventas por kg tienen su propio precio por kg, así que entran acá aunque queden
      // afuera del precio promedio por unidad de más abajo.
      monto += qty * precioFinal(precios, v.id_control, v.sucursal, key, cliente);
      if ((KEYS_KG_UNIDADES as readonly string[]).includes(key)) {
        if (key === 'rucula_kg') ruculaKgTotal += qty;
        else lechugaKgTotal += qty; // lechuga_kg (legacy) + lechuga_kg_crespa + lechuga_kg_roble
      } else {
        unidades += qty;
      }
      if ((PRICE_KEYS as readonly string[]).includes(key)) {
        ingresosComparables += qty * precioFinal(precios, v.id_control, v.sucursal, key, cliente);
        unidadesComparables += qty;
      }
    }
  }
  // Mismo gramaje que los gráficos: el peso real de lo cosechado en el mes (ver
  // gramajeDeRango). Antes acá se usaba el nominal fijo y el total de unidades del
  // indicador no cerraba con el del gráfico de arriba, que sí usaba el real.
  const gramaje = gramajeDeRango(lotes, new Date(fechaRef.getFullYear(), fechaRef.getMonth(), 1), new Date(fechaRef.getFullYear(), fechaRef.getMonth() + 1, 0, 23, 59, 59));
  const unidadesEnCajones = Math.round(paquetesDeKg('rucula_kg', ruculaKgTotal, gramaje))
    + Math.round(paquetesDeKg('lechuga_kg', lechugaKgTotal, gramaje));
  const cajonesMes = Math.round(cajonesDeKg('rucula_kg', ruculaKgTotal) + cajonesDeKg('lechuga_kg', lechugaKgTotal));
  unidades += unidadesEnCajones;

  // Proyección a fin de mes. Antes era (unidades / díasCalendarioTranscurridos) × díasDelMes,
  // y eso hacía que el número subiera y bajara fuerte de un día para el otro: los domingos
  // (y cualquier día sin reparto) no se vende, pero igual sumaban al divisor, así que cada
  // fin de semana la proyección se desplomaba y el lunes volvía a saltar.
  // Ahora el prorrateo se hace sobre DÍAS DE VENTA: los días de la semana en los que
  // realmente se factura, deducidos de las ventas de los últimos meses en vez de estar
  // fijos (si mañana se agrega o saca un día de reparto, se ajusta solo).
  const diasEnMes = new Date(fechaRef.getFullYear(), fechaRef.getMonth() + 1, 0).getDate();
  const diasVentaSemana = diasDeVentaHabituales(ventas);
  const cuentaDiasVenta = (desde: number, hasta: number) => {
    let n = 0;
    for (let d = desde; d <= hasta; d++) {
      if (diasVentaSemana.has(new Date(fechaRef.getFullYear(), fechaRef.getMonth(), d).getDay())) n++;
    }
    return n;
  };
  const diasVentaTranscurridos = cuentaDiasVenta(1, corte);
  const diasVentaDelMes = cuentaDiasVenta(1, diasEnMes);
  const factorProyeccion = diasVentaTranscurridos > 0 && diasVentaDelMes > 0
    ? diasVentaDelMes / diasVentaTranscurridos
    : (corte > 0 ? diasEnMes / corte : 0);
  const proyeccionMes = Math.round(unidades * factorProyeccion);
  const proyeccionMonto = Math.round(monto * factorProyeccion);
  // Precio promedio final (IVA incluido): solo ventas por paquete/planta (mismo criterio
  // que evolucionPrecioPromedio) — mezclar bandeja/kg inflaba el promedio al combinar
  // unidades de venta distintas.
  const precioPromedioMes = unidadesComparables > 0 ? Math.round((ingresosComparables / unidadesComparables) * 100) / 100 : 0;
  return {
    unidadesMes: unidades, proyeccionMes, precioPromedioMes, montoMes: Math.round(monto), proyeccionMonto,
    cajonesMes, unidadesEnCajones,
    pctCajones: unidades > 0 ? Math.round((unidadesEnCajones / unidades) * 100) : 0,
    paqPorCajon: paquetesPorCajon(gramaje),
  };
}

// ── Ventas por cultivo (unidades y $ final IVA incluido) en un rango de fechas [desde,hasta]
// inclusive (YYYY-MM-DD) — para el reporte semanal. Kg convertidos a paquete-equivalente. ──
// `unidades` es el TOTAL (directas + kg convertidos a paquete-equivalente) — es lo que se
// usa para medir volumen de venta. Pero para insumos de packaging esa mezcla no sirve: una
// venta por kg va en cajón, NO lleva bolsa individual, y una bandeja lleva su propia
// bandeja en vez de bolsa. Por eso se guardan además desagregadas las dos partes que NO
// consumen bolsa, y así "paquetes embolsados" = unidades − unidadesKg − unidadesBandeja
// (ver los drivers *_bolsa / *_sin_kg en lib/usoTeorico.ts).
export interface VentasRangoCultivo {
  unidades: number; monto: number;
  unidadesKg: number;      // parte del total que vino de ventas por kg (cajón — sin packaging individual)
  cajones: number;         // lo mismo contado en bultos: la unidad en la que se carga la venta
  unidadesBandeja: number; // solo rúcula: bandejas (packaging propio, no bolsa). Siempre 0 en lechuga.
}
// Albahaca va aparte: no es lechuga (antes directamente no se contaba en este rango, así
// que su venta no aparecía en ningún total que saliera de acá).
// `otros` junta los artículos dados de alta desde Admin que no son ninguno de los tres
// cultivos — los microgreens en bandeja, por ejemplo. Sin este balde su venta no entraba en
// ningún total: se facturaba y no aparecía en el resultado del mes.
export interface VentasRango { rucula: VentasRangoCultivo; lechuga: VentasRangoCultivo; albahaca: VentasRangoCultivo; otros: VentasRangoCultivo }
export function ventasEnRango(ventas: VentaDia[], precios: PrecioVenta[], clientes: ClienteVenta[], desde: string, hasta: string, lotes: Lote[] = [], extras: { key: string; unidad: string }[] = []): VentasRango {
  const clienteMap = new Map(clientes.map((c) => [c.id_control, c]));
  // Mismo gramaje que todo lo demás: peso real de lo cosechado en la ventana (ver
  // gramajeDeRango), nominal solo si no hay cosechas pesadas.
  const gramaje = gramajeDeRango(lotes, new Date(desde + 'T00:00:00'), new Date(hasta + 'T23:59:59'));
  const acc: VentasRango = {
    rucula: { unidades: 0, monto: 0, unidadesKg: 0, cajones: 0, unidadesBandeja: 0 },
    lechuga: { unidades: 0, monto: 0, unidadesKg: 0, cajones: 0, unidadesBandeja: 0 },
    albahaca: { unidades: 0, monto: 0, unidadesKg: 0, cajones: 0, unidadesBandeja: 0 },
    otros: { unidades: 0, monto: 0, unidadesKg: 0, cajones: 0, unidadesBandeja: 0 },
  };
  for (const v of ventas) {
    const f = String(v.fecha || '').split(/[T ]/)[0];
    if (!f || f < desde || f > hasta) continue;
    const cliente = clienteMap.get(v.id_control);

    for (const key of ['rucula', 'bandeja_rucula'] as const) {
      const qty = Number((v as any)[key]) || 0;
      if (qty <= 0) continue;
      acc.rucula.unidades += qty;
      if (key === 'bandeja_rucula') acc.rucula.unidadesBandeja += qty;
      acc.rucula.monto += qty * precioFinal(precios, v.id_control, v.sucursal, key, cliente);
    }
    const kgR = Number(v.rucula_kg) || 0;
    if (kgR > 0) {
      const enPaq = Math.round(paquetesDeKg('rucula_kg', kgR, gramaje));
      acc.rucula.unidades += enPaq;
      acc.rucula.unidadesKg += enPaq;
      acc.rucula.cajones += cajonesDeKg('rucula_kg', kgR);
      acc.rucula.monto += kgR * precioFinal(precios, v.id_control, v.sucursal, 'rucula_kg', cliente);
    }

    for (const key of ['lechuga_crespa', 'hoja_roble'] as const) {
      const qty = Number((v as any)[key]) || 0;
      if (qty <= 0) continue;
      acc.lechuga.unidades += qty;
      acc.lechuga.monto += qty * precioFinal(precios, v.id_control, v.sucursal, key, cliente);
    }
    // lechuga_kg (legacy) + lechuga_kg_crespa/lechuga_kg_roble (split por variedad) — cada
    // uno con su propio precio, todos suman al mismo total de lechuga.
    for (const keyKg of ['lechuga_kg', 'lechuga_kg_crespa', 'lechuga_kg_roble'] as const) {
      const kgL = Number((v as any)[keyKg]) || 0;
      if (kgL <= 0) continue;
      const enPaq = Math.round(paquetesDeKg(keyKg, kgL, gramaje));
      acc.lechuga.unidades += enPaq;
      acc.lechuga.unidadesKg += enPaq;
      acc.lechuga.cajones += cajonesDeKg(keyKg, kgL);
      acc.lechuga.monto += kgL * precioFinal(precios, v.id_control, v.sucursal, keyKg, cliente);
    }
    // Albahaca: solo por unidad (no hay albahaca_kg ni bandeja).
    const qtyAlb = Number(v.albahaca) || 0;
    if (qtyAlb > 0) {
      acc.albahaca.unidades += qtyAlb;
      acc.albahaca.monto += qtyAlb * precioFinal(precios, v.id_control, v.sucursal, 'albahaca', cliente);
    }

    // Los artículos de alta propia. No son plantas de ningún cultivo, así que sus unidades
    // no se mezclan con las de rúcula o lechuga —serían peras sumadas con manzanas— pero su
    // PLATA sí tiene que estar: es facturación del mes como cualquier otra.
    for (const ex of extras) {
      const qty = Number((v as any)[ex.key]) || 0;
      if (qty <= 0) continue;
      acc.otros.unidades += qty;
      if (ex.unidad === 'kg') acc.otros.unidadesKg += qty;
      acc.otros.monto += qty * precioFinal(precios, v.id_control, v.sucursal, ex.key, cliente);
    }
  }
  acc.rucula.monto = Math.round(acc.rucula.monto);
  acc.lechuga.monto = Math.round(acc.lechuga.monto);
  acc.albahaca.monto = Math.round(acc.albahaca.monto);
  acc.otros.monto = Math.round(acc.otros.monto);
  acc.rucula.cajones = Math.round(acc.rucula.cajones);
  acc.lechuga.cajones = Math.round(acc.lechuga.cajones);
  return acc;
}

function lunesDeSemana(d: Date): Date {
  const r = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const dow = r.getDay();
  r.setDate(r.getDate() - (dow === 0 ? 6 : dow - 1));
  return r;
}
const fmtISOLocal = (d: Date) => {
  const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, '0'), day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

// ── Ventas por cultivo (unidades), últimas N semanas calendario (lunes a domingo),
// terminando en la SEMANA EN CURSO.
//
// La semana actual se incluía afuera por estar incompleta, y eso dejaba el gráfico
// mirando siempre para atrás: un miércoles, lo más nuevo era de hace diez días. Ahora
// entra, pero marcada —va `enCurso` y cuántos días lleva— porque un lunes a la mañana esa
// barra va a ser casi cero y eso no es una caída de ventas, es que la semana recién
// arranca. Quien la dibuja tiene que decirlo.
//
// A diferencia de evolucionVentaPorArticuloSemanal, no depende de qué semanas tengan
// ventas cargadas: si hubo un hueco de carga, esa semana aparece en 0 en vez de saltarse
// silenciosamente a semanas más viejas para completar N, lo que corría las etiquetas y
// hacía parecer "actual" un dato de varios meses atrás. ──
export interface PuntoVentaCultivoSemana {
  semana: string; label: string; rucula: number; lechuga: number;
  // La parte del volumen de la semana que salió en cajón: en paquete-equivalente (lo que
  // suma a rucula/lechuga) y en bultos, que es como se cuenta en el galpón.
  ruculaCaj: number; lechugaCaj: number; cajones: number;
  enCurso?: boolean;        // la semana todavía no terminó
  diasTranscurridos?: number; // cuántos de los 7 días ya pasaron
}
export function ventasPorCultivoUltimasSemanas(
  ventas: VentaDia[], precios: PrecioVenta[], clientes: ClienteVenta[], n = 4, hoy: Date = new Date(), lotes: Lote[] = []
): PuntoVentaCultivoSemana[] {
  const lunesActual = lunesDeSemana(hoy);
  const hoyStr = fmtISOLocal(hoy);
  const puntos: PuntoVentaCultivoSemana[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const lunes = new Date(lunesActual); lunes.setDate(lunes.getDate() - i * 7);
    const domingo = new Date(lunes); domingo.setDate(domingo.getDate() + 6);
    const desde = fmtISOLocal(lunes), hasta = fmtISOLocal(domingo);
    const r = ventasEnRango(ventas, precios, clientes, desde, hasta, lotes);
    const enCurso = i === 0;
    // Los días que ya pasaron, contando el de hoy: es lo que permite leer la barra sin
    // confundir una semana que empieza con una semana mala.
    const diasTranscurridos = enCurso
      ? Math.min(7, Math.round((new Date(hoyStr + 'T12:00:00').getTime() - new Date(desde + 'T12:00:00').getTime()) / 86400000) + 1)
      : 7;
    puntos.push({
      semana: desde,
      label: `${String(lunes.getDate()).padStart(2, '0')}/${String(lunes.getMonth() + 1).padStart(2, '0')}`,
      rucula: r.rucula.unidades, lechuga: r.lechuga.unidades,
      ruculaCaj: r.rucula.unidadesKg, lechugaCaj: r.lechuga.unidadesKg,
      cajones: r.rucula.cajones + r.lechuga.cajones,
      enCurso, diasTranscurridos,
    });
  }
  return puntos;
}

// ── Ventas cargadas de la semana en curso (lunes → hoy), agrupadas por día y por
// cliente — para el recuadro de "Ventas de esta semana" en la carga diaria. Incluye
// todo lo cargado (facturado o no), a diferencia de facturadasHoy que solo trae lo ya
// exportado. Los días futuros de la semana (aún no llegan) y los días sin ninguna
// carga se omiten, para no mostrar filas vacías sin valor informativo. ──
const DOW_LARGO = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
export interface ClienteDiaCargado { nombre: string; totalPaq: number; totalKg: number }
export interface DiaCargado { fecha: string; label: string; clientes: ClienteDiaCargado[]; totalPaqDia: number; totalKgDia: number }
export function ventasCargadasSemana(ventas: VentaDia[], clientes: ClienteVenta[], hoy: Date = new Date()): DiaCargado[] {
  const nombreMap = new Map(clientes.map((c) => [c.id_control, nombreClienteVisible(c)]));
  const lunes = lunesDeSemana(hoy);
  const hoyStr = fmtISOLocal(hoy);
  const KEYS_PAQ = ['rucula', 'lechuga_crespa', 'hoja_roble', 'bandeja_rucula', 'albahaca'] as const;
  const KEYS_KG = ['rucula_kg', 'lechuga_kg', 'lechuga_kg_crespa', 'lechuga_kg_roble'] as const;
  const dias: DiaCargado[] = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(lunes); d.setDate(lunes.getDate() + i);
    const fecha = fmtISOLocal(d);
    if (fecha > hoyStr) break;
    const porCliente = new Map<string, ClienteDiaCargado>();
    for (const v of ventas) {
      if (String(v.fecha || '').split(/[T ]/)[0] !== fecha) continue;
      const totalPaq = KEYS_PAQ.reduce((a, k) => a + (Number((v as any)[k]) || 0), 0);
      const totalKg = KEYS_KG.reduce((a, k) => a + (Number((v as any)[k]) || 0), 0);
      if (totalPaq <= 0 && totalKg <= 0) continue;
      const nombre = nombreMap.get(v.id_control) || v.nombre_cliente || v.id_control;
      const prev = porCliente.get(nombre) || { nombre, totalPaq: 0, totalKg: 0 };
      prev.totalPaq += totalPaq; prev.totalKg += totalKg;
      porCliente.set(nombre, prev);
    }
    if (porCliente.size === 0) continue;
    const clientesDia = Array.from(porCliente.values()).sort((a, b) => b.totalPaq - a.totalPaq);
    dias.push({
      fecha,
      label: `${DOW_LARGO[d.getDay()]} ${d.getDate()}/${d.getMonth() + 1}`,
      clientes: clientesDia,
      totalPaqDia: clientesDia.reduce((a, c) => a + c.totalPaq, 0),
      totalKgDia: clientesDia.reduce((a, c) => a + c.totalKg, 0),
    });
  }
  return dias;
}
