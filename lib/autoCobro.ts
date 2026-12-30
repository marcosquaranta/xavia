import { readSheet, updateRow, readConfig } from './sheets';
import { HOJA_BANDEJA, type ItemBandeja } from './bandejaCobranzas';
import { HOJA_COBROS, registrarCobro, type CobroRegistrado } from './cobros';
import { HOJA_COMPROBANTES, type ComprobanteCache, comprobantesDesdeCache, leerCobranzasCache } from './xubioCache';
import { claveComprobante } from './comprobantes';
import { imputacionExacta } from './imputacionExacta';
import { imputacionConRetencion, retencionQueCierra } from './retencionDeducida';
import { porcentajeRetencion } from './retenciones';
import { correccionesConNotas } from './notasAplicadas';
import { importeAReclamar } from './correccionesFactura';
import { leerAjustes } from './ajusteFactura';
import { leerNotas } from './notaCredito';
import { leerEdiciones, imputacionesManuales } from './cobranzasEdit';
import { leerExcluidos, mapaExcluidos } from './comprobantesExcluidos';
import { IVA_FACTURA_A } from './estadisticasVentas';
import { getCuentas, getCobranzas } from './xubio';
import { nombreClienteVisible } from './clientes';
import { numerosSaldados, leerSaldadas } from './facturasSaldadas';
import { sumarDias } from './recordatoriosCobro';
import { cuentasElegibles, cuentaFija, extraerCuentaDeclarada } from './cuentasCobro';
import { fechaArgentinaHoy } from './ocupacion';
import type { ClienteVenta } from './types';
import { enCorto, facturaMasNueva, fechaDelCobro } from './fechaDelAviso';

// ── Registrar un cobro sin que nadie lo confirme ──────────────────────────────────────
//
// La bandeja existe porque un aviso de pago es texto escrito por un tercero que llega a un
// endpoint público, y nada de lo que diga ese texto puede mover plata sin que una persona lo
// mire. Esa regla sigue en pie y no se toca.
//
// Lo que cambia es que hay un caso en el que no hay NADA que mirar: cuando la orden de pago
// nombra las facturas y esas facturas, abiertas y de ese cliente, suman exactamente lo que
// dice que pagó. Ahí no se está confiando en el mail: se está verificando una identidad
// aritmética contra datos propios. Si el total no da, no se registra — y no da en cuanto el
// mail miente, en cuanto la IA leyó mal un número, o en cuanto una de las facturas no existe.
//
// Todo lo demás —el cliente que no matchea, la confianza media, la cuenta que no resuelve, el
// remitente desconocido— sigue yendo a la bandeja como hasta ahora. La automatización no
// reemplaza el criterio: se queda con los casos donde el criterio no aporta nada.
//
// Está PRENDIDO, por decisión de Marcos. El freno de mano es `auto_cobro_activo = NO` en
// Configuración: con eso vuelve a solo informar qué habría registrado, sin tocar nada.
//
// Que esté prendido no afloja ninguna verificación. Lo que se automatiza es el acto de
// apretar el botón sobre los casos que ya no requerían criterio; todo lo que no pasa la
// aritmética sigue yendo a la bandeja.

export const CONFIG_ACTIVO = 'auto_cobro_activo';
export const CONFIG_EXCLUIDOS = 'auto_cobro_remitentes_excluidos';
// Tope opcional: por encima de este importe no se registra solo, va a la bandeja. Vacío o 0
// = sin tope. Existe para poder poner un freno sin apagar todo, el día que haga falta.
export const CONFIG_TOPE = 'auto_cobro_tope';
// ── A qué cuenta de Xubio va la retención ─────────────────────────────────────────────
//
// Xubio exige que la cuenta del instrumento de cobro impacte en "disponibilidades" — o sea
// que sea plata disponible. Una retención contablemente NO es eso: es un crédito fiscal, y
// por eso la cuenta correcta (Activo Corriente > Otros Créditos > Créditos Fiscales) es
// justamente la que Xubio rechaza. No es un error de configuración: es que Xubio modela el
// instrumento de cobro como plata que entra.
//
// Mientras eso no se resuelva allá, el cobro se registra por el neto y la retención queda
// anotada solo en la app. Si en algún momento hay una cuenta que Xubio sí acepte, se escribe
// su nombre acá y el automático la usa.
export const CONFIG_CUENTA_RETENCION = 'auto_cobro_cuenta_retencion';

// Cuánto pueden diferir la suma de las facturas y lo que dice la orden. Un peso de redondeo
// entre el total de la orden y la suma de los comprobantes es normal; mil pesos ya no es un
// redondeo, es otra factura.
export const TOLERANCIA = 2;

