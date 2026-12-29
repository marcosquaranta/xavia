// ══ Más acciones que el asistente puede proponer ══════════════════════════════════════
//
// Las notas de crédito viven en acciones.ts. Acá van las otras: facturar, cargar un gasto,
// borrar un lote. Están separadas por archivo y no por importancia — las de allá tocan un
// comprobante fiscal y estas no, que es la diferencia que de verdad importa al mirarlas.
//
// Las reglas son las mismas y están explicadas en acciones.ts: el modelo propone, la
// persona confirma, y cada acción ejecuta llamando a la misma función que usa la pantalla.

import { readSheet, batchUpdateRows, filaDe, updateRow } from '../sheets';
import { escribirGastoSimple } from '../gastosEscribir';
import { CATEGORIAS_GASTO, MEDIOS_PAGO, type VentaDia, type ClienteVenta, type PrecioVenta, type Lote } from '../types';
import { emitirPendientes } from '../facturacionEmitir';
import { leerListas } from '../facturasListasServer';
import { precioFinal } from '../estadisticasVentas';
import { clavesDeVenta } from '../clavesVenta';
import { nombreClienteVisible } from '../clientes';
import type { Accion } from './acciones';

const $ = (n: number) => '$' + Math.round(Number(n) || 0).toLocaleString('es-AR');
const esFecha = (x: any) => /^\d{4}-\d{2}-\d{2}$/.test(String(x || ''));

