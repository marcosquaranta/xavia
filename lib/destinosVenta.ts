// ── A dónde se puede cargar una venta ────────────────────────────────────────────────
//
// Una venta no se carga "a un cliente": se carga a un cliente Y una sucursal. Esa lista
// —un renglón por cliente activo y sucursal— la armaba `mkFilas` adentro de
// VentasManager.tsx, que es una pantalla. Mientras la carga fue solo esa pantalla no
// molestó; dejó de alcanzar el día que el asistente también pudo cargar ventas.
//
// Dos listas armadas distinto serían dos ideas de qué sucursales existen, y el modo de
// fallar es silencioso: el asistente escribe `sucursal: "Funes"` donde la pantalla espera
// `"LA REINA S A Funes"`, la venta se guarda igual, y queda una fila que la pantalla no
// encuentra, que no se agrupa con la del día y que se factura aparte.
//
// Por eso la lista se arma acá una sola vez y las dos la importan.
//
// ── Por qué la sucursal de un cliente sin sucursales es su razón social ──
//
// Parece raro y no lo es: la columna `sucursal` de Ventas nunca va vacía, porque es la
// que se compara para saber si dos filas son la misma venta. Con vacío, cualquier cambio
// en cómo se escribe el nombre partía la venta en dos filas. Es el mismo criterio que usa
// la hoja de Precios en `sucursal_obs`.

import type { ClienteVenta } from './types';
import { nombreClienteVisible } from './clientes';
import { norm } from './identidadCliente';

export interface DestinoVenta {
  id_control: string;
  // El nombre que se escribe en la columna `nombre_cliente` de Ventas: la razón social.
  nombre_cliente: string;
  // El que va en la columna `sucursal`. Nunca vacío (ver arriba).
  sucursal: string;
  // Para mostrar: "La Reina · Funes".
  nombre_display: string;
  tipo: string;
  unidad: 'paq' | 'kg' | '';
}

export function sucursalesDe(c: ClienteVenta): string[] {
  return String(c?.sucursales || '').split('|').map((s) => s.trim()).filter(Boolean);
}

// Un renglón por cliente activo y sucursal. Sin ordenar: el orden es de quien lo muestra.
export function destinosDeCarga(clientes: ClienteVenta[]): DestinoVenta[] {
  const out: DestinoVenta[] = [];
  for (const c of clientes || []) {
    if (String(c?.activo || '') !== 'SI') continue;
    const unidad = (c.unidad || 'paq') as DestinoVenta['unidad'];
    const base = { id_control: String(c.id_control), nombre_cliente: c.nombre_xubio, tipo: c.tipo_factura, unidad };
    const sucs = sucursalesDe(c);
    if (!sucs.length) {
      out.push({ ...base, sucursal: c.nombre_xubio, nombre_display: nombreClienteVisible(c) });
      continue;
    }
    for (const s of sucs) {
      out.push({ ...base, sucursal: s, nombre_display: `${nombreClienteVisible(c)} · ${s.split(' ').slice(-1)[0]}` });
    }
  }
  return out;
}

// ── Encontrar el destino que alguien escribió a mano ─────────────────────────────────
//
// Entra "La reina Oroño", "Heoirca Guemes", "la esperanza funes". Sale el destino, o nada.
//
// Lo que NO hace es elegir entre varios. Un texto que le cabe a dos destinos no es un
// destino: devolver el primero sería cargarle la venta a un cliente y facturársela a otro,
// que es exactamente el problema que lib/identidadCliente.ts existe para frenar. Devuelve
// los candidatos y que pregunte quien llamó.
//
// Los nombres con los que se conoce a una ficha son la razón social, el nombre de pantalla
// y CADA alias por separado. El alias viene separado por `|` y hay que partirlo: tomado
// entero, "La Reina|Reina" no coincide nunca con nada que alguien escriba.
function nombresDeFicha(c: ClienteVenta): string[] {
  return [
    String(c?.nombre_xubio || ''),
    String((c as any)?.nombre_display || ''),
    ...String((c as any)?.alias || '').split('|'),
  ].map((x) => norm(x)).filter(Boolean);
}

