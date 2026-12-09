import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth';
import Header from '@/components/Header';
export const dynamic = 'force-dynamic';
export default async function AdminPage() {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  if (user.rol !== 'admin') redirect('/panel');
  // ── Qué NO está en este menú, y por qué ───────────────────────────────────────────
  //
  // Marcos sacó tres botones de acá (4-dic-2026). Las páginas siguen existiendo, no se
  // borraron: lo que se saca es el acceso desde el menú, que es una lista para mirar todos
  // los días y no un índice de todo lo que hay.
  //
  //  · /admin/lotes-duplicados — se usa cuando hay dos filas con el mismo número de lote,
  //    que es una vez cada muchos meses. Se entra por la URL.
  //  · /admin/pedidos-fijos — se entra desde el link del mail del cierre de las 14, que es
  //    cuando hace falta mirarlo. El mail sigue linkeando ahí.
  //  · /admin/semillas — su contenido se mudó a Artículos de stock, que es donde se busca.
  const secciones = [
    { href: '/admin/naves', titulo: 'Naves y mesadas', desc: 'Configurar capacidades y ubicaciones' },
    { href: '/admin/usuarios', titulo: 'Usuarios', desc: 'Gestionar accesos y roles' },
    { href: '/admin/clientes-venta', titulo: 'Clientes', desc: 'Facturacion, sucursales y Xubio' },
    // La grilla va aparte de la ficha a proposito: un precio no se decide solo, y lo que
    // hace falta para ponerselo a un cliente es ver a cuanto se lo cobramos a los otros.
    { href: '/admin/precios', titulo: 'Precios', desc: 'Todos los clientes y productos, en una tabla' },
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