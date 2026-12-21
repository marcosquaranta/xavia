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
// lista viven en una fila de la MISMA hoja Precios, con id_control = 'LISTA': así todo lo
// que ya sabe leer y escribir precios sigue andando igual, y la lista no es un invento
// paralelo que se pueda desincronizar.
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

// La fila de la hoja Precios donde viven los precios de la lista. 'LISTA' no es un
// id_control válido de ningún cliente —son números— así que nada la puede pisar ni
// confundir con uno.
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

// La fila de la lista, si existe.
export function filaLista(precios: PrecioVenta[]): PrecioVenta | undefined {
  return (precios || []).find(esFilaLista);
}

const num = (v: any): number => {
  const n = Number(String(v ?? '').replace(',', '.'));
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
): ReparticionLista {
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

  for (const [id, fila] of porCliente) {
    const paraEste: Record<string, number> = {};
    for (const [producto, valor] of Object.entries(nuevos)) {
      const actual = (fila as unknown as Record<string, any>)[producto];
      const vieja = listaVieja ? (listaVieja as unknown as Record<string, any>)[producto] : undefined;
      // Excepción contra la lista VIEJA: el cliente tenía algo distinto de lo que la
      // lista decía, así que alguien lo decidió a mano y la lista no lo pisa.
      if (esExcepcion(actual, vieja)) {
        respetadas.push({ id_control: id, producto, precioCliente: num(actual) });
        continue;
      }
      if (num(actual) === num(valor)) continue; // ya lo tiene
      paraEste[producto] = valor;
    }
    if (Object.keys(paraEste).length) destinos.push({ id_control: id, precios: paraEste });
  }

  return { destinos, respetadas };
}
