import { readSheet, batchUpdateRows, filaDe } from './sheets';
import { letraYPuntoDeVenta } from './controlLetra';
import { registrarEmitidas } from './caePendientes';
import { completarComprobante } from './completarComprobante';
import { direccionesDeMail } from './direccionesMail';
import { remitoDeVentas } from './remitos';
import { enviarRemitoPorMail, catalogoRemito } from './remitoEnviar';
import { nombreClienteVisible } from './clientes';
import { idsRepetidos, revisarIdentidad } from './identidadCliente';
import type { ClienteVenta, PrecioVenta, VentaDia } from './types';
import { getClientesXubio, matchClienteXubio, emitirFactura, ultimaFechaPorLetra, PRODUCTO_CODIGO, getComprobantes } from './xubio';
import { facturaYaEmitida, mensajeDuplicado } from './facturaDuplicada';
import { tomarTurno, cerrarTurno } from './emisionReserva';

// lechuga_kg queda para no perder ventas por kg cargadas antes del split crespa/roble.
import { PROD_KEYS, LABELS_LARGOS } from './articulos';
import { leerArticulosExtra } from './articulosVenta';

// ── El catálogo completo, leído de la hoja ──────────────────────────────────────────
//
// Los mapas de abajo se arman con ARTICULOS, la lista escrita en el código. Un artículo
// dado de alta desde Admin —el berro hidropónico fue el primero— no estaba en ninguno de
// los dos, así que su renglón NO entraba en la factura: la venta se mandaba a Xubio sin
// esa mercadería, o la factura salía vacía y el envío fallaba entero.
//
// Esto lee los extras en el momento y los agrega. Se devuelven las dos cosas juntas —cómo
// se llama el renglón y con qué código va a Xubio— porque son el mismo dato del mismo
// artículo: separarlos permitiría tener uno sin el otro, que es un renglón que se ve bien
// en el detalle y que Xubio rechaza.
async function catalogoCompleto(): Promise<{ keys: string[]; nombre: Record<string, string>; codigo: Record<string, string> }> {
  const extra = await leerArticulosExtra().catch(() => []);
  const nombre: Record<string, string> = { ...NOMBRE_PROD };
  const codigo: Record<string, string> = { ...PRODUCTO_CODIGO };
  const keys = [...PROD_KEYS];
  for (const a of extra) {
    if (!a.key || keys.includes(a.key)) continue;
    keys.push(a.key);
    nombre[a.key] = a.labelLargo || a.label || a.key;
    // Sin nombre de producto en Xubio no se puede facturar ese renglón. Igual se agrega la
    // clave: el renglón va a fallar contra Xubio con su mensaje, que es mejor que
    // desaparecer en silencio de la factura.
    codigo[a.key] = (a as any).xubio || '';
  }
  return { keys, nombre, codigo };
}

const NOMBRE_PROD: Record<string, string> = {
  // El catálogo primero como red: lo de abajo lo pisa donde haga falta un nombre más
  // específico que el genérico (acá se aclara la unidad, que en una factura importa).
  ...LABELS_LARGOS,
  rucula: 'Rúcula (paquetes)',
  lechuga_crespa: 'Lechuga Crespa',
  hoja_roble: 'Lechuga Hoja de Roble',
  bandeja_rucula: 'Rúcula en bandeja',
  albahaca: 'Albahaca',
  rucula_kg: 'Rúcula (kg)',
  lechuga_kg: 'Lechuga (kg)',
  lechuga_kg_crespa: 'Lechuga Crespa (kg)',
  lechuga_kg_roble: 'Lechuga Hoja de Roble (kg)',
};

function getPrecio(precios: PrecioVenta[], id_control: string, sucursal: string, key: string, clienteSucursales?: string): number {
  let row = precios.find(p => String(p.id_control) === String(id_control) && p.sucursal_obs === sucursal);
  if (!row && clienteSucursales) {
    for (const s of clienteSucursales.split('|').map(s => s.trim()).filter(Boolean)) {
      row = precios.find(p => String(p.id_control) === String(id_control) && p.sucursal_obs === s);
      if (row) break;
    }
  }
  if (!row) row = precios.find(p => String(p.id_control) === String(id_control));
  if (!row) return 0;
  return Number((row as any)[key] || 0);
}

// Manda al cliente (Factura B, sin CAE) el detalle de su compra por mail — no es un
// comprobante fiscal, es simplemente el detalle de lo que se le vendió.
async function enviarDetalleVentaCliente(
  emails: string[], nombreCliente: string, fecha: string,
  detalle: { nombre: string; cantidad: number; precio: number; importe: number }[], total: number
): Promise<boolean> {
  if (!process.env.RESEND_API_KEY) { console.error('[facturacionEmitir] RESEND_API_KEY no configurada, no se envía detalle al cliente'); return false; }
  const fmt = (n: number) => '$' + Math.round(n).toLocaleString('es-AR');
  const rows = detalle.map(d => `
    <tr>
      <td style="padding:6px 10px;border-bottom:1px solid #eee">${d.nombre}</td>
      <td style="padding:6px 10px;border-bottom:1px solid #eee;text-align:right">${d.cantidad.toLocaleString('es-AR')}</td>
      <td style="padding:6px 10px;border-bottom:1px solid #eee;text-align:right">${fmt(d.precio)}</td>
      <td style="padding:6px 10px;border-bottom:1px solid #eee;text-align:right;font-weight:600">${fmt(d.importe)}</td>
    </tr>`).join('');
  const html = `
    <div style="font-family:system-ui,Arial,sans-serif;color:#111;max-width:560px">
      <h2 style="margin:0 0 4px">Detalle de tu compra — ${fecha}</h2>
      <p style="margin:0 0 14px;color:#555">Hola${nombreCliente ? ' ' + nombreCliente : ''}, este es el detalle de tu compra del ${fecha}.</p>
      <table style="border-collapse:collapse;width:100%;font-size:14px">
        <thead><tr style="background:#f5f5f5">
          <th style="padding:6px 10px;text-align:left">Producto</th>
          <th style="padding:6px 10px;text-align:right">Cantidad</th>
          <th style="padding:6px 10px;text-align:right">Precio unit.</th>
          <th style="padding:6px 10px;text-align:right">Importe</th>
        </tr></thead>
        <tbody>${rows}</tbody>
        <tfoot><tr>
          <td colspan="3" style="padding:8px 10px;font-weight:700;border-top:2px solid #ddd">Total</td>
          <td style="padding:8px 10px;text-align:right;font-weight:800;border-top:2px solid #ddd">${fmt(total)}</td>
        </tr></tfoot>
      </table>
      <p style="margin:16px 0 0;color:#555;font-size:13px">Gracias por tu compra.</p>
    </div>`;

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'Xavia <ventas@xavia.com.ar>',
        to: emails,
        subject: `Detalle de tu compra — Xavia — ${fecha}`,
        html,
      }),
    });
    if (!res.ok) { const err = await res.json().catch(() => ({})); console.error(`[facturacionEmitir] Resend rechazó el mail a ${emails.join(', ')}:`, err); }
    return res.ok;
  } catch (e: any) {
    console.error(`[facturacionEmitir] excepción enviando detalle a ${emails.join(', ')}:`, e);
    return false;
  }
}

