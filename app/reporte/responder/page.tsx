import { redirect } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth';
import Header from '@/components/Header';
import { alertasPendientes } from '@/lib/respuestasSemanales';
import type { AreaDestacado } from '@/lib/reporteSemanal';
import ResponderManager from './ResponderManager';

export const dynamic = 'force-dynamic';

const TITULO: Record<AreaDestacado, string> = {
  ventas: 'Juan Pablo — Ventas',
  operaciones: 'Marcelo — Operaciones',
};

// ── Contestar los temas de la semana ─────────────────────────────────────────────────
//
// Se entra desde el botón del reporte semanal. No es de admin: el punto es que lo abran
// Juan Pablo y Marcelo, que no son admin. Lo único que se puede hacer acá es escribir una
// respuesta sobre las alertas de la propia área — no se toca ningún dato de la app.
export default async function ResponderPage({
  searchParams,
}: { searchParams: { area?: string } }) {
  const user = await getCurrentUser();
  if (!user) redirect('/login');

  const area = (searchParams?.area === 'operaciones' ? 'operaciones' : 'ventas') as AreaDestacado;
  const { semana, filas } = await alertasPendientes(area);

  return (
    <>
      <Header user={user} current="panel" />
      <div className="container" style={{ maxWidth: '720px' }}>
        <h1 className="page-title">{TITULO[area]}</h1>
        <p className="page-subtitle">
          {semana
            ? `Los temas del reporte del ${semana}. Contestá los que puedas y mandá el resumen.`
            : 'Todavía no salió ningún reporte semanal con temas para contestar.'}
        </p>

        {/* Las dos áreas, para poder saltar sin volver al mail. */}
        <div style={{ display: 'flex', gap: '8px', margin: '0 0 16px' }}>
          {(['ventas', 'operaciones'] as const).map((a) => (
            <a key={a} href={`/reporte/responder?area=${a}`}
              style={{
                fontSize: '12.5px', padding: '5px 11px', borderRadius: '6px', textDecoration: 'none',
                fontWeight: a === area ? 700 : 400,
                background: a === area ? '#166534' : '#f3f4f6',
                color: a === area ? 'white' : '#374151',
              }}>
              {TITULO[a]}
            </a>
          ))}
        </div>

        <ResponderManager area={area} semana={semana} filas={filas.map((f) => ({
          id_fila: String(f.id_fila), tono: String(f.tono), titulo: String(f.titulo),
          detalle: String(f.detalle), respuesta: String(f.respuesta || ''),
          respondido_por: String(f.respondido_por || ''),
        }))} />
      </div>
    </>
  );
}
