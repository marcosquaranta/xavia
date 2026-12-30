// ── Libro mayor de un cliente ────────────────────────────────────────────────────────
//
// "Facturas impagas por cliente" contesta cuánto debe. No contesta la pregunta que viene
// después, que es la que se hace cuando el cliente discute: cómo se llegó a ese número.
// Para eso hace falta ver las facturas y los cobros en orden, con el saldo corriendo al
// lado — que es lo que cualquiera entiende por cuenta corriente.
//
// El saldo tiene que dar lo mismo que las facturas abiertas. Cuando no da, `diferencia`
// dice exactamente qué movimiento lo separa. Cómo se arma está en lib/cuentaCorriente.ts.

import { cuentaCorriente, type NotaAplicada } from './cuentaCorriente';
import { claveComprobante } from './comprobantes';

export type TipoMovimientoMayor = 'factura' | 'nota_credito' | 'ajuste' | 'cobro' | 'saldada';

export interface MovimientoMayor {
  fecha: string;              // YYYY-MM-DD
  tipo: TipoMovimientoMayor;
  // El número que permite encontrarlo: de factura, de nota de crédito, de recibo.
  numero: string;
  detalle: string;
  debe: number;               // suma a lo que el cliente debe
  haber: number;              // lo baja
  saldo: number;              // corrido, después de este movimiento
  // Si NO movió plata. Una factura dada por saldada a mano baja el saldo sin que haya
  // entrado un peso, y mostrarla igual que un cobro haría pensar que el cliente pagó.
  esPlata: boolean;
  nota?: string;
  // Qué se puede hacer con esta línea. Lo decide el servidor: ver `AccionMayor`. Son
  // varias porque un cobro nuestro se puede anular (también en Xubio) o eliminar solo de
  // nuestro registro, y son decisiones distintas.
  acciones?: AccionMayor[];
  // Está sacado de la cuenta a mano: no suma ni resta, y se lista aparte.
  oculto?: boolean;
}

export interface FacturaMayor {
  numero: string;
  fecha: string;
  importe: number;            // lo que hay que cobrar
  importeFactura?: number;    // lo que dice el comprobante, si se corrigió después
  ajustada?: boolean;
  // Cuándo se la dio por saldada a mano (vacío = no lo está).
  saldadaEl?: string;
  motivoAjuste?: string;      // por qué se corrigió en la app, si se corrigió
  // La app dejó de contarla (ver lib/comprobantesExcluidos.ts). Sigue existiendo en Xubio
  // y en AFIP: lo que no cuenta es acá.
  excluido?: boolean;
  motivoExcluido?: string;
}

export interface NotaMayor {
  numero: string;
  fecha: string;
  importe: number;            // positivo
  factura?: string;           // a qué factura va, si se sabe
  sugerida?: string;
  excluido?: boolean;
  motivoExcluido?: string;
}

export interface CobroMayor {
  fecha: string;
  importe: number;
  numero?: string;            // número de recibo en Xubio
  cuenta?: string;            // dónde entró la plata
  // El movimiento en Xubio. Es lo que permite sacarlo de la cuenta a mano.
  transaccionid?: string;
  // Si este cobro lo registró la app (hoja CobrosRegistrados). Cambia por completo lo que
  // se puede hacer con él: uno nuestro se anula de verdad —también en Xubio—, uno que
  // alguien cargó del otro lado solo se puede sacar de esta cuenta.
  idCobro?: string;
  // Ya estaba sacado a mano. No entra en el saldo; se muestra aparte para poder volver
  // atrás.
  oculto?: boolean;
  // Las facturas que paga, y cuándo se cargó (ver lib/cuentaCorriente.ts).
  comprobantes?: string[];
  parciales?: { factura: string; importe: number }[];
  cargadoEl?: string;
  // Lo tiene la app y no está en la foto de Xubio: por qué.
  soloApp?: string;
  // El cobro de la app está anulado. Con `oculto`, es el resultado de "eliminar sin Xubio".
  anuladoLocal?: boolean;
  // Por qué se sacó, si se sacó.
  motivoOculto?: string;
}

