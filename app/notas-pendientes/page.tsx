import { redirect } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth';
import Header from '@/components/Header';
import PendientesManager from './PendientesManager';

export const dynamic = 'force-dynamic';

export default async function NotasPendientesPage() {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  if (user.rol !== 'admin') redirect('/panel');

  return (
    <>
      <Header user={user} current="ventas" />
      <div className="container">
        <h1 className="page-title">Correcciones para aprobar</h1>
        <p className="page-subtitle">
          Lo que cambió después de facturar: notas de crédito y facturas por la diferencia.
          Ninguna sale sola; hasta que no aprietes, al cliente no le llega nada.
        </p>
        <div className="card">
          <PendientesManager />
        </div>
      </div>
    </>
  );
}
