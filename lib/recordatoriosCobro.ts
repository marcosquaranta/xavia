import { asegurarHoja, asegurarColumna, readSheet, appendRowObj, appendRowsObj } from './sheets';
import { direccionesDeMail } from './direccionesMail';
// Solo los comprobantes: las facturas se emiten en Xubio y de ahí salen. Las cobranzas ya
// no se leen — lo que decide si una factura está cobrada es lo que registramos nosotros.
import { getComprobantes } from './xubio';
import { fechaArgentinaHoy } from './ocupacion';
import type { ClienteVenta } from './types';
import { leerSaldadas, numerosSaldados } from './facturasSaldadas';
import { claveComprobante } from './comprobantes';
import { HOJA_COBROS, type CobroRegistrado } from './cobros';
import { VENTANA_MINIMA_DIAS } from './cobranzasVentana';
import { leerEdiciones, imputacionesManuales } from './cobranzasEdit';
import { leerAjustes } from './ajusteFactura';
import { importeAReclamar, type CorreccionFactura, restasDeFactura, type RestaFactura, canceladasPorNotas, type FacturaCancelada } from './correccionesFactura';
import { leerNotas } from './notaCredito';
import { HOJA_BANDEJA, type ItemBandeja } from './bandejaCobranzas';
import { comprometidasDeBandeja } from './comprometidas';
import { leerExcluidos, mapaExcluidos } from './comprobantesExcluidos';

// ── Recordatorios de cobro ────────────────────────────────────────────────────────────
//
// Un mail por semana a cada cliente elegido, con TODAS las facturas que se le emitieron
// en la semana — no un mail por factura, que a un cliente que compra tres veces por semana
// le llegarían tres reclamos. Se activa cliente por cliente: hay clientes a los que hay
// que recordarles siempre y otros a los que sería una ofensa.
//
// LÍMITE DE XUBIO, verificado contra su especificación OpenAPI (sept-2026): NO se puede
// saber si una factura puntual está paga. `comprobanteVentaBean` tiene 43 campos y ninguno
// es saldo/estado/pagado, y las cobranzas (`cobranzaBean`) no traen a qué comprobante se
// imputan. Lo que sí se puede es sumar lo facturado y lo cobrado por cliente en una
// ventana de tiempo: con eso alcanza para NO escribirle a alguien que está al día, que es
// el error caro. Un saldo menor o igual a cero frena el recordatorio.
//
// La otra defensa es el registro: cada comprobante entra en UN solo recordatorio, para
// siempre. Si el cron falla un día, esas facturas siguen sin avisar y entran al día
// siguiente; lo que nunca pasa es que le llegue dos veces el mismo reclamo al cliente.

export const HOJA_RECORDATORIOS = 'RecordatoriosCobro';
export const HEADERS_RECORDATORIOS = [
  'id_recordatorio', 'fecha_envio', 'id_control', 'cliente', 'comprobantes',
  'importe', 'fecha_factura', 'destinatarios', 'estado', 'detalle', 'usuario',
];

export interface RecordatorioCobro {
  id_recordatorio: string;
  fecha_envio: string;    // ISO
  id_control: string;
  cliente: string;
  comprobantes: string;   // números separados por coma
  importe: number | string;
  fecha_factura: string;  // YYYY-MM-DD de las facturas recordadas
  destinatarios: string;
  estado: 'enviado' | 'error' | 'sin_saldo' | 'pagado' | string;
  detalle: string;
  usuario: string;        // 'cron' o el mail del admin que lo mandó a mano
}

export const COPIA_INTERNA = ['administracion@xavia.com.ar'];

// ── Una dirección nuestra NO es una dirección del cliente ──────────────────────
//
// Pasó con La Esperanza (30-nov-2026): el recordatorio salió y llegó únicamente a
// administración. La ficha tenía cargada una dirección NUESTRA en el campo de mail, así
// que el \`to\` y la copia interna eran la misma casilla: el cliente no recibió nada y desde
// acá se veía un envío exitoso, que es la peor combinación posible.
//
// Una ficha sin mail ya se detectaba y se avisaba. Una ficha con NUESTRO mail no, y es el
// mismo caso: no hay a dónde mandarlo. Se trata igual — no se manda y se avisa.
export function esDireccionNuestra(mail: string): boolean {
  const m = String(mail || '').trim().toLowerCase();
  return m.endsWith('@xavia.com.ar') || COPIA_INTERNA.some((x) => x.toLowerCase() === m);
}

// Columnas nuevas en la hoja Clientes (se agregan solas con asegurarColumna).
export const COL_ACTIVO = 'recordatorio_cobro';   // 'SI' para prender el recordatorio
export const COL_EMAIL = 'email_cobranza';        // si está vacío cae al `email` de siempre
export const COL_ANTIGUEDAD = 'recordatorio_antiguedad_dias';   // desde cuántos días se reclama
export const COL_ANTIGUEDAD_HASTA = 'recordatorio_antiguedad_hasta'; // hasta cuántos

// VENTANA de antigüedad por cliente, no solo un mínimo. El mínimo respeta el plazo de pago
// (a un cliente con 30 días no se le reclama una factura de anteayer); el máximo evita el
// problema real que apareció en la primera corrida: sin información de cobros, una factura
// de 50 días muy probablemente ya esté paga, y reclamarla queda mal.
//
// Mientras la app no sepa qué factura está paga, la ventana es la única defensa: se reclama
// una vez, en el momento en que tiene sentido, y después se deja de insistir.
// `direccionesDeMail` vive en lib/direccionesMail.ts, que no importa nada: tambien lo
// usan las facturas y los remitos. Se re-exporta para no tocar a quien ya lo pedia de aca.
export { direccionesDeMail } from './direccionesMail';

export const ANTIGUEDAD_DEFAULT = 7;

// ── Piso duro: una factura de ayer no se reclama nunca ──────────────────────────────
//
// `recordatorio_antiguedad_dias` quedó en 1 en trece clientes (Heroica, Pacheco, Pablito,
// Select Food, Refinería, La Esperanza, NAF, Redil, Locos X el Fuego, Villegas, Yunga y
// los dos Heroica). Con 1, la corrida reclama TODO lo impago hasta la factura de ayer
// inclusive, que es lo que se vio al mandarlo a mano: un estado de cuenta que le pide al
// cliente la mercadería que le entregamos el día anterior.
//
// Un 1 no es un plazo de pago, es un campo sin configurar. El plazo real es el del cliente
// —La Gallega 14, Dar 13— y hasta que estén cargados, el piso evita el reclamo absurdo.
// No se toca el valor en la planilla: el día que alguien ponga el plazo de verdad, manda
// el suyo. Esto solo levanta los que están por debajo de lo que puede ser un plazo real.
export const ANTIGUEDAD_MINIMA = 7;
export const ANTIGUEDAD_HASTA_DEFAULT = 14;