export interface BusquedaDestino {
  destino?: DestinoVenta;
  candidatos: DestinoVenta[];
}

export function buscarDestino(
  texto: string, destinos: DestinoVenta[], clientes: ClienteVenta[],
): BusquedaDestino {
  const k = norm(texto);
  if (!k) return { candidatos: [] };

  const porId = new Map(clientes.map((c) => [String(c.id_control), c]));
  // Para cada destino, los textos que lo identifican, del más preciso al más laxo.
  const llaves = (d: DestinoVenta) => {
    const c = porId.get(d.id_control);
    const nombres = c ? nombresDeFicha(c) : [norm(d.nombre_cliente)];
    const suc = norm(d.sucursal);
    return {
      // "LA REINA S A Funes" o "La Reina Funes": la sucursal sola, y el nombre + sucursal.
      exactas: new Set([suc, ...nombres.map((n) => n + norm(sufijoSucursal(d)))].filter(Boolean)),
      // El cliente sin sucursal. Solo sirve si tiene una sola.
      cliente: new Set(nombres),
      sufijo: norm(sufijoSucursal(d)),
    };
  };

  // 1) Coincidencia exacta de "cliente + sucursal" o de la sucursal entera.
  const exactos = destinos.filter((d) => llaves(d).exactas.has(k));
  if (exactos.length === 1) return { destino: exactos[0], candidatos: exactos };
  if (exactos.length > 1) return { candidatos: exactos };

  // 2) El texto empieza con un nombre de la ficha y termina con el sufijo de la sucursal.
  //    Es lo que cubre "La reina Oroño" cuando la sucursal es "LA REINA S A Oroño".
  const porNombreYSufijo = destinos.filter((d) => {
    const l = llaves(d);
    if (!l.sufijo) return false;
    if (!k.endsWith(l.sufijo)) return false;
    const resto = k.slice(0, k.length - l.sufijo.length);
    return [...l.cliente].some((n) => n === resto || resto.startsWith(n) || n.startsWith(resto));
  });
  if (porNombreYSufijo.length === 1) return { destino: porNombreYSufijo[0], candidatos: porNombreYSufijo };
  if (porNombreYSufijo.length > 1) return { candidatos: porNombreYSufijo };

  // 3) El cliente solo. Si tiene una sola sucursal no hay ambigüedad; si tiene varias, sí,
  //    y las devuelve todas para que se elija.
  const porCliente = destinos.filter((d) => llaves(d).cliente.has(k));
  if (porCliente.length === 1) return { destino: porCliente[0], candidatos: porCliente };
  if (porCliente.length > 1) return { candidatos: porCliente };

  // 4) Último recurso: que el texto contenga el nombre del cliente, o al revés. Acá entra
  //    "Heoirca Guemes" solo si el alias es "Heroica Guemes"... y no entra, porque está mal
  //    escrito. A propósito: adivinar la ficha a partir de un nombre mal tipeado es cómo se
  //    le factura a la empresa equivocada. Que lo corrija quien lo escribió.
  const laxos = destinos.filter((d) => {
    const l = llaves(d);
    return [...l.cliente].some((n) => n.length >= 4 && (k.includes(n) || n.includes(k)));
  });
  if (laxos.length === 1) return { destino: laxos[0], candidatos: laxos };
  return { candidatos: laxos };
}

// "LA REINA S A Funes" -> "Funes". Lo que distingue una sucursal de otra del mismo cliente.
//
// Vacío cuando el cliente NO tiene sucursales: ahí `sucursal` es la razón social, y su
// última palabra no distingue nada. Sin este corte, el sufijo de "FORNO VIENA S. A. S."
// es "S." —una sola letra después de normalizar— y cualquier texto terminado en ese
// carácter se le parecía.
function sufijoSucursal(d: DestinoVenta): string {
  if (norm(d.sucursal) === norm(d.nombre_cliente)) return '';
  const partes = String(d.sucursal || '').trim().split(/\s+/).filter(Boolean);
  // La última palabra, y la sucursal entera cuando es de una sola ("Newbery"): ahí no hay
  // razón social adelante de la que recortarla.
  return partes.length ? partes[partes.length - 1] : '';
}
