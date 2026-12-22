// ══ Lo que el asistente puede PEDIR que se haga ═══════════════════════════════════════
//
// Hasta acá el asistente era de solo lectura, y la razón estaba escrita en index.ts: un
// asistente que escribe necesita una confirmación por cada acción y un registro de quién la
// pidió. Esto es eso.
//
// ── La regla que sostiene todo: el modelo no ejecuta nada ──
//
// Lo que el modelo produce es una PROPUESTA: qué acción, con qué parámetros exactos, qué va
// a pasar dicho en castellano y qué tiene de irreversible. Nada más. La propuesta se le
// muestra a la persona y recién el botón de confirmar ejecuta.
//
// Un "sí" escrito en el chat no alcanza como autorización. En un chat el "sí" puede estar
// contestando otra cosa, y dentro de un mes nadie puede reconstruir a qué se le dijo que sí.
// El botón con la acción y los parámetros a la vista, sí.
//
// ── Por qué la confirmación NO manda el payload ──
//
// La pantalla devuelve la acción y los MISMOS argumentos que se le mostraron, y el servidor
// vuelve a armar la propuesta desde cero antes de ejecutar. Si la realidad cambió en el
// medio —la factura ya tenía una NC, la venta se corrigió— la propuesta nueva no coincide
// con la que se mostró y no se ejecuta: se vuelve a preguntar con los datos de ahora.
//
// Confiar en un payload que viajó al navegador y volvió sería dejar que el importe de una
// nota de crédito se edite con las herramientas del navegador.
//
// ── Y por qué ejecuta por los endpoints de siempre ──
//
// Cada acción llama a la MISMA función que usa la pantalla. Así hereda todos los frenos que
// ya existen —el corte cuando un comprobante figura en dos clientes, el freno de
// duplicados, el CAE, el mail al cliente, el registro— sin tener que acordarse de
// copiarlos. Un camino paralelo para lo mismo es, otra vez, dos verdades.

import type { Rol } from '../types';
import { lineasDeFactura, emitirNCPorImporte } from '../ncComercial';
import { emitirNCDeFactura, ORIGEN_NC } from '../notaCredito';
import { lineasParaCredito } from '../ncPorImporte';
import { lineasPorPrecio, renglonesDeFactura } from '../ncPorPrecio';
import { IVA_FACTURA_A } from '../estadisticasVentas';
import { ACCIONES_OPERATIVAS } from './accionesOperativas';
import { ACCIONES_COBRO } from './accionesCobro';
import { ACCIONES_VENTAS } from './accionesVentas';

export interface Propuesta {
  accion: string;
  // Los argumentos tal como se van a volver a validar al confirmar. La pantalla los
  // devuelve sin tocar.
  args: Record<string, any>;
  // Una línea: qué se va a hacer.
  titulo: string;
  // Los datos que hacen falta para decidir, uno por renglón.
  detalles: string[];
  // Lo que no se puede deshacer, o lo que conviene mirar dos veces. Nunca vacío en una
  // acción que toca AFIP.
  advertencias: string[];
  // El texto del botón, para que diga lo que hace y no "Confirmar".
  boton: string;
}

export interface ResultadoAccion {
  ok: boolean;
  mensaje: string;
  error?: string;
}

export interface Accion {
  nombre: string;
  descripcion: string;
  schema: Record<string, any>;
  soloAdmin: boolean;
  // Arma la propuesta sin tocar nada. Si algo no cierra, tira un Error con el motivo en
  // castellano: ese texto va derecho al chat.
  proponer: (args: any, hoy: string) => Promise<Propuesta>;
  ejecutar: (args: any, usuario: string) => Promise<ResultadoAccion>;
}

const $ = (n: number) => '$' + Math.round(Number(n) || 0).toLocaleString('es-AR');

// Para comparar la propuesta que se mostró con la que sale ahora. Se comparan los datos
// que decidieron —el título y los detalles—, no el objeto entero: un campo técnico que
// cambie de orden no tiene por qué obligar a confirmar de nuevo.
export function huella(p: Propuesta): string {
  return [p.accion, p.titulo, ...p.detalles].join('|');
}

// La factura sobre la que se va a trabajar, con sus renglones. Una sola lectura para las
// tres notas de crédito: si cada una la buscara a su manera, podrían discrepar.
async function base(numeroFactura: string, idControl?: string) {
  const b = await lineasDeFactura(String(numeroFactura || '').trim(), idControl || undefined);
  if (!b.ok || !b.cliente) {
    // El caso de varios clientes con el mismo comprobante trae su propio texto, que ya
    // explica qué elegir. Se pasa tal cual.
    throw new Error(b.error || 'No se pudo leer esa factura.');
  }
  return b;
}

