import { redirect } from 'next/navigation';
import Link from 'next/link';
import { getCurrentUser } from '@/lib/auth';
import { leerComprobante } from '@/lib/xubio';
import Header from '@/components/Header';

export const dynamic = 'force-dynamic';

// ══ Un comprobante, como se lo mandamos (o no) al cliente ══════════════════════════════
//
// Marcos, 10-dic-2026: "avisame qué comprobantes se enviaron en el día, tanto facturas como
// NC, para saber qué mandaron. Y dejame hacer click en cada una para ver qué tiene".
//
// El aviso diario decía el número y el cliente, que alcanza para saber que algo salió y no
// para saber QUÉ salió. Para eso había que entrar a Xubio, buscarla y abrirla — y con eso,
// en la práctica, no se revisa ninguna.
//
// Esta pantalla se abre desde el link del mail y muestra los renglones: qué producto, qué
// cantidad, a qué precio. Se lee de Xubio en el momento y no de nuestra planilla, porque lo
// que importa es lo que de verdad dice el comprobante que le llegó al cliente, no lo que la
// app creía estar emitiendo. Cuando los dos no coinciden, el que tiene razón es Xubio.
//
// Es de plata, así que es solo admin, igual que el resto de facturación.

const $ = (n: any) => '$' + Math.round(Number(n) || 0).toLocaleString('es-AR');

export default async function ComprobantePage({ params }: { params: { id: string } }) {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  if (user.rol !== 'admin') redirect('/panel');

  const transaccionid = Number(params.id) || 0;
  const c = transaccionid ? await leerComprobante(transaccionid).catch(() => null) : null;

  if (!c) {
    return (
      <>
        <Header user={user} current="/facturacion" />
        <main className="container">
          <div className="card">
            <p style={{ margin: 0 }}>
              No se pudo leer el comprobante {transaccionid || params.id} en Xubio.
            </p>
            <p style={{ margin: '8px 0 0', fontSize: '13px', color: '#6b7280' }}>
              Puede ser que el id no exista o que Xubio no haya respondido. Está en Xubio igual:
              el comprobante no depende de esta pantalla.
            </p>
            <p style={{ margin: '12px 0 0' }}>
              <Link href="/facturacion" style={{ color: '#1d4ed8', fontWeight: 700 }}>← Facturación</Link>
            </p>
          </div>
        </main>
      </>
    );
  }

  const items: any[] = Array.isArray(c.transaccionProductoItems) ? c.transaccionProductoItems : [];
  const esNC = Number(c.tipo) === 3;
  const numero = String(c.numeroDocumento || '');
  const cliente = String(c?.cliente?.nombre || '');
  const cae = String(c.cae || c.CAE || '').trim();
  const total = Number(c.importetotal) || 0;

  return (
    <>
      <Header user={user} current="/facturacion" />
      <main className="container">
        <div className="card">
          <p style={{ margin: '0 0 2px', fontSize: '12px', color: '#6b7280', fontWeight: 700 }}>
            {esNC ? 'NOTA DE CRÉDITO' : 'FACTURA'}
          </p>
          <h2 style={{ margin: '0 0 2px', fontSize: '20px' }}>{numero}</h2>
          <p style={{ margin: '0 0 12px', fontSize: '14px', color: '#374151' }}>
            {cliente} · {String(c.fecha || '').slice(0, 10)}
          </p>

          <p style={{ margin: '0 0 14px', fontSize: '12.5px', color: cae ? '#166534' : '#b45309' }}>
            {cae
              ? <>CAE {cae}{c.caeVto ? ` · vence ${String(c.caeVto).slice(0, 10)}` : ''}</>
              : 'Sin CAE. Una factura sin autorizar no existe para AFIP.'}
          </p>

          {items.length === 0 ? (
            <p style={{ margin: 0, fontSize: '13px', color: '#6b7280' }}>
              Xubio no devolvió los renglones de este comprobante.
            </p>
          ) : (
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
              <thead>
                <tr>
                  {['Producto', 'Cant.', 'Precio', 'Subtotal'].map((h, i) => (
                    <th key={h} style={{
                      textAlign: i === 0 ? 'left' : 'right', padding: '6px 4px',
                      borderBottom: '1px solid #e5e7eb', fontSize: '11px', color: '#6b7280',
                    }}>{h.toUpperCase()}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {items.map((it, i) => {
                  const cant = Number(it.cantidad) || 0;
                  const precio = Number(it.precio) || 0;
                  return (
                    <tr key={i}>
                      <td style={{ padding: '6px 4px', borderBottom: '1px solid #f3f4f6' }}>
                        {String(it?.producto?.nombre || it?.descripcion || '—')}
                        {it?.descripcion && it?.producto?.nombre && it.descripcion !== it.producto.nombre && (
                          <span style={{ color: '#9ca3af' }}> · {String(it.descripcion)}</span>
                        )}
                      </td>
                      <td style={{ padding: '6px 4px', borderBottom: '1px solid #f3f4f6', textAlign: 'right' }}>{cant.toLocaleString('es-AR')}</td>
                      <td style={{ padding: '6px 4px', borderBottom: '1px solid #f3f4f6', textAlign: 'right' }}>{$(precio)}</td>
                      <td style={{ padding: '6px 4px', borderBottom: '1px solid #f3f4f6', textAlign: 'right', fontWeight: 700 }}>{$(cant * precio)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}

          <p style={{ margin: '12px 0 0', fontSize: '15px', fontWeight: 800, textAlign: 'right' }}>
            Total {$(Math.abs(total))}
          </p>
          {/* El total de Xubio ya trae el IVA; los renglones de un cliente A son netos.
              Decirlo evita la cuenta que no cierra por 10,5% y que ya costó un día entero. */}
          <p style={{ margin: '2px 0 0', fontSize: '11.5px', color: '#9ca3af', textAlign: 'right' }}>
            El total es el de Xubio, con IVA. Los precios de los renglones de un cliente A son netos.
          </p>

          <p style={{ margin: '16px 0 0' }}>
            <Link href="/facturacion" style={{ color: '#1d4ed8', fontWeight: 700 }}>← Facturación</Link>
          </p>
        </div>
      </main>
    </>
  );
}