export const ACCIONES_OPERATIVAS: Accion[] = [
  // ── Facturar las ventas de un cliente de un día ───────────────────────────────────
  //
  // Es el "facturar sin remito" de la pantalla de ventas cargadas. La emisión la hace
  // emitirPendientes, que es por donde salen TODAS las facturas: acá solo se marcan las
  // filas y se la llama. No hay un segundo camino para emitir.
  {
    nombre: 'proponer_facturar',
    descripcion: 'Propone facturar las ventas ya cargadas de un cliente en una fecha, sin esperar '
      + 'que el reparto confirme el remito. Usá primero facturacion_pendiente o facturas_de_cliente '
      + 'para saber qué hay cargado y de qué día.',
    soloAdmin: true,
    schema: {
      type: 'object',
      properties: {
        id_control: { type: 'string', description: 'Id del cliente.' },
        fecha: { type: 'string', description: 'La fecha de la venta, YYYY-MM-DD.' },
      },
      required: ['id_control', 'fecha'],
    },
    async proponer(args) {
      const idControl = String(args.id_control || '').trim();
      const fecha = String(args.fecha || '').slice(0, 10);
      if (!idControl || !esFecha(fecha)) throw new Error('Me falta el cliente o la fecha de la venta.');

      const [ventas, clientes, precios, claves] = await Promise.all([
        readSheet<VentaDia>('Ventas'),
        readSheet<ClienteVenta>('Clientes'),
        readSheet<PrecioVenta>('Precios').catch(() => [] as PrecioVenta[]),
        clavesDeVenta(),
      ]);
      const cli = clientes.find((c) => String(c.id_control) === idControl);
      if (!cli) throw new Error(`No hay ningún cliente con id ${idControl}.`);

      const filas = ventas.filter((v) => String(v.id_control) === idControl
        && String(v.fecha || '').slice(0, 10) === fecha);
      if (!filas.length) throw new Error(`No hay ventas cargadas de ${nombreClienteVisible(cli)} del ${fecha}.`);

      // Lo que ya salió a AFIP no se vuelve a facturar. Es el freno que importa acá.
      const numeroDe = (v: VentaDia) => String(v.exportado || '').trim();
      const yaFacturadas = filas.filter((v) => numeroDe(v) && numeroDe(v).toUpperCase() !== 'PENDIENTE');
      const aFacturar = filas.filter((v) => !numeroDe(v) || numeroDe(v).toUpperCase() === 'PENDIENTE');
      if (!aFacturar.length) {
        throw new Error(`Esa venta ya está facturada: ${[...new Set(yaFacturadas.map(numeroDe))].join(', ')}.`);
      }

      const detalles: string[] = [];
      let total = 0;
      for (const k of claves) {
        const cant = aFacturar.reduce((a, v) => a + (Number((v as any)[k]) || 0), 0);
        if (cant <= 0) continue;
        total += cant * (Number(precioFinal(precios, idControl, aFacturar[0].sucursal, k, cli)) || 0);
        detalles.push(`${Math.round(cant)} de ${k}`);
      }
      if (!detalles.length) throw new Error('Esa venta no tiene ninguna cantidad cargada.');
      const dudas = (await leerListas()).listas
        .filter((l) => l.id_control === idControl && l.fecha === fecha).flatMap((l) => l.motivos.map((m) => m.texto));

      return {
        accion: 'proponer_facturar',
        args: { id_control: idControl, fecha },
        titulo: `Facturar la venta de ${nombreClienteVisible(cli)} del ${fecha}`,
        detalles: [
          ...detalles,
          `Da aproximadamente ${$(total)}`,
          `Factura ${cli.tipo_factura === 'A' ? 'A' : 'B'}`,
          ...(yaFacturadas.length
            ? [`Ojo: ese día ese cliente YA tiene ${[...new Set(yaFacturadas.map(numeroDe))].join(', ')}`]
            : []),
        ],
        advertencias: [
          ...dudas.map((d) => `DUDOSA: ${d}`),
          'Se emite en AFIP y no se deshace desde la app.',
          'Sale sin esperar el remito: si después se entregó otra cosa, va una nota de crédito.',
          ...(cli.tipo_factura === 'A' ? ['Sale con CAE y se le manda al cliente por mail.'] : []),
        ],
        boton: `Facturar ${$(total)}`,
      };
    },
    async ejecutar(args) {
      const idControl = String(args.id_control);
      const fecha = String(args.fecha).slice(0, 10);
      const ventas = await readSheet<VentaDia>('Ventas');
      const filas = new Map(ventas.map((v) => [String(v.id_venta), v]));
      const updates = ventas
        .filter((v) => String(v.id_control) === idControl
          && String(v.fecha || '').slice(0, 10) === fecha
          && !String(v.exportado || '').trim())
        .map((v) => ({
          keyValue: String(v.id_venta),
          fila: filaDe(filas.get(String(v.id_venta))),
          updates: { exportado: 'PENDIENTE' },
        }));
      if (updates.length) await batchUpdateRows('Ventas', 'id_venta', updates);

      // Un click de Marcos manda sobre el diferido: "esta sale ahora" es una decision,
      // no un olvido. Ver `esperaLaManana` en lib/facturacionEmitir.ts.
      const r = await emitirPendientes(null, { pares: [{ id_control: idControl, fecha }], incluirDiferidos: true });
      const e: any = r.emitidas[0];
      if (!e) return { ok: false, mensaje: '', error: r.errores[0]?.error || 'Xubio no devolvió la factura.' };
      return {
        ok: true,
        mensaje: `Factura ${e.numero} emitida`
          + `${e.cae ? ` · CAE ${e.cae}` : ''}`
          + `${e.mailEnviado ? ` · enviada a ${e.mailEnviado}` : ''}`
          + `${e.remitoEnviado ? ` · remito a ${e.remitoEnviado}` : ''}`,
      };
    },
  },

  // ── Cargar un gasto ───────────────────────────────────────────────────────────────
  //
  // Solo el caso simple, el mismo que escribe el bot de Telegram (ver gastosEscribir.ts).
  // Las compras en cuotas, las que quedan como deuda a un proveedor y las de insumos —que
  // entran al stock— necesitan datos y efectos que este camino no tiene: se cortan y se
  // dice en qué pantalla van, en vez de cargarlas a medias.
  {
    nombre: 'proponer_gasto',
    descripcion: 'Propone cargar un gasto simple: fecha, descripción, categoría, monto y de qué '
      + 'cuenta salió. NO sirve para compras en cuotas, compras de insumos que entran al stock, '
      + 'adelantos de sueldo ni deudas a proveedor: esas van por su pantalla.',
    soloAdmin: true,
    schema: {
      type: 'object',
      properties: {
        fecha: { type: 'string', description: 'YYYY-MM-DD. Si no te la dicen, usá hoy.' },
        descripcion: { type: 'string' },
        categoria: { type: 'string', description: `Una de: ${CATEGORIAS_GASTO.map((c) => c.value).join(', ')}` },
        monto: { type: 'number' },
        medio_pago: { type: 'string', description: `De qué cuenta salió. Una de: ${MEDIOS_PAGO.join(', ')}` },
        proveedor: { type: 'string' },
      },
      required: ['fecha', 'descripcion', 'categoria', 'monto', 'medio_pago'],
    },
    async proponer(args, hoy) {
      const fecha = esFecha(args.fecha) ? String(args.fecha) : hoy;
      const monto = Math.round(Number(args.monto));
      if (!(monto > 0)) throw new Error('El monto tiene que ser mayor a cero.');
      const descripcion = String(args.descripcion || '').trim();
      if (!descripcion) throw new Error('Falta la descripción del gasto.');

      const cat = CATEGORIAS_GASTO.find((c) => c.value === String(args.categoria));
      if (!cat) throw new Error(`Esa categoría no existe. Las que hay: ${CATEGORIAS_GASTO.map((c) => c.value).join(', ')}.`);
      // Cada uno de estos necesita algo que acá no se pide. Cargarlo igual dejaría un gasto
      // a medias: un insumo que no entra al stock, un adelanto que no se le descuenta a
      // nadie, una transferencia que sale de una cuenta y no entra a ninguna.
      if (cat.value === 'insumos') throw new Error('Un gasto de insumos tiene que decir qué artículo y cuánto se compró, porque entra al stock. Eso se carga desde la pantalla de Gastos.');
      if (cat.value === 'movimiento_interno') throw new Error('Un movimiento entre cuentas necesita la cuenta de destino. Eso se carga desde la pantalla de Gastos.');
      if (cat.value === 'adelanto_sueldo') throw new Error('Un adelanto tiene que decir a qué empleado, para poder descontarlo del sueldo. Eso se carga desde Personal.');

      const medio = MEDIOS_PAGO.find((m) => m.toLowerCase() === String(args.medio_pago || '').toLowerCase());
      if (!medio) throw new Error(`No reconozco esa cuenta. Las que hay: ${MEDIOS_PAGO.join(', ')}.`);

      const proveedor = String(args.proveedor || '').trim();
      return {
        accion: 'proponer_gasto',
        args: { fecha, descripcion, categoria: cat.value, monto, medio_pago: medio, proveedor },
        titulo: `Cargar un gasto de ${$(monto)}`,
        detalles: [
          descripcion,
          `Categoría: ${cat.label}`,
          `Fecha: ${fecha}`,
          `Sale de: ${medio}`,
          ...(proveedor ? [`Proveedor: ${proveedor}`] : []),
        ],
        advertencias: ['Baja el saldo de esa cuenta y entra al resultado del mes. Se corrige o se borra desde Gastos.'],
        boton: `Cargar ${$(monto)}`,
      };
    },
    async ejecutar(args, usuario) {
      const r = await escribirGastoSimple({
        fecha: String(args.fecha),
        descripcion: String(args.descripcion),
        categoria: String(args.categoria),
        monto: Number(args.monto),
        medio_pago: String(args.medio_pago),
        proveedor: String(args.proveedor || ''),
        usuario,
      });
      return { ok: true, mensaje: `Gasto ${r.id_gasto} cargado por ${$(args.monto)} desde ${args.medio_pago}` };
    },
  },

  // ── Borrar un lote ────────────────────────────────────────────────────────────────
  //
  // El mismo borrado que la pantalla: marca estado='borrado' y nada más. El lote y su
  // historial quedan intactos, afuera de todos los filtros, y se restaura desde Mis
  // Cultivos. Por eso esta acción se puede ofrecer sin miedo.
  {
    nombre: 'proponer_borrar_lote',
    descripcion: 'Propone borrar un lote. Es reversible: el lote sale de todos los filtros pero su '
      + 'historial queda, y se restaura desde Mis Cultivos.',
    soloAdmin: true,
    schema: {
      type: 'object',
      properties: {
        id_lote: { type: 'string', description: 'El id del lote, ej N2L-101B.' },
        motivo: { type: 'string', description: 'Por qué se borra.' },
      },
      required: ['id_lote'],
    },
    async proponer(args) {
      const id = String(args.id_lote || '').trim();
      if (!id) throw new Error('Falta el id del lote.');
      const lotes = await readSheet<Lote>('Lotes');
      const mismos = lotes.filter((l) => String(l.id_lote).trim().toUpperCase() === id.toUpperCase());
      if (!mismos.length) throw new Error(`No existe el lote ${id}.`);
      // El caso de los ids repetidos: escribir por id_lote pisa la PRIMERA fila que
      // coincide, así que con dos filas iguales no se sabe cuál se borraría.
      if (mismos.length > 1) {
        throw new Error(`Hay ${mismos.length} filas con el id ${id}. Hasta que eso se arregle (Admin → "Lotes con el mismo número") no se puede borrar desde acá: no se sabe cuál de las dos se borraría.`);
      }
      const l: any = mismos[0];
      if (String(l.estado) === 'borrado') throw new Error(`El lote ${id} ya está borrado.`);

      const motivo = String(args.motivo || '').trim();
      return {
        accion: 'proponer_borrar_lote',
        args: { id_lote: String(l.id_lote).trim(), motivo },
        titulo: `Borrar el lote ${l.id_lote}`,
        detalles: [
          `${l.cultivo || ''} ${l.variedad || ''}`.trim() || 'sin cultivo cargado',
          `Estado: ${l.estado || 'sin estado'}`,
          `Plantas: ${Math.round(Number(l.plantas_actuales ?? l.plantas_iniciales) || 0)}`,
          ...(l.ubicacion_actual ? [`En ${l.ubicacion_actual}`] : []),
          ...(motivo ? [`Motivo: ${motivo}`] : []),
        ],
        advertencias: ['Se puede deshacer: el lote y su historial quedan, y se restaura desde Mis Cultivos → Borrados.'],
        boton: `Borrar ${l.id_lote}`,
      };
    },
    async ejecutar(args) {
      await updateRow('Lotes', 'id_lote', String(args.id_lote), { estado: 'borrado' });
      return { ok: true, mensaje: `Lote ${args.id_lote} borrado. Se restaura desde Mis Cultivos → Borrados.` };
    },
  },
];
