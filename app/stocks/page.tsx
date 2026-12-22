import { redirect } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth';
import { readSheet } from '@/lib/sheets';
import type { Articulo, StockMes, Lote, Movimiento, VentaDia, PrecioVenta, ClienteVenta, Gasto } from '@/lib/types';
import Header from '@/components/Header';
import StocksManager from './StocksManager';
import { CATS_POR_STOCK } from '@/lib/eerr';
import CargarDescarteCamara from '@/components/CargarDescarteCamara';
import { CULTIVOS_DESCARTE } from '@/lib/cultivosCamara';
import { calcularValorizacionMes } from '@/lib/valorizacionStock';
import { calcularDriversMes } from '@/lib/usoTeorico';
import { alertasStockBajo } from '@/lib/alertasPanel';
import { leerDescartes, sinDescartadas } from '@/lib/alertasDescartadas';
import DescartarAlerta from '@/components/DescartarAlerta';
import ComprasDelMes from '@/components/ComprasDelMes';
export const dynamic = 'force-dynamic';

// El anio y el mes vienen por la URL para que el checklist del cierre pueda mandar al mes
// que se esta cerrando --que casi nunca es el mes en curso--. Sin esto el link abria en el
// mes de hoy y la lista de compras pendientes aparecia vacia, que es peor que no linkear.
export default async function StocksPage({ searchParams }: { searchParams?: { anio?: string; mes?: string } }) {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  let articulos: Articulo[] = [], stocks: StockMes[] = [], lotes: Lote[] = [], movimientos: Movimiento[] = [];
  let ventas: VentaDia[] = [];
  let precios: PrecioVenta[] = [], clientes: ClienteVenta[] = [], gastos: Gasto[] = [];
  let err: string | null = null;
  try {
    [articulos, stocks, lotes, movimientos, ventas, precios, clientes, gastos] = await Promise.all([
      readSheet<Articulo>('Articulos'),
      readSheet<StockMes>('Stocks'),
      readSheet<Lote>('Lotes'),
      readSheet<Movimiento>('Movimientos'),
      readSheet<VentaDia>('Ventas'),
      readSheet<PrecioVenta>('Precios'),
      readSheet<ClienteVenta>('Clientes'),
      readSheet<Gasto>('Gastos').catch(() => []),
    ]);
  } catch (e: any) { err = e?.message || 'Error'; }

  const hoy = new Date();


  const anioPedido = Number(searchParams?.anio) || hoy.getFullYear();

  const mesPedido = Number(searchParams?.mes) || (hoy.getMonth() + 1);
  const valorizacionActual = calcularValorizacionMes(articulos, stocks, hoy.getFullYear(), hoy.getMonth() + 1);

  // Alertas de stock bajo (< 15 días de uso) — antes vivían en el Panel, se movieron acá
  // por pedido: "que las alertas de stock queden en la sección de Stocks, no en la home".
  let mesPrevAlertas = hoy.getMonth(), anioPrevAlertas = hoy.getFullYear();
  if (mesPrevAlertas === 0) { mesPrevAlertas = 12; anioPrevAlertas--; }
  const diasEnMesPrevAlertas = new Date(anioPrevAlertas, mesPrevAlertas, 0).getDate();
  const driversStockActual = calcularDriversMes(lotes, movimientos, ventas, precios, clientes, hoy.getFullYear(), hoy.getMonth() + 1);
  const driversStockMesAnterior = calcularDriversMes(lotes, movimientos, ventas, precios, clientes, anioPrevAlertas, mesPrevAlertas);
  const alertasStockTodas = alertasStockBajo(articulos, stocks, driversStockActual, driversStockMesAnterior, hoy.getFullYear(), hoy.getMonth() + 1, diasEnMesPrevAlertas, 15);
  const descartes = await leerDescartes();
  const alertasStock = sinDescartadas(alertasStockTodas, descartes, hoy.getFullYear(), hoy.getMonth() + 1);

  if (err) return (
    <>
      <Header user={user} current="stocks" />
      <div className="container"><div className="alert-box error">{err}</div></div>
    </>
  );

  // Gastos que tendrían que haber pasado por Stocks y no pasaron — se ofrecen como
  // sugerencia de compra en el panel de carga (el usuario confirma la cantidad real o
  // descarta).
  //
  // La lista de categorías viene de lib/eerr.ts y no está escrita acá. Antes esta pantalla
  // miraba sólo `insumos` y el cierre contaba también `cultivos_reventa`: una compra de
  // plantas para reventa aparecía en el aviso del cierre y acá no estaba, así que el aviso
  // mandaba a una pantalla donde no había nada que resolver.
  const gastosSugeridos = gastos.filter((g) => CATS_POR_STOCK.includes(g.categoria) && g.aplicado_stock !== 'SI');

  // Las compras del mes: los gastos que tienen un artículo asociado. No se filtra por
  // categoría —una compra de insumos puede estar cargada como "gastos generales" si quien
  // la cargó eligió mal— porque el artículo es el dato que de verdad la define como compra.
  // El movimiento de stock por mes, para poder mostrar la cuenta del consumo abierta:
  // había + compró − quedó. Vacío NO es cero: sin recuento final el consumo no se puede
  // calcular, y decir 0 sería afirmar que se consumió todo.
  const movimientosStock: Record<string, { id_articulo: string; inicial: number; compras: number; final: number; tieneFinal: boolean }[]> = {};
  for (const st of stocks) {
    const clave = `${st.anio}-${Number(st.mes)}`;
    const crudo = String((st as any).stock_final ?? '').trim();
    (movimientosStock[clave] ||= []).push({
      id_articulo: String(st.id_articulo),
      inicial: Number(st.stock_inicial) || 0,
      compras: Number(st.compras) || 0,
      final: Number(st.stock_final) || 0,
      tieneFinal: crudo !== '' && !isNaN(Number(crudo)),
    });
  }

  const nombreArt = new Map(articulos.map((a) => [String(a.id_articulo), a]));
  const compras = gastos
    .filter((g) => String(g.id_articulo || '').trim())
    .map((g) => {
      const art = nombreArt.get(String(g.id_articulo).trim());
      return {
        id_gasto: String(g.id_gasto),
        fecha: String(g.fecha || '').split(/[T ]/)[0],
        descripcion: String(g.descripcion || ''),
        id_articulo: String(g.id_articulo || ''),
        articuloNombre: art?.articulo || String(g.id_articulo || ''),
        unidad: art?.unidad_medida || '',
        cantidad: Number(g.cantidad) || 0,
        monto: Number(g.monto) || 0,
        medio_pago: String(g.medio_pago || ''),
        categoria: String(g.categoria || 'insumos'),
      };
    });

  return (
    <>
      <Header user={user} current="stocks" />
      <div className="container">
        <h1 className="page-title">Stocks</h1>
        <p className="page-subtitle">Control de insumos · carga mensual · informe comparativo</p>

        {/* El recuento se hace caminando el galpón, no sentado: la tabla de abajo es una
            planilla y en el celular no se puede. Esta es la misma carga, de a un artículo. */}
        <a href="/stocks/conteo"
          style={{
            display: 'block', textAlign: 'center', textDecoration: 'none',
            fontSize: '14px', fontWeight: 700, padding: '12px', borderRadius: '9px',
            background: '#166534', color: 'white', margin: '0 0 14px',
          }}>
          📱 Contar el stock desde el celular
        </a>

        {/* El descarte de cámara no tiene nada que ver con los insumos de esta pantalla,
            pero "Stocks" es el primer lugar donde uno lo busca. Va arriba, los cuatro
            cultivos juntos, para no tener que entrar al detalle de cada uno. */}
        <div className="card" style={{ marginBottom: '14px' }}>
          <p style={{ margin: '0 0 2px', fontSize: '11px', fontWeight: 700, color: '#991b1b', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
            Descarte de cámara
          </p>
          <p style={{ margin: '0 0 9px', fontSize: '11.5px', color: '#6b7280' }}>
            Producto ya empaquetado que se tiró. Sale del stock de cámara y cuenta en los indicadores de descarte.
            No es lo mismo que el faltante de un ajuste de stock, que es producto que no se sabe dónde está.
          </p>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'flex-start' }}>
            {CULTIVOS_DESCARTE.map((c) => (
              <CargarDescarteCamara key={c.key} cultivo={c.key} label={c.label} compacto />
            ))}
          </div>
        </div>

        {alertasStock.length > 0 && (
          <div className="card" style={{ marginBottom: '14px', background: '#fef2f2', border: '1px solid #fecaca' }}>
            <p style={{ margin: '0 0 8px', fontSize: '11px', fontWeight: 700, color: '#991b1b', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
              ⚠️ Stock estimado por debajo de 15 días de uso
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              {alertasStock.map((a, i) => (
                <div key={i} style={{ display: 'flex', gap: '8px', alignItems: 'flex-start' }}>
                  <p style={{ margin: 0, fontSize: '13px', color: '#7f1d1d', flex: 1 }}>{a.msg}</p>
                  {a.clave && <DescartarAlerta clave={a.clave} anio={hoy.getFullYear()} mes={hoy.getMonth() + 1} />}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* "Cosecha vs venta de la semana que viene" se mudó a Ventas (12-dic-2026).
            Estaba acá porque toca el stock de cámara, pero la pregunta que contesta —¿lo
            que sale de las naves se va a poder vender?— es de ventas, y el que la tiene
            que mirar la busca ahí. Esta pantalla es de INSUMOS: packaging, semilla,
            espuma. Mezclarle producto terminado la vuelve un cajón de sastre. */}

        <ComprasDelMes
          compras={compras}
          movimientos={movimientosStock}
          anioActual={anioPedido}
          mesActual={mesPedido}
        />

        <StocksManager
          articulos={articulos.filter((a) => a.activo === 'SI')}
          stocks={stocks}
          lotes={lotes}
          siembras={movimientos.filter((m) => m.tipo === 'siembra')}
          ventas={ventas}
          precios={precios}
          clientes={clientes}
          gastosSugeridos={gastosSugeridos}
          usuario={user.email}
          anioActual={anioPedido}
          mesActual={mesPedido}
        />
      </div>
    </>
  );
}