// La ventana mínima vive en lib/cobranzasVentana.ts (sin imports) porque también la usa
// el formulario de configuración, que es un componente de cliente.
export { VENTANA_MINIMA_DIAS, ventanaDemasiadoAngosta } from './cobranzasVentana';

// Tope de cuánto para atrás se mira. Una factura entra al recordatorio desde que cumple la
// antigüedad configurada y hasta este límite; más vieja que eso ya no es un recordatorio de
// rutina, es una gestión de cobranza aparte. El tope también evita que la primera corrida
// arrastre un año de comprobantes.
export const MAX_DIAS_ATRAS = 365;

// Cuánto se espera antes de reclamar una factura recién emitida. Sigue existiendo un
// mínimo —a nadie se le reclama una factura de anteayer— pero ya no hay máximo: el
// recordatorio pasó a ser un estado de cuenta con TODO lo que figura impago, no una
// selección de las que "todavía tiene sentido" reclamar.
//
// El máximo existía como defensa mientras la app no podía saber qué factura estaba paga:
// una de 50 días probablemente ya lo estaba y reclamarla quedaba mal. Esa defensa ahora
// está en otro lado y es mejor: se excluye lo que se cobró desde la app y lo que se marcó
// saldado a mano, y el mail le pide al cliente que avise si algo de lo que aparece ya lo
// pagó. Es más honesto pedir la corrección que esconder deuda real por las dudas.

// Datos bancarios del mail. Van en Configuracion para poder cambiarlos sin tocar código,
// pero arrancan cargados: un recordatorio de pago sin decir a dónde pagar no sirve.
export const CONFIG_DATOS_PAGO = 'cobranza_datos_pago';
export const DATOS_PAGO_DEFAULT = [
  'Titular: Xavia',
  'Banco: Brubank',
  'CBU: 1430001725045405490013',
  'Alias: xavia.life.srl',
  'Nº de cuenta: 2504540549001',
  'CUIT: 30-71840929-9',
].join('\n');

// Ventana para el saldo. 120 días cubre de sobra el ciclo de cobro de estos clientes sin
// pedirle a Xubio un año entero de comprobantes en cada corrida del cron.
export const DIAS_VENTANA_SALDO = 120;

const norm = (s: any) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');

const d = (f: string) => new Date(f + 'T12:00:00');
const iso = (dt: Date) => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
export function sumarDias(fecha: string, dias: number): string {
  const dt = d(fecha); dt.setDate(dt.getDate() + dias); return iso(dt);
}
const soloFecha = (v: any) => String(v || '').split(/[T ]/)[0];

export interface ClienteRecordatorio {
  id_control: string;
  nombre: string;      // para mostrar
  nombreXubio: string; // para matchear contra el comprobante
  email: string;
  antiguedadDias: number;  // desde qué antigüedad se reclama
  antiguedadHasta: number; // hasta qué antigüedad (más vieja que esto ya no se reclama)
}

// Clientes con el recordatorio prendido Y con mail a dónde mandarlo. Un cliente prendido
// sin mail se devuelve igual en `sinEmail` para poder avisarlo en pantalla en vez de que
// falle en silencio.
export function clientesConRecordatorio(clientes: ClienteVenta[]): { activos: ClienteRecordatorio[]; sinEmail: string[] } {
  const activos: ClienteRecordatorio[] = [];
  const sinEmail: string[] = [];
  for (const c of clientes) {
    const prendido = String((c as any)[COL_ACTIVO] || '').trim().toUpperCase() === 'SI';
    if (!prendido) continue;
    const nombre = c.nombre_display || c.nombre_xubio || c.id_control;
    // El fallback mira el RESULTADO, no si el campo tiene texto: un `email_cobranza` con
    // algo escrito que no es una dirección válida dejaba al cliente sin mail sin caer nunca
    // al general, porque el campo era "truthy".
    const propias = direccionesDeMail((c as any)[COL_EMAIL]);
    const destinos = (propias.length ? propias : direccionesDeMail(c.email))
      .filter((m) => !esDireccionNuestra(m));
    if (!destinos.length) {
      const teniaAlgo = direccionesDeMail((c as any)[COL_EMAIL] || c.email).length > 0;
      sinEmail.push(teniaAlgo ? `${nombre} (la ficha tiene una dirección nuestra, no la del cliente)` : nombre);
      continue;
    }
    const email = destinos.join(', ');
    const ant = Number((c as any)[COL_ANTIGUEDAD]);
    const antHasta = Number((c as any)[COL_ANTIGUEDAD_HASTA]);
    const desde = Math.max(ant > 0 ? ant : ANTIGUEDAD_DEFAULT, ANTIGUEDAD_MINIMA);
    // Si el "hasta" quedó mal cargado (vacío, o menor que el desde) se usa desde + 7: una
    // ventana invertida no reclamaría nada nunca, y eso es peor que un default razonable.
    activos.push({
      id_control: String(c.id_control).trim(), nombre, nombreXubio: c.nombre_xubio || nombre, email,
      antiguedadDias: desde,
      antiguedadHasta: antHasta > desde ? antHasta : desde + VENTANA_MINIMA_DIAS,
    });
  }
  return { activos, sinEmail };
}

export interface FacturaPendiente {
  numero: string;
  fecha: string;
  importe: number;            // lo que hay que pagar
  // Lo que dice el comprobante y las notas que lo bajaron, para mostrar la resta.
  importeFactura?: number;
  notasCredito?: { numero: string; importe: number; fecha: string; pago?: boolean }[];
}

export interface EnvioRecordatorio {
  cliente: ClienteRecordatorio;
  facturas: FacturaPendiente[];
  // Las que quedaron en cero por notas de crédito: se muestran, no se reclaman ni suman.
  canceladas?: FacturaCancelada[];
  total: number;
  saldoCliente: number | null; // facturado − cobrado en la ventana; null si no se pudo calcular
}

export interface EnvioOmitido {
  cliente: string;
  motivo: string;
  id_control?: string;
}

// Nombre del cliente en un comprobante de Xubio (viene como objeto o como string según
// el endpoint).
export function nombreClienteComprobante(c: any): string {
  const cl = c?.cliente;
  if (!cl) return '';
  return String(typeof cl === 'string' ? cl : (cl.nombre || cl.name || '')).trim();
}

