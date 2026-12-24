import { appendRowObj, asegurarHoja, asegurarColumnas, readSheet, updateRow, batchUpdateRows } from './sheets';
import { emitirNotaCredito, getClientesXubio, matchClienteXubio } from './xubio';
import { IVA_FACTURA_A } from './estadisticasVentas';
import { precioFacturado, preciosDeFactura } from './preciosDeFactura';
import { completarComprobante } from './completarComprobante';
import { PRODUCTO_XUBIO } from './articulos';
import { claveComprobante } from './comprobantes';
import { HOJA_AJUSTES, type AjusteFactura } from './ajusteFactura';
import { fechaArgentinaHoy } from './ocupacion';
import type { VentaDia, ClienteVenta } from './types';

// ── Notas de crédito emitidas desde la app ────────────────────────────────────────────
//
// Hay dos formas de corregir una factura ya emitida y son excluyentes:
//
//   · NOTA DE CRÉDITO — se emite el comprobante en Xubio. Es la corrección formal: el cliente
//     recibe la NC, AFIP la ve, y la deuda baja de los dos lados.
//   · CORREGIR SIN XUBIO — se anota un ajuste y solo cambia lo que la app reclama (ver
//     ajusteFactura.ts). La factura sigue diciendo lo que dice.
//
// Que sean excluyentes no es un detalle de la interfaz: si se hicieran las dos sobre la misma
// factura, la deuda bajaría DOS VECES —una por la NC que entra a Xubio, otra por el ajuste que
// la app aplica encima— y el cliente quedaría figurando como que debe de menos. Ese error es
// silencioso y aparece meses después, cuando ya nadie se acuerda. Por eso emitir la NC anula
// el ajuste de esa factura, acá adentro y no en la pantalla.

export const HOJA_NOTAS = 'NotasCredito';
export const HEADERS_NOTAS = [
  'numero_nc', 'numero_factura', 'id_control', 'cliente', 'fecha', 'importe', 'importe_neto',
  'cae', 'mail_enviado', 'transaccionid', 'detalle', 'usuario', 'fecha_carga', 'estado',
  'origen',
];

export interface NotaCreditoRegistrada {
  numero_nc: string;
  numero_factura: string;
  id_control: string;
  cliente: string;
  fecha: string;
  // Lo que la nota acredita, CON IVA: es lo que el cliente descuenta.
  importe: number | string;
  // Lo que calculó la app (cantidad × precio, neto). Queda para poder explicar el
  // número; lo que se resta de la factura es `importe`.
  importe_neto?: number | string;
  cae: string;
  mail_enviado: string;
  transaccionid: number | string;
  detalle: string;
  usuario: string;
  fecha_carga: string;
  estado: string;
  // ── Por qué se emitió, no solo qué lleva ──────────────────────────────────────────
  //
  // `detalle` dice QUÉ se acredita ("12 KG Lechuga Crespa"). No dice por qué salió, y esa
  // es la primera pregunta cuando uno ve una nota de crédito a la mañana: ¿la pidió
  // alguien, la generó el repartidor al confirmar que dejó de menos, la hizo el asistente?
  // Son cinco caminos distintos y hasta acá todos se veían igual. (Marcos, 13-dic-2026:
  // "quiero que todos los días me envíes reportes de cualquier NC hecha y por qué se hizo".)
  //
  // Las filas viejas no lo tienen y no se inventa: ahí el reporte dice que no quedó
  // registrado, que es la respuesta honesta.
  origen?: string;
}

// Los cinco caminos por los que puede salir una nota de crédito, dichos como los leería
// Marcos en el mail. Viven acá y no en cada llamador para que dos lugares no escriban dos
// nombres distintos de lo mismo.
export const ORIGEN_NC = {
  reparto: 'El repartidor confirmó que dejó menos de lo facturado',
  correccionVenta: 'Se corrigió la venta en la app después de facturada',
  manual: 'Hecha a mano desde el historial de facturación',
  asistente: 'Pedida por el asistente (Telegram / Preguntar)',
  barrido: 'Emitida fuera de la app — la encontró el barrido de CAE',
} as const;

