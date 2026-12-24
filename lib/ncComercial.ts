// ── Emitir una nota de crédito por un importe acordado ───────────────────────────────
//
// El caso: La Gallega reclama un 20% sobre una factura por un acuerdo comercial. Las
// cantidades están bien —se entregó lo que dice— y aun así hay que acreditarle plata.
//
// La NC que ya existía sale de corregir CANTIDADES. Para esto no sirve: habría que
// inventar que se entregó de menos, y la factura pasaría a decir algo que no pasó.
//
// Esta emite por importe. Las líneas se arman con los MISMOS artículos de la factura, las
// mismas cantidades y el precio proporcional (ver lib/ncPorImporte.ts): no hace falta crear
// un producto "descuento" en Xubio, y el IVA sale sobre los mismos artículos.
//
// ── Lo que NO hace, a propósito ──
//
// No toca las filas de Ventas. Las cantidades entregadas no cambiaron: cambió lo que se
// cobra. Restarlas haría que el stock, el rendimiento de los lotes y las estadísticas de
// venta digan que salió menos mercadería de la que salió.

import { appendRowObj, asegurarHoja, asegurarColumnas, readSheet, updateRow } from './sheets';
import { emitirNotaCredito, getClientesXubio, matchClienteXubio } from './xubio';
import { precioFinal, IVA_FACTURA_A } from './estadisticasVentas';
import { completarComprobante } from './completarComprobante';
import { PRODUCTO_XUBIO } from './articulos';
import { claveComprobante } from './comprobantes';
import { fechaArgentinaHoy } from './ocupacion';
import { HOJA_AJUSTES, type AjusteFactura } from './ajusteFactura';
import { HOJA_NOTAS, HEADERS_NOTAS, avisarNotaCredito, type ResultadoNC } from './notaCredito';
import { lineasParaCredito, totalDe, type LineaFactura, type ResultadoCredito } from './ncPorImporte';
import { lineasPorPrecio, type PrecioNuevo } from './ncPorPrecio';
import { precioFacturado, preciosDeFactura } from './preciosDeFactura';
import { clavesDeVenta } from './clavesVenta';
import type { VentaDia, PrecioVenta, ClienteVenta } from './types';

const num = (v: any) => { const n = Number(v); return isNaN(n) ? 0 : n; };

// Xubio le suma el IVA a los renglones de una A. Las cuentas de este archivo son con IVA —es
// como se acuerda un descuento— y recién al armar el comprobante se le saca.
const factorIva = (numero: string) => (/^A/i.test(String(numero).trim()) ? IVA_FACTURA_A : 1);

// Las líneas reales de una factura: cada artículo con cantidad > 0 de cada venta, al
// precio del cliente. Es la base del prorrateo, y sale del MISMO `precioFinal` que usa la
// facturación: si acá se valorizara distinto, la NC no sería un porcentaje de la factura.
export interface ClientePosible { id_control: string; nombre: string; total: number }