// Saldo por cliente (normalizado) = facturado − lo que NOSOTROS dimos por cobrado.
//
// Antes restaba las cobranzas de Xubio. Dejó de hacerlo por la misma decisión que apagó el
// reparto automático (ver lib/facturasCliente.ts): lo que decide si una factura está
// cobrada es lo que registramos, no lo que se pueda deducir de la cuenta corriente de allá.
//
// La forma de restar cambia con eso. Una cobranza era un importe suelto que se restaba del
// saldo; lo nuestro son FACTURAS cerradas, así que no se restan: se saltean, igual que las
// saldadas a mano. Es más preciso, porque un cobro a cuenta de Xubio podía bajar el saldo
// de un cliente sin corresponder a ninguna factura en particular.
export function calcularSaldos(
  comprobantes: any[], cerradas?: Set<string>,
  // Facturas corregidas después de emitidas: la guarda de saldo tiene que mirar lo que hay
  // que cobrar, no lo que dice el comprobante. Si no, un cliente al que se le descontó
  // mercadería seguiría figurando en rojo por la diferencia y se le escribiría igual.
  ajustes?: Map<string, CorreccionFactura>,
  // Las notas de crédito que YA bajaron su factura puntual en `ajustes`. Restarlas otra vez
  // acá sería contarlas dos veces. Ver el comentario largo en `enviarRecordatorios`.
  ncYaImputadas?: Set<string>,
): Map<string, number> {
  const saldo = new Map<string, number>();
  for (const c of comprobantes) {
    const k = norm(nombreClienteComprobante(c));
    if (!k) continue;
    // Lo que ya está cerrado —cobrado desde la app, imputado a mano o dado por saldado— no
    // suma deuda: si no, la guarda de saldo seguiría viendo al cliente en rojo por una
    // factura que ya se decidió que está, y le seguiría escribiendo igual.
    if (cerradas?.has(claveComprobante(c?.numeroDocumento))) continue;
    const esNota = Number(c?.tipo) === 3;
    // Esta nota ya se descontó de la factura que acredita. Si además se restara del total,
    // el cliente figuraría pagando dos veces lo mismo.
    if (esNota && ncYaImputadas?.has(claveComprobante(c?.numeroDocumento))) continue;
    // Las notas de crédito (tipo 3) restan: si no, un cliente al que se le anuló una
    // factura figuraría debiendo algo que ya no debe.
    const signo = esNota ? -1 : 1;
    const aj = Number(c?.tipo) === 1 ? ajustes?.get(claveComprobante(c?.numeroDocumento)) : undefined;
    // Xubio devuelve las notas de crédito en NEGATIVO. Con el signo de arriba, menos por
    // menos daba más: la nota SUMABA deuda en vez de restarla. El signo lo pone el tipo.
    const crudo = Number(c?.importetotal) || 0;
    const bruto = esNota ? Math.abs(crudo) : crudo;
    saldo.set(k, (saldo.get(k) || 0) + signo * importeAReclamar(bruto, aj));
    // Crédito que sobró: una NC por MÁS que su factura deja la factura en cero —
    // `importeAReclamar` nunca baja de ahí— y ese excedente seguiría siendo plata a favor
    // del cliente. Sin esto se perdía, y el cliente figuraría debiendo de más.
    if (aj && aj.importeApp === undefined && aj.creditado > Math.round(bruto)) {
      saldo.set(k, (saldo.get(k) || 0) - (aj.creditado - Math.round(bruto)));
    }
  }
  return saldo;
}

// Qué recordatorios corresponde mandar hoy. Función pura: recibe todo ya leído.
// Días que hay que estirar el techo de la ventana porque se perdieron corridas. Con la
// corrida semanal y una ventana de 8 días, si un lunes no corre el cron, el lunes siguiente
// esas facturas ya tienen 7 días más y se caen del techo: se pierden para siempre
// (verificado simulando una corrida saltada — se perdían 6 de 60 facturas). Estirando el
// techo por los días de más que pasaron, entran igual. La primera corrida no estira nada:
// ahí no hay corrida anterior, y estirar arrastraría meses de comprobantes viejos.
export function diasDeAtraso(yaEnviados: RecordatorioCobro[], hoy: string, cadenciaDias = 7): number {
  const fechas = yaEnviados
    .map((r) => soloFecha(r.fecha_envio))
    .filter((f) => /^\d{4}-\d{2}-\d{2}$/.test(f))
    .sort();
  const ultima = fechas[fechas.length - 1];
  if (!ultima) return 0;
  return Math.max(0, diasEntre(ultima, hoy) - cadenciaDias);
}

export function diasEntre(desde: string, hasta: string): number {
  return Math.round((d(hasta).getTime() - d(desde).getTime()) / 86400000);
}

// Menos que esto no se reclama: son centavos de redondeo entre una factura y su nota de
// crédito. El 28-dic-2026 a La Gallega le llegó un "TOTAL A PAGAR: $1".
export const MINIMO_RECLAMO = 100;

