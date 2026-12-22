// ══ Entregas confirmadas por el reparto ═══════════════════════════════════════════════
//
// El problema que resuelve: hasta ahora la factura salía ANTES de que la mercadería se
// moviera, así que el comprobante decía lo que pensábamos entregar. Cada diferencia
// terminaba en una nota de crédito.
//
// Ahora el que entrega confirma qué dejó, y recién ahí sale la factura. El que no se
// confirma se factura igual a las 14 h con lo que se había cargado: la herramienta no puede
// frenar la facturación del día porque alguien no abrió el celular.
//
// Diseño completo y por qué de cada decisión: docs/validacion-de-entregas.md
//
// ── Por qué las cantidades son una LISTA y no un diccionario por artículo ──
//
// Porque un cliente puede tener varias filas de venta el mismo día, y porque la nota de
// crédito (LineaNC en lib/notaCredito.ts) pide `id_venta` por renglón. Guardado agregado
// por artículo habría que adivinar de qué fila salió cada paquete.
//
// ── Por qué se guarda el pedido original ──
//
// Para poder decir que un pedido fijo quedó viejo. Si el repartidor le deja 8 a Heroica
// tres semanas seguidas cuando le cargamos 18, el problema no es el reparto: es el pedido
// fijo, y eso no se ve si la única cantidad que queda guardada es la que se entregó.

import type { VentaDia, ClienteVenta } from './types';
import { nombreClienteVisible } from './clientes';
import { puntoDe, avisoDePunto } from './puntosEntrega';

export const HOJA_ENTREGAS = 'Entregas';
export const HEADERS_ENTREGAS = [
  'id_entrega', 'fecha', 'id_control', 'sucursal', 'estado',
  'validado_por', 'validado_en', 'lineas', 'cajones_dejados', 'cajones_devueltos', 'motivo', 'nota', 'comprobante',
];

// 'validada' = alguien dijo qué se entregó. 'auto' = nadie dijo nada y se facturó a las 14
// con lo cargado. No es lo mismo y no se muestran juntas en ningún lado: "nadie confirmó"
// no es "se entregó tal cual".
export type EstadoEntrega = 'validada' | 'auto';

// ── Por que el cliente no se llevo lo que se habia cargado ───────────────────────────
//
// Pedido de Marcos (1-dic-2026). Hasta ahora una entrega podia quedar en cero y nadie
// sabia si fue porque el cliente rechazo la mercaderia, porque no habia, o porque el
// repartidor se equivoco. Las tres cosas piden cosas distintas: la primera es un problema
// de calidad, la segunda de produccion y la tercera no es nada.
//
// Lista corta y cerrada, con 'otro' como salida. Escribir el motivo a mano, de pie y con
// el camion al lado, no pasa nunca.
export const MOTIVOS_ENTREGA = [
  { key: 'mal_estado', label: 'Mal estado' },
  { key: 'sin_disponibilidad', label: 'Sin disponibilidad' },
  { key: 'otro', label: 'Otro' },
] as const;
export type MotivoEntrega = typeof MOTIVOS_ENTREGA[number]['key'];
export const esMotivo = (x: any): x is MotivoEntrega => MOTIVOS_ENTREGA.some((m) => m.key === String(x));
export const etiquetaMotivo = (x: any): string =>
  MOTIVOS_ENTREGA.find((m) => m.key === String(x))?.label || '';

export interface LineaEntrega {
  // Vacío solo cuando el repartidor agrega algo que no estaba en la lista del día.
  id_venta: string;
  key: string;       // clave de artículo (rucula, lechuga_crespa, …)
  pedido: number;    // lo que se había cargado. NO SE TOCA NUNCA.
  entregado: number;
}

