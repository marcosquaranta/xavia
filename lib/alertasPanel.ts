import type { Lote, Articulo, StockMes, Movimiento } from './types';
import { calcularUsoTeorico, type DriversMes } from './usoTeorico';
import { diasSinCargarEnergia, type ConsumoEnergiaRow } from './consumoEnergia';

// categoria 'lote_atraso' = atraso puntual de trasplante/cosecha de un lote — ese detalle
// ya se ve en las secciones "Cosechar"/"Trasplantar" del home (con su propio color por
// tiempo transcurrido), así que el Panel las excluye de "Alertas" para no duplicar.
export interface Alerta { tipo: 'error' | 'warn' | 'info'; msg: string; lote?: string; href?: string; prioridad?: number; categoria?: 'lote_atraso' | 'general'; clave?: string }

function safeDate(s: any): Date | null {
  try { const str = String(s || '').split(/[\sT]/)[0]; return str ? new Date(str + 'T12:00:00') : null; } catch { return null; }
}

// ── Motivo de alerta de calidad de una cosecha puntual — compartido entre el Panel
// ("Desvíos y calidad de cosecha") y la ficha del lote, para no duplicar los umbrales. ──
export type MotivoAlertaCosecha = 'desvio' | 'descarte' | 'densidad';
export const UMBRAL_DESCARTE_PCT = 0.10;
export function motivoAlertaCosecha(mov: Movimiento, esRucula: boolean): MotivoAlertaCosecha | null {
  if (mov.tipo !== 'cosecha') return null;
  if (mov.nivel_alerta === 'amarillo' || mov.nivel_alerta === 'rojo') return 'desvio';
  const plantasEstMov = Number(mov.plantas_estimadas) || 0;
  if (!esRucula && plantasEstMov > 0 && Number(mov.descarte_calculado) / plantasEstMov > UMBRAL_DESCARTE_PCT) return 'descarte';
  if (esRucula && Number(mov.plantas_por_unidad_real) > 3) return 'densidad';
  return null;
}

