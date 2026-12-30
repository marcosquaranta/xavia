// ── El puente entre el resultado y la caja, armado una sola vez ─────────────────────
//
// `origenYAplicacion` (lib/origenAplicacion.ts) hace la cuenta, pero sus entradas no están
// en ninguna hoja: hay que armarlas de los gastos, las cobranzas, los saldos, los stocks y
// las facturas saldadas, con los criterios de fecha de cada una. Eso vivía adentro de
// app/eerr/page.tsx, unas ciento veinte líneas, y era el único lugar donde existía.
//
// Ahora hay dos lugares que lo necesitan —la pantalla del cierre y el análisis con IA de la
// diferencia— y dos armados del mismo puente son dos puentes que pueden dar distinto. Que
// la IA analice un número que la pantalla no muestra es peor que no tener el análisis: no se
// puede verificar nada contra nada.
//
// Así que la pantalla y el análisis llaman a esto. Nada se calcula dos veces.

import type { Articulo, StockMes, Gasto } from './types';
import { saldosDelMes, type Cobranza, type SaldoCuenta, type SaldoMes } from './cuentas';
import type { CobranzaCache } from './xubioCache';
import type { FacturaSaldada } from './facturasSaldadas';
import {
  origenYAplicacion, deudaProveedoresAlCierre, causasDeLaDiferencia,
  type OrigenAplicacion, type CausaDiferencia,
} from './origenAplicacion';
import { pagadosEnRango } from './proveedores';
import { calcularValorizacionMes } from './valorizacionStock';

const dia = (v: any) => String(v || '').split(/[T ]/)[0];
const num = (v: any) => Number(v) || 0;

export interface EntradasFondosDelMes {
  anio: number;
  mes: number;
  // Del EERR del mes, ya calculado: no se recalcula acá para no tener dos resultados.
  resultado: number;
  facturadoMes: number;
  previsionesMes: number;
  // Las hojas, tal como se leen.
  articulos: Articulo[];
  stocks: StockMes[];
  gastos: Gasto[];
  cobranzas: Cobranza[];
  saldosGuardados: SaldoCuenta[];
  // Los cobros, ya juntados por cobrosParaSaldos (lib/cobrosDeLaApp.ts).
  cobranzasXubio: Pick<CobranzaCache, 'fecha' | 'cuenta' | 'importe'>[];
  saldadas: FacturaSaldada[];
}

export interface FondosDelMes {
  fondos: OrigenAplicacion;
  causas: CausaDiferencia[];
  // Todas las cuentas, y las que son caja de verdad. La pantalla muestra las dos cosas.
  saldos: SaldoMes[];
  saldosCaja: SaldoMes[];
  desdeMes: string;
  hastaMes: string;
  cobranzasMes: Cobranza[];
  cobradoMes: number;
  saldadasMes: number;
}

// 'Aporte socios' NO es una cuenta de caja.
//
// Es un medio de pago en la lista, así que aparece en la tabla de saldos como un banco más,
// con un saldo que se hunde cada vez que un socio paga algo de su bolsillo. Sumado al total
// de caja, hacía que la caja del mes cayera por plata que nunca estuvo en una cuenta de la
// empresa — y el puente se compensaba solo, sin que el número apareciera en ningún renglón.
// El total daba bien y la explicación no estaba en ninguna parte.
//
// Ahora sale de la caja y entra al puente como lo que es: un gasto real que no la tocó.
const esCaja = (x: { medio: string }) => x.medio !== 'Aporte socios';

