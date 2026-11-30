import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth';
import Header from '@/components/Header';
export const dynamic = 'force-dynamic';
export default async function AdminPage() {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  if (user.rol !== 'admin') redirect('/panel');
  const secciones = [
    { href: '/admin/naves', titulo: 'Naves y mesadas', desc: 'Configurar capacidades y ubicaciones' },
    { href: '/admin/lotes-duplicados', titulo: 'Lotes con el mismo número', desc: 'Dos filas con el mismo número de lote: el lote no se puede operar hasta separarlas' },
    { href: '/admin/semillas', titulo: 'Semillas', desc: 'Stock de semillas y batches' },
    { href: '/admin/usuarios', titulo: 'Usuarios', desc: 'Gestionar accesos y roles' },
    { href: '/admin/clientes-venta', titulo: 'Clientes', desc: 'Facturación, precios y Xubio' },
    { href: '/admin/pedidos-fijos', titulo: 'Pedidos fijos', desc: 'Pedidos recurrentes por día de la semana' },
    { href: '/admin/personal', titulo: 'Control de personal', desc: 'Horas, tardanzas y sueldo por mes (CrossChex)' },
    { href: '/admin/articulos-venta', titulo: 'Artículos de venta', desc: 'Dar de alta lo que se vende y su nombre en Xubio' },
    { href: '/admin/articulos', titulo: 'Artículos de stock', desc: 'Categorías, unidades y fórmula de uso teórico' },
    { href: '/admin/datos-pago', titulo: 'Datos de pago', desc: 'Los datos bancarios que van al pie de cada recordatorio de cobranza' },
    { href: '/admin/avisos', titulo: 'Avisos por mail', desc: 'A quién le llega cada aviso automático de la app' },
  ];
  return (
    <>
      <Header user={user} current="admin" />
      <div className="container">
        <h1 className="page-title">Administración</h1>
        <p className="page-subtitle">Solo admin · Configuración del sistema</p>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px' }}>
          {secciones.map((s) => (
            <Link key={s.href} href={s.href} style={{ textDecoration: 'none' }}>
              <div className="card" style={{ cursor: 'pointer', transition: 'box-shadow 0.1s' }}>
                <p className="card-title">{s.titulo}</p>
                <p style={{ margin: 0, fontSize: '12px', color: '#6b7280' }}>{s.desc}</p>
              </div>
            </Link>
          ))}
        </div>
      </div>
    </>
  );
}