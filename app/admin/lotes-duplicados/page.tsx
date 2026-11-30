import { redirect } from 'next/navigation';
import Link from 'next/link';
import { getCurrentUser } from '@/lib/auth';
import Header from '@/components/Header';
import DuplicadosManager from './DuplicadosManager';

export const dynamic = 'force-dynamic';

// El plan se pide desde el cliente y no acá: la pantalla tiene que poder volver a pedirlo
// después de aplicar, sin recargar, para mostrar que no quedó nada.
export default async function LotesDuplicadosPage() {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  if (user.rol !== 'admin') redirect('/panel');
  return (
    <>
      <Header user={user} current="admin" />
      <div className="container">
        <Link href="/admin" style={{ fontSize: '13px', display: 'inline-block', marginBottom: '14px' }}>← Volver a Admin</Link>
        <h1 className="page-title">Lotes con el mismo número</h1>
        <p className="page-subtitle">
          Dos filas de la planilla con el mismo número de lote. Mientras estén así, ese lote <strong>no se puede
          cosechar ni editar</strong>: cada vez que la app escribe por número, pega en la primera fila que encuentra.
          Y si las dos están vivas, la ocupación las cuenta a las dos.
        </p>
        <DuplicadosManager />
      </div>
    </>
  );
}