// ── Informe de lo pendiente, día por día ─────────────────────────────────────────────
//
// Cuando se acumula atraso, la factura sale con fecha de hoy (AFIP no deja ponerle una
// fecha anterior a la del último comprobante emitido). El cliente necesita igual saber de
// qué DÍAS es cada entrega: eso es lo que arma esto, con la fecha original de cada venta.
export interface DiaPendiente {
  fecha: string; // YYYY-MM-DD, la de la venta
  lineas: { nombre: string; sucursal: string; cantidad: number; precio: number; importe: number }[];
  unidades: number;
  total: number;
}

// Pasa a async porque el catálogo de artículos ya no está en el código: vive en la hoja y
// hay que leerlo. Es el precio de que se puedan crear artículos sin un deploy.
export async function detallePendientePorDia(ventas: VentaDia[], precios: PrecioVenta[], cliente: ClienteVenta): Promise<DiaPendiente[]> {
  const cat = await catalogoCompleto();
  const soloFecha = (v: any) => String(v || '').split(/[T ]/)[0];
  const porDia = new Map<string, DiaPendiente>();
  for (const v of ventas) {
    if (v.exportado !== 'PENDIENTE') continue;
    if (String(v.id_control) !== String(cliente.id_control)) continue;
    const fecha = soloFecha(v.fecha);
    if (!porDia.has(fecha)) porDia.set(fecha, { fecha, lineas: [], unidades: 0, total: 0 });
    const dia = porDia.get(fecha)!;
    for (const key of cat.keys) {
      const cantidad = Number((v as any)[key]) || 0;
      if (cantidad <= 0) continue;
      const precio = getPrecio(precios, String(cliente.id_control), v.sucursal, key, cliente.sucursales);
      dia.lineas.push({ nombre: cat.nombre[key] || key, sucursal: v.sucursal || '', cantidad, precio, importe: cantidad * precio });
      dia.unidades += cantidad;
      dia.total += cantidad * precio;
    }
  }
  return [...porDia.values()].filter(d => d.lineas.length).sort((a, b) => a.fecha.localeCompare(b.fecha));
}

// El mismo informe, por mail al cliente.
export async function enviarPendientePorDia(email: string, nombreCliente: string, dias: DiaPendiente[]): Promise<boolean> {
  if (!process.env.RESEND_API_KEY) { console.error('[facturacionEmitir] RESEND_API_KEY no configurada'); return false; }
  const fmt = (n: number) => '$' + Math.round(n).toLocaleString('es-AR');
  const fmtDia = (f: string) => { const [y, m, d] = f.split('-'); return d ? `${d}/${m}/${y}` : f; };
  const total = dias.reduce((a, d) => a + d.total, 0);
  const unidades = dias.reduce((a, d) => a + d.unidades, 0);

  const bloques = dias.map(d => `
    <h3 style="margin:18px 0 6px;font-size:15px;color:#111">${fmtDia(d.fecha)}</h3>
    <table style="border-collapse:collapse;width:100%;font-size:14px">
      <thead><tr style="background:#f5f5f5">
        <th style="padding:5px 9px;text-align:left">Producto</th>
        <th style="padding:5px 9px;text-align:left">Sucursal</th>
        <th style="padding:5px 9px;text-align:right">Cant.</th>
        <th style="padding:5px 9px;text-align:right">Precio</th>
        <th style="padding:5px 9px;text-align:right">Importe</th>
      </tr></thead>
      <tbody>${d.lineas.map(l => `
        <tr>
          <td style="padding:5px 9px;border-bottom:1px solid #eee">${l.nombre}</td>
          <td style="padding:5px 9px;border-bottom:1px solid #eee;color:#666">${l.sucursal}</td>
          <td style="padding:5px 9px;border-bottom:1px solid #eee;text-align:right">${l.cantidad.toLocaleString('es-AR')}</td>
          <td style="padding:5px 9px;border-bottom:1px solid #eee;text-align:right;color:#666">${fmt(l.precio)}</td>
          <td style="padding:5px 9px;border-bottom:1px solid #eee;text-align:right;font-weight:600">${fmt(l.importe)}</td>
        </tr>`).join('')}
      </tbody>
      <tfoot><tr>
        <td colspan="4" style="padding:6px 9px;font-weight:600;text-align:right">Total del día</td>
        <td style="padding:6px 9px;text-align:right;font-weight:700">${fmt(d.total)}</td>
      </tr></tfoot>
    </table>`).join('');

  const html = `
    <div style="font-family:system-ui,Arial,sans-serif;color:#111;max-width:640px">
      <h2 style="margin:0 0 4px">Detalle de entregas pendientes de facturar</h2>
      <p style="margin:0 0 6px;color:#555">Hola${nombreCliente ? ' ' + nombreCliente : ''}, te pasamos el detalle de las entregas que todavía no están facturadas, día por día.</p>
      <p style="margin:0 0 14px;color:#555;font-size:13px">Son ${dias.length} ${dias.length === 1 ? 'día' : 'días'} · ${unidades.toLocaleString('es-AR')} unidades · <strong>${fmt(total)}</strong>.</p>
      ${bloques}
      <p style="margin:20px 0 0;padding-top:12px;border-top:2px solid #ddd;font-size:15px">
        <strong>Total general: ${fmt(total)}</strong>
      </p>
      <p style="margin:14px 0 0;color:#555;font-size:13px">Cualquier diferencia con tus remitos, avisanos antes de que emitamos las facturas.</p>
    </div>`;

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'Xavia <ventas@xavia.com.ar>',
        to: [email],
        subject: `Entregas pendientes de facturar — Xavia`,
        html,
      }),
    });
    if (!res.ok) { console.error('[facturacionEmitir] Resend rechazó el detalle pendiente:', await res.json().catch(() => ({}))); }
    return res.ok;
  } catch (e) {
    console.error('[facturacionEmitir] excepción enviando detalle pendiente:', e);
    return false;
  }
}