export interface Entrega {
  id_entrega: string;
  fecha: string;          // la de la entrega = la de la venta
  id_control: string;
  sucursal: string;
  estado: EstadoEntrega;
  validado_por: string;
  validado_en: string;
  lineas: LineaEntrega[];
  // Los dos lados del movimiento de cajones, dichos por el que estuvo ahi. Antes solo se
  // anotaba lo que volvia, asi que el saldo del cliente solo podia bajar: los que se le
  // dejaban se cargaban despues a mano desde Cajones, o no se cargaban.
  cajones_dejados: number;
  cajones_devueltos: number;
  // Por que se entrego menos de lo cargado, o nada. Lo elige el repartidor de una lista
  // corta: escribirlo a mano, de pie y con el camion al lado, no pasa nunca.
  motivo: MotivoEntrega | '';
  nota: string;
  comprobante: string;    // la factura que salió de esta entrega, cuando ya salió
}

const num = (v: any) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
export const soloDia = (v: any) => String(v || '').split(/[T ]/)[0];

// La clave de una entrega. Una por cliente, sucursal y día: el mismo cliente con dos
// sucursales son dos entregas, porque son dos lugares y dos remitos.
export function claveEntrega(fecha: string, idControl: string, sucursal: string): string {
  return [soloDia(fecha), String(idControl), String(sucursal || '')].join('||');
}

export function parseEntrega(row: any): Entrega {
  let lineas: LineaEntrega[] = [];
  try {
    const crudo = JSON.parse(String(row?.lineas || '[]'));
    if (Array.isArray(crudo)) {
      lineas = crudo.map((l: any) => ({
        id_venta: String(l?.id_venta || ''),
        key: String(l?.key || ''),
        pedido: num(l?.pedido),
        entregado: num(l?.entregado),
      })).filter((l) => l.key);
    }
  } catch {
    // Una fila con el JSON roto no puede tumbar la lectura de todas las demás: se devuelve
    // sin líneas, que es visible (la entrega aparece sin detalle) y no silencioso.
  }
  return {
    id_entrega: String(row?.id_entrega || ''),
    fecha: soloDia(row?.fecha),
    id_control: String(row?.id_control || ''),
    sucursal: String(row?.sucursal || ''),
    estado: String(row?.estado) === 'auto' ? 'auto' : 'validada',
    validado_por: String(row?.validado_por || ''),
    validado_en: String(row?.validado_en || ''),
    lineas,
    cajones_dejados: num(row?.cajones_dejados),
    cajones_devueltos: num(row?.cajones_devueltos),
    motivo: esMotivo(row?.motivo) ? (String(row?.motivo) as MotivoEntrega) : '',
    nota: String(row?.nota || ''),
    comprobante: String(row?.comprobante || ''),
  };
}

// ── La lista del día del repartidor ──────────────────────────────────────────────────
//
// Se arma de las VENTAS de esa fecha, no de una tabla propia: una venta sin fila en
// Entregas es, por definición, una entrega sin confirmar. Un pre-armado nocturno sería una
// cosa más que se puede desincronizar de la planilla sin que nadie se entere.

export interface EntregaDelDia {
  clave: string;
  fecha: string;
  id_control: string;
  cliente: string;
  sucursal: string;
  // Donde se baja. Cuando dos entregas comparten punto, para el repartidor es UNA parada
  // aunque sean dos facturas o dos sucursales: ver lib/puntosEntrega.ts.
  puntoEntrega: string;
  // Lo que hay que decirle al repartidor cuando no se baja donde dice el nombre, ej
  // "San Lorenzo se deja en Avellaneda". Vacio cuando no hay nada raro.
  avisoEntrega: string;
  lineas: LineaEntrega[];
  // Ya salió la factura de esta entrega. Pasa cuando el admin facturó a mano desde Ventas
  // (el "facturar igual"). Confirmarla sigue sirviendo —queda la diferencia registrada—
  // pero no se reescribe la venta ni se emite nada: lo que ya fue a AFIP no se toca.
  yaFacturada: boolean;
  comprobante: string;
  estado: 'sin_confirmar' | EstadoEntrega;
  validado_por: string;
  validado_en: string;
  cajones_dejados: number;
  cajones_devueltos: number;
  motivo: MotivoEntrega | '';
  nota: string;
}

