// ── Escribir filas de Ventas ─────────────────────────────────────────────────────────
//
// Esto vivía adentro de app/api/ventas/guardar/route.ts, que es por donde guarda la grilla
// de carga. Salió a una función el día que el asistente también pudo cargar una venta.
//
// La razón no es ordenar archivos: son los FRENOS. Cada uno de los tres que hay acá nació
// de un problema que ya pasó en producción, y un segundo camino para escribir en Ventas
// que no los tenga los hace volver, sin fallar y sin avisar:
//
//  1. Una sola fila por cliente, sucursal y día. Dos filas sin facturar del mismo destino
//     y el mismo día son la misma venta guardada dos veces, y las dos se facturaban.
//  2. Lo que no viene no se toca. La grilla guarda de a secciones —paquetes por un lado,
//     cajones por otro—: una clave ausente conserva lo que había, no se pone en cero.
//  3. Si ese destino YA tiene factura de ese día, no se escribe NADA y se devuelve qué
//     pasó. Es la duplicación del 26-nov-2026: la fila nueva no encuentra a la facturada,
//     se crea en borrador, y el cliente termina con dos comprobantes del mismo día.
//
// Lo que NO hace esta función: marcar PENDIENTE, facturar, avisar y armar el acuse. Eso es
// "cerrar la carga del día" y vive en app/api/ventas/cargar. Guardar una venta la deja en
// borrador esperando el remito, que es lo que corresponde.

import { appendRowsObj, batchUpdateRows, filaDe, asegurarColumnas } from './sheets';
import { asegurarColumnasArticulos } from './articulosSheets';
import { leerArticulosExtra } from './articulosVenta';
import { nuevoIdVenta, leerVentasConIdsUnicos } from './ventasIds';
import { KEYS_UNIDAD } from './articulos';
import type { VentaDia } from './types';

// Las de kilo que la grilla manda aparte. `lechuga_kg` va suelta porque es legacy: existe
// por las ventas anteriores al split crespa/roble y no se carga más.
const KG = ['rucula_kg', 'lechuga_kg_crespa', 'lechuga_kg_roble'] as const;

export interface LineaCarga {
  id_control: string | number;
  nombre_cliente: string;
  sucursal: string;
  // Apunta a UNA fila concreta (edición puntual desde el historial de facturación). Sin
  // esto se busca por cliente + sucursal + día entre las no exportadas.
  id_venta?: string;
  // Las cantidades, una por clave de artículo. Una clave ausente conserva lo que había.
  [clave: string]: any;
}

export interface DestinoYaFacturado {
  id_control: string;
  sucursal: string;
  cliente: string;
  comprobantes: string[];
  // La que hay que mandar en `segundaEntrega` para autorizar que se escriba igual.
  clave: string;
}

export interface ResultadoCarga {
  // La foto de Ventas de ANTES de escribir. La necesita quien calcule ajustes sobre una
  // factura ya emitida: después de escribir ya no hay forma de saber qué había.
  antes: VentaDia[];
  nuevas: number;
  actualizadas: number;
  // Con algo acá, no se escribió NADA. A medias sería lo peor: parte de la venta guardada
  // y la advertencia igual en pantalla, sin saber qué quedó y qué no.
  yaFacturado: DestinoYaFacturado[];
}

export const claveDestino = (idControl: any, sucursal: any) => `${String(idControl)}||${String(sucursal || '')}`;

const soloDia = (v: any) => String(v || '').split(/[T ]/)[0];