// Alertas de producción del Panel (home) — extraído acá para poder reutilizarlo también
// en el reporte semanal por mail.
export function generarAlertas(lotes: Lote[], tubosMesadas: any[], ciclosRealesMap: Map<string, number>, ocGlobal: number): Alerta[] {
  const hoy = new Date();
  const alertas: Alerta[] = [];

  // F1 de la última cosecha por cultivo (para detectar lotes lentos en F1) — se compara
  // contra la cosecha más reciente, no contra un promedio histórico: un promedio de
  // todas las cosechas queda desactualizado y mezcla variedades con ritmos distintos.
  const ultimoF1Map = new Map<string, number>();
  const cosechadosConF1 = lotes.filter(l => l.estado === 'cosechado' && Number(l.dias_f1) > 0);
  for (const vNorm of ['lechuga', 'rucula']) {
    const grupo = cosechadosConF1.filter(l => {
      const v = String(l.variedad || '').toLowerCase();
      return vNorm === 'rucula' ? v.includes('rucula') || v.includes('rúcula') : !v.includes('rucula') && !v.includes('rúcula');
    }).sort((a, b) => String(b.fecha_cosecha || '').localeCompare(String(a.fecha_cosecha || '')));
    if (grupo.length > 0) ultimoF1Map.set(vNorm, Number(grupo[0].dias_f1));
  }

  for (const l of lotes.filter(l => l.estado === 'activo')) {
    const diasSiembra = (() => { const f = safeDate(l.fecha_siembra); return f ? Math.round((hoy.getTime() - f.getTime()) / 86400000) : 0; })();
    const diasF2 = (() => { const f = safeDate(l.fecha_f2); return f ? Math.round((hoy.getTime() - f.getTime()) / 86400000) : 0; })();
    const diasF1 = (() => { const f = safeDate(l.fecha_f1); return f && l.fase_actual === 'fase_1' ? Math.round((hoy.getTime() - f.getTime()) / 86400000) : 0; })();
    const varNorm = String(l.variedad || '').toLowerCase();
    const esR = varNorm.includes('rucula') || varNorm.includes('rúcula');
    const cicloEst = ciclosRealesMap.get(l.variedad) || (esR ? 35 : 80);
    const f2Est = esR ? 28 : 40; // días esperados en F2

    // 🔴 Lote pasado en F2 (> ciclo * 130%)
    if (diasSiembra > cicloEst * 1.3 && l.fase_actual === 'fase_2') {
      alertas.push({ tipo: 'error', msg: `Lote ${l.id_lote} lleva ${diasSiembra}d de ${cicloEst}d est. — vencido`, lote: l.id_lote, categoria: 'lote_atraso' });
    }

    // 🔴 F2 muy extendida (> f2Est * 130%)
    if (l.fase_actual === 'fase_2' && diasF2 > f2Est * 1.3) {
      alertas.push({ tipo: 'error', msg: `${l.id_lote} lleva ${diasF2}d en F2 (est. ${f2Est}d) — revisar`, lote: l.id_lote, categoria: 'lote_atraso' });
    }

    // 🟡 F1 muy extendida (vs. la última cosecha de ese cultivo)
    const refF1 = ultimoF1Map.get(esR ? 'rucula' : 'lechuga') || (esR ? 10 : 20);
    if (l.fase_actual === 'fase_1' && diasF1 > refF1 * 1.5 && diasF1 > 15) {
      alertas.push({ tipo: 'warn', msg: `${l.id_lote} lleva ${diasF1}d en F1 (últ. cosecha: ${refF1}d) — demorado`, lote: l.id_lote, categoria: 'lote_atraso' });
    }

    // 🟡 Lote en plantinera > 30 días
    if (l.fase_actual === 'plantin' && diasSiembra > 30) {
      alertas.push({ tipo: 'warn', msg: `${l.id_lote} lleva ${diasSiembra}d en plantinera — trasplantar`, lote: l.id_lote, categoria: 'lote_atraso' });
    }
  }

  // 🟡 Sin siembras en últimos 7 días
  const hace7 = new Date(hoy); hace7.setDate(hoy.getDate() - 7);
  const siembrasRecientes = lotes.filter(l => { const f = safeDate(l.fecha_siembra); return f && f >= hace7; });
  if (siembrasRecientes.length === 0) {
    alertas.push({ tipo: 'warn', msg: 'Sin siembras en los últimos 7 días — posible gap de producción', categoria: 'general' });
  }

  // La alerta de "ocupación global > 95% — sin espacio para nuevos trasplantes" se sacó a
  // pedido: estar cerca del 100% es el estado NORMAL y deseado de las naves, así que
  // saltaba casi todos los días sin que hubiera nada para hacer al respecto. El % de
  // ocupación sigue a la vista abajo del bloque de alertas y en /ocupacion.

  // 🔵 Mesadas F2 con capacidad > 50% libre (oportunidad) — con cantidad de tubos y
  // posiciones (tubos × orificios/tubo = plantas que entran) para que se note el peso
  // real de la oportunidad, no solo el %. Excluye las totalmente vacías (tubos_ocupados
  // === 0): esas siempre cumplen ">50% libre" también, así que sin este filtro salían
  // duplicadas con la alerta de "vacía" de más abajo — misma mesada, dos avisos.
  for (const nave of tubosMesadas) {
    for (const m of nave.mesadas || []) {
      if (m.sector_fase === 'fase_2' && m.tubos_totales > 10 && m.tubos_ocupados > 0 && m.tubos_libres > m.tubos_totales * 0.5) {
        alertas.push({ tipo: 'info', msg: `${m.nombre.replace(/^Nave \d+ - /, '')} F2 al ${m.ocupacion_pct}% — espacio disponible (${m.tubos_libres} de ${m.tubos_totales} tubos libres${m.posiciones_totales > 0 ? `, ${m.posiciones_totales.toLocaleString('es-AR')} posiciones en total` : ''})`, categoria: 'general' });
      }
    }
  }

  // 🔵 Mesadas vacías (prioridad 0 — van primero) — mismo criterio, para darle más peso
  // a una mesada grande vacía que a una chica.
  for (const nave of tubosMesadas) {
    for (const m of nave.mesadas || []) {
      if (m.tubos_totales > 10 && m.tubos_ocupados === 0) {
        alertas.push({ tipo: 'info', msg: `${m.nombre.replace(/^Nave \d+ - /, '')} — vacía (${m.tubos_totales} tubos${m.posiciones_totales > 0 ? `, ${m.posiciones_totales.toLocaleString('es-AR')} posiciones en total` : ''})`, prioridad: 0, categoria: 'general' });
      }
    }
  }

  // Ordenar: vacías primero, luego errores, warn, info
  alertas.sort((a, b) => {
    const pa = a.prioridad ?? ({ error: 1, warn: 2, info: 3 } as any)[a.tipo];
    const pb = b.prioridad ?? ({ error: 1, warn: 2, info: 3 } as any)[b.tipo];
    return pa - pb;
  });

  return alertas;
}