export function entregasDelDia(
  ventas: VentaDia[],
  clientes: ClienteVenta[],
  entregas: Entrega[],
  fecha: string,
  claves: string[],
): EntregaDelDia[] {
  const dia = soloDia(fecha);
  const porCliente = new Map(clientes.map((c) => [String(c.id_control), c]));
  const porClave = new Map(entregas.map((e) => [claveEntrega(e.fecha, e.id_control, e.sucursal), e]));

  const grupos = new Map<string, EntregaDelDia>();
  for (const v of ventas) {
    if (soloDia(v.fecha) !== dia) continue;
    const clave = claveEntrega(dia, String(v.id_control), String(v.sucursal || ''));
    // Lo que ya tiene comprobante salió a AFIP; 'PENDIENTE' es la cola, no un comprobante.
    const exportado = String(v.exportado || '').trim();
    const facturada = !!exportado && exportado !== 'PENDIENTE';
    if (!grupos.has(clave)) {
      const c = porCliente.get(String(v.id_control));
      const ya = porClave.get(clave);
      grupos.set(clave, {
        clave,
        fecha: dia,
        id_control: String(v.id_control),
        cliente: c ? nombreClienteVisible(c) : String(v.nombre_cliente || v.id_control),
        sucursal: String(v.sucursal || ''),
        puntoEntrega: puntoDe((c as any)?.punto_entrega, v.sucursal),
        avisoEntrega: avisoDePunto((c as any)?.punto_entrega, v.sucursal),
        lineas: [],
        yaFacturada: false,
        comprobante: '',
        estado: ya ? ya.estado : 'sin_confirmar',
        validado_por: ya?.validado_por || '',
        validado_en: ya?.validado_en || '',
        motivo: ya?.motivo || '',
        nota: ya?.nota || '',
        cajones_dejados: ya?.cajones_dejados || 0,
        cajones_devueltos: ya?.cajones_devueltos || 0,
      });
    }
    const g = grupos.get(clave)!;
    if (facturada) { g.yaFacturada = true; g.comprobante = exportado; }
    // Una línea por artículo y por venta, aunque la lista de claves traiga repetidos. El
    // cinturón además del tirante: la lista ya viene sin duplicados (ver clavesDeVenta),
    // pero si alguna vez vuelve a traerlos, acá se cortan. Dos líneas iguales no son dos
    // renglones del pedido: son el mismo renglón contado dos veces, y aguas abajo eso
    // termina en una nota de crédito por el doble.
    const vistas = new Set(g.lineas.map((l) => `${l.id_venta}||${l.key}`));
    for (const k of claves) {
      const cant = num((v as any)[k]);
      if (cant <= 0) continue;
      const idL = `${String(v.id_venta)}||${k}`;
      if (vistas.has(idL)) continue;
      vistas.add(idL);
      g.lineas.push({ id_venta: String(v.id_venta), key: k, pedido: cant, entregado: cant });
    }
  }

  // Lo ya confirmado manda: si hay entrega, las cantidades que se muestran son las que dijo
  // el repartidor, no las de la planilla. Las líneas que él agregó (sin id_venta) también
  // tienen que aparecer, o al volver a entrar parecería que no se guardaron.
  for (const g of grupos.values()) {
    const e = porClave.get(g.clave);
    if (!e) continue;
    const porLinea = new Map(e.lineas.map((l) => [`${l.id_venta}||${l.key}`, l]));
    for (const l of g.lineas) {
      const guardada = porLinea.get(`${l.id_venta}||${l.key}`);
      if (guardada) { l.entregado = guardada.entregado; porLinea.delete(`${l.id_venta}||${l.key}`); }
    }
    for (const sobrante of porLinea.values()) g.lineas.push({ ...sobrante });
  }

  // Sin cantidades no es una entrega: es una fila de la planilla que quedó en cero.
  return [...grupos.values()]
    .filter((g) => g.lineas.length > 0)
    .sort((a, b) => a.cliente.localeCompare(b.cliente) || a.sucursal.localeCompare(b.sucursal));
}

