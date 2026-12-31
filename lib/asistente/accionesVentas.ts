// ══ Cargar ventas desde un texto ══════════════════════════════════════════════════════
//
// El pedido del día llega por WhatsApp, escrito a mano:
//
//     Ventas martes 22/12
//     La esperanza Funes
//     60 ruculas
//     La Reina Funes
//     100 ruculas
//     120 lechugas
//
// Hasta acá eso se tipeaba cliente por cliente en la pantalla de carga. Esto lo carga de
// una, con el mismo botón de confirmar que el resto de las acciones del asistente.
//
// ── Quién hace qué ───────────────────────────────────────────────────────────────────
//
// El modelo lee el texto y arma la lista. Es lo que sabe hacer: entiende que "Heoirca" es
// Heroica y que las tres líneas de abajo de un nombre son de ese cliente.
//
// Lo que NO hace el modelo es decidir a qué ficha corresponde cada nombre, ni a qué
// columna cada artículo, ni a qué precio. Eso se resuelve acá, contra la planilla, con las
// mismas funciones que usa la pantalla. Un id de cliente elegido por un modelo es una
// factura a nombre de otra empresa.
//
// ── Lo que se niega a adivinar ───────────────────────────────────────────────────────
//
// · Un nombre que le cabe a dos fichas. Pasa de verdad: "Heroica Guemes" es FORNO VIENA y
//   "Heroica Alto" es FLAN PARISINO, dos razones sociales distintas que todos llaman
//   Heroica.
// · "lechuga" a secas, salvo que ese cliente venga comprando una sola variedad. Crespa y
//   hoja de roble son dos artículos con dos precios.
// · Kilos y cajones. Esta acción carga PAQUETES. La venta por cajón se carga en la
//   pantalla, donde el campo dice cajones y se ve la conversión a kilos.
//
// En los tres casos corta y explica, en vez de elegir. El texto del error va derecho al
// chat y es lo que la persona lee.

import { readSheet } from '../sheets';
import { catalogoCon } from '../articulosVenta';
import { leerArticulosExtra } from '../articulosVenta';
import { precioFinal } from '../estadisticasVentas';
import { nombreClienteVisible } from '../clientes';
import { destinosDeCarga, buscarDestino, type DestinoVenta } from '../destinosVenta';
import { articuloDeTexto, etiquetaDe } from '../articuloDeTexto';
import { guardarLineasVenta, textoYaFacturado } from '../ventasCargar';
import type { VentaDia, ClienteVenta, PrecioVenta } from '../types';
import { fechaArgentinaHoy } from '../ocupacion';
import { repetidaDeAlLado, textoRepetida } from '../ventaRepetida';
import { KEYS_KG } from '../articulos';
import type { Accion } from './acciones';

const $ = (n: number) => '$' + Math.round(Number(n) || 0).toLocaleString('es-AR');
const esFecha = (x: any) => /^\d{4}-\d{2}-\d{2}$/.test(String(x || ''));
const soloDia = (v: any) => String(v || '').split(/[T ]/)[0];

// Una línea ya resuelta: a qué fila de la planilla va y con qué cantidades.
interface LineaResuelta {
  destino: DestinoVenta;
  cantidades: Record<string, number>;
  importe: number;
  // Lo que ese destino ya tenía cargado y sin facturar para esa fecha.
  previo: Record<string, number>;
}

