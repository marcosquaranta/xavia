// ── Facturas por cliente, todas de una ───────────────────────────────────────────────
//
// La bandeja pedía las facturas de a un cliente por vez, cuando se abría cada fila. Con
// diez movimientos para imputar eso son diez consultas a Xubio, cada una de varios
// segundos, justo en el momento en que la persona está esperando para decidir.
//
// Xubio devuelve los comprobantes de un período de una sola vez y sin filtrar por cliente:
// la consulta cuesta lo mismo para uno que para todos. Así que se pide una vez al abrir la
// pantalla y se reparte por cliente acá.

import { nombreClienteComprobante } from './recordatoriosCobro';
import { importeCobranza } from './xubio';
import type { ClienteVenta } from './types';
import { claveComprobante } from './comprobantes';
import { importeAReclamar, explicarCorreccion, type CorreccionFactura } from './correccionesFactura';
import type { ImputacionesManuales } from './cobranzasEdit';

export interface FacturaCliente {
  numero: string;
  fecha: string;      // YYYY-MM-DD
  importe: number;
  yaCobrada: boolean; // ya entró en un cobro registrado desde la app
  // Cubierta por los cobros que el cliente tiene cargados EN XUBIO, imputando de la más
  // vieja a la más nueva. Ver el comentario de cubrirConCobrosDeXubio.
  cubierta?: boolean;
  // Dada por saldada a mano, sin movimiento en Xubio (ver facturasSaldadas.ts). Se informa
  // en vez de ocultarse: quien está imputando un cobro tiene que poder ver que alguien
  // decidió que esta factura ya estaba, y con qué criterio.
  saldadaManual: boolean;
  // Relacionada a mano con un cobro de Xubio desde la app (ver cobranzasEdit.ts). Es un
  // hecho, no una deducción: alguien miró el cobro y dijo qué paga. Gana sobre `cubierta`.
  imputadaManual?: boolean;
  // Lo que dice el comprobante en Xubio, cuando NO es lo que hay que cobrar: la venta se
  // corrigió después de facturar (ver ajusteFactura.ts). `importe` es siempre lo que se
  // cobra; esto queda al lado para poder ver de dónde salió.
  importeFactura?: number;
  ajustada?: boolean;
  // Por qué `importe` no es `importeFactura`, en palabras. Puede ser un ajuste del lado de
  // la app o una nota de crédito emitida en Xubio, y no da lo mismo: la primera no cambió
  // nada allá y la segunda sí.
  correccion?: string;
  // Las notas de crédito que bajaron esta factura. Van enteras y no solo el total: cuando
  // alguien discute un importe, lo que necesita es el número del comprobante.
  notasCredito?: { numero: string; importe: number; fecha: string; pago?: boolean }[];
  // ── Por qué esta factura figura cerrada ──────────────────────────────────────────
  //
  // Los cuatro campos de arriba dicen QUE está cerrada; ninguno dice CÓMO. En la pantalla
  // se veían los cuatro como un mismo "YA COBRADA", así que un cobro que alguien imputó el
  // martes y una deducción aritmética de la app se leían igual, y no había forma de llegar
  // al movimiento. Marcos lo pidió con el caso delante (2-dic-2026): recibió dos pagos de
  // Refinería por el mismo importe y necesitaba ver si el primero ya había cancelado esa
  // factura, cuándo y cómo.
  cerradaPor?: CierreFactura;
}

export interface CierreFactura {
  // 'cobro': la app registró un cobro con esta factura adentro. Es un hecho, con fecha,
  //          cuenta y quién lo cargó.
  // 'imputada': alguien relacionó a mano esta factura con un cobro de Xubio. También un
  //          hecho: una persona miró el movimiento y dijo qué paga.
  // 'manual': alguien la dio por saldada sin movimiento, con un motivo escrito.
  // 'reparto': NO es un hecho. Es la deducción de la app repartiendo lo que el cliente
  //          cobró en Xubio de la factura más vieja a la más nueva, porque Xubio no dice
  //          qué cancela cada cobranza. Es la única de las cuatro que puede estar errada.
  via: 'cobro' | 'imputada' | 'manual' | 'reparto';
  fecha: string;
  detalle: string;
  idCobro?: string;
  transaccionid?: string;
}

const $f = (n: any) => '$' + Math.round(Number(n) || 0).toLocaleString('es-AR');