// ── Diferencias ──────────────────────────────────────────────────────────────────────

export interface Diferencia {
  key: string;
  id_venta: string;
  pedido: number;
  entregado: number;
  delta: number;   // negativo = entregó menos
}

export function diferenciasDe(lineas: LineaEntrega[]): Diferencia[] {
  return lineas
    .map((l) => ({ key: l.key, id_venta: l.id_venta, pedido: l.pedido, entregado: l.entregado, delta: l.entregado - l.pedido }))
    .filter((d) => d.delta !== 0);
}

export function tieneDiferencia(e: Entrega): boolean {
  return diferenciasDe(e.lineas).length > 0;
}

// ── El pedido fijo que quedó viejo ───────────────────────────────────────────────────
//
// Es la parte que convierte el mail en algo que se acciona. Un cliente que recibe menos de
// lo que le cargamos una vez tuvo un mal día; uno que recibe menos tres de cada cuatro
// veces tiene el pedido fijo mal, y eso se arregla una vez y no vuelve a aparecer.
//
// 3 de las últimas 4 y no 2: con 2 de 4 entra cualquier cliente que haya tenido una semana
// floja, y una lista de la que la mitad es ruido se deja de leer.
export const ENTREGAS_PARA_PATRON = 4;
export const MINIMO_PARA_PATRON = 3;

export interface PatronPedidoViejo {
  id_control: string;
  sucursal: string;
  key: string;
  veces: number;        // en cuántas de las últimas entregas entregó menos
  de: number;           // sobre cuántas
  promedioEntregado: number;
  promedioPedido: number;
}

export function patronesPedidoViejo(entregas: Entrega[]): PatronPedidoViejo[] {
  // Solo las validadas: una 'auto' no dice nada sobre lo que se entregó.
  const validadas = entregas.filter((e) => e.estado === 'validada');
  const porClienteArticulo = new Map<string, { fecha: string; pedido: number; entregado: number }[]>();
  for (const e of validadas) {
    // Varias filas del mismo artículo en la misma entrega son un solo dato del día.
    const porKey = new Map<string, { pedido: number; entregado: number }>();
    for (const l of e.lineas) {
      const acc = porKey.get(l.key) || { pedido: 0, entregado: 0 };
      acc.pedido += l.pedido; acc.entregado += l.entregado;
      porKey.set(l.key, acc);
    }
    for (const [key, v] of porKey) {
      const clave = `${e.id_control}||${e.sucursal}||${key}`;
      if (!porClienteArticulo.has(clave)) porClienteArticulo.set(clave, []);
      porClienteArticulo.get(clave)!.push({ fecha: e.fecha, ...v });
    }
  }

  const out: PatronPedidoViejo[] = [];
  for (const [clave, lista] of porClienteArticulo) {
    const ultimas = lista.sort((a, b) => b.fecha.localeCompare(a.fecha)).slice(0, ENTREGAS_PARA_PATRON);
    if (ultimas.length < MINIMO_PARA_PATRON) continue;
    const menos = ultimas.filter((x) => x.entregado < x.pedido).length;
    if (menos < MINIMO_PARA_PATRON) continue;
    const [id_control, sucursal, key] = clave.split('||');
    out.push({
      id_control, sucursal, key,
      veces: menos,
      de: ultimas.length,
      promedioEntregado: Math.round((ultimas.reduce((a, x) => a + x.entregado, 0) / ultimas.length) * 10) / 10,
      promedioPedido: Math.round((ultimas.reduce((a, x) => a + x.pedido, 0) / ultimas.length) * 10) / 10,
    });
  }
  return out.sort((a, b) => (b.promedioPedido - b.promedioEntregado) - (a.promedioPedido - a.promedioEntregado));
}

