// ── Los sueldos del EERR, agrupados por PERSONA ──────────────────────────────────────
//
// Abrir "Sueldos equipo" daba esto (captura de Marcos, 7-dic-2026):
//
//   Sueldo Leo Mai — noviembre 2026        $674.200   NUEVO
//   Adelanto de sueldo — Leo Mai ·3        $550.000
//   Sueldo de Leo                           $52.700   NUEVO
//   Sueldo Gustavo X — noviembre 2026      $567.000   NUEVO
//   Adelanto de sueldo — Gustavo X ·2      $550.000
//   Laura 7,5 hs (ensaladas) $ ·2          $109.250   NUEVO
//   Laura                                   $33.000   NUEVO
//   ...
//
// Quince renglones para ocho personas, cada una partida en dos o tres, y todas marcadas
// NUEVO porque el texto cambia todos los meses ("— noviembre 2026" adentro de la
// descripción hace que el concepto de octubre nunca coincida con el de noviembre).
//
// El agrupador general (gastosAgrupados.ts) agrupa por el TEXTO del concepto, y para
// cualquier otro rubro eso es lo correcto: es lo que impide juntar dos proveedores
// distintos. Pero en sueldos el concepto no es el texto, es la persona: lo que uno quiere
// saber al abrir la línea es cuánto costó cada uno, sueldo y adelantos juntos.
//
// Por eso esto existe aparte y NO reemplaza al otro: es la excepción de una sola línea.
//
// ── Cómo se decide de quién es un gasto ──
//
// Contra la lista de empleados, no por adivinanza sobre el texto. Un gasto es de una
// persona si:
//   · están TODAS las palabras de su nombre en la descripción ("Leo Mai" en
//     "Adelanto de sueldo — Leo Mai"), o
//   · está su primer nombre y ningún otro empleado comparte ese primer nombre
//     ("Sueldo de Leo" → Leo Mai, porque no hay otro Leo).
//
// Si dos empleados comparten el primer nombre, el que solo trae el primer nombre NO se
// asigna a ninguno: juntar la plata de la persona equivocada es peor que dejar el renglón
// suelto, y el renglón suelto se ve y se corrige.
//
// Lo que no matchea con nadie queda como está, con su propio renglón. Eso es a propósito:
// en la captura hay un "VIUMI *PAMPERO ROSA C.06/06:" adentro de Sueldos, que no es un
// sueldo de nadie sino un gasto mal categorizado. Esconderlo adentro de una persona sería
// tapar el error; dejarlo solo es lo que hace que se vea.

import { agruparGastos, claveConcepto, type GastoItem, type GrupoGasto } from './gastosAgrupados';

// La línea del EERR que se agrupa así. Tiene que ser exactamente el label que usa
// lib/eerr.ts: si cambia allá y no acá, esto deja de aplicarse en silencio y la pantalla
// vuelve a la lista vieja sin que nada avise.
export const LABEL_SUELDOS = 'Sueldos equipo';

const palabras = (s: string): string[] =>
  String(s || '')
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

// Palabras que aparecen en casi todas las descripciones de sueldo y no identifican a nadie.
// Sin esto, un empleado que se llamara "Sueldo" —o un apellido que coincida con un mes—
// matchearía con todo.
const VACIAS = new Set([
  'sueldo', 'sueldos', 'adelanto', 'adelantos', 'de', 'del', 'la', 'el', 'los', 'las', 'y',
  'mano', 'obra', 'pago', 'quincena', 'mes', 'hs', 'hrs', 'horas',
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto',
  'septiembre', 'setiembre', 'octubre', 'noviembre', 'diciembre',
]);

export interface PersonaConocida {
  // Cómo se muestra: el nombre tal cual está cargado en Empleados.
  nombre: string;
  // Las palabras con las que se lo reconoce, ya normalizadas y sin las vacías.
  tokens: string[];
}

// La lista de empleados, lista para buscar. Los nombres que quedan sin ningún token útil
// —alguien cargado como "Sueldo"— se descartan: matchearían con cualquier cosa.
export function personasDe(nombres: string[]): PersonaConocida[] {
  const out: PersonaConocida[] = [];
  const vistos = new Set<string>();
  for (const n of nombres || []) {
    const nombre = String(n || '').trim();
    if (!nombre) continue;
    const toks = palabras(nombre).filter((t) => t.length >= 3 && !VACIAS.has(t));
    if (!toks.length) continue;
    const k = toks.join(' ');
    if (vistos.has(k)) continue;
    vistos.add(k);
    out.push({ nombre, tokens: toks });
  }
  return out;
}

