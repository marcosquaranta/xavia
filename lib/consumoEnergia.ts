import type { Lote, Gasto } from './types';
import { plantasCosechadasEnRango } from './productividad';

// ── El consumo eléctrico ─────────────────────────────────────────────────────────────
//
// Marcos, 14-dic-2026. El consumo se cuadruplicó en dos años —feb-mar fue 2.160 kWh en
// 2024, 4.772 en 2025 y 8.237 en 2026— y mirando el kWh pelado no se puede saber si eso es
// que la producción creció o que se está gastando de más. Por eso el número que importa no
// es el consumo sino el consumo POR PLANTA, y por eso esto existe.
//
// Decisiones tomadas ese día, que no se vuelven a discutir:
//
// • La carga es a mano, en Estadísticas. La boleta llega en papel cada dos meses: no hay
//   nada que automatizar y una pantalla de Admin para doce filas al año es más trabajo que
//   el que ahorra.
//
// • NO se separa la categoría `energia_agua` del EERR. Se evaluó y se descartó: partir una
//   categoría que ya tiene dos años de historia cargada rompe la comparación contra todo lo
//   anterior, y lo único que se gana es no cargar el importe dos veces. En vez de eso, la
//   pantalla CRUZA lo cargado acá contra lo que hay en Gastos del mismo período y avisa si
//   no coincide. Avisa, no bloquea: las fechas de la boleta y las del pago casi nunca caen
//   en el mismo mes, así que una diferencia puede ser normal.
//
// • El eje es BIMESTRAL. La boleta cubre dos meses y repartirla por mitades para tener un
//   eje mensual quedaría más prolijo y sería falso: nadie sabe cuánto de ese consumo fue de
//   cada mes. Para el ratio contra producción se suma la cosecha de los dos meses que
//   cubre la boleta, que es la única comparación que el dato soporta.
//
// • Sin importe o sin cosecha, HUECO. Un cero en un gráfico es un dato: dice "ese bimestre
//   no se gastó nada". Lo que pasa en realidad es que no lo sabemos.
//
// Esta es la única cuenta: la usan el gráfico de la pantalla, el bloque del informe de
// cierre y la alerta de carga pendiente. Si cada uno hiciera la suya, tarde o temprano el
// mail diría un número y la pantalla otro.

export const HOJA_ENERGIA = 'ConsumoEnergia';
export const HEADERS_ENERGIA = [
  'id', 'periodo_desde', 'periodo_hasta', 'kwh', 'importe', 'medidor', 'usuario', 'fecha_carga', 'nota',
];

// A los cuántos días de terminado el último período cargado se avisa que falta la boleta.
// La boleta es bimestral (60 días) y tarda en llegar: 70 da el margen justo para que no
// avise sobre una boleta que todavía está en el buzón.
export const DIAS_AVISO_ENERGIA = 70;

// Cuánto puede diferir lo cargado acá de lo que hay en Gastos antes de avisar. Es un 5%
// porque el cruce es contra la categoría energia_agua COMPLETA, que también tiene el agua y
// el gas: nunca van a dar exactamente igual.
export const TOLERANCIA_GASTOS_PCT = 5;

// ── Cuánta cosecha hace falta para que el ratio signifique algo ──────────────────────
//
// Los lotes en la app arrancan en marzo de 2026. El bimestre feb-mar 2026 cae justo en el
// borde: tiene la boleta entera cargada y apenas unos cientos de plantas cosechadas,
// porque los primeros lotes todavía estaban creciendo. Dividir una cosa por la otra da
// 20.592 kWh por cada 1.000 plantas contra los ~100 de un bimestre normal — un pico de
// doscientas veces que rompe la escala del gráfico y hace ilegible toda la línea.
//
// Y el pico no es un dato: no es que en febrero se haya gastado doscientas veces más por
// planta, es que no sabemos cuántas plantas hubo. Eso es un hueco, igual que un importe
// sin cargar. Debajo de este piso el período no tiene ratio.
//
// 5.000 plantas es cerca del 5% de lo que da un bimestre normal: alcanza para descartar
// los bordes sin tapar un bimestre flojo de verdad.
export const PLANTAS_MIN_RATIO = 5000;