export function calcularEnvios(
  hoy: string,
  clientes: ClienteRecordatorio[],
  comprobantes: any[],
  yaEnviados: RecordatorioCobro[],
  saldos: Map<string, number>,
  // Envío manual "insistir": se ignora el registro de lo ya reclamado. Nunca lo usa el
  // cron — el control de duplicados existe para que el automático no repita solo, no para
  // frenar a alguien que decide insistir a propósito.
  opciones: {
    ignorarYaReclamadas?: boolean;
    saldadas?: Set<string>;
    // Facturas ya imputadas desde la app. Ahora que el mail lista TODO lo impago, esta es
    // la defensa principal contra reclamar algo ya cobrado: antes alcanzaba con que cada
    // comprobante entrara en un solo recordatorio.
    cobradas?: Set<string>;
    // Facturas corregidas después de emitidas: ver lib/ajusteFactura.ts.
    ajustes?: Map<string, CorreccionFactura>;
    // Facturas que el cliente avisó que paga y todavía están en la bandeja sin imputar.
    // No están cobradas —la plata puede no haber entrado, o haber entrado a una caja que
    // nadie registró— pero reclamarlas es reclamar algo que el cliente ya contestó.
    // Ver lib/comprometidas.ts: el compromiso tiene fecha de vencimiento, así que esto
    // nunca esconde una factura para siempre.
    comprometidas?: Set<string>;
  } = {},
): { envios: EnvioRecordatorio[]; omitidos: EnvioOmitido[]; yaReclamadas: number; comprometidas: number } {
  let yaReclamadas = 0;
  let comprometidas = 0;
  const envios: EnvioRecordatorio[] = [];
  const omitidos: EnvioOmitido[] = [];

  for (const cliente of clientes) {
    const k = norm(cliente.nombreXubio);
    // Ventana de antigüedad: ni tan nuevas que todavía estén en plazo, ni tan viejas que lo
    // más probable es que ya estén pagas. El tope general (MAX_DIAS_ATRAS) queda de red por
    // si alguien configura una ventana enorme.
    // Solo el piso de antigüedad: se respeta el plazo de pago del cliente y de ahí para
    // atrás entra todo lo que siga impago, hasta el tope general.
    const hastaFecha = sumarDias(hoy, -cliente.antiguedadDias);
    const desdeFecha = sumarDias(hoy, -MAX_DIAS_ATRAS);
    // Primero por nombre y después por fecha, en dos pasos a propósito: así se puede
    // distinguir "no le encontramos NINGUNA factura" —que casi siempre es el nombre de
    // Xubio que no coincide— de "tiene facturas pero todavía están en plazo". Son dos
    // problemas muy distintos y en un solo filtro se veían igual: el cliente no aparecía.
    const todasDelCliente = comprobantes.filter((c) => {
      if (Number(c?.tipo) !== 1) return false; // solo facturas, no notas de crédito/débito
      return norm(nombreClienteComprobante(c)) === k;
    });
    if (!todasDelCliente.length) {
      omitidos.push({
        id_control: cliente.id_control, cliente: cliente.nombre,
        motivo: `no se encontró ninguna factura a nombre de "${cliente.nombreXubio}" en Xubio — revisá que el nombre coincida exactamente`,
      });
      continue;
    }
    const delCliente = todasDelCliente.filter((c) => {
      const f = soloFecha(c?.fecha);
      return f >= desdeFecha && f <= hastaFecha;
    });
    if (!delCliente.length) {
      const masNueva = todasDelCliente.map((c) => soloFecha(c?.fecha)).sort().pop() || '';
      omitidos.push({
        id_control: cliente.id_control, cliente: cliente.nombre,
        motivo: `sus ${todasDelCliente.length} factura(s) todavía están en plazo (no se reclama antes de ${cliente.antiguedadDias} días${masNueva ? `; la más reciente es del ${masNueva}` : ''})`,
      });
      continue;
    }

    const aFactura = (c: any) => {
        const numero = String(c?.numeroDocumento || '').trim();
        const aj = opciones.ajustes?.get(claveComprobante(numero));
        const aCobrar = importeAReclamar(Number(c?.importetotal) || 0, aj);
        return {
          numero,
          fecha: soloFecha(c?.fecha),
          // Lo que hay que cobrar, no lo que dice el comprobante: si la venta se corrigió
          // después de facturar, reclamar el importe de la factura es reclamarle al cliente
          // algo que los dos saben que no debe — y es el reclamo el que pierde autoridad.
          importe: aCobrar < MINIMO_RECLAMO ? 0 : aCobrar,
          importeFactura: Number(c?.importetotal) || 0,
          notasCredito: aj?.notas || [],
        };
    };
    const facturas = delCliente
      .map(aFactura)
      .filter((f) => {
        if (!f.numero) return false;
        const k = claveComprobante(f.numero);
        // ── Una factura acreditada entera no se reclama ───────────────────────────
        //
        // `importe` ya es lo que hay que cobrar, no lo que dice el comprobante. Cuando una
        // nota de crédito la cubre toda, eso da cero — y acá no había filtro, así que la
        // factura salía igual en el mail al cliente, con su importe original en el total.
        //
        // Pasó con Redil el 14-dic-2026: la A-00002-00001027 ($69.615 del 18/11) está
        // acreditada al 100% por la NC A-00002-00000066, la venta quedó en cero en la app,
        // y aun así se le mandó el reclamo por los $69.615 enteros. Reclamar algo que el
        // cliente sabe que no debe le saca autoridad a todo el resto del mail.
        if (!(f.importe > 0)) { yaReclamadas++; return false; }
        // Lo que ya se cobró —imputado desde la app o dado por saldado a mano— no se
        // reclama nunca. Se cuenta aparte para poder decir cuántas se dejaron afuera.
        if (opciones.cobradas?.has(k) || opciones.saldadas?.has(k)) { yaReclamadas++; return false; }
        // Avisada y todavía sin imputar. Se cuenta aparte de las cobradas porque no es lo
        // mismo: ésta sigue abierta y alguien tiene que cerrarla. Que no se reclame es una
        // decisión con fecha de caducidad, no un cierre.
        if (opciones.comprometidas?.has(k)) { comprometidas++; return false; }
        return true;
      })
      .sort((a, b) => a.fecha.localeCompare(b.fecha));
    if (!facturas.length) {
      omitidos.push({
        id_control: cliente.id_control, cliente: cliente.nombre,
        motivo: comprometidas > 0
          ? `sus ${delCliente.length} factura(s) del período ya están cobradas, saldadas o avisadas por el cliente y esperando imputación`
          : `sus ${delCliente.length} factura(s) del período ya están cobradas o marcadas como saldadas`,
      });
      continue;
    }

    // Guarda de saldo: si el cliente está al día en la ventana, no se le escribe. No
    // prueba que ESTA factura esté paga (Xubio no lo dice), pero evita el caso feo de
    // reclamarle a alguien que no debe nada.
    const saldo = saldos.has(k) ? Math.round(saldos.get(k)!) : null;
    if (saldo !== null && saldo <= 0) {
      omitidos.push({ id_control: cliente.id_control, cliente: cliente.nombre, motivo: `sin saldo pendiente (facturado − cobrado = $${saldo.toLocaleString('es-AR')} en los últimos ${DIAS_VENTANA_SALDO} días)` });
      continue;
    }

    const canceladas = canceladasPorNotas(
      todasDelCliente.map(aFactura).filter((f) => {
        const n = claveComprobante(f.numero);
        return !opciones.cobradas?.has(n) && !opciones.saldadas?.has(n);
      }),
      facturas, hoy,
    );

    envios.push({
      cliente,
      facturas,
      canceladas,
      total: facturas.reduce((a, f) => a + f.importe, 0),
      saldoCliente: saldo,
    });
  }
  return { envios, omitidos, yaReclamadas, comprometidas };
}

const fmtMoneda = (n: number) => '$' + Math.round(n).toLocaleString('es-AR');
const fmtFecha = (f: string) => { const [y, m, dd] = f.split('-'); return `${dd}/${m}/${y}`; };

// El nombre del cliente va en el asunto: para el cliente es normal verlo, y para la copia
// que llega a administración es lo que permite distinguir un recordatorio de otro sin
// abrirlos (un lunes salen varios).
export function asuntoRecordatorio(envio: EnvioRecordatorio): string {
  const n = envio.facturas.length;
  const detalle = n === 1 ? `Factura ${envio.facturas[0].numero}` : `${n} comprobantes`;
  return `Estado de cuenta — ${envio.cliente.nombre} — ${detalle} — Xavia`;
}

// Una nota puede repartirse entre varias facturas. El cliente tiene un papel con un solo
// importe, así que cuando va una parte se dice, con el total al lado para que lo encuentre.
function totalesDeNotas(envio: EnvioRecordatorio): Map<string, { total: number; veces: number }> {
  const m = new Map<string, { total: number; veces: number }>();
  for (const f of [...envio.facturas, ...(envio.canceladas || [])]) {
    for (const n of f.notasCredito || []) {
      const x = m.get(n.numero) || { total: 0, veces: 0 };
      m.set(n.numero, { total: x.total + n.importe, veces: x.veces + 1 });
    }
  }
  return m;
}
function parteDe(numero: string, totales: ReturnType<typeof totalesDeNotas>): string {
  const t = totales.get(numero);
  return t && t.veces > 1 ? ` (parte de ${fmtMoneda(t.total)})` : '';
}
const TITULO_CANCELADAS = 'Ya canceladas con notas de crédito (no se deben, van para su control)';