// Cada factura del resultado viene con sus datos SEPARADOS —cliente, sucursal, fecha— y no
// armados en una sola línea de texto: después de emitir un lote hay que poder revisar de un
// vistazo qué salió y qué no, cliente por cliente y sucursal por sucursal.
// Lo que el que carga necesita verificar: qué producto, cuánto y para qué sucursal. El
// número de comprobante y el importe son para administración, no para él.
export interface ItemFacturado {
  producto: string;
  sucursal: string;   // vacío en clientes sin sucursales
  cantidad: number;
}

export interface FacturaEmitida {
  cliente: string;          // nombre del cliente, sin adornos
  sucursal?: string;        // cuando la factura salió separada por sucursal
  fechaVenta: string;       // la fecha de la entrega
  items: ItemFacturado[];
  numero?: string;
  cae?: string;
  total: number;
  emailCliente?: 'enviado' | 'sin_email' | 'error';
  // A qué dirección se le mandó el comprobante, '' si no salió. Y el remito, aparte.
  mailEnviado?: string;
  remitoEnviado?: string;
  // Lo que falló al autorizar o al enviar, y lo que no se hizo a propósito (un B, o un
  // cliente con el mail diferido a la mañana). Ver lib/completarComprobante.ts.
  problemas?: string[];
  omitido?: string;
  // Cuando la factura no pudo salir con la fecha de la venta (ver fechaDeFactura).
  fechaAjustada?: { venta: string; factura: string };
  // Cuando Xubio devolvió una letra distinta a la configurada para el cliente. La app pide
  // un punto de venta, pero la letra la decide Xubio con la condición de IVA que tiene
  // cargada de ese cliente — ver lib/controlLetra.ts.
  letraInesperada?: { esperada: string; emitida: string };
}

export interface FacturaConError {
  cliente: string;
  sucursal?: string;
  fechaVenta: string;
  // Lo que NO salió. Va igual que en las emitidas: si hay que reclamar o rehacer algo,
  // lo primero que se necesita es saber qué mercadería quedó sin facturar.
  items: ItemFacturado[];
  total: number;
  error: string;
  // Lo que hay que mandar de vuelta para forzar la emisión de ESTE comprobante y no de
  // otro. Es la clave del grupo (cliente + sucursal + fecha), no el cliente: un cliente
  // puede tener dos días frenados y forzar uno no puede forzar el otro.
  clave?: string;
  // Cuando el freno fue el control de duplicados. La pantalla lo muestra distinto — ámbar
  // y no rojo — porque no es un error: es una pregunta.
  duplicado?: { numero: string; fecha: string; total: number };
  // Otro pedido está facturando estas mismas ventas en este momento. No es una falla.
  enCurso?: boolean;
  // Se frenó antes de mandarla a Xubio: seguro que no hay comprobante.
  noSalio?: boolean;
  idsVenta?: string[];
}

export interface ResultadoEmision {
  emitidas: FacturaEmitida[];
  errores: FacturaConError[];
}

// Con qué fecha se emite la factura.
//
// No siempre puede ser la fecha de la venta. La numeración del punto de venta es correlativa
// y AFIP no acepta que un comprobante con número mayor tenga fecha anterior a uno ya
// emitido. Con ventas viejas sin facturar —y algo más nuevo ya emitido en el medio— Xubio
// rechaza la factura entera:
//   "El documento número A-00002-00000849 tiene fecha mayor a la fecha del documento que
//    desea emitir".
// Eso es exactamente lo que dejó sin facturar a La Esperanza Funes (sept-2026).
//
// Entonces: se usa la fecha MÁS NUEVA de las ventas que entran en la factura, llevada hacia
// adelante hasta la del último comprobante ya emitido en esa letra, y sin pasarse de hoy.
// La fecha de entrega no se pierde: sigue en la hoja Ventas y en el detalle de cada renglón.
export function fechaDeFactura(fechasVenta: string[], ultimaEmitida: string | undefined, hoy: string): string {
  const masNueva = [...fechasVenta].filter(Boolean).sort().pop() || hoy;
  const piso = ultimaEmitida && ultimaEmitida > masNueva ? ultimaEmitida : masNueva;
  return piso > hoy ? hoy : piso;
}

