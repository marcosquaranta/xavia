import { redirect } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth';
import { readSheet } from '@/lib/sheets';
import type { Articulo, StockMes } from '@/lib/types';
import ConteoManager, { type ItemConteo } from './ConteoManager';

export const dynamic = 'force-dynamic';

// ── Contar el stock con el celular ───────────────────────────────────────────────────
//
// La tabla de /stocks es una planilla: quince columnas, scroll horizontal, autoguardado al
// salir de cada celda. En una compu está bien. Caminando el galpón con el celular en una
// mano es imposible, y el resultado era que el recuento de fin de mes no se cargaba —y sin
// recuento, el EERR del mes se arma con una estimación.
//
// Esta pantalla hace una sola cosa: un artículo por vez, un número grande, siguiente. Nada
// de precios ni de compras: eso se carga desde la compu cuando llega la factura. Acá sólo
// se anota lo que se ve en el estante.
//
// Entra cualquiera con usuario: contar bolsas no es un dato de plata, y Franco —que es el
// que cuenta— no es admin.
function mesAnterior(anio: number, mes: number) {
  let a = anio, m = mes - 1;
  if (m === 0) { m = 12; a--; }
  return { anio: a, mes: m };
}

export default async function ConteoPage({
  searchParams,
}: { searchParams: { anio?: string; mes?: string } }) {
  const user = await getCurrentUser();
  if (!user) redirect('/login');

  const hoy = new Date();
  // Por defecto se cuenta el mes en curso: el recuento se hace sobre el final del mes, y
  // quien entra el 30 quiere cargar ese mes. Con ?anio=&mes= se puede cargar uno atrasado.
  const anio = Number(searchParams?.anio) || hoy.getFullYear();
  const mes = Number(searchParams?.mes) || (hoy.getMonth() + 1);

  let articulos: Articulo[] = [], stocks: StockMes[] = [];
  let err: string | null = null;
  try {
    [articulos, stocks] = await Promise.all([
      readSheet<Articulo>('Articulos'),
      readSheet<StockMes>('Stocks'),
    ]);
  } catch (e: any) { err = e?.message || 'No se pudieron leer los artículos.'; }

  if (err) {
    return (
      <div style={{ padding: '20px', fontFamily: 'system-ui, sans-serif' }}>
        <p style={{ color: '#dc2626', fontSize: '14px' }}>{err}</p>
      </div>
    );
  }

  const n = (v: any) => { const x = Number(v); return isNaN(x) ? 0 : x; };
  const prev = mesAnterior(anio, mes);
  const fila = (id: string, a: number, m: number) => stocks.find((s) =>
    String(s.id_articulo) === String(id) && String(s.anio) === String(a) && String(s.mes) === String(m));

  const items: ItemConteo[] = articulos
    .filter((a) => a.activo === 'SI')
    .map((a) => {
      const act = fila(a.id_articulo, anio, mes);
      const ant = fila(a.id_articulo, prev.anio, prev.mes);
      // Vacío no es cero: un stock_final en blanco significa que todavía nadie contó, y hay
      // que poder distinguirlo de un estante que de verdad está vacío.
      const crudo = String(act?.stock_final ?? '').trim();
      const ini = act ? n(act.stock_inicial) : n(ant?.stock_final);
      const comp = n(act?.compras);
      return {
        id_articulo: String(a.id_articulo),
        articulo: String(a.articulo),
        categoria: String(a.categoria || 'sin categoría'),
        unidad: String(a.unidad_medida || ''),
        yaContado: crudo !== '' && !isNaN(Number(crudo)),
        contado: crudo !== '' && !isNaN(Number(crudo)) ? n(act?.stock_final) : null,
        habia: ini,
        compro: comp,
        cerroMesAnterior: ant && String(ant.stock_final ?? '').trim() !== '' ? n(ant.stock_final) : null,
      };
    })
    .sort((x, y) => x.categoria.localeCompare(y.categoria, 'es') || x.articulo.localeCompare(y.articulo, 'es'));

  return (
    <ConteoManager
      items={items}
      anio={anio}
      mes={mes}
      nombre={user.nombre || user.email || ''}
      esAdmin={user.rol === 'admin'}
    />
  );
}