// ── Cuándo una barra no se puede comparar con las de al lado ─────────────────────────
//
// La boleta normal son unos 60 días, y mientras todas midan lo mismo las barras se pueden
// comparar de un vistazo. Cuando una no, el alto de la barra deja de significar lo que
// parece: es el consumo del período entero, no el ritmo.
//
// Pasa de los dos lados. Mar–Jun 26 son 83 días —son los bimestres 3/26 y 4/26 unidos,
// porque la lectura del medidor del 14-04-2026 partía el tramo en 412 y 96 kWh/día y no
// se sostiene— y su barra sale la más alta de todo el gráfico con 14.280 kWh, cuando en
// ritmo diario (172) está apenas arriba de los 155 del bimestre siguiente. Al revés
// pasaría con un período corto, como el 3/26 suelto antes de unirlo: 20 días y una barra
// que se leía como un pico.
//
// No se corrige el número —esos kWh se consumieron y se pagaron— pero sí se avisa, y la
// tabla muestra los días y el consumo diario, que es lo único comparable entre períodos
// de distinto largo.
export const DIAS_PERIODO_CORTO = 40;
export const DIAS_PERIODO_LARGO = 75;

/** ¿El alto de esta barra se puede comparar con el de las de al lado? */
export function periodoComparable(dias: number): boolean {
  return dias >= DIAS_PERIODO_CORTO && dias <= DIAS_PERIODO_LARGO;
}

export interface ConsumoEnergiaRow {
  id: string;
  periodo_desde: string;   // ISO, fecha real de la boleta
  periodo_hasta: string;
  kwh: number | string;
  importe: number | string;  // vacío = todavía no se cargó
  medidor: string;
  usuario: string;
  fecha_carga: string;
  nota: string;
}

export interface PuntoEnergia {
  id: string;
  desde: string;
  hasta: string;
  /** "Feb–Mar 24" */
  label: string;
  kwh: number;
  /** null = no se cargó el importe */
  importe: number | null;
  /** importe / kwh. null si falta el importe. */
  pesoPorKwh: number | null;
  /** Plantas cosechadas en los dos meses que cubre la boleta. */
  plantas: number;
  /** kWh por cada 1.000 plantas. null si no hay cosecha cargada del período. */
  kwhPor1000: number | null;
  /** Días que cubre la boleta, contando los dos extremos. */
  dias: number;
  /** kWh / días. Es lo único comparable cuando un período no dura lo mismo que los otros. */
  kwhPorDia: number;
  nota: string;
}