export interface LineaNC {
  id_venta: string;
  key: string;      // clave de artículo (rucula, lechuga_crespa, …)
  cantidad: number; // cuánto se acredita
}

const num = (v: any) => { const n = Number(v); return isNaN(n) ? 0 : n; };

export async function leerNotas(): Promise<NotaCreditoRegistrada[]> {
  return readSheet<NotaCreditoRegistrada>(HOJA_NOTAS).catch(() => []);
}

// Las facturas que ya tienen una NC emitida desde la app, por clave de comprobante. Sirve
// para no ofrecer dos veces lo mismo y para mostrarlo en el historial.
export function facturasConNota(filas: NotaCreditoRegistrada[]): Map<string, NotaCreditoRegistrada> {
  const m = new Map<string, NotaCreditoRegistrada>();
  for (const f of filas || []) {
    if (String(f.estado) === 'anulada') continue;
    const k = claveComprobante(f.numero_factura);
    if (k && !m.has(k)) m.set(k, f);
  }
  return m;
}

export interface ResultadoNC {
  ok: boolean;
  numeroNC?: string;
  cae?: string;
  importe?: number;
  error?: string;
  // La NC se emitió pero no se pudo asociar a la factura original en Xubio. No es un error
  // —el comprobante existe y la deuda bajó— pero ARCA no la deja presentar así: hay que
  // entrar a la nota en Xubio y elegir la factura a mano.
  sinAsociar?: boolean;
  // A qué dirección se le mandó la nota al cliente, y qué no se pudo hacer.
  mailEnviado?: string;
  problemas?: string[];
  // Por que no se saco el CAE ni se envio, cuando no fue una falla: un comprobante B no
  // lleva ninguna de las dos cosas. Ver lib/completarComprobante.ts.
  omitido?: string;
}