// ══ Qué se puede borrar a mano, y qué no ══════════════════════════════════════════════
//
// Pedido de Marcos (3-dic-2026): "me gustaría poder entrar a ver la cuenta corriente de
// cada cliente y borrar a mano movimientos si quiero".
//
// La respuesta honesta es que depende del movimiento, y la diferencia no es un capricho de
// la app: es de dónde viene el movimiento.
//
//  · Una FACTURA o una NOTA DE CRÉDITO están en AFIP. No existe borrarlas: una factura
//    emitida se compensa con una nota de crédito, o se da por saldada a mano si la plata
//    no se va a perseguir. Un botón de borrar acá sería mentirle al que lo aprieta.
//  · Un COBRO que registró la app se anula de verdad, y se borra también en Xubio. Para
//    eso existe: para deshacer una carga equivocada.
//  · Un COBRO que alguien cargó directo en Xubio no lo puede borrar la app. Lo que sí se
//    puede es sacarlo de esta cuenta, con un motivo escrito. Y eso tampoco se guarda en la
//    caché: la caché se reescribe sola desde Xubio y la fila volvería sola a la siguiente
//    actualización (ver lib/cobranzasEdit.ts).
//  · Una factura DADA POR SALDADA a mano es una marca nuestra, y se quita.
//
// La decisión se toma acá, una sola vez, y viaja con el movimiento. Si la pantalla
// decidiera por su cuenta qué botón dibujar, tendría su propia idea de qué se puede
// borrar — y el día que cambie una regla habría dos.
//
// ── Y borrar SIN tocar Xubio ──
//
// Marcos lo pidió aparte (3-dic-2026): "necesito una opción que sea ELIMINAR (sin xubio),
// para sacarlo de nuestro registro... sin hacer nada en xubio".
//
// No es lo mismo que anular. Anular borra el movimiento del otro lado, y eso está bien
// cuando el cobro nunca existió —se cargó por error—. Pero hay un caso distinto y más
// común: el asiento de Xubio está bien, o ya lo borraron a mano allá, y lo que está mal es
// nuestro registro. Ahí tocar Xubio es meterse donde no hay nada roto.
//
// `eliminar_local` hace las dos cosas que son nuestras y ninguna que no lo sea: marca el
// cobro como anulado en nuestra hoja y lo saca de esta cuenta. Cero llamadas a Xubio.
export type AccionMayor =
  | { que: 'anular_cobro'; id: string; explica: string }
  | { que: 'eliminar_local'; id: string; explica: string }
  | { que: 'sacar_cobro'; id: string; explica: string }
  | { que: 'volver_cobro'; id: string; explica: string }
  | { que: 'restaurar_cobro'; id: string; explica: string }
  | { que: 'revertir_saldada'; id: string; explica: string }
  | { que: 'excluir_comprobante'; id: string; explica: string }
  | { que: 'restaurar_comprobante'; id: string; explica: string }
  | { que: 'ninguna'; explica: string };

export interface LibroMayor {
  movimientos: MovimientoMayor[];
  desde: string;
  hasta: string;
  totalFacturado: number;
  totalNotas: number;
  totalAjustes: number;       // correcciones de la app sin nota de crédito
  totalCobrado: number;
  totalSaldadoAMano: number;
  // Facturado − notas − cobrado − saldado a mano. Puede dar negativo: un cliente que pagó
  // más de lo que se le facturó en la ventana tiene saldo a favor, y eso es un dato.
  saldo: number;
  // Lo que suman las facturas abiertas.
  deudaAbierta?: number;
  // Notas sin factura que se descuentan solas de lo abierto (ver cuentaCorriente.ts).
  aplicadas: NotaAplicada[];
  // Por qué los dos números pueden no coincidir. Vacío cuando coinciden.
  diferencia: string[];
  // Los cobros que no dan con sus facturas, con cuándo se cargaron: para avisar los nuevos.
  cobrosQueNoCierran: { texto: string; cargadoEl: string }[];
  // Los movimientos sacados de la cuenta a mano. No entran en el saldo ni en los totales;
  // se devuelven para poder verlos y volver atrás.
  sacados: MovimientoMayor[];
}

const soloFecha = (v: any) => String(v || '').split(/[T ]/)[0];
const haceDias = (f: string, d: number) => f ? new Date(Date.parse(`${f}T12:00:00Z`) - d * 86_400_000).toISOString().slice(0, 10) : '';
const num = (v: any) => Math.round(Number(v) || 0);

// Dentro del mismo día: primero lo que se facturó, después lo que se cobró. Un cobro que
// aparece antes que la factura que paga deja el saldo en negativo por una línea y se lee
// como un error que no existe.
const ORDEN: Record<TipoMovimientoMayor, number> = {
  factura: 0,
  nota_credito: 1,
  ajuste: 2,
  cobro: 3,
  saldada: 4,
};