const nombreDe = (b: Awaited<ReturnType<typeof base>>) =>
  String(b.cliente?.nombre_display || b.cliente?.nombre_xubio || '');

const AVISO_AFIP = 'Se emite en AFIP y no se deshace desde la app.';

export const ACCIONES: Accion[] = [
  // ── NC por cantidades ─────────────────────────────────────────────────────────────
  {
    nombre: 'proponer_nc_cantidades',
    descripcion: 'Propone una nota de crédito por CANTIDADES sobre una factura emitida: se '
      + 'acreditan N unidades de un artículo y las cantidades de la venta bajan solas. Es para '
      + 'cuando se entregó de menos o el cliente devolvió mercadería. Para un descuento o un '
      + 'precio distinto NO es esta: son proponer_nc_importe y proponer_nc_precio.',
    soloAdmin: true,
    schema: {
      type: 'object',
      properties: {
        numero_factura: { type: 'string', description: 'El número completo, ej A-00002-00001056.' },
        id_control: { type: 'string', description: 'Id del cliente. Solo hace falta si el mismo número figura en ventas de varios.' },
        lineas: {
          type: 'array',
          description: 'Qué acreditar. Una entrada por artículo.',
          items: {
            type: 'object',
            properties: {
              key: { type: 'string', description: 'Clave del artículo: rucula, lechuga_crespa, hoja_roble, …' },
              cantidad: { type: 'number', description: 'Cuántas unidades se acreditan.' },
            },
            required: ['key', 'cantidad'],
          },
        },
        motivo: { type: 'string', description: 'Por qué se acredita. Obligatorio.' },
      },
      required: ['numero_factura', 'lineas', 'motivo'],
    },
    async proponer(args, _hoy) {
      const b = await base(args.numero_factura, args.id_control);
      const pedidas = (args.lineas || []).filter((l: any) => Number(l?.cantidad) > 0);
      if (!pedidas.length) throw new Error('No me dijiste cuánto acreditar.');
      if (!String(args.motivo || '').trim()) throw new Error('Falta el motivo de la nota de crédito.');

      const detalles: string[] = [];
      const lineas: { id_venta: string; key: string; cantidad: number }[] = [];
      let importe = 0;
      for (const p of pedidas) {
        const key = String(p.key || '');
        const delArticulo = b.lineas.filter((l) => l.key === key);
        if (!delArticulo.length) {
          throw new Error(`La factura ${args.numero_factura} no tiene ${key}. Tiene: ${[...new Set(b.lineas.map((l) => l.key))].join(', ')}.`);
        }
        const facturado = delArticulo.reduce((a, l) => a + l.cantidad, 0);
        let resta = Math.round(Number(p.cantidad));
        if (resta > facturado) {
          throw new Error(`Se facturaron ${facturado} de ${key} y me pedís acreditar ${resta}. No se puede acreditar más de lo que se facturó.`);
        }
        // Se reparte entre las filas de venta del artículo, de la más grande a la más
        // chica: las cantidades de la venta bajan de donde de verdad están.
        for (const l of [...delArticulo].sort((x, y) => y.cantidad - x.cantidad)) {
          if (resta <= 0) break;
          const toma = Math.min(resta, l.cantidad);
          lineas.push({ id_venta: l.id_venta, key, cantidad: toma });
          importe += toma * l.precio;
          resta -= toma;
        }
        detalles.push(`${Math.round(Number(p.cantidad))} de ${key} — se facturaron ${facturado}`);
      }

      return {
        accion: 'proponer_nc_cantidades',
        args: { numero_factura: String(args.numero_factura), id_control: args.id_control || '', lineas: args.lineas, motivo: String(args.motivo) },
        titulo: `Nota de crédito por cantidades a ${nombreDe(b)} sobre ${args.numero_factura}`,
        detalles: [
          ...detalles,
          `Se acreditan ${$(importe)}${b.esA ? ' con IVA' : ''}`,
          `Motivo: ${String(args.motivo).trim()}`,
          'Las cantidades de la venta bajan solas',
        ],
        advertencias: [AVISO_AFIP, 'La nota sale con CAE y se le manda al cliente por mail.'],
        boton: `Emitir la NC de ${$(importe)}`,
      };
    },
    async ejecutar(args, usuario) {
      const r = await emitirNCDeFactura({
        numeroFactura: String(args.numero_factura),
        // Se recalculan las líneas igual que en la propuesta, desde la factura de ahora.
        lineas: await (async () => {
          const b = await base(args.numero_factura, args.id_control);
          const out: { id_venta: string; key: string; cantidad: number }[] = [];
          for (const p of args.lineas || []) {
            const key = String(p.key || '');
            let resta = Math.round(Number(p.cantidad) || 0);
            for (const l of b.lineas.filter((x) => x.key === key).sort((x, y) => y.cantidad - x.cantidad)) {
              if (resta <= 0) break;
              const toma = Math.min(resta, l.cantidad);
              out.push({ id_venta: l.id_venta, key, cantidad: toma });
              resta -= toma;
            }
          }
          return out;
        })(),
        usuario,
        origen: ORIGEN_NC.asistente,
      });
      if (!r.ok) return { ok: false, mensaje: '', error: r.error || 'No se pudo emitir.' };
      return {
        ok: true,
        mensaje: `Nota de crédito ${r.numeroNC} emitida por ${$(r.importe || 0)}`
          + `${r.cae ? ` · CAE ${r.cae}` : ''}`
          + `${r.mailEnviado ? ` · enviada a ${r.mailEnviado}` : ' · todavía no se le envió al cliente'}`
          + `${r.sinAsociar ? ' · FALTA vincularla a la factura en Xubio' : ''}`,
      };
    },
  },

  // ── NC por importe ────────────────────────────────────────────────────────────────
  {
    nombre: 'proponer_nc_importe',
    descripcion: 'Propone una nota de crédito por un IMPORTE o un porcentaje sobre una factura: '
      + 'las cantidades están bien y hay que cobrar menos (un acuerdo comercial, una bonificación). '
      + 'Se reparte entre todos los renglones de la factura.',
    soloAdmin: true,
    schema: {
      type: 'object',
      properties: {
        numero_factura: { type: 'string' },
        id_control: { type: 'string', description: 'Solo si el número figura en ventas de varios clientes.' },
        porcentaje: { type: 'number', description: 'Qué porcentaje de la factura se acredita. Uno de los tres.' },
        importe_a_acreditar: { type: 'number', description: 'Cuánta plata se acredita. Uno de los tres.' },
        importe_final: { type: 'number', description: 'Cuánto tiene que quedar la factura. Uno de los tres.' },
        motivo: { type: 'string' },
      },
      required: ['numero_factura', 'motivo'],
    },
    async proponer(args, _hoy) {
      const b = await base(args.numero_factura, args.id_control);
      if (!String(args.motivo || '').trim()) throw new Error('Falta el motivo de la nota de crédito.');

      const pct = Number(args.porcentaje);
      const aCreditar = Number.isFinite(pct) && pct > 0
        ? Math.round(b.total * (pct / 100) * 100) / 100
        : Number.isFinite(Number(args.importe_a_acreditar)) && Number(args.importe_a_acreditar) > 0
          ? Number(args.importe_a_acreditar)
          : Math.round((b.total - Number(args.importe_final || 0)) * 100) / 100;
      if (!(aCreditar > 0)) throw new Error('No me quedó claro cuánto acreditar. Decime el porcentaje, el importe a acreditar, o cuánto tiene que quedar la factura.');

      const rep = lineasParaCredito(b.lineas, aCreditar);
      if (!rep.ok) throw new Error(rep.error || 'No se pudo repartir ese importe.');

      return {
        accion: 'proponer_nc_importe',
        args: { numero_factura: String(args.numero_factura), id_control: args.id_control || '', importe_a_acreditar: rep.importe, motivo: String(args.motivo) },
        titulo: `Nota de crédito por importe a ${nombreDe(b)} sobre ${args.numero_factura}`,
        detalles: [
          `La factura vale ${$(b.total)}${b.esA ? ' con IVA' : ''}`,
          `Se acreditan ${$(rep.importe)} — el ${rep.porcentaje}%`,
          `Queda en ${$(b.total - rep.importe)}`,
          `Motivo: ${String(args.motivo).trim()}`,
          'Las cantidades de la venta NO se tocan: se entregó lo que dice la factura',
        ],
        advertencias: [AVISO_AFIP, 'La nota sale con CAE y se le manda al cliente por mail.'],
        boton: `Emitir la NC de ${$(rep.importe)}`,
      };
    },
    async ejecutar(args, usuario) {
      const r = await emitirNCPorImporte({
        numeroFactura: String(args.numero_factura),
        importeACreditar: Number(args.importe_a_acreditar),
        motivo: String(args.motivo),
        usuario,
        idControl: String(args.id_control || '').trim() || undefined,
      });
      if (!r.ok) return { ok: false, mensaje: '', error: r.error || 'No se pudo emitir.' };
      return {
        ok: true,
        mensaje: `Nota de crédito ${r.numeroNC} emitida por ${$(r.importe || 0)}`
          + `${r.cae ? ` · CAE ${r.cae}` : ''}`
          + `${r.mailEnviado ? ` · enviada a ${r.mailEnviado}` : ' · todavía no se le envió al cliente'}`
          + `${r.sinAsociar ? ' · FALTA vincularla a la factura en Xubio' : ''}`,
      };
    },
  },

  // ── NC por precio ─────────────────────────────────────────────────────────────────
  {
    nombre: 'proponer_nc_precio',
    descripcion: 'Propone una nota de crédito por el PRECIO de uno o más artículos de una '
      + 'factura: se cobra menos por ese artículo y la NC sale por la diferencia, solo de ese. '
      + 'Los precios se dicen SIN IVA.',
    soloAdmin: true,
    schema: {
      type: 'object',
      properties: {
        numero_factura: { type: 'string' },
        id_control: { type: 'string' },
        precios: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              key: { type: 'string', description: 'Clave del artículo.' },
              sucursal: { type: 'string', description: 'Solo si el artículo está facturado a dos precios por sucursal.' },
              precio: { type: 'number', description: 'El precio nuevo, SIN IVA.' },
            },
            required: ['key', 'precio'],
          },
        },
        motivo: { type: 'string' },
      },
      required: ['numero_factura', 'precios', 'motivo'],
    },
    async proponer(args, _hoy) {
      const b = await base(args.numero_factura, args.id_control);
      if (!String(args.motivo || '').trim()) throw new Error('Falta el motivo de la nota de crédito.');
      const factor = b.esA ? IVA_FACTURA_A : 1;
      const rep = lineasPorPrecio(b.lineas, args.precios || [], factor);
      if (!rep.ok) throw new Error(rep.error || 'No se pudo calcular la nota de crédito.');

      const renglones = renglonesDeFactura(b.lineas, factor);
      const detalles = (args.precios || []).map((p: any) => {
        const r = renglones.find((x) => x.key === String(p.key) && (!p.sucursal || x.sucursal === String(p.sucursal)));
        return `${p.key}${p.sucursal ? ` (${p.sucursal})` : ''}: de ${r ? $(r.precio) : '?'} a ${$(p.precio)} sin IVA`;
      });

      return {
        accion: 'proponer_nc_precio',
        args: { numero_factura: String(args.numero_factura), id_control: args.id_control || '', precios: args.precios, motivo: String(args.motivo) },
        titulo: `Nota de crédito por precio a ${nombreDe(b)} sobre ${args.numero_factura}`,
        detalles: [
          ...detalles,
          `Se acreditan ${$(rep.importe)}${b.esA ? ' con IVA' : ''} — el ${rep.porcentaje}% de la factura`,
          `Motivo: ${String(args.motivo).trim()}`,
          'Las cantidades no se tocan y el resto de la factura se cobra como está',
        ],
        advertencias: [
          AVISO_AFIP,
          'La nota sale con CAE y se le manda al cliente por mail.',
          ...(b.preciosReales ? [] : [`Ojo con los precios: ${b.avisoPrecios}`]),
        ],
        boton: `Emitir la NC de ${$(rep.importe)}`,
      };
    },
    async ejecutar(args, usuario) {
      const r = await emitirNCPorImporte({
        numeroFactura: String(args.numero_factura),
        preciosNuevos: args.precios,
        motivo: String(args.motivo),
        usuario,
        idControl: String(args.id_control || '').trim() || undefined,
      });
      if (!r.ok) return { ok: false, mensaje: '', error: r.error || 'No se pudo emitir.' };
      return {
        ok: true,
        mensaje: `Nota de crédito ${r.numeroNC} emitida por ${$(r.importe || 0)}`
          + `${r.cae ? ` · CAE ${r.cae}` : ''}`
          + `${r.mailEnviado ? ` · enviada a ${r.mailEnviado}` : ' · todavía no se le envió al cliente'}`
          + `${r.sinAsociar ? ' · FALTA vincularla a la factura en Xubio' : ''}`,
      };
    },
  },
];

// Las de los comprobantes viven arriba; las operativas, en accionesOperativas.ts. Ese
// archivo importa el tipo Accion de acá —solo el tipo, que se borra al compilar— así que
// no hay ciclo en tiempo de ejecución.
export function accionesPara(rol: Rol): Accion[] {
  return TODAS.filter((a) => !a.soloAdmin || rol === 'admin');
}

export function accionPorNombre(nombre: string, rol: Rol): Accion | undefined {
  return accionesPara(rol).find((a) => a.nombre === nombre);
}

export function schemasAcciones(rol: Rol): any[] {
  return accionesPara(rol).map((a) => ({ name: a.nombre, description: a.descripcion, input_schema: a.schema }));
}

// Todas juntas, que es lo único que mira el asistente.
const TODAS: Accion[] = [...ACCIONES, ...ACCIONES_OPERATIVAS, ...ACCIONES_COBRO, ...ACCIONES_VENTAS];
