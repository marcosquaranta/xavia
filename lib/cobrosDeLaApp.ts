// ── Lo cobrado sale de la app, no de Xubio ────────────────────────────────────────────
//
// Marcos, 30-dic-2026: "los saldos de los bancos y cajas teóricos también sácalos de la
// app... que Xubio sea solo el medio de facturación y nada más". Antes salían de la foto de
// Xubio, así que un cobro cargado hoy no sumaba hasta mañana, y uno que Xubio rechazaba no
// sumaba nunca.
//
// Desde diciembre de 2026. Los meses anteriores siguen con la foto: ahí hay cobros que solo
// existen en Xubio (los cheques de Select Food) y saldos reales ya cerrados contra eso.
//
// Un cobro que alguien cargue directo en Xubio NO suma: vuelve en `soloXubio` para avisarlo.

import type { CobroRegistrado } from './cobros';
import { esPendiente } from './cobrosDiferidos';
import { aplicarEdicion, conCorrecciones, indiceEdiciones, type CobranzaEdit } from './cobranzasEdit';
import type { CobranzaCache } from './xubioCache';

export const COBROS_DE_LA_APP_DESDE = '2026-12-01';

// Fijo acá para que un saldo no dependa de que Xubio conteste. Son las seis de CUENTAS_COBRO.
const CUENTA_POR_ID: Record<string, string> = {
  921507: 'Brubank', [-14]: 'Macro', [-13]: 'Caja MQ', 424870: 'Caja Marce', 425575: 'Caja FL', 424869: 'Caja JP',
};

const dia = (v: any) => String(v || '').split(/[T ]/)[0];
const num = (v: any) => Number(v) || 0;
const tidDe = (x: any) => (num(x?.transaccionid) > 0 ? String(num(x.transaccionid)) : '');

export interface FilaCobro {
  transaccionid: string; idControl: string; fecha: string; cliente: string; importe: number; cuenta: string; numero: string;
  deLaApp: boolean;
  pendiente: boolean;       // todavía no está en Xubio
  retencion: number;        // incluida en `importe`
  comprobantes: string[];
}

export function cobrosJuntos(cache: CobranzaCache[], cobros: CobroRegistrado[]): { filas: FilaCobro[]; soloXubio: CobranzaCache[] } {
  const conocidos = new Set((cobros || []).map(tidDe).filter(Boolean));
  const vivos = (cobros || []).filter((c) => String(c.estado) !== 'anulado');
  const vivoPorTid = new Map(vivos.filter(tidDe).map((c) => [tidDe(c), c]));
  const cuentaEnXubio = new Map((cache || []).map((c) => [tidDe(c), String(c.cuenta || '')]));

  const viejas = (cache || []).filter((c) => {
    const app = vivoPorTid.get(tidDe(c));
    return dia(app ? app.fecha : c.fecha) < COBROS_DE_LA_APP_DESDE;
  }).map((c) => ({
    transaccionid: tidDe(c), idControl: '', fecha: dia(c.fecha), cliente: String(c.cliente || ''), importe: num(c.importe),
    cuenta: String(c.cuenta || ''), numero: String(c.numero || ''),
    deLaApp: false, pendiente: false, retencion: 0, comprobantes: [],
  }));
  const nuevas = vivos.filter((c) => dia(c.fecha) >= COBROS_DE_LA_APP_DESDE).map((c) => ({
    transaccionid: tidDe(c), idControl: String(c.id_control || ''), fecha: dia(c.fecha), cliente: String(c.cliente || ''),
    // Con lo retenido adentro: vuelve a salir como gasto (ver lib/cobros.ts).
    importe: num(c.importe) + num(c.retencion),
    cuenta: CUENTA_POR_ID[String(num(c.cuenta_id))] || cuentaEnXubio.get(tidDe(c)) || '',
    numero: String(c.numero_recibo || ''),
    deLaApp: true, pendiente: esPendiente(c as any), retencion: num(c.retencion),
    comprobantes: String(c.comprobantes || '').split(',').map((x) => x.trim()).filter(Boolean),
  }));
  return {
    filas: [...viejas, ...nuevas],
    soloXubio: (cache || []).filter((c) => dia(c.fecha) >= COBROS_DE_LA_APP_DESDE && !conocidos.has(tidDe(c))),
  };
}

// Lo que mueve los saldos de las cuentas, con las correcciones hechas a mano.
export function cobrosParaSaldos(cache: CobranzaCache[], ediciones: CobranzaEdit[], cobros: CobroRegistrado[]): FilaCobro[] {
  const { filas } = cobrosJuntos(cache, cobros);
  const idx = indiceEdiciones(ediciones);
  const deApp = filas.filter((f) => f.deLaApp).map((f) => {
    const e = aplicarEdicion(f, idx);
    return {
      ...e,
      // Una corrección no puede meter plata en un mes que ya se cerró sin ella.
      fecha: dia(e.fecha) >= COBROS_DE_LA_APP_DESDE ? dia(e.fecha) : f.fecha,
      // El gasto de la retención se carga recién al pasar a Xubio: hasta entonces, el neto.
      importe: f.pendiente ? e.importe - f.retencion : e.importe,
    };
  }).filter((f) => !f.oculta);
  return [...conCorrecciones(filas.filter((f) => !f.deLaApp), ediciones), ...deApp];
}