const rotuloResta = (r: RestaFactura, totales: ReturnType<typeof totalesDeNotas>) => r.tipo === 'nota'
  ? `Nota de crédito ${r.numero}${r.fecha ? ` del ${fmtFecha(r.fecha)}` : ''}${parteDe(r.numero, totales)}`
  : r.tipo === 'pago' ? `Pago a cuenta${r.fecha ? ` del ${fmtFecha(r.fecha)}` : ''}`
  : 'Ajuste acordado';
const montoResta = (r: RestaFactura) => `${r.importe < 0 ? '+' : '−'} ${fmtMoneda(Math.abs(r.importe))}`;

export function cuerpoRecordatorioHtml(envio: EnvioRecordatorio, datosPago: string): string {
  // Los días que lleva cada factura. Es el dato que convierte un listado en un reclamo:
  // "A-0002-00917 por $294.206" se lee como un recordatorio, "hace 38 días" se lee como lo
  // que es. Y el que recibe el mail puede priorizar sin tener que sacar la cuenta.
  const hoyISO = fechaArgentinaHoy();
  const totales = totalesDeNotas(envio);
  const filas = envio.facturas.map((f) => {
    const d = diasEntre(f.fecha, hoyISO);
    // La factura va por lo que dice, y abajo lo que se le resta. El cliente compara contra
    // el papel: un importe distinto y sin explicación se lee como un error nuestro.
    const { bruto, restas } = restasDeFactura(f);
    const filasResta = restas.map((r) => `<tr style="color:#6d28d9">
      <td colspan="3" style="padding:5px 12px 5px 26px;border-bottom:1px solid #eee">${rotuloResta(r, totales)}</td>
      <td style="padding:5px 12px;border-bottom:1px solid #eee;text-align:right">${montoResta(r)}</td>
    </tr>`).join('');
    return `<tr>
      <td style="padding:7px 12px;border-bottom:1px solid #eee">${f.numero}</td>
      <td style="padding:7px 12px;border-bottom:1px solid #eee">${fmtFecha(f.fecha)}</td>
      <td style="padding:7px 12px;border-bottom:1px solid #eee;text-align:right;color:${d >= 30 ? '#b91c1c' : '#6b7280'};font-weight:${d >= 30 ? '700' : '400'}">${d > 0 ? `${d} días` : 'hoy'}</td>
      <td style="padding:7px 12px;border-bottom:1px solid #eee;text-align:right">${fmtMoneda(bruto)}</td>
    </tr>${filasResta}`;
  }).join('');
  const canceladas = (envio.canceladas || []).map((f) => `<tr>
      <td style="padding:5px 12px">${f.numero}</td>
      <td style="padding:5px 12px">${fmtFecha(f.fecha)}</td>
      <td style="padding:5px 12px;text-align:right">${fmtMoneda(f.importeFactura)}</td>
    </tr>${f.notasCredito.map((n) => `<tr style="color:#6d28d9">
      <td colspan="2" style="padding:3px 12px 3px 26px">Nota de crédito ${n.numero}${n.fecha ? ` del ${fmtFecha(n.fecha)}` : ''}${parteDe(n.numero, totales)}</td>
      <td style="padding:3px 12px;text-align:right">− ${fmtMoneda(n.importe)}</td>
    </tr>`).join('')}`).join('');
  const pago = datosPago.split('\n').filter(Boolean)
    .map((l) => `<p style="margin:0;font-size:13px;color:#111">${l}</p>`).join('');
  return `
  <div style="font-family:system-ui,Arial,sans-serif;color:#111;max-width:560px">
    <p style="font-size:14px">Hola, ¿cómo están?</p>
    <p style="font-size:14px">
      Les enviamos el detalle de ${envio.facturas.length === 1 ? 'el comprobante que nos figura pendiente' : 'los comprobantes que nos figuran pendientes'} de pago:
    </p>
    <table style="border-collapse:collapse;width:100%;font-size:13px;margin:14px 0">
      <thead><tr style="background:#f5f5f5">
        <th style="padding:7px 12px;text-align:left">Comprobante</th>
        <th style="padding:7px 12px;text-align:left">Fecha</th>
        <th style="padding:7px 12px;text-align:right">Antigüedad</th>
        <th style="padding:7px 12px;text-align:right">Importe</th>
      </tr></thead>
      <tbody>${filas}</tbody>
      <tfoot><tr>
        <td colspan="3" style="padding:8px 12px;font-weight:700">Total a pagar</td>
        <td style="padding:8px 12px;text-align:right;font-weight:800">${fmtMoneda(envio.total)}</td>
      </tr></tfoot>
    </table>
    ${canceladas ? `<p style="margin:14px 0 4px;font-size:12px;font-weight:700;color:#6b7280">${TITULO_CANCELADAS}</p>
    <table style="border-collapse:collapse;width:100%;font-size:12px;color:#6b7280;margin:0 0 14px"><tbody>${canceladas}</tbody></table>` : ''}
    ${pago ? `<div style="background:#f9fafb;border:1px solid #e5e7eb;border-radius:8px;padding:12px 14px;margin:14px 0">
      <p style="margin:0 0 6px;font-size:12px;font-weight:700;color:#6b7280;text-transform:uppercase">Datos para transferir</p>
      ${pago}
    </div>` : ''}
    <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:12px 14px;margin:14px 0">
      <p style="margin:0;font-size:13px;color:#92400e;line-height:1.55">
        <strong>Si alguno de estos comprobantes ya está pagado, por favor envíennos el comprobante de pago</strong>
        respondiendo este correo, así lo registramos y lo sacamos del listado. Este detalle sale de nuestros
        registros y puede no tener impactado algún pago reciente.
      </p>
    </div>
    <p style="font-size:13px;color:#374151">
      Ante cualquier consulta, respondan este mismo correo.
    </p>
    <p style="font-size:13px;color:#374151">Muchas gracias,<br><strong>Administración — Xavia</strong></p>
  </div>`;
}