// De quién es este gasto, o null si no se puede afirmar. Ver el comentario de arriba para
// por qué "no se puede afirmar" es una respuesta válida y no un fallo.
export function personaDeGasto(descripcion: string, personas: PersonaConocida[]): string | null {
  const texto = new Set(palabras(descripcion));
  if (!texto.size) return null;

  // 1. Nombre completo adentro de la descripción. Es el caso normal y no tiene ambigüedad.
  const completos = personas.filter((p) => p.tokens.every((t) => texto.has(t)));
  if (completos.length === 1) return completos[0].nombre;
  // Varios nombres completos adentro del mismo gasto: no es de uno, es de varios (un pago
  // conjunto). No se parte la plata por adivinanza.
  if (completos.length > 1) return null;

  // 2. Solo el primer nombre, y nadie más lo comparte.
  const porPrimero = personas.filter((p) => texto.has(p.tokens[0]));
  if (porPrimero.length === 1) {
    const unico = porPrimero[0];
    const comparten = personas.filter((p) => p.tokens[0] === unico.tokens[0]);
    if (comparten.length === 1) return unico.nombre;
  }
  return null;
}

// Los sueldos de un mes, una fila por persona, comparados contra el mismo mes anterior.
//
// Devuelve `GrupoGasto` —el mismo tipo que el agrupador general— a propósito: la pantalla
// dibuja las dos cosas con el mismo componente, y dos formas de dibujar lo mismo son dos
// lugares donde se puede ver distinto.
export function agruparSueldosPorPersona(
  items: GastoItem[],
  itemsPrev: GastoItem[],
  nombres: string[],
): GrupoGasto[] {
  const personas = personasDe(nombres);
  if (!personas.length) return agruparGastos(items, itemsPrev);

  const sinPersona: GastoItem[] = [];
  const sinPersonaPrev: GastoItem[] = [];
  const porPersona = new Map<string, GastoItem[]>();
  const prevPorPersona = new Map<string, number>();

  for (const g of items || []) {
    const quien = personaDeGasto(g.descripcion, personas);
    if (!quien) { sinPersona.push(g); continue; }
    const l = porPersona.get(quien) || [];
    l.push(g);
    porPersona.set(quien, l);
  }
  for (const g of itemsPrev || []) {
    const quien = personaDeGasto(g.descripcion, personas);
    if (!quien) { sinPersonaPrev.push(g); continue; }
    prevPorPersona.set(quien, (prevPorPersona.get(quien) || 0) + (Number(g.monto) || 0));
  }

  const grupos: GrupoGasto[] = [];
  for (const [nombre, gs] of porPersona) {
    const monto = gs.reduce((a, g) => a + (Number(g.monto) || 0), 0);
    const hubo = prevPorPersona.has(nombre);
    const montoPrev = prevPorPersona.get(nombre) || 0;
    grupos.push({
      label: nombre,
      monto,
      montoPrev,
      dif: hubo ? Math.round(monto - montoPrev) : null,
      esNuevo: !hubo,
      // Del movimiento más grande al más chico: el sueldo arriba y los adelantos abajo,
      // que es como se lee "cuánto costó esta persona y de qué está hecho".
      items: gs.slice().sort((a, b) => (Number(b.monto) || 0) - (Number(a.monto) || 0)),
    });
  }

  // Las personas que cobraron el mes pasado y este mes no aparecen. Es una baja, y una baja
  // explica una caída de la línea tanto como un alta explica una suba.
  for (const [nombre, montoPrev] of prevPorPersona) {
    if (porPersona.has(nombre)) continue;
    grupos.push({ label: nombre, monto: 0, montoPrev, dif: -Math.round(montoPrev), esNuevo: false, items: [] });
  }

  // Lo que no es de nadie sigue agrupándose por concepto, como el resto del EERR. Son pocos
  // y casi siempre quieren decir que algo está mal categorizado.
  const sueltos = agruparGastos(sinPersona, sinPersonaPrev);

  return [...grupos, ...sueltos]
    .sort((a, b) => Math.abs(b.dif ?? b.monto) - Math.abs(a.dif ?? a.monto));
}

// Para poder decir en pantalla cuántos renglones NO se pudieron asignar a una persona. Un
// número a la vista es lo que hace que alguien vaya a arreglar la categoría del gasto.
export function sueltosDeSueldos(items: GastoItem[], nombres: string[]): GastoItem[] {
  const personas = personasDe(nombres);
  if (!personas.length) return [];
  return (items || []).filter((g) => !personaDeGasto(g.descripcion, personas));
}

// Reexportado para que la pantalla no tenga que importar de dos lados el mismo concepto.
export { claveConcepto };