const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const num = (v: any) => { const n = Number(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? n : 0; };
const iso = (s: any) => String(s || '').split(/[T ]/)[0];

/** "2024-02-01".."2024-03-31" → "Feb–Mar 24". Si cruza de año, "Dic 24–Ene 25". */
export function labelPeriodo(desde: string, hasta: string): string {
  const [ay, am] = iso(desde).split('-').map(Number);
  const [by, bm] = iso(hasta).split('-').map(Number);
  if (!ay || !by) return `${desde} a ${hasta}`;
  const a = MESES[(am || 1) - 1], b = MESES[(bm || 1) - 1];
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  if (ay === by) return `${cap(a)}–${cap(b)} ${String(ay).slice(2)}`;
  return `${cap(a)} ${String(ay).slice(2)}–${cap(b)} ${String(by).slice(2)}`;
}

/**
 * ¿Este período se pisa con alguno ya cargado? Devuelve el que se pisa, o null.
 *
 * Dos boletas superpuestas suman el mismo consumo dos veces, y el error no se nota nunca:
 * el total queda alto y parece que se gastó de más. Por eso se rechaza al cargar y no se
 * arregla después.
 */
export function periodoSuperpuesto(
  registros: ConsumoEnergiaRow[], desde: string, hasta: string, ignorarId?: string,
): ConsumoEnergiaRow | null {
  const d = iso(desde), h = iso(hasta);
  return registros.find((r) => {
    if (ignorarId && String(r.id) === ignorarId) return false;
    const rd = iso(r.periodo_desde), rh = iso(r.periodo_hasta);
    if (!rd || !rh) return false;
    return d <= rh && h >= rd;
  }) || null;
}

/**
 * La serie completa, del período más viejo al más nuevo. Es lo que dibuja el gráfico y lo
 * que lee el informe de cierre.
 */
export function serieEnergia(registros: ConsumoEnergiaRow[], lotes: Lote[]): PuntoEnergia[] {
  return registros
    .filter((r) => iso(r.periodo_desde) && iso(r.periodo_hasta))
    .map((r) => {
      const desde = iso(r.periodo_desde), hasta = iso(r.periodo_hasta);
      const kwh = num(r.kwh);
      // Vacío y cero no son lo mismo. Una boleta de $0 no existe; lo que existe es una
      // boleta todavía sin cargar, y esa tiene que dejar hueco en la línea.
      const importe = String(r.importe ?? '').trim() === '' ? null : num(r.importe) || null;
      const plantas = plantasCosechadasEnRango(lotes, desde, hasta);
      const dias = Math.max(1, Math.round((Date.parse(hasta) - Date.parse(desde)) / 86400000) + 1);
      return {
        id: String(r.id || `${desde}_${hasta}`),
        desde, hasta,
        label: labelPeriodo(desde, hasta),
        kwh,
        importe,
        pesoPorKwh: importe !== null && kwh > 0 ? Math.round((importe / kwh) * 100) / 100 : null,
        plantas,
        kwhPor1000: plantas >= PLANTAS_MIN_RATIO && kwh > 0 ? Math.round((kwh / plantas) * 1000 * 10) / 10 : null,
        dias,
        kwhPorDia: Math.round(kwh / dias),
        nota: String(r.nota || ''),
      };
    })
    .sort((a, b) => a.desde.localeCompare(b.desde));
}

/** Lo que hay en Gastos de la categoría energia_agua dentro de las fechas de la boleta. */
export function gastoEnergiaDelPeriodo(gastos: Gasto[], desde: string, hasta: string): number {
  const d = iso(desde), h = iso(hasta);
  return gastos
    .filter((g) => g.categoria === 'energia_agua' && iso(g.fecha) >= d && iso(g.fecha) <= h)
    .reduce((a, g) => a + num(g.monto), 0);
}

export interface DesvioGastos { periodo: string; cargado: number; enGastos: number; difPct: number }

/**
 * Los períodos donde el importe cargado no coincide con Gastos. Es el control que
 * reemplaza a separar la categoría del EERR: si alguien carga la boleta acá y se olvida de
 * cargarla en Gastos (o al revés), esto lo dice.
 */
export function desviosContraGastos(serie: PuntoEnergia[], gastos: Gasto[]): DesvioGastos[] {
  const out: DesvioGastos[] = [];
  for (const p of serie) {
    if (p.importe === null) continue;
    const enGastos = gastoEnergiaDelPeriodo(gastos, p.desde, p.hasta);
    // Sin nada cargado en Gastos no hay desvío que reportar: es un gasto que falta cargar,
    // y de eso ya avisa la pantalla de Gastos.
    if (enGastos <= 0) continue;
    const difPct = Math.round(((p.importe - enGastos) / enGastos) * 1000) / 10;
    if (Math.abs(difPct) > TOLERANCIA_GASTOS_PCT) {
      out.push({ periodo: p.label, cargado: p.importe, enGastos, difPct });
    }
  }
  return out;
}

/**
 * ¿Hace cuánto que no se carga una boleta? null = está al día o no hay nada cargado.
 * Devuelve los días desde que terminó el último período.
 */
export function diasSinCargarEnergia(registros: ConsumoEnergiaRow[], hoy: string): number | null {
  const ultimo = registros
    .map((r) => iso(r.periodo_hasta))
    .filter(Boolean)
    .sort()
    .pop();
  if (!ultimo) return null;
  const ms = new Date(hoy + 'T12:00:00').getTime() - new Date(ultimo + 'T12:00:00').getTime();
  const dias = Math.floor(ms / 86_400_000);
  return dias > DIAS_AVISO_ENERGIA ? dias : null;
}

export interface ResumenEnergia {
  actual: PuntoEnergia;
  anterior: PuntoEnergia | null;
  kwhPct: number | null;
  tarifaPct: number | null;
  /** La frase en castellano. Es lo que se lee; el gráfico es el respaldo. */
  frase: string;
}

const n0 = (n: number) => Math.round(n).toLocaleString('es-AR');
const pct = (a: number, b: number) => (b > 0 ? Math.round(((a - b) / b) * 1000) / 10 : null);
// Con coma. Un "27.4%" en medio de una frase en castellano se lee como veintisiete mil
// cuatrocientos por un segundo, y en un mail que habla de plata ese segundo molesta.
const p1 = (n: number) => Math.abs(n).toLocaleString('es-AR');

/**
 * El último bimestre contra el anterior, dicho en una frase.
 *
 * Es lo único que se lee de este bloque en el mail. Un gráfico en un mail se mira dos
 * segundos y no deja nada; una frase que dice "gastaste 13% más por planta" se contesta o
 * no se contesta.
 */
export function resumenEnergia(serie: PuntoEnergia[]): ResumenEnergia | null {
  if (!serie.length) return null;
  const actual = serie[serie.length - 1];
  const anterior = serie.length > 1 ? serie[serie.length - 2] : null;

  const kwhPct = anterior ? pct(actual.kwh, anterior.kwh) : null;
  const tarifaPct = anterior && actual.pesoPorKwh !== null && anterior.pesoPorKwh !== null
    ? pct(actual.pesoPorKwh, anterior.pesoPorKwh) : null;

  const partes: string[] = [];
  partes.push(`En ${actual.label} consumiste ${n0(actual.kwh)} kWh`);
  if (kwhPct !== null) {
    partes.push(kwhPct === 0 ? 'igual que el bimestre anterior'
      : `${p1(kwhPct)}% ${kwhPct > 0 ? 'más' : 'menos'} que el bimestre anterior`);
  }
  let frase = partes.join(', ') + '.';

  if (tarifaPct !== null) {
    frase += ` La tarifa ${tarifaPct === 0 ? 'quedó igual' : `${tarifaPct > 0 ? 'subió' : 'bajó'} ${p1(tarifaPct)}%`}`
      + ` (${'$' + (actual.pesoPorKwh as number).toLocaleString('es-AR')} por kWh).`;
  } else if (actual.importe === null) {
    frase += ' Falta cargar el importe de la boleta, así que todavía no se puede ver la tarifa.';
  }

  // El número que importa. Va último a propósito: es la conclusión, no el dato.
  if (actual.kwhPor1000 !== null) {
    frase += ` Por cada 1.000 plantas gastaste ${actual.kwhPor1000} kWh`;
    if (anterior?.kwhPor1000 != null) {
      const r = pct(actual.kwhPor1000, anterior.kwhPor1000);
      frase += r === null || r === 0
        ? `, igual que ${anterior.label}.`
        : `, contra ${anterior.kwhPor1000} en ${anterior.label} — ${p1(r)}% ${r > 0 ? 'más' : 'menos'} por planta.`;
    } else {
      frase += '.';
    }
  }

  return { actual, anterior, kwhPct, tarifaPct, frase };
}

// ── El bloque para el mail ───────────────────────────────────────────────────────────
//
// Outlook no renderiza SVG ni canvas, y una imagen generada en el servidor llega bloqueada
// hasta que el que la recibe toca "mostrar imágenes". Así que las barras son celdas de
// tabla con un ancho en porcentaje, que es la única cosa que todos los clientes de mail
// dibujan igual desde hace veinte años. El gráfico de verdad vive en la pantalla.
export function bloqueEnergiaHtml(serie: PuntoEnergia[], ultimos = 6): string {
  if (!serie.length) return '';
  const r = resumenEnergia(serie);
  const puntos = serie.slice(-ultimos);
  const tope = Math.max(...puntos.map((p) => p.kwh), 1);

  const filas = puntos.map((p) => {
    const ancho = Math.max(2, Math.round((p.kwh / tope) * 100));
    const esUltimo = p === puntos[puntos.length - 1];
    return `<tr>
      <td style="padding:4px 8px 4px 0;font-size:11.5px;color:#6b7280;white-space:nowrap;width:86px">${p.label}</td>
      <td style="padding:4px 0">
        <table cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;width:100%">
          <tr><td style="width:${ancho}%;background:${esUltimo ? '#2563eb' : '#93c5fd'};height:14px;border-radius:3px">&nbsp;</td>
          <td>&nbsp;</td></tr>
        </table>
      </td>
      <td style="padding:4px 0 4px 10px;font-size:11.5px;text-align:right;white-space:nowrap;font-weight:${esUltimo ? 700 : 400}">${n0(p.kwh)} kWh</td>
      <td style="padding:4px 0 4px 10px;font-size:11px;text-align:right;white-space:nowrap;color:#9ca3af">
        ${p.importe === null ? '—' : '$' + n0(p.importe)}
      </td>
      <td style="padding:4px 0 4px 10px;font-size:11px;text-align:right;white-space:nowrap;color:#6b7280">
        ${p.kwhPor1000 === null ? '—' : `${p.kwhPor1000} /1.000 pl`}
      </td>
    </tr>`;
  }).join('');

  return `<div style="margin:18px 0 0;padding:12px 14px;border:1px solid #e5e7eb;border-radius:8px;background:#fafafa">
    <h3 style="margin:0 0 4px;font-size:14px">Consumo eléctrico</h3>
    ${r ? `<p style="margin:0 0 10px;font-size:12.5px;line-height:1.6;color:#374151">${r.frase}</p>` : ''}
    <table cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;width:100%">${filas}</table>
    <p style="margin:8px 0 0;font-size:10.5px;color:#9ca3af;line-height:1.5">
      Por bimestre, que es como viene la boleta — repartirlo en meses por mitades quedaría más prolijo y sería
      inventado. Un guión es que falta el dato, no que valga cero: sin importe no hay tarifa, y sin cosecha
      suficiente cargada del período no hay kWh por planta.
    </p>
  </div>`;
}

// ── Lo que pasó antes de que existiera esta pantalla ─────────────────────────────────
//
// Esto es lo que quedó cargado en la hoja el 21-dic-2026, y está acá para que se pueda
// reconstruir si alguna vez se vacía. Son dos cosas distintas y conviene no confundirlas.
//
// DE 2026 SON BOLETAS DE VERDAD. Cuenta 2147101 de la EPE, XAVIA LIFE S.R.L., Alfredo
// Schilla 1215 Galpón, medidor 1245614. Fechas reales de lectura —que NO son bimestres de
// calendario: la EPE lee cerca del 14— e importe total de la boleta. Esa cuenta se dio de
// alta el 25-03-2026 y no existe nada anterior: pedirle a la EPE cualquier período de 2025
// devuelve vacío.
//
// El primer tramo son los bimestres 3/26 y 4/26 UNIDOS, por decisión de Marcos: la lectura
// del 14-04-2026 (103.687) partía el tramo en 412 y 96 kWh/día, cuando a los lados hay 124
// y 155, y no se sostiene. El total sí es seguro porque lo da el medidor —95.450 a 109.730
// son 14.280 kWh, justo la suma de las dos boletas—, así que lo que se tiró fue la raya
// del medio, no el consumo.
//
// LO DE 2024-2025 NO ES DE ESTE MEDIDOR. Sale de una planilla de Marcos, con fechas de
// calendario y sin importe: de esos períodos sólo quedó anotado el consumo, y poner un
// importe estimado para que la línea de tarifa no tenga huecos sería inventar el dato justo
// en la serie contra la que se va a comparar todo lo que venga. Marcos pidió cargarlos igual
// el 21-dic-2026, sabiendo que son de otra cuenta; la nota de cada fila lo dice.
//
// OJO con los dos dic-ene: 6.682 kWh exacto en 2024-25 y en 2025-26. Que dos bimestres de
// verano den idénticos al kWh es muy poco probable y huele a copiado en la planilla de
// origen. Quedan marcados "a confirmar" y la pantalla los muestra así.
//
// Entre el 01-02-2026 y el 25-03-2026 hay un hueco de verdad: la cuenta del galpón todavía
// no existía. No se rellena.
export const HISTORICO_ENERGIA: {
  desde: string; hasta: string; kwh: number; nota?: string; importe?: number; medidor?: string;
}[] = [
  // De la planilla, otro medidor, sin importe.
  { desde: '2024-02-01', hasta: '2024-03-31', kwh: 2160, nota: 'De la planilla de Marcos, no de boleta. Otro medidor: la cuenta del galpon arranca en 03-2026.' },
  { desde: '2024-04-01', hasta: '2024-05-31', kwh: 2106, nota: 'De la planilla de Marcos, no de boleta. Otro medidor: la cuenta del galpon arranca en 03-2026.' },
  { desde: '2024-06-01', hasta: '2024-07-31', kwh: 2310, nota: 'De la planilla de Marcos, no de boleta. Otro medidor: la cuenta del galpon arranca en 03-2026.' },
  { desde: '2024-08-01', hasta: '2024-09-30', kwh: 4336, nota: 'De la planilla de Marcos, no de boleta. Otro medidor: la cuenta del galpon arranca en 03-2026.' },
  { desde: '2024-10-01', hasta: '2024-11-30', kwh: 4793, nota: 'De la planilla de Marcos, no de boleta. Otro medidor: la cuenta del galpon arranca en 03-2026.' },
  { desde: '2024-12-01', hasta: '2025-01-31', kwh: 6682, nota: 'De la planilla de Marcos, no de boleta. Los dos dic-ene dan 6.682 exacto: a confirmar.' },
  { desde: '2025-02-01', hasta: '2025-03-31', kwh: 4772, nota: 'De la planilla de Marcos, no de boleta. Otro medidor: la cuenta del galpon arranca en 03-2026.' },
  { desde: '2025-04-01', hasta: '2025-05-31', kwh: 4008, nota: 'De la planilla de Marcos, no de boleta. Otro medidor: la cuenta del galpon arranca en 03-2026.' },
  { desde: '2025-06-01', hasta: '2025-07-31', kwh: 3475, nota: 'De la planilla de Marcos, no de boleta. Otro medidor: la cuenta del galpon arranca en 03-2026.' },
  { desde: '2025-08-01', hasta: '2025-09-30', kwh: 4593, nota: 'De la planilla de Marcos, no de boleta. Otro medidor: la cuenta del galpon arranca en 03-2026.' },
  { desde: '2025-10-01', hasta: '2025-11-30', kwh: 4458, nota: 'De la planilla de Marcos, no de boleta. Otro medidor: la cuenta del galpon arranca en 03-2026.' },
  { desde: '2025-12-01', hasta: '2026-01-31', kwh: 6682, nota: 'De la planilla de Marcos, no de boleta. Los dos dic-ene dan 6.682 exacto: a confirmar.' },
  // Boletas reales de la cuenta 2147101. Fechas de lectura e importe total.
  { desde: '2026-03-26', hasta: '2026-06-16', kwh: 14280, importe: 6228799.73, medidor: '1245614', nota: 'Bimestres 3/26 y 4/26 juntos: la lectura del 14-04-2026 no se sostiene. El medidor da el total del tramo (95.450 a 109.730 = 14.280).' },
  { desde: '2026-06-17', hasta: '2026-08-14', kwh: 7299, importe: 3208243.02, medidor: '1245614', nota: 'Factura EPE 5/26.' },
  { desde: '2026-08-15', hasta: '2026-10-13', kwh: 9296, importe: 4486412.58, medidor: '1245614', nota: 'Factura EPE 6/26.' },
];