// Un cobro sacado a mano se puede volver a poner: lo único que se guardó fue la decisión
// de no verlo. Uno que registró la app se anula de verdad. Uno que vive solo en Xubio no
// se puede borrar desde acá, y eso se dice con todas las letras en vez de ofrecer un botón
// que después falla.
// Una factura o una NC no se borran: están en AFIP. Lo único que la app puede hacer es
// dejar de contarlas, y eso no es lo mismo que darlas por saldadas —ver el comentario de
// lib/comprobantesExcluidos.ts— así que se ofrece aparte y se dice qué hace cada una.
export function accionesDeComprobante(c: { numero: string; excluido?: boolean }, esNota: boolean): AccionMayor[] {
  const qué = esNota ? 'La nota de crédito' : 'La factura';
  if (c.excluido) {
    return [{ que: 'restaurar_comprobante', id: c.numero, explica: `${qué} vuelve a contar en la app. En Xubio nunca dejó de estar.` }];
  }
  return [{
    que: 'excluir_comprobante', id: c.numero,
    explica: `${qué} queda igual en Xubio y en AFIP: no se borra nada. Deja de contar en la app —en esta cuenta, en las impagas, en los reclamos y en el informe de facturación—. Es para un comprobante que no existe de este lado: borrado en Xubio, de otro cliente o duplicado.`,
  }];
}

export function accionesDeCobro(c: CobroMayor): AccionMayor[] {
  const tid = String(c.transaccionid || '');
  if (c.oculto) {
    // Si además está anulado en nuestra hoja, volver a ponerlo tiene que deshacer las DOS
    // cosas. Un cobro que vuelve a la cuenta pero sigue anulado en el registro deja las
    // facturas que cubría figurando impagas: la pantalla diría una cosa y los reclamos
    // otra.
    if (c.idCobro && c.anuladoLocal) {
      return [{ que: 'restaurar_cobro', id: c.idCobro, explica: 'Vuelve a la cuenta y deja de estar anulado en nuestro registro. En Xubio no se toca nada.' }];
    }
    return tid
      ? [{ que: 'volver_cobro', id: tid, explica: 'Está sacado de esta cuenta a mano. Volver a ponerlo lo hace contar de nuevo en el saldo.' }]
      : [{ que: 'ninguna', explica: 'Está sacado de esta cuenta a mano y no tiene con qué identificarlo en Xubio.' }];
  }
  if (c.idCobro) {
    return [
      { que: 'anular_cobro', id: c.idCobro, explica: 'Lo registró la app: se anula acá y SE BORRA TAMBIÉN EN XUBIO. Es para un cobro que nunca existió, cargado por error.' },
      { que: 'eliminar_local', id: c.idCobro, explica: 'Lo saca de nuestro registro y de esta cuenta. En Xubio no se toca nada: el movimiento sigue estando allá.' },
    ];
  }
  if (tid) {
    return [{ que: 'sacar_cobro', id: tid, explica: 'Está cargado directo en Xubio, así que la app no lo puede borrar: lo saca de esta cuenta, con el motivo escrito. En Xubio sigue estando.' }];
  }
  return [{ que: 'ninguna', explica: 'No tiene número de movimiento en Xubio, así que no hay con qué identificarlo para sacarlo.' }];
}