// Un día suelto de un cliente. Sirve para facturar el atraso día por día en vez de juntar
// todo en un comprobante: cuando quedaron ventas de varias fechas sin facturar, una factura
// por día es lo que después se puede conciliar contra los remitos del cliente.
export interface ParFechaCliente { id_control: string; fecha: string }

// ══ El cliente que no se factura hasta la manana ══════════════════════════════════════
//
// Una sola definicion, porque la miran cuatro lugares: esta funcion para no emitir, la
// pasada de la mañana para emitir, la pantalla de historial para decir por que esa venta sigue
// ahi, y la ficha del cliente. Ver el comentario de `comprobante_diferido` en lib/types.ts
// para por que no alcanza con diferir el CAE.
export function esperaLaManana(cliente?: { comprobante_diferido?: string } | null): boolean {
  return String(cliente?.comprobante_diferido || '').trim().toUpperCase() === 'SI';
}

// Emite a Xubio las ventas PENDIENTE, una factura por cliente. Si idControls se pasa,
// solo emite esos clientes (los demás PENDIENTE quedan intactos). Las que fallan (ej.
// cliente no encontrado en Xubio) quedan como PENDIENTE para reintentar/arreglar desde
// la sección Facturación. Reutilizado por /api/facturacion/emitir y por la carga
// directa de ventas (/api/ventas/cargar).
//
// Con `pares` se factura día por día: solo esas combinaciones cliente+fecha, y cada fecha
// sale como su propia factura.
export async function emitirPendientes(
  idControls?: string[] | null,
  opciones: {
    pares?: ParFechaCliente[];
    porFecha?: boolean;
    // Claves de grupo que YA fueron advertidas y se autorizaron a mano desde la pantalla
    // (ver lib/facturaDuplicada.ts). Nunca se infieren acá: tienen que venir de un click.
    permitirDuplicados?: string[];
    // Emitir TAMBIÉN los clientes que esperan a la mañana (ver `esperaLaManana`). Lo usan
    // dos cosas y nada más: la pasada de la mañana, que es para qué existe el diferido, y el
    // botón "Facturar así" de la pantalla, que es un click explícito de Marcos diciendo
    // "esta sale ahora". Todo lo demás —el reparto, el cierre de las 14, la carga de
    // ventas— los saltea, que es el punto.
    incluirDiferidos?: boolean;
    // Emitir SOLO esos clientes, y ninguno más. Es la pasada de la mañana: a esa hora puede
    // haber otras ventas PENDIENTE por razones que no tienen nada que ver (Xubio caído
    // anoche, un cliente sin CUIT), y facturarlas de rebote sería emitir comprobantes que
    // nadie pidió a esa hora.
    soloDiferidos?: boolean;
    // Solo estas ventas: las que alguien aprobó en la pantalla, y ninguna otra que esté en
    // la cola del mismo cliente y día.
    idsVenta?: string[];
  } = {},
): Promise<ResultadoEmision> {
  // Una sola lectura del catálogo para toda la corrida: incluye los artículos dados de
  // alta en Admin, que antes no entraban en ningún renglón de la factura.
  const cat = await catalogoCompleto();
  // El catálogo del remito se lee recién cuando aparece el primer cliente que lo tiene
  // marcado: la mayoría no lo tiene, y sería una lectura más de la planilla por corrida
  // para nada.
  let artsRemito: Awaited<ReturnType<typeof catalogoRemito>> | null = null;

  const [clientes, precios, ventas] = await Promise.all([
    readSheet<ClienteVenta>('Clientes'),
    readSheet<PrecioVenta>('Precios'),
    readSheet<VentaDia>('Ventas'),
  ]);
  const idSet = idControls ? new Set(idControls) : null;
  // Una factura por FECHA de venta, no una sola con todo junto. En el día a día no cambia
  // nada (hay una sola fecha pendiente por cliente), pero cuando se acumuló atraso cada día
  // sale en su propio comprobante y se puede conciliar contra los remitos del cliente.
  const porFecha = opciones.porFecha !== false;
  // El filtro por días puntuales depende de que VENGAN días puntuales, no de porFecha.
  // Cuando esto colgaba de porFecha —que ahora es true por defecto— la carga diaria de
  // ventas, que llama sin `pares`, reventaba con "Cannot read properties of undefined
  // (reading 'map')". El `!` de TypeScript tapó justamente el caso que rompía.
  const parSet = opciones.pares?.length
    ? new Set(opciones.pares.map(p => `${p.id_control}||${p.fecha}`))
    : null;
  // Las fichas se consultan ya en el filtro, no mas abajo: quien espera a la manana no
  // tiene que llegar ni a agruparse.
  const fichaDe = new Map(clientes.map((c) => [c.id_control, c]));
  const ventaSet = opciones.idsVenta ? new Set(opciones.idsVenta.map(String)) : null;
  const soloDif = !!opciones.soloDiferidos;
  const conDif = soloDif || !!opciones.incluirDiferidos;
  const esPendiente = (v: VentaDia) => {
    if (v.exportado !== 'PENDIENTE') return false;
    if (idSet && !idSet.has(String(v.id_control))) return false;
    if (ventaSet && !ventaSet.has(String(v.id_venta))) return false;
    if (parSet && !parSet.has(`${String(v.id_control)}||${String(v.fecha || '').split(/[T ]/)[0]}`)) return false;
    const difiere = esperaLaManana(fichaDe.get(v.id_control));
    // El cliente espera a la mañana y esta corrida no es la de la mañana: se queda
    // PENDIENTE, sin comprobante y sin numero reservado.
    if (difiere && !conDif) return false;
    // La corrida de la mañana no factura de rebote lo que quedó colgado por otra razón.
    if (!difiere && soloDif) return false;
    return true;
  };
  const candidatas = ventas.filter(esPendiente);
  if (!candidatas.length) return { emitidas: [], errores: [] };

  // ── El turno ─────────────────────────────────────────────────────────────────────
  //
  // Antes de emitir se reserva cada venta, y se factura solo lo que se ganó. Ver
  // lib/emisionReserva.ts: tres confirmaciones casi juntas le hicieron tres facturas a La
  // Reina. Si no se puede sacar el turno esto tira, y las ventas quedan PENDIENTE.
  const turno = await tomarTurno(candidatas.map((v) => String(v.id_venta)));
  const hechas: Record<string, string> = {};
  try {
    return await emitirConTurno();
  } finally {
    // Si mientras se facturaba un reenvío volvió a poner alguna en la cola, se le repone el
    // número antes de soltar el turno: nadie más la va a mirar hasta el rescate de mañana.
    if (Object.keys(hechas).length) {
      try {
        const devueltas = (await readSheet<VentaDia>('Ventas'))
          .filter((v) => v.exportado === 'PENDIENTE' && hechas[String(v.id_venta)]);
        if (devueltas.length) await batchUpdateRows('Ventas', 'id_venta', devueltas.map((v) => ({
          keyValue: v.id_venta, fila: filaDe(v), updates: { exportado: hechas[String(v.id_venta)] },
        })));
      } catch (e) { console.error('[facturacionEmitir] no se pudo repasar la cola:', e); }
    }
    await cerrarTurno(turno.token, hechas);
  }

  async function emitirConTurno(): Promise<ResultadoEmision> {
  // Se relee: entre la primera lectura y el turno, otro pedido pudo haber terminado de
  // facturar alguna de estas ventas.
  const ahora = (await readSheet<VentaDia>('Ventas')).filter(esPendiente);
  // Con "Emitir igual" manda el click: lo emitido hace un rato no frena.
  const forzar = !!opciones.permitirDuplicados?.length;
  const yaSalieron = forzar ? [] : ahora.filter((v) => turno.yaEmitidas.has(String(v.id_venta)));
  if (yaSalieron.length) {
    // Ya tiene factura y alguien la volvió a poner en la cola: se le repone el número.
    await batchUpdateRows('Ventas', 'id_venta', yaSalieron.map((v) => ({
      keyValue: v.id_venta, fila: filaDe(v), updates: { exportado: turno.yaEmitidas.get(String(v.id_venta)) },
    })));
  }
  const pendientes = ahora.filter((v) => {
    const id = String(v.id_venta);
    return turno.mias.has(id) || (forzar && turno.yaEmitidas.has(id) && !turno.enCurso.has(id));
  });
  const ajenas = ahora.filter((v) => turno.enCurso.has(String(v.id_venta)));
  const enCurso: FacturaConError[] = [...new Set(ajenas.map((v) => String(v.id_control)))].map((id) => {
    const suya = ajenas.find((v) => String(v.id_control) === id)!;
    return {
      cliente: nombreClienteVisible(fichaDe.get(suya.id_control) as any) || String(suya.nombre_cliente || id),
      fechaVenta: String(suya.fecha || '').split(/[T ]/)[0], items: [], total: 0, enCurso: true,
      error: 'Otro pedido la está facturando en este momento. Mirá en un minuto si ya salió antes de insistir.',
    };
  });
  if (!pendientes.length) return { emitidas: [], errores: enCurso };

  const clientesXubio = await getClientesXubio();
  const clientesMap = fichaDe;
  // ── Dos fichas con el mismo código ────────────────────────────────────────────────
  //
  // El Map de arriba se queda con la última y no avisa. La venta dice "cliente 7" y el
  // que factura es el OTRO cliente 7 — que es exactamente el síntoma de "cargo ventas a
  // La Gallega y me factura Rosental". Se calcula una vez y se consulta por venta.
  const repetidos = idsRepetidos(clientes);
  // Una sola consulta para todo el lote: la fecha del último comprobante de cada letra.
  // Si falla, se sigue igual con la fecha de la venta — que es el comportamiento de antes.
  const ultimaFecha = await ultimaFechaPorLetra().catch((e) => {
    console.error('[facturacionEmitir] no se pudo leer la última fecha por letra:', e);
    return {} as Record<string, string>;
  });
  const hoyAR = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Argentina/Buenos_Aires', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());

  // Agrupa por cliente para armar UNA factura combinada — salvo que el cliente tenga
  // facturar_por_sucursal='SI' (misma razón social, pero pide un comprobante A XUBIO
  // SEPARADO por cada sucursal, ej. "La Esperanza"): ahí la clave de agrupación suma la
  // sucursal, así cada una sale como su propia factura en vez de mezclarse en una sola.
  interface Grupo { clave: string; idControl: string; sucursal: string | null; fecha: string | null; lineas: VentaDia[] }
  const grupos = new Map<string, Grupo>();
  for (const v of pendientes) {
    const cliente = clientesMap.get(v.id_control);
    const porSucursal = cliente?.facturar_por_sucursal === 'SI';
    const sucursal = porSucursal ? (v.sucursal || '(sin sucursal)') : null;
    const fecha = porFecha ? String(v.fecha || '').split(/[T ]/)[0] : null;
    const key = [v.id_control, sucursal ?? '', fecha ?? ''].join('||');
    if (!grupos.has(key)) grupos.set(key, { clave: key, idControl: v.id_control, sucursal, fecha, lineas: [] });
    grupos.get(key)!.lineas.push(v);
  }
  // De la fecha más vieja a la más nueva: la numeración del punto de venta avanza con las
  // fechas, así que emitir al revés obligaría a empujar todo a la fecha más nueva (ver
  // fechaDeFactura). Sin esto, facturar el atraso día por día terminaría con todos los
  // comprobantes en la misma fecha.
  const ordenados = [...grupos.values()].sort((a, b) =>
    String(a.lineas[0]?.fecha || '').localeCompare(String(b.lineas[0]?.fecha || '')));

  // ── Lo que Xubio ya tiene ──────────────────────────────────────────
  //
  // Una sola lectura para todo el lote, en la ventana de fechas que tocan estas facturas.
  // Es el único freno real contra emitir dos veces lo mismo: la marca en la hoja se
  // escribe después de que Xubio acepta, así que dos corridas simultáneas la ven igual
  // de vacía (ver lib/facturaDuplicada.ts).
  //
  // Si la consulta falla NO se frena la facturación: quedarse sin facturar por no poder
  // leer Xubio es peor que el riesgo que esto cubre. Pero se avisa en cada factura emitida
  // que salió sin control, para que no pase por verificada.
  const fechasDelLote = ordenados
    .map((g) => String(g.lineas[0]?.fecha || '').split(/[T ]/)[0])
    .filter(Boolean)
    .sort();
  const desdeControl = fechasDelLote[0] || hoyAR;
  const hastaControl = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const yaEnXubio = await getComprobantes(desdeControl, hastaControl).catch((e) => {
    console.error('[facturacionEmitir] no se pudo leer Xubio para el control de duplicados:', e);
    return null;
  });
  const permitidos = new Set(opciones.permitirDuplicados || []);

  const emitidas: ResultadoEmision['emitidas'] = [];
  const errores: FacturaConError[] = [...enCurso];
  const paraRegistrar: { cliente: string; numero?: string; cae?: string; fechaVenta: string; mailEnviado?: string }[] = [];

  for (const { clave, idControl, sucursal, fecha, lineas } of ordenados) {
    const cliente = clientesMap.get(idControl);
    // Nombre que se muestra en emitidas/errores — con la sucursal entre paréntesis
    // cuando la factura salió separada, para poder distinguir cuál es cuál de un vistazo.
    const nombre = (cliente?.nombre_xubio || idControl) + (sucursal ? ` (${sucursal})` : '') + (fecha ? ` — ${fecha}` : '');
    const fechaLinea = String(lineas[0]?.fecha || '').split(/[T ]/)[0];
    const datos: { cliente: string; sucursal?: string; fechaVenta: string; items: ItemFacturado[]; total: number } = {
      cliente: cliente?.nombre_xubio || nombreClienteVisible(cliente) || idControl,
      sucursal: sucursal || undefined, fechaVenta: fechaLinea, items: [], total: 0,
    };
    const antesDeXubio = { noSalio: true, idsVenta: lineas.map((l) => String(l.id_venta)) };
    if (!cliente) { errores.push({ ...datos, clave, ...antesDeXubio, error: 'cliente no encontrado en la base local' }); continue; }

    // ── Los dos testigos tienen que coincidir ───────────────────────────────────────
    //
    // La venta guarda el código del cliente Y su nombre. Si apuntan a fichas distintas, la
    // factura saldría a nombre de una empresa a la que no se le vendió nada. Eso no se
    // resuelve eligiendo uno: se frena y se dice qué pasó. Una factura emitida mal en AFIP
    // no se borra, se compensa con una nota de crédito.
    const problema = revisarIdentidad(idControl, String(lineas[0]?.nombre_cliente || ''), clientes, repetidos);
    if (problema) { errores.push({ ...datos, clave, ...antesDeXubio, error: problema.mensaje }); continue; }


    // Se calcula antes de armar los renglones porque la descripción de cada uno lleva la
    // fecha de entrega cuando la factura no puede salir con esa fecha (ver fechaDeFactura):
    // el comprobante dice hoy, pero el cliente tiene que poder ver de qué día es cada cosa.
    const esA_ = cliente.tipo_factura === 'A';
    const fechaVenta = [...lineas.map(l => String(l.fecha || ''))].filter(Boolean).sort().pop() || hoyAR;
    const fechaFactura = fechaDeFactura(lineas.map(l => String(l.fecha || '')), ultimaFecha[esA_ ? 'A' : 'B'], hoyAR);
    const mostrarFecha = fechaFactura !== fechaVenta;
    const ddmm = (f: string) => { const [, m, d] = String(f).split('-'); return d ? `${d}/${m}` : f; };

    const items: { codigo: string; cantidad: number; precio: number; descripcion?: string }[] = [];
    const detalle: { nombre: string; cantidad: number; precio: number; importe: number }[] = [];
    const itemsVerificacion: ItemFacturado[] = [];
    for (const l of lineas) {
      for (const key of cat.keys) {
        const qty = Number((l as any)[key]) || 0;
        if (qty <= 0) continue;
        const precio = getPrecio(precios, idControl, l.sucursal, key, cliente.sucursales);
        // Si la venta tiene sucursal real cargada, va SIEMPRE al frente de la descripción
        // de cada renglón — para que quede clarísimo a qué sucursal corresponde el
        // pedido, esté la factura separada por sucursal o combinada con otras. Clientes
        // sin sucursales (l.sucursal vacío) mantienen la descripción simple de siempre —
        // no tiene sentido inventarles una "sucursal" con su propio nombre.
        const nombreProd = cat.nombre[key] || key;
        // La descripción ARRANCA por lo que distingue al renglón — la sucursal, y si hace
        // falta la fecha de entrega. En la grilla de Xubio se ve solo el principio del
        // campo: con "Sucursal Funes — Rúcula" todos los renglones empezaban igual
        // ("Sucursal…") y no se podía distinguir nada al momento de facturar.
        const prefijo = [l.sucursal || '', mostrarFecha ? ddmm(String(l.fecha || '')) : '']
          .filter(Boolean).join(' ');
        const descripcion = prefijo ? `${prefijo} — ${nombreProd}` : nombreProd;
        items.push({ codigo: cat.codigo[key], cantidad: qty, precio, descripcion });
        detalle.push({ nombre: l.sucursal ? `${nombreProd} (${l.sucursal})` : nombreProd, cantidad: qty, precio, importe: qty * precio });
        // Se acumula por producto+sucursal: dos renglones del mismo producto a la misma
        // sucursal son una sola cosa para el que controló la carga del camión.
        const ya = itemsVerificacion.find(it => it.producto === nombreProd && it.sucursal === (l.sucursal || ''));
        if (ya) ya.cantidad += qty;
        else itemsVerificacion.push({ producto: nombreProd, sucursal: l.sucursal || '', cantidad: qty });
      }
    }
    if (!items.length) {
      // No debería pasar (ya se filtró por cantidad>0 antes de marcar PENDIENTE), pero
      // si pasa no lo dejamos en silencio: sin esto, el cliente quedaba PENDIENTE para
      // siempre sin ningún rastro de error ni de éxito.
      errores.push({ ...datos, clave, ...antesDeXubio, error: 'sin productos con cantidad > 0 (revisar la carga de esta venta)' });
      continue;
    }

    const totalFactura = Math.round(detalle.reduce((a, d) => a + d.importe, 0));
    datos.items = itemsVerificacion;
    datos.total = totalFactura;

    // El cliente de Xubio se busca recién acá, con los renglones ya armados: es el error
    // más común de todos, y sin los items el aviso no diría qué mercadería quedó sin
    // facturar, que es lo primero que hay que saber para resolverlo.
    const clienteId = matchClienteXubio(cliente.nombre_xubio, clientesXubio);
    if (!clienteId) { errores.push({ ...datos, clave, ...antesDeXubio, error: 'no se encontró el cliente en Xubio (revisá que el nombre coincida)' }); continue; }
    const esA = esA_;

    // ── El freno ──────────────────────────────────────────────────────
    //
    // Acá abajo está la única línea de esta función que no se puede deshacer. Si Xubio ya
    // tiene una factura de este cliente, este día y este importe, no se emite: la venta
    // queda PENDIENTE y a la vista, que es reversible, en vez de un comprobante de más en
    // AFIP, que no lo es.
    //
    // Se compara contra la fecha con la que la factura VA a salir, no contra la de la
    // venta: es la que va a quedar en el comprobante.
    if (yaEnXubio && !permitidos.has(clave)) {
      const ya = facturaYaEmitida(yaEnXubio, {
        clienteId, nombreXubio: cliente.nombre_xubio || '', fecha: fechaFactura, totalNeto: totalFactura,
      });
      if (ya) {
        console.error(`[facturacionEmitir] ${nombre}: frenada por duplicado de ${ya.numero} (${ya.fecha}, ${ya.total})`);
        errores.push({ ...datos, clave, total: totalFactura, duplicado: ya, error: mensajeDuplicado(ya) });
        continue;
      }
    }

    let res;
    try {
      res = await emitirFactura({ clienteId, esA, fecha: fechaFactura, items });
    } catch (e: any) {
      console.error(`[facturacionEmitir] excepción emitiendo factura para ${nombre}:`, e);
      errores.push({ ...datos, clave, total: totalFactura, error: e?.message || 'excepción al emitir' });
      continue;
    }

    if (res.ok) {
      const emitida: FacturaEmitida = { ...datos, total: totalFactura, numero: res.numeroDocumento, cae: res.cae };
      if (fechaFactura !== fechaVenta) emitida.fechaAjustada = { venta: fechaVenta, factura: fechaFactura };
      // La letra que pedimos no es necesariamente la que salió: nosotros elegimos el punto
      // de venta y Xubio resuelve la letra con la condición de IVA del cliente en SU base.
      // Si no coinciden hay que arreglarlo en alguno de los dos lados, pero primero hay que
      // enterarse — antes la factura se guardaba sin mirar la letra.
      const letraSalida = letraYPuntoDeVenta(res.numeroDocumento).letra;
      const letraPedida = esA ? 'A' : 'B';
      if (letraSalida && letraSalida !== letraPedida) {
        emitida.letraInesperada = { esperada: letraPedida, emitida: letraSalida };
        console.error(`[facturacionEmitir] ${nombre}: se pidió ${letraPedida} y Xubio emitió ${letraSalida} (${res.numeroDocumento})`);
      }
      // La numeración avanzó: la próxima factura de este lote no puede ir más atrás.
      if (fechaFactura > (ultimaFecha[esA ? 'A' : 'B'] || '')) ultimaFecha[esA ? 'A' : 'B'] = fechaFactura;

      // Factura B (sin CAE, no se informa a AFIP): el cliente no recibe nada de Xubio,
      // así que le mandamos nosotros el detalle de la venta por mail.
      if (cliente.tipo_factura === 'B') {
        // Todas las direcciones de la ficha, no el campo entero como si fuera una: con
        // dos mails separados por coma, Resend descartaba el envio completo.
        const dirs = direccionesDeMail(cliente.email);
        const email = dirs.join(', ');
        if (!dirs.length) {
          emitida.emailCliente = 'sin_email';
        } else {
          const total = detalle.reduce((a, d) => a + d.importe, 0);
          const ok = await enviarDetalleVentaCliente(dirs, cliente.nombre_display || cliente.nombre_xubio, fechaVenta, detalle, total);
          emitida.emailCliente = ok ? 'enviado' : 'error';
        }
      }

      // La factura que acaba de salir entra al control: dos grupos del mismo lote pueden
      // ser el mismo duplicado entre sí (la misma venta cargada dos veces en la hoja), y
      // eso no lo ve la lectura de Xubio de antes de empezar.
      if (yaEnXubio) {
        yaEnXubio.push({
          tipo: 1, fecha: fechaFactura, numeroDocumento: res.numeroDocumento,
          importetotal: totalFactura, cliente: { ID: clienteId, nombre: cliente.nombre_xubio },
        });
      }

      // ── Marcar las ventas AHORA, no al final ─────────────────────────────────────
      //
      // Esto estaba abajo de todo, después del CAE, del mail al cliente y del remito. Entre
      // "Xubio devolvió el número" y "la venta queda marcada" había cuatro llamadas de red
      // lentas, y si el pedido se moría en ese tramo —que es lo que pasa cuando Xubio va
      // lento— la factura quedaba emitida y las ventas seguían en PENDIENTE. El próximo
      // click las volvía a facturar: OTRO comprobante, por lo mismo.
      //
      // Pasó el 16-dic-2026 con Mamina: un mismo día repartido entre A-00002-00001091 y
      // A-00002-00001093, y cuatro sucursales que quedaron sin facturar. El comentario de
      // acá abajo ya lo decía —"abortar acá dejaría el comprobante en Xubio y la venta sin
      // marcar"— pero lo pensaba como una decisión nuestra, y en realidad lo decide el
      // reloj de la plataforma.
      //
      // Ahora la marca se escribe apenas existe el número, que es el instante en que el
      // comprobante es un hecho. Lo que viene después —CAE, mail, remito— ya tiene su red
      // de seguridad en el cron de la noche; la doble facturación no tenía ninguna.
      for (const l of lineas) hechas[String(l.id_venta)] = res.numeroDocumento || 'FACTURADO';
      await batchUpdateRows('Ventas', 'id_venta', lineas.map(l => ({
        keyValue: l.id_venta, fila: filaDe(l),
        updates: { exportado: res.numeroDocumento || 'FACTURADO' },
      })));

      // ── Una factura no está terminada hasta que tiene CAE y llegó al cliente ──────
      //
      // Esto estaba partido en dos: la app creaba el comprobante y un cron de la mañana
      // siguiente le sacaba el CAE y lo mandaba. Pero las facturas se emiten durante todo
      // el día —cuando el reparto confirma, o en el cierre de las 14—, así que una factura
      // de las 10 de la mañana esperaba hasta el otro día para existir ante AFIP. Para La
      // Gallega, que la necesita en la mano a las 7, directamente no servía.
      //
      // Ahora las tres cosas pasan juntas, acá, que es por donde salen TODAS las facturas:
      // el reparto, el cierre de las 14, la carga a mano y la facturación sin remito.
      //
      // Si algo de esto falla, la factura ya está emitida y eso no se toca: se deja anotado
      // y lo levanta la red de seguridad (ver api/cron/cae-y-mail). Es al revés de lo que
      // parece: abortar acá dejaría el comprobante en Xubio y la venta sin marcar.
      const completado = await completarComprobante({
        transaccionid: res.transaccionid, numero: res.numeroDocumento || '', esA, cae: res.cae,
        cliente: cliente as any, etiqueta: nombre,
        // Marca de la ficha (ver comprobante_diferido en lib/types.ts). La factura se crea
        // igual; el CAE y el mail los hace la pasada de la mañana, para que hasta entonces se
        // pueda corregir en Xubio sin nota de crédito.
      });
      const caeFinal = completado.cae;
      const mailEnviado = completado.mailEnviado;

      // ── Y el remito, a los clientes que lo piden siempre ─────────────────────────
      //
      // Marca de la ficha (ver remito_por_mail en lib/types.ts). Sale del mismo armado
      // que el botón del historial, así que dice exactamente lo que se facturó.
      //
      // Va después de la factura y no en su lugar: el remito documenta la entrega, no la
      // reemplaza. Si falla no se toca nada — la factura ya salió — y queda en el log y en
      // el resultado, para poder mandarlo a mano desde el historial.
      let remitoEnviado = '';
      if (String((cliente as any).remito_por_mail || '').trim().toUpperCase() === 'SI' && res.numeroDocumento) {
        try {
          if (!artsRemito) artsRemito = await catalogoRemito();
          const rem = remitoDeVentas({
            ventas: lineas, clientes, articulos: artsRemito,
            numeroFactura: res.numeroDocumento, hoy: hoyAR,
          });
          if (!rem) console.error(`[facturacionEmitir] ${nombre} ${res.numeroDocumento}: no se pudo armar el remito.`);
          else {
            const env = await enviarRemitoPorMail(rem);
            if (env.ok) remitoEnviado = (rem.emails.length ? rem.emails : [rem.email]).join(', ');
            else console.error(`[facturacionEmitir] ${nombre} ${res.numeroDocumento}: remito no enviado — ${env.error}`);
          }
        } catch (e) {
          console.error(`[facturacionEmitir] ${nombre} ${res.numeroDocumento}: error con el remito:`, e);
        }
      }

      // Lo que no se pudo hacer —y lo que no se hizo a propósito— viaja con la factura.
      // Antes se perdía acá: el CAE o el mail podían fallar y la pantalla decía "facturado"
      // sin una palabra. Así no había forma de enterarse salvo mirando los logs de Vercel.
      emitidas.push({
        ...emitida, cae: caeFinal || emitida.cae, mailEnviado, remitoEnviado,
        problemas: completado.problemas, omitido: completado.omitido,
      } as any);
      paraRegistrar.push({ cliente: nombre, numero: res.numeroDocumento, cae: caeFinal, fechaVenta, mailEnviado });
    } else {
      console.error(`[facturacionEmitir] Xubio rechazó la factura de ${nombre}:`, res.error);
      errores.push({ ...datos, clave, total: totalFactura, error: res.error || 'Error desconocido' });
    }
  }

  // Queda registrado para el aviso diario de CAEs (ver lib/caePendientes.ts). Antes el
  // mail salía acá mismo, uno por cada carga de ventas.
  await registrarEmitidas(paraRegistrar);
  return { emitidas, errores };
  }
}