// Factura (por clave) → el cobro de la app que la cerró. Si hay más de uno —no debería,
// pero pasa cuando algo se imputó dos veces— gana el más viejo: es el que la canceló, y los
// que vinieron después son justamente lo que hay que ver.
export function cierresDeCobrosApp(
  cobros: any[], claveDe: (n: any) => string, nombreCuenta?: (id: any) => string,
): Map<string, CierreFactura> {
  const out = new Map<string, CierreFactura>();
  const ordenados = [...(cobros || [])]
    .filter((c) => String(c?.estado) !== 'anulado')
    .sort((a, b) => String(a?.fecha || '').localeCompare(String(b?.fecha || '')));
  for (const c of ordenados) {
    const cuenta = nombreCuenta ? nombreCuenta(c?.cuenta_id) : '';
    const fecha = soloFecha(c?.fecha);
    const detalle = `Cobro ${String(c?.id_cobro || '')} de ${$f(c?.importe)}`
      + (cuenta ? ` en ${cuenta}` : '')
      + ` · ${fecha}`
      + (String(c?.numero_recibo || '').trim() ? ` · recibo ${String(c.numero_recibo).trim()}` : '')
      + (String(c?.usuario || '').trim() ? ` · lo cargó ${String(c.usuario).trim()}` : '');
    for (const n of String(c?.comprobantes || '').split(',')) {
      const k = claveDe(n);
      if (!k || out.has(k)) continue;
      out.set(k, {
        via: 'cobro', fecha, detalle,
        idCobro: String(c?.id_cobro || ''),
        transaccionid: String(c?.transaccionid || ''),
      });
    }
  }
  return out;
}

const norm = (s: any) => String(s || '')
  .toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
const soloFecha = (v: any) => String(v || '').split(/[T ]/)[0];

// `cobros` son las filas de CobrosRegistrados: de ahí sale qué facturas ya se contaron.
// ── Qué está pagado, según Xubio ─────────────────────────────────────────────────────
//
// La app solo sabe de los cobros que pasaron POR la app. Todo lo que se cobró antes de que
// existiera esta pantalla, o se cargó directo en Xubio, quedaba figurando como impago para
// siempre. Con una ventana de un año eso son cientos de facturas viejas apareciendo como
// deuda, y el listado se vuelve inservible: si todo figura impago, no dice nada.
//
// Xubio no permite saber qué factura cancela cada cobranza —el bean no tiene dónde decirlo,
// entra a la cuenta corriente como cobro a cuenta—. Lo que sí se puede leer es CUÁNTO cobró
// cada cliente. Con eso se imputa de la más vieja a la más nueva, que es como se paga en la
// práctica y como lo hace cualquier cuenta corriente.
//
// No es una certeza: es la mejor reconstrucción posible con lo que Xubio expone. Por eso se
// informa como `cubierta` y no como `yaCobrada` —que sí es un hecho, alguien la imputó— y
// por eso existe la pantalla de marcar a mano, para corregir lo que esto no acierte.
// `totalCobrado` tiene que venir YA SIN la plata de los cobros que la app tiene imputados a
// facturas concretas (ver facturasPorCliente). Si entra entera, esa plata se reparte dos
// veces: una por la imputación y otra por el reparto, y el sobrante tapa facturas que nadie
// pagó. Es el peor error posible acá — esconde deuda — y no se ve en ningún número.
// Dónde se cortó el reparto y qué quedaba. Es lo que convierte un número implausible en algo
// que se puede revisar: "La Gallega debe $30 millones" no se puede discutir, "el reparto se
// cortó en la factura del 13/10 porque pedía $1.2M y quedaban $300 mil" se revisa en un
// minuto. Sin esto, cada vez que el reparto se corta temprano el cliente aparece debiendo un
// año entero de facturas y no hay forma de saber por qué.
export interface DiagnosticoReparto {
  cubiertas: Set<string>;
  // La factura que frenó el reparto, si lo frenó.
  corte: { numero: string; fecha: string; importe: number; restaba: number } | null;
  // Plata que sobró sin llegar a cubrir nada.
  sobro: number;
  cubiertasMonto: number;
}

