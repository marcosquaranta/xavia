import { readSheet } from './sheets';
import { leerVentasConIdsUnicos } from './ventasIds';
import type { ClienteVenta, PrecioVenta } from './types';
import { clavesDeVenta } from './clavesVenta';
import { entregasDelDia, claveEntrega, soloDia } from './entregas';
import { leerEntregas } from './entregasServer';
import { precioFinal } from './estadisticasVentas';
import { fechaArgentinaHoy } from './ocupacion';
import { LABELS_LARGOS } from './articulos';

export type EstadoCargada = 'con_remito' | 'sin_remito' | 'esperando';

// Lo cargado en los últimos días y qué pasó con cada venta. Lo usan la pantalla de Ventas
// cargadas y el resumen de hoy del Historial: una sola cuenta, para que digan lo mismo.
// `cantDias` cuenta hoy: con 1 trae solo hoy.
export async function ventasCargadasPorDia(cantDias: number) {
  const hoy = fechaArgentinaHoy();
  const desde = new Date(Date.parse(`${hoy}T12:00:00Z`) - (cantDias - 1) * 86400000).toISOString().slice(0, 10);

  const [ventas, clientes, precios, entregas, claves] = await Promise.all([
    leerVentasConIdsUnicos(),
    readSheet<ClienteVenta>('Clientes'),
    readSheet<PrecioVenta>('Precios'),
    leerEntregas(),
    clavesDeVenta(),
  ]);

  const fechas = Array.from(new Set(
    ventas.map((v) => soloDia(v.fecha)).filter((f) => f >= desde && f <= hoy),
  )).sort((a, b) => b.localeCompare(a));

  const porEntrega = new Map(entregas.map((e) => [claveEntrega(e.fecha, e.id_control, e.sucursal), e]));
  const clientePorId = new Map(clientes.map((c) => [String(c.id_control), c]));

  return fechas.map((f) => {
    const grupos = entregasDelDia(ventas, clientes, entregas, f, claves).map((g) => {
      const e = porEntrega.get(g.clave);
      const c = clientePorId.get(g.id_control);
      const total = g.lineas.reduce((a, l) => a + l.entregado * (Number(precioFinal(precios, g.id_control, g.sucursal, l.key, c)) || 0), 0);
      const cambios = g.lineas.filter((l) => l.entregado !== l.pedido).length;
      // Las tres situaciones. 'con_remito' pide las dos cosas: comprobante Y alguien que
      // haya dicho qué se entregó.
      const estado: EstadoCargada = g.yaFacturada
        ? (e && e.estado === 'validada' ? 'con_remito' : 'sin_remito')
        : 'esperando';
      return {
        clave: g.clave,
        id_control: g.id_control,
        cliente: g.cliente,
        sucursal: g.sucursal,
        detalle: g.lineas.map((l) => `${l.entregado} ${LABELS_LARGOS[l.key] || l.key}`).join(' · '),
        total: Math.round(total),
        cambios,
        estado,
        comprobante: g.comprobante,
        confirmadoPor: e?.validado_por || '',
        confirmadoEn: e?.validado_en || '',
      };
    });
    return { fecha: f, grupos };
  }).filter((d) => d.grupos.length > 0);
}