export async function emitirNCDeFactura(args: {
  numeroFactura: string;
  lineas: LineaNC[];
  usuario: string;
  // Por qué sale esta nota. Ver ORIGEN_NC.
  origen?: string;
}): Promise<ResultadoNC> {
  const numeroFactura = String(args.numeroFactura || '').trim();
  if (!numeroFactura) return { ok: false, error: 'Falta el número de factura.' };
  const lineas = (args.lineas || []).filter((l) => num(l.cantidad) > 0);
  if (!lineas.length) return { ok: false, error: 'No hay ninguna cantidad para acreditar.' };

  const [ventas, precios, clientes] = await Promise.all([
    readSheet<VentaDia>('Ventas'),
    preciosDeFactura(numeroFactura, 365),
    readSheet<ClienteVenta>('Clientes').catch(() => [] as ClienteVenta[]),
  ]);

  // Las filas de venta que la NC toca, y la validación de que lo que se quiere acreditar
  // existe: no se puede acreditar más de lo que se facturó.
  const porVenta = new Map<string, VentaDia>();
  for (const l of lineas) {
    const v = ventas.find((x) => String(x.id_venta) === String(l.id_venta));
    if (!v) return { ok: false, error: `No se encontró la venta ${l.id_venta}.` };
    if (claveComprobante(v.exportado) !== claveComprobante(numeroFactura)) {
      return { ok: false, error: `La venta ${l.id_venta} no pertenece a la factura ${numeroFactura}.` };
    }
    const actual = num((v as any)[l.key]);
    if (num(l.cantidad) > actual + 0.0001) {
      return { ok: false, error: `No se puede acreditar ${l.cantidad} de ${l.key}: la factura tiene ${actual}.` };
    }
    porVenta.set(String(v.id_venta), v);
  }

  const primera = porVenta.values().next().value as VentaDia | undefined;
  if (!primera) return { ok: false, error: 'No se encontraron las ventas de esa factura.' };

  // ── Todas las líneas tienen que ser del MISMO cliente ─────────────────────
  //
  // El cliente de la NC salía de la PRIMERA línea y nadie miraba el resto. Si en la hoja
  // hay ventas de dos clientes con el mismo número en `exportado` —pasó el 30-nov-2026,
  // ver lib/ncComercial.ts— la nota sale a nombre de uno acreditando ventas de otro.
  const idsDeLasLineas = [...new Set([...porVenta.values()].map((v) => String(v.id_control)))];
  if (idsDeLasLineas.length > 1) {
    return {
      ok: false,
      error: `Las líneas elegidas son de MÁS DE UN CLIENTE (códigos ${idsDeLasLineas.join(', ')}). `
        + 'No se emite nada: la nota de crédito saldría a nombre de uno acreditando ventas de otro.',
    };
  }

  const cli = clientes.find((c) => String(c.id_control) === String(primera.id_control));
  if (!cli) return { ok: false, error: 'No se encontró el cliente de esa factura.' };

  // El punto de venta sale de la letra de la factura original: una NC de una factura A tiene
  // que salir por el PV electrónico, y una de una B por el otro. Deducirlo de la ficha del
  // cliente sería arriesgar que la NC salga con otra letra que la factura que corrige.
  const esA = /^A/i.test(numeroFactura.trim());

  // Las líneas de la NC, valorizadas con el MISMO precio que la factura, leído de la factura.
  //
  // Hasta el 24-dic-2026 salía de la lista de precios de hoy y con el IVA ya sumado, y Xubio
  // se lo volvía a sumar: la NC 77 de Select Food acreditó a $8.398 lo facturado a $6.900. Sin
  // el precio de la factura no se emite: un comprobante fiscal mal valorizado no se deshace.
  const items: { codigo: string; cantidad: number; precio: number; descripcion?: string }[] = [];
  let importe = 0;
  for (const l of lineas) {
    const v = porVenta.get(String(l.id_venta))!;
    const codigo = (PRODUCTO_XUBIO as any)[l.key];
    if (!codigo) return { ok: false, error: `El artículo ${l.key} no tiene producto equivalente en Xubio.` };
    const precio = precioFacturado(precios, l.key, v.sucursal);
    if (!(precio > 0)) return { ok: false, error: `No se pudo leer a qué precio se facturó ${l.key} en ${numeroFactura}, así que no se emite nada. ${precios.error || ''}`.trim() };
    const cant = num(l.cantidad);
    const ya = items.find((x) => x.codigo === codigo && x.precio === precio);
    if (ya) ya.cantidad += cant;
    else items.push({ codigo, cantidad: cant, precio, descripcion: v.sucursal ? String(v.sucursal) : '' });
    importe += cant * precio;
  }

  const clientesXubio = await getClientesXubio().catch(() => []);
  const clienteId = matchClienteXubio(String(cli.nombre_xubio || cli.nombre_display), clientesXubio);
  if (!clienteId) return { ok: false, error: `No se encontró "${cli.nombre_xubio}" en los clientes de Xubio.` };

  const hoy = fechaArgentinaHoy();
  const r = await emitirNotaCredito({ clienteId, esA, fecha: hoy, items, facturaOriginal: numeroFactura, usuario: args.usuario });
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
    transaccionid: r.transaccionid, numero: r.numeroDocumento || '', esA: esA, cae: r.cae,
    cliente: cli, etiqueta: 'nota de crédito',
  });

  // ── Recién con la NC emitida se toca lo nuestro ────────────────────────────────────
  //
  // En este orden a propósito, el mismo que usa el registro de cobros: si Xubio falla, no
  // queda una venta corregida contra una NC que no existe. Si falla lo de abajo, la NC está
  // emitida y se ve en Xubio, que es muchísimo menos malo que al revés.
  const updates: { keyValue: string; updates: Record<string, any> }[] = [];
  for (const [idVenta, v] of porVenta) {
    const cambios: Record<string, any> = {};
    for (const l of lineas.filter((x) => String(x.id_venta) === idVenta)) {
      cambios[l.key] = Math.max(0, num((v as any)[l.key]) - num(l.cantidad));
    }
    updates.push({ keyValue: idVenta, updates: cambios });
  }
  if (updates.length) await batchUpdateRows('Ventas', 'id_venta', updates);

  await asegurarHoja(HOJA_NOTAS, HEADERS_NOTAS);
  // La hoja ya existía cuando se agregó esta columna, y `asegurarHoja` no toca una hoja que
  // ya está: sin esto `appendRowObj` descarta el dato en silencio —mapea contra el header
  // que hay— y la red de seguridad volvería a mandarle la nota al cliente mañana.
  // `importe` pasó a guardarse CON IVA (ver abajo) y `importe_neto` es lo que la app
  // calculó. Las dos columnas se aseguran por lo mismo: la hoja ya existía.
  await asegurarColumnas(HOJA_NOTAS, ['mail_enviado', 'importe_neto']).catch(() => null);
  // ── Cuánto acredita, con IVA ──────────────────────────────────────────────────────
  //
  // `importe` es la suma de cantidad × precio, y el precio de un cliente A es NETO: el IVA
  // lo agrega Xubio al emitir. Guardar ese número y después restarlo de una factura —que
  // viene de Xubio, con IVA— dejaba toda factura corregida con un saldo falso del 10,5% de
  // la nota. Lo vimos entero en La Reina el 7-dic-2026: la nota figuraba $77.350, en Xubio
  // era $85.471,75, y la orden de pago del cliente descontaba los $85.471.
  //
  // Se guarda lo que Xubio dice que vale la nota. Si no lo devolvió se le suma el IVA acá
  // (pasó con la NC 87, 24-dic-2026: quedó anotada por el neto), y el total igual se corrige al día siguiente cuando la nota
  // entra a la foto de Xubio (ver totalesDeNotasEnXubio en correccionesFactura.ts).
  const acreditado = r.importeTotal || Math.round(importe * (esA ? IVA_FACTURA_A : 1));
  await appendRowObj(HOJA_NOTAS, {
    numero_nc: r.numeroDocumento || '',
    numero_factura: numeroFactura,
    id_control: String(cli.id_control),
    cliente: String(cli.nombre_display || cli.nombre_xubio || ''),
    fecha: hoy,
    importe: acreditado,
    importe_neto: Math.round(importe),
    cae: completado.cae || '',
    mail_enviado: completado.mailEnviado,
    transaccionid: r.transaccionid || '',
    detalle: items.map((i) => `${i.cantidad} ${i.codigo}`).join(' · '),
    usuario: args.usuario,
    fecha_carga: new Date().toISOString(),
    estado: 'emitida',
    origen: args.origen || '',
  });

  // Y se anula el ajuste de esa factura, si lo había. Las dos correcciones son excluyentes:
  // con la NC emitida, la deuda ya bajó en Xubio, y dejar el ajuste la bajaría de nuevo.
  const ajustes = await readSheet<AjusteFactura>(HOJA_AJUSTES).catch(() => []);
  const tiene = ajustes.some((a) => claveComprobante(a.numero) === claveComprobante(numeroFactura) && String(a.estado) !== 'revertido');
  if (tiene) {
    await updateRow(HOJA_AJUSTES, 'numero', numeroFactura, {
      estado: 'revertido',
      motivo: `Reemplazado por la nota de crédito ${r.numeroDocumento || ''}`,
      usuario: args.usuario,
    }).catch(() => false);
  }

  await avisarNotaCredito({
    numeroNC: String(r.numeroDocumento || ''),
    numeroFactura,
    cliente: String(cli.nombre_display || cli.nombre_xubio || ''),
    importe: acreditado,
    detalle: items.map((i) => `${i.cantidad} ${i.codigo}`).join(' · '),
    automatica: false,
    sinAsociar: r.sinAsociar,
    mailEnviado: completado.mailEnviado,
    problemas: completado.problemas, omitido: completado.omitido,
  });

  return { ok: true, numeroNC: r.numeroDocumento, cae: completado.cae, importe: acreditado, sinAsociar: r.sinAsociar, mailEnviado: completado.mailEnviado, problemas: completado.problemas, omitido: completado.omitido };
}