function repartir(facturas: FacturaCliente[], totalCobrado: number): DiagnosticoReparto {
  let resto = Math.round(totalCobrado);
  // De la más vieja a la más nueva.
  const porFecha = [...facturas].sort((a, b) => a.fecha.localeCompare(b.fecha));
  const cubiertas = new Set<string>();
  let corte: DiagnosticoReparto['corte'] = null;
  let cubiertasMonto = 0;
  for (const f of porFecha) {
    // Lo que la app ya decidió no se vuelve a decidir: ni consume saldo ni se re-evalúa.
    // La plata de esos cobros tampoco está en `totalCobrado`, así que las cuentas cierran.
    if (f.yaCobrada || f.imputadaManual || f.saldadaManual) continue;
    if (resto <= 0) break;
    // Se corta en la primera que no entra entera, en vez de saltearla y seguir buscando
    // alguna más chica que sí entre. Saltear afirmaba algo bastante improbable —que el
    // cliente pagó la tercera factura pero no la segunda— y el costo del error es el peor
    // de los dos posibles: daba por cubierta una factura que hay que cobrar. Cortando, a lo
    // sumo queda alguna figurando impaga de más.
    //
    // "A lo sumo alguna" es optimista y por eso se informa el corte: si la que no entra es
    // la más vieja, TODAS las que siguen quedan figurando impagas, y el cliente aparece
    // debiendo un año entero.
    if (resto + 1 < Math.round(f.importe)) {
      corte = { numero: f.numero, fecha: f.fecha, importe: Math.round(f.importe), restaba: resto };
      break;
    }
    resto -= Math.round(f.importe);
    cubiertasMonto += Math.round(f.importe);
    cubiertas.add(f.numero);
  }
  return { cubiertas, corte, sobro: corte ? 0 : Math.max(0, resto), cubiertasMonto };
}

// ── Qué manda para decidir si una factura está cobrada ───────────────────────────────
//
// Desde noviembre de 2026, decisión de Marcos: manda LO QUE REGISTRAMOS NOSOTROS. Una
// factura está cobrada si alguien lo dijo en la app —registró el cobro, lo imputó a mano, o
// la dio por saldada—, y no porque la suma de las cobranzas de Xubio alcance a taparla.
//
// Por qué se saca el reparto automático, aunque fuera ingenioso: afirmaba algo que nadie
// había verificado. Xubio no dice qué factura cancela cada cobranza, así que la app lo
// adivinaba repartiendo de la más vieja a la más nueva. Cuando acertaba, nadie se enteraba;
// cuando no, daba por cobrada una factura que había que cobrar —y esa es la clase de error
// que no se ve hasta que el cliente dice que no debe nada—.
//
// Lo que esto implica y hay que tener presente: los cobros que viven SOLO en Xubio —los que
// se cargaron allá a mano y nunca pasaron por la app— dejan de tapar facturas. Esas
// facturas vuelven a figurar impagas aunque estén pagas. Se limpian de una con "marcar como
// saldadas las de más de X días" en Cobranzas, que es exactamente el caso para el que ese
// botón existe.
//
// Queda como una constante y no borrado: si alguna vez hay que volver atrás, es cambiar
// esto por `true` y el reparto vuelve entero, con su diagnóstico de corte y todo.
export const REPARTIR_COBROS_DE_XUBIO = false;

export function cubrirConCobrosDeXubio(
  facturas: FacturaCliente[], totalCobrado: number,
): FacturaCliente[] {
  if (!REPARTIR_COBROS_DE_XUBIO) return facturas.map((f) => ({ ...f, cubierta: false }));
  const { cubiertas } = repartir(facturas, totalCobrado);
  return facturas.map((f) => {
    const cubierta = cubiertas.has(f.numero);
    // El porqué solo se pone si no lo puso ya algo más firme. Un hecho le gana siempre a
    // una deducción: si la app registró el cobro, eso es lo que hay que mostrar.
    if (!cubierta || f.cerradaPor) return { ...f, cubierta };
    return {
      ...f,
      cubierta,
      cerradaPor: {
        via: 'reparto' as const,
        fecha: '',
        detalle: `No hay un cobro imputado a esta factura. La app la da por cubierta repartiendo `
          + `${$f(totalCobrado)} que el cliente tiene cobrados en Xubio sin asignar, de la más vieja a la más nueva. `
          + `Xubio no dice qué factura cancela cada cobranza, así que esto es una deducción y puede estar errada.`,
      },
    };
  });
}

