import { redirect } from 'next/navigation';
import Link from 'next/link';
import { getCurrentUser } from '@/lib/auth';
import { readSheet } from '@/lib/sheets';
import { calcularEERR, previsionesSugeridas, usoSugeridoSac, gastosDeLinea, desgloseVentas } from '@/lib/eerr';
import type { Articulo, StockMes, Gasto, VentaDia, PrecioVenta, ClienteVenta } from '@/lib/types';
import Header from '@/components/Header';
import { leerPrevisiones, previsionDelMes, previsionParaEERR, acumuladoPrevisiones, previsionInicial } from '@/lib/previsiones';
import PrevisionesEditor from './PrevisionesEditor';
import TablaEERR from './TablaEERR';
import EnviarInforme from './EnviarInforme';
import { leerCobranzas, leerSaldos, saldosDelMes, movimientosDeCuenta, type Cobranza, type SaldoCuenta } from '@/lib/cuentas';
import { HOJA_COBRANZAS_CACHE, type CobranzaCache } from '@/lib/xubioCache';
import { leerEdiciones } from '@/lib/cobranzasEdit';
import { cobrosParaSaldos } from '@/lib/cobrosDeLaApp';
import { HOJA_COBROS, type CobroRegistrado } from '@/lib/cobros';
import CuentasEditor from './CuentasEditor';
import { nombreClienteVisible } from '@/lib/clientes';
import { pasosDelCierre, resumenChecklist } from '@/lib/cierreChecklist';
import { puntosDelCierre, type TonoPunto } from '@/lib/cierreResumen';
import ChecklistCierre from './ChecklistCierre';
import InstruccionesCierre from './InstruccionesCierre';
import { leerPasosManuales, marcadosDelMes, mesDelInforme } from '@/lib/cierreManual';
import OrigenAplicacionCard from '@/components/OrigenAplicacion';
import { fondosDelMes } from '@/lib/fondosDelMes';
import { fechaArgentinaHoy } from '@/lib/ocupacion';
import { leerArticulosExtra } from '@/lib/articulosVenta';
import { leerSaldadas, type FacturaSaldada } from '@/lib/facturasSaldadas';
import { focosDelCierre } from '@/lib/informeCierre';
import { MESES_CORTO_EERR } from '@/lib/eerrHistorico';
import { saldoPorCliente } from '@/lib/cajones';
import type { CajonMovimiento } from '@/lib/types';
export const dynamic = 'force-dynamic';

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const $ = (n: number) => `$${Math.round(n).toLocaleString('es-AR')}`;

// Un color por tono, y nada más que eso: el renglón se tiene que entender leyéndolo, no
// descifrando de qué color está. El símbolo acompaña al color para que no dependa de poder
// distinguirlos.
const COLOR_TONO: Record<TonoPunto, string> = {
  ok: '#059669', atencion: '#b45309', problema: '#dc2626', neutro: '#9ca3af',
};
const MARCA_TONO: Record<TonoPunto, string> = {
  ok: '\u2713', atencion: '!', problema: '\u2715', neutro: '\u00b7',
};