// Cómo se dedujo qué facturas paga un aviso que no las nombraba. Se escribe en el recibo
// y en la bandeja: un cobro imputado sin que el cliente dijera a qué tiene que poder
// explicarse después, o la próxima vez que alguien lo mire va a desconfiar de todo.
const TEXTO_DEDUCCION: Record<string, string> = {
  unica: 'tenía una sola factura abierta por ese importe exacto',
  todas: 'pagó exactamente todas sus facturas abiertas',
  mas_viejas: 'sus facturas más viejas suman exactamente ese importe',
  combinacion: 'hay una sola combinación de sus facturas abiertas que suma ese importe',
  con_retencion: 'hay una sola combinación de sus facturas abiertas que da ese importe descontando la retención de Ganancias',
};

export interface Candidato {
  // Como se supo que facturas paga. null = el aviso las nombraba. Si no, de que forma se
  // dedujeron del importe (ver lib/imputacionExacta.ts): una sola factura por ese monto,
  // todas las abiertas, las mas viejas, o una combinacion unica.
  deducidas?: string | null;
  idItem: string;
  cliente: string;
  idControl: string;
  // La fecha con la que se registra el cobro: la que dice el aviso. Para un pago programado
  // es la fecha futura en la que va a entrar, no la de hoy.
  fecha: string;
  // El aviso decía que estaba programado y todavía sin acreditar. Se registra igual (ver el
  // comentario del gate en evaluarBandeja), y va marcado para poder decirlo en el acuse.
  programado?: boolean;
  importe: number;
  retencion: number;
  // La retención no la dijo el aviso: es la que hace cerrar la cuenta (retencionDeducida.ts).
  retencionCalculada?: boolean;
  comprobantes: string[];
  cuentaId: number;
  // El banco que nombraba el aviso, cuando la ficha del cliente dice otro.
  avisoDecia?: string;
  cuentaNombre: string;
  // De dónde salió la cuenta: lo dijo el aviso, se usó la última de ese cliente, o la de
  // siempre. Viaja hasta el recibo de Xubio: un cobro imputado a una cuenta que nadie
  // declaró tiene que poder decir por qué fue a esa.
  cuentaDe: 'ficha' | 'aviso' | 'historial' | 'defecto';
  // La suma de las facturas nombradas, que tiene que dar importe + retención.
  sumaFacturas: number;
}

export interface Rechazo {
  idItem: string;
  cliente: string;
  importe: number;
  motivo: string;
}

export interface ResultadoAuto {
  activo: boolean;
  candidatos: Candidato[];
  rechazados: Rechazo[];
  // Lo imputado, con todo el detalle: el mail de confirmación tiene que poder leerse sin
  // entrar a la app. Un "se registraron 3 cobros" obliga a ir a mirar qué fueron, que es
  // exactamente el trabajo que esto venía a sacar.
  registrados: {
    idItem: string; idCobro: string; cliente: string; importe: number;
    retencion: number; comprobantes: string[]; cuentaNombre: string; fecha: string;
    // Cómo se eligió esa cuenta, para poder decirlo en el aviso: es el único dato del
    // cobro automático que puede no venir del aviso.
    cuentaDe?: 'ficha' | 'aviso' | 'historial' | 'defecto';
  // El aviso decía que el pago estaba programado y todavía no acreditado. Se registra igual
  // (ver el comentario del gate), con la fecha que el aviso programa. Va marcado porque es
  // lo único de este mail que conviene mirar: es plata contada antes de llegar.
  programado?: boolean;
    numeroRecibo: string;
    // Se registró SIN mandarle la retención a Xubio, porque Xubio no acepta esa cuenta como
    // forma de cobro. Hay que decirlo: en Xubio esa factura queda abierta por el monto
    // retenido, aunque acá figure cancelada.
    retencionSoloLocal?: boolean;
  }[];
  errores: { idItem: string; cliente: string; error: string }[];
  // Las cuentas de Xubio, tal como se leyeron acá. Van de vuelta para que el resumen diario
  // pueda poner el NOMBRE de la cuenta al lado de cada cobro: en la hoja se guarda el id, y
  // volver a pedirle el plan de cuentas a Xubio para traducir seis números es una consulta
  // pesada que ya se hizo en esta misma corrida.
  cuentas?: { id: number; nombre: string }[];
}

const num = (v: any) => { const n = Number(v); return isNaN(n) ? 0 : n; };
const norm = (s: any) => String(s || '')
  .normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