// El mismo reparto, mirado por dentro. Un solo loop y dos vistas: si fueran dos funciones
// distintas, el diagnóstico explicaría un reparto que no es el que se hizo.
export function diagnosticoReparto(facturas: FacturaCliente[], totalCobrado: number): DiagnosticoReparto {
  return repartir(facturas, totalCobrado);
}

// ── Del nombre que trae el comprobante al cliente ────────────────────────────────────
//
// El nombre va en DOS pasadas, y el orden importa. Antes se recorría cliente por cliente
// probando nombre_xubio y nombre_display juntos, y el primero que llegaba se quedaba con la
// clave. Si un cliente tenía como nombre_display el nombre_xubio de OTRO —"Heroica Alto"
// mostrándose como "Heroica", por ejemplo— le robaba los comprobantes al verdadero
// "Heroica", que pasaba a figurar sin ninguna factura. Y no había forma de notarlo: uno de
// los dos se veía perfecto y el otro parecía un cliente sin actividad.
//
// Ahora primero se asignan TODOS los nombre_xubio —que es el nombre que de verdad aparece
// en el comprobante— y recién después los nombre_display, y solo si la clave quedó libre.
function indicePorNombre(clientes: ClienteVenta[]): Map<string, string> {
  const porNombre = new Map<string, string>();
  for (const cli of clientes || []) {
    const k = norm(cli.nombre_xubio);
    if (k && !porNombre.has(k)) porNombre.set(k, String(cli.id_control));
  }
  for (const cli of clientes || []) {
    const k = norm(cli.nombre_display);
    if (k && !porNombre.has(k)) porNombre.set(k, String(cli.id_control));
  }
  return porNombre;
}

export interface ColisionNombre {
  clave: string;
  gana: string;      // nombre del cliente que se queda con los comprobantes
  pierden: string[]; // los que quedan sin ninguno por culpa de la colisión
}

// Clientes distintos que comparten el mismo nombre normalizado. Es un problema de datos que
// hay que ver, no algo que la app pueda resolver sola: mientras exista, uno de los dos va a
// figurar sin facturas aunque las tenga.
export function colisionesDeNombre(clientes: ClienteVenta[]): ColisionNombre[] {
  const porClave = new Map<string, { id: string; nombre: string; esXubio: boolean }[]>();
  for (const cli of clientes || []) {
    for (const [nom, esXubio] of [[cli.nombre_xubio, true], [cli.nombre_display, false]] as const) {
      const k = norm(nom);
      if (!k) continue;
      const lista = porClave.get(k) || [];
      // El mismo cliente con los dos nombres iguales no es una colisión.
      if (!lista.some((x) => x.id === String(cli.id_control))) {
        lista.push({ id: String(cli.id_control), nombre: nombreDe(cli), esXubio });
        porClave.set(k, lista);
      }
    }
  }
  const out: ColisionNombre[] = [];
  for (const [clave, lista] of porClave) {
    if (lista.length < 2) continue;
    // Gana el que lo tiene como nombre_xubio (primera pasada del índice).
    const ganador = lista.find((x) => x.esXubio) || lista[0];
    out.push({
      clave,
      gana: ganador.nombre,
      pierden: lista.filter((x) => x.id !== ganador.id).map((x) => x.nombre),
    });
  }
  return out;
}

function nombreDe(c: ClienteVenta): string {
  return String(c.nombre_display || c.nombre_xubio || c.id_control || '').trim();
}

