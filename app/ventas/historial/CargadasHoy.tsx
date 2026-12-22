import type { CSSProperties, ReactNode } from 'react';
import Link from 'next/link';
import { ventasCargadasPorDia } from '@/lib/ventasCargadas';

const caja: CSSProperties = {
  display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px 14px',
  background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '8px', padding: '10px 14px',
  marginBottom: '14px', fontSize: '13px',
};

export function CargadasHoyCaja({ children }: { children: ReactNode }) {
  return (
    <div style={caja}>
      <span><strong>Ventas cargadas de hoy:</strong> {children}</span>
      <Link href="/ventas/cargadas" style={{ color: '#1d4ed8', fontWeight: 700, whiteSpace: 'nowrap' }}>
        Ver ventas cargadas →
      </Link>
    </div>
  );
}

export default async function CargadasHoy() {
  // Es un resumen: si no se puede leer, queda el link y el historial sigue andando.
  const dias = await ventasCargadasPorDia(1).catch((e) => {
    console.error('[historial] ventas cargadas de hoy:', e);
    return null;
  });
  if (!dias) return <CargadasHoyCaja>no se pudo leer el resumen.</CargadasHoyCaja>;

  const grupos = dias[0]?.grupos || [];
  if (!grupos.length) return <CargadasHoyCaja>todavía no hay ninguna.</CargadasHoyCaja>;

  const total = grupos.reduce((a, g) => a + g.total, 0);
  const cuantas = (e: string) => grupos.filter((g) => g.estado === e).length;
  const esperando = cuantas('esperando');
  const conRemito = cuantas('con_remito');
  const sinRemito = cuantas('sin_remito');
  const partes = [
    `${grupos.length} ${grupos.length === 1 ? 'venta' : 'ventas'}`,
    `$${total.toLocaleString('es-AR')}`,
    esperando ? `${esperando} sin facturar` : '',
    conRemito ? `${conRemito} con factura y remito` : '',
    sinRemito ? `${sinRemito} con factura, sin remito` : '',
  ].filter(Boolean);
  return <CargadasHoyCaja>{partes.join(' · ')}</CargadasHoyCaja>;
}