function numAP(v: any): number { const n = Number(v); return isNaN(n) ? 0 : n; }

// Vacío no es cero. Es la distinción que hace toda la diferencia en estas alertas: una
// celda sin cargar significa "todavía no se contó", y leerla como 0 hace que la app crea
// que no queda nada y avise de reponer insumos que están llenos. Pasa todos los meses, en
// los primeros días, hasta que alguien carga el cierre del mes anterior.
function cargado(v: any): boolean {
  if (v === null || v === undefined) return false;
  const t = String(v).trim();
  return t !== '' && !isNaN(Number(t));
}

// Y un cero tampoco es un conteo.
//
// La celda vacía no es el único caso. Las filas del mes se crean solas cuando alguien carga
// una compra o un gasto de ese insumo (api/stocks/comprar, gastos-aplicar, compras-masivas):
// heredan el inicial del mes anterior, y si el mes anterior todavía no estaba cerrado,
// heredan un 0. A partir de ahí la fila existe, el 0 pasa el filtro de `cargado`, y la
// alerta sale diciendo "quedan ~0 días" de algo que está lleno. Es lo que vio Marcos el
// 2-dic-2026 con las bolsas y las semillas.
//
// Un insumo que de verdad esté en cero se agota igual por la vía larga: el cierre contado
// del mes anterior, que es un número que alguien escribió a propósito. Preferimos callar un
// cero real antes que gritar cuatro ceros inventados — una alerta falsa por mes enseña a
// ignorar el bloque entero.
function contado(v: any): boolean {
  return cargado(v) && Number(String(v).trim()) > 0;
}

// 🔴 Insumos con stock estimado por debajo de N días de uso — mismo motor que "Uso Teórico"
// de Stocks (calcularUsoTeorico + drivers de producción/venta), pero acá se usa para proyectar
// el stock ACTUAL (a hoy, no a fin de mes) y compararlo contra el ritmo de consumo diario.
// Solo se evalúan artículos con fórmula configurada y con algún historial en Stocks — sin eso
// no hay forma de estimar nada (evita falsos positivos en artículos nunca cargados).
// Días de stock por debajo de los cuales se avisa. El default son 15 días, pero el
// packaging (bolsas) va a 60: se compra a fábrica, con lote mínimo y entrega larga, así
// que enterarse con 15 días de aire es enterarse tarde. A pedido explícito, sept-2026.
//
// Se puede pisar artículo por artículo con la columna `dias_stock_seguridad` en la hoja
// Articulos (si está vacía, manda el default de su categoría).
export const DIAS_SEGURIDAD_DEFAULT = 15;
export const DIAS_SEGURIDAD_PACKAGING = 60;
const ES_PACKAGING = ['packaging', 'bolsa'];

export function diasSeguridadDeArticulo(art: Articulo, porDefecto = DIAS_SEGURIDAD_DEFAULT): number {
  const propio = Number((art as any).dias_stock_seguridad);
  if (propio > 0) return propio;
  const txt = `${art.categoria || ''} ${art.articulo || ''}`.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  if (ES_PACKAGING.some((k) => txt.includes(k))) return DIAS_SEGURIDAD_PACKAGING;
  return porDefecto;
}

