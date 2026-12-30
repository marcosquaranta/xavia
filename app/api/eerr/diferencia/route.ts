import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser, isAdmin } from '@/lib/auth';
import { readSheet } from '@/lib/sheets';
import type { Articulo, StockMes, Gasto, VentaDia, PrecioVenta, ClienteVenta } from '@/lib/types';
import { calcularEERR } from '@/lib/eerr';
import { leerPrevisiones, previsionDelMes } from '@/lib/previsiones';
import { leerCobranzas, leerSaldos } from '@/lib/cuentas';
import { HOJA_COBRANZAS_CACHE, type CobranzaCache } from '@/lib/xubioCache';
import { leerEdiciones } from '@/lib/cobranzasEdit';
import { cobrosParaSaldos } from '@/lib/cobrosDeLaApp';
import { HOJA_COBROS, type CobroRegistrado } from '@/lib/cobros';
import { leerSaldadas } from '@/lib/facturasSaldadas';
import { leerArticulosExtra } from '@/lib/articulosVenta';
import { fondosDelMes } from '@/lib/fondosDelMes';
import { expedienteDiferencia, analizarDiferencia } from '@/lib/analisisDiferencia';

// ── Buscar la diferencia de caja de un mes, con IA ──────────────────────────────────
//
// A pedido y no en el render de la pantalla: es una llamada al modelo de varios segundos y
// cuesta plata. Que se dispare sola cada vez que alguien abre el cierre sería gastar en
// analizar meses que nadie está mirando.
//
// El puente lo arma fondosDelMes, la MISMA función que usa la pantalla. Si esto rearmara el
// puente por su cuenta, el análisis podría estar hablando de un residuo que la pantalla no
// muestra, y entonces no hay forma de verificar nada contra nada.
//
// Solo admin: es plata. Igual que la pantalla del cierre.
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'no_auth' }, { status: 401 });
  if (!(await isAdmin())) return NextResponse.json({ error: 'solo_admin' }, { status: 403 });

  try {
    const { anio, mes } = await req.json();
    const a = Number(anio), m = Number(mes);
    if (!a || !m || m < 1 || m > 12) return NextResponse.json({ error: 'mes_invalido' }, { status: 400 });

    const [articulos, stocks, gastos, ventas, precios, clientes, previsiones, cobranzas, saldosGuardados, cobranzasCrudas, cobrosApp] =
      await Promise.all([
        readSheet<Articulo>('Articulos'), readSheet<StockMes>('Stocks'), readSheet<Gasto>('Gastos'),
        readSheet<VentaDia>('Ventas'), readSheet<PrecioVenta>('Precios').catch(() => [] as PrecioVenta[]),
        readSheet<ClienteVenta>('Clientes').catch(() => [] as ClienteVenta[]),
        leerPrevisiones(), leerCobranzas(), leerSaldos(),
        readSheet<CobranzaCache>(HOJA_COBRANZAS_CACHE).catch(() => [] as CobranzaCache[]),
        readSheet<CobroRegistrado>(HOJA_COBROS).catch(() => [] as CobroRegistrado[]),
      ]);
    const cobranzasXubio = cobrosParaSaldos(cobranzasCrudas, await leerEdiciones(), cobrosApp);
    const saldadas = await leerSaldadas().catch(() => []);
    const articulosExtra = (await leerArticulosExtra().catch(() => []))
      .map((x) => ({ key: x.key, unidad: x.unidad, label: x.labelLargo || x.label }));

    // El EERR del mes con las previsiones GUARDADAS, igual que la pantalla: el resultado es
    // la primera línea del puente y tiene que ser el mismo número que se ve arriba.
    const guardada = previsionDelMes(previsiones, a, m);
    const previsionesDelMes = guardada
      ? {
          despidos: Number(guardada.despidos) || 0, sac: Number(guardada.sac) || 0,
          usadoDespidos: Number((guardada as any).usado_despidos) || 0,
          usadoSac: Number((guardada as any).usado_sac) || 0,
        }
      : null;
    const act = calcularEERR(
      { articulos, stocks, gastos, ventas, precios, clientes, articulosExtra, previsiones: previsionesDelMes },
      a, m,
    );

    const F = fondosDelMes({
      anio: a, mes: m,
      resultado: act.resultado,
      facturadoMes: act.ventas.total,
      previsionesMes: (previsionesDelMes?.despidos || 0) + (previsionesDelMes?.sac || 0),
      articulos, stocks, gastos, cobranzas, saldosGuardados, cobranzasXubio, saldadas,
    });

    const expediente = expedienteDiferencia({
      anio: a, mes: m,
      fondos: F.fondos,
      causas: F.causas,
      saldosCaja: F.saldosCaja,
      gastos, cobranzas, cobranzasXubio,
      desdeMes: F.desdeMes, hastaMes: F.hastaMes,
    });

    const analisis = await analizarDiferencia(expediente);
    return NextResponse.json({ ok: true, analisis, expediente });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'server_error' }, { status: 500 });
  }
}
