import { redirect } from 'next/navigation';
import Link from 'next/link';
import { getCurrentUser } from '@/lib/auth';
import { readSheet } from '@/lib/sheets';
import { calcularEERR, previsionesSugeridas, gastosDeLinea, desgloseVentas } from '@/lib/eerr';
import type { Articulo, StockMes, Gasto, VentaDia, PrecioVenta, ClienteVenta } from '@/lib/types';
import Header from '@/components/Header';
import { leerPrevisiones, previsionDelMes, acumuladoPrevisiones, previsionInicial } from '@/lib/previsiones';
import PrevisionesEditor from './PrevisionesEditor';
import TablaEERR from './TablaEERR';
import EnviarInforme from './EnviarInforme';
import { leerCobranzas, leerSaldos, saldosDelMes, movimientosDeCuenta, type Cobranza, type SaldoCuenta } from '@/lib/cuentas';
import { HOJA_COBRANZAS_CACHE, type CobranzaCache } from '@/lib/xubioCache';
import { HOJA_COBROS, type CobroRegistrado } from '@/lib/cobros';
import CuentasEditor from './CuentasEditor';
import { nombreClienteVisible } from '@/lib/clientes';
import { pasosDelCierre, resumenChecklist } from '@/lib/cierreChecklist';
import { puntosDelCierre, type TonoPunto } from '@/lib/cierreResumen';
import ChecklistCierre from './ChecklistCierre';
import InstruccionesCierre from './InstruccionesCierre';
import { leerPasosManuales, marcadosDelMes } from '@/lib/cierreManual';
import OrigenAplicacionCard from '@/components/OrigenAplicacion';
import { origenYAplicacion, deudaProveedoresAlCierre, causasDeLaDiferencia } from '@/lib/origenAplicacion';
import { pagadosEnRango } from '@/lib/proveedores';
import { calcularValorizacionMes as valorizacionDelMes } from '@/lib/valorizacionStock';
import { fechaArgentinaHoy } from '@/lib/ocupacion';
import { leerArticulosExtra } from '@/lib/articulosVenta';
import { leerSaldadas, type FacturaSaldada } from '@/lib/facturasSaldadas';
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
  let cobranzasXubio: CobranzaCache[] = [];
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
      // Las cobranzas que ya están en Xubio: de ahí sale cuánto entró en cada cuenta.
      readSheet<CobranzaCache>(HOJA_COBRANZAS_CACHE).catch(() => [] as CobranzaCache[]),
      readSheet<CobroRegistrado>(HOJA_COBROS).catch(() => [] as CobroRegistrado[]),
      readSheet<{ nombre?: string }>('Empleados').catch(() => [] as { nombre?: string }[]),
    ]);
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
  // Por defecto, el ÚLTIMO MES CERRADO y no el actual.
  //
  // Un EERR del mes en curso siempre está mal y de la peor manera: muestra ingresos de
  // media docena de días contra gastos fijos que ya se pagaron enteros, así que el
  // resultado da negativo y parece una alarma. Cada vez que alguien entra a mirar "cómo
  // venimos" lo primero que ve es un número que no significa nada.
  //
  // El mes en curso se sigue pudiendo ver: está a un click del botón de siguiente.
  const cerrado = new Date(hoy.getFullYear(), hoy.getMonth() - 1, 1);
  const anio = Number(searchParams.anio) || cerrado.getFullYear();
  const mes = Number(searchParams.mes) || (cerrado.getMonth() + 1);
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

  const mm = String(mes).padStart(2, '0');
  const desdeMes = `${anio}-${mm}-01`;
  const hastaMes = `${anio}-${mm}-${String(new Date(anio, mes, 0).getDate()).padStart(2, '0')}`;
  const cobranzasMes = cobranzas
    .filter((c) => { const f = String(c.fecha || '').split(/[T ]/)[0]; return f >= desdeMes && f <= hastaMes; })
    .sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)));
  const saldos = saldosDelMes(gastos, cobranzas, saldosGuardados, anio, mes, cobranzasXubio);

  // Lo cobrado del mes. Las cobranzas de Xubio vienen por el TOTAL de la factura —la retención
  // incluida— así que esto ya cuenta la factura como cobrada entera, que es lo correcto: el
  // cliente no quedó debiendo nada. Lo retenido vuelve a salir como gasto (ver lib/cobros.ts),
  // y eso es lo que explica por qué a la cuenta entró menos.
  // Lo que se dio por saldado a mano DENTRO del mes, por fecha de marcado: el día que
  // alguien decide dejar de reclamar una factura es el día que esa plata se pierde, no el
  // día en que se emitió. Casi siempre son facturas viejas, y por eso el monto no tiene
  // relación con lo facturado del mes.
  const saldadasDelMes = saldadas
    .filter((f) => {
      if (String(f.estado) === 'revertida') return false;
      const d = String(f.fecha_marcado || '').split(/[T ]/)[0];
      return d >= desdeMes && d <= hastaMes;
    })
    .reduce((a, f) => a + (Number(f.importe) || 0), 0);

  const cobradoMesTotal =
    cobranzasMes.reduce((a, c) => a + (Number(c.monto) || 0), 0)
    + cobranzasXubio
      .filter((c) => { const f = String(c.fecha || '').split(/[T ]/)[0]; return f >= desdeMes && f <= hastaMes; })
      .reduce((a, c) => a + (Number(c.importe) || 0), 0);
  // Los pasos que alguien marco a mano. La hoja no existe hasta el primer marcado. Va
  // ANTES de armar los pasos: hay estados que dependen de ello --una diferencia de saldo
  // descartada no es una diferencia pendiente-- y calcularlo despues dejaba el checklist
  // diciendo que faltaban cosas que ya estaban dadas por revisadas.
  const marcados = marcadosDelMes(await leerPasosManuales(), anio, mes);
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

  // ── Origen y aplicación de fondos ──
  //
  // El puente entre el resultado y la caja. Cada pieza se calcula con el dato que ya existe:
  // la variación de deudores sale de lo facturado menos lo cobrado DEL MES (exacto con un
  // mes de datos, a diferencia del saldo, que necesitaría toda la historia), la de
  // proveedores de las compras que al cierre de cada mes todavía no estaban pagadas, y la de
  // stock de la valorización que ya se calcula para el EERR.
  const mmPrev = String(mesPrev).padStart(2, '0');
  const finMesPrev = `${anioPrev}-${mmPrev}-${String(new Date(anioPrev, mesPrev, 0).getDate()).padStart(2, '0')}`;
  const valorAct = valorizacionDelMes(articulos, stocks, anio, mes);
  const valorPrev = valorizacionDelMes(articulos, stocks, anioPrev, mesPrev);
  // 'Aporte socios' NO es una cuenta de caja.
  //
  // Es un medio de pago en la lista, así que aparece en la tabla de saldos como un banco
  // más, con un saldo que se hunde cada vez que un socio paga algo de su bolsillo. Sumado al
  // total de caja, hacía que la caja del mes cayera por plata que nunca estuvo en una cuenta
  // de la empresa — y el puente se compensaba solo, sin que el número apareciera en ningún
  // renglón. El total daba bien y la explicación no estaba en ninguna parte.
  //
  // Ahora sale de la caja y entra al puente como lo que es: un gasto real que no la tocó.
  const esCaja = (x: { medio: string }) => x.medio !== 'Aporte socios';
  const saldosCaja = saldos.filter(esCaja);
  const sumaSaldos = (xs: typeof saldos, campo: 'inicial' | 'calculado') =>
    xs.reduce((a, x) => a + (campo === 'inicial' ? x.inicial : (x.real ?? x.calculado)), 0);
  // Solo se compara contra la caja si hay saldos reales cargados: con los calculados, la
  // diferencia daría cero siempre y el bloque diría que todo cierra cuando no se sabe.
  const hayCajaReal = saldosCaja.some((x) => x.real !== null) && saldosCaja.some((x) => x.hayInicial);

  // Lo que los socios pagaron de su bolsillo este mes, por fecha de caja — el mismo criterio
  // con el que se arma el saldo de cualquier cuenta.
  const gastosSocios = pagadosEnRango(gastos, desdeMes, hastaMes)
    .filter((g) => g.medio_pago === 'Aporte socios' && g.categoria !== 'movimiento_interno')
    .reduce((a, g) => a + (Number(g.monto) || 0), 0);

  // Lo que el resumen dice y la app no registró, sumado. Es la mitad del "sin explicar" que
  // tiene nombre y cuenta; la otra mitad es que el puente no llega.
  const difDeCuentas = saldosCaja
    .filter((x) => x.real !== null)
    .reduce((a, x) => a + (x.diferencia || 0), 0);
  // Y cuánto movimiento quedó sin confirmar: el de las cuentas que no tienen saldo del
  // resumen. No es un error, es incertidumbre — pero hay que poder ponerle un número, porque
  // mientras sea grande el "sin explicar" no significa nada.
  const sinReal = saldosCaja.filter((x) => x.real === null);
  const movimientoSinConfirmar = sinReal.reduce((a, x) => a + Math.abs(x.calculado - x.inicial), 0);

  const fondos = origenYAplicacion({
    resultado: act.resultado,
    facturadoMes: act.ventas.total,
    cobradoMes: cobradoMesTotal,
    saldadasMes: saldadasDelMes,
    deudaProveedoresInicio: deudaProveedoresAlCierre(gastos, finMesPrev),
    deudaProveedoresFin: deudaProveedoresAlCierre(gastos, hastaMes),
    previsionesMes: (previsionesDelMes?.despidos || 0) + (previsionesDelMes?.sac || 0),
    stockInicio: valorPrev.total ?? null,
    stockFin: valorAct.total ?? null,
    cajaInicio: hayCajaReal ? sumaSaldos(saldosCaja, 'inicial') : null,
    cajaFin: hayCajaReal ? sumaSaldos(saldosCaja, 'calculado') : null,
    gastosPagadosPorSocios: gastosSocios,
    diferenciaDeCuentas: difDeCuentas,
    movimientoSinConfirmar,
    cuentasSinReal: sinReal.map((x) => x.medio),
    // ── Los sospechosos del residuo ────────────────────────────────────────────────
    //
    // No entran en el puente —si entraran serían renglones, no residuo— pero son lo que
    // más veces lo explica. Se calculan acá, de los mismos gastos que ya están leídos.
    retencionesMes: gastos
      .filter((g) => g.categoria === 'retenciones_sufridas')
      .filter((g) => { const f = String(g.fecha || '').split(/[T ]/)[0]; return f >= desdeMes && f <= hastaMes; })
      .reduce((a, g) => a + (Number(g.monto) || 0), 0),
    internosSinDestino: (() => {
      const rotos = gastos
        .filter((g) => g.categoria === 'movimiento_interno' && !String((g as any).medio_pago_destino || '').trim())
        .filter((g) => { const f = String(g.fecha || '').split(/[T ]/)[0]; return f >= desdeMes && f <= hastaMes; });
      return { cantidad: rotos.length, monto: rotos.reduce((a, g) => a + (Number(g.monto) || 0), 0) };
    })(),
    pagosDeComprasViejas: gastos
      .filter((g) => {
        const fPago = String((g as any).fecha_pago || '').split(/[T ]/)[0];
        const fCompra = String(g.fecha || '').split(/[T ]/)[0];
        // Pagada en este mes, comprada antes: el costo fue en otro mes y la plata salió ahora.
        return !!fPago && fPago >= desdeMes && fPago <= hastaMes && !!fCompra && fCompra < desdeMes;
      })
      .reduce((a, g) => a + (Number(g.monto) || 0), 0),
  });

  const esMesActual = anio === hoy.getFullYear() && mes === (hoy.getMonth() + 1);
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
          <OrigenAplicacionCard datos={fondos} causas={causasDeLaDiferencia(saldosCaja)} nombreMes={nombre} />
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
