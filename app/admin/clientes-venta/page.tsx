import { redirect } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth';
import { readSheet } from '@/lib/sheets';
import type { ClienteVenta, PrecioVenta } from '@/lib/types';
import Header from '@/components/Header';
import ClientesVentaManager from './ClientesVentaManager';
import { HOJA_PRECIOS_HIST, cambiosPorProductoRecord, type CambioPrecio } from '@/lib/preciosHistorico';
import { fechaArgentinaHoy } from '@/lib/ocupacion';
import { leerArticulosExtra } from '@/lib/articulosVenta';

export const dynamic = 'force-dynamic';

// ── Entrar directo a la ficha de un cliente ─────────────────────────────────────────
//
// `?cliente=<id_control>` abre esa ficha y la deja a la vista. Lo usa el mail quincenal de
// precios: desde ahi se decide a quien aumentarle, y hasta ahora el boton dejaba en una
// lista de cuarenta fichas cerradas para buscar el cliente a mano. Marcos lo pidio el
// 8-dic-2026: "dame un link para editar directamente la ficha de cada uno".
//
// Un id que no existe no es un error: la pantalla abre normal, como si no se hubiera pasado
// nada. Un cliente dado de baja despues de que salio el mail no tiene por que romper el link.
export default async function ClientesVentaPage({ searchParams }: { searchParams?: { cliente?: string } }) {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  if (user.rol !== 'admin') redirect('/panel');

  const [clientes, precios, historial] = await Promise.all([
    readSheet<ClienteVenta>('Clientes'),
    readSheet<PrecioVenta>('Precios'),
    // La hoja puede no existir todavía: el historial arranca recién con el primer cambio
    // de precio guardado desde la app.
    readSheet<CambioPrecio>(HOJA_PRECIOS_HIST).catch(() => [] as CambioPrecio[]),
  ]);

  // Los artículos de alta propia también necesitan su casilla de precio: sin precio cargado
  // no aparecen en la pantalla de carga de ese cliente, así que quedarían creados e
  // invisibles.
  const extras = await leerArticulosExtra();
  const extrasUnidad = extras.filter((a) => a.activo && a.unidad === 'unidad').map((a) => ({ key: a.key, label: a.labelLargo }));
  const extrasKg = extras.filter((a) => a.activo && a.unidad === 'kg').map((a) => ({ key: a.key, label: a.labelLargo }));
  const cambios = cambiosPorProductoRecord(historial, fechaArgentinaHoy());

  return (
    <>
      <Header user={user} current="admin" />
      <div className="container">
        <h1 className="page-title">Clientes de ventas</h1>
        <p className="page-subtitle">
          Facturación y precios por cliente ·{' '}
          {/* Donde se decide un precio es la grilla, no acá: ver app/admin/precios/page.tsx. */}
          <a href="/admin/precios" style={{ color: '#1d4ed8' }}>ver todos los precios juntos en una tabla →</a>
        </p>
        <ClientesVentaManager abrirId={String(searchParams?.cliente || '').trim()}
          clientes={clientes} precios={precios} cambios={cambios}
          extrasUnidad={extrasUnidad} extrasKg={extrasKg} />
      </div>
    </>
  );
}