// ── "lechuga" cuando el cliente compra una sola variedad ─────────────────────────────
//
// No es adivinar: es mirar qué viene comprando. Si en los últimos 60 días ese cliente
// llevó crespa y nunca hoja de roble, "lechuga" es crespa. Si llevó las dos, el texto no
// alcanza y hay que preguntar.
//
// Se mira por CLIENTE y no por sucursal: una sucursal puede no haber comprado lechuga en
// dos meses y el dato de las otras dos sigue siendo el mismo dato.
function variedadDeLechuga(
  idControl: string, ventas: VentaDia[], hoy: string,
): { unica?: { key: string; motivo: string }; pista?: string } {
  const desde = new Date(Date.parse(hoy + 'T12:00:00') - 60 * 86400000).toISOString().slice(0, 10);
  let crespa = 0, roble = 0;
  // La última venta que tuvo lechuga de alguna de las dos. No decide —puede tener las dos
  // adentro— pero es el dato con el que una persona contesta en una palabra.
  let ultima: { fecha: string; crespa: number; roble: number } | null = null;
  for (const v of ventas) {
    if (String(v.id_control) !== String(idControl)) continue;
    const f = soloDia(v.fecha);
    if (f > hoy) continue;
    const c = Number((v as any).lechuga_crespa) || 0;
    const r = Number((v as any).hoja_roble) || 0;
    if (f >= desde) { crespa += c; roble += r; }
    if ((c > 0 || r > 0) && (!ultima || f > ultima.fecha)) ultima = { fecha: f, crespa: c, roble: r };
  }
  if (crespa > 0 && roble === 0) return { unica: { key: 'lechuga_crespa', motivo: `en los últimos 60 días llevó ${crespa} de crespa y nada de hoja de roble` } };
  if (roble > 0 && crespa === 0) return { unica: { key: 'hoja_roble', motivo: `en los últimos 60 días llevó ${roble} de hoja de roble y nada de crespa` } };
  if (!ultima) return {};
  const q = [ultima.crespa ? `${ultima.crespa} de crespa` : '', ultima.roble ? `${ultima.roble} de hoja de roble` : '']
    .filter(Boolean).join(' y ');
  return { pista: `La última vez (${ultima.fecha}) le mandamos ${q}.` };
}

