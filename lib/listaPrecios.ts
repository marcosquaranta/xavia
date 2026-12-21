// ── La lista de precio común ─────────────────────────────────────────────────────────
//
// El problema, en palabras de Marcos (21-dic-2026): "hay muchos clientes de los que menos
// piden que deberían tener un precio único y no tener que estar cambiándole a todos".
//
// Al 21-dic-2026 eran cinco —Pablito, Heroica Güemes, Villegas, Heroica Alto y Locos X el
// Fuego— que juntos facturan ~$7,7M en 60 días, pero son un tercio de las filas que hay
// que tocar en CADA aumento. Y los precios ya eran casi los mismos: rúcula entre 1.900 y
// 2.100, crespa entre 1.850 y 1.950. Esa diferencia no la decidió nadie; es el resto de
// haberlos tocado por separado en momentos distintos.
//
// Las ensaladas son la prueba de que la lista ya existía sin estar escrita: 3.500 clavado
// en La Reina, Pablito, Villegas, Pacheco y Redil, cinco clientes que por lo demás no se
// parecen en nada.
//
// ── Cómo funciona ────────────────────────────────────────────────────────────────────
//
// Un cliente marcado `lista_precio = SI` en Clientes sigue la lista. Los precios de la
// lista viven en su PROPIA hoja, PreciosLista, con las mismas columnas que Precios.
//
// La primera versión los guardaba en una fila de Precios con id_control = 'LISTA', para
// reusar el lector y el escritor que ya existían. Se descartó antes de llegar a producción:
// hay 31 lugares que leen esa hoja —facturación, remitos, EERR, el reporte quincenal, las
// notas de crédito— y meterles una fila que parece un cliente y no lo es es un problema
// esperando en cada uno. Que una mediana o un total salieran mal por una fila fantasma
// sería imposible de encontrar desde el síntoma. Una hoja aparte cuesta un lector más y no
// le cambia nada a nadie.
//
// Las excepciones NO se guardan en ningún lado, y eso es a propósito. Una celda es una
// excepción cuando su precio NO coincide con el de la lista, y punto. Sin registro, sin
// fecha de alta, sin nada que mantener: el dato ya está en el precio.
//
// La consecuencia práctica: al guardar la lista, se actualizan solo los clientes cuya
// celda valía lo MISMO que la lista ANTES del cambio. El que tenía otra cosa la sigue
// teniendo. Por eso la comparación se hace contra el precio viejo de la lista y no contra
// el nuevo — hacerla contra el nuevo no actualizaría a nadie nunca.
//
// Lo que esto NO es: un precio que se resuelve al facturar. La lista ESCRIBE el precio de
// cada cliente en su propia fila. Facturación, remitos, reportes y el histórico siguen
// leyendo exactamente donde leían. Si algún día se borra la lista, los precios quedan como
// estaban y no se cae nada. La lista es la única mano que los escribe de a muchos, no una
// capa que haya que consultar para saber cuánto vale algo.

import type { ClienteVenta, PrecioVenta } from './types';

// La hoja propia de la lista. Mismas columnas que Precios, una sola fila de datos.
export const HOJA_LISTA = 'PreciosLista';

// El id con el que la grilla y el endpoint se refieren a la lista. No es un id_control de
// ningún cliente —son números— así que no se puede confundir con uno.
export const ID_LISTA = 'LISTA';
export const SUCURSAL_LISTA = 'COMUN';
export const NOMBRE_LISTA = 'Lista común';

// La columna de Clientes que dice quién la sigue.
export const COL_LISTA = 'lista_precio';

export const sigueLaLista = (c: Pick<ClienteVenta, 'id_control'> & Record<string, any>): boolean =>
  String(c?.[COL_LISTA] || '').trim().toUpperCase() === 'SI';

export const esFilaLista = (p: { id_control?: any }): boolean =>
  String(p?.id_control || '').trim().toUpperCase() === ID_LISTA;

// Los id_control de los clientes que siguen la lista.
export function clientesDeLista(clientes: ClienteVenta[]): Set<string> {
  const s = new Set<string>();
  for (const c of clientes || []) if (sigueLaLista(c as any)) s.add(String(c.id_control));
  return s;
}

// La fila de la lista, si existe. Toma la primera de PreciosLista: la hoja tiene una sola
// fila de datos, y si quedaran dos por un guardado a medias manda la de arriba, que es la
// que también va a escribir el próximo guardado.
export function filaLista(filasLista: PrecioVenta[]): PrecioVenta | undefined {
  return (filasLista || [])[0];
}

