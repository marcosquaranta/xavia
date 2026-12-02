// ══ Registrar un cobro desde el asistente ═════════════════════════════════════════════
//
// Marcos lo pidió escribiendo esto: "le cobré 975000 caja mq a poly, asignalo a las
// últimas 3 facturas". El asistente le contestó que no podía y le dijo en qué pantalla se
// hacía — que era lo correcto hasta ahora, pero es justo la clase de cosa que uno quiere
// resolver donde está mirando el saldo.
//
// Ejecuta por `registrarCobro`, que es el mismo camino que la pantalla de Cobranzas y que
// la bandeja de mails: escribe el cobro, lo manda a Xubio y cancela las facturas allá. Acá
// no hay nada de eso, solo la propuesta.
//
// ── Lo que se revisa antes de proponer ──
//
//  · La cuenta tiene que coincidir con una de las reales. Si no se encuentra, se corta: la
//    función de la pantalla, ante la duda, cae en la primera de la lista (Brubank), y un
//    cobro imputado a la cuenta equivocada desacomoda la conciliación del mes.
//  · Cada factura tiene que existir en Xubio. Imputar contra un número que no existe deja
//    la factura real abierta y el cobro colgado.
//  · Se dice si las facturas suman lo mismo que el cobro, y la diferencia exacta. Es el
//    control que una persona hace a ojo y el que más seguido sale mal.

import { registrarCobro } from '../cobros';
import { getCuentas, type CuentaXubio } from '../xubio';
import { buscarComprobantes } from '../xubioCache';
import { cuentasElegibles } from '../cuentasCobro';
import { claveComprobante } from '../comprobantes';
import { readSheet } from '../sheets';
import { nombreClienteVisible } from '../clientes';
import { fechaArgentinaHoy } from '../ocupacion';
import type { ClienteVenta } from '../types';
import type { Accion } from './acciones';

const $ = (n: number) => '$' + Math.round(Number(n) || 0).toLocaleString('es-AR');
const esFecha = (x: any) => /^\d{4}-\d{2}-\d{2}$/.test(String(x || ''));

// Sin espacios ni puntuación: es lo que hace que "CAJAMQ", "Caja MQ" y "caja-mq" sean la
// misma cosa. Mismo criterio que lib/cuentasCobro.
const clave = (s: any) => String(s ?? '')
  .normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

// La cuenta que nombró la persona, o nada. A diferencia de `cuentaSugerida`, acá NO hay
// cuenta por defecto: que un "caja mq" mal escrito termine cobrando en Brubank sin que
// nadie lo note es peor que preguntar de nuevo.
function cuentaExacta(cuentas: CuentaXubio[], texto: string): CuentaXubio | undefined {
  const k = clave(texto);
  if (!k) return undefined;
  const elegibles = cuentasElegibles(cuentas);
  return elegibles.find((c) => clave(c.nombre) === k)
    || elegibles.find((c) => clave(c.nombre).includes(k) || k.includes(clave(c.nombre)));
}

const DIAS_FACTURAS = 180;

