// ── La misma cuenta, mirada desde el otro lado ───────────────────────────────────────
//
// Pedido de Marcos (17-dic-2026), después del lío de Mamina: "estaria bueno que a la hora
// de armar la cta cte del cliente quede claro que se arma segun xubio, y estaria bueno dar
// la opcion de un boton para ver saldo segun la app o poner si hay diferencia".
//
// La cuenta corriente sale de Xubio, y tiene que seguir saliendo de ahí: Xubio es el lugar
// donde los comprobantes existen de verdad, frente a ARCA y frente al cliente. Eso ya está
// decidido en lib/recordatoriosCobro.ts —"las facturas se emiten en Xubio y de ahí salen"—
// y el 16-dic-2026 fue lo que salvó la cuenta de Mamina: dos facturas que la app nunca
// llegó a anotar igual figuraban en el saldo, porque el saldo no se arma con la planilla.
//
// Lo que faltaba es la pregunta inversa: ¿lo que ENTREGAMOS coincide con lo que está
// facturado? Esa no la contesta Xubio, porque Xubio no sabe qué salió de la planta. La
// contesta la planilla de Ventas, que es donde el reparto deja lo que cargó.
//
// Si los dos números coinciden, no hay nada que mirar. Si no coinciden, pasó una de dos
// cosas, y las dos importan:
//
//  · Entregado > facturado: hay mercadería que salió y no se facturó. Es plata que no se
//    va a cobrar porque nadie la reclamó nunca — no aparece en ningún saldo, no entra en
//    ningún recordatorio. Es el agujero silencioso.
//  · Facturado > entregado: se facturó de más. O se duplicó un comprobante, o se facturó
//    algo que no salió. Es el caso de Mamina del 16-dic: cuatro facturas por un día.
//
// Por qué va como botón y no como columna permanente: esto lee la hoja de Ventas entera y
// la de Precios, y la pantalla de cobranzas ya es la más lenta de la app. Se mira de a un
// cliente por vez, cuando hay una duda, igual que el libro mayor.

import { precioFinal } from './estadisticasVentas';
import type { PrecioVenta, ClienteVenta, VentaDia } from './types';

export interface LineaSinFacturar {
  fecha: string;
  sucursal: string;
  importe: number;
}

export interface SaldoSegunApp {
  desde: string;
  hasta: string;
  // Todo lo que la planilla dice que se le entregó al cliente en la ventana, valorizado a
  // los precios de su ficha, con IVA incluido para poder compararlo contra el importe de
  // un comprobante de Xubio, que viene con IVA.
  entregado: number;
  // La parte de ese entregado que tiene un número de comprobante escrito en la fila, y la
  // que no. La segunda es la que hay que mirar: son ventas que nadie mandó a facturar.
  conComprobante: number;
  sinComprobante: number;
  // Las que todavía están esperando a que Xubio las emita. No son un agujero —alguien ya
  // las mandó— pero tampoco están facturadas, así que no pueden contarse de ninguno de los
  // dos lados sin decirlo.
  pendientes: number;
  lineasSinFacturar: LineaSinFacturar[];
  filas: number;
}

const soloFecha = (v: any) => String(v || '').split(/[T ]/)[0];

export function saldoSegunApp(
  ventas: VentaDia[],
  precios: PrecioVenta[],
  cliente: ClienteVenta,
  claves: string[],
  desde: string,
  hasta: string,
): SaldoSegunApp {
  const id = String(cliente.id_control);
  const out: SaldoSegunApp = {
    desde, hasta, entregado: 0, conComprobante: 0, sinComprobante: 0, pendientes: 0,
    lineasSinFacturar: [], filas: 0,
  };

  for (const v of ventas) {
    if (String((v as any).id_control) !== id) continue;
    const fecha = soloFecha((v as any).fecha);
    if (!fecha || fecha < desde || fecha > hasta) continue;

    // El precio depende de la sucursal: el mismo cliente puede tener precios distintos por
    // boca, y valorizar todo al precio de la casa central da un número que no es el de
    // ninguna factura.
    const sucursal = String((v as any).sucursal || '');
    let importe = 0;
    for (const k of claves) {
      const cant = Number((v as any)[k]) || 0;
      if (cant <= 0) continue;
      importe += cant * precioFinal(precios, id, sucursal, k, cliente);
    }
    if (importe <= 0) continue;

    out.filas += 1;
    out.entregado += importe;

    // Las tres situaciones que ya separa el resto de la app (ver lib/entregas.ts): vacío es
    // que nadie la mandó, PENDIENTE es que se mandó y Xubio no la emitió, y cualquier otra
    // cosa es el número del comprobante. PENDIENTE no es un comprobante.
    const exp = String((v as any).exportado || '').trim();
    if (!exp) {
      out.sinComprobante += importe;
      out.lineasSinFacturar.push({ fecha, sucursal, importe: Math.round(importe) });
    } else if (exp.toUpperCase() === 'PENDIENTE') {
      out.pendientes += importe;
    } else {
      out.conComprobante += importe;
    }
  }

  out.entregado = Math.round(out.entregado);
  out.conComprobante = Math.round(out.conComprobante);
  out.sinComprobante = Math.round(out.sinComprobante);
  out.pendientes = Math.round(out.pendientes);
  out.lineasSinFacturar.sort((a, b) => b.fecha.localeCompare(a.fecha));
  return out;
}