// ── Las ventas que hay que facturar igual ────────────────────────────────────────────
//
// A las 14 h: todo lo que se cargó y nadie confirmó. Se factura con lo que se cargó, que es
// exactamente lo que pasaba antes de que esto existiera. La herramienta no puede frenar la
// facturación del día porque alguien no abrió el celular.
export function sinConfirmarAlCierre(
  ventas: VentaDia[], entregas: Entrega[], fecha: string,
  // Una fila en cero no es una venta: es un duplicado que se vació al guardar, o una venta
  // borrada. Sin este filtro el cierre la marcaba PENDIENTE y quedaba en la cola sin nada
  // que facturar (La Gallega, 21-dic-2026: factura emitida a la mañana, y al otro día un
  // mail de error por dos filas vacías de esa misma venta).
  tieneCantidad: (v: VentaDia) => boolean,
): { id_control: string; sucursal: string; fecha: string }[] {
  const dia = soloDia(fecha);
  const confirmadas = new Set(entregas.map((e) => claveEntrega(e.fecha, e.id_control, e.sucursal)));
  const out = new Map<string, { id_control: string; sucursal: string; fecha: string }>();
  for (const v of ventas) {
    if (soloDia(v.fecha) !== dia) continue;
    if (String(v.exportado || '').trim()) continue;  // ya facturada o ya en la cola
    if (!tieneCantidad(v)) continue;
    const clave = claveEntrega(dia, String(v.id_control), String(v.sucursal || ''));
    if (confirmadas.has(clave)) continue;
    if (!out.has(clave)) out.set(clave, { id_control: String(v.id_control), sucursal: String(v.sucursal || ''), fecha: dia });
  }
  return [...out.values()];
}

// ── Lo que se quedó colgado de días anteriores ───────────────────────────────────────
//
// `sinConfirmarAlCierre` solo mira las ventas de HOY, y ese era un agujero real: una venta
// que se carga hoy a las 16:40 ya se perdió su cierre, y mañana tampoco la toma nadie
// porque su fecha dejó de ser "hoy". Se quedaba ahí hasta que alguien la veía en el
// historial. Marcos lo contó así (3-dic-2026): "hay ventas que se cargan el mismo día pero
// post 12 pm y que son realmente de ese día, y a veces quedan esperando hasta recién al
// otro día".
//
// Esto las junta para que el cierre del día siguiente las levante.
//
// ── Qué NO entra, y por qué ──
//
//  · Lo que tiene entrega confirmada. Un pedido rechazado entero queda en cero y sin
//    número de factura a propósito (ver app/api/reparto/confirmar): facturarlo sería
//    emitirle a un cliente mercadería que no recibió.
//  · Lo que está en cero. Misma razón, por el otro lado: una fila sin cantidad no es una
//    venta y Xubio rechaza una factura sin renglones.
//  · Lo que ya está en PENDIENTE. Eso está en la cola de Xubio y falló por otra cosa: se
//    reintenta desde Facturación, con alguien mirando el error.
//  · Lo de un cliente que ESE MISMO DÍA ya tiene factura. Casi siempre es la misma venta
//    cargada dos veces, y la diferencia entre "falta facturar" y "esto está repetido" no la
//    puede adivinar un cron a las 14. Se deja para que una persona la mire.
//
// ── Por qué una ventana y no todo lo que haya ──
//
// Sin tope, la primera corrida saldría a emitir facturas AFIP de ventas de hace meses, que
// es justo donde viven las cargas abandonadas. Una factura emitida no se borra: se
// compensa con una nota de crédito. Lo más viejo que esto sigue siendo "se me pasó el
// cierre de ayer" son unos pocos días; más atrás que eso es una decisión, no un trámite, y
// se mira en el historial con el botón "Facturar así".
export const DIAS_ARRASTRE_CIERRE = 7;