export function cuerpoRecordatorioTexto(envio: EnvioRecordatorio, datosPago: string): string {
  const L: string[] = ['Hola, ¿cómo están?', ''];
  L.push(`Les enviamos el detalle de ${envio.facturas.length === 1 ? 'el comprobante que nos figura pendiente' : 'los comprobantes que nos figuran pendientes'} de pago:`);
  // La versión en texto lleva la misma antigüedad que el HTML: es la que ve quien tiene el
  // correo en texto plano, y una de las dos sin el dato sería otra vez dos versiones del
  // mismo mail diciendo cosas distintas.
  const hoyTxt = fechaArgentinaHoy();
  const totales = totalesDeNotas(envio);
  for (const f of envio.facturas) {
    const d = diasEntre(f.fecha, hoyTxt);
    const { bruto, restas } = restasDeFactura(f);
    L.push(`  ${f.numero} · ${fmtFecha(f.fecha)} · ${d > 0 ? `${d} días` : 'hoy'} · ${fmtMoneda(bruto)}`);
    for (const r of restas) L.push(`      ${rotuloResta(r, totales)}: ${montoResta(r)}`);
  }
  L.push(`  TOTAL A PAGAR: ${fmtMoneda(envio.total)}`, '');
  if (envio.canceladas?.length) {
    L.push(`${TITULO_CANCELADAS}:`);
    for (const f of envio.canceladas) {
      L.push(`  ${f.numero} · ${fmtFecha(f.fecha)} · ${fmtMoneda(f.importeFactura)}`);
      for (const n of f.notasCredito) L.push(`      Nota de crédito ${n.numero}${n.fecha ? ` del ${fmtFecha(n.fecha)}` : ''}${parteDe(n.numero, totales)}: − ${fmtMoneda(n.importe)}`);
    }
    L.push('');
  }
  if (datosPago.trim()) { L.push('Datos para transferir:'); for (const l of datosPago.split('\n').filter(Boolean)) L.push('  ' + l); L.push(''); }
  L.push('IMPORTANTE: si alguno de estos comprobantes ya está pagado, por favor envíennos el');
  L.push('comprobante de pago respondiendo este correo, así lo registramos y lo sacamos del');
  L.push('listado. Este detalle sale de nuestros registros y puede no tener impactado algún');
  L.push('pago reciente.', '');
  L.push('Ante cualquier consulta, respondan este mismo correo.', '', 'Muchas gracias,', 'Administración — Xavia');
  return L.join('\n');
}

export async function enviarMail(args: { to: string[]; cc?: string[]; asunto: string; html: string; texto: string }): Promise<{ ok: boolean; error?: string; id?: string }> {
  if (!process.env.RESEND_API_KEY) return { ok: false, error: 'RESEND_API_KEY no configurada' };
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'Administración Xavia <administracion@xavia.com.ar>',
        reply_to: 'administracion@xavia.com.ar',
        to: args.to,
        cc: args.cc && args.cc.length ? args.cc : undefined,
        subject: args.asunto,
        html: args.html,
        text: args.texto,
      }),
    });
    if (!res.ok) {
      const err: any = await res.json().catch(() => ({}));
      return { ok: false, error: err?.message || `HTTP ${res.status}` };
    }
    // El id que devuelve Resend es lo único que permite después buscar ese envío en su panel
    // y ver si entró, si rebotó o si quedó en spam.
    const data: any = await res.json().catch(() => ({}));
    return { ok: true, id: data?.id };
  } catch (e: any) {
    return { ok: false, error: e?.message || 'error de red' };
  }
}

export interface ResultadoCorrida {
  ok: boolean;
  enviados: number;
  omitidos: EnvioOmitido[];
  sinEmail: string[];
  errores: string[];
  // `email` para poder VER a dónde va cada uno antes de mandar, que es lo único que
  // habría mostrado el problema de La Esperanza sin tener que abrir el mail.
  detalle: { cliente: string; email: string; comprobantes: string; total: number }[];
  // Facturas que quedaron afuera por haberse reclamado antes. Permite decir con precisión
  // por qué no sale nada, en vez del ambiguo "o ya se reclamaron todas".
  yaReclamadas: number;
  // Las que quedaron afuera porque el cliente avisó que las paga y el aviso sigue en la
  // bandeja. Separadas de yaReclamadas a propósito: éstas siguen abiertas.
  comprometidas: number;
}

// ── Reclamo manual ────────────────────────────────────────────────────────────────────
//
// Reclamo puntual: se eligen el cliente y las facturas a mano y se manda. No pasa por la
// ventana de antigüedad, ni por el guardián de saldo, ni por el registro de duplicados —
// y está bien que no pase: esas tres defensas existen para que el envío AUTOMÁTICO no
// mande cualquier cosa sola. Acá alguien está mirando la lista de facturas y eligiendo
// cuáles reclamar, que es una garantía mejor que las tres juntas.
//
// Igual queda registrado en la misma hoja que los automáticos (con el mail del admin en
// vez de 'cron'), así el historial es uno solo y estas facturas cuentan como reclamadas
// para las corridas siguientes.
export async function enviarReclamoManual(args: {
  idControl: string;
  facturas: FacturaPendiente[];
  canceladas?: FacturaCancelada[];
  usuario: string;
}): Promise<{ ok: boolean; error?: string; enviadoA?: string; total?: number }> {
  if (!args.facturas.length) return { ok: false, error: 'No elegiste ninguna factura.' };
  try {
    await asegurarHoja(HOJA_RECORDATORIOS, HEADERS_RECORDATORIOS);
    const [clientesRaw, previos, configRows] = await Promise.all([
      readSheet<ClienteVenta>('Clientes'),
      readSheet<RecordatorioCobro>(HOJA_RECORDATORIOS).catch(() => []),
      readSheet<{ clave: string; valor: any }>('Configuracion').catch(() => []),
    ]);
    const cli = clientesRaw.find((c) => String(c.id_control).trim() === String(args.idControl).trim());
    if (!cli) return { ok: false, error: 'No se encontró el cliente.' };

    const nombre = cli.nombre_display || cli.nombre_xubio || cli.id_control;
    const destinos = direccionesDeMail((cli as any)[COL_EMAIL] || cli.email);
    if (!destinos.length) {
      return { ok: false, error: `${nombre} no tiene un mail válido cargado (ni de cobranzas ni el general).` };
    }
    const email = destinos.join(', ');

    const datosPagoFila = configRows.find((r) => String(r.clave).trim() === CONFIG_DATOS_PAGO);
    const datosPago = String(datosPagoFila?.valor || '').trim() || DATOS_PAGO_DEFAULT;

    const facturas = [...args.facturas].sort((a, b) => a.fecha.localeCompare(b.fecha));
    const envio: EnvioRecordatorio = {
      cliente: { id_control: String(cli.id_control).trim(), nombre, nombreXubio: cli.nombre_xubio || nombre, email, antiguedadDias: 0, antiguedadHasta: 0 },
      facturas,
      canceladas: args.canceladas || [],
      total: facturas.reduce((a, f) => a + f.importe, 0),
      saldoCliente: null,
    };

    const r = await enviarMail({
      to: destinos,
      cc: COPIA_INTERNA,
      asunto: asuntoRecordatorio(envio),
      html: cuerpoRecordatorioHtml(envio, datosPago),
      texto: cuerpoRecordatorioTexto(envio, datosPago),
    });

    const seq = previos.reduce((acc, x) => Math.max(acc, parseInt(String(x.id_recordatorio).replace(/\D/g, ''), 10) || 0), 0) + 1;
    await appendRowObj(HOJA_RECORDATORIOS, {
      id_recordatorio: `RC-${String(seq).padStart(5, '0')}`,
      fecha_envio: new Date().toISOString(),
      id_control: envio.cliente.id_control,
      cliente: nombre,
      comprobantes: facturas.map((f) => f.numero).join(', '),
      importe: Math.round(envio.total),
      fecha_factura: facturas[0]?.fecha || '',
      destinatarios: [email, ...COPIA_INTERNA].join(', '),
      estado: r.ok ? 'enviado' : 'error',
      detalle: r.ok ? 'reclamo manual' : String(r.error || ''),
      usuario: args.usuario,
    });

    if (!r.ok) return { ok: false, error: r.error };
    return { ok: true, enviadoA: email, total: envio.total };
  } catch (e: any) {
    return { ok: false, error: e?.message || 'error inesperado' };
  }
}