// `idControl` acota las filas a UN cliente. Hace falta cuando el mismo número de
// comprobante aparece en ventas de varios —ver abajo—: ahí no se adivina, lo elige el
// que está emitiendo, y la NC sale con las líneas de ese cliente y de nadie más.
export async function lineasDeFactura(numeroFactura: string, idControl?: string): Promise<{
  ok: boolean; error?: string;
  lineas: LineaFactura[]; total: number;
  cliente?: ClienteVenta; esA?: boolean;
  clientesPosibles?: ClientePosible[];
  // Si los precios salieron de la factura emitida (lo correcto) o quedó alguno del
  // catálogo de hoy, y qué decir en pantalla cuando pasa.
  preciosReales?: boolean;
  avisoPrecios?: string;
}> {
  const numero = String(numeroFactura || '').trim();
  if (!numero) return { ok: false, error: 'Falta el número de factura.', lineas: [], total: 0 };

  const [ventas, precios, clientes, claves] = await Promise.all([
    readSheet<VentaDia>('Ventas'),
    readSheet<PrecioVenta>('Precios').catch(() => [] as PrecioVenta[]),
    readSheet<ClienteVenta>('Clientes').catch(() => [] as ClienteVenta[]),
    clavesDeVenta(),
  ]);

  const filas = ventas.filter((v) => claveComprobante(v.exportado) === claveComprobante(numero));
  if (!filas.length) {
    return {
      ok: false, lineas: [], total: 0,
      error: 'Esa factura no tiene ventas cargadas en la app, así que no hay líneas para prorratear. '
        + 'Puede haberse cargado directo en Xubio. La nota de crédito habría que hacerla allá.',
    };
  }

  // ── Una factura es de UN cliente ───────────────────────────────────
  //
  // Esto se filtraba SOLO por número de comprobante y después tomaba el cliente de la
  // primera fila. El 30-nov-2026 Marcos pidió una NC del 20% para La Gallega y la app le
  // armó una nota a MARIA ANTONELLA RUGGIERI con renglón de los dos clientes mezclados:
  // en la hoja había ventas de dos clientes distintos con el mismo número en `exportado`.
  //
  // Mientras exista una sola fila mal escrita en la planilla, prorratear "la factura" es
  // prorratear cualquier cosa. Acá no se adivina cuál de los dos es: se corta y se dice
  // qué pasó, porque lo que sale de acá es un comprobante fiscal.
  const idsEnLaFactura = [...new Set(filas.map((v) => String(v.id_control)))];
  const nombreDe = (id: string) => {
    const c = clientes.find((x) => String(x.id_control) === id);
    return c ? (c.nombre_display || c.nombre_xubio || id) : id;
  };

  // Acá se acota, si vino elegido.
  const elegido = String(idControl || '').trim();
  const filasDelCliente = elegido ? filas.filter((v) => String(v.id_control) === elegido) : filas;
  if (elegido && !filasDelCliente.length) {
    return { ok: false, lineas: [], total: 0, error: `El comprobante ${numero} no tiene ventas del cliente ${elegido}.` };
  }

  if (!elegido && idsEnLaFactura.length > 1) {
    // Se devuelven los candidatos con su total para que la pantalla pueda preguntar cuál
    // es, en vez de dejar al que emite sin salida. Lo que no se hace nunca es elegir solo.
    const posibles: ClientePosible[] = idsEnLaFactura.map((id) => {
      const c = clientes.find((x) => String(x.id_control) === id);
      const suyas = filas.filter((v) => String(v.id_control) === id);
      let t = 0;
      for (const v of suyas) {
        for (const k of claves) {
          const cant = num((v as any)[k]);
          if (cant <= 0) continue;
          const pr = c ? precioFinal(precios, String(v.id_control), v.sucursal, k, c) : 0;
          t += cant * pr;
        }
      }
      return { id_control: id, nombre: nombreDe(id), total: Math.round(t) };
    });
    return {
      ok: false, lineas: [], total: 0, clientesPosibles: posibles,
      error: `El comprobante ${numero} figura en ventas de MÁS DE UN CLIENTE (${posibles.map((p) => p.nombre).join(', ')}). `
        + 'Elegí de cuál es la nota de crédito: se emite con las líneas de ese cliente y de nadie más. '
        + 'Después hay que corregir en la planilla qué ventas pertenecen de verdad a este comprobante.',
    };
  }

  const cli = clientes.find((c) => String(c.id_control) === String(filasDelCliente[0].id_control));
  if (!cli) return { ok: false, error: 'No se encontró el cliente de esa factura.', lineas: [], total: 0 };

  const lineas: LineaFactura[] = [];
  for (const v of filasDelCliente) {
    for (const k of claves) {
      const cant = num((v as any)[k]);
      if (cant <= 0) continue;
      const precio = precioFinal(precios, String(v.id_control), v.sucursal, k, cli);
      if (!(precio > 0)) continue;
      lineas.push({ id_venta: String(v.id_venta), key: k, sucursal: String(v.sucursal || ''), cantidad: cant, precio });
    }
  }
  if (!lineas.length) {
    return { ok: false, error: 'La factura no tiene ninguna línea con cantidad y precio.', lineas: [], total: 0 };
  }

  // ── El precio es el de la factura, no el del catálogo ─────────────────────────────
  //
  // Arriba se valorizó con la tabla de Precios, que guarda UN precio por cliente y
  // sucursal: el de hoy. Marcos lo vio el 1-dic-2026 — las cinco facturas de Rosental de
  // un mismo mes aparecían todas al mismo precio, y habían salido a precios distintos.
  //
  // El precio verdadero está en la factura, que es un comprobante fiscal. Se lee de Xubio
  // y pisa al del catálogo renglón por renglón. Lo que no se pueda atar queda con el precio
  // del catálogo y se avisa: adivinarlo sería emitir una NC por el importe equivocado.
  const reales = await preciosDeFactura(numero);
  let sinAtar = 0;
  if (reales.ok) {
    for (const l of lineas) {
      // Acá todo va CON IVA, como el catálogo de arriba; el renglón de una A viene sin.
      const p = precioFacturado(reales, l.key, l.sucursal);
      if (p > 0) l.precio = p * factorIva(numero);
      else sinAtar++;
    }
  }
  const avisoPrecios = !reales.ok
    ? `No se pudo leer con qué precio salió esta factura (${reales.error}). Los precios de abajo son los del catálogo de hoy, que pueden no ser los que se facturaron.`
    : sinAtar > 0
      ? `${sinAtar} ${sinAtar === 1 ? 'renglón quedó' : 'renglones quedaron'} con el precio del catálogo de hoy: no se encontró el renglón equivalente en la factura de Xubio.`
      : '';

  return {
    ok: true, lineas, total: totalDe(lineas), cliente: cli, esA: /^A/i.test(numero),
    preciosReales: reales.ok && sinAtar === 0, avisoPrecios,
  };
}

