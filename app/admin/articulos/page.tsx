import { redirect } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth';
import { readSheet } from '@/lib/sheets';
import type { Articulo, Semilla } from '@/lib/types';
import Header from '@/components/Header';
import ArticulosManager from './ArticulosManager';
import SemillasEnStock from './SemillasEnStock';

export const dynamic = 'force-dynamic';

export default async function ArticulosPage() {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  if (user.rol !== 'admin') redirect('/panel');

  // Las semillas se leen acá porque ahora se muestran en esta pantalla (ver
  // SemillasEnStock.tsx). Si la hoja no existe o falla, la sección queda vacía y los
  // artículos se ven igual: es una tabla de consulta, no puede voltear la página.
  const [articulos, semillas] = await Promise.all([
    readSheet<Articulo>('Articulos'),
    readSheet<Semilla>('Semillas').catch(() => [] as Semilla[]),
  ]);

  return (
    <>
      <Header user={user} current="admin" />
      <div className="container">
        <h1 className="page-title">Artículos de stock</h1>
        <p className="page-subtitle">Categorías, unidades y fórmula de uso teórico por artículo · Semillas y batches</p>
        <ArticulosManager articulos={articulos} />
        <SemillasEnStock semillas={semillas} />
      </div>
    </>
  );
}