// `cobranzas` son las de Xubio: de ahí sale cuánto pagó cada cliente.
export function facturasPorCliente(
  comprobantes: any[], cobros: any[], clientes: ClienteVenta[], saldadas?: Set<string>,
  cobranzas?: any[],
  // Las imputaciones hechas a mano sobre los cobros de Xubio. Mandan sobre el reparto
  // automático: ver cobranzasEdit.ts.
  imputadas?: ImputacionesManuales,
  // Las facturas corregidas después de emitidas: ahí `importe` deja de ser el del
  // comprobante y pasa a ser lo que de verdad hay que cobrar (ver ajusteFactura.ts).
  // Ahora son las correcciones completas: el ajuste a mano Y la nota de crédito emitida.
  // Antes era solo el ajuste, así que una factura corregida con NC —que es el camino normal
  // desde que la corrección emite sola— seguía figurando por el importe original.
  ajustes?: Map<string, CorreccionFactura>,
  // Caja de salida opcional. Lo que decide qué figura cubierto es cuánto cobró el cliente
  // SIN imputar, y ese número no sale en el resultado: sin él, "esta factura está abierta"
  // es un veredicto que no se puede discutir. Va como parámetro de salida y no en el retorno
  // para no cambiarle la forma a los seis lugares que ya llaman a esta función.
  diagnostico?: {
    cobradoSinImputar?: Map<string, number>;
    // Dónde se cortó el reparto de cada cliente, si se cortó. Es el dato que explica el
    // caso más confuso de toda la pantalla: cuando la factura más vieja no entra entera en
    // lo que el cliente cobró sin imputar, el reparto se detiene ahí y TODAS las que siguen
    // quedan figurando impagas. El cliente aparece debiendo un año entero y el número no
    // tiene ninguna explicación visible. `repartir` ya lo sabe; faltaba sacarlo afuera.
    cortes?: Map<string, { numero: string; fecha: string; importe: number; restaba: number }>;
  },
): Record<string, FacturaCliente[]> {
  // Las facturas que la app ya imputó. No es lo mismo que "pagas" —Xubio no expone eso—
  // pero alcanza para no ofrecer dos veces la misma.
  // Por clave y no por texto literal: el mismo comprobante escrito distinto —con o sin
  // ceros a la izquierda, con espacio en vez de guion— no se reconocía, y entonces una
  // factura ya cobrada se seguía ofreciendo como si estuviera abierta.
  const yaCobradas = new Set<string>();
  for (const c of cobros || []) {
    if (String(c?.estado) === 'anulado') continue;
    for (const n of String(c?.comprobantes || '').split(',')) {
      const k = claveComprobante(n);
      if (k) yaCobradas.add(k);
    }
  }

  const porNombre = indicePorNombre(clientes);

  // Por qué cada factura figura cerrada. Un hecho le gana a una deducción, y entre los
  // hechos gana el más explícito: alguien que miró el movimiento y dijo qué paga.
  const porCobro = cierresDeCobrosApp(cobros || [], claveComprobante);
  const cierreDe = (k: string): CierreFactura | undefined => {
    const imp = imputadas?.porFactura.get(k);
    if (imp) {
      return {
        via: 'imputada', fecha: '',
        detalle: `Alguien la relacionó a mano con un cobro de Xubio desde la app`
          + (imp.transaccionid ? ` (movimiento ${imp.transaccionid})` : '') + '.',
        transaccionid: String(imp.transaccionid || ''),
      };
    }
    const c = porCobro.get(k);
    if (c) return c;
    if (saldadas?.has(k)) {
      return { via: 'manual', fecha: '', detalle: 'Alguien la dio por saldada a mano, sin movimiento en Xubio. El motivo está en la pantalla de facturas saldadas.' };
    }
    return undefined;
  };

  const out: Record<string, FacturaCliente[]> = {};
  for (const c of comprobantes || []) {
    // Solo facturas (tipo 1). Las notas de crédito no se cobran.
    if (Number(c?.tipo) !== 1) continue;
    const id = porNombre.get(norm(nombreClienteComprobante(c)));
    if (!id) continue;
    const numero = String(c?.numeroDocumento || '').trim();
    if (!numero) continue;
    const importeXubio = Number(c?.importetotal) || 0;
    const aj = ajustes?.get(claveComprobante(numero));
    (out[id] ||= []).push({
      numero,
      fecha: soloFecha(c?.fecha),
      // Lo que hay que cobrar. Si la venta se corrigió después de facturar, es el importe
      // corregido y no el del comprobante: reclamar el de la factura es reclamar algo que
      // las dos partes ya saben que no se debe.
      importe: importeAReclamar(importeXubio, aj),
      importeFactura: importeXubio,
      ajustada: !!aj && importeAReclamar(importeXubio, aj) !== importeXubio,
      // Qué le pasó a esta factura, en palabras. Un importe distinto del comprobante y sin
      // explicación manda a buscar un error que no existe.
      correccion: aj ? explicarCorreccion(importeXubio, aj) : '',
      notasCredito: aj?.notas || [],
      yaCobrada: yaCobradas.has(claveComprobante(numero)),
      saldadaManual: !!saldadas?.has(claveComprobante(numero)),
      imputadaManual: !!imputadas?.porFactura.has(claveComprobante(numero)),
      cerradaPor: cierreDe(claveComprobante(numero)),
    });
  }

  // ── Cuánto cobró cada cliente SIN EXPLICAR todavía ─────────────────────────────────
  //
  // Lo que se reparte de la más vieja a la más nueva es solo la plata que nadie asignó. Un
  // cobro cuya imputación ya está dicha —porque se cargó desde la app eligiendo facturas, o
  // porque alguien lo relacionó a mano después— no entra: sus facturas ya figuran cobradas,
  // y dejar la plata en el pozo las cobraría dos veces y taparía otras que siguen abiertas.
  //
  // Se identifica por `transaccionid`, que es el mismo número de los dos lados. No se suman
  // importes: la cobranza de Xubio puede diferir del importe que guardó la app —retenciones,
  // una corrección posterior— y restar un número parecido deja un sobrante que vuelve a
  // tapar facturas. Acá o se saca el cobro entero o no se saca nada.
  const explicadas = new Set<string>(imputadas?.transaccionesImputadas || []);
  // Los cobros de la app que no guardaron el transaccionid —los más viejos, de antes de que
  // se registrara— no se pueden sacar por id. Ahí sí hay que restar el importe: es menos
  // exacto, pero dejar esa plata en el pozo la cuenta dos veces, que es el error que tapa
  // deuda. Se anota por cliente y se descuenta abajo.
  const descontarPorCliente = new Map<string, number>();
  for (const c of cobros || []) {
    if (String(c?.estado) === 'anulado') continue;
    if (!String(c?.comprobantes || '').trim()) continue;
    const tid = String(c?.transaccionid || '').trim();
    if (tid) { explicadas.add(tid); continue; }
    const id = String(c?.id_control || '').trim();
    if (!id) continue;
    const monto = (Number(c?.importe) || 0) + (Number(c?.retencion) || 0);
    descontarPorCliente.set(id, (descontarPorCliente.get(id) || 0) + monto);
  }

  const cobradoPorCliente = new Map<string, number>();
  for (const cob of cobranzas || []) {
    const id = porNombre.get(norm(nombreClienteComprobante(cob)));
    if (!id) continue;
    if (explicadas.has(String(cob?.transaccionid || '').trim())) continue;
    cobradoPorCliente.set(id, (cobradoPorCliente.get(id) || 0) + importeCobranza(cob));
  }
  for (const [id, monto] of descontarPorCliente) {
    if (!cobradoPorCliente.has(id)) continue;
    cobradoPorCliente.set(id, Math.max(0, cobradoPorCliente.get(id)! - monto));
  }

  // De la más reciente a la más vieja, que es como se las busca al cobrar.
  for (const id of Object.keys(out)) {
    if (cobranzas && REPARTIR_COBROS_DE_XUBIO) {
      const sinImputar = cobradoPorCliente.get(id) || 0;
      const d = repartir(out[id], sinImputar);
      out[id] = out[id].map((f) => ({ ...f, cubierta: d.cubiertas.has(f.numero) }));
      if (d.corte && diagnostico?.cortes) diagnostico.cortes.set(String(id), d.corte);
    }
    out[id].sort((a, b) => b.fecha.localeCompare(a.fecha));
  }
  if (diagnostico) diagnostico.cobradoSinImputar = cobradoPorCliente;
  return out;
}