export default async function CierreMensualPage({ searchParams }: { searchParams: { anio?: string; mes?: string } }) {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  if (user.rol !== 'admin') redirect('/panel');

  let articulos: Articulo[] = [], stocks: StockMes[] = [], gastos: Gasto[] = [];
  let ventas: VentaDia[] = [], precios: PrecioVenta[] = [], clientes: ClienteVenta[] = [];
  let previsiones: Awaited<ReturnType<typeof leerPrevisiones>> = [];
  let cobranzas: Cobranza[] = [], saldosGuardados: SaldoCuenta[] = [];
  let cobranzasXubio: any[] = [];
  let saldadas: FacturaSaldada[] = [];
  // Los cobros registrados desde la app: de ahí sale cuánto retuvieron los clientes.
  let cobrosApp: CobroRegistrado[] = [];
  // Los nombres del equipo. Se usan para agrupar la linea de Sueldos por PERSONA en vez de
  // por el texto del concepto: ver lib/sueldosPorPersona.ts. Si la hoja no se puede leer,
  // la linea vuelve al agrupado por concepto y el resto de la pantalla no se entera.
  let empleados: { nombre?: string }[] = [];
  let err: string | null = null;
  try {
    [articulos, stocks, gastos, ventas, precios, clientes, previsiones, cobranzas, saldosGuardados, cobranzasXubio, cobrosApp, empleados] = await Promise.all([
      readSheet<Articulo>('Articulos'), readSheet<StockMes>('Stocks'), readSheet<Gasto>('Gastos'),
      readSheet<VentaDia>('Ventas'), readSheet<PrecioVenta>('Precios').catch(() => []),
      readSheet<ClienteVenta>('Clientes').catch(() => []),
      leerPrevisiones(), leerCobranzas(), leerSaldos(),
      // La foto de Xubio: cuánto entró en cada cuenta en los meses de antes.
      readSheet<CobranzaCache>(HOJA_COBRANZAS_CACHE).catch(() => [] as CobranzaCache[]),
      readSheet<CobroRegistrado>(HOJA_COBROS).catch(() => [] as CobroRegistrado[]),
      readSheet<{ nombre?: string }>('Empleados').catch(() => [] as { nombre?: string }[]),
    ]);
    // Desde diciembre de 2026 lo cobrado sale de la app, no de Xubio: ver cobrosDeLaApp.
    cobranzasXubio = cobrosParaSaldos(cobranzasXubio, await leerEdiciones(), cobrosApp);
    // Las facturas dadas por saldadas a mano: no mueven el puente, pero se muestran.
    saldadas = await leerSaldadas();
  } catch (e: any) { err = e?.message || 'Error cargando datos'; }

  if (err) return (
    <>
      <Header user={user} current="eerr" />
      <div className="container"><div className="alert-box error">{err}</div></div>
    </>
  );

  // La fecha de Argentina, no la del servidor. `new Date()` en Vercel es UTC: entre las 21
  // y la medianoche del último día del mes, para el servidor ya es el mes siguiente y la
  // pantalla saltaba de mes tres horas antes de tiempo.
  const [anioHoy, mesHoy] = fechaArgentinaHoy().split('-').map(Number);
  const hoy = new Date(anioHoy, mesHoy - 1, 15);
  // Por defecto, el ÚLTIMO MES CERRADO y no el actual — la regla está en mesDelInforme
  // (lib/cierreManual.ts), compartida con el informe de ventas y el de operaciones para
  // que los tres abran siempre en el mismo mes.
  const pasosManuales = await leerPasosManuales();
  const porDefecto = mesDelInforme(pasosManuales, hoy);
  const anio = Number(searchParams.anio) || porDefecto.anio;
  const mes = Number(searchParams.mes) || porDefecto.mes;
  let mesPrev = mes - 1, anioPrev = anio;
  if (mesPrev === 0) { mesPrev = 12; anioPrev--; }

  // Los artículos de venta dados de alta desde Admin: sin esto su facturación no entra en
  // el total de ventas del mes.
  // El label va además de la clave: el desglose por artículo lo muestra, y sin él un
  // artículo dado de alta en Admin aparecería como su clave interna o directamente no
  // aparecería —que es lo que pasaba— aunque su facturación sí esté en el total.
  const articulosExtra = (await leerArticulosExtra()).map((a) => ({ key: a.key, unidad: a.unidad, label: a.labelLargo || a.label }));
  const datos = { articulos, stocks, gastos, ventas, precios, clientes, articulosExtra };
  // Dos pasadas: la primera para conocer la masa salarial —que es la base de las
  // previsiones— y la segunda ya con las previsiones adentro del resultado. Sin la primera
  // habría que elegir entre no previsionar o previsionar sobre un número que todavía no se
  // calculó.
  const base = calcularEERR(datos, anio, mes);
  const guardada = previsionDelMes(previsiones, anio, mes);
  const prev = previsionesSugeridas(base.masaSalarial);
  // Manda lo guardado. La sugerencia solo se usa mientras nadie la confirmó: un mes cerrado
  // no puede cambiar de números porque mañana se corrija un sueldo cargado tarde.
  const previsionesDelMes = guardada
    ? {
        despidos: Number(guardada.despidos) || 0, sac: Number(guardada.sac) || 0,
        // Lo usado se resta: es lo que evita contar el aguinaldo dos veces el mes que se paga.
        usadoDespidos: Number((guardada as any).usado_despidos) || 0,
        usadoSac: Number((guardada as any).usado_sac) || 0,
      }
    : null;
  const act = calcularEERR({ ...datos, previsiones: previsionesDelMes }, anio, mes);

  const guardadaPrev = previsionDelMes(previsiones, anioPrev, mesPrev);
  const ant = calcularEERR({
    ...datos,
    previsiones: guardadaPrev
      ? {
          despidos: Number(guardadaPrev.despidos) || 0, sac: Number(guardadaPrev.sac) || 0,
          usadoDespidos: Number((guardadaPrev as any).usado_despidos) || 0,
          usadoSac: Number((guardadaPrev as any).usado_sac) || 0,
        }
      : null,
  }, anioPrev, mesPrev);

  // ── Qué mirar de este mes ────────────────────────────────────────────────────────
  //
  // Las MISMAS reglas que el mail del cierre (lib/informeCierre.ts), importadas y no
  // copiadas: son los comentarios que Marcos escribe todos los meses cuando lo lee, y si
  // la pantalla tuviera su propia versión podría destacar una línea que el mail no.
  //
  // La serie son los doce meses hasta el del cierre, para la regla de sueldos sobre
  // ventas, que se mide contra la serie y no contra el mes anterior. No cuesta lecturas:
  // `datos` ya está en memoria.
  const serieFocos = (() => {
    const out: { label: string; eerr: ReturnType<typeof calcularEERR> }[] = [];
    for (let i = 11; i >= 0; i--) {
      const dd = new Date(anio, mes - 1 - i, 1);
      const a = dd.getFullYear(), m = dd.getMonth() + 1;
      const g = previsionDelMes(previsiones, a, m);
      try {
        const e = calcularEERR({
          ...datos,
          previsiones: previsionParaEERR(g),
        }, a, m);
        if (e.ventas.total > 0) out.push({ label: `${MESES_CORTO_EERR[m - 1]} ${a}`, eerr: e });
      } catch {}
    }
    return out;
  })();
  const cajonesAfuera = await (async () => {
    try {
      const movs = await readSheet<CajonMovimiento>('CajonesMovimientos');
      return saldoPorCliente(movs, clientes).reduce((a, c) => a + Math.max(0, c.saldo), 0);
    } catch { return null; }
  })();
  const focos = focosDelCierre(
    { label: `${MESES_CORTO_EERR[mes - 1]} ${anio}`, eerr: act },
    { label: `${MESES_CORTO_EERR[mesPrev - 1]} ${anioPrev}`, eerr: ant },
    serieFocos, cajonesAfuera,
  );

  // ── El puente entre el resultado y la caja ──
  //
  // Lo arma lib/fondosDelMes.ts, que es tambien lo que usa el analisis con IA de la
  // diferencia. Estaba todo escrito aca adentro y era el unico lugar donde existia: con dos
  // lugares que lo necesitan, dos armados del mismo puente pueden dar distinto, y un
  // analisis sobre un numero que la pantalla no muestra no se puede verificar contra nada.
  const F = fondosDelMes({
    anio, mes,
    resultado: act.resultado,
    facturadoMes: act.ventas.total,
    previsionesMes: (previsionesDelMes?.despidos || 0) + (previsionesDelMes?.sac || 0),
    articulos, stocks, gastos, cobranzas, saldosGuardados, cobranzasXubio, saldadas,
  });
  const { fondos, saldos, saldosCaja, desdeMes, hastaMes, cobranzasMes } = F;
  const marcados = marcadosDelMes(pasosManuales, anio, mes);
  const pasos = pasosDelCierre({
    eerr: act, gastos, stocks, articulos, saldos, hayPrevision: !!guardada, anio, mes,
    // El mes anterior, para poder decir que rubro de stock se movio y armarle el mensaje
    // a Franco. Ya esta calculado mas arriba para la comparacion de la pantalla.
    eerrAnterior: ant,
    marcados,
    previsionGuardada: guardada
      ? { despidos: Number(guardada.despidos) || 0, sac: Number(guardada.sac) || 0, usuario: String(guardada.usuario || '') }
      : null,
    // La que saldría hoy, para avisar si la guardada quedó vieja porque se cargó un sueldo
    // después. `act.masaSalarial` no sirve acá: ya tiene las previsiones guardadas adentro.
    previsionDeHoy: previsionesSugeridas(base.masaSalarial),
  });
  const resumenPasos = resumenChecklist(pasos);

  const esMesActual = anio === hoy.getFullYear() && mes === (hoy.getMonth() + 1);
  // ── El saldo teorico A HOY ────────────────────────────────────────────────────────
  //
  // Solo tiene sentido en el mes en curso: en un mes terminado el teorico a hoy ES el de fin
  // de mes. Se calcula con la misma funcion, cortada en la fecha de Argentina --no la del
  // servidor, que en Vercel es UTC y a la noche ya esta en el dia siguiente.
  //
  // Sin esto, cargar el saldo real a mitad de mes no servia para nada: la diferencia se
  // comparaba contra un teorico que ya incluia movimientos posteriores a la fecha del
  // resumen que uno estaba mirando.
  const teoricoHoy = esMesActual
    ? Object.fromEntries(
        saldosDelMes(gastos, cobranzas, saldosGuardados, anio, mes, cobranzasXubio, fechaArgentinaHoy())
          .map((s) => [s.medio, s.calculado]),
      )
    : null;
  const hrefMes = (a: number, m: number) => `/eerr?anio=${a}&mes=${m}`;
  let mesSig = mes + 1, anioSig = anio;
  if (mesSig === 13) { mesSig = 1; anioSig++; }
  const haySiguiente = anioSig < hoy.getFullYear() || (anioSig === hoy.getFullYear() && mesSig <= hoy.getMonth() + 1);
  const nombre = `${MESES[mes - 1]} ${anio}`.replace(/^./, (c) => c.toUpperCase());
  const nombrePrev = `${MESES[mesPrev - 1].slice(0, 3)} ${String(anioPrev).slice(2)}`;

  // Los cuatro puntos de arriba. Se calculan al final porque necesitan todo lo anterior:
  // el resultado, el checklist, los saldos y el puente de caja.
  const puntos = puntosDelCierre({
    act, ant, pasos, saldos, fondos, anio, mes,
    nombreMes: nombre, nombreMesPrev: nombrePrev, esMesActual,
  });

  // Cada línea del bloque anterior, para poder comparar aunque una categoría exista en un
  // mes y no en el otro.
  return (
    <>
      <Header user={user} current="eerr" />
      <div className="container">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: '8px' }}>
          <div>
            <h1 className="page-title">Cierre mensual</h1>
            <p className="page-subtitle">Estado de resultados — se calcula solo con lo que está cargado en la app</p>
          </div>
          {/* El histórico responde otra pregunta ("cómo venimos", no "cómo dio este mes") y
              cuesta más de calcular, así que es otra pantalla y no un bloque más de esta. */}
          <Link href="/eerr/historico" className="btn secondary" style={{ fontSize: '12px' }}>Histórico mes a mes ›</Link>
        </div>

        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', margin: '12px 0 14px', flexWrap: 'wrap' }}>
          <Link href={hrefMes(anioPrev, mesPrev)} className="btn secondary" style={{ fontSize: '12px' }}>‹ Mes anterior</Link>
          <span style={{ fontWeight: 700, fontSize: '15px' }}>{nombre}</span>
          {haySiguiente
            ? <Link href={hrefMes(anioSig, mesSig)} className="btn secondary" style={{ fontSize: '12px' }}>Mes siguiente ›</Link>
            : <span className="btn secondary" style={{ fontSize: '12px', opacity: 0.4, pointerEvents: 'none' }}>Mes siguiente ›</span>}
        </div>

        {/* ── Los tres lugares a los que siempre se vuelve ───────────────────────────
            Marcos, 9-dic-2026: "dejame botones con link directo a Previsiones, a libro
            mayor, a movimientos entre cuentas".

            Los tres ya estaban en la pantalla, pero repartidos: dos como anclas a mitad de
            página y el tercero adentro de un subpaso del checklist. El cierre no se hace de
            arriba hacia abajo una sola vez — se va y se vuelve a los mismos tres lugares
            diez veces, y cada vuelta era scrollear a buscar dónde estaba.

            Los de ancla van como <a> y no <Link>: con <Link> a la misma ruta, Next hace una
            navegación suave y el hash no se aplica nunca. Es el mismo motivo que está
            explicado en ChecklistCierre. */}
        <div style={{ display: 'flex', gap: '7px', flexWrap: 'wrap', margin: '0 0 14px' }}>
          {[
            { href: '#previsiones', txt: 'Previsiones', ancla: true },
            { href: '#cuentas', txt: 'Libro mayor', ancla: true },
            { href: `/eerr/carga-rapida?anio=${anio}&mes=${mes}#transferencias`, txt: 'Movimientos entre cuentas', ancla: false },
          ].map((b) => (
            b.ancla
              ? <a key={b.txt} href={b.href} className="btn secondary" style={{ fontSize: '12px' }}>{b.txt} ↓</a>
              : <Link key={b.txt} href={b.href} className="btn secondary" style={{ fontSize: '12px' }}>{b.txt} →</Link>
          ))}
        </div>

        {/* ── Los cuatro puntos ──────────────────────────────────────────────────────
            Lo primero de la pantalla. El resto de la página sigue estando y no cambió: esto
            es la respuesta corta, para no tener que leerla entera para saber si el mes está
            bien. Ver lib/cierreResumen.ts por qué son estos cuatro y en este orden. */}
        <div className="card" style={{ marginBottom: '12px', padding: '12px 14px' }}>
          <p style={{ margin: '0 0 8px', fontSize: '11px', fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
            Lo que hay que revisar — {nombre}
          </p>
          <ol style={{ margin: 0, padding: 0, listStyle: 'none' }}>
            {puntos.map((pt, i) => (
              <li key={pt.clave} style={{
                display: 'flex', gap: '8px', alignItems: 'baseline', fontSize: '13px',
                padding: '5px 0', borderTop: i === 0 ? 'none' : '1px solid #f4f5f7', lineHeight: 1.4,
              }}>
                <span style={{ color: COLOR_TONO[pt.tono], fontWeight: 700, flexShrink: 0, width: '13px' }}>{MARCA_TONO[pt.tono]}</span>
                <span style={{ fontWeight: 700, color: '#374151', flexShrink: 0, minWidth: '118px' }}>{pt.clave}</span>
                <span style={{ color: pt.tono === 'ok' ? '#4b5563' : COLOR_TONO[pt.tono], flex: 1 }}>
                  {pt.texto}
                  {pt.href && pt.tono !== 'ok' && (
                    <>{' '}<Link href={pt.href} style={{ color: '#2563eb', fontWeight: 600, whiteSpace: 'nowrap' }}>resolver →</Link></>
                  )}
                </span>
              </li>
            ))}
          </ol>
        </div>

        {esMesActual && (
          <div className="alert-box" style={{ marginBottom: '12px', background: '#fffbeb', border: '1px solid #fde68a', color: '#92400e', fontSize: '12.5px' }}>
            El mes está en curso: los números van a seguir cambiando hasta que termine y se cargue el stock final.
          </div>
        )}

        {focos.length > 0 && (
          <div className="card" style={{ marginBottom: '12px', borderLeft: '4px solid #1d4ed8' }}>
            <p className="card-title" style={{ margin: '0 0 7px', color: '#1d4ed8' }}>Qué mirar de este mes</p>
            {focos.map((f, i) => (
              <p key={i} style={{ margin: '0 0 7px', fontSize: '13px', lineHeight: 1.55 }}>
                <strong style={{ color: f.malo ? '#b91c1c' : '#111827' }}>{f.titulo}.</strong>{' '}
                <span style={{ color: '#4b5563' }}>{f.detalle}</span>
              </p>
            ))}
          </div>
        )}

        {act.avisos.length > 0 && (
          <div className="alert-box" style={{ marginBottom: '12px', background: '#fef2f2', border: '1px solid #fecaca', color: '#991b1b', fontSize: '12.5px' }}>
            <p style={{ margin: '0 0 4px', fontWeight: 700 }}>Datos que faltan y hacen que el resultado no cierre</p>
            <ul style={{ margin: 0, paddingLeft: '18px' }}>
              {act.avisos.map((a, i) => (
                <li key={i} style={{ marginBottom: '4px' }}>
                  {a.texto}
                  {/* El link va pegado al aviso que resuelve. Un bloque de avisos sin
                      salida obliga a leerlos, acordarse y después buscar la pantalla. */}
                  {a.href && (
                    <Link href={a.href} style={{ marginLeft: '6px', color: '#1d4ed8', fontWeight: 700, textDecoration: 'none', whiteSpace: 'nowrap' }}>
                      {a.accion || 'Resolver'} →
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        <ChecklistCierre pasos={pasos} {...resumenPasos} anio={anio} mes={mes} marcados={[...marcados]} />

        {/* La regla de trabajo, abajo del checklist y no al pie de la pantalla.
            Juntas son UNA sola instrucción: qué hacer y en qué orden arriba, dónde vive cada
            cosa acá. Entrar al cierre tiene que alcanzar para leer las dos, y al pie de una
            página de este largo nadie llega. Va plegada porque abierta empuja los números
            abajo de una pantalla de texto, y entonces no se lee ninguna de las dos. */}
        <InstruccionesCierre />

        <TablaEERR act={act} ant={ant} nombre={nombre} nombrePrev={nombrePrev}
          desglose={desgloseVentas(datos, anio, mes)}
          nombresEquipo={empleados.map((e) => String(e?.nombre || '')).filter(Boolean)}
          detalle={Object.fromEntries(
            [...act.costoVariable.lineas, ...act.costosFijos.lineas].map((l) => [
              l.label, gastosDeLinea(gastos, articulos, l.label, anio, mes),
            ]),
          )}
          // Los mismos gastos del mes anterior, para comparar concepto contra concepto
          // adentro de cada línea. Se calcula acá, del lado del servidor, con los gastos
          // que ya están leídos: no cuesta una lectura más.
          detallePrev={Object.fromEntries(
            [...act.costoVariable.lineas, ...act.costosFijos.lineas].map((l) => [
              l.label, gastosDeLinea(gastos, articulos, l.label, anioPrev, mesPrev),
            ]),
          )} />

        {/* El mail del cierre se manda acá, a mano, cuando el mes ya está cargado. No hay
            cron: un informe automático llegaría siempre antes de que estén el resumen de la
            tarjeta, los stocks finales y las previsiones, o sea mostrando un mes a medias
            como si fuera el cierre. En el mes en curso no se ofrece por lo mismo. */}
        {!esMesActual && (
          <div style={{ marginTop: '10px' }}>
            <EnviarInforme anio={anio} mes={mes} label={nombre} />
          </div>
        )}

        <div className="card" id="previsiones" style={{ marginTop: '12px', scrollMarginTop: '16px' }}>
          <p style={{ margin: '0 0 6px', fontSize: '11px', fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
            Previsiones y cuentas corrientes — {nombre}
          </p>
          <PrevisionesEditor
            anio={anio} mes={mes} masaSalarial={act.masaSalarial} sugeridas={prev}
            acumulado={acumuladoPrevisiones(previsiones, anio, mes)}
            aguinaldos={base.aguinaldos}
            usoSac={usoSugeridoSac(base.aguinaldos, acumuladoPrevisiones(previsiones, anio, mes).sac, prev.sac)}
            inicial={previsionInicial(previsiones)}
            guardadas={guardada ? {
              despidos: Number(guardada.despidos) || 0,
              sac: Number(guardada.sac) || 0,
              alquiler: Number(guardada.alquiler) || 0,
              epe: Number(guardada.epe) || 0,
              usadoDespidos: Number((guardada as any).usado_despidos) || 0,
              usadoSac: Number((guardada as any).usado_sac) || 0,
              notas: String(guardada.notas || ''),
              fecha: String(guardada.fecha_carga || ''),
            } : null}
          />
        </div>

        <div id="fondos" style={{ scrollMarginTop: '16px' }}>
          <OrigenAplicacionCard datos={fondos} causas={F.causas} nombreMes={nombre} anio={anio} mes={mes} />
        </div>

        <div className="card" id="cuentas" style={{ marginTop: '12px', scrollMarginTop: '16px' }}>
          <p style={{ margin: '0 0 8px', fontSize: '11px', fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
            Saldos y movimientos entre cuentas — {nombre}
          </p>
          {/* `key` por mes: sin eso, pasar de octubre a septiembre no vuelve a montar el
              componente y el formulario se queda con la fecha y los saldos tipeados del mes
              anterior — que es cómo terminaba una transferencia de septiembre cargada con
              fecha de octubre. */}
          <CuentasEditor key={`${anio}-${mes}`} anio={anio} mes={mes} saldos={saldos}
            teoricoHoy={teoricoHoy} hoyISO={fechaArgentinaHoy()}
            detalle={Object.fromEntries(saldos.map((s) => [
              s.medio,
              movimientosDeCuenta(s.medio, gastos, cobranzas, anio, mes, cobranzasXubio),
            ]))}
            movimientos={gastos
              .filter((g) => g.categoria === 'movimiento_interno')
              .filter((g) => {
                const f = String(g.fecha || '').split(/[T ]/)[0];
                const mm = String(mes).padStart(2, '0');
                return f >= `${anio}-${mm}-01` && f <= `${anio}-${mm}-31`;
              })
              .map((g) => ({
                id_gasto: String(g.id_gasto),
                fecha: String(g.fecha || '').split(/[T ]/)[0],
                descripcion: String(g.descripcion || ''),
                monto: Number(g.monto) || 0,
                origen: String(g.medio_pago || ''),
                destino: String(g.medio_pago_destino || ''),
              }))
              .sort((a, b) => a.fecha.localeCompare(b.fecha))} />
        </div>

        <div className="card" style={{ marginTop: '12px', background: '#fafaf9' }}>
          <p style={{ margin: '0 0 6px', fontSize: '11px', fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.5px' }}>De dónde sale cada número</p>
          <ul style={{ margin: 0, paddingLeft: '18px', fontSize: '12.5px', color: '#4b5563', lineHeight: 1.6 }}>
            <li><strong>Ventas:</strong> las ventas cargadas del mes, a los precios de cada cliente. Los kg se convierten a unidades con el peso real de las plantas cosechadas.</li>
            <li><strong>Costo variable de insumos:</strong> lo que se <em>consumió</em>, no lo que se compró — <span style={{ fontFamily: 'monospace' }}>inicial + compras − final</span> de Stocks, valorizado al último precio conocido, agrupado por categoría de artículo.</li>
            <li><strong>Fletes y energía:</strong> son costo variable pero no pasan por Stocks, así que salen de Gastos.</li>
            <li><strong>Cultivos de reventa:</strong> es un rubro de insumos, así que sale de Stocks como los demás: el costo es el consumo, no lo comprado en el mes.</li>
            <li><strong>Costos fijos:</strong> los gastos del mes agrupados por categoría.</li>
            <li><strong>Los gastos de «Insumos» no se suman aparte:</strong> ya están contados dentro del consumo de Stocks. Si alguno quedó sin aplicar a stock, aparece arriba como aviso.</li>
            <li><strong>Quedan afuera del resultado:</strong> los movimientos entre medios de pago (pagar el resumen de la tarjeta no es un gasto nuevo) y los aportes de socios, que son financiamiento.</li>
          </ul>
        </div>

      </div>
    </>
  );
}
