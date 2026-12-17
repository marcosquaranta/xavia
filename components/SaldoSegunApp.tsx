'use client';
import { useState } from 'react';

// ── Lo entregado contra lo facturado ─────────────────────────────────────────────────
//
// La cuenta corriente de arriba sale de Xubio. Esto la contrasta contra la planilla de
// Ventas: si los dos números no coinciden, salió mercadería que no se facturó, o se
// facturó algo que no salió. Ver lib/saldoSegunApp.ts.
//
// Se pide al apretar el botón y no con la página: lee la hoja de Ventas entera y la de
// Precios, y esta pantalla ya es la más lenta de la app. Es una duda puntual sobre un
// cliente, igual que el libro mayor.

const fmt = (n: number) => '$' + Math.round(n).toLocaleString('es-AR');
const fmtFecha = (f: string) => {
  const [y, m, d] = String(f || '').split('-');
  return d ? `${d}/${m}/${String(y).slice(2)}` : '—';
};

interface Datos {
  dias: number;
  entregado: number;
  conComprobante: number;
  sinComprobante: number;
  pendientes: number;
  facturado: number;
  facturasXubio: number;
  notasXubio: number;
  diferencia: number;
  filas: number;
  lineasSinFacturar: { fecha: string; sucursal: string; importe: number }[];
}

// Debajo de esto no se avisa. Son los redondeos de valorizar a precio de ficha contra el
// importe real del comprobante: un peso de diferencia por renglón, multiplicado por cien
// renglones, no es un problema de facturación y marcarlo en rojo enseña a ignorar el rojo.
const TOLERANCIA = 2000;

export default function SaldoSegunApp({ idControl, nombre }: { idControl: string; nombre: string }) {
  const [datos, setDatos] = useState<Datos | null>(null);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState('');

  async function pedir() {
    setCargando(true); setError('');
    try {
      const r = await fetch(`/api/cobranzas/segun-app?id_control=${encodeURIComponent(idControl)}`);
      const j = await r.json();
      if (!r.ok || j.error) throw new Error(j.error || 'No se pudo calcular.');
      setDatos(j);
    } catch (e: any) {
      setError(e?.message || 'No se pudo calcular.');
    } finally {
      setCargando(false);
    }
  }

  if (!datos) {
    return (
      <div style={{ marginTop: '10px', paddingTop: '8px', borderTop: '1px solid #f1f5f9' }}>
        <button type="button" onClick={pedir} disabled={cargando}
          style={{ fontSize: '11.5px', fontWeight: 700, padding: '5px 12px', borderRadius: '6px', border: '1px solid #c7d2fe', background: '#eef2ff', color: '#3730a3', cursor: cargando ? 'default' : 'pointer' }}>
          {cargando ? 'Calculando…' : '⇄ Comparar con lo que entregamos'}
        </button>
        <p style={{ margin: '5px 0 0', fontSize: '10.5px', color: '#64748b' }}>
          Lo de arriba sale de Xubio. Esto lo compara contra las ventas cargadas en la app.
        </p>
        {error && <p style={{ margin: '5px 0 0', fontSize: '11.5px', fontWeight: 600, color: '#dc2626' }}>{error}</p>}
      </div>
    );
  }

  const d = datos.diferencia;
  const hayDif = Math.abs(d) > TOLERANCIA;
  const faltaFacturar = d > 0;
  const color = !hayDif ? '#166534' : faltaFacturar ? '#b45309' : '#b91c1c';
  const fondo = !hayDif ? '#f0fdf4' : faltaFacturar ? '#fffbeb' : '#fef2f2';
  const borde = !hayDif ? '#bbf7d0' : faltaFacturar ? '#fde68a' : '#fecaca';

  const fila = (etiqueta: string, valor: string, nota?: string) => (
    <tr>
      <td style={{ fontSize: '11.5px', color: '#475569', padding: '3px 0' }}>
        {etiqueta}
        {nota && <span style={{ display: 'block', fontSize: '10px', color: '#94a3b8' }}>{nota}</span>}
      </td>
      <td style={{ fontSize: '12px', fontWeight: 600, textAlign: 'right', padding: '3px 0', whiteSpace: 'nowrap' }}>{valor}</td>
    </tr>
  );

  return (
    <div style={{ marginTop: '10px', paddingTop: '8px', borderTop: '1px solid #f1f5f9' }}>
      <div style={{ background: fondo, border: `1px solid ${borde}`, borderRadius: '8px', padding: '8px 10px' }}>
        <p style={{ margin: '0 0 6px', fontSize: '12px', fontWeight: 700, color }}>
          {!hayDif
            ? '✓ Lo entregado coincide con lo facturado'
            : faltaFacturar
              ? `Falta facturar ${fmt(Math.abs(d))}`
              : `Facturado de más por ${fmt(Math.abs(d))}`}
        </p>

        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <tbody>
            {fila('Entregado según la app', fmt(datos.entregado), `${datos.filas} ventas cargadas, a precio de ficha`)}
            {fila('Facturado según Xubio', fmt(datos.facturado),
              datos.notasXubio > 0 ? `${fmt(datos.facturasXubio)} en facturas − ${fmt(datos.notasXubio)} en notas de crédito` : undefined)}
            <tr><td colSpan={2} style={{ borderTop: '1px solid ' + borde, padding: 0 }} /></tr>
            {fila('Diferencia', (d >= 0 ? '+' : '−') + fmt(Math.abs(d)))}
          </tbody>
        </table>

        {datos.pendientes > 0 && (
          <p style={{ margin: '6px 0 0', fontSize: '11px', color: '#92400e' }}>
            {fmt(datos.pendientes)} se mandaron a facturar y Xubio todavía no los emitió. Hasta que salgan no están de ninguno de los dos lados.
          </p>
        )}

        {hayDif && faltaFacturar && datos.lineasSinFacturar.length > 0 && (
          <div style={{ marginTop: '6px' }}>
            <p style={{ margin: '0 0 3px', fontSize: '11px', fontWeight: 600, color: '#92400e' }}>
              Ventas sin comprobante ({fmt(datos.sinComprobante)}):
            </p>
            <ul style={{ margin: 0, paddingLeft: '16px' }}>
              {datos.lineasSinFacturar.slice(0, 8).map((l, i) => (
                <li key={i} style={{ fontSize: '11px', color: '#475569' }}>
                  {fmtFecha(l.fecha)}{l.sucursal ? ` · ${l.sucursal}` : ''} — {fmt(l.importe)}
                </li>
              ))}
              {datos.lineasSinFacturar.length > 8 && (
                <li style={{ fontSize: '11px', color: '#94a3b8' }}>y {datos.lineasSinFacturar.length - 8} más</li>
              )}
            </ul>
          </div>
        )}

        {hayDif && !faltaFacturar && (
          <p style={{ margin: '6px 0 0', fontSize: '11px', color: '#7f1d1d' }}>
            Hay más facturado que entregado. Puede ser un comprobante duplicado o una venta que no se cargó.
            Pasá <strong>Cotejar con Xubio</strong> por {nombre} para ver número por número.
          </p>
        )}

        <p style={{ margin: '6px 0 0', fontSize: '10px', color: '#94a3b8' }}>
          Últimos {datos.dias} días. Lo entregado se valoriza a los precios de la ficha, con IVA, así que puede
          diferir en unos pesos del importe exacto de cada comprobante.
        </p>
      </div>
    </div>
  );
}