// ── Las notas de crédito que no le bajan la deuda a nadie ────────────────────────────
//
// Una NC solo baja una factura si la app la tiene linkeada: fila en NotasCredito, estado
// 'emitida', y `numero_factura` apuntando a la factura. Si falta cualquiera de esas tres
// cosas, la nota no resta nada — y hasta el 21-dic-2026 TAMPOCO SE VEÍA. Esa es la parte
// grave: el cliente figuraba debiendo el bruto y no había nada en pantalla que explicara
// por qué, ni que avisara que existía un crédito dando vueltas.
//
// Marcos lo encontró con Refinería (CARLOS AVALLE en Xubio) el 21-dic-2026. Cuatro
// facturas por $423.215, y dos notas de $124.544,55 cada una emitidas el 12/12 contra la
// 1079. En Xubio las dos están vivas, sin marca de baja. En la app las dos figuran
// 'anulada', así que no restaban nada y la pantalla decía $423.216.
//
// Hay tres maneras de quedar afuera y las tres pasan seguido:
//
//   · ANULADA EN LA APP, VIVA EN XUBIO. Alguien marcó la fila; el comprobante fiscal
//     sigue existiendo. Gana Xubio: el cliente descuenta lo que dice ARCA.
//   · SIN FACTURA ASIGNADA. El barrido de CAE registra las notas emitidas fuera de la app,
//     pero no puede saber qué factura acreditan: Xubio no lo expone. Quedan con
//     `numero_factura` vacío. Al 21-dic-2026 eran cinco: tres de La Gallega y dos de
//     Rosental.
//   · NI SIQUIERA REGISTRADA. Está en Xubio y no en la hoja.
//
// Esto NO las imputa. No puede: a qué factura va una nota suelta es una decisión, y
// decidirla sola sería inventar plata movida de lugar. Lo que hace es mostrarlas al lado
// de la deuda, con el motivo, para que la decisión se pueda tomar mirando el dato.