// ── Puente para las filas anteriores a las columnas ───────────────────────────────────
//
// `retencion`, `cuenta_destino` y `confianza` son columnas nuevas. Las filas que entraron a la
// bandeja antes de que existieran las tienen vacías, y los datos están igual: escritos adentro
// de la descripción, que es donde vivían hasta ahora.
//
// Sin esto, todo aviso que ya estaba en la bandeja queda rechazado por "la IA no quedó segura"
// cuando en realidad sí lo estaba, y hay que imputarlo a mano sin entender por qué.
//
// No es parsear texto ajeno: ese texto lo arma la app (ver bandejaMail.ts) con un formato que
// conocemos. Igual se usa SOLO cuando la columna está vacía — la columna siempre gana.
function confianzaDe(it: any): string {
  const col = String(it?.confianza || '').trim();
  if (col) return col;
  const m2 = String(it?.descripcion || '').match(/confianza\s+(alta|media|baja)/i);
  return m2 ? m2[1].toLowerCase() : '';
}

function retencionDe(it: any): number {
  const col = Number(it?.retencion);
  if (isFinite(col) && col > 0) return Math.round(col);
  const m2 = String(it?.descripcion || '').match(/retenci[oó]n\s+([\d.,]+)/i);
  if (!m2) return 0;
  const n = Number(String(m2[1]).replace(/\./g, '').replace(',', '.'));
  return isFinite(n) ? Math.round(n) : 0;
}

// Remitentes que NUNCA se registran solos, por más que las cuentas den.
//
// Al revés de como empezó: ya no hay lista de habilitados. Cualquier cliente que mande una
// orden de pago con las facturas y el importe entra por el mismo camino — era lo que faltaba
// para que esto sirviera de verdad, porque no son solo dos los que mandan avisos completos.
//
// Lo que habilita el registro no es quién manda el mail: es que las facturas nombradas,
// abiertas y de ese cliente, sumen al peso lo que el aviso declara. Esa verificación no
// depende del remitente, y un remitente habilitado que mandara un número mal tampoco pasaría.
//
// La lista queda, invertida, por si algún día hay que excluir a alguno:
// `auto_cobro_remitentes_excluidos` en Configuración.
export function remitentesExcluidos(valor: any): string[] {
  return String(valor || '').split(/[,;\n]+/).map((x) => norm(x)).filter(Boolean);
}

