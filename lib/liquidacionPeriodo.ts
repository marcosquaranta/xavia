// ── Cuándo se puede liquidar un período ──────────────────────────────────────────────
//
// El 1-dic-2026 Marcos liquidó sin querer el sueldo de DICIEMBRE queriendo liquidar el de
// noviembre: la pantalla abre en el mes corriente, y el botón de liquidar estaba disponible
// igual. Con un mes recién empezado el número que ofrece es el de los días trabajados
// hasta hoy, que no es el sueldo de nadie — y queda cargado como gasto pagado.
//
// Su pedido, textual: "nunca me dejes hacerlo si no es al menos el 30 de diciembre".
//
// Por eso: un período no se liquida hasta que está por terminar. No es una advertencia que
// se puede saltear; el botón directamente no aparece, porque el error no fue ignorar un
// cartel: fue no haber mirado qué mes estaba abierto.

export const DIA_LIQUIDACION_MES = 30;
export const DIA_LIQUIDACION_1RA = 15;

const ultimoDiaDe = (anio: number, mes: number) => new Date(Date.UTC(anio, mes, 0)).getUTCDate();

export interface PeriodoLiquidable {
  ok: boolean;
  // El primer día en que se puede liquidar, ISO. Sirve para decirlo en pantalla.
  desde: string;
  // Dicho como se lo diría a una persona, para el cartel.
  motivo?: string;
}

// `quincena`: 0 = mes completo, 1 = primera, 2 = segunda.
export function periodoLiquidable(
  anio: number, mes: number, quincena: number, hoyISO: string,
): PeriodoLiquidable {
  const ultimo = ultimoDiaDe(anio, mes);
  // Febrero termina el 28: pedir el 30 dejaría ese mes sin poder liquidarse nunca.
  const dia = quincena === 1 ? Math.min(DIA_LIQUIDACION_1RA, ultimo) : Math.min(DIA_LIQUIDACION_MES, ultimo);
  const desde = `${anio}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
  const hoy = String(hoyISO || '').slice(0, 10);

  // Sin fecha de hoy no se bloquea nada: es preferible dejar pasar que trabar la pantalla
  // por un dato que no llegó.
  if (!/^\d{4}-\d{2}-\d{2}$/.test(hoy)) return { ok: true, desde };
  if (hoy >= desde) return { ok: true, desde };

  const texto = `${String(dia).padStart(2, '0')}/${String(mes).padStart(2, '0')}`;
  return {
    ok: false,
    desde,
    motivo: quincena === 1
      ? `La primera quincena todavía no terminó: se puede liquidar desde el ${texto}.`
      : `Ese mes todavía no terminó: se puede liquidar desde el ${texto}.`,
  };
}