export interface NotaSuelta {
  numero: string;
  fecha: string;
  // Lo que acredita, en positivo y según Xubio: es el número con IVA que el cliente
  // descuenta de verdad. La hoja de la app guarda el neto y da 10,5% menos.
  importe: number;
  motivo: string;
}

export function notasSinAplicar(
  comprobantes: any[],
  clientes: ClienteVenta[],
  // La hoja NotasCredito, solo para poder decir POR QUÉ cada una quedó afuera.
  notasApp: { numero_nc?: string; numero_factura?: string; estado?: string; usuario?: string }[],
  // Claves de las notas que YA se están restando de alguna factura.
  aplicadas: Set<string>,
): Record<string, NotaSuelta[]> {
  const porNombre = indicePorNombre(clientes);
  const filaDe = new Map<string, { numero_factura?: string; estado?: string; usuario?: string }>();
  for (const n of notasApp || []) {
    const k = claveComprobante(n?.numero_nc);
    if (!k) continue;
    // Si el mismo número está varias veces, gana la que tenga factura asignada: es la que
    // explica mejor por qué debería estar restando.
    const previa = filaDe.get(k);
    if (!previa || (!String(previa.numero_factura || '').trim() && String(n?.numero_factura || '').trim())) {
      filaDe.set(k, n);
    }
  }

  const out: Record<string, NotaSuelta[]> = {};
  for (const c of comprobantes || []) {
    if (Number(c?.tipo) !== 3) continue;
    if (c?.baja) continue;
    const k = claveComprobante(c?.numeroDocumento ?? c?.numero);
    if (!k || aplicadas.has(k)) continue;
    const id = porNombre.get(norm(nombreClienteComprobante(c)));
    if (!id) continue;
    const importe = Math.abs(Math.round(Number(c?.importetotal ?? c?.importe) || 0));
    if (importe <= 0) continue;

    const fila = filaDe.get(k);
    const estado = String(fila?.estado || '').trim().toLowerCase();
    let motivo: string;
    if (!fila) {
      motivo = 'Está en Xubio y no en la app: se emitió por afuera y nadie la registró.';
    } else if (estado && estado !== 'emitida') {
      motivo = `En la app figura ${estado}, pero en Xubio está viva. Manda Xubio: es el comprobante que ARCA autorizó.`;
    } else if (!String(fila.numero_factura || '').trim()) {
      motivo = String(fila.usuario || '').includes('cron')
        ? 'Sin factura asignada: la registró el barrido de CAE, que no puede saber cuál acredita.'
        : 'Sin factura asignada.';
    } else {
      motivo = `Apunta a ${fila.numero_factura}, que no está en esta lista.`;
    }

    const l = out[id] || [];
    l.push({ numero: String(c?.numeroDocumento ?? c?.numero ?? ''), fecha: soloFecha(c?.fecha), importe, motivo });
    out[id] = l;
  }
  for (const l of Object.values(out)) l.sort((a, b) => (a.fecha < b.fecha ? 1 : -1));
  return out;
}

// Las claves de las notas que SÍ se están restando, sacadas de las correcciones ya
// calculadas. Se arma acá para que "aplicada" quiera decir exactamente lo mismo de los dos
// lados: lo que resta y lo que queda suelto salen de la misma fuente.
export function notasYaAplicadas(correcciones: Map<string, CorreccionFactura>): Set<string> {
  const s = new Set<string>();
  for (const c of correcciones.values()) {
    for (const n of c.notas || []) {
      const k = claveComprobante(n.numero);
      if (k) s.add(k);
    }
  }
  return s;
}