// ── Cobros avisados que nadie imputó ─────────────────────────────────────────────────
//
// Un aviso de pago en la bandeja saca a esas facturas del reclamo del lunes (ver
// lib/comprometidas.ts). Esa es una decisión razonable y también una forma de silencio: la
// factura deja de aparecer en todos lados y el único rastro es una fila en una bandeja que
// nadie mira todos los días.
//
// El caso que lo hace obligatorio es el de los clientes que pagan en persona, como La
// Esperanza: no hay transferencia que conciliar, la plata entra a la caja de alguno de los
// socios, y el aviso se puede quedar semanas sin imputar. La factura está bien cubierta —el
// cliente pagó— pero hay una pregunta abierta que no es "¿nos pagaron?" sino
// "¿DÓNDE ESTÁ ESA PLATA?". Esa pregunta no vivía en ningún lado.
//
// Por eso son dos alertas y no una. Las que todavía están en fecha son un recordatorio
// tibio; las vencidas ya volvieron a reclamarse solas y son un aviso de que el compromiso
// no se cumplió o que la imputación se traspapeló.
export function alertasCobrosComprometidos(
  sinImputar: { cliente: string; importe: number; dias: number; vencida: boolean; idItem: string }[],
): Alerta[] {
  if (!sinImputar.length) return [];
  const alertas: Alerta[] = [];
  const fmt$ = (n: number) => '$' + Math.round(n).toLocaleString('es-AR');

  // Por aviso, no por factura: un aviso que paga seis facturas es UNA plata que imputar, y
  // seis alertas idénticas serían seis veces el mismo pendiente.
  const porItem = new Map<string, { cliente: string; importe: number; dias: number; vencida: boolean }>();
  for (const f of sinImputar) if (!porItem.has(f.idItem)) porItem.set(f.idItem, f);

  const vencidos = [...porItem.values()].filter(f => f.vencida);
  const enFecha = [...porItem.values()].filter(f => !f.vencida);

  if (vencidos.length) {
    const total = vencidos.reduce((a, f) => a + f.importe, 0);
    alertas.push({
      tipo: 'error', categoria: 'general',
      msg: `${vencidos.length} cobro(s) avisado(s) por ${fmt$(total)} pasaron la fecha prometida y siguen sin imputar `
        + `(${vencidos.map(f => `${f.cliente}, ${f.dias}d`).join(' · ')}). Sus facturas volvieron a entrar en el reclamo.`,
      href: '/cobranzas',
      clave: 'cobros_comprometidos_vencidos',
    });
  }
  if (enFecha.length) {
    const total = enFecha.reduce((a, f) => a + f.importe, 0);
    alertas.push({
      tipo: 'warn', categoria: 'general',
      msg: `${enFecha.length} cobro(s) avisado(s) por ${fmt$(total)} esperan imputación `
        + `(${enFecha.map(f => f.cliente).join(' · ')}). Sus facturas no se reclaman mientras tanto — falta decir a qué cuenta o caja entró la plata.`,
      href: '/cobranzas',
      clave: 'cobros_comprometidos',
    });
  }
  return alertas;
}

// ── Los primeros días del mes, sin el cierre anterior cargado ───────────────────────
//
// El stock inicial de un mes es el final del anterior. Hasta que alguien carga ese cierre,
// la alerta tiene que estimar desde el último conteo real que haya — y si ese conteo es de
// hace dos meses, el uso teórico acumulado lo lleva a cero y salta todo junto.
//
// Es lo que pasaba los primeros días de cada mes: veinte alertas de reponer insumos que
// están llenos. El problema no es que la estimación sea mala, es que en esos días no hay
// con qué estimar, y una alerta sin fundamento entrena a ignorar el bloque entero — justo
// donde también aparecen las de verdad.
//
// Así que se callan, pero NO en silencio: se avisa una sola vez que están pausadas y por
// qué. Desactivar avisos sin decirlo es peor que el ruido que evita.
export const DIAS_GRACIA_CIERRE = 4;

