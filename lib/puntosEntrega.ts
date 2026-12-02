// ── Dónde se baja cada cosa ──────────────────────────────────────────────────────────
//
// Dos casos reales, el mismo problema: lo que se factura y lo que se entrega no se agrupan
// igual.
//
//  · Heroica: DOS razones sociales, dos facturas, un solo lugar.
//  · NAF: UNA razón social con varias sucursales, y lo de una sucursal se baja en otra
//    (San Lorenzo se deja en Avellaneda).
//
// En los dos, para el repartidor es una parada. Para la facturación siguen siendo cosas
// separadas, y eso no se toca: la factura va por sucursal o combinada según la ficha, y la
// razón social es la razón social.
//
// ── El formato del campo ──
//
// Un texto suelto      → todo lo de ese cliente se entrega ahí. Dos fichas con el mismo
//                        texto = una parada (el caso Heroica).
// `Origen>Destino`     → lo de esa sucursal se baja en otra. Varios pares con `|`.
//
// Ejemplos:
//   Heroica Güemes
//   San Lorenzo>Avellaneda
//   San Lorenzo>Avellaneda|Mendoza>Avellaneda
//
// Se eligió esto y no una tabla aparte porque el campo ya existe en la ficha y porque son
// dos o tres casos: una pantalla nueva para administrar diez filas es más cosas que mirar,
// no menos.

export interface Puntos {
  // Para todo el cliente, cuando el campo es un texto suelto.
  general: string;
  // sucursal normalizada → dónde se baja.
  porSucursal: Map<string, string>;
  // Los lugares que reciben algo de otra sucursal. Sirve para que la sucursal que recibe
  // también quede en la misma parada: si "San Lorenzo>Avellaneda", entonces Avellaneda es
  // un punto de entrega, y las dos tienen que salir juntas en la lista del repartidor.
  destinos: Set<string>;
}

const norm = (x: any) => String(x || '').trim().toLowerCase()
  .normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ');

export function parsePuntos(texto: any): Puntos {
  const partes = String(texto || '').split('|').map((x) => x.trim()).filter(Boolean);
  const porSucursal = new Map<string, string>();
  const destinos = new Set<string>();
  let general = '';

  for (const p of partes) {
    const i = p.indexOf('>');
    if (i < 0) {
      // Sin flecha es el punto de todo el cliente. Si hay varios, gana el primero: dos
      // puntos generales para el mismo cliente no significan nada.
      if (!general) general = p;
      continue;
    }
    const origen = p.slice(0, i).trim();
    const destino = p.slice(i + 1).trim();
    if (!origen || !destino) continue;
    porSucursal.set(norm(origen), destino);
    destinos.add(norm(destino));
  }

  return { general, porSucursal, destinos };
}

// Dónde se baja lo de esta sucursal. Vacío = se entrega en su propio lugar y no forma
// parada con nadie.
export function puntoDe(texto: any, sucursal: any): string {
  const { general, porSucursal, destinos } = parsePuntos(texto);
  const s = norm(sucursal);

  // Lo de esta sucursal va a otro lado: ese otro lado es la parada.
  const mapeado = porSucursal.get(s);
  if (mapeado) return mapeado;

  // Esta sucursal ES el lugar donde se baja lo de otra: la parada es ella misma, para que
  // las dos salgan juntas. Sin esto, la que recibe quedaba suelta y el repartidor veía
  // "Avellaneda" por un lado y "San Lorenzo" por otro sin ninguna relación.
  if (s && destinos.has(s)) return String(sucursal).trim();

  // El punto de todo el cliente (Heroica).
  return general;
}

// Lo que se le dice al repartidor sobre ESTA entrega, cuando no se baja donde dice el
// nombre. Vacío cuando no hay nada raro que aclarar.
export function avisoDePunto(texto: any, sucursal: any): string {
  const s = String(sucursal || '').trim();
  const punto = puntoDe(texto, s);
  if (!punto) return '';
  if (s && norm(punto) === norm(s)) return '';
  return s ? `${s} se deja en ${punto}` : `Se entrega en ${punto}`;
}
