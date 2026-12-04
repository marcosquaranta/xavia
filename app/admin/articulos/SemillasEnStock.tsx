import type { Semilla } from '@/lib/types';

// ══ Las semillas, dentro de Artículos de stock ════════════════════════════════════════
//
// Vivían en su propio botón del menú de admin (`/admin/semillas`). Marcos las mudó acá el
// 4-dic-2026: una semilla ES un artículo de stock, y buscarla en otra pantalla era una
// pregunta más ("¿dónde estaba eso?") para una tabla que se mira de vez en cuando.
//
// Es de solo lectura, igual que antes. Los batches se cargan y se editan en la planilla:
// la fila tiene precio, proveedor y notas, y no hay un formulario acá que valga más que
// escribirla donde está. Lo que sí hace falta desde la app es ELEGIR una semilla al dar de
// alta un lote, y eso ya está en Cultivos → Nuevo lote.
export default function SemillasEnStock({ semillas }: { semillas: Semilla[] }) {
  const activa = (s: Semilla) => String(s.activo || '').trim().toUpperCase() !== 'NO';
  // Las activas primero y las más nuevas arriba: lo que se está usando es lo que se busca.
  const orden = [...semillas].sort((a, b) =>
    Number(activa(b)) - Number(activa(a))
    || String(b.fecha_recepcion || '').localeCompare(String(a.fecha_recepcion || '')));
  const vivas = orden.filter(activa).length;

  return (
    <div style={{ marginTop: '32px' }}>
      <p className="card-title" style={{ margin: '0 0 2px' }}>🌱 Semillas y batches</p>
      <p className="card-sub" style={{ marginBottom: '10px' }}>
        {semillas.length
          ? `${vivas} ${vivas === 1 ? 'batch activo' : 'batches activos'} de ${semillas.length}. `
          : ''}
        Se cargan y se editan en la planilla, hoja <strong>Semillas</strong>. Para usar una en un lote nuevo,
        Cultivos → Nuevo lote.
      </p>
      <div className="card" style={{ padding: 0, overflowX: 'auto' }}>
        {!semillas.length ? (
          <p style={{ color: '#9ca3af', textAlign: 'center', padding: '20px', margin: 0, fontSize: '13px' }}>
            No hay semillas cargadas.
          </p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Batch</th>
                <th>Variedad</th>
                <th>Proveedor</th>
                <th>Recibido</th>
                <th style={{ textAlign: 'right' }}>Cantidad</th>
                <th>Stock</th>
              </tr>
            </thead>
            <tbody>
              {orden.map((s, i) => (
                <tr key={s.id_semilla || i} style={{ opacity: activa(s) ? 1 : 0.5 }}>
                  <td style={{ fontFamily: 'monospace', fontSize: '12px' }}>
                    {s.batch || s.id_semilla || '—'}
                    {!activa(s) && <span style={{ color: '#9ca3af', fontFamily: 'system-ui', fontSize: '11px' }}> · inactiva</span>}
                  </td>
                  <td>{s.variedad || '—'}</td>
                  <td style={{ color: '#6b7280' }}>{s.proveedor || '—'}</td>
                  <td style={{ color: '#6b7280', fontSize: '12px' }}>{String(s.fecha_recepcion || '').split(/[T ]/)[0] || '—'}</td>
                  <td style={{ textAlign: 'right' }}>
                    {Number(s.cantidad_recibida) ? Number(s.cantidad_recibida).toLocaleString('es-AR') : '—'}
                    {s.unidad ? <span style={{ color: '#9ca3af', fontSize: '11px' }}> {s.unidad}</span> : ''}
                  </td>
                  <td style={{ color: '#6b7280', fontSize: '12px' }}>{s.stock_estimado || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
