import { redirect } from 'next/navigation';
import { HOJA_LISTA } from '@/lib/listaPrecios';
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

  const [clientes, precios, filasLista, historial, ventas, lotes] = await Promise.all([
    readSheet<ClienteVenta>('Clientes'),
    readSheet<PrecioVenta>('Precios'),
    // La hoja de la lista común. No existe hasta que se guarda la lista por primera vez.
    readSheet<PrecioVenta>(HOJA_LISTA).catch(() => [] as PrecioVenta[]),
    // La hoja puede no existir: el historial arranca con el primer cambio guardado.
    readSheet<CambioPrecio>(HOJA_PRECIOS_HIST).catch(() => [] as CambioPrecio[]),
    readSheet<VentaDia>('Ventas').catch(() => [] as VentaDia[]),
    readSheet<Lote>('Lotes').catch(() => [] as Lote[]),
  ]);

  const extras = await leerArticulosExtra().catch(() => []);
  const activos = clientes.filter((c) => String(c.activo) !== 'NO').length;
  const hoy = fechaArgentinaHoy();
  const vol = clientesPrecioVsVolumen(ventas, precios, clientes, lotes, new Date(hoy + 'T12:00:00'), DIAS_VOLUMEN);

  return (
    <>
      <Header user={user} current="admin" />
      <div className="container">
        {/* ── El título, con las reglas guardadas en el ícono ────────────────────────
            Las reglas del semáforo y de la mediana estaban en un párrafo de cinco
            renglones arriba de la tabla. Se leen una vez y después ocupan la altura que
            necesitan las dos primeras filas de clientes, que es lo que uno viene a mirar.
            Acá quedan a un hover de distancia, que es la frecuencia con la que hacen
            falta. */}
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' }}>
          <div>
            <h1 className="page-title" style={{ display: 'flex', alignItems: 'center', gap: '7px' }}>
              Precios
              <span
                title={'Ordenados de mayor a menor compra de los últimos ' + DIAS_VOLUMEN + ' días.\n\n'
                  + 'El reloj de días cuenta desde el último aumento DE RÚCULA O LECHUGA: un ajuste de '
                  + 'albahaca no lo corre. Verde hasta 30 días, ámbar de 30 a 59, rojo de 60 en adelante '
                  + 'o sin registro.\n\n'
                  + 'Debajo de cada producto, la mediana de lo que se le cobra al resto de los clientes '
                  + 'activos. Mediana y no promedio: una casilla muy fuera de línea corre el promedio y '
                  + 'arrastra la referencia justo cuando más se la necesita.'}
                style={{
                  display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                  width: '17px', height: '17px', borderRadius: '50%', border: '1px solid #cbd5e1',
                  color: '#64748b', fontSize: '11px', fontWeight: 700, cursor: 'help', flexShrink: 0,
                }}>i</span>
            </h1>
            <p className="page-subtitle">Todos los clientes y todos los productos, en una tabla</p>
          </div>
          <span style={{
            fontSize: '11.5px', color: '#64748b', background: '#f8fafc', border: '1px solid #e2e8f0',
            borderRadius: '999px', padding: '5px 12px', whiteSpace: 'nowrap', marginTop: '4px',
          }}>
            {activos} {activos === 1 ? 'cliente activo' : 'clientes activos'} · Actualizado hoy
          </span>
        </div>
        <GrillaPrecios
          clientes={clientes}
          precios={precios}
          filasLista={filasLista}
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