export const ACCIONES_COBRO: Accion[] = [
  {
    nombre: 'proponer_cobro',
    descripcion: 'Propone registrar un cobro de un cliente: cuánta plata entró, en qué cuenta, '
      + 'qué día y contra qué facturas se imputa. Usá facturas_de_cliente o '
      + 'cuenta_corriente_clientes antes, para saber los números exactos de las facturas.',
    soloAdmin: true,
    schema: {
      type: 'object',
      properties: {
        id_control: { type: 'string', description: 'Id del cliente.' },
        importe: { type: 'number', description: 'La plata que ENTRÓ a la cuenta, sin la retención.' },
        cuenta: { type: 'string', description: 'En qué cuenta entró: Brubank, Macro, Caja MQ, Caja Marce, Caja FL o Caja JP.' },
        fecha: { type: 'string', description: 'YYYY-MM-DD. Si no te la dicen, usá hoy.' },
        comprobantes: {
          type: 'array',
          description: 'Los números completos de las facturas que cancela, ej A-00002-00001056.',
          items: { type: 'string' },
        },
        retencion: { type: 'number', description: 'Lo que el cliente retuvo, si retuvo. El importe es lo que entró; la factura se cancela por la suma de los dos.' },
        observacion: { type: 'string' },
      },
      required: ['id_control', 'importe', 'cuenta', 'comprobantes'],
    },
    async proponer(args, hoy) {
      const idControl = String(args.id_control || '').trim();
      const importe = Math.round(Number(args.importe));
      const retencion = Math.round(Number(args.retencion) || 0);
      const fecha = esFecha(args.fecha) ? String(args.fecha) : hoy;
      if (!idControl) throw new Error('Me falta el cliente.');
      if (!(importe > 0)) throw new Error('El importe tiene que ser mayor a cero.');

      const [clientes, cuentasRes] = await Promise.all([
        readSheet<ClienteVenta>('Clientes'),
        getCuentas().catch(() => ({ cuentas: [] as CuentaXubio[] })),
      ]);
      const cli = clientes.find((c) => String(c.id_control) === idControl);
      if (!cli) throw new Error(`No hay ningún cliente con id ${idControl}.`);

      const cuenta = cuentaExacta(cuentasRes.cuentas, String(args.cuenta || ''));
      if (!cuenta) {
        const nombres = cuentasElegibles(cuentasRes.cuentas).map((c) => c.nombre);
        throw new Error(
          `No reconozco la cuenta "${args.cuenta}". `
          + (nombres.length ? `Las que hay: ${nombres.join(', ')}.` : 'No se pudieron leer las cuentas de Xubio, probá de nuevo en un rato.'),
        );
      }

      const pedidos = (Array.isArray(args.comprobantes) ? args.comprobantes : [])
        .map((x: any) => String(x || '').trim()).filter(Boolean);
      if (!pedidos.length) throw new Error('Decime contra qué facturas se imputa.');

      // Cada número tiene que existir de verdad. Imputar contra uno inventado deja la
      // factura real abierta y el cobro colgado, y eso aparece recién en el reclamo.
      // Por el caché y no barriendo 180 días de Xubio, que son decenas de llamadas
      // encadenadas (ver buscarComprobantes). Lo que no esté en el caché se busca igual.
      const porClave = await buscarComprobantes(pedidos, claveComprobante, DIAS_FACTURAS)
        .catch(() => null);
      if (porClave === null) throw new Error('No se pudo leer Xubio para verificar las facturas. Probá de nuevo en un rato.');

      const detalles: string[] = [];
      let suma = 0;
      for (const n of pedidos) {
        const c = porClave.get(claveComprobante(n));
        if (!c) throw new Error(`La factura ${n} no está en Xubio en los últimos ${DIAS_FACTURAS} días. Revisá el número.`);
        // Tipo 1 es factura. Una nota de crédito no se cobra: se descuenta.
        if (Number(c?.tipo) !== 1) throw new Error(`${n} no es una factura (es una nota de crédito o un comprobante de otro tipo). Un cobro se imputa a facturas.`);
        const total = Math.round(Number(c?.importetotal) || 0);
        suma += total;
        detalles.push(`${String(c.numeroDocumento)} del ${String(c.fecha || '').slice(0, 10)}: ${$(total)}`);
      }

      const cancela = importe + retencion;
      const dif = Math.round(cancela - suma);

      return {
        accion: 'proponer_cobro',
        args: {
          id_control: idControl, importe, retencion, fecha,
          cuenta: cuenta.nombre, cuentaId: cuenta.id,
          comprobantes: pedidos, observacion: String(args.observacion || '').trim(),
        },
        titulo: `Cobro de ${$(importe)} de ${nombreClienteVisible(cli)} en ${cuenta.nombre}`,
        detalles: [
          `Fecha: ${fecha}`,
          ...(retencion > 0 ? [`Retuvo ${$(retencion)} — cancela ${$(cancela)} en total`] : []),
          `Se imputa a ${pedidos.length} ${pedidos.length === 1 ? 'factura' : 'facturas'}:`,
          ...detalles,
          `Esas facturas suman ${$(suma)}`,
          // El control que se hace a ojo y el que más seguido sale mal.
          dif === 0
            ? 'Da exacto'
            : dif > 0
              ? `Entra ${$(dif)} MÁS de lo que suman: queda saldo a favor del cliente`
              : `Faltan ${$(-dif)} para cubrirlas: la más vieja queda parcialmente paga`,
        ],
        advertencias: [
          'El cobro va a Xubio y cancela esas facturas allá. Se puede deshacer desde Cobranzas, pero hay que acordarse.',
          ...(retencion > 0 ? ['La retención se carga como gasto en esa misma cuenta: el saldo recibe el neto.'] : []),
        ],
        boton: `Registrar ${$(importe)}`,
      };
    },
    async ejecutar(args, usuario) {
      const r = await registrarCobro({
        idControl: String(args.id_control),
        fecha: String(args.fecha),
        importe: Number(args.importe),
        cuentaId: Number(args.cuentaId),
        comprobantes: Array.isArray(args.comprobantes) ? args.comprobantes : [],
        retencion: Number(args.retencion) || 0,
        observacion: String(args.observacion || ''),
        usuario,
        // Igual que la pantalla: se escribe acá y Xubio se actualiza en la tanda diaria.
        // Lo lento no es escribir allá, son las lecturas que hacen falta antes, y una
        // propuesta que tarda medio minuto en confirmarse se siente colgada.
        diferido: true,
      });
      if (!r.ok) return { ok: false, mensaje: '', error: r.error || 'No se pudo registrar el cobro.' };
      return {
        ok: true,
        mensaje: `Cobro ${r.idCobro} registrado por ${$(args.importe)} en ${args.cuenta}`
          + `${r.pendienteXubio ? ' · va a Xubio en la tanda de esta noche' : ''}`
          + `${r.idGastoRetencion ? ` · retención cargada como ${r.idGastoRetencion}` : ''}`,
      };
    },
  },
];
