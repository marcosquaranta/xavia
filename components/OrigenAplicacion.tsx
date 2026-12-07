'use client';
import type { OrigenAplicacion, CausaDiferencia } from '@/lib/origenAplicacion';
import BuscarDiferencia from './BuscarDiferencia';

// ── A dónde se fue el resultado del mes ──────────────────────────────────────────────
//
// Un resultado positivo y una caja que no creció es la situación normal, no un error, y
// hasta que no se ve el puente entre los dos se vive como "los números no cierran".
//
// Lo que no cierra entre la caja esperada y la real se muestra como tal. No se ajusta contra
// nada: una diferencia visible es un dato —casi siempre falta cargar un saldo o un cobro— y
// una diferencia escondida es un error que nadie va a encontrar.

const fmt = (n: number) => (n < 0 ? '−' : '') + '$' + Math.abs(Math.round(n)).toLocaleString('es-AR');

export default function OrigenAplicacionCard({ datos, causas = [], nombreMes, anio, mes }: {
  datos: OrigenAplicacion; causas?: CausaDiferencia[]; nombreMes: string;
  // El mes que se esta cerrando: lo necesita el analisis de la diferencia, que vuelve a
  // leer los datos del servidor para poder mirar movimiento por movimiento.
  anio: number; mes: number;
}) {
  const { resultado, lineas, cajaEsperada, cajaReal, sinExplicar } = datos;
  const { cajaInicio, cajaFin } = datos;
  const { porCuentasQueNoCierran, porElPuente, movimientoSinConfirmar, cuentasSinReal } = datos;

  return (
    <div className="card" style={{ marginBottom: '14px' }}>
      <p className="card-title">A dónde se fue el resultado — {nombreMes}</p>
      <p className="card-sub">
        El resultado del mes casi nunca está en la caja, y eso no es un error: se vendió y todavía no se cobró,
        se compró y todavía no se pagó, o quedó plata inmovilizada en el depósito.
      </p>

      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px', marginTop: '10px' }}>
        <tbody>
          <tr style={{ borderBottom: '1px solid #f3f4f6' }}>
            <td style={{ padding: '7px 8px', fontWeight: 700 }}>Resultado del mes</td>
            <td style={{ padding: '7px 8px', textAlign: 'right', fontWeight: 800, fontVariantNumeric: 'tabular-nums', color: resultado >= 0 ? '#059669' : '#dc2626' }}>
              {fmt(resultado)}
            </td>
          </tr>

          {lineas.map((l) => (
            <tr key={l.label} style={{ borderBottom: '1px solid #f9fafb' }}>
              <td style={{ padding: '5px 8px 5px 20px', color: '#374151' }}>
                {l.label}
                <span style={{ display: 'block', fontSize: '11px', color: '#9ca3af' }}>{l.detalle}</span>
              </td>
              <td style={{ padding: '5px 8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums', color: l.monto >= 0 ? '#059669' : '#b45309' }}>
                {l.monto >= 0 ? '+' : ''}{fmt(l.monto)}
              </td>
            </tr>
          ))}

          {/* ── Las dos son VARIACIONES ────────────────────────────────────────────
              Decía "debería haber QUEDADO en caja" arriba de "lo que de verdad se MOVIÓ", y
              las dos son lo mismo: cuánto se movió la caja en el mes, no cuánta hay. Un
              saldo y una variación con etiquetas que no lo aclaran es exactamente lo que
              hacía que el bloque no se entendiera —Marcos: "no es tan claro"— y encima
              invita a comparar la variación esperada contra el saldo de la cuenta, que no
              tienen por qué parecerse en nada. */}
          <tr style={{ borderTop: '2px solid #e5e7eb' }}>
            <td style={{ padding: '7px 8px', fontWeight: 700 }}>
              Así debería haberse movido la caja
              <span style={{ display: 'block', fontSize: '11px', fontWeight: 400, color: '#9ca3af' }}>
                El resultado más todo lo de arriba. Es la variación del mes, no el saldo.
              </span>
            </td>
            <td style={{ padding: '7px 8px', textAlign: 'right', fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}>{fmt(cajaEsperada)}</td>
          </tr>

          {cajaReal === null ? (
            <tr>
              <td colSpan={2} style={{ padding: '7px 8px', fontSize: '12px', color: '#b45309' }}>
                No hay saldos cargados de los dos meses, así que no se puede contrastar contra la caja real.
                Se cargan en el bloque de cobranzas y saldos de más abajo.
              </td>
            </tr>
          ) : (
            <>
              <tr>
                <td style={{ padding: '7px 8px', fontWeight: 700 }}>
                  Así se movió de verdad
                  {cajaInicio !== null && cajaFin !== null && (
                    <span style={{ display: 'block', fontSize: '11px', fontWeight: 400, color: '#9ca3af' }}>
                      Sumando todas las cuentas: de {fmt(cajaInicio)} al cierre del mes anterior a {fmt(cajaFin)} al
                      cierre de este.
                    </span>
                  )}
                </td>
                <td style={{ padding: '7px 8px', textAlign: 'right', fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}>{fmt(cajaReal)}</td>
              </tr>
              <tr style={{ background: Math.abs(sinExplicar || 0) > 1000 ? '#fffbeb' : '#f0fdf4' }}>
                <td style={{ padding: '7px 8px', fontWeight: 700, color: Math.abs(sinExplicar || 0) > 1000 ? '#92400e' : '#166534' }}>
                  Sin explicar
                  {/* La resta, dicha en palabras. El número solo no dice para qué lado está
                      el problema, y "sin explicar: −$1.100.000" se lee igual de mal si falta
                      plata que si sobra, que son dos búsquedas distintas. */}
                  {Math.abs(sinExplicar || 0) > 1000 && (
                    <span style={{ display: 'block', fontSize: '11px', fontWeight: 400, color: '#b45309' }}>
                      La caja se movió {fmt(Math.abs(sinExplicar || 0))} {(sinExplicar || 0) > 0 ? 'mejor' : 'peor'} de lo
                      que explican los renglones de arriba.
                    </span>
                  )}
                </td>
                <td style={{ padding: '7px 8px', textAlign: 'right', fontWeight: 800, fontVariantNumeric: 'tabular-nums', color: Math.abs(sinExplicar || 0) > 1000 ? '#92400e' : '#166534' }}>
                  {fmt(sinExplicar || 0)}
                </td>
              </tr>
            </>
          )}
        </tbody>
      </table>

      {/* ── De qué está hecho el "sin explicar" ─────────────────────────────────────
          Un solo número junta dos problemas que se arreglan en lugares distintos, y
          entonces no se arregla ninguno. Partido, cada mitad dice qué hacer:
            · lo que el banco dice y la app no registró  → cargar el movimiento que falta,
              y abajo está en qué cuenta;
            · lo que el puente no llega a explicar       → no se arregla cargando nada: es
              un desfase entre lo devengado y lo pagado que este puente todavía no modela. */}
      {cajaReal !== null && Math.abs(sinExplicar || 0) > 1000 && (
        <div style={{ marginTop: '10px', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '7px', padding: '9px 11px' }}>
          <p style={{ margin: '0 0 6px', fontSize: '11.5px', fontWeight: 700, color: '#92400e' }}>
            Ese «sin explicar» son dos cosas distintas
          </p>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12.5px' }}>
            <tbody>
              <tr>
                <td style={{ padding: '3px 0', color: '#374151' }}>
                  Lo que el resumen dice y la app no registró
                  <span style={{ display: 'block', fontSize: '11px', color: '#9ca3af' }}>
                    Suma de las diferencias de cada cuenta. Se arregla cargando el movimiento que falta — abajo dice en cuál.
                  </span>
                </td>
                <td style={{ padding: '3px 0', textAlign: 'right', fontWeight: 700, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                  {fmt(porCuentasQueNoCierran || 0)}
                </td>
              </tr>
              <tr style={{ borderTop: '1px solid #fde68a' }}>
                <td style={{ padding: '3px 0', color: '#374151' }}>
                  Lo que el puente no llega a explicar
                  <span style={{ display: 'block', fontSize: '11px', color: '#9ca3af' }}>
                    Todo registrado y aun así la caja no coincide: queda un desfase entre lo que costó el mes y lo que
                    efectivamente se pagó que estas líneas todavía no nombran. Cargar más movimientos no lo mueve.
                  </span>
                </td>
                <td style={{ padding: '3px 0', textAlign: 'right', fontWeight: 700, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                  {fmt(porElPuente || 0)}
                </td>
              </tr>
            </tbody>
          </table>

          {/* ── Por dónde buscar ese residuo ──────────────────────────────────────────
              Decir "no se puede explicar" y nada más deja a quien lo lee sin nada que
              hacer: no se busca algo que no tiene nombre. Esto NO lo descompone —si se
              pudiera, serían renglones del puente— pero lista los sospechosos habituales
              con su monto, para poder descartarlos de a uno. */}
          {(datos.pistas || []).length > 0 && (
            <div style={{ marginTop: '9px', borderTop: '1px solid #fde68a', paddingTop: '8px' }}>
              <p style={{ margin: '0 0 5px', fontSize: '11.5px', fontWeight: 700, color: '#92400e' }}>
                Por dónde buscar — lo que suele estar adentro
              </p>
              <ul style={{ margin: 0, paddingLeft: '17px' }}>
                {(datos.pistas || []).map((p, i) => (
                  <li key={i} style={{ marginBottom: '4px', fontSize: '11.5px', color: '#374151', lineHeight: 1.5 }}>
                    <strong>{p.titulo}: {fmt(p.monto)}</strong>
                    <span style={{ color: '#9ca3af' }}> — {p.detalle}</span>
                  </li>
                ))}
              </ul>
              <p style={{ margin: '6px 0 0', fontSize: '10.5px', color: '#9ca3af', lineHeight: 1.45 }}>
                Son candidatos, no una descomposición: pueden sumar más o menos que el residuo.
                Sirven para descartar, que es como se encuentra el que sí está.
              </p>
            </div>
          )}

          {/* ── Buscar el residuo ─────────────────────────────────────────────────────
              Acá había un instructivo de cinco pasos, siempre el mismo, que no miraba los
              datos del mes. Marcos: «no me es claro... me gustaría que pudieses buscar vos
              con IA analizando toda la info y decirme qué puede ser». El problema no era el
              orden de los pasos: era que le dejaba al lector todo el trabajo de cruzar los
              números, que es justamente el trabajo. Ver components/BuscarDiferencia.tsx. */}
          <BuscarDiferencia anio={anio} mes={mes} />
          {/* Cuánto de todo esto es directamente incertidumbre. No es un error: es que no
              hay con qué comparar. Mientras sea grande, el "sin explicar" no significa nada
              y buscar el movimiento que falta es perder el tiempo. */}
          {cuentasSinReal.length > 0 && (
            <p style={{ margin: '7px 0 0', fontSize: '11.5px', color: '#92400e', lineHeight: 1.5 }}>
              Antes de buscar nada: {cuentasSinReal.length === 1 ? 'la cuenta' : 'las cuentas'}{' '}
              <strong>{cuentasSinReal.join(', ')}</strong> no {cuentasSinReal.length === 1 ? 'tiene' : 'tienen'} saldo
              del resumen cargado, y entre todas movieron <strong>{fmt(movimientoSinConfirmar)}</strong> sin
              confirmar. Mientras eso siga así, nada de lo de arriba se puede dar por cierto.
            </p>
          )}
        </div>
      )}

      {/* Las causas CALCULADAS, con nombre y monto. Enumerar causas posibles obliga a salir a
          buscar cuál; decir "Caja MQ: faltan $180.000" termina la búsqueda ahí mismo. */}
      {causas.length > 0 && (
        <div style={{ marginTop: '10px', borderTop: '1px solid #f3f4f6', paddingTop: '8px' }}>
          <p style={{ margin: '0 0 6px', fontSize: '11px', fontWeight: 700, color: '#6b7280', textTransform: 'uppercase' }}>
            De dónde sale la diferencia
          </p>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12.5px' }}>
            <tbody>
              {causas.map((c, i) => (
                <tr key={`${c.cuenta}-${c.motivo}-${i}`} style={{ borderTop: '1px solid #f9fafb' }}>
                  <td style={{ padding: '4px 8px', fontWeight: 600, whiteSpace: 'nowrap' }}>{c.cuenta}</td>
                  <td style={{ padding: '4px 8px', color: '#6b7280' }}>{c.detalle}</td>
                  <td style={{ padding: '4px 8px', textAlign: 'right', fontWeight: 700, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', color: c.monto === 0 ? '#9ca3af' : c.monto > 0 ? '#059669' : '#dc2626' }}>
                    {c.monto === 0 ? '—' : `${c.monto > 0 ? '+' : ''}${fmt(c.monto)}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {cajaReal !== null && Math.abs(sinExplicar || 0) > 1000 && causas.length === 0 && (
        <p style={{ margin: '8px 0 0', fontSize: '11.5px', color: '#92400e', lineHeight: 1.5 }}>
          Todas las cuentas cuadran, así que la diferencia no está en los saldos: quedó un cobro o un gasto sin
          registrar, o pasó por un medio de pago que no se está siguiendo.
        </p>
      )}
    </div>
  );
}
