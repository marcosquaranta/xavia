// ── El historial de aumentos de un cliente ───────────────────────────────────────────
//
// Para qué existe: cuando un cliente se queja de un aumento, poder decirle exactamente qué
// se le subió, cuándo y cuánto. Marcos lo pidió el 8-dic-2026 así: «que los clientes tengan
// un historial de aumentos para ver, por si se quejan, poder decirles las subas que
// hicimos».
//
// El dato ya existe —la hoja PreciosHistorico guarda una fila por producto y por cambio—
// pero en esa forma no se puede leer: son cincuenta filas sueltas donde lo que se busca es
// "¿cuántas veces le subimos este año y cuánto en total?".
//
// ── Por qué se agrupa por TANDA y no por producto ──
//
// Un aumento se carga de una vez y toca varios productos el mismo día. Listado fila por
// fila, un solo aumento de cinco productos parecen cinco aumentos, y la conversación con el
// cliente arranca mal: él se acuerda de tres subas y la lista le muestra quince.
//
// Así que una tanda = un día. Es la misma decisión que toma `ultimaTandaDeSuba` en
// reportePrecios.ts, y por la misma razón.
//
// ── Qué NO hace ──
//
// No inventa lo que no está. El historial se empezó a llenar en septiembre de 2026: antes de
// eso los precios se cambiaban sin dejar rastro. Decir "le subimos 3 veces" cuando la hoja
// solo sabe de 3 pero hubo más es mentirle al cliente con nuestros propios papeles, así que
// todo lo que sale de acá viene con la fecha desde la que hay registro.

import type { CambioPrecio } from './preciosHistorico';

const dia = (v: any) => String(v || '').split(/[T ]/)[0];
const num = (v: any) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

export interface ProductoDeTanda {
  producto: string;
  anterior: number;
  nuevo: number;
  variacionPct: number;
}

export interface TandaDePrecios {
  fecha: string;
  productos: ProductoDeTanda[];
  // El promedio simple de los porcentajes de la tanda. Simple y no ponderado a propósito:
  // acá no hay volumen, y lo que se le dice a un cliente es "te subimos un 8% en promedio",
  // que es el promedio de lo que le subió a él. El ponderado por volumen vive en el reporte
  // quincenal, que contesta otra pregunta (cuánta plata agrega el aumento).
  pctPromedio: number;
  // Si la tanda en conjunto subió. Una tanda puede tener una baja adentro.
  subio: boolean;
}

export interface HistorialCliente {
  id_control: string;
  tandas: TandaDePrecios[];
  // Desde cuándo hay registro para ESTE cliente. No es lo mismo que "desde cuándo es
  // cliente": es desde cuándo la app viene anotando. Se dice siempre.
  desde: string;
  // Cuántas subas hubo y el acumulado, para la frase corta.
  subas: number;
  // El acumulado compuesto de la rúcula, que es el producto de referencia. Null si nunca
  // se le tocó. Compuesto y no suma de porcentajes: subir 10% dos veces es 21%, no 20%, y
  // el cliente que hace la cuenta se da cuenta.
  acumuladoRucula: number | null;
}

// ── Todas las tandas de un cliente, de la más nueva a la más vieja ──────────────────
//
// `productosQueCuentan` filtra qué productos se miran, igual que en el reporte: para hablar
// con un cliente puede interesar solo la rúcula y la lechuga, o todo. Vacío = todo.
export function tandasDeCliente(
  historial: CambioPrecio[],
  idControl: string,
  productosQueCuentan?: readonly string[] | null,
): TandaDePrecios[] {
  const cuentan = productosQueCuentan?.length ? new Set(productosQueCuentan) : null;
  const mias = (historial || [])
    .filter((c) => String(c.id_control).trim() === String(idControl).trim())
    .filter((c) => !cuentan || cuentan.has(String(c.producto || '').trim()));

  // Por día, y dentro del día un valor por producto: con dos cambios del mismo producto el
  // mismo día vale el último, desempatando por id_cambio. Es la misma regla que el resto de
  // la app — ver preciosHistorico.ts.
  const porDia = new Map<string, Map<string, { c: CambioPrecio; orden: number }>>();
  for (const c of mias) {
    const f = dia(c.fecha);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f)) continue;
    const prod = String(c.producto || '').trim();
    if (!prod) continue;
    const orden = (() => { const n = parseInt(String(c.id_cambio || '').replace(/\D/g, ''), 10); return Number.isFinite(n) ? n : 0; })();
    const m = porDia.get(f) || new Map();
    const prev = m.get(prod);
    if (prev && prev.orden > orden) continue;
    m.set(prod, { c, orden });
    porDia.set(f, m);
  }

  const tandas: TandaDePrecios[] = [];
  for (const [fecha, m] of porDia) {
    const productos: ProductoDeTanda[] = [];
    for (const [producto, { c }] of m) {
      const anterior = num(c.precio_anterior), nuevo = num(c.precio_nuevo);
      if (anterior === nuevo) continue;
      productos.push({
        producto, anterior, nuevo,
        variacionPct: anterior > 0 ? Math.round(((nuevo - anterior) / anterior) * 1000) / 10 : 0,
      });
    }
    if (!productos.length) continue;
    productos.sort((a, b) => b.variacionPct - a.variacionPct);
    const conPct = productos.filter((p) => p.anterior > 0);
    const pctPromedio = conPct.length
      ? Math.round((conPct.reduce((a, p) => a + p.variacionPct, 0) / conPct.length) * 10) / 10
      : 0;
    tandas.push({ fecha, productos, pctPromedio, subio: pctPromedio > 0 });
  }

  return tandas.sort((a, b) => b.fecha.localeCompare(a.fecha));
}