// Un precio, como número entero, venga como venga.
//
// Importa más de lo que parece: de este número sale si una celda es excepción, y una
// excepción falsa hace que la lista deje de actualizar a ese cliente SIN DECIR NADA. Es el
// peor error posible acá, porque no se ve hasta que alguien compara dos facturas.
//
// readSheet ya devuelve números para las celdas numéricas y convierte las comas decimales
// a la argentina, así que el camino normal es trivial. Los strings vienen del input de la
// pantalla y de alguna celda cargada como texto: '1.900' con punto de miles daba 1,9 y
// marcaba excepción contra 1900.
const num = (v: any): number => {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v) : 0;
  const t = String(v ?? '').trim();
  if (!t) return 0;
  // Punto de miles solo si el string ENTERO tiene esa forma: 1.900, 12.500, 1.234.567.
  // Así '1900.5' sigue siendo mil novecientos y medio y no diecinueve mil.
  const limpio = /^-?\d{1,3}(\.\d{3})+$/.test(t) ? t.replace(/\./g, '') : t.replace(',', '.');
  const n = Number(limpio);
  return Number.isFinite(n) ? Math.round(n) : 0;
};

// ¿Esta celda del cliente es una excepción, o viene de la lista?
//
// Sin precio de lista no hay nada de qué apartarse: no es excepción, simplemente la lista
// no cubre ese producto. Un cliente sin precio cargado tampoco es excepción — está vacío,
// y la próxima vez que se guarde la lista se le va a llenar.
export function esExcepcion(precioCliente: any, precioLista: any): boolean {
  const l = num(precioLista);
  if (l <= 0) return false;
  const c = num(precioCliente);
  if (c <= 0) return false;
  return c !== l;
}

export interface ReparticionLista {
  // A quién hay que escribirle, y qué.
  destinos: { id_control: string; precios: Record<string, number> }[];
  // Las celdas que quedaron afuera por ser excepción, para poder decirlo.
  respetadas: { id_control: string; producto: string; precioCliente: number }[];
  // Las que se pisaron porque se forzó. Se informan una por una, con el precio que tenían:
  // forzar borra una decisión que alguien tomó a mano, y el único rastro que queda es el
  // historial. Decir cuántas fueron no alcanza — hay que poder ver cuáles.
  pisadas: { id_control: string; producto: string; precioCliente: number; precioLista: number }[];
}

export interface OpcionesReparto {
  // Pisar las excepciones en ESTE guardado. No se guarda en ningún lado: es una decisión
  // de una vez, no un modo. Un "ignorar siempre las excepciones" convertiría la excepción
  // en algo que no significa nada, y entonces no hace falta la excepción.
  forzar?: boolean;
}

// A qué clientes les toca el precio nuevo de la lista.
//
// `listaVieja` es la fila de la lista ANTES de este guardado: es contra eso que se decide
// quién venía siguiéndola. Si se comparara contra los valores nuevos, el primer cambio
// dejaría a todo el mundo como excepción y la lista no serviría para nada.
export function repartirLista(
  nuevos: Record<string, number>,
  listaVieja: PrecioVenta | undefined,
  clientes: ClienteVenta[],
  precios: PrecioVenta[],
  opciones?: OpcionesReparto,
): ReparticionLista {
  const forzar = !!opciones?.forzar;
  const sigue = clientesDeLista(clientes);
  const porCliente = new Map<string, PrecioVenta>();
  for (const p of precios || []) {
    const id = String(p?.id_control || '');
    if (!sigue.has(id)) continue;
    // Una fila por cliente alcanza: el precio es el mismo en todas sus sucursales, que es
    // la regla que ya tenía la grilla.
    if (!porCliente.has(id)) porCliente.set(id, p);
  }

  const destinos: ReparticionLista['destinos'] = [];
  const respetadas: ReparticionLista['respetadas'] = [];
  const pisadas: ReparticionLista['pisadas'] = [];

  for (const [id, fila] of porCliente) {
    const paraEste: Record<string, number> = {};
    for (const [producto, valor] of Object.entries(nuevos)) {
      const actual = (fila as unknown as Record<string, any>)[producto];
      const vieja = listaVieja ? (listaVieja as unknown as Record<string, any>)[producto] : undefined;
      // Excepción contra la lista VIEJA: el cliente tenía algo distinto de lo que la
      // lista decía, así que alguien lo decidió a mano y la lista no lo pisa.
      if (esExcepcion(actual, vieja)) {
        if (!forzar) {
          respetadas.push({ id_control: id, producto, precioCliente: num(actual) });
          continue;
        }
        pisadas.push({ id_control: id, producto, precioCliente: num(actual), precioLista: num(valor) });
      }
      if (num(actual) === num(valor)) continue; // ya lo tiene
      paraEste[producto] = valor;
    }
    if (Object.keys(paraEste).length) destinos.push({ id_control: id, precios: paraEste });
  }

  return { destinos, respetadas, pisadas };
}