export function alertasStockBajo(
  articulos: Articulo[], stocks: StockMes[],
  driversActual: DriversMes, driversMesAnterior: DriversMes,
  anioActual: number, mesActual: number, diasEnMesAnterior: number, umbralDias = DIAS_SEGURIDAD_DEFAULT
): Alerta[] {
  const diasTranscurridos = new Date().getDate();
  const enGracia = diasTranscurridos <= DIAS_GRACIA_CIERRE;
  // Cuántos artículos se callaron por esto, para poder decirlo en una línea al final.
  let silenciadosPorCierre = 0;
  let mesAnteriorNum = mesActual - 1, anioAnteriorNum = anioActual;
  if (mesAnteriorNum === 0) { mesAnteriorNum = 12; anioAnteriorNum--; }

  const alertas: Alerta[] = [];
  // Se saltean las categorías sin uso teórico: la alerta proyecta el stock con ese mismo
  // número, así que sin uso teórico confiable no hay proyección confiable que avisar.
  // ── Alcance: todo insumo con fórmula de uso declarada ─────────────────────────────
  //
  // Antes se saltaban además las categorías que por defecto no usan uso teórico
  // (fertilizantes, ácido, cajones, varios). La regla de categoría tiene sentido como
  // DEFAULT —en esos rubros la dosificación va por lectura de tanque, no por planchas
  // sembradas— pero deja de tenerlo cuando alguien se tomó el trabajo de escribir una
  // fórmula para ese artículo: eso es una decisión explícita, y la categoría es una
  // suposición sobre la clase.
  //
  // Así que manda la fórmula. Un artículo de esas categorías SIN fórmula sigue afuera, que
  // es el caso que la regla original protegía.
  //
  // Ojo: `usoTeoricoDeArticulo` sigue devolviendo null para esas categorías y la pantalla de
  // Uso Teórico sigue mostrando "—". Son preguntas distintas: allá es "¿este número sirve
  // para comparar consumos?" y acá "¿hay con qué estimar cuándo se acaba?".
  for (const art of articulos.filter((a) => a.activo === 'SI' && a.formula_uso)) {
    const stockDelArticulo = stocks.filter((s) => String(s.id_articulo) === String(art.id_articulo));
    if (!stockDelArticulo.length) continue; // sin ningún registro histórico, no se puede estimar

    const actualRow = stockDelArticulo.find((s) => String(s.anio) === String(anioActual) && String(s.mes) === String(mesActual));
    const anteriorRow = stockDelArticulo.find((s) => String(s.anio) === String(anioAnteriorNum) && String(s.mes) === String(mesAnteriorNum));
    const comp = numAP(actualRow?.compras);
    const finManual = numAP(actualRow?.stock_final);
    const factor = Number(art.factor_uso) || 0;

    // ── De dónde sale el stock del que se parte ──
    //
    // El stock inicial del mes es, por definición, el final del mes anterior. Mientras ese
    // cierre no esté cargado la celda está vacía, y leerla como 0 hacía que estas alertas
    // salieran todas juntas los primeros días de cada mes diciendo que no queda nada de
    // nada. Son alertas al pedo y, peor, entrenan a ignorar el bloque entero justo donde
    // también aparecen las de verdad.
    //
    // Si el inicial no está cargado se busca el último cierre real que haya, de cualquier
    // mes, y se descuenta el uso teórico desde entonces. Si no hay ningún cierre real en
    // toda la historia del artículo, no se avisa nada: no se puede proyectar un stock a
    // partir de un número que nadie contó nunca.
    //
    // Un 0 cuenta como "sin cargar" (ver `contado`): la fila del mes puede haberse creado
    // sola al cargar una compra, con el inicial heredado en cero. Cuando eso pasa se usa el
    // cierre del mes anterior, que es lo que Marcos pidió el 2-dic-2026: tomar el final del
    // mes pasado hasta que alguien cargue el inicial nuevo.
    const iniCargado = contado(actualRow?.stock_inicial) || contado(anteriorRow?.stock_final);
    const iniPropio = !!actualRow && contado(actualRow.stock_inicial);
    const ini = iniPropio ? numAP(actualRow!.stock_inicial) : numAP(anteriorRow?.stock_final);

    // El último mes con cierre contado, para poder estimar cuando falta el inicial.
    const ultimoCierre = iniCargado ? null : [...stockDelArticulo]
      .filter((r) => contado(r.stock_final))
      .sort((a, b) => (Number(b.anio) - Number(a.anio)) || (Number(b.mes) - Number(a.mes)))[0];
    if (!iniCargado && !ultimoCierre) continue;
    // Sin el cierre del mes anterior y recién empezado el mes: no hay con qué estimar bien.
    // Se cuenta y se sigue; la línea que lo explica va al final.
    if (!iniCargado && enGracia) { silenciadosPorCierre++; continue; }

    // Stock "del momento": si ya hay un conteo manual cargado este mes se usa ese (más preciso
    // que cualquier estimación); si no, se proyecta inicial + compras − uso teórico acumulado
    // en lo que va del mes (drivers reales a la fecha, no proyectados).
    const usoTeoricoActual = calcularUsoTeorico(art.formula_uso, factor, driversActual);

    // Ritmo diario: preferimos el mes pasado COMPLETO (más estable) y sólo si no hay uso ahí
    // (insumo nuevo, estacional, etc.) caemos al ritmo parcial de lo que va del mes actual.
    const usoTeoricoMesAnterior = calcularUsoTeorico(art.formula_uso, factor, driversMesAnterior);
    let usoPorDia: number | null = null;
    if (usoTeoricoMesAnterior && usoTeoricoMesAnterior > 0 && diasEnMesAnterior > 0) usoPorDia = usoTeoricoMesAnterior / diasEnMesAnterior;
    else if (usoTeoricoActual && usoTeoricoActual > 0 && diasTranscurridos > 0) usoPorDia = usoTeoricoActual / diasTranscurridos;
    if (!usoPorDia || usoPorDia <= 0) continue;

    // Stock "del momento". Por orden de confianza: un conteo manual de este mes, después el
    // inicial cargado menos el uso teórico de lo que va del mes, y por último —cuando el
    // cierre del mes anterior todavía no se cargó— el último cierre real descontándole el
    // uso estimado de todos los días transcurridos desde entonces.
    let stockActual: number;
    let estimado = false;
    if (finManual > 0) {
      stockActual = finManual;
    } else if (iniCargado) {
      stockActual = Math.max(0, ini + comp - (usoTeoricoActual ?? 0));
    } else {
      // Días desde el cierre de ese mes hasta hoy.
      const finDeAquelMes = new Date(Number(ultimoCierre!.anio), Number(ultimoCierre!.mes), 0);
      const dias = Math.max(0, Math.round((Date.now() - finDeAquelMes.getTime()) / 86400000));
      stockActual = Math.max(0, numAP(ultimoCierre!.stock_final) + comp - usoPorDia * dias);
      estimado = true;
    }

    const diasDeUso = stockActual / usoPorDia;
    const umbralArticulo = diasSeguridadDeArticulo(art, umbralDias);
    if (diasDeUso < umbralArticulo) {
      const diasTxt = Math.max(0, Math.round(diasDeUso));
      const fmt = (n: number) => n.toLocaleString('es-AR', { maximumFractionDigits: 1 });
      const u = art.unidad_medida;
      // ── Cuánta cuenta se muestra ───────────────────────────────────────────────
      //
      // La cuenta entera se había puesto a pedido, para poder ver si un número raro venía
      // de un stock inicial mal cargado o si era real. Pero cuando el stock sale de un
      // CONTEO MANUAL no hay cuenta que revisar: alguien lo contó. Ahí la línea entera
      // sobra y solo hace que la alerta no entre en el ancho de la pantalla.
      // (Marcos, 13-dic-2026: "sé más breve en las alertas".)
      //
      // Donde el número SÍ puede estar mal —el estimado desde un cierre viejo, el teórico
      // armado con inicial + compras − uso— la cuenta se deja entera, porque es justo el
      // caso en que hay que poder revisarla.
      const cuenta = finManual > 0
        ? `${fmt(finManual)} ${u} contados`
        : estimado
          ? `estimado desde el último cierre contado (${ultimoCierre!.mes}/${ultimoCierre!.anio}: ${fmt(numAP(ultimoCierre!.stock_final))} ${u}) = ~${fmt(stockActual)} ${u} — falta cargar el cierre del mes anterior`
          // De dónde salió el inicial, dicho: "stock inicial 0" era justamente lo que no se
          // entendía, porque no distinguía el cero contado del cero que nadie cargó.
          : `stock inicial ${fmt(ini)} ${u}${iniPropio ? '' : ` (cierre de ${mesAnteriorNum}/${anioAnteriorNum}, falta cargar el inicial del mes)`}`
            + `${comp > 0 ? ` + compras ${fmt(comp)} ${u}` : ''} − uso teórico al día ${diasTranscurridos} (${fmt(usoTeoricoActual ?? 0)} ${u}) = stock teórico ${fmt(stockActual)} ${u}`;
      // El motivo adelante, y la cuenta atrás.
      //
      // Antes el mensaje arrancaba con la cuenta y terminaba con "(mínimo 60d) — reponer", así
      // que un artículo con 42 días de stock se leía como urgente cuando lo único que pasaba
      // era que el mínimo configurado para ese artículo es alto. El dato que decide si hay que
      // hacer algo es la comparación, no el detalle del cálculo: va primero.
      // "5 días (mín. 30)" dice lo mismo que la frase larga y se lee de un vistazo: el
      // dato que decide es la comparación, y el link del título lleva a cambiar el mínimo.
      const quedanTxt = `${diasTxt} días (mín. ${umbralArticulo})`;
      alertas.push({
        tipo: 'error',
        msg: `${art.articulo} — ${quedanTxt} · ${cuenta} · ${fmt(usoPorDia)} ${u}/día`,
        // A la ficha del artículo, abierta: es donde se cambia el mínimo. Sin el link hay que
        // acordarse de que eso se configura, y dónde.
        href: `/admin/articulos?art=${encodeURIComponent(String(art.id_articulo))}`,
        // Por artículo, no por texto: el mensaje lleva números que cambian todos los días y
        // un descarte atado al texto duraría hasta el próximo recálculo.
        clave: `stockbajo__${art.id_articulo}`,
      });
    }
  }

  // Una sola línea, informativa, al final. No es un error: es el estado de las alertas.
  // Sin esto, “no hay alertas de stock” los primeros días del mes significaría dos cosas
  // distintas —todo bien, o nadie cargó el cierre— y no habría forma de distinguirlas.
  if (silenciadosPorCierre > 0) {
    alertas.push({
      tipo: 'info',
      categoria: 'general',
      msg: `Alertas de stock en pausa para ${silenciadosPorCierre} insumo(s): falta cargar el cierre del mes pasado, `
        + `así que no hay stock inicial del cual partir. Se reactivan al cargarlo, o solas a partir del día ${DIAS_GRACIA_CIERRE + 1}.`,
      href: '/stocks',
      clave: 'stock_sin_cierre_anterior',
    });
  }

  return alertas;
}

// ── Falta cargar la boleta de luz ────────────────────────────────────────────────────
//
// Marcos lo pidió explícitamente (14-dic-2026). Sin esto la serie se llena a los tirones:
// alguien se acuerda cada tanto, carga tres boletas juntas de memoria y el eje queda con
// huecos que después nadie puede reconstruir, porque la boleta de papel ya no está.
//
// No tiene cron propio: se engancha en lo que ya corre —el Panel y el mail de alertas de
// área— porque un cron nuevo para un aviso cada dos meses es más cosas que pueden fallar
// que las que resuelve.
//
// El umbral y la cuenta viven en lib/consumoEnergia.ts, igual que el resto.
export function alertaEnergiaPendiente(registros: ConsumoEnergiaRow[], hoy: string): Alerta | null {
  const dias = diasSinCargarEnergia(registros, hoy);
  if (dias === null) return null;
  return {
    tipo: 'warn', categoria: 'general',
    msg: `Hace ${dias} días que terminó el último período de luz cargado. La boleta es bimestral: `
      + 'probablemente haya una sin cargar, y sin ella el consumo por planta de ese bimestre no existe.',
    href: '/estadisticas',
    clave: 'energia_pendiente',
  };
}