// Corrida diaria. `soloSimular` arma todo y no manda nada — para la vista previa de la
// pantalla, donde hay que poder ver qué saldría sin que le llegue nada al cliente.
export async function correrRecordatoriosCobro(
  { soloSimular = false, usuario = 'cron', hoy = fechaArgentinaHoy(), soloCliente = '', reclamarDeNuevo = false }:
  { soloSimular?: boolean; usuario?: string; hoy?: string; soloCliente?: string; reclamarDeNuevo?: boolean } = {},
): Promise<ResultadoCorrida> {
  const base: ResultadoCorrida = { ok: true, enviados: 0, omitidos: [], sinEmail: [], errores: [], detalle: [], yaReclamadas: 0, comprometidas: 0 };
  try {
    await asegurarHoja(HOJA_RECORDATORIOS, HEADERS_RECORDATORIOS);
    for (const col of [COL_ACTIVO, COL_EMAIL, COL_ANTIGUEDAD, COL_ANTIGUEDAD_HASTA]) await asegurarColumna('Clientes', col);

    const [clientesRaw, previos, configRows] = await Promise.all([
      readSheet<ClienteVenta>('Clientes'),
      readSheet<RecordatorioCobro>(HOJA_RECORDATORIOS).catch(() => []),
      readSheet<{ clave: string; valor: any }>('Configuracion').catch(() => []),
    ]);
    const { activos: todosActivos, sinEmail } = clientesConRecordatorio(clientesRaw);
    base.sinEmail = sinEmail;
    // Envío puntual a un cliente: mismas reglas que la corrida semanal (ventana de
    // antigüedad, saldo, sin repetir lo ya reclamado), solo que para uno solo. No se saltea
    // ninguna defensa por ser manual — justamente es cuando más fácil es equivocarse.
    // Comparación como TEXTO a propósito: readSheet convierte los valores que parecen
    // número, así que un id_control "4" en la planilla llega como 4 (number) y el de la URL
    // como "4" (string). Con === estricto nunca coincidían y el envío puntual decía que el
    // cliente no estaba activo cuando sí lo estaba.
    const activos = soloCliente
      ? todosActivos.filter((c) => String(c.id_control).trim() === String(soloCliente).trim())
      : todosActivos;
    if (!activos.length) {
      if (soloCliente) base.errores.push('Ese cliente no tiene el recordatorio activo o no tiene mail cargado.');
      return { ...base, ok: !soloCliente };
    }

    const datosPagoFila = configRows.find((r) => String(r.clave).trim() === CONFIG_DATOS_PAGO);
    const datosPago = String(datosPagoFila?.valor || '').trim() || DATOS_PAGO_DEFAULT;

    // Una sola ventana de comprobantes sirve para las dos cosas: armar el estado de cuenta
    // y calcular el saldo de cada cliente. Va hasta MAX_DIAS_ATRAS porque el mail ahora
    // lista todo lo impago, no solo lo que entraba en una ventana de antigüedad.
    const desde = sumarDias(hoy, -MAX_DIAS_ATRAS);
    const [comprobantesXubio, saldadasFilas, cobrosApp, edicionesCobranzas, bandeja, excluidos] = await Promise.all([
      getComprobantes(desde, hoy),
      leerSaldadas(),
      readSheet<CobroRegistrado>(HOJA_COBROS).catch(() => []),
      leerEdiciones(),
      readSheet<ItemBandeja>(HOJA_BANDEJA).catch(() => [] as ItemBandeja[]),
      leerExcluidos(),
    ]);
    // Lo que alguien sacó de la cuenta a mano tampoco se le reclama al cliente. Las pantallas
    // ya lo respetaban (comprobantesParaMirar) y este mail, que le pregunta a Xubio directo, no.
    const sacados = mapaExcluidos(excluidos);
    const comprobantes = comprobantesXubio.filter((c: any) => !sacados.has(claveComprobante(c?.numeroDocumento)));
    // Lo que no se reclama: lo dado por saldado a mano y lo ya imputado desde la app. Es
    // el caso que más quema la confianza en el recordatorio automático — reclamarle a un
    // cliente una factura que ya pagó— y ahora que el mail lista todo lo impago, es la
    // única defensa que queda.
    const saldadas = numerosSaldados(saldadasFilas);
    const cobradas = new Set<string>();
    for (const c of cobrosApp) {
      if (String(c?.estado) === 'anulado') continue;
      for (const n of String(c?.comprobantes || '').split(',')) {
        const k = claveComprobante(n);
        if (k) cobradas.add(k);
      }
    }
    // Y lo imputado a mano sobre un cobro que ya estaba en Xubio. Es el caso más común de
    // todos —el cobro entró por transferencia y se cargó directo allá— y hasta acá no
    // contaba: alguien decía en la app qué factura pagaba ese cobro y el recordatorio del
    // lunes la reclamaba igual.
    for (const k of imputacionesManuales(edicionesCobranzas, claveComprobante).porFactura.keys()) {
      cobradas.add(k);
    }
    // Lo que el cliente avisó que paga y sigue esperando en la bandeja. No es un cobro
    // —puede no haber entrado, o haber entrado a una caja que nadie registró— pero
    // reclamarlo es reclamar algo que el cliente ya contestó. El compromiso caduca solo a
    // los DIAS_GRACIA_COMPROMISO, así que esto no puede tapar una factura para siempre.
    const { cubiertas } = comprometidasDeBandeja(bandeja, hoy, claveComprobante);
    // ── Las NC bajan la FACTURA que acreditan, no un total abstracto ──────────────
    //
    // Esto estaba al revés y le costó un reclamo mal mandado a Redil.
    //
    // Antes: a `correccionesPorFactura` se le pasaban como "ya restadas" todas las notas
    // que estuvieran en los comprobantes de Xubio, para que no se contaran dos veces —
    // porque `calcularSaldos` las resta del total del cliente. El razonamiento es correcto
    // para el TOTAL y falso para la LISTA: el saldo del cliente bajaba, pero la factura que
    // la nota acredita seguía figurando por su importe entero, y el mail la reclama factura
    // por factura. La plata se restaba en un lugar donde nadie la mira y no se restaba
    // donde sí.
    //
    // Caso real (14-dic-2026): la A-00002-00001027 de Redil, $69.615, acreditada al 100%
    // por la NC A-00002-00000066. Redil recibió el reclamo por los $69.615 enteros.
    //
    // Ahora: la nota baja SIEMPRE su factura, usando el importe con IVA que figura en
    // Xubio —que es el que el cliente descuenta de verdad, ver `totalesDeNotasEnXubio`— y
    // las que quedaron imputadas a una factura se le pasan a `calcularSaldos` para que no
    // las vuelva a restar del total. Cada peso se cuenta una vez, y en el lugar donde se
    // mira.
    //
    // Y las que no dicen de qué factura son se descuentan solas, igual que en la pantalla
    // (ver lib/notasAplicadas.ts). Se importa acá adentro porque ese módulo usa a este.
    const { correccionesConNotas } = await import('./notasAplicadas');
    const { cobranzasParaMirar } = await import('./xubioLectura');
    const [ajustesRaw, notasRaw, cobranzas] = await Promise.all([leerAjustes(), leerNotas(), cobranzasParaMirar(desde, hoy)]);
    const ajustes = correccionesConNotas({
      clientes: clientesRaw, comps: comprobantes, cobranzas, saldadas: saldadasFilas, ajustes: ajustesRaw,
      notas: notasRaw, ediciones: edicionesCobranzas, cobrosApp, hoy,
    });
    // Ninguna nota se resta aparte del total: o ya bajó su factura, o el cliente ya la
    // descontó en un pago viejo, y restarla de nuevo haría parecer que no debe.
    const ncYaImputadas = new Set<string>(
      comprobantes.filter((c: any) => Number(c?.tipo) === 3).map((c: any) => claveComprobante(c?.numeroDocumento)),
    );
    // Cerradas = todo lo que NOSOTROS decidimos: cobrado desde la app, imputado a mano o
    // dado por saldado. Es el mismo conjunto que decide a quién no se le reclama, así que
    // la guarda de saldo y el filtro de facturas no pueden contradecirse.
    const cerradas = new Set<string>([...saldadas, ...cobradas]);
    const saldos = calcularSaldos(comprobantes, cerradas, ajustes, ncYaImputadas);
    // Insistir solo tiene sentido en el envío puntual: en la corrida completa reclamaría
    // de nuevo todo a todo el mundo.
    const { envios, omitidos, yaReclamadas, comprometidas } = calcularEnvios(hoy, activos, comprobantes, previos, saldos, {
      ignorarYaReclamadas: reclamarDeNuevo && !!soloCliente,
      saldadas,
      cobradas,
      ajustes,
      comprometidas: new Set(cubiertas.keys()),
    });
    base.omitidos = omitidos;
    base.yaReclamadas = yaReclamadas;
    base.comprometidas = comprometidas;

    let seq = previos.reduce((acc, r) => Math.max(acc, parseInt(String(r.id_recordatorio).replace(/\D/g, ''), 10) || 0), 0);

    // ── Por qué esto ya no escribe la planilla adentro del loop ──────────────────────
    //
    // Antes cada cliente eran DOS viajes en serie: mandar el mail y después escribir una
    // fila en la hoja. Con quince clientes son treinta idas y vueltas una atrás de la otra,
    // y la pantalla se queda en "Enviando…" casi un minuto. (Marcos, 12-dic-2026: "fijate
    // pq tarda tanto en enviarse".)
    //
    // El append de la hoja es el caro y el que no hace falta hacer de a uno: se junta todo
    // y se escribe en UNA sola llamada al final, igual que ya se hacía con los omitidos.
    // Los mails siguen de a uno a propósito: el proveedor limita los envíos por segundo y
    // mandarlos todos juntos haría rebotar los últimos, que es peor que tardar.
    //
    // El orden importa: primero los mails, después el registro. Si la función se cortara en
    // el medio quedarían mails mandados sin registrar, y el que corre de nuevo los manda
    // dos veces. Por eso el registro va igual aunque algún mail falle —abajo no hay ningún
    // return en el medio— y por eso no se escribe antes de mandar.
    const aRegistrar: any[] = [];
    for (const envio of envios) {
      const numeros = envio.facturas.map((f) => f.numero).join(', ');
      base.detalle.push({ cliente: envio.cliente.nombre, email: envio.cliente.email, comprobantes: numeros, total: envio.total });
      if (soloSimular) continue;

      const r = await enviarMail({
        to: direccionesDeMail(envio.cliente.email),
        cc: COPIA_INTERNA,
        asunto: asuntoRecordatorio(envio),
        html: cuerpoRecordatorioHtml(envio, datosPago),
        texto: cuerpoRecordatorioTexto(envio, datosPago),
      });
      seq++;
      aRegistrar.push({
        id_recordatorio: `RC-${String(seq).padStart(5, '0')}`,
        fecha_envio: new Date().toISOString(),
        id_control: envio.cliente.id_control,
        cliente: envio.cliente.nombre,
        comprobantes: numeros,
        importe: Math.round(envio.total),
        fecha_factura: envio.facturas[0]?.fecha || '',
        destinatarios: [envio.cliente.email, ...COPIA_INTERNA].join(', '),
        estado: r.ok ? 'enviado' : 'error',
        detalle: r.ok ? (envio.saldoCliente !== null ? `saldo del cliente: $${envio.saldoCliente.toLocaleString('es-AR')}` : '') : String(r.error || ''),
        usuario,
      });
      if (r.ok) base.enviados++;
      else base.errores.push(`${envio.cliente.nombre}: ${r.error}`);
    }
    if (aRegistrar.length) {
      // Si esto falla, los mails YA salieron: no puede tirar el error para arriba y
      // dejarlo como "no se envió nada", porque la próxima corrida los mandaría de nuevo.
      try { await appendRowsObj(HOJA_RECORDATORIOS, aRegistrar); }
      catch (e: any) {
        base.errores.push(`Los mails salieron pero no se pudieron registrar en la planilla (${e?.message || 'error'}). No vuelvas a correrlo hoy: se reclamaría dos veces.`);
      }
    }

    // Los que NO recibieron recordatorio, con el motivo, en la misma hoja que los enviados:
    // es la única forma de que se vean después de una corrida automática. En una simulación
    // no se escribe nada — simular no deja rastro, para eso es.
    if (!soloSimular && omitidos.length) {
      const filas = omitidos.map((o, i) => ({
        id_recordatorio: `RC-${String(seq + i + 1).padStart(5, '0')}`,
        fecha_envio: new Date().toISOString(),
        id_control: o.id_control || '',
        cliente: o.cliente,
        comprobantes: '',
        importe: 0,
        fecha_factura: '',
        destinatarios: '',
        estado: 'omitido',
        detalle: o.motivo,
        usuario,
      }));
      seq += filas.length;
      // En un solo write: son varias filas por corrida y la hoja tiene límite de escrituras
      // por minuto.
      await appendRowsObj(HOJA_RECORDATORIOS, filas);
    }

    base.ok = base.errores.length === 0;
    return base;
  } catch (e: any) {
    return { ...base, ok: false, errores: [e?.message || 'error inesperado'] };
  }
}
