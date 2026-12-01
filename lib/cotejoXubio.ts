// ── Cotejar lo facturado: la app contra Xubio ────────────────────────────────────────
//
// Pedido de Marcos (1-dic-2026), mirando Rosental de los dos lados: la app mostraba ocho
// facturas y Xubio nueve, y la que faltaba había que encontrarla comparando dos listas a
// ojo, número por número.
//
// Hay un control diario que hace algo parecido (ver lib/controlDiarioXubio.ts) pero mira
// otra cosa: las que la app EMITIÓ en los últimos días, para avisar que una no llegó. Esto
// es para revisar hacia atrás, por cliente y por el rango que uno quiera, y vive en la
// pantalla donde se mira la facturación.
//
// Las tres situaciones que separa, que piden cosas distintas:
//
//  · Solo en la app: el número está escrito en una venta y Xubio no lo tiene. O la factura
//    no existe —y hay mercadería entregada sin facturar— o el número quedó mal escrito.
//  · Solo en Xubio: se facturó algo que la app no tiene. No está en el resultado, ni en la
//    deuda del cliente, ni en el reclamo del lunes.
//  · Con otra fecha: está en los dos lados pero el comprobante salió con otro día. No es un
//    error: al facturar atrasado, la correlatividad del punto de venta manda. Se informa
//    porque es lo que hace que una factura "no aparezca" cuando se la busca por su día.

import { claveComprobante } from './comprobantes';

export interface FacturaApp {
  numero: string;
  fecha: string;       // la de la venta
  idControl: string;
  cliente: string;
}

export interface FacturaXubio {
  numero: string;
  fecha: string;
  cliente: string;
  importe: number;
}

export interface Cotejo {
  desde: string;
  hasta: string;
  enAmbas: number;
  soloEnApp: FacturaApp[];
  soloEnXubio: FacturaXubio[];
  fechaDistinta: { numero: string; cliente: string; enApp: string; enXubio: string }[];
  // Las claves de las que faltan en Xubio, para poder marcar la fila en la pantalla sin
  // volver a comparar del lado del navegador.
  clavesSoloEnApp: string[];
}

const soloDia = (v: any) => String(v || '').split(/[T ]/)[0];

export function cotejar(args: {
  app: FacturaApp[];
  xubio: any[];
  desde: string;
  hasta: string;
}): Cotejo {
  const { desde, hasta } = args;
  const enRango = (f: string) => !!f && f >= desde && f <= hasta;

  // Del lado de Xubio, solo FACTURAS. Una nota de crédito no tiene por qué estar escrita
  // en una venta, y listarlas acá llenaría el control de cosas que están bien.
  const xubio = (args.xubio || [])
    .filter((c: any) => Number(c?.tipo) === 1 && enRango(soloDia(c?.fecha)))
    .map((c: any): FacturaXubio & { clave: string } => ({
      clave: claveComprobante(c?.numeroDocumento),
      numero: String(c?.numeroDocumento || ''),
      fecha: soloDia(c?.fecha),
      cliente: String(c?.cliente?.nombre || ''),
      importe: Math.round(Number(c?.importetotal) || 0),
    }))
    .filter((c) => c.clave);

  // Del lado de la app, un comprobante puede estar en varias filas de venta: es UNA
  // factura con varios renglones. Se queda la fecha más vieja, que es cuando salió la
  // mercadería.
  const porClaveApp = new Map<string, FacturaApp>();
  for (const f of args.app || []) {
    const clave = claveComprobante(f.numero);
    const fecha = soloDia(f.fecha);
    if (!clave || !enRango(fecha)) continue;
    const ya = porClaveApp.get(clave);
    if (!ya) porClaveApp.set(clave, { ...f, fecha });
    else if (fecha < ya.fecha) ya.fecha = fecha;
  }

  const porClaveXubio = new Map(xubio.map((c) => [c.clave, c]));

  const soloEnApp: FacturaApp[] = [];
  const fechaDistinta: Cotejo['fechaDistinta'] = [];
  let enAmbas = 0;
  for (const [clave, f] of porClaveApp) {
    const c = porClaveXubio.get(clave);
    if (!c) { soloEnApp.push(f); continue; }
    enAmbas++;
    if (c.fecha && f.fecha && c.fecha !== f.fecha) {
      fechaDistinta.push({ numero: f.numero, cliente: f.cliente, enApp: f.fecha, enXubio: c.fecha });
    }
  }

  const soloEnXubio = xubio
    .filter((c) => !porClaveApp.has(c.clave))
    .map(({ clave, ...resto }) => resto);

  const orden = (a: { fecha: string }, b: { fecha: string }) => b.fecha.localeCompare(a.fecha);
  soloEnApp.sort(orden); soloEnXubio.sort(orden);
  fechaDistinta.sort((a, b) => b.enApp.localeCompare(a.enApp));

  return {
    desde, hasta, enAmbas, soloEnApp, soloEnXubio, fechaDistinta,
    clavesSoloEnApp: soloEnApp.map((f) => claveComprobante(f.numero)),
  };
}