export function atrasadasSinFacturar(
  ventas: VentaDia[], entregas: Entrega[], hoy: string,
  tieneCantidad: (v: VentaDia) => boolean,
  dias = DIAS_ARRASTRE_CIERRE,
): { id_control: string; sucursal: string; fecha: string }[] {
  const dia = soloDia(hoy);
  const desde = new Date(new Date(dia + 'T12:00:00').getTime() - dias * 86400000)
    .toISOString().slice(0, 10);

  const confirmadas = new Set(entregas.map((e) => claveEntrega(e.fecha, e.id_control, e.sucursal)));
  // Qué clientes ya tienen factura cada día. Es lo que distingue "falta facturar" de "esta
  // fila está cargada dos veces".
  const facturadoEseDia = new Set<string>();
  for (const v of ventas) {
    const exp = String(v.exportado || '').trim();
    if (exp && exp !== 'PENDIENTE') facturadoEseDia.add(`${soloDia(v.fecha)}__${String(v.id_control)}`);
  }

  const out = new Map<string, { id_control: string; sucursal: string; fecha: string }>();
  for (const v of ventas) {
    const f = soloDia(v.fecha);
    if (!f || f >= dia || f < desde) continue;
    if (String(v.exportado || '').trim()) continue;
    if (!tieneCantidad(v)) continue;
    if (facturadoEseDia.has(`${f}__${String(v.id_control)}`)) continue;
    const clave = claveEntrega(f, String(v.id_control), String(v.sucursal || ''));
    if (confirmadas.has(clave)) continue;
    if (!out.has(clave)) out.set(clave, { id_control: String(v.id_control), sucursal: String(v.sucursal || ''), fecha: f });
  }
  return [...out.values()];
}

// ══ Las que quedaron a mitad de camino ═════════════════════════════════════════════════
//
// `exportado = 'PENDIENTE'` quiere decir "se mandó a facturar". Si la emisión se corta —la
// función se pasa del tiempo, Xubio no contesta, sale un deploy en el medio— la fila queda
// con esa marca y NADIE la vuelve a mirar: `atrasadasSinFacturar` saltea todo lo que tenga
// algo escrito en `exportado`, y el aviso de ventas sin facturar también. La venta queda
// entregada, sin factura, y sin nadie que avise.
//
// Pasó el 11-dic-2026 con La Esperanza Sur del 10/12: la factura SÍ se emitió en Xubio
// (A-00002-00001074) y lo que no llegó a escribirse fue el número en la fila. Dos días
// después seguía figurando pendiente.
//
// Por eso esto NO emite: devuelve la lista para que alguien —o el cierre, cruzando contra
// Xubio— decida. La diferencia importa: si el comprobante ya existe allá, lo que falta es
// escribir el número; si no existe, hay que emitir. Hacer lo segundo cuando correspondía lo
// primero le manda al cliente una factura duplicada, que es el error más caro de los dos.
//
// Solo mira días ANTERIORES: una fila en PENDIENTE de hoy puede estar emitiéndose en este
// mismo momento.
export function trabadasEnPendiente(
  ventas: VentaDia[], hoy: string, dias = DIAS_ARRASTRE_CIERRE,
): { id_control: string; sucursal: string; fecha: string; id_venta: string }[] {
  const dia = soloDia(hoy);
  const desde = new Date(new Date(dia + 'T12:00:00').getTime() - dias * 86400000)
    .toISOString().slice(0, 10);
  const out: { id_control: string; sucursal: string; fecha: string; id_venta: string }[] = [];
  for (const v of ventas) {
    const f = soloDia(v.fecha);
    if (!f || f >= dia || f < desde) continue;
    if (String(v.exportado || '').trim().toUpperCase() !== 'PENDIENTE') continue;
    out.push({
      id_control: String(v.id_control), sucursal: String(v.sucursal || ''),
      fecha: f, id_venta: String(v.id_venta),
    });
  }
  return out;
}

export function nuevoIdEntrega(fecha: string): string {
  return `ENT-${soloDia(fecha).replace(/-/g, '')}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
}
