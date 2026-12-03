// ── Libro mayor de un cliente ────────────────────────────────────────────────────────
//
// "Facturas impagas por cliente" contesta cuánto debe. No contesta la pregunta que viene
// después, que es la que se hace cuando el cliente discute: cómo se llegó a ese número.
// Para eso hace falta ver las facturas y los cobros en orden, con el saldo corriendo al
// lado — que es lo que cualquiera entiende por cuenta corriente.
//
// LO QUE ESTE MAYOR NO ES: una segunda fuente de verdad sobre la deuda. Esa sigue siendo
// la lista de facturas abiertas. Acá el saldo se calcula de otra manera —facturado menos
// cobrado, en una ventana de fechas— y las dos cuentas pueden no dar lo mismo. Eso no es
// un error a tapar: es información. Las razones son concretas y están enumeradas en
// `diferencia`, porque un mayor que miente para coincidir con el otro número no sirve
// para discutir nada.
//
// La diferencia más común: Xubio no dice qué factura cancela cada cobranza —entra como
// cobro a cuenta— así que la deuda abierta se reconstruye imputando de la más vieja a la
// más nueva. El mayor no imputa nada: suma y resta. Si el cliente pagó de más, o pagó
// algo de antes de la ventana, los dos números se separan.

export type TipoMovimientoMayor = 'factura' | 'nota_credito' | 'cobro' | 'saldada';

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
  saldadaManual?: boolean;
  // La app dejó de contarla (ver lib/comprobantesExcluidos.ts). Sigue existiendo en Xubio
  // y en AFIP: lo que no cuenta es acá.
  excluido?: boolean;
  motivoExcluido?: string;
}

export interface NotaMayor {
  numero: string;
  fecha: string;
  importe: number;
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
  totalCobrado: number;
  totalSaldadoAMano: number;
  // Facturado − notas − cobrado − saldado a mano. Puede dar negativo: un cliente que pagó
  // más de lo que se le facturó en la ventana tiene saldo a favor, y eso es un dato.
  saldo: number;
  // Lo que dice la lista de facturas abiertas, cuando se pasa para comparar.
  deudaAbierta?: number;
  // Por qué los dos números pueden no coincidir. Vacío cuando coinciden.
  diferencia: string[];
  // Los movimientos sacados de la cuenta a mano. No entran en el saldo ni en los totales;
  // se devuelven para poder verlos y volver atrás.
  sacados: MovimientoMayor[];
}

const soloFecha = (v: any) => String(v || '').split(/[T ]/)[0];
const num = (v: any) => Math.round(Number(v) || 0);

// Dentro del mismo día: primero lo que se facturó, después lo que se cobró. Un cobro que
// aparece antes que la factura que paga deja el saldo en negativo por una línea y se lee
// como un error que no existe.
const ORDEN: Record<TipoMovimientoMayor, number> = {
  factura: 0,
  nota_credito: 1,
  cobro: 2,
  saldada: 3,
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
  deudaAbierta,
}: {
  facturas?: FacturaMayor[];
  notas?: NotaMayor[];
  cobros?: CobroMayor[];
  desde?: string;
  hasta?: string;
  deudaAbierta?: number;
}): LibroMayor {
  const dentro = (f: string) => (!desde || f >= desde) && (!hasta || f <= hasta);

  const movimientos: MovimientoMayor[] = [];

  for (const f of facturas) {
    const fecha = soloFecha(f.fecha);
    if (!dentro(fecha)) continue;
    const importe = num(f.importe);
    movimientos.push({
      fecha,
      tipo: 'factura',
      numero: f.numero,
      detalle: `Factura ${f.numero}`,
      debe: importe,
      haber: 0,
      saldo: 0,
      esPlata: true,
      // Si la venta se corrigió después de emitir, el mayor usa lo que hay que cobrar y
      // deja dicho de dónde salió: el número de la factura ya no es el que se reclama.
      nota: f.excluido
        ? `la app dejó de contarla${f.motivoExcluido ? `: ${f.motivoExcluido}` : ''} — en Xubio sigue estando`
        : (f.ajustada && f.importeFactura !== undefined && num(f.importeFactura) !== importe
          ? `corregida: el comprobante dice ${num(f.importeFactura).toLocaleString('es-AR')}`
          : undefined),
      oculto: !!f.excluido,
      acciones: accionesDeComprobante(f, false),
    });

    // Dada por saldada a mano: baja el saldo pero NO es plata. Va como movimiento propio y
    // con la misma fecha de la factura, porque la marca no guarda fecha propia.
    if (f.saldadaManual) {
      movimientos.push({
        fecha,
        tipo: 'saldada',
        numero: f.numero,
        detalle: `Dada por saldada a mano — ${f.numero}`,
        debe: 0,
        haber: importe,
        saldo: 0,
        esPlata: false,
        // Si la factura dejó de contar, su marca de saldada tampoco cuenta: el haber sin
        // el debe dejaría el saldo a favor del cliente por una factura que no existe.
        oculto: !!f.excluido,
        nota: 'no entró plata: alguien decidió que esta factura ya estaba',
        acciones: [{ que: 'revertir_saldada', id: f.numero, explica: 'Es una marca nuestra, no un movimiento: se quita y la factura vuelve a los reclamos.' }],
      });
    }
  }

  for (const n of notas) {
    const fecha = soloFecha(n.fecha);
    if (!dentro(fecha)) continue;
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
        : 'baja la deuda sin que entre plata',
      oculto: !!n.excluido,
      acciones: accionesDeComprobante(n, true),
    });
  }

  for (const c of cobros) {
    const fecha = soloFecha(c.fecha);
    if (!dentro(fecha)) continue;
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
        : (c.cuenta ? `entró en ${c.cuenta}` : undefined),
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
  const totalCobrado = sumar(vivos.filter((m) => m.tipo === 'cobro'), 'haber');
  const totalSaldadoAMano = sumar(vivos.filter((m) => m.tipo === 'saldada'), 'haber');

  // ── Por qué puede no coincidir con la deuda abierta ────────────────────────────────
  //
  // Se dicen las razones posibles, no se elige una: desde acá no se puede saber cuál
  // aplica. Pero cada una se revisa en un minuto, y sin la lista el que mira solo ve dos
  // números distintos y ninguna pista.
  const diferencia: string[] = [];
  if (deudaAbierta !== undefined && Math.abs(saldo - num(deudaAbierta)) >= 1) {
    if (saldo < num(deudaAbierta)) {
      diferencia.push('Hay cobros en la ventana que todavía no se imputaron a ninguna factura: bajan el saldo del mayor pero no cierran facturas, así que siguen figurando abiertas.');
    } else {
      diferencia.push('Puede haber facturas abiertas anteriores a esta ventana: cuentan en la deuda pero no aparecen acá.');
    }
    diferencia.push('Un cobro de antes de la ventana que pagó facturas de adentro también separa los dos números.');
    diferencia.push('La deuda abierta imputa de la factura más vieja a la más nueva, porque Xubio no dice qué cancela cada cobranza. El mayor no imputa: suma y resta.');
  }

  return {
    movimientos: vivos,
    sacados,
    desde,
    hasta,
    totalFacturado,
    totalNotas,
    totalCobrado,
    totalSaldadoAMano,
    saldo,
    deudaAbierta: deudaAbierta === undefined ? undefined : num(deudaAbierta),
    diferencia,
  };
}
