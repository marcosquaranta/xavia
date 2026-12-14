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
        <h1 className="page-title">Notas de crédito para aprobar</h1>
        <p className="page-subtitle">
          Ninguna nota de crédito sale sola. Acá se decide: hasta que no aprietes,
          no se emite el CAE ni le llega nada al cliente.
        </p>
        <div className="card">
          <PendientesManager />
        </div>
      </div>
    </>
  );
}