// ── El acumulado compuesto de un producto ───────────────────────────────────────────
//
// Compuesto y no suma: dos subas del 10% son un 21%, no un 20%. La diferencia parece chica
// hasta que son ocho subas en un año, y el cliente que hace la cuenta con la calculadora se
// da cuenta de que el número que le dimos no cierra.
//
// Se calcula del primer precio anterior al último precio nuevo, que además absorbe cualquier
// corrección que haya habido en el medio.
export function acumuladoDe(tandas: TandaDePrecios[], producto: string): number | null {
  const conEse = tandas
    .filter((t) => t.productos.some((p) => p.producto === producto))
    .sort((a, b) => a.fecha.localeCompare(b.fecha));
  if (!conEse.length) return null;
  const primera = conEse[0].productos.find((p) => p.producto === producto)!;
  const ultima = conEse[conEse.length - 1].productos.find((p) => p.producto === producto)!;
  if (!(primera.anterior > 0)) return null;
  return Math.round(((ultima.nuevo - primera.anterior) / primera.anterior) * 1000) / 10;
}

export function historialDeCliente(
  historial: CambioPrecio[],
  idControl: string,
  productosQueCuentan?: readonly string[] | null,
): HistorialCliente {
  const tandas = tandasDeCliente(historial, idControl, productosQueCuentan);
  return {
    id_control: String(idControl),
    tandas,
    desde: tandas.length ? tandas[tandas.length - 1].fecha : '',
    subas: tandas.filter((t) => t.subio).length,
    acumuladoRucula: acumuladoDe(tandas, 'rucula'),
  };
}

// ── El texto para contestarle al cliente ────────────────────────────────────────────
//
// Esto es para lo que existe el módulo. El cliente escribe "me aumentaron de nuevo" y hay
// que contestar con fechas y números, no de memoria.
//
// Tres decisiones sobre el texto:
//
// · Va en pesos Y en porcentaje. El porcentaje solo invita a discutir el porcentaje; el
//   precio de ida y vuelta es verificable contra sus propias facturas.
//
// · Dice desde cuándo hay registro. Un listado que arranca en septiembre leído como "estos
//   fueron todos los aumentos" es una afirmación que nuestros papeles no sostienen.
//
// · No argumenta. Nada de "por la inflación" ni "siguen siendo los más bajos": eso lo decide
//   quien escribe, mirando a quién le escribe. Esto da los hechos.
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const fechaLarga = (f: string) => {
  const [a, m, d] = String(f || '').split('-');
  return d ? `${Number(d)} de ${MESES[Number(m) - 1]} de ${a}` : f;
};
const pesos = (n: number) => '$' + Math.round(n).toLocaleString('es-AR');

export function textoParaCliente(
  h: HistorialCliente,
  nombreCliente: string,
  etiqueta: (producto: string) => string,
): string {
  if (!h.tandas.length) {
    return `No hay aumentos registrados para ${nombreCliente} en el historial de la app.`;
  }
  const lineas = h.tandas.map((t) => {
    const detalle = t.productos
      .map((p) => `${etiqueta(p.producto)} ${pesos(p.anterior)} → ${pesos(p.nuevo)} (${p.variacionPct > 0 ? '+' : ''}${p.variacionPct}%)`)
      .join(', ');
    return `· ${fechaLarga(t.fecha)}: ${detalle}`;
  });

  const cabeza = `Aumentos de ${nombreCliente} desde el ${fechaLarga(h.desde)}`;

  // El acumulado de la rúcula, de punta a punta. Las tandas vienen de la más nueva a la más
  // vieja, así que el primer precio es el de la ÚLTIMA de la lista y el último el de la
  // primera: buscarlos de nuevo acá es la forma de no confundirse el orden.
  const conRucula = h.tandas.filter((t) => t.productos.some((p) => p.producto === 'rucula'));
  const desdeR = conRucula.length ? conRucula[conRucula.length - 1].productos.find((p) => p.producto === 'rucula')!.anterior : 0;
  const hastaR = conRucula.length ? conRucula[0].productos.find((p) => p.producto === 'rucula')!.nuevo : 0;
  const pie = h.acumuladoRucula !== null && desdeR > 0
    ? `En total la rúcula pasó de ${pesos(desdeR)} a ${pesos(hastaR)}: ${h.acumuladoRucula > 0 ? '+' : ''}${h.acumuladoRucula}% acumulado en ${conRucula.length} ${conRucula.length === 1 ? 'ajuste' : 'ajustes'}.`
    : '';

  return [cabeza, '', ...lineas, ...(pie ? ['', pie] : [])].join('\n');
}