export async function guardarLineasVenta(o: {
  fecha: string;
  lineas: LineaCarga[];
  usuario: string;
  // La tanda de exportación, cuando se está editando una ya facturada.
  idExportacion?: string;
  // Las claves de destino que quien carga ya vio advertidas y confirmó a mano.
  segundaEntrega?: string[];
}): Promise<ResultadoCarga> {
  // Las columnas de los artículos nuevos tienen que existir antes de escribir por nombre.
  await asegurarColumnasArticulos();
  // Sin esto, `momento_carga` se escribe en una columna que no existe y appendRowsObj lo
  // tira en silencio: la hora de carga nunca llegaría a la planilla.
  await asegurarColumnas('Ventas', ['momento_carga']).catch(() => null);

  // Las claves de artículo incluyen las dadas de alta desde Admin. Si salieran solo del
  // código, una venta de un producto nuevo se guardaría con esa columna en blanco: la
  // pantalla la muestra cargada y la planilla queda en cero.
  const clavesUnidad = [
    ...KEYS_UNIDAD,
    ...(await leerArticulosExtra()).filter((a) => a.activo && a.unidad === 'unidad').map((a) => a.key),
  ];
  const todas = [...clavesUnidad, 'bandeja_rucula', 'lechuga_kg', ...KG];

  const fecha = String(o.fecha);
  const idExportacion = o.idExportacion;
  const autorizadas = new Set((o.segundaEntrega || []).map(String));
  // Con ids únicos garantizados: si quedaron repetidos de antes, se corrigen acá.
  const antes = await leerVentasConIdsUnicos();
  const fechaCarga = new Date().toISOString().split('T')[0];
  // La HORA, no solo el día: es lo único que después permite distinguir una venta que
  // entró a la mañana y espera al reparto de una que entró a las 16:40, cuando el cierre
  // de las 14 ya había pasado y ya no la va a facturar nadie.
  const momentoCarga = Date.now();
  const sinExportar = (v: VentaDia) => !v.exportado || v.exportado === '';

  const toUpdate: Array<{ keyValue: string; fila?: number; updates: Record<string, any> }> = [];
  const nuevas: Record<string, any>[] = [];
  const yaFacturado: DestinoYaFacturado[] = [];

  for (const l of o.lineas) {
    const candidatas = l.id_venta
      ? antes.filter((v) => v.id_venta === l.id_venta).slice(0, 1)
      : antes.filter((v) =>
          soloDia(v.fecha) === fecha &&
          String(v.id_control) === String(l.id_control) &&
          String(v.sucursal || '') === String(l.sucursal || '') &&
          (idExportacion ? v.exportado === idExportacion : sinExportar(v)));
    const existente = candidatas[0];

    // Freno 2: una clave ausente conserva lo que había.
    const valor = (k: string, previo: any) =>
      (l as any)[k] !== undefined ? (Number((l as any)[k]) || 0) : (Number(previo) || 0);

    if (existente) {
      toUpdate.push({
        keyValue: existente.id_venta, fila: filaDe(existente),
        updates: {
          ...Object.fromEntries(clavesUnidad.map((k) => [k, valor(k, (existente as any)[k])])),
          bandeja_rucula: valor('bandeja_rucula', (existente as any).bandeja_rucula),
          lechuga_kg: valor('lechuga_kg', existente.lechuga_kg),
          ...Object.fromEntries(KG.map((k) => [k, valor(k, (existente as any)[k])])),
          usuario: o.usuario, fecha_carga: fechaCarga, momento_carga: momentoCarga,
        },
      });
      // Freno 1: si quedaron dos filas sin facturar del mismo destino y el mismo día, la
      // línea que llega es lo que vale: va a la primera y las demás quedan en cero.
      if (!l.id_venta && !idExportacion) {
        for (const dup of candidatas.slice(1)) {
          toUpdate.push({
            keyValue: dup.id_venta, fila: filaDe(dup),
            updates: {
              ...Object.fromEntries(clavesUnidad.map((k) => [k, 0])),
              bandeja_rucula: 0, lechuga_kg: 0, ...Object.fromEntries(KG.map((k) => [k, 0])),
            },
          });
        }
      }
      continue;
    }

    // Freno 3: ¿ya salió facturada la venta de este destino y este día?
    const facturadas = !l.id_venta && !idExportacion
      ? antes.filter((v) =>
          soloDia(v.fecha) === fecha &&
          String(v.id_control) === String(l.id_control) &&
          String(v.sucursal || '') === String(l.sucursal || '') &&
          String(v.exportado || '').trim() && String(v.exportado || '').trim() !== 'PENDIENTE')
      : [];
    const clave = claveDestino(l.id_control, l.sucursal);
    if (facturadas.length && !autorizadas.has(clave)) {
      const tieneAlgo = todas.some((k) => (l as any)[k] !== undefined && Number((l as any)[k]) > 0);
      if (tieneAlgo) {
        yaFacturado.push({
          id_control: String(l.id_control),
          sucursal: String(l.sucursal || ''),
          cliente: String(l.nombre_cliente || l.id_control),
          comprobantes: [...new Set(facturadas.map((v) => String(v.exportado).trim()))].sort(),
          clave,
        });
        continue;
      }
    }

    const fila = {
      id_venta: nuevoIdVenta(), fecha,
      id_control: l.id_control, nombre_cliente: l.nombre_cliente, sucursal: l.sucursal,
      ...Object.fromEntries(clavesUnidad.map((k) => [k, valor(k, 0)])),
      bandeja_rucula: valor('bandeja_rucula', 0),
      lechuga_kg: valor('lechuga_kg', 0),
      ...Object.fromEntries(KG.map((k) => [k, valor(k, 0)])),
      exportado: '', usuario: o.usuario, fecha_carga: fechaCarga, momento_carga: momentoCarga,
    };
    // Una fila toda en cero no es una venta: no se crea.
    if (todas.some((k) => Number((fila as any)[k]) > 0)) nuevas.push(fila);
  }

  if (yaFacturado.length) return { antes, nuevas: 0, actualizadas: 0, yaFacturado };

  if (nuevas.length) await appendRowsObj('Ventas', nuevas);
  if (toUpdate.length) await batchUpdateRows('Ventas', 'id_venta', toUpdate);

  return { antes, nuevas: nuevas.length, actualizadas: toUpdate.length, yaFacturado: [] };
}

// El texto que se le muestra a quien cargó cuando el freno 3 se activó. Está acá y no en la
// ruta para que el asistente y la pantalla digan lo mismo.
export function textoYaFacturado(lista: DestinoYaFacturado[]): string {
  return 'No se guardó nada: a estos clientes ya se les facturó esta fecha.\n'
    + lista.map((x) => `• ${x.cliente}${x.sucursal ? ` (${x.sucursal})` : ''} — ya salió ${x.comprobantes.join(', ')}`).join('\n')
    + '\nSi es la MISMA venta que se está cargando de nuevo, no la guardes: se va a facturar dos veces. '
    + 'Si de verdad hubo una segunda entrega ese día, confirmalo y se guarda aparte.';
}
