import { redirect } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth';
import { readSheet } from '@/lib/sheets';
import type { ClienteVenta, PrecioVenta, VentaDia, Lote } from '@/lib/types';
import Header from '@/components/Header';
import GrillaPrecios from './GrillaPrecios';
import { HOJA_PRECIOS_HIST, type CambioPrecio } from '@/lib/preciosHistorico';
import { fechaArgentinaHoy } from '@/lib/ocupacion';
import { leerArticulosExtra } from '@/lib/articulosVenta';
import { clientesPrecioVsVolumen } from '@/lib/estadisticasVentas';

export const dynamic = 'force-dynamic';

// ── La grilla de precios ─────────────────────────────────────────────────────────────
//
// Marcos, el 8-dic-2026: «me gustaría que la edición de precios sea en un lugar donde vea
// los precios de todos los clientes juntos, por línea y columnas. Porque así como está
// ahora, no tengo referencias cuando abro un cliente solo».
//
// Tiene razón y el problema es de fondo, no de comodidad: un precio no se decide solo. Lo
// que hace falta saber para ponerle $2.000 la rúcula a un cliente es a cuánto se la
// estamos cobrando a los otros catorce, y la ficha de a uno no puede contestar eso aunque
// muestre todo lo demás perfecto.
//
// Así que esto es una tabla: una fila por cliente, una columna por producto, todas las
// casillas editables, y en cada columna la mediana de lo que cobra el resto. La ficha
// individual sigue existiendo para lo que sí es de a uno (datos de facturación, sucursales,
// mails), pero el precio se mira y se decide acá.
//
// El volumen de cada cliente viene junto a propósito: un precio bajo en un cliente que
// compra mucho es un problema caro, y uno bajo en un cliente que compra tres paquetes no es
// ninguno. Es la misma función que usa el reporte quincenal, así que los dos ordenan igual.
const DIAS_VOLUMEN = 60;

export default async function PreciosPage() {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  if (user.rol !== 'admin') redirect('/panel');

  const [clientes, precios, historial, ventas, lotes] = await Promise.all([
    readSheet<ClienteVenta>('Clientes'),
    readSheet<PrecioVenta>('Precios'),
    // La hoja puede no existir: el historial arranca con el primer cambio guardado.
    readSheet<CambioPrecio>(HOJA_PRECIOS_HIST).catch(() => [] as CambioPrecio[]),
    readSheet<VentaDia>('Ventas').catch(() => [] as VentaDia[]),
    readSheet<Lote>('Lotes').catch(() => [] as Lote[]),
  ]);

  const extras = await leerArticulosExtra().catch(() => []);
  const hoy = fechaArgentinaHoy();
  const vol = clientesPrecioVsVolumen(ventas, precios, clientes, lotes, new Date(hoy + 'T12:00:00'), DIAS_VOLUMEN);

  return (
    <>
      <Header user={user} current="admin" />
      <div className="container">
        <h1 className="page-title">Precios</h1>
        <p className="page-subtitle">Todos los clientes y todos los productos, en una tabla</p>
        <GrillaPrecios
          clientes={clientes}
          precios={precios}
          historial={historial}
          hoy={hoy}
          diasVolumen={DIAS_VOLUMEN}
          volumen={vol.map((v) => ({ id_control: String(v.id_control), monto: v.monto }))}
          extras={extras.filter((a) => a.activo).map((a) => ({ key: a.key, label: a.labelLargo, unidad: a.unidad }))}
        />
      </div>
    </>
  );
}
