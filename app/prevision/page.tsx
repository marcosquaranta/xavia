import { redirect } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth';
import { readSheet } from '@/lib/sheets';
import { fechaArgentinaHoy } from '@/lib/ocupacion';
import { preverCosecha, lotesParaConfirmar, HOJA_PREVISION, type FilaPrevision } from '@/lib/previsionCosecha';
import type { Lote, VentaDia } from '@/lib/types';
import Header from '@/components/Header';
import PrevisionManager from './PrevisionManager';

export const dynamic = 'force-dynamic';

// Va para todos los roles. El que sabe cuándo sale un lote es el que camina las naves, no el
// que mira la plata: si esto fuera de admin, la única persona que puede confirmar la
// previsión no podría entrar.
export default async function PrevisionPage() {
  const user = await getCurrentUser();
  if (!user) redirect('/login');

  let lotes: Lote[] = [], ventas: VentaDia[] = [], confirmaciones: FilaPrevision[] = [];
  let err: string | null = null;
  try {
    [lotes, ventas] = await Promise.all([
      readSheet<Lote>('Lotes'),
      readSheet<VentaDia>('Ventas'),
    ]);
    // La hoja se crea sola la primera vez que alguien confirma algo (ver
    // /api/prevision/confirmar). Hasta entonces no existe, y eso no es un error: es una
    // previsión sin confirmar todavía.
    confirmaciones = await readSheet<FilaPrevision>(HOJA_PREVISION).catch(() => []);
  } catch (e: any) { err = e?.message || 'Error'; }

  const hoy = fechaArgentinaHoy();
  const prevision = err ? null : preverCosecha(lotes, ventas, confirmaciones, hoy);

  return (
    <>
      <Header user={user} current="prevision" />
      <div className="container">
        <h1 className="page-title">Previsión de cosecha</h1>
        <p className="page-subtitle">Esta semana y la que viene · la cantidad la calcula la app, la fecha la confirma quien mira las naves</p>
        {err && <div className="alert-box error">{err}</div>}
        {prevision && (
          <PrevisionManager
            prevision={prevision}
            lotes={lotesParaConfirmar(prevision)}
            usuario={user.email}
          />
        )}
      </div>
    </>
  );
}
