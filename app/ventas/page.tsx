import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth';
import { readSheet } from '@/lib/sheets';
import type { ClienteVenta, PrecioVenta, VentaDia, VentaHistorica, PedidoFijo, Lote } from '@/lib/types';
import { evolucionVentaPorArticulo, evolucionVentaPorCliente, evolucionVentaPorClienteSemanal, evolucionPrecioPromedio, resumenMesActual, clientesPrecioVsVolumen } from '@/lib/estadisticasVentas';
import { evolucionEnsaladas, tiposDeEnsalada } from '@/lib/ensaladas';
import Header from '@/components/Header';
import VentasManager from './VentasManager';
import XubioResumen from './XubioResumen';
import VentasEvolucionCharts from './VentasEvolucionCharts';
import { ultimaSubaPorClienteRecord } from '@/lib/preciosHistoricoServer';
import { leerArticulosExtra } from '@/lib/articulosVenta';
import type { Articulo } from '@/lib/articulos';
import AlertasVentas from './AlertasVentas';
import { saldoPorCliente, alertasCajones, type AlertaCajon } from '@/lib/cajones';
import { clientesSinPedir, DIAS_AVISO, DIAS_DESCARTE, type ClienteSinPedir } from '@/lib/clientesSinPedir';
import { ventasSinFacturar, DIAS_MAX_ALERTA, type PendienteSinFacturar } from '@/lib/alertasVentas';
import { ventasRepetidas, facturasRepetidas, claveAlertaFacturaDoble, claveAlertaVentaRepetida, type VentaRepetida, type FacturaRepetida } from '@/lib/duplicadosVenta';
import { leerDescartesPermanentes, sinDescartadasSiempre } from '@/lib/alertasDescartadas';
import { clavesDeVenta } from '@/lib/clavesVenta';
import { leerComprobantesCache } from '@/lib/xubioCache';
import { fechaArgentinaHoy } from '@/lib/ocupacion';
import type { CajonMovimiento, Variedad } from '@/lib/types';
import { proyeccionSemanaQueViene } from '@/lib/proyeccionStock';
import ProyeccionCosechaVenta from '@/components/ProyeccionCosechaVenta';
export const dynamic = 'force-dynamic';

function safeD(s: any): Date | null {
  try { const d = new Date(String(s||'').split(/[\sT]/)[0]+'T12:00:00'); return isNaN(d.getTime())?null:d; } catch { return null; }
}

function startOfWeek(d: Date): Date {
  // Lunes de la semana actual
  const r = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const dow = r.getDay(); // 0=dom, 1=lun
  r.setDate(r.getDate() - (dow === 0 ? 6 : dow - 1));
  return r;
}

function calcStats(ventas: VentaDia[]) {
  const hoy = new Date();
  // Semana calendario: lunes actual y lunes anterior
  const iniSemAct  = startOfWeek(hoy);
  const iniSemAnt  = new Date(iniSemAct); iniSemAnt.setDate(iniSemAct.getDate() - 7);
  const finSemAnt  = new Date(iniSemAct); finSemAnt.setTime(finSemAnt.getTime() - 1);
  const iniMes     = new Date(hoy.getFullYear(), hoy.getMonth(), 1);
  const iniMesAnt  = new Date(hoy.getFullYear(), hoy.getMonth()-1, 1);
  const finMesAnt  = new Date(hoy.getFullYear(), hoy.getMonth(), 0, 23, 59, 59);
  const emptyPaq = () => ({ rucula: 0, lechuga_crespa: 0, hoja_roble: 0 });
  // lechuga_kg (legacy) queda para no perder ventas cargadas antes del split crespa/roble.
  const emptyKg  = () => ({ rucula_kg: 0, lechuga_kg: 0, lechuga_kg_crespa: 0, lechuga_kg_roble: 0 });
  const r = { semanaActual: emptyPaq(), semanaAnterior: emptyPaq(), mesActual: emptyPaq(), mesAnterior: emptyPaq() };
  const kg = { semanaActual: emptyKg(), semanaAnterior: emptyKg(), mesActual: emptyKg(), mesAnterior: emptyKg() };
  for (const v of ventas) {
    const f = safeD(v.fecha); if (!f) continue;
    const keysPaq = ['rucula','lechuga_crespa','hoja_roble'] as const;
    const keysKg  = ['rucula_kg','lechuga_kg','lechuga_kg_crespa','lechuga_kg_roble'] as const;
    const addPaq = (t: typeof r.semanaActual)  => { for (const k of keysPaq) t[k] += Number((v as any)[k]) || 0; };
    const addKg  = (t: typeof kg.semanaActual) => { for (const k of keysKg)  t[k] += Number((v as any)[k]) || 0; };
    if (f >= iniSemAct)                         { addPaq(r.semanaActual);  addKg(kg.semanaActual); }
    if (f >= iniSemAnt && f < iniSemAct)        { addPaq(r.semanaAnterior); addKg(kg.semanaAnterior); }
    if (f >= iniMes)                             { addPaq(r.mesActual);     addKg(kg.mesActual); }
    if (f >= iniMesAnt && f <= finMesAnt)        { addPaq(r.mesAnterior);   addKg(kg.mesAnterior); }
  }
  return { ...r, kg };
}