// ── La nota de crédito que sale sola al corregir una factura ─────────────────────────
//
// Decisión de Marcos: cuando se corrige una venta ya facturada, la nota de crédito se
// emite en Xubio en el acto. Antes solo se anotaba un ajuste —la app cobraba el importe
// corregido y el comprobante seguía diciendo el original— y eso dejaba una diferencia
// abierta que había que acordarse de cerrar a mano. En el primer control fueron 12
// facturas y $1.326.755.
//
// Por qué esto NO puede ser `emitirNCDeFactura`: esa función recibe las cantidades a
// acreditar y DESPUÉS se las resta a las ventas. Acá la venta ya se corrigió —ese fue el
// disparador— así que restarlas otra vez descontaría el doble. Lo que se recibe acá es lo
// que ya se dio de baja, y las filas de Ventas no se tocan.
//
// Lo que esta función no hace, a propósito: si la corrección AUMENTÓ el importe, no emite
// nada. Una nota de crédito no puede cobrar de más; eso necesita otro comprobante y es una
// decisión que no se toma sola. El ajuste queda anotado y sale en el aviso diario.
export async function emitirNCPorCorreccion(args: {
  numeroFactura: string;
  // Lo que se dio de baja de la factura, por venta y artículo. Positivo = se acredita.
  bajas: LineaNC[];
  usuario: string;
  // Por qué sale esta nota. Ver ORIGEN_NC.
  origen?: string;
}): Promise<ResultadoNC> {
  const numeroFactura = String(args.numeroFactura || '').trim();
  if (!numeroFactura) return { ok: false, error: 'Falta el número de factura.' };
  const bajas = (args.bajas || []).filter((l) => num(l.cantidad) > 0);
  if (!bajas.length) return { ok: false, error: 'No hay nada que acreditar.' };

  const [ventas, precios, clientes] = await Promise.all([
    readSheet<VentaDia>('Ventas'),
    preciosDeFactura(numeroFactura, 365),
    readSheet<ClienteVenta>('Clientes').catch(() => [] as ClienteVenta[]),
  ]);

  // La venta tiene que seguir siendo de esta factura. Si no, se estaría acreditando contra
  // un comprobante que no es, y eso en AFIP no se deshace.
  const porVenta = new Map<string, VentaDia>();
  for (const l of bajas) {
    const v = ventas.find((x) => String(x.id_venta) === String(l.id_venta));
    if (!v) return { ok: false, error: `No se encontró la venta ${l.id_venta}.` };
    if (claveComprobante(v.exportado) !== claveComprobante(numeroFactura)) {
      return { ok: false, error: `La venta ${l.id_venta} no pertenece a la factura ${numeroFactura}.` };
    }
    porVenta.set(String(v.id_venta), v);
  }

  const primera = porVenta.values().next().value as VentaDia | undefined;
  if (!primera) return { ok: false, error: 'No se encontraron las ventas de esa factura.' };

  // ── Todas las líneas tienen que ser del MISMO cliente ─────────────────────
  //
  // El cliente de la NC salía de la PRIMERA línea y nadie miraba el resto. Si en la hoja
  // hay ventas de dos clientes con el mismo número en `exportado` —pasó el 30-nov-2026,
  // ver lib/ncComercial.ts— la nota sale a nombre de uno acreditando ventas de otro.
  const idsDeLasLineas = [...new Set([...porVenta.values()].map((v) => String(v.id_control)))];
  if (idsDeLasLineas.length > 1) {
    return {
      ok: false,
      error: `Las líneas elegidas son de MÁS DE UN CLIENTE (códigos ${idsDeLasLineas.join(', ')}). `
        + 'No se emite nada: la nota de crédito saldría a nombre de uno acreditando ventas de otro.',
    };
  }

  const cli = clientes.find((c) => String(c.id_control) === String(primera.id_control));
  if (!cli) return { ok: false, error: 'No se encontró el cliente de esa factura.' };

  // El punto de venta sale de la letra de la factura original, igual que en la NC manual.
  const esA = /^A/i.test(numeroFactura.trim());

  const items: { codigo: string; cantidad: number; precio: number; descripcion?: string }[] = [];
  let importe = 0;
  for (const l of bajas) {
    const v = porVenta.get(String(l.id_venta))!;
    const codigo = (PRODUCTO_XUBIO as any)[l.key];
    if (!codigo) return { ok: false, error: `El artículo ${l.key} no tiene producto equivalente en Xubio.` };
    const precio = precioFacturado(precios, l.key, v.sucursal);
    if (!(precio > 0)) return { ok: false, error: `No se pudo leer a qué precio se facturó ${l.key} en ${numeroFactura}, así que no se emite nada. ${precios.error || ''}`.trim() };
    const cant = num(l.cantidad);
    const ya = items.find((x) => x.codigo === codigo && x.precio === precio);
    if (ya) ya.cantidad += cant;
    else items.push({ codigo, cantidad: cant, precio, descripcion: v.sucursal ? String(v.sucursal) : '' });
    importe += cant * precio;
  }

  const clientesXubio = await getClientesXubio().catch(() => []);
  const clienteId = matchClienteXubio(String(cli.nombre_xubio || cli.nombre_display), clientesXubio);
  if (!clienteId) return { ok: false, error: `No se encontró "${cli.nombre_xubio}" en los clientes de Xubio.` };

  const hoy = fechaArgentinaHoy();
  const r = await emitirNotaCredito({ clienteId, esA, fecha: hoy, items, facturaOriginal: numeroFactura, usuario: args.usuario });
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
    transaccionid: r.transaccionid, numero: r.numeroDocumento || '', esA: esA, cae: r.cae,
    cliente: cli, etiqueta: 'nota de crédito',
  });

  // Las filas de Ventas NO se tocan: ya están corregidas, ese fue el disparador.
  await asegurarHoja(HOJA_NOTAS, HEADERS_NOTAS);
  // La hoja ya existía cuando se agregó esta columna, y `asegurarHoja` no toca una hoja que
  // ya está: sin esto `appendRowObj` descarta el dato en silencio —mapea contra el header
  // que hay— y la red de seguridad volvería a mandarle la nota al cliente mañana.
  // `importe` pasó a guardarse CON IVA (ver abajo) y `importe_neto` es lo que la app
  // calculó. Las dos columnas se aseguran por lo mismo: la hoja ya existía.
  await asegurarColumnas(HOJA_NOTAS, ['mail_enviado', 'importe_neto']).catch(() => null);
  // ── Cuánto acredita, con IVA ──────────────────────────────────────────────────────
  //
  // `importe` es la suma de cantidad × precio, y el precio de un cliente A es NETO: el IVA
  // lo agrega Xubio al emitir. Guardar ese número y después restarlo de una factura —que
  // viene de Xubio, con IVA— dejaba toda factura corregida con un saldo falso del 10,5% de
  // la nota. Lo vimos entero en La Reina el 7-dic-2026: la nota figuraba $77.350, en Xubio
  // era $85.471,75, y la orden de pago del cliente descontaba los $85.471.
  //
  // Se guarda lo que Xubio dice que vale la nota. Si no lo devolvió se le suma el IVA acá
  // (pasó con la NC 87, 24-dic-2026: quedó anotada por el neto), y el total igual se corrige al día siguiente cuando la nota
  // entra a la foto de Xubio (ver totalesDeNotasEnXubio en correccionesFactura.ts).
  const acreditado = r.importeTotal || Math.round(importe * (esA ? IVA_FACTURA_A : 1));
  await appendRowObj(HOJA_NOTAS, {
    numero_nc: r.numeroDocumento || '',
    numero_factura: numeroFactura,
    id_control: String(cli.id_control),
    cliente: String(cli.nombre_display || cli.nombre_xubio || ''),
    fecha: hoy,
    importe: acreditado,
    importe_neto: Math.round(importe),
    cae: completado.cae || '',
    mail_enviado: completado.mailEnviado,
    transaccionid: r.transaccionid || '',
    detalle: items.map((i) => `${i.cantidad} ${i.codigo}`).join(' · '),
    usuario: args.usuario,
    fecha_carga: new Date().toISOString(),
    estado: 'emitida',
    origen: args.origen || '',
  });

  // El ajuste de esa factura se anula: con la NC emitida la deuda ya bajó en Xubio, y
  // dejarlo la bajaría de nuevo. Es la misma regla que en la NC manual.
  const ajustes = await readSheet<AjusteFactura>(HOJA_AJUSTES).catch(() => []);
  const tiene = ajustes.some((a) => claveComprobante(a.numero) === claveComprobante(numeroFactura) && String(a.estado) !== 'revertido');
  if (tiene) {
    await updateRow(HOJA_AJUSTES, 'numero', numeroFactura, {
      estado: 'revertido',
      motivo: `Reemplazado por la nota de crédito ${r.numeroDocumento || ''} (automática al corregir la venta)`,
      usuario: args.usuario,
    }).catch(() => false);
  }

  await avisarNotaCredito({
    numeroNC: String(r.numeroDocumento || ''),
    numeroFactura,
    cliente: String(cli.nombre_display || cli.nombre_xubio || ''),
    importe: acreditado,
    detalle: items.map((i) => `${i.cantidad} ${i.codigo}`).join(' · '),
    automatica: true,
    sinAsociar: r.sinAsociar,
    mailEnviado: completado.mailEnviado,
    problemas: completado.problemas, omitido: completado.omitido,
    motivo: 'Se corrigieron las cantidades de la venta después de facturar',
  });

  return { ok: true, numeroNC: r.numeroDocumento, cae: completado.cae, importe: acreditado, mailEnviado: completado.mailEnviado, problemas: completado.problemas, omitido: completado.omitido };
}