// `soloItem` evalúa una sola fila, para correr esto en el momento en que el aviso llega en
// vez de esperar al cron del día siguiente. Un cobro que se imputa 20 horas después igual se
// imputa, pero mientras tanto aparece en la bandeja como pendiente y alguien lo hace a mano —
// o peor, lo imputa dos veces.
export async function evaluarBandeja(opciones: { soloItem?: string } = {}): Promise<ResultadoAuto> {
  const hoy = fechaArgentinaHoy();
  const [activoRaw, excluidosRaw, topeRaw] = await Promise.all([
    readConfig(CONFIG_ACTIVO).catch(() => null),
    readConfig(CONFIG_EXCLUIDOS).catch(() => null),
    readConfig(CONFIG_TOPE).catch(() => null),
  ]);
  // Prendido salvo que digan explícitamente que no. Al revés —apagado hasta que alguien
  // escriba SI— significa que una clave mal tipeada deja la automatización muerta sin que
  // nada avise, y eso se descubre un mes después.
  const activo = String(activoRaw || '').trim().toUpperCase() !== 'NO';
  const excluidos = remitentesExcluidos(excluidosRaw);
  const tope = Math.max(0, Number(topeRaw) || 0);

  const [items, cobros, clientes, cacheComp, saldadasFilas, cobranzas, ajustes, notas, ediciones, excluidasFilas] = await Promise.all([
    readSheet<ItemBandeja>(HOJA_BANDEJA).catch(() => [] as ItemBandeja[]),
    readSheet<CobroRegistrado>(HOJA_COBROS).catch(() => [] as CobroRegistrado[]),
    readSheet<ClienteVenta>('Clientes').catch(() => [] as ClienteVenta[]),
    readSheet<ComprobanteCache>(HOJA_COMPROBANTES).catch(() => [] as ComprobanteCache[]),
    leerSaldadas(),
    leerCobranzasCache(sumarDias(hoy, -365), hoy).catch(() => [] as any[]),
    leerAjustes(),
    leerNotas(),
    leerEdiciones(),
    leerExcluidos(),
  ]);

  const pendientes = items
    .filter((i) => String(i.estado || '').trim() === 'pendiente' && String(i.origen) === 'mail')
    .filter((i) => !opciones.soloItem || String(i.id_item) === String(opciones.soloItem));
  const out: ResultadoAuto = { activo, candidatos: [], rechazados: [], registrados: [], errores: [] };
  const pendientesDeNota: { idItem: string; motivo: string }[] = [];
  if (!pendientes.length) return out;

  // Las facturas del último año, por clave, con su cliente y su importe.
  const sacadas = mapaExcluidos(excluidasFilas);
  const comprobantes = comprobantesDesdeCache(cacheComp, sumarDias(hoy, -365), hoy)
    .filter((c: any) => !sacadas.has(claveComprobante(c?.numeroDocumento)));
  // Lo que hay que cobrar de cada una, con sus notas de crédito: el mismo cálculo que muestra
  // la pantalla. Un cliente que ya descontó la NC no da nunca contra el importe original.
  const deEstos = new Set(pendientes.map((i) => String(i.id_control || '')).filter(Boolean));
  const correcciones = correccionesConNotas({
    clientes: clientes.filter((c) => deEstos.has(String(c.id_control))), comps: comprobantes, cobranzas,
    saldadas: saldadasFilas, ajustes, notas, ediciones, cobrosApp: cobros, hoy,
  });
  const facturas = new Map<string, { cliente: string; importe: number; aCobrar: number; numero: string; fecha: string }>();
  for (const c of comprobantes) {
    if (Number(c?.tipo) !== 1) continue;
    const k = claveComprobante(c?.numeroDocumento);
    if (k) {
      facturas.set(k, {
        cliente: String(c?.cliente?.nombre || ''),
        importe: num(c?.importetotal),
        aCobrar: importeAReclamar(num(c?.importetotal), correcciones.get(k)),
        numero: String(c?.numeroDocumento || ''),
        fecha: String(c?.fecha || '').split(/[T ]/)[0],
      });
    }
  }

  // Las notas de crédito, para reconocerlas cuando la orden de pago las nombra entre las facturas.
  const notasPorClave = new Map<string, { cliente: string; idControl: string; importe: number }>();
  for (const n of notas) {
    const k = claveComprobante(n.numero_nc);
    if (k && String(n.estado || 'emitida') !== 'anulada') {
      notasPorClave.set(k, { cliente: String(n.cliente || ''), idControl: String(n.id_control || ''), importe: Math.abs(num(n.importe)) });
    }
  }
  for (const c of comprobantes) {
    if (Number(c?.tipo) !== 3) continue;
    const k = claveComprobante(c?.numeroDocumento);
    if (k) notasPorClave.set(k, { cliente: String(c?.cliente?.nombre || ''), idControl: '', importe: Math.abs(num(c?.importetotal)) });
  }

  // Lo ya imputado desde la app y lo dado por saldado: una factura que ya está cobrada no
  // puede volver a entrar en un cobro automático.
  const yaCobradas = new Set<string>(numerosSaldados(saldadasFilas));
  for (const c of cobros) {
    if (String(c.estado) === 'anulado') continue;
    for (const n of String(c.comprobantes || '').split(',')) {
      const k = claveComprobante(n);
      if (k) yaCobradas.add(k);
    }
  }
  // Las relacionadas a mano con un cobro de Xubio también están pagas.
  for (const k of imputacionesManuales(ediciones, claveComprobante).porFactura.keys()) yaCobradas.add(k);

  // Las cuentas de Xubio, para resolver la que declara el aviso. Una sola consulta.
  let cuentas: { id: number; nombre: string }[] = [];
  try {
    cuentas = (await getCuentas(await getCobranzas(sumarDias(hoy, -120), hoy).catch(() => []))).cuentas;
  } catch { cuentas = []; }
  out.cuentas = cuentas;

  // ── Cuando el aviso no dice a qué cuenta entró ───────────────────────────────
  //
  // Hasta acá eso frenaba el registro: la cuenta es lo único que no se puede verificar
  // contra datos propios, y adivinarla manda plata a un banco donde nunca entró.
  //
  // Decisión de Marcos, con los casos a la vista (Pacheco, La Reina): quedaban en la
  // bandeja avisos donde TODO lo demás cerraba exacto, sólo porque el mail no nombraba el
  // banco — que es lo normal, el cliente no tiene por qué saber dónde cobramos.
  //
  // El orden es el de la información que hay, de más a menos:
  //   0. la cuenta fija de la ficha del cliente (`cuenta_cobro`), si tiene;
  //   1. lo que declara el aviso (no cambia: si lo dice y no resuelve, sigue frenando);
  //   2. la última cuenta por la que entró plata de ESE cliente — un dato propio, de un
  //      cobro que ya pasó, no una suposición sobre este;
  //   3. Brubank, la primera de CUENTAS_COBRO, que recibe casi todo.
  //
  // Lo que esto cambia de verdad: antes un error de cuenta era imposible porque no se
  // registraba. Ahora puede pasar — un cliente que empezó a pagar a otro banco queda
  // imputado al anterior hasta que alguien lo corrija. Por eso cada cobro dice de dónde
  // salió la cuenta, en el recibo de Xubio y en la nota de la bandeja.
  const elegibles = cuentasElegibles(cuentas);
  const cuentaPorDefecto = elegibles[0];
  const ultimaCuentaDe = new Map<string, number>();
  for (const c of [...cobros].sort((a, b) =>
    String(a.fecha || a.fecha_registro || '').localeCompare(String(b.fecha || b.fecha_registro || '')))) {
    if (String(c.estado) === 'anulado') continue;
    const id = Number(c.cuenta_id);
    const idc = String(c.id_control || '').trim();
    if (!id || !idc) continue;
    ultimaCuentaDe.set(idc, id);
  }

  for (const it of pendientes) {
    const cliente = String(it.cliente || '') || String(it.id_control || '');
    const importe = Math.round(num(it.importe));
    let retencion = retencionDe(it);
    let retencionCalculada = false;
    const rechazar = (motivo: string) => {
      out.rechazados.push({ idItem: String(it.id_item), cliente, importe, motivo });
      // El motivo va a la fila y no solo al mail de acuse: cuando alguien abre la bandeja y
      // ve un aviso que "debería haberse registrado solo", la pregunta es por qué no, y la
      // respuesta tiene que estar ahí y no en un mail de hace tres días.
      pendientesDeNota.push({ idItem: String(it.id_item), motivo });
    };

    const remitente = norm((it as any).remitente);
    if (remitente && excluidos.some((x) => remitente.includes(x))) {
      rechazar('el remitente está excluido del registro automático'); continue;
    }
    // Un aviso marcado como posible duplicado no se registra solo. La marca la pone la
    // entrada del mail (ver lib/bandejaMail.ts) cuando ya hay otro aviso del mismo cliente
    // por el mismo importe en la misma semana. Puede ser un pago real repetido, pero eso lo
    // decide una persona: el costo de equivocarse acá es cargar en Xubio plata que nunca
    // entró, y eso no se ve hasta que alguien concilia el banco.
    if (/posible duplicado/i.test(String(it.nota || '')) || /POSIBLE DUPLICADO/.test(String(it.descripcion || ''))) {
      rechazar('está marcado como posible duplicado de otro aviso: confirmalo o descartalo a mano'); continue;
    }
    // ── Por qué la confianza de la IA ya no frena esto ────────────────────────────────
    //
    // Pedía `confianza alta` ADEMÁS de que las cuentas cerraran, y eso dejaba sin registrar
    // avisos donde las facturas nombradas sumaban exactamente el importe: el caso más claro
    // que existe. La confianza mide qué tan segura está la IA de haber leído bien; la
    // identidad aritmética de más abajo no mide confianza, la COMPRUEBA. Si las facturas
    // existen, son de este cliente, están abiertas y suman exacto, da igual con cuánta
    // seguridad lo leyó: el resultado es verificable por sí mismo.
    //
    // ── Un pago programado también se registra ───────────────────────────────────────
    //
    // Antes esto frenaba: el aviso decía “programado” y el razonamiento era que la plata
    // todavía no entró, así que registrarla descuadraba el banco.
    //
    // Decisión de Marcos, tomada con el caso a la vista: estos clientes siempre pagan, y lo
    // que el aviso trae no es una promesa vaga sino una FECHA. Así que el cobro se registra
    // con esa fecha — la que el aviso programa, no la de hoy (ver `fecha` más abajo: sale
    // del aviso). En Xubio queda como un cobro de ese día.
    //
    // Lo que esto implica, para que no sorprenda: hasta esa fecha el saldo de la cuenta va a
    // mostrar plata que todavía no llegó. Si alguna vez un pago no entra, hay que anular ese
    // cobro — se puede, desde la misma pantalla de Cobranzas.
    //
    // La verificación aritmética de más abajo no cambia: sigue teniendo que cerrar exacto.
    // Lo que se relajó es CUÁNDO entra la plata, no si el aviso dice la verdad.
    const conf = confianzaDe(it);
    const programado = conf === 'pendiente_de_acreditar';
    if (!String(it.id_control || '').trim()) { rechazar('no se reconoció a qué cliente corresponde'); continue; }
    if (importe <= 0) { rechazar('no se pudo leer el importe'); continue; }
    if (tope > 0 && importe > tope) {
      rechazar(`supera el tope de $${tope.toLocaleString('es-AR')} para registrarse solo`); continue;
    }

    let nums = String(it.comprobantes || '').split(',').map((x) => x.trim()).filter(Boolean);
    let deducidas: string | null = null;
    const cli = clientes.find((c) => String(c.id_control) === String(it.id_control));
    // Solo si el aviso no trae la retención: cuando la trae, manda lo que dice.
    const pctRet = retencion > 0 ? 0 : porcentajeRetencion(cli);
    const factorIva = String(cli?.tipo_factura || '').trim().toUpperCase() === 'A' ? IVA_FACTURA_A : 1;

    // ── El aviso no dice qué paga, pero las cuentas lo dicen ──────────────────────────
    //
    // Muchos avisos no nombran las facturas: llega una transferencia por un importe y nada
    // más. Hasta acá eso bastaba para mandarlo a la bandeja, aunque el cliente tuviera UNA
    // sola factura abierta por exactamente ese importe — el caso más claro que existe.
    //
    // Se busca qué combinación de sus facturas abiertas suma exacto. Si hay una sola, la
    // respuesta es tan verificable como la del aviso que las nombra: es una identidad
    // aritmética, no una interpretación. Si hay más de una, NO se elige — se dice cuáles
    // son, para que una persona resuelva en un clic en vez de armar la cuenta de cero.
    if (!nums.length) {
      const nomCli = norm(cli?.nombre_xubio || cli?.nombre_display);
      const abiertas = nomCli
        ? [...facturas.entries()]
            .filter(([k, f]) => norm(f.cliente) === nomCli && !yaCobradas.has(k) && f.aCobrar > 0)
            .map(([, f]) => ({ numero: f.numero, fecha: f.fecha, importe: f.aCobrar }))
        : [];
      const r = imputacionExacta(abiertas, importe + retencion);
      if (r.ok) {
        nums = r.imputacion.numeros;
        deducidas = r.imputacion.via;
      } else {
        let opciones = (r as any).opciones as string[][] | undefined;
        const conRet = opciones?.length ? [] : imputacionConRetencion(abiertas, num(it.importe), pctRet, factorIva);
        if (conRet.length === 1) {
          nums = conRet[0].numeros;
          deducidas = 'con_retencion';
        } else if (conRet.length) {
          opciones = conRet.slice(0, 4).map((o) => o.numeros);
        }
        if (!nums.length) rechazar(
          `el aviso no nombra las facturas que paga y ${r.motivo}`
          + (opciones?.length ? ` — podría ser: ${opciones.map((o) => o.join(' + ')).join(' / ')}` : ''),
        );
        if (!nums.length) continue;
      }
    }

    // ── La verificación que habilita todo esto ────────────────────────────────────────
    //
    // Cada factura nombrada tiene que existir, ser de ESTE cliente, estar abierta, y entre
    // todas tienen que sumar lo que la orden dice que pagó más lo retenido. Si eso da, no
    // hay nada que interpretar. Si no da, no se registra: no se "ajusta" ni se aproxima.
    const nombreXubio = norm(cli?.nombre_xubio || cli?.nombre_display);
    // La orden de pago lista también las notas de crédito que descuenta. No son facturas que
    // se cobren: se sacan de la lista y se restan.
    let notasNombradas = 0;
    nums = nums.filter((n) => {
      const k = claveComprobante(n);
      const f = facturas.get(k);
      // Las numeraciones de facturas y notas son distintas: el mismo número puede ser las dos cosas.
      const esFactura = !!f && norm(f.cliente) === nombreXubio && !yaCobradas.has(k);
      const nota = esFactura ? undefined : notasPorClave.get(k);
      const suya = nota && (nota.idControl === String(it.id_control) || (!!nombreXubio && norm(nota.cliente) === nombreXubio));
      if (!suya) return true;
      notasNombradas += nota.importe;
      return false;
    });
    if (!nums.length) { rechazar('el aviso solo nombra notas de crédito, no dice qué facturas paga'); continue; }
    let suma = 0;
    let sumaACobrar = 0;
    let problema = '';
    for (const n of nums) {
      const k = claveComprobante(n);
      const f = facturas.get(k);
      if (!f) { problema = `la factura ${n} no está en los comprobantes de Xubio`; break; }
      if (nombreXubio && norm(f.cliente) !== nombreXubio) { problema = `la factura ${n} es de ${f.cliente}, no de ${cliente}`; break; }
      if (yaCobradas.has(k)) { problema = `la factura ${n} ya figura cobrada`; break; }
      suma += f.importe;
      sumaACobrar += f.aCobrar;
    }
    if (problema) { rechazar(problema); continue; }
    // Contra lo que hay que cobrar o contra lo emitido (el cliente que pagó antes de que
    // saliera la nota de crédito); y si ninguna da, con la retención que el aviso no dijo.
    const cierra = (s: number) => Math.abs(Math.round(s) - (importe + retencion)) <= TOLERANCIA;
    if (cierra(sumaACobrar)) suma = sumaACobrar;
    else if (notasNombradas > 0 && cierra(suma - notasNombradas)) suma -= notasNombradas;
    else if (!cierra(suma)) {
      const ret = retencionQueCierra(sumaACobrar, num(it.importe), pctRet, factorIva);
      if (ret !== null) { retencion = ret; retencionCalculada = true; suma = sumaACobrar; }
    }
    if (!cierra(suma)) {
      rechazar(`las facturas suman $${Math.round(suma).toLocaleString('es-AR')} y el aviso dice $${(importe + retencion).toLocaleString('es-AR')} (importe + retención)`);
      continue;
    }

    // Un pago no puede ser anterior a la factura que paga (ver lib/fechaDelAviso.ts).
    const masNueva = facturaMasNueva(nums, (k) => facturas.get(k)?.fecha);
    const fc = fechaDelCobro(it.fecha, (it as any).fecha_importacion, masNueva);
    if (fc.imposible || (deducidas && fc.descartada)) {
      rechazar(`el aviso dice fecha ${enCorto(String(it.fecha).split(/[T ]/)[0])} y la factura es del ${enCorto(masNueva)}: un pago no puede ser anterior a lo que paga`);
      continue;
    }

    // Un cobro del mismo cliente, el mismo día y por el mismo importe ya registrado. Pasa
    // cuando el mismo aviso llega dos veces, o cuando alguien ya lo imputó a mano mientras
    // tanto. Registrarlo de nuevo duplica plata en Xubio.
    const duplicado = cobros.some((c) =>
      String(c.estado) !== 'anulado'
      && String(c.id_control) === String(it.id_control)
      && String(c.fecha).split(/[T ]/)[0] === fc.fecha
      && Math.abs(num(c.importe) - importe) <= TOLERANCIA);
    if (duplicado) { rechazar('ya hay un cobro registrado de ese cliente, ese día y por ese importe'); continue; }

    // La cuenta declarada: la columna, o la marca que la app deja en la descripción en las
    // filas anteriores a la columna.
    const declaradaTexto = String((it as any).cuenta_destino || '').trim() || extraerCuentaDeclarada(String(it.descripcion || ''));
    const declarada = norm(declaradaTexto);
    let cuenta = declarada ? cuentas.find((c) => norm(c.nombre).includes(declarada) || declarada.includes(norm(c.nombre))) : undefined;
    let cuentaDe: 'ficha' | 'aviso' | 'historial' | 'defecto' = 'aviso';
    const fijaTexto = String(cli?.cuenta_cobro || '').trim();
    let avisoDecia = '';
    if (fijaTexto) {
      const fija = cuentaFija(cuentas, fijaTexto);
      if (!fija) { rechazar(`la ficha dice que paga siempre en ${fijaTexto} y esa cuenta no está en Xubio`); continue; }
      if (cuenta && Number(cuenta.id) !== Number(fija.id)) avisoDecia = cuenta.nombre;
      cuenta = fija; cuentaDe = 'ficha';
    }
    // Si el aviso NOMBRA un banco y no se puede resolver, sigue frenando: ahí no falta
    // información, hay información que no entendemos, y reemplazarla por la de siempre
    // sería pisar lo único que el cliente dijo al respecto.
    if (!cuenta && declarada) { rechazar(`no se pudo resolver la cuenta "${declaradaTexto}"`); continue; }
    if (!cuenta) {
      const ult = ultimaCuentaDe.get(String(it.id_control).trim());
      const porHistorial = ult ? elegibles.find((c) => Number(c.id) === ult) : undefined;
      cuenta = porHistorial || cuentaPorDefecto;
      cuentaDe = porHistorial ? 'historial' : 'defecto';
    }
    if (!cuenta) { rechazar('no hay ninguna cuenta de cobro disponible en Xubio'); continue; }

    out.candidatos.push({
      idItem: String(it.id_item), cliente, idControl: String(it.id_control),
      fecha: fc.fecha, importe, retencion, retencionCalculada, programado,
      comprobantes: nums, cuentaId: cuenta.id, cuentaNombre: cuenta.nombre, cuentaDe, avisoDecia,
      sumaFacturas: Math.round(suma),
      // Si las facturas no venían en el aviso sino que se dedujeron del importe, se dice
      // cómo: quien lea el cobro después tiene que poder distinguir "el cliente dijo qué
      // paga" de "las cuentas solo cierran de una manera".
      deducidas,
    });
    // Dos avisos de la misma tanda no pueden pagar la misma factura.
    for (const n of nums) yaCobradas.add(claveComprobante(n));
  }

  if (!activo) return out;

  // ── Y recién acá se escribe ────────────────────────────────────────────────────────
  //
  // Mismo camino que la confirmación a mano: registrarCobro crea la cobranza en Xubio con su
  // retención y deja el rastro. Si hubiera dos caminos distintos, el automático y el manual
  // dejarían cobros con forma distinta y uno de los dos sería el raro.
  for (const c of out.candidatos) {
    try {
      // Si la cuenta no salió del aviso, el cobro lo dice. En Xubio y en la planilla: el
      // día que una cuenta esté mal, la pregunta va a ser "¿y por qué fue a esa?", y la
      // respuesta tiene que estar escrita al lado del cobro.
      const comoLaCuenta = c.cuentaDe === 'historial'
        ? ` · Cuenta ${c.cuentaNombre}: el aviso no la decía, es la última por la que entró plata de este cliente`
        : c.cuentaDe === 'defecto'
          ? ` · Cuenta ${c.cuentaNombre}: el aviso no la decía y no hay cobros anteriores de este cliente`
          : c.avisoDecia
            ? ` · Cuenta ${c.cuentaNombre} por la ficha del cliente; el aviso decía ${c.avisoDecia}`
            : '';
      const comoLaRetencion = c.retencionCalculada
        ? ` · Retención de $${c.retencion.toLocaleString('es-AR')} calculada: el aviso no la decía y es la que hace cerrar el importe`
        : '';
      const pedido = {
        idControl: c.idControl, fecha: c.fecha, importe: c.importe, cuentaId: c.cuentaId,
        comprobantes: c.comprobantes, retencion: c.retencion,
        // Si las facturas se dedujeron, el recibo lo dice. Dentro de seis meses, "Cancela:
        // 0849, 0851" sobre un aviso que no nombraba ninguna factura tiene que poder
        // explicarse sin reconstruir la cuenta.
        observacion: (c.deducidas
          ? `Registrado solo: el aviso no nombraba facturas, pero ${TEXTO_DEDUCCION[c.deducidas] || 'las cuentas cierran de una sola manera'} (${c.comprobantes.join(', ')})`
          : `Registrado solo desde el aviso de pago (${c.comprobantes.join(', ')})`) + comoLaRetencion + comoLaCuenta,
        usuario: 'automático',
      };
      const r = await registrarCobro(pedido);

      if (!r.ok) { out.errores.push({ idItem: c.idItem, cliente: c.cliente, error: r.error || 'Xubio lo rechazó' }); continue; }
      await updateRow(HOJA_BANDEJA, 'id_item', c.idItem, {
        estado: 'confirmado', id_cobro: r.idCobro || '', usuario: 'automático',
        nota: (c.deducidas
          ? `registrado solo: el aviso no nombraba facturas y ${TEXTO_DEDUCCION[c.deducidas] || 'las cuentas cierran de una sola manera'} (${c.comprobantes.join(', ')})`
          : c.programado
            ? `registrado solo con la fecha programada del aviso (${c.fecha}): las facturas suman exactamente lo que dice`
            : c.retencionCalculada ? 'registrado solo: las facturas cierran con lo que dice el aviso' : 'registrado solo: las facturas suman exactamente lo que dice el aviso') + comoLaRetencion + comoLaCuenta,
      });
      out.registrados.push({
        idItem: c.idItem, idCobro: r.idCobro || '', cliente: c.cliente, importe: c.importe,
        retencion: c.retencion, comprobantes: c.comprobantes, cuentaNombre: c.cuentaNombre,
        fecha: c.fecha, numeroRecibo: r.numeroRecibo || '', programado: c.programado,
        cuentaDe: c.cuentaDe,
      });
    } catch (e: any) {
      out.errores.push({ idItem: c.idItem, cliente: c.cliente, error: e?.message || 'error' });
    }
  }
  // Las notas de los rechazos, al final y sin romper nada si alguna falla: no poder anotar
  // el motivo no puede impedir que se informe lo que sí se registró.
  for (const n of pendientesDeNota) {
    try {
      await updateRow(HOJA_BANDEJA, 'id_item', n.idItem, { nota: `no se registró solo: ${n.motivo}` });
    } catch { /* se informa igual en el resultado */ }
  }

  return out;
}