export function libroMayorCliente({
  facturas = [],
  notas = [],
  cobros = [],
  desde = '',
  hasta = '',
}: {
  facturas?: FacturaMayor[];
  notas?: NotaMayor[];
  cobros?: CobroMayor[];
  desde?: string;
  hasta?: string;
}): LibroMayor {
  // Un cobro con fecha futura (cheque diferido) entra: sus facturas ya figuran cobradas.
  const dentro = (f: string) => !desde || f >= desde;
  const hastaHoy = (f: string) => dentro(f) && (!hasta || f <= hasta);
  const facturasEn = facturas.filter((f) => hastaHoy(soloFecha(f.fecha)));
  const notasEn = notas.filter((n) => hastaHoy(soloFecha(n.fecha)));
  const cobrosEn = cobros.filter((c) => dentro(soloFecha(c.fecha)));

  // Qué lleva cada ajuste y cada marca de saldada, para no contar nada dos veces, y qué
  // separa el saldo de las facturas abiertas. Ver lib/cuentaCorriente.ts.
  const cuenta = cuentaCorriente({
    facturas: facturasEn.map((f) => ({
      numero: f.numero, fecha: soloFecha(f.fecha), importe: f.importe,
      importeFactura: f.importeFactura ?? f.importe, saldadaEl: f.saldadaEl, excluido: f.excluido,
    })),
    notas: notasEn.map((n) => ({ numero: n.numero, fecha: soloFecha(n.fecha), importe: n.importe, factura: n.factura || '', sugerida: n.sugerida, excluido: n.excluido })),
    aplicarDesde: haceDias(hasta, 300),
    cobros: cobrosEn.map((c) => ({
      id: String(c.idCobro || c.transaccionid || ''), fecha: soloFecha(c.fecha), importe: c.importe,
      comprobantes: c.comprobantes || [], parciales: c.parciales, cargadoEl: c.cargadoEl || soloFecha(c.fecha), oculto: c.oculto,
      etiqueta: `El cobro ${c.idCobro || c.numero || ''} del ${soloFecha(c.fecha).split('-').slice(1).reverse().join('/')} por $${num(c.importe).toLocaleString('es-AR')}`,
    })),
  });

  const movimientos: MovimientoMayor[] = [];

  for (const f of facturasEn) {
    const fecha = soloFecha(f.fecha);
    const k = claveComprobante(f.numero);
    movimientos.push({
      fecha,
      tipo: 'factura',
      numero: f.numero,
      detalle: `Factura ${f.numero}`,
      // Lo que dice el comprobante. Lo que se corrigió después va en su propia línea: la
      // nota de crédito si la hay, y si no el ajuste.
      debe: num(f.importeFactura ?? f.importe),
      haber: 0,
      saldo: 0,
      esPlata: true,
      nota: f.excluido
        ? `la app dejó de contarla${f.motivoExcluido ? `: ${f.motivoExcluido}` : ''} — en Xubio sigue estando`
        : undefined,
      oculto: !!f.excluido,
      acciones: accionesDeComprobante(f, false),
    });
    if (f.excluido) continue;

    const ajuste = cuenta.ajuste.get(k) || 0;
    if (ajuste) {
      movimientos.push({
        fecha, tipo: 'ajuste', numero: f.numero,
        detalle: `Corrección de ${f.numero}`,
        debe: ajuste < 0 ? -ajuste : 0,
        haber: ajuste > 0 ? ajuste : 0,
        saldo: 0, esPlata: false,
        nota: `corregida en la app, sin nota de crédito${f.motivoAjuste ? `: ${f.motivoAjuste}` : ''}`,
        acciones: [{ que: 'ninguna', explica: 'Es la corrección de la venta: se cambia desde el historial de facturación.' }],
      });
    }

    // Dada por saldada a mano. Lleva solo lo que ningún cobro ni nota explica: la marca
    // dice "esto ya está", y si además está la plata que lo pagó, restar las dos es restar
    // lo mismo dos veces.
    if (f.saldadaEl) {
      const resto = cuenta.saldada.get(k) || 0;
      movimientos.push({
        fecha,
        tipo: 'saldada',
        numero: f.numero,
        detalle: `Dada por saldada a mano — ${f.numero}`,
        debe: 0,
        haber: resto,
        saldo: 0,
        esPlata: false,
        nota: resto >= num(f.importe)
          ? 'alguien decidió que esta factura ya estaba; no hay un cobro que la explique'
          : resto > 0
            ? 'una parte está en los cobros o las notas de esta cuenta; acá va solo el resto'
            : 'la pagan cobros que ya están en esta cuenta: no se resta de nuevo',
        acciones: [{ que: 'revertir_saldada', id: f.numero, explica: 'Es una marca nuestra, no un movimiento: se quita y la factura vuelve a los reclamos.' }],
      });
    }
  }

  for (const n of notasEn) {
    const fecha = soloFecha(n.fecha);
    const auto = cuenta.aplicadas.filter((a) => a.nota === n.numero).map((a) => a.factura);
    movimientos.push({
      fecha,
      tipo: 'nota_credito',
      numero: n.numero,
      detalle: `Nota de crédito ${n.numero}`,
      debe: 0,
      haber: num(n.importe),
      saldo: 0,
      esPlata: false,
      nota: n.excluido
        ? `la app dejó de contarla${n.motivoExcluido ? `: ${n.motivoExcluido}` : ''} — en Xubio sigue estando`
        : n.factura ? `se resta de la factura ${n.factura}`
          : auto.length ? `se resta de ${auto.length > 1 ? 'las facturas' : 'la factura'} ${auto.join(', ')}`
            : 'no dice de qué factura es; no baja ninguna de las abiertas',
      oculto: !!n.excluido,
      acciones: accionesDeComprobante(n, true),
    });
  }

  for (const c of cobrosEn) {
    const fecha = soloFecha(c.fecha);
    movimientos.push({
      fecha,
      tipo: 'cobro',
      numero: String(c.numero || ''),
      detalle: c.numero ? `Cobro ${c.numero}` : 'Cobro',
      debe: 0,
      haber: num(c.importe),
      saldo: 0,
      esPlata: true,
      // Cuando está sacado, lo que hay que leer es POR QUÉ se sacó, no en qué cuenta
      // entró: es el único dato que no se puede reconstruir de ningún otro lado.
      nota: c.oculto
        ? `sacado de la cuenta a mano${c.motivoOculto ? `: ${c.motivoOculto}` : ' (sin motivo escrito)'}`
        : ([hasta && fecha > hasta ? `se acredita el ${fecha.split('-').reverse().join('/')}` : '', c.soloApp || '', c.cuenta ? `entró en ${c.cuenta}` : ''].filter(Boolean).join(' · ') || undefined),
      oculto: !!c.oculto,
      acciones: accionesDeCobro(c),
    });
  }

  movimientos.sort((a, b) =>
    a.fecha.localeCompare(b.fecha)
    || ORDEN[a.tipo] - ORDEN[b.tipo]
    || String(a.numero).localeCompare(String(b.numero)));

  // ── Lo sacado a mano no cuenta, pero no desaparece ────────────────────────────────
  //
  // Antes el mayor ignoraba las ediciones: una cobranza "sacada de la lista" en Cobranzas
  // del mes seguía sumando acá. O sea que sacarla arreglaba una pantalla y dejaba la otra
  // diciendo lo contrario, que es la peor forma de corregir algo.
  //
  // Sale del saldo, y se devuelve aparte. Un movimiento que se borra sin dejar rastro no se
  // puede discutir con el cliente ni deshacer: lo único que se sabría es que el número
  // cambió.
  const sacados = movimientos.filter((m) => m.oculto);
  const vivos = movimientos.filter((m) => !m.oculto);

  let saldo = 0;
  for (const m of vivos) {
    saldo += m.debe - m.haber;
    m.saldo = saldo;
  }

  const sumar = (filas: MovimientoMayor[], campo: 'debe' | 'haber') =>
    filas.reduce((a, m) => a + m[campo], 0);

  // Los totales salen de `vivos` por la misma razón que el saldo: si "cobrado" incluyera
  // lo sacado a mano, el pie de la tabla no daría con la columna de al lado.
  const totalFacturado = sumar(vivos.filter((m) => m.tipo === 'factura'), 'debe');
  const totalNotas = sumar(vivos.filter((m) => m.tipo === 'nota_credito'), 'haber');
  const ajustes = vivos.filter((m) => m.tipo === 'ajuste');
  const totalAjustes = sumar(ajustes, 'haber') - sumar(ajustes, 'debe');
  const totalCobrado = sumar(vivos.filter((m) => m.tipo === 'cobro'), 'haber');
  const totalSaldadoAMano = sumar(vivos.filter((m) => m.tipo === 'saldada'), 'haber');

  // ── Por qué puede no coincidir con las facturas abiertas ───────────────────────────
  //
  // Antes se enumeraban razones posibles. Ahora cada peso de diferencia tiene su línea, y
  // la suma da justo. Los redondeos chicos van juntos para no tapar lo que importa.
  const CHICO = 1000;
  const deudaAbierta = cuenta.abiertas;
  const diferencia = cuenta.motivos.filter((m) => Math.abs(m.monto) >= CHICO).map((m) => m.texto);
  const chicos = cuenta.motivos.filter((m) => Math.abs(m.monto) < CHICO).reduce((a, m) => a + m.monto, 0);
  if (diferencia.length && chicos) diferencia.push(`Redondeos y diferencias de menos de $${CHICO.toLocaleString('es-AR')}: $${Math.abs(chicos).toLocaleString('es-AR')} en total.`);

  return {
    movimientos: vivos,
    sacados,
    desde,
    hasta,
    totalFacturado,
    totalNotas,
    totalAjustes,
    totalCobrado,
    totalSaldadoAMano,
    saldo,
    deudaAbierta,
    aplicadas: cuenta.aplicadas,
    diferencia,
    cobrosQueNoCierran: cuenta.motivos
      .filter((m) => m.cargadoEl && Math.abs(m.monto) >= CHICO)
      .map((m) => ({ texto: m.texto, cargadoEl: m.cargadoEl! })),
  };
}