// ── El mail de la nota de crédito ────────────────────────────────────────────────────
//
// Pedido de Marcos: avisar cuando se emite una NC, en el momento y no en el resumen del
// día siguiente. Una nota de crédito baja plata facturada y ahora puede salir sola al
// corregir una venta — enterarse al otro día es enterarse tarde.
//
// No tira error hacia afuera ni bloquea: la NC ya está emitida en AFIP cuando esto corre.
// Si el mail falla, lo peor que pasa es que la NC aparezca recién en el resumen diario;
// romper la operación por no poder avisar sería mucho peor.
export async function avisarNotaCredito(d: {
  numeroNC: string;
  numeroFactura: string;
  cliente: string;
  importe: number;
  detalle: string;
  automatica: boolean;
  motivo?: string;
  // La NC salió pero sin la asociación formal a la factura. ARCA no la deja presentar así:
  // hay que vincularla a mano en Xubio. Es lo único de este mail que pide una acción.
  sinAsociar?: boolean;
  // Si se le mandó al cliente en el acto, y a dónde. Y lo que no se pudo hacer: una NC
  // sin CAE o que no salió por mail hay que terminarla a mano, y eso se tiene que ver
  // en el mismo mail que avisa que la NC existe.
  mailEnviado?: string;
  problemas?: string[];
  // Por que no se saco el CAE ni se envio, cuando no fue una falla: un comprobante B no
  // lleva ninguna de las dos cosas. Ver lib/completarComprobante.ts.
  omitido?: string;
}): Promise<void> {
  try {
    if (!process.env.RESEND_API_KEY) return;
    const { destinatariosDe } = await import('./avisosConfig');
    const config = await readSheet<{ clave: string; valor: any }>('Configuracion').catch(() => []);
    const destinatarios = destinatariosDe('email_alertas_plata', config);
    if (!destinatarios.length) return;

    const plata = '$' + Math.round(d.importe || 0).toLocaleString('es-AR');
    const html = `
      <div style="font-family:system-ui,Arial,sans-serif;color:#111;max-width:620px;line-height:1.6">
        <h2 style="margin:0 0 4px;font-size:18px;color:#166534">Nota de crédito emitida</h2>
        <p style="margin:0 0 14px;font-size:12.5px;color:#6b7280">
          ${d.automatica
            ? 'Salió sola al corregir una venta ya facturada: la factura quedó corregida en Xubio también.'
            : 'Emitida a mano desde el historial de facturación.'}
        </p>
        ${d.sinAsociar ? `<div style="background:#fffbeb;border:1px solid #fde68a;border-left:4px solid #d97706;border-radius:6px;padding:10px 12px;margin:0 0 14px">
          <p style="margin:0;font-size:13px;color:#92400e;font-weight:700">Hay que vincularla a mano en Xubio</p>
          <p style="margin:4px 0 0;font-size:12.5px;color:#92400e">
            La nota quedó emitida pero sin el comprobante asociado: no se encontró la factura
            ${d.numeroFactura} entre las que Xubio ofrece para asociar. ARCA no deja presentar una
            nota de crédito sin eso — entrá a la nota en Xubio y elegí la factura.
          </p>
        </div>` : ''}
        <table style="border-collapse:collapse;font-size:13px">
          <tr><td style="padding:3px 12px 3px 0;color:#6b7280">Nota de crédito</td><td style="padding:3px 0;font-family:ui-monospace,monospace"><strong>${d.numeroNC || '(sin número)'}</strong></td></tr>
          <tr><td style="padding:3px 12px 3px 0;color:#6b7280">Sobre la factura</td><td style="padding:3px 0;font-family:ui-monospace,monospace">${d.numeroFactura}</td></tr>
          <tr><td style="padding:3px 12px 3px 0;color:#6b7280">Cliente</td><td style="padding:3px 0">${d.cliente}</td></tr>
          <tr><td style="padding:3px 12px 3px 0;color:#6b7280">Importe</td><td style="padding:3px 0;font-weight:700;font-size:15px">${plata}</td></tr>
          ${d.detalle ? `<tr><td style="padding:3px 12px 3px 0;color:#6b7280;vertical-align:top">Qué se acreditó</td><td style="padding:3px 0">${d.detalle}</td></tr>` : ''}
          ${d.motivo ? `<tr><td style="padding:3px 12px 3px 0;color:#6b7280;vertical-align:top">Motivo</td><td style="padding:3px 0">${d.motivo}</td></tr>` : ''}
          <tr><td style="padding:3px 12px 3px 0;color:#6b7280">Al cliente</td><td style="padding:3px 0">${
            d.mailEnviado ? `enviada a ${d.mailEnviado}` : '<span style="color:#b45309">no se envió</span>'
          }</td></tr>
        </table>
        ${(d.problemas || []).length ? `<div style="background:#fef2f2;border:1px solid #fecaca;border-radius:6px;padding:10px 12px;margin:14px 0 0">
          <p style="margin:0 0 4px;font-size:13px;color:#b91c1c;font-weight:700">Quedó algo por hacer</p>
          <ul style="margin:0;padding-left:18px;font-size:12.5px;color:#7f1d1d;line-height:1.6">${(d.problemas || []).map((x) => `<li>${x}</li>`).join('')}</ul>
        </div>` : ''}
        <p style="margin:16px 0 0">
          <a href="https://xavia-self.vercel.app/ventas/historial" style="background:#166534;color:white;text-decoration:none;padding:9px 16px;border-radius:6px;font-weight:700;display:inline-block">
            Ver el historial de facturación
          </a>
        </p>
      </div>`;

    await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'Xavia App <ventas@xavia.com.ar>',
        to: destinatarios,
        subject: `Nota de crédito ${d.numeroNC || ''} — ${d.cliente} — ${plata}`,
        html,
      }),
    });
  } catch (e) {
    console.error('[notaCredito] no se pudo avisar la NC:', e);
  }
}