export function fondosDelMes(e: EntradasFondosDelMes): FondosDelMes {
  const { anio, mes, gastos, cobranzas, saldosGuardados, cobranzasXubio, saldadas } = e;
  let mesPrev = mes - 1, anioPrev = anio;
  if (mesPrev === 0) { mesPrev = 12; anioPrev--; }

  const mm = String(mes).padStart(2, '0');
  const desdeMes = `${anio}-${mm}-01`;
  const hastaMes = `${anio}-${mm}-${String(new Date(anio, mes, 0).getDate()).padStart(2, '0')}`;
  const mmPrev = String(mesPrev).padStart(2, '0');
  const finMesPrev = `${anioPrev}-${mmPrev}-${String(new Date(anioPrev, mesPrev, 0).getDate()).padStart(2, '0')}`;

  const cobranzasMes = cobranzas
    .filter((c) => { const f = dia(c.fecha); return f >= desdeMes && f <= hastaMes; })
    .sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)));
  const saldos = saldosDelMes(gastos, cobranzas, saldosGuardados, anio, mes, cobranzasXubio);

  // Lo que se dio por saldado a mano DENTRO del mes, por fecha de marcado: el día que
  // alguien decide dejar de reclamar una factura es el día que esa plata se pierde, no el
  // día en que se emitió. Casi siempre son facturas viejas, y por eso el monto no tiene
  // relación con lo facturado del mes.
  const saldadasMes = saldadas
    .filter((f) => {
      if (String(f.estado) === 'revertida') return false;
      const d = dia((f as any).fecha_marcado);
      return d >= desdeMes && d <= hastaMes;
    })
    .reduce((a, f) => a + num(f.importe), 0);

  // Lo cobrado del mes. Las cobranzas de Xubio vienen por el TOTAL de la factura —la
  // retención incluida— así que esto ya cuenta la factura como cobrada entera, que es lo
  // correcto: el cliente no quedó debiendo nada. Lo retenido vuelve a salir como gasto (ver
  // lib/cobros.ts), y eso es lo que explica por qué a la cuenta entró menos.
  const cobradoMes =
    cobranzasMes.reduce((a, c) => a + num(c.monto), 0)
    + cobranzasXubio
      .filter((c) => { const f = dia(c.fecha); return f >= desdeMes && f <= hastaMes; })
      .reduce((a, c) => a + num((c as any).importe), 0);

  const valorAct = calcularValorizacionMes(e.articulos, e.stocks, anio, mes);
  const valorPrev = calcularValorizacionMes(e.articulos, e.stocks, anioPrev, mesPrev);

  const saldosCaja = saldos.filter(esCaja);
  const sumaSaldos = (campo: 'inicial' | 'calculado') =>
    saldosCaja.reduce((a, x) => a + (campo === 'inicial' ? x.inicial : (x.real ?? x.calculado)), 0);
  // Solo se compara contra la caja si hay saldos reales cargados: con los calculados, la
  // diferencia daría cero siempre y el bloque diría que todo cierra cuando no se sabe.
  const hayCajaReal = saldosCaja.some((x) => x.real !== null) && saldosCaja.some((x) => x.hayInicial);

  // Lo que los socios pagaron de su bolsillo este mes, por fecha de caja — el mismo criterio
  // con el que se arma el saldo de cualquier cuenta.
  const gastosSocios = pagadosEnRango(gastos, desdeMes, hastaMes)
    .filter((g) => g.medio_pago === 'Aporte socios' && g.categoria !== 'movimiento_interno')
    .reduce((a, g) => a + num(g.monto), 0);

  // Lo que el resumen dice y la app no registró, sumado. Es la mitad del "sin explicar" que
  // tiene nombre y cuenta; la otra mitad es que el puente no llega.
  const difDeCuentas = saldosCaja
    .filter((x) => x.real !== null)
    .reduce((a, x) => a + (x.diferencia || 0), 0);
  // Y cuánto movimiento quedó sin confirmar: el de las cuentas que no tienen saldo del
  // resumen. No es un error, es incertidumbre — pero hay que poder ponerle un número,
  // porque mientras sea grande el "sin explicar" no significa nada.
  const sinReal = saldosCaja.filter((x) => x.real === null);
  const movimientoSinConfirmar = sinReal.reduce((a, x) => a + Math.abs(x.calculado - x.inicial), 0);

  const fondos = origenYAplicacion({
    resultado: e.resultado,
    facturadoMes: e.facturadoMes,
    cobradoMes,
    saldadasMes,
    deudaProveedoresInicio: deudaProveedoresAlCierre(gastos, finMesPrev),
    deudaProveedoresFin: deudaProveedoresAlCierre(gastos, hastaMes),
    previsionesMes: e.previsionesMes,
    stockInicio: valorPrev.total ?? null,
    stockFin: valorAct.total ?? null,
    cajaInicio: hayCajaReal ? sumaSaldos('inicial') : null,
    cajaFin: hayCajaReal ? sumaSaldos('calculado') : null,
    gastosPagadosPorSocios: gastosSocios,
    diferenciaDeCuentas: difDeCuentas,
    movimientoSinConfirmar,
    cuentasSinReal: sinReal.map((x) => x.medio),
    // ── Los sospechosos del residuo ──────────────────────────────────────────────────
    //
    // No entran en el puente —si entraran serían renglones, no residuo— pero son lo que más
    // veces lo explica. Se calculan de los mismos gastos que ya están leídos.
    retencionesMes: gastos
      .filter((g) => g.categoria === 'retenciones_sufridas')
      .filter((g) => { const f = dia(g.fecha); return f >= desdeMes && f <= hastaMes; })
      .reduce((a, g) => a + num(g.monto), 0),
    internosSinDestino: (() => {
      const rotos = gastos
        .filter((g) => g.categoria === 'movimiento_interno' && !String((g as any).medio_pago_destino || '').trim())
        .filter((g) => { const f = dia(g.fecha); return f >= desdeMes && f <= hastaMes; });
      return { cantidad: rotos.length, monto: rotos.reduce((a, g) => a + num(g.monto), 0) };
    })(),
    pagosDeComprasViejas: gastos
      .filter((g) => {
        const fPago = dia((g as any).fecha_pago);
        const fCompra = dia(g.fecha);
        // Pagada en este mes, comprada antes: el costo fue en otro mes y la plata salió ahora.
        return !!fPago && fPago >= desdeMes && fPago <= hastaMes && !!fCompra && fCompra < desdeMes;
      })
      .reduce((a, g) => a + num(g.monto), 0),
  });

  return {
    fondos,
    causas: causasDeLaDiferencia(saldosCaja),
    saldos,
    saldosCaja,
    desdeMes,
    hastaMes,
    cobranzasMes,
    cobradoMes,
    saldadasMes,
  };
}
