// ── Cuánto hay que cobrar de cada factura, con TODAS las notas de crédito puestas ─────
//
// Marcos, 27-dic-2026: "poneme los montos finales ahí, y que las NC se apliquen siempre".
//
// `correccionesPorFactura` solo resta las notas que dicen de qué factura son. Las otras se
// mostraban al lado de la deuda ("9 NC sin aplicar") y la cuenta quedaba para el que leía.
// Acá se suman: qué nota baja qué factura lo decide lib/cuentaCorriente.ts, el mismo cálculo
// del libro mayor, que primero descarta las que el cliente ya descontó en pagos viejos.
//
// Todo lo que muestre o reclame plata tiene que salir de esta función: la pantalla, el mail
// de los domingos, los recordatorios y el asistente. No escribe nada: si alguien después
// anota a mano la factura de una nota, manda eso.

import { claveComprobante } from './comprobantes';
import { ajustesPorFactura, type AjusteFactura } from './ajusteFactura';
import { correccionesPorFactura, notasDelMismoCliente, totalesDeNotasEnXubio, type CorreccionFactura } from './correccionesFactura';
import { leerParciales } from './pagosParciales';
import { mayorDeCliente } from './mayorDeCliente';
import { nombreClienteComprobante } from './recordatoriosCobro';
import type { NotaCreditoRegistrada } from './notaCredito';
import type { FacturaSaldada } from './facturasSaldadas';
import type { CobranzaEdit } from './cobranzasEdit';
import type { CobroRegistrado } from './cobros';
import type { ClienteVenta } from './types';

const norm = (s: any) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');

export function correccionesConNotas({ clientes, comps, cobranzas, saldadas, ajustes, notas: notasHoja, ediciones, cobrosApp, hoy }: {
  clientes: ClienteVenta[];
  // Un año de comprobantes y cobranzas: con menos, una nota vieja ya usada parecería libre.
  comps: any[];
  cobranzas: any[];
  saldadas: FacturaSaldada[];
  ajustes: AjusteFactura[];
  notas: NotaCreditoRegistrada[];
  ediciones: CobranzaEdit[];
  cobrosApp: CobroRegistrado[];
  hoy: string;
}): Map<string, CorreccionFactura> {
  const notas = notasDelMismoCliente(notasHoja, comps);
  const out = correccionesPorFactura(ajustesPorFactura(ajustes), notas, undefined, totalesDeNotasEnXubio(comps));

  const conNotas = new Set(comps.filter((c) => Number(c?.tipo) === 3).map((c) => norm(nombreClienteComprobante(c))));
  const vistos = new Set<string>();
  for (const cliente of clientes) {
    const k = norm(cliente.nombre_xubio || cliente.nombre_display);
    if (!k || !conNotas.has(k) || vistos.has(k)) continue;
    vistos.add(k);
    const { aplicadas } = mayorDeCliente({ cliente, comps, cobranzas, saldadas, ajustes, notas, ediciones, cobrosApp, desde: '', hoy });
    for (const a of aplicadas) {
      const f = claveComprobante(a.factura);
      const previa = out.get(f);
      out.set(f, {
        ...(previa?.importeApp !== undefined ? { importeApp: Math.max(0, previa.importeApp - a.importe) } : {}),
        creditado: (previa?.creditado || 0) + a.importe,
        notas: [...(previa?.notas || []), { numero: a.nota, importe: a.importe, fecha: a.fecha }],
        motivo: previa?.motivo || '',
        fecha: a.fecha,
      });
    }
  }
  // Lo que el cliente ya pagó a cuenta de una factura que sigue abierta.
  for (const c of cobrosApp) {
    if (String(c?.estado) === 'anulado') continue;
    for (const p of leerParciales(c?.parciales)) {
      const f = claveComprobante(p.factura);
      const previa = out.get(f);
      const fecha = String(c.fecha || '').split(/[T ]/)[0];
      out.set(f, {
        ...(previa?.importeApp !== undefined ? { importeApp: Math.max(0, previa.importeApp - p.importe) } : {}),
        creditado: (previa?.creditado || 0) + p.importe,
        notas: [...(previa?.notas || []), { numero: String(c.id_cobro || ''), importe: p.importe, fecha, pago: true }],
        motivo: previa?.motivo || '',
        fecha,
      });
    }
  }
  return out;
}