export default async function VentasPage({ searchParams }: { searchParams: { fecha?: string } }) {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  if (user.rol !== 'admin') redirect('/panel');
  let clientes: ClienteVenta[] = [], precios: PrecioVenta[] = [], ventas: VentaDia[] = [];
  let historicas: VentaHistorica[] = [];
  let pedidosFijos: PedidoFijo[] = [];
  let lotes: Lote[] = [];
  let variedades: Variedad[] = [];
  // Los artículos dados de alta desde Admin → Artículos de venta. Van a la pantalla de carga
  // junto con los del código.
  let articulosExtra: Articulo[] = [];
  // Los movimientos de cajones, solo para la alerta. Es la única hoja que esta página no
  // leía ya: las otras dos alertas salen de las ventas y los clientes que de todas formas
  // hacen falta para la carga.
  let movimientosCajones: CajonMovimiento[] = [];
  let err: string | null = null;
  try {
    [clientes, precios, ventas, historicas, pedidosFijos, lotes, variedades] = await Promise.all([
      readSheet<ClienteVenta>('Clientes'), readSheet<PrecioVenta>('Precios'), readSheet<VentaDia>('Ventas'),
      readSheet<VentaHistorica>('VentasHistoricas').catch(() => []),
      readSheet<PedidoFijo>('PedidosFijos').catch(() => []),
      // Solo para estimar el peso real de las plantas y poder convertir las ventas por kg
      // a unidades-equivalente en el gráfico de clientes.
      readSheet<Lote>('Lotes').catch(() => []),
      // Para la proyección de cosecha de la semana que viene: el ciclo real de cada
      // variedad es lo que dice cuándo sale cada lote.
      readSheet<Variedad>('Variedades').catch(() => []),
    ]);
    articulosExtra = await leerArticulosExtra();
    movimientosCajones = await readSheet<CajonMovimiento>('CajonesMovimientos').catch(() => []);
  } catch (e: any) { err = e?.message || 'Error'; }
  if (err) return (<><Header user={user} current="ventas" /><div className="container"><div className="alert-box error">{err}</div></div></>);
  const frecuencias: Record<string,number> = {};
  for (const v of ventas) frecuencias[v.id_control] = (frecuencias[v.id_control]||0) + 1;

  const evolArticulo = evolucionVentaPorArticulo(ventas, 12, historicas, undefined, lotes);
  // Ensaladas vendidas por mes, con la serie completa. Lo pidio Fran para seguir la
  // metrica y poder empujar a Produccion y a Ventas.
  const evolEnsaladas = evolucionEnsaladas(ventas, 12);
  const tiposEnsaladaVentas = tiposDeEnsalada();
  const evolClienteSemanal = evolucionVentaPorClienteSemanal(ventas, clientes, 6, 5, lotes);
  const evolClienteMensual = evolucionVentaPorCliente(ventas, clientes, 6, 5, lotes);
  const evolPrecio = evolucionPrecioPromedio(ventas, precios, clientes, 12, lotes);
  const resumenMes = resumenMesActual(ventas, precios, clientes, undefined, undefined, lotes, articulosExtra.map((a) => a.key));
  const clientesPrecioVolumen = clientesPrecioVsVolumen(ventas, precios, clientes, lotes);
  const ultimaSuba = await ultimaSubaPorClienteRecord();

  // ── Las alertas ────────────────────────────────────────────────────────────────────
  //
  // Las tres se calculan con la MISMA función que usa su pantalla de origen, importada: la
  // de cajones es la del Panel y la de /cajones, la de clientes que dejaron de pedir es la
  // del mail de los lunes. Si acá se recalcularan con un criterio propio, la alerta y la
  // pantalla a la que manda dirían cosas distintas sobre lo mismo.
  const hoyISO = fechaArgentinaHoy();
  let alertaCajonesVentas: AlertaCajon[] = [];
  let alertaSinFacturar: PendienteSinFacturar[] = [];
  // Cuántas quedaron afuera por viejas. Se cuenta para poder decirlo: un recorte
  // silencioso se lee como que no hay nada más.
  let sinFacturarViejas = 0;
  let alertaSinPedir: ClienteSinPedir[] = [];
  let alertaRepetidas: VentaRepetida[] = [];
  let alertaFacturasDobles: FacturaRepetida[] = [];
  try {
    alertaCajonesVentas = alertasCajones(saldoPorCliente(movimientosCajones, clientes), 7);
    // La alerta muestra lo de la última semana. Lo más viejo sigue entero en el
    // historial; acá solo se cuenta, para que el recorte no se lea como "no hay más".
    const todasSinFacturar = ventasSinFacturar(ventas, clientes, hoyISO, articulosExtra.map((a) => a.key));
    alertaSinFacturar = todasSinFacturar.filter((p) => p.dias <= DIAS_MAX_ALERTA);
    sinFacturarViejas = todasSinFacturar.length - alertaSinFacturar.length;
    // Entre DIAS_AVISO y DIAS_DESCARTE: pasado ese tope ya no es \"dejó de pedir esta
    // semana\", es un cliente que no compra más, y mezclarlos hace que la lista no se mire.
    alertaSinPedir = clientesSinPedir(ventas, clientes, hoyISO)
      .filter((c) => c.dias > DIAS_AVISO && c.dias <= DIAS_DESCARTE);

    // ── Ventas y facturas repetidas ─────────────────────────────────────
    //
    // Sin mínimo de días: la carga repetida de HOY es la única que todavía se arregla
    // borrando una fila. Se recorta a los últimos 30 días porque más atrás ya no es una
    // tarea de esta pantalla — y una lista que crece para siempre se deja de mirar.
    const claves = await clavesDeVenta().catch(() => [] as string[]);
    const desdeDup = new Date(Date.parse(`${hoyISO}T12:00:00Z`) - 30 * 86400000).toISOString().slice(0, 10);
    // Las que alguien ya miró y descartó no vuelven: estas alertas describen un hecho
    // cerrado, no la situación de un mes (ver lib/alertasDescartadas.ts).
    const descartadas = await leerDescartesPermanentes().catch(() => new Set<string>());
    alertaRepetidas = sinDescartadasSiempre(
      ventasRepetidas(ventas, clientes, claves).filter((r) => r.fecha >= desdeDup),
      descartadas, claveAlertaVentaRepetida,
    );

    // ── Por qué del caché y no de Xubio directo ──────────────────────────────────
    //
    // Esta es la pantalla de carga del día: no puede esperar 30 días de comprobantes de
    // Xubio para pintar una alerta. El caché es un snapshot, así que una factura doble
    // emitida hace un rato puede tardar en aparecer acá — y está bien, porque ese caso lo
    // cubren los otros dos controles, que sí son en vivo: el freno al emitir y el acuse
    // que sale al terminar la carga. Esta alerta es la vigilancia de lo que ya pasó.
    const comps = await leerComprobantesCache(desdeDup, hoyISO).catch(() => [] as any[]);
    alertaFacturasDobles = sinDescartadasSiempre(facturasRepetidas(comps), descartadas, claveAlertaFacturaDoble);
  } catch {
    // Una alerta que no se puede calcular no puede tirar abajo la pantalla de carga: cargar
    // la venta del día es para lo que se entra acá.
  }

  return (
    <>
      <Header user={user} current="ventas" />
      <div className="container">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '8px' }}>
          <div>
            <h1 className="page-title">Ventas</h1>
            <p className="page-subtitle">
              Carga diaria · Exportación Xubio ·{' '}
              {/* El informe de ventas del mes vive en Estadísticas, pero se busca desde acá:
                  el que carga ventas todo el día es el que quiere ver cómo viene el mes, y
                  hasta ahora tenía que saber que esa pantalla existía para encontrarla. */}
              <a href="/estadisticas/mensual?vista=ventas" style={{ color: '#1d4ed8' }}>informe de ventas del mes →</a>
            </p>
          </div>
          {/* Cobranzas no entra al menú de arriba a propósito — lo acabamos de achicar. Se
              entra desde acá, que es donde se está cuando uno piensa en facturas. */}
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            {/* "Facturación" no decía nada: la pantalla de Ventas también factura. La
                diferencia es CUÁNDO se usa cada una — acá se carga y se emite el día;
                allá se reintenta lo que no salió. El nombre ahora lo dice. */}
            {/* Desde que la factura sale con el remito, lo que se mira todos los dias es
                esto: que se cargo, que se facturo y si fue contra un remito confirmado. */}
            <Link href="/ventas/cargadas" className="btn secondary" style={{ fontSize: '13px', marginTop: '2px' }}
              title="Que se cargo cada dia, que se facturo con remito y que sin remito.">
              📦 Ventas cargadas →
            </Link>
            <Link href="/facturacion" className="btn secondary" style={{ fontSize: '13px', marginTop: '2px' }}
              title="Las ventas cargadas que todavía no se emitieron en Xubio: se reintentan desde ahí.">
              📄 Emitir lo que quedó pendiente →
            </Link>
            <Link href="/cobranzas" className="btn secondary" style={{ fontSize: '13px', marginTop: '2px' }}>
              💰 Cobranzas →
            </Link>
            {/* El historial es donde se ve qué se facturó y qué quedó colgado, y se entraba
                solo desde Facturación. Acá arriba porque es la pantalla a la que manda la
                alerta de ventas sin facturar. */}
            <Link href="/ventas/historial" className="btn secondary" style={{ fontSize: '13px', marginTop: '2px' }}
              title="Lo ya facturado: corregir cantidades, emitir notas de crédito, anular una carga.">
              🧾 Historial de facturación →
            </Link>
          </div>
        </div>
        <AlertasVentas
          cajones={alertaCajonesVentas}
          sinFacturar={alertaSinFacturar}
          sinFacturarViejas={sinFacturarViejas}
          sinPedir={alertaSinPedir}
          repetidas={alertaRepetidas}
          facturasDobles={alertaFacturasDobles}
        />
        {/* ── Lo que sale la semana que viene contra lo que se vende ─────────────────
            Vivía en Stocks (Marcos, 12-dic-2026: "esa sección está en stocks y corresponde
            a ventas"). Toca el stock de cámara, sí, pero la pregunta que contesta es de
            ventas: si lo que sale de las naves no se va a poder vender, la diferencia
            termina en la cámara, y cuando eso se ve en el stock acumulado ya es tarde
            porque la planta ya está en el tubo.

            Va ARRIBA de los gráficos: es lo único de esta pantalla que mira para adelante,
            y abajo de doce meses de evolución no lo vería nadie. */}
        <ProyeccionCosechaVenta p={proyeccionSemanaQueViene(ventas, lotes, variedades, new Date())} />

        <VentasEvolucionCharts articulo={evolArticulo} clienteSemanal={evolClienteSemanal} clienteMensual={evolClienteMensual} precio={evolPrecio} resumenMes={resumenMes} clientesPrecioVolumen={clientesPrecioVolumen} ultimaSuba={ultimaSuba} ensaladas={evolEnsaladas} tiposEnsalada={tiposEnsaladaVentas} />
        <div className="card">
          <VentasManager articulosExtra={articulosExtra} clientes={clientes.filter(c=>c.activo==='SI')} precios={precios} frecuencias={frecuencias} stats={calcStats(ventas)} pedidosFijos={pedidosFijos.filter(p=>p.activo==='SI')} initialFecha={searchParams.fecha} />
          <XubioResumen />
        </div>
      </div>
    </>
  );
}