export const ACCIONES_VENTAS: Accion[] = [
  {
    nombre: 'proponer_cargar_ventas',
    descripcion: 'Carga las ventas de una fecha a partir del pedido escrito a mano que te pasen '
      + '(el mensaje del día con los clientes y las cantidades). Carga PAQUETES: si el texto habla '
      + 'de kilos o de cajones, no la uses y decí que eso se carga en la pantalla de Ventas. '
      + 'Pasá el nombre del cliente y el del artículo TAL COMO están escritos, corrigiendo solo '
      + 'errores de tipeo evidentes ("Heoirca" es "Heroica"); no traduzcas ni elijas la ficha vos, '
      + 'de eso se encarga la acción. Si un nombre le cabe a dos clientes o si dice "lechuga" sin '
      + 'aclarar la variedad, la acción te lo va a decir y ahí preguntás.',
    soloAdmin: true,
    schema: {
      type: 'object',
      properties: {
        fecha: { type: 'string', description: 'La fecha de la venta, YYYY-MM-DD. Si el texto dice "mañana" o un día de la semana, calculala a partir de hoy.' },
        pedidos: {
          type: 'array',
          description: 'Un elemento por cliente/sucursal del texto.',
          items: {
            type: 'object',
            properties: {
              cliente: { type: 'string', description: 'El nombre tal como está escrito, con la sucursal si la tiene. Ej: "La Reina Oroño", "La esperanza Funes".' },
              articulos: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    articulo: { type: 'string', description: 'El nombre tal como está escrito: "ruculas", "crespas", "lechugas", "albahacas".' },
                    cantidad: { type: 'number', description: 'Cuántas unidades (paquetes).' },
                  },
                  required: ['articulo', 'cantidad'],
                },
              },
            },
            required: ['cliente', 'articulos'],
          },
        },
      },
      required: ['fecha', 'pedidos'],
    },

    async proponer(args, hoy) {
      const fecha = String(args?.fecha || '').slice(0, 10);
      if (!esFecha(fecha)) throw new Error('Me falta la fecha de la venta, o no está en formato AAAA-MM-DD.');
      const pedidos = Array.isArray(args?.pedidos) ? args.pedidos : [];
      if (!pedidos.length) throw new Error('No encontré ningún pedido en ese texto.');

      const [clientes, precios, ventas, extras] = await Promise.all([
        readSheet<ClienteVenta>('Clientes'),
        readSheet<PrecioVenta>('Precios').catch(() => [] as PrecioVenta[]),
        readSheet<VentaDia>('Ventas').catch(() => [] as VentaDia[]),
        leerArticulosExtra().catch(() => []),
      ]);
      const catalogo = catalogoCon(extras);
      const destinos = destinosDeCarga(clientes);
      const porId = new Map(clientes.map((c) => [String(c.id_control), c]));

      const resueltas = new Map<string, LineaResuelta>();
      const supuestos: string[] = [];
      const borra: string[] = [];
      const pisa: string[] = [];
      const repetidos: string[] = [];

      for (const p of pedidos) {
        const texto = String(p?.cliente || '').trim();
        const busq = buscarDestino(texto, destinos, clientes);
        if (!busq.destino) {
          if (!busq.candidatos.length) {
            throw new Error(`No sé quién es "${texto}". Fijate cómo está escrito el cliente en Admin → Clientes de venta, o decime el nombre exacto.`);
          }
          throw new Error(`"${texto}" le cabe a ${busq.candidatos.length}: `
            + busq.candidatos.map((d) => `${d.nombre_display} (${d.sucursal})`).join(', ')
            + '. Decime cuál y lo cargo.');
        }
        const d = busq.destino;
        const cli = porId.get(d.id_control);

        const cantidades: Record<string, number> = {};
        for (const it of (Array.isArray(p?.articulos) ? p.articulos : [])) {
          const txt = String(it?.articulo || '').trim();
          const cant = Number(it?.cantidad);
          if (!Number.isFinite(cant) || cant <= 0) {
            throw new Error(`No entendí la cantidad de "${txt}" para ${d.nombre_display}.`);
          }
          const r = articuloDeTexto(txt, catalogo.todos);

          if (r.tipo === 'por_peso') {
            throw new Error(`"${txt}" es venta por kilo o por cajón, y eso no lo cargo desde acá: el campo `
              + 'se carga en CAJONES y la planilla guarda KILOS, así que un número suelto puede valer cinco veces más o menos. '
              + 'Esa parte cargala en la pantalla de Ventas, donde se ve la conversión.');
          }
          if (r.tipo === 'desconocido') {
            throw new Error(`No sé qué artículo es "${txt}". Los que se cargan por paquete son: `
              + catalogo.unidad.map((a) => a.labelLargo).join(', ') + '.');
          }

          let key: string;
          if (r.tipo === 'ambiguo') {
            const esLechuga = r.keys.length === 2
              && r.keys.includes('lechuga_crespa') && r.keys.includes('hoja_roble');
            const hist = esLechuga ? variedadDeLechuga(d.id_control, ventas, hoy) : {};
            if (!hist.unica) {
              // Crespa y hoja de roble suelen costar lo mismo, así que errarle no cambia la
              // factura — cambia de qué cultivo se descuenta el stock y qué sale en el
              // remito. Por eso se pregunta igual, con el dato a mano para contestar.
              throw new Error(`"${txt}" para ${d.nombre_display} puede ser `
                + r.keys.map((k) => etiquetaDe(k, catalogo.todos)).join(' o ')
                + ', y son dos cultivos distintos. '
                + (hist.pista ? hist.pista + ' ' : '')
                + 'Decime cuál es y lo cargo.');
            }
            key = hist.unica.key;
            supuestos.push(`"${txt}" de ${d.nombre_display} lo tomé como ${etiquetaDe(key, catalogo.todos)}: ${hist.unica.motivo}`);
          } else {
            key = r.key;
          }

          // Sin precio cargado, Xubio rechaza la factura entera. Es la misma regla que usa
          // la pantalla para decidir qué artículos le ofrece a cada cliente.
          const precio = precioFinal(precios, d.id_control, d.sucursal, key, cli);
          if (precio <= 0) {
            throw new Error(`A ${d.nombre_display} no se le puede cargar ${etiquetaDe(key, catalogo.todos)}: `
              + 'no tiene precio cargado para ese artículo, y sin precio Xubio rechaza la factura entera. '
              + 'Se carga en Admin → Clientes de venta.');
          }
          if (cantidades[key]) repetidos.push(`${d.nombre_display}: ${etiquetaDe(key, catalogo.todos)} aparece dos veces, lo sumé`);
          cantidades[key] = (cantidades[key] || 0) + Math.round(cant);
        }

        if (!Object.keys(cantidades).length) throw new Error(`${d.nombre_display} quedó sin ningún artículo.`);

        const clave = `${d.id_control}||${d.sucursal}`;
        const ya = resueltas.get(clave);
        if (ya) {
          for (const [k, v] of Object.entries(cantidades)) ya.cantidades[k] = (ya.cantidades[k] || 0) + v;
          repetidos.push(`${d.nombre_display} aparece dos veces en el texto, sumé las dos`);
          continue;
        }

        // Lo que ya está cargado y sin facturar para esa fecha. Es lo que se va a pisar.
        const filaPrevia = ventas.find((v) => soloDia(v.fecha) === fecha
          && String(v.id_control) === d.id_control
          && String(v.sucursal || '') === d.sucursal
          && !String(v.exportado || '').trim());
        const previo: Record<string, number> = {};
        for (const a of catalogo.unidad) {
          const n = Number((filaPrevia as any)?.[a.key]) || 0;
          if (n > 0) previo[a.key] = n;
        }
        resueltas.set(clave, { destino: d, cantidades, importe: 0, previo });
      }

      // Los importes y lo que se pisa, una vez que las cantidades están cerradas.
      let total = 0;
      const detalles: string[] = [];
      for (const r of resueltas.values()) {
        const cli = porId.get(r.destino.id_control);
        r.importe = Object.entries(r.cantidades)
          .reduce((a, [k, c]) => a + c * precioFinal(precios, r.destino.id_control, r.destino.sucursal, k, cli), 0);
        total += r.importe;
        const lista = Object.entries(r.cantidades)
          .map(([k, c]) => `${c} ${catalogo.todos.find((a) => a.key === k)?.label || k}`).join(' · ');
        const previoTxt = Object.keys(r.previo).length
          ? ` (hoy tiene cargado ${Object.entries(r.previo).map(([k, c]) => `${c} ${catalogo.todos.find((a) => a.key === k)?.label || k}`).join(' · ')})`
          : '';
        detalles.push(`${r.destino.nombre_display} — ${lista} — ${$(r.importe)}${previoTxt}`);
        // ── Si ya hay una venta de ese cliente ese día, se avisa SIEMPRE ───────────────
        //
        // Guardar pisa, no suma. Antes esto solo se veía entre paréntesis en la línea del
        // detalle, y únicamente salía como advertencia cuando algo quedaba en cero. O sea
        // que el caso más fácil de pasar por alto —el mismo pedido cargado dos veces, con
        // las mismas cantidades— no avisaba nada. Y es justo el que importa: puede ser el
        // mensaje reenviado, o puede ser una segunda entrega que así se pierde.
        if (Object.keys(r.previo).length) {
          const antes = Object.entries(r.previo)
            .map(([k, c]) => `${c} ${etiquetaDe(k, catalogo.todos)}`).join(' · ');
          const igual = Object.keys(r.previo).length === Object.keys(r.cantidades).length
            && Object.entries(r.previo).every(([k, c]) => r.cantidades[k] === c);
          pisa.push(`${r.destino.nombre_display} YA tiene venta cargada el ${fecha} (${antes}). `
            + (igual
              ? 'Es exactamente lo mismo que dice el texto: si era una segunda entrega, no la cargues así, que la reemplaza.'
              : 'Si confirmás, queda como dice el texto: reemplaza, no suma.'));
        }
        const rep = repetidaDeAlLado({ id_control: r.destino.id_control, sucursal: r.destino.sucursal, ...r.cantidades },
          fecha, ventas, [...catalogo.unidad.map((a) => a.key), ...KEYS_KG]);
        if (rep) pisa.push(`${r.destino.nombre_display}: ¿es una entrega real? ${textoRepetida(rep)} Si es la misma, cancelá y pedime la carga sin ese cliente.`);
        // Lo que estaba cargado y NO viene en el texto se va a cero: la venta queda como
        // dice el mensaje. Hay que decirlo, es lo único que resta mercadería sin que nadie
        // lo haya pedido.
        for (const [k, c] of Object.entries(r.previo)) {
          if (!r.cantidades[k]) borra.push(`${r.destino.nombre_display}: ${c} ${etiquetaDe(k, catalogo.todos)} queda en cero (no está en el texto)`);
        }
      }

      const advertencias: string[] = [
        'La venta queda CARGADA, no facturada: la factura espera el OK en Facturación.',
        ...(fecha < hoy ? [`Ojo: el ${fecha} ya pasó. Si ese día ya se facturó, no se va a guardar y te aviso.`] : []),
        ...pisa,
        ...supuestos,
        ...repetidos,
        ...borra,
      ];

      return {
        accion: 'proponer_cargar_ventas',
        // Se vuelven a mandar los argumentos ORIGINALES, no lo resuelto: al confirmar se
        // resuelve todo de nuevo contra la planilla. Si en el medio cambió un precio o
        // alguien cargó esa venta a mano, la propuesta nueva no coincide y se vuelve a
        // preguntar en vez de escribir lo que se calculó hace cinco minutos.
        args: { fecha, pedidos },
        titulo: `Cargar las ventas del ${fecha} — ${resueltas.size} ${resueltas.size === 1 ? 'cliente' : 'clientes'}`,
        detalles: [...detalles, `Total ${$(total)}`],
        advertencias,
        boton: `Cargar ${resueltas.size} ${resueltas.size === 1 ? 'venta' : 'ventas'}`,
      };
    },

    async ejecutar(args, usuario) {
      // Se resuelve de nuevo, con las MISMAS funciones: lo que se guarda sale de volver a
      // leer la planilla, no de nada que haya viajado al navegador.
      const fecha = String(args.fecha).slice(0, 10);
      const [clientes, precios, ventas, extras] = await Promise.all([
        readSheet<ClienteVenta>('Clientes'),
        readSheet<PrecioVenta>('Precios').catch(() => [] as PrecioVenta[]),
        readSheet<VentaDia>('Ventas').catch(() => [] as VentaDia[]),
        leerArticulosExtra().catch(() => []),
      ]);
      const catalogo = catalogoCon(extras);
      const destinos = destinosDeCarga(clientes);
      // La MISMA función que usa el que propone. Dos maneras de decir qué día es hoy son
      // dos días distintos a la medianoche, y acá eso elige la variedad de lechuga.
      const hoy = fechaArgentinaHoy();

      const porDestino = new Map<string, { destino: DestinoVenta; cantidades: Record<string, number> }>();
      for (const p of (args.pedidos || [])) {
        const d = buscarDestino(String(p?.cliente || ''), destinos, clientes).destino;
        if (!d) return { ok: false, mensaje: '', error: `No se pudo resolver "${p?.cliente}".` };
        const clave = `${d.id_control}||${d.sucursal}`;
        const acc = porDestino.get(clave) || { destino: d, cantidades: {} };
        for (const it of (p?.articulos || [])) {
          const r = articuloDeTexto(String(it?.articulo || ''), catalogo.todos);
          let key: string | null = null;
          if (r.tipo === 'uno') key = r.key;
          else if (r.tipo === 'ambiguo') key = variedadDeLechuga(d.id_control, ventas, hoy).unica?.key || null;
          if (!key) return { ok: false, mensaje: '', error: `No se pudo resolver el artículo "${it?.articulo}".` };
          acc.cantidades[key] = (acc.cantidades[key] || 0) + Math.round(Number(it?.cantidad) || 0);
        }
        porDestino.set(clave, acc);
      }

      // ── Se mandan TODAS las claves por unidad, las que no vienen en 0 ───────────────
      //
      // `guardarLineasVenta` conserva lo que había en las claves ausentes, que es lo
      // correcto para la grilla —guarda de a secciones— y no para esto: acá el texto es el
      // pedido completo del día, así que la venta tiene que quedar diciendo lo que dice el
      // mensaje. Lo que se pone en cero ya salió avisado en la propuesta.
      //
      // Las claves por KILO se dejan AFUERA a propósito: esta acción no las toca, y
      // mandarlas en cero borraría la venta por cajón de ese mismo día.
      const lineas = [...porDestino.values()].map((x) => ({
        id_control: x.destino.id_control,
        nombre_cliente: x.destino.nombre_cliente,
        sucursal: x.destino.sucursal,
        ...Object.fromEntries(catalogo.unidad.map((a) => [a.key, x.cantidades[a.key] || 0])),
      }));

      const r = await guardarLineasVenta({ fecha, lineas, usuario });
      if (r.yaFacturado.length) return { ok: false, mensaje: '', error: textoYaFacturado(r.yaFacturado) };

      const nombres = [...porDestino.values()].map((x) => x.destino.nombre_display);
      return {
        ok: true,
        mensaje: `Cargado para el ${fecha}: ${nombres.join(', ')}.`
          + ' Queda sin facturar, igual que si se cargara desde la pantalla.',
      };
    },
  },
];