export async function emitirNCPorImporte(args: {
  numeroFactura: string;
  // Lo que hay que acreditar. Uno de los dos: el importe final que tiene que quedar, o el
  // monto a acreditar. Se pide uno y se calcula el otro, para que no puedan contradecirse.
  importeFinal?: number;
  importeACreditar?: number;
  motivo: string;
  usuario: string;
  // Cuál de los clientes, cuando el número aparece en ventas de varios.
  idControl?: string;
  // El tercer camino: en vez de un importe, los precios nuevos de algunos artículos. La NC
  // sale con esas líneas y por la diferencia de precio, sin tocar las demás. Cuando viene
  // esto, `importeFinal` e `importeACreditar` se ignoran.
  preciosNuevos?: PrecioNuevo[];
}): Promise<ResultadoNC & { porcentaje?: number; importeOriginal?: number }> {
  const numeroFactura = String(args.numeroFactura || '').trim();
  const motivo = String(args.motivo || '').trim();
  // El motivo es obligatorio. Una NC sin explicación es plata que salió y que en tres meses
  // nadie va a poder justificar ante el cliente ni ante el contador.
  if (!motivo) return { ok: false, error: 'Escribí por qué se emite la nota de crédito.' };

  const base = await lineasDeFactura(numeroFactura, args.idControl);
  if (!base.ok || !base.cliente) return { ok: false, error: base.error || 'No se pudo leer la factura.' };

  // ── Dos formas de llegar a las líneas de la NC ────────────────────────────────────
  //
  // Por importe: se acordó un descuento sobre el total y se reparte entre todos los
  // renglones. Por precio: bajó lo que vale un artículo y la NC lleva solo ese, por la
  // diferencia. De acá para abajo es todo igual, porque de acá para abajo lo que hay ya es
  // un comprobante y se arma, se registra y se avisa de una sola manera.
  const porPrecio = !!args.preciosNuevos?.length;
  let rep: ResultadoCredito;
  if (porPrecio) {
    // Los precios nuevos llegan SIN IVA, como se escriben en pantalla. El factor es el
    // mismo que usa la previa; si acá fuera otro, se mostraría una cosa y se emitiría otra.
    rep = lineasPorPrecio(base.lineas, args.preciosNuevos || [], base.esA ? IVA_FACTURA_A : 1);
  } else {
    const aCreditar = args.importeACreditar !== undefined
      ? Math.round((Number(args.importeACreditar) || 0) * 100) / 100
      : Math.round(((base.total) - (Number(args.importeFinal) || 0)) * 100) / 100;

    if (aCreditar <= 0) {
      return {
        ok: false,
        error: `El importe nuevo tiene que ser MENOR que el de la factura ($${Math.round(base.total).toLocaleString('es-AR')}). `
          + 'Una nota de crédito solo puede bajar lo que se cobra; si hay que cobrar más, va otra factura.',
      };
    }
    rep = lineasParaCredito(base.lineas, aCreditar);
  }
  if (!rep.ok) return { ok: false, error: rep.error };

  const items: { codigo: string; cantidad: number; precio: number; descripcion?: string }[] = [];
  for (const l of rep.lineas) {
    const codigo = (PRODUCTO_XUBIO as any)[l.key];
    if (!codigo) return { ok: false, error: `El artículo ${l.key} no tiene producto equivalente en Xubio.` };
    // Se juntan las líneas del mismo artículo al mismo precio: una NC con el mismo producto
    // repetido cinco veces por sucursal es ilegible al lado de su factura.
    const precio = Math.round((l.precio / factorIva(numeroFactura)) * 100) / 100;
    const ya = items.find((x) => x.codigo === codigo && x.precio === precio);
    if (ya) ya.cantidad += l.cantidad;
    else items.push({ codigo, cantidad: l.cantidad, precio, descripcion: l.sucursal || '' });
  }

  const clientesXubio = await getClientesXubio().catch(() => []);
  const clienteId = matchClienteXubio(String(base.cliente.nombre_xubio || base.cliente.nombre_display), clientesXubio);
  if (!clienteId) return { ok: false, error: `No se encontró "${base.cliente.nombre_xubio}" en los clientes de Xubio.` };

  const hoy = fechaArgentinaHoy();
  const r = await emitirNotaCredito({ clienteId, esA: !!base.esA, fecha: hoy, items, facturaOriginal: numeroFactura, usuario: args.usuario });
  if (!r.ok) return { ok: false, error: r.error || 'Xubio rechazó la nota de crédito.' };

  // ── La nota de crédito tampoco está terminada hasta que llegó al cliente ──────────
  //
  // Pedido de Marcos (30-nov-2026): CAE y mail en el MOMENTO en que se confecciona, igual
  // que las facturas. Antes la NC salía a Xubio y el envío lo terminaba haciendo la red de
  // seguridad de la mañana siguiente —sin querer: barre por letra A y las NC también son A—,
  // así que al cliente le llegaba un día tarde y anotada como si fuera una factura.
  //
  // Si esto falla la NC igual existe y la deuda ya bajó: queda anotado y no se corta nada.
  const completado = await completarComprobante({
    transaccionid: r.transaccionid, numero: r.numeroDocumento || '', esA: !!base.esA, cae: r.cae,
    cliente: base.cliente, etiqueta: 'nota de crédito',
  });

  await asegurarHoja(HOJA_NOTAS, HEADERS_NOTAS);
  // La hoja ya existía cuando se agregó esta columna, y `asegurarHoja` no toca una hoja que
  // ya está: sin esto `appendRowObj` descarta el dato en silencio —mapea contra el header
  // que hay— y la red de seguridad volvería a mandarle la nota al cliente mañana.
  // `importe` pasó a guardarse CON IVA (ver abajo) y `importe_neto` es lo que la app
  // calculó. Las dos columnas se aseguran por lo mismo: la hoja ya existía.
  await asegurarColumnas(HOJA_NOTAS, ['mail_enviado', 'importe_neto']).catch(() => null);
  await appendRowObj(HOJA_NOTAS, {
    numero_nc: r.numeroDocumento || '',
    numero_factura: numeroFactura,
    id_control: String(base.cliente.id_control),
    cliente: String(base.cliente.nombre_display || base.cliente.nombre_xubio || ''),
    fecha: hoy,
    // Con IVA, que es lo que el cliente descuenta. Ver notaCredito.ts.
    importe: r.importeTotal || Math.round(rep.importe),
    importe_neto: Math.round(rep.importe / factorIva(numeroFactura)),
    cae: completado.cae || '',
    mail_enviado: completado.mailEnviado,
    transaccionid: r.transaccionid || '',
    detalle: `${porPrecio ? 'precio corregido' : `${rep.porcentaje}% de la factura`} — ${motivo}`,
    usuario: args.usuario,
    fecha_carga: new Date().toISOString(),
    estado: 'emitida',
  });

  // Igual que las otras dos NC: si había un ajuste a mano sobre esta factura se revierte.
  // Con la NC emitida la deuda ya bajó en Xubio, y dejar el ajuste la bajaría dos veces.
  const ajustes = await readSheet<AjusteFactura>(HOJA_AJUSTES).catch(() => []);
  const tiene = ajustes.some((a) => claveComprobante(a.numero) === claveComprobante(numeroFactura) && String(a.estado) !== 'revertido');
  if (tiene) {
    await updateRow(HOJA_AJUSTES, 'numero', numeroFactura, {
      estado: 'revertido',
      motivo: `Reemplazado por la nota de crédito ${r.numeroDocumento || ''} (por importe: ${motivo})`,
      usuario: args.usuario,
    }).catch(() => false);
  }

  await avisarNotaCredito({
    numeroNC: String(r.numeroDocumento || ''),
    numeroFactura,
    cliente: String(base.cliente.nombre_display || base.cliente.nombre_xubio || ''),
    importe: Math.round(rep.importe),
    detalle: porPrecio ? 'Precio corregido de algunos artículos' : `${rep.porcentaje}% de la factura`,
    automatica: false,
    sinAsociar: r.sinAsociar,
    motivo,
    mailEnviado: completado.mailEnviado,
    problemas: completado.problemas, omitido: completado.omitido,
  });

  return {
    ok: true,
    numeroNC: r.numeroDocumento,
    cae: completado.cae,
    mailEnviado: completado.mailEnviado,
    problemas: completado.problemas, omitido: completado.omitido,
    importe: Math.round(rep.importe),
    porcentaje: rep.porcentaje,
    importeOriginal: Math.round(base.total),
  };
}
