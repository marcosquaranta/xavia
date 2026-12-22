import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth';
import { ventasCargadasPorDia } from '@/lib/ventasCargadas';
import Header from '@/components/Header';
import CargadasManager from './CargadasManager';

export const dynamic = 'force-dynamic';

// ══ Ventas cargadas ═══════════════════════════════════════════════════════════════════
//
// Desde que la factura sale cuando el reparto confirma el remito, la pantalla de Ventas
// solo CARGA. Hacía falta un lugar donde ver lo otro: qué se cargó cada día, qué se
// facturó y —lo que importa— si se facturó contra un remito confirmado o sin él.
//
// Las tres situaciones son distintas y antes se veían iguales:
//
//   · Con remito   → alguien dijo qué se entregó y la factura salió con eso.
//   · Sin remito   → se facturó lo que se había cargado porque nadie confirmó. Nadie dijo
//                    que se entregó eso: si estaba mal, hay que corregirlo con una NC.
//   · Esperando    → todavía no se facturó. Se puede forzar desde acá.
const DIAS = 10;

export default async function VentasCargadasPage() {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  // Plata = solo admin, igual que el resto de Ventas.
  if (user.rol !== 'admin') redirect('/panel');

  const dias = await ventasCargadasPorDia(DIAS);

  return (
    <>
      <Header user={user} current="ventas" />
      <div className="container">
        <Link href="/ventas" style={{ fontSize: '13px', display: 'inline-block', marginBottom: '14px' }}>← Volver a Ventas</Link>
        <h1 className="page-title">Ventas cargadas</h1>
        <p className="page-subtitle">
          Qué se cargó cada día y qué pasó con eso. La factura sale cuando el reparto confirma la entrega;
          lo que nadie confirma se factura solo a las 14, <strong>con las cantidades que se cargaron</strong>.{' '}
          <Link href="/ventas/historial" style={{ color: '#2563eb', fontWeight: 600 }}>Historial de facturación</Link> es para corregir lo que ya salió.
        </p>
        <CargadasManager dias={dias} />
      </div>
    </>
  );
}
