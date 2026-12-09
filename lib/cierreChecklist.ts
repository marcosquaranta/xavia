import type { Gasto, StockMes, Articulo } from './types';
import { MEDIOS_PAGO } from './types';
import type { EERR } from './eerr';
import type { SaldoMes } from './cuentas';

// ── Checklist del cierre mensual ──────────────────────────────────────────────────────
//
// El problema del cierre no es que sea difícil, es que son doce cosas y siempre falta una.
// Esto las lista y, donde puede, dice sola si está hecha mirando los datos.
//
// Esta es LA instrucción del cierre, y es la única. Hubo tres: una página aparte con los
// pasos explicados, otra con la regla de qué va en la app y qué en Xubio, y este checklist
// con el estado. Nadie mantiene tres listas de lo mismo: las que envejecen son las que no se
// miran todos los meses, y son justamente las que alguien va a leer el día que se olvide cómo
// se hacía algo. Ahora el "cómo" y el "cuánto falta" viven en el mismo renglón —el `ayuda` de
// cada paso— y la regla de trabajo está en la misma pantalla, abajo del checklist.
//
// Hay pasos que la app NO puede verificar: si ya conciliaste el resumen del banco, si
// desglosaste la tarjeta. Para esos no invento un estado — quedan como recordatorio. Un
// tilde puesto por adivinanza es peor que ningún tilde, porque das por hecho algo que no
// pasó.

export type EstadoPaso = 'listo' | 'pendiente' | 'recordatorio';

// Las cuentas que tienen resumen propio para bajar. Van una por subpaso porque son tres
// archivos de tres sitios distintos: juntarlas hacia que "ya cargue el resumen" fuera
// verdad de una y mentira de la otra. La tarjeta va aparte por la misma razon.
const BANCOS = ['Macro', 'Brubank'] as const;

// A partir de cuantos puntos porcentuales sobre la facturacion un rubro de stock se
// considera movido. Es sobre la facturacion y no en pesos a proposito: con las ventas
// moviendose todos los meses, "gastamos mas en sustrato" no dice nada si ademas se vendio
// mas. 1 p.p. de una facturacion de 25 millones son 250 mil pesos: no es ruido.
const PP_RUBRO_RARO = 1;

const plata = (n: number) => '\u0024' + Math.round(n).toLocaleString('es-AR');

// Un paso de adentro de otro. Existe porque "conciliar los resúmenes" no es una tarea: son
// seis, en un orden que importa, y cada una se hace en una pantalla distinta. Como un solo
// renglón con un "ir →" el botón tenía que llevar a algún lado y llevaba a cualquiera.
export interface SubPaso {
  id: string;
  titulo: string;
  estado: EstadoPaso;
  detalle: string;
  href?: string;
  manual?: boolean;
}

export interface PasoCierre {
  // Identificador estable del paso. No es el índice: si mañana se agrega un paso en el
  // medio, un marcado manual guardado como "paso 4" pasaría a tildar otra cosa.
  id: string;
  titulo: string;
  estado: EstadoPaso;
  detalle: string;
  // El "por qué" del paso: lo que antes vivía en la página de instrucciones aparte. Va
  // separado del `detalle` porque el detalle cambia con el estado del mes y esto no.
  ayuda?: string;
  href?: string;
  // true = la app no puede verificarlo sola, así que se marca a mano. Un tilde puesto por
  // adivinanza es peor que ninguno: das por hecho algo que no pasó.
  manual?: boolean;
  // Las tareas de adentro, cuando el paso es más de una cosa. El estado del padre sale de
  // ellas: si falta alguna, falta el paso.
  subpasos?: SubPaso[];
  // Un texto listo para copiar y mandar. Hoy lo usa el paso de stocks para preguntarle a
  // Franco por los rubros que se movieron: el aviso sin el mensaje escrito deja el trabajo
  // a medias, que es el rato en que no se hace.
  mensaje?: { titulo: string; texto: string };
}

export function pasosDelCierre(args: {
  eerr: EERR;
  gastos: Gasto[];
  stocks: StockMes[];
  articulos: Articulo[];
  saldos: SaldoMes[];
  hayPrevision: boolean;
  // La previsión que está guardada y la que saldría hoy de la masa salarial. Se comparan:
  // el automático corre el día 5 con los sueldos que haya entonces, y si después se carga
  // uno que faltaba, lo guardado queda viejo sin que nada avise.
  previsionGuardada?: { despidos: number; sac: number; usuario: string } | null;
  previsionDeHoy?: { despidos: number; sac: number } | null;
  // El EERR del mes anterior, para poder decir QUE rubro se movio. Sin el, el paso de
  // stocks solo puede decir "conta todo", que es lo que ya decia.
  eerrAnterior?: EERR | null;
  // Lo que ya se marco a mano este mes. Entra aca y no solo en la pantalla porque hay
  // estados que dependen de ello: una diferencia de saldo descartada no es una diferencia
  // pendiente.
  marcados?: Set<string>;
  anio: number;
  mes: number;
}): PasoCierre[] {
  const { eerr, gastos, stocks, articulos, saldos, hayPrevision, previsionGuardada, previsionDeHoy, anio, mes } = args;
  const marcados = args.marcados || new Set<string>();
  const mm = String(mes).padStart(2, '0');
  const desde = `${anio}-${mm}-01`;
  const hasta = `${anio}-${mm}-${String(new Date(anio, mes, 0).getDate()).padStart(2, '0')}`;
  const gastosMes = gastos.filter((g) => { const f = String(g.fecha || '').split(/[T ]/)[0]; return f >= desde && f <= hasta; });

  // Stock final: cuántos artículos activos con movimiento en el mes quedaron sin contar.
  // Ojo con el mes recién empezado: si todavía no hay NINGÚN registro de Stocks para este
  // mes, "sinContar" da 0 por ausencia total de datos, no porque se haya contado algo — un
  // ✓ ahí sería mentira. Se distingue "sin cargar nada" de "cargado y completo".
  const activos = articulos.filter((a) => a.activo === 'SI');
  let sinContar = 0;
  let hayAlgunStockDelMes = false;
  for (const art of activos) {
    const s = stocks.find((st) => String(st.id_articulo) === String(art.id_articulo)
      && String(st.anio) === String(anio) && String(st.mes) === String(mes));
    if (!s) continue;
    hayAlgunStockDelMes = true;
    const hayMovimiento = Number(s.stock_inicial) || Number(s.compras) || Number(s.stock_final);
    if (hayMovimiento && String(s.stock_final ?? '').trim() === '') sinContar++;
  }

  const insumosDelMes = gastosMes.filter((g) => g.categoria === 'insumos');
  const insumosSinAplicar = insumosDelMes.filter((g) => g.aplicado_stock !== 'SI').length;
  const conTarjeta = gastosMes.filter((g) => g.medio_pago === 'VISA' && g.categoria !== 'movimiento_interno').length;
  const sinSaldoReal = saldos.filter((s) => s.real === null).length;
  const sinSaldoInicial = saldos.filter((s) => !s.hayInicial).length;
  const transferenciasMes = gastosMes.filter((g) => g.categoria === 'movimiento_interno');
  const pagoTarjetaMes = transferenciasMes.find((g) => g.medio_pago_destino === 'VISA');

  // Cuánto se consumió con la tarjeta el mes pasado: referencia de cuánto debería rondar el
  // débito del resumen este mes. La app no lee el resumen, así que no puede afirmar el monto
  // exacto — solo decir "buscá algo parecido a esto".
  let mesPrevNum = mes - 1, anioPrevNum = anio;
  if (mesPrevNum === 0) { mesPrevNum = 12; anioPrevNum--; }
  const mmPrev = String(mesPrevNum).padStart(2, '0');
  const desdePrev = `${anioPrevNum}-${mmPrev}-01`;
  const hastaPrev = `${anioPrevNum}-${mmPrev}-${String(new Date(anioPrevNum, mesPrevNum, 0).getDate()).padStart(2, '0')}`;
  const consumoTarjetaMesPasado = gastos
    .filter((g) => g.medio_pago === 'VISA' && g.categoria !== 'movimiento_interno')
    .filter((g) => { const f = String(g.fecha || '').split(/[T ]/)[0]; return f >= desdePrev && f <= hastaPrev; })
    .reduce((a, g) => a + (Number(g.monto) || 0), 0);

  const hrefCargaRapida = `/eerr/carga-rapida?anio=${anio}&mes=${mes}`;

  // ── Que rubro de stock se movio, para preguntarle a Franco ────────────────────────
  //
  // El paso de stocks decia "conta todo" y nada mas. Lo que de verdad hay que validar con
  // Franco no es que haya contado: es el rubro que este mes pesa mucho mas o mucho menos
  // que el mes pasado, que es el sintoma de un recuento mal hecho (o de un problema real,
  // y en los dos casos hay que preguntarle).
  //
  // Se compara sobre la FACTURACION y no en pesos: ver PP_RUBRO_RARO.
  //
  // Solo las lineas que salen de stock. Las de gastos no las cuenta Franco y preguntarle
  // por la nafta seria mandarlo a mirar algo que no es suyo.
  const ventasAct = Number(eerr.ventas?.total) || 0;
  const ventasAnt = Number(args.eerrAnterior?.ventas?.total) || 0;
  const pctAnt = new Map<string, number>();
  for (const l of args.eerrAnterior?.costoVariable?.lineas || []) {
    if (l.fuente !== 'stock' || !ventasAnt) continue;
    pctAnt.set(l.label, (l.monto / ventasAnt) * 100);
  }
  const rubrosRaros = (ventasAct && ventasAnt ? eerr.costoVariable.lineas : [])
    .filter((l) => l.fuente === 'stock')
    .map((l) => {
      const ahora = (l.monto / ventasAct) * 100;
      const antes = pctAnt.get(l.label);
      return { label: l.label, monto: l.monto, ahora, antes, delta: antes === undefined ? null : ahora - antes };
    })
    .filter((r) => r.delta !== null && Math.abs(r.delta) >= PP_RUBRO_RARO)
    .sort((a, b) => Math.abs(b.delta as number) - Math.abs(a.delta as number));

  const pct = (n: number) => n.toFixed(1).replace('.', ',') + '%';
  const pp = (n: number) => (n > 0 ? '+' : '-') + Math.abs(n).toFixed(1).replace('.', ',') + ' p.p.';

  // El mail escrito. Un aviso que dice "validalo con Franco" y te deja redactando es un
  // aviso a medias, y el rato de redactar es justo el rato en que no se hace.
  const mensajeFranco = rubrosRaros.length === 0 ? undefined : {
    titulo: `Preguntarle a Franco por ${rubrosRaros.length} rubro(s)`,
    texto: [
      'Hola Franco, antes de cerrar el mes necesito que me confirmes estos consumos.',
      '',
      'Comparo cuanto pesa cada rubro sobre lo que facturamos, contra el mes pasado:',
      '',
      ...rubrosRaros.map((r) =>
        `- ${r.label}: ${plata(r.monto)} este mes = ${pct(r.ahora)} de la facturacion.`
        + ` El mes pasado fue ${pct(r.antes as number)} (${pp(r.delta as number)}).`),
      '',
      'Lo que necesito saber de cada uno:',
      '- Si el recuento de fin de mes esta bien contado (un stock final de menos infla el consumo, y uno de mas lo tapa).',
      '- Si hubo algo puntual este mes que lo explique: una compra grande que todavia no se uso, un cambio de proveedor, una perdida.',
      '- Si quedo algo sin contar o contado en otra unidad.',
      '',
      'Si esta todo bien avisame y lo cierro asi.',
      '',
      'Gracias!',
    ].join('\n'),
  };

  const pasos: PasoCierre[] = [];

  // ══ 1. Los resumenes ═══════════════════════════════════════════════════════════════
  //
  // Esto era UN renglon con un "ir" que iba a /gastos, y Marcos lo dijo asi: "si apreto ir
  // me lleva a cualquier lado". Tenia razon y el problema no era el link: conciliar los
  // resumenes no es una tarea, son seis, en un orden que importa y cada una en otra
  // pantalla. Un solo boton no puede llevar a seis lugares, asi que llevaba al primero y
  // parecia arbitrario.
  //
  // El orden es el que pidio Marcos y es el orden en que se trabaja con los resumenes
  // abiertos al lado: primero los saldos finales (que es el numero contra el que todo lo
  // demas se va a comparar), despues los gastos cuenta por cuenta, despues lo que no es
  // gasto --el pago de la tarjeta y las transferencias-- y al final la diferencia.
  const sub1: SubPaso[] = [];

  sub1.push({
    id: 'r_saldos',
    titulo: 'Cargar el saldo final de cada cuenta',
    estado: sinSaldoReal > 0 ? 'pendiente' : 'listo',
    detalle: sinSaldoReal > 0
      ? `Faltan ${sinSaldoReal} de ${saldos.length} cuenta(s). Es el saldo que dice el resumen al ultimo dia del mes.`
        + (sinSaldoInicial > 0 ? ` ${sinSaldoInicial} arrancan sin saldo inicial: cargalo en la columna "Inicial".` : '')
      : 'Las ' + saldos.length + ' cuentas tienen cargado el saldo del resumen.',
    href: '#cuentas',
  });

  // Una cuenta por paso, como lo pidio Marcos. Van los bancos y la tarjeta por separado
  // porque son tres resumenes distintos, de tres sitios distintos, y mezclarlos en un paso
  // hacia que "ya cargue el resumen" fuera verdad de uno y mentira de otro.
  for (const banco of BANCOS) {
    const delBanco = gastosMes.filter((g) => g.medio_pago === banco && g.categoria !== 'movimiento_interno');
    const monto = delBanco.reduce((a, g) => a + (Number(g.monto) || 0), 0);
    sub1.push({
      id: `r_gastos_${banco}`,
      titulo: `Cargar los gastos de ${banco}`,
      estado: delBanco.length > 0 ? 'listo' : 'pendiente',
      detalle: delBanco.length > 0
        ? `${delBanco.length} movimiento(s) por ${plata(monto)} cargados con ${banco} este mes.`
        : `Ningun gasto de ${banco} cargado este mes. El resumen entero se pega de una en "Cargar varios gastos".`,
      href: `/gastos?medio=${encodeURIComponent(banco)}`,
    });
  }

  sub1.push({
    id: 'r_gastos_VISA',
    titulo: 'Cargar el resumen de la tarjeta',
    estado: conTarjeta > 0 ? 'listo' : 'pendiente',
    detalle: conTarjeta > 0
      ? `${conTarjeta} consumo(s) con VISA cargados este mes.`
      : 'Ningun consumo con VISA cargado este mes. Van con la fecha en que se consumieron, no con la del resumen.',
    href: '/gastos?medio=VISA',
  });

  sub1.push({
    id: 'r_pago_tarjeta',
    titulo: 'Marcar el pago de la tarjeta',
    estado: pagoTarjetaMes ? 'listo' : consumoTarjetaMesPasado > 0 ? 'pendiente' : 'recordatorio',
    detalle: pagoTarjetaMes
      ? `Cargado: ${plata(Number(pagoTarjetaMes.monto) || 0)} de ${pagoTarjetaMes.medio_pago} a VISA.`
      : consumoTarjetaMesPasado > 0
        ? `Falta. El mes pasado se consumieron ${plata(consumoTarjetaMesPasado)} con la tarjeta: busca en el resumen del banco un debito parecido.`
        : 'El mes pasado no hubo consumos con tarjeta: no hay resumen que pagar este mes.',
    href: `${hrefCargaRapida}#transferencias`,
  });

  const transferenciasSinTarjeta = transferenciasMes.filter((g) => g.medio_pago_destino !== 'VISA');
  sub1.push({
    id: 'r_transferencias',
    titulo: 'Cargar las transferencias entre cuentas',
    estado: transferenciasSinTarjeta.length > 0 ? 'listo' : 'pendiente',
    detalle: transferenciasSinTarjeta.length > 0
      ? `${transferenciasSinTarjeta.length} movimiento(s) entre cuentas propias cargado(s).`
      : 'Ninguna cargada. Son los pases de Macro a Brubank y al reves: no son un gasto, pero sin ellos los saldos de las dos puntas no cierran.',
    href: `${hrefCargaRapida}#transferencias`,
  });

  // ── "Chequear diferencias" vivia aca, y lo saque ──────────────────────────────────
  //
  // Era el mismo trabajo que el paso 4 ("Chequear las diferencias contra el resumen") pero
  // sin los numeros: este decia "2 cuentas no cierran" y el otro lista cada cuenta con su
  // diferencia, las causas posibles, y se puede descartar una por una. Lo marco Marcos el
  // 9-dic-2026: "es igual al punto 4, dejemos uno de los 2, y como esta el 4 me gusta".
  //
  // Dos renglones para la misma tarea no son redundancia inofensiva: hacen dudar de si son
  // dos cosas distintas, y el que duda termina haciendo el trabajo dos veces o ninguna.

  const sub1Faltan = sub1.filter((x) => x.estado === 'pendiente').length;
  pasos.push({
    id: 'banco_resumenes',
    titulo: 'Conciliar los resumenes del banco y de la tarjeta',
    estado: sub1Faltan > 0 ? 'pendiente' : 'listo',
    detalle: sub1Faltan > 0
      ? `Faltan ${sub1Faltan} de ${sub1.length} cosas de adentro.`
      : 'Los resumenes estan conciliados: saldos cargados, gastos de cada cuenta, y ninguna diferencia abierta.',
    ayuda: 'Baja Macro, Brubank y el resumen de la tarjeta del mes que estas cerrando y tenelos abiertos al lado. '
      + 'Nada de esto se carga de a uno: cada resumen se pega entero en "Cargar varios gastos de una" y salen todos los '
      + 'movimientos juntos, cada uno con su fecha y su categoria. '
      + 'Los debitos automaticos si se resumen: un mes puede tener cincuenta lineas de impuesto al cheque de trescientos '
      + 'pesos --sumalas en el resumen y carga UNA linea, "Impuesto al cheque - septiembre", categoria Impuestos, con el '
      + 'banco como medio de pago. Lo mismo con comisiones y mantenimiento de cuenta. '
      + 'Cada gasto va con la fecha real en que salio la plata, no con la de hoy, y los consumos de tarjeta con la fecha en '
      + 'que se consumieron aunque sean de un mes anterior: el EERR no se cierra nunca, si cargas algo de agosto estando en '
      + 'septiembre, agosto se recalcula solo. '
      + 'El total cobrado no se carga: sale solo de las cobranzas que la app tiene de Xubio.',
    subpasos: sub1,
  });

  // ══ 2. El stock ════════════════════════════════════════════════════════════════════
  pasos.push({
    id: 'stock_final',
    titulo: 'Cargar el stock final de todos los articulos (Franco)',
    estado: !hayAlgunStockDelMes ? 'pendiente' : sinContar > 0 ? 'pendiente' : 'listo',
    detalle: [
      !hayAlgunStockDelMes
        ? 'Todavia no cargaste stock de ningun articulo este mes.'
        : sinContar > 0
          ? `Faltan ${sinContar} articulo(s) por contar. Sin el recuento no hay costo variable: el consumo daria igual a todo el stock inicial.`
          : 'Todos los articulos con movimiento tienen su recuento cargado.',
      rubrosRaros.length > 0
        ? `Hay ${rubrosRaros.length} rubro(s) que se movieron fuerte contra el mes pasado: convendria validarlos con Franco antes de cerrar.`
        : '',
    ].filter(Boolean).join(' '),
    ayuda: 'El costo variable sale de contar: inicial + compras - final. Un final vacio no es cero -- haria que el consumo '
      + 'de igual a todo el stock inicial y el costo del mes se dispare. '
      + 'La comparacion con el mes pasado se hace sobre la facturacion y no en pesos: con las ventas moviendose todos los '
      + 'meses, "gastamos mas en sustrato" no quiere decir nada si ademas se vendio mas. Lo que importa es cuanto pesa cada '
      + 'rubro sobre lo que se factura, y eso es lo que se compara.',
    href: `/stocks?anio=${anio}&mes=${mes}`,
    mensaje: mensajeFranco,
  });

  // ══ 3. Los insumos a stocks ════════════════════════════════════════════════════════
  //
  // El detalle decia cuantos faltaban y nada mas, y Marcos pidio "verifica bien eso, da
  // algo mas de info": con el numero solo hay que entrar a buscar cuales son, y si son dos
  // de hace tres semanas la respuesta esta en el renglon.
  const insumosSinAplicarL = insumosDelMes.filter((g) => g.aplicado_stock !== 'SI');
  const montoSinAplicar = insumosSinAplicarL.reduce((a, g) => a + (Number(g.monto) || 0), 0);
  const insumosAplicados = insumosDelMes.length - insumosSinAplicarL.length;
  const montoInsumos = insumosDelMes.reduce((a, g) => a + (Number(g.monto) || 0), 0);
  // Los que ademas no dicen QUE articulo compraron: esos no se pueden aplicar aunque uno
  // quiera, y el paso quedaria pendiente para siempre sin decir por que.
  const sinArticulo = insumosSinAplicarL.filter((g) => !String((g as any).id_articulo || '').trim());
  pasos.push({
    id: 'insumos_stock',
    titulo: 'Aplicar a Stocks las compras de insumos',
    estado: insumosDelMes.length === 0 ? 'recordatorio' : insumosSinAplicarL.length > 0 ? 'pendiente' : 'listo',
    detalle: insumosDelMes.length === 0
      ? 'Ninguna compra de insumos cargada este mes todavia. Cuando cargues una, va a aparecer aca para aplicarla a Stocks.'
      : insumosSinAplicarL.length > 0
        ? [
          `${insumosSinAplicarL.length} de ${insumosDelMes.length} compra(s) sin aplicar, por ${plata(montoSinAplicar)}`
            + ` de los ${plata(montoInsumos)} de insumos del mes.`,
          sinArticulo.length > 0
            ? `${sinArticulo.length} no dice que articulo se compro: hasta que no lo diga no se puede aplicar a ningun stock.`
            : '',
          // Las tres mas caras, con fecha: es lo que hace que uno las reconozca sin entrar.
          'Las mas grandes: ' + insumosSinAplicarL
            .slice().sort((a, b) => (Number(b.monto) || 0) - (Number(a.monto) || 0)).slice(0, 3)
            .map((g) => `${String(g.fecha || '').split(/[T ]/)[0].slice(8)}/${String(g.fecha || '').split(/[T ]/)[0].slice(5, 7)} ${String(g.descripcion || 'sin descripcion').slice(0, 34)} ${plata(Number(g.monto) || 0)}`)
            .join(' - ') + '.',
        ].filter(Boolean).join(' ')
        : `Las ${insumosDelMes.length} compras de insumos del mes (${plata(montoInsumos)}) estan aplicadas a Stocks.`
          + (insumosAplicados > 0 ? '' : ''),
    ayuda: 'Un gasto de insumos que no se aplica a Stocks no entra al costo por ningun lado: no esta en el gasto del mes '
      + '(los insumos salen de Stocks) ni en el consumo (porque nunca se cargo la compra). Aplicarlo le suma la cantidad '
      + 'comprada al stock del articulo en el mes de la compra, y de ahi sale el costo cuando se cuenta el final.',
    // Al ancla y con el mes puesto. Antes era '/stocks' pelado: caias en la pantalla, en
    // el mes de hoy --que no es el que estas cerrando-- y con la lista vacia.
    href: `/stocks?anio=${anio}&mes=${mes}#insumos-pendientes`,
  });

  // ══ 4. Las diferencias de saldo, una por una ═══════════════════════════════════════
  //
  // Antes era un renglon que decia "3 cuentas no cierran" y nada mas. Marcos pidio poder
  // descartarlas: "como que ya chequee y estan ok o que no encontre nada". Tiene sentido y
  // no es pereza -- hay diferencias que no se van a explicar nunca (un redondeo, un gasto
  // de hace meses) y mientras no se puedan cerrar el checklist queda en rojo para siempre,
  // que es la forma mas rapida de que nadie lo mire.
  //
  // Cada cuenta con diferencia es un subpaso que se tilda a mano, con su numero y las
  // causas posibles al lado. Descartar no borra la diferencia: la deja dicha.
  const subSaldos: SubPaso[] = saldos
    .filter((s) => s.real !== null && s.diferencia !== null && Math.abs(s.diferencia) >= 1)
    .map((s) => {
      const d = s.diferencia as number;
      const falta = d < 0;
      return {
        id: `dif_ok:${s.medio}`,
        titulo: `${s.medio}: ${falta ? 'hay menos plata de la que deberia' : 'hay mas plata de la que deberia'} por ${plata(Math.abs(d))}`,
        estado: (marcados.has(`dif_ok:${s.medio}`) ? 'listo' : 'pendiente') as EstadoPaso,
        manual: true,
        detalle: `El resumen dice ${plata(s.real as number)} y la app calcula ${plata(s.calculado)}`
          + ` (${plata(s.inicial)} al empezar + ${plata(s.cobranzas)} cobrado - ${plata(s.gastos)} de gastos`
          + ` + ${plata(s.entradas)} que entraron de otra cuenta - ${plata(s.salidas)} que salieron a otra). `
          + (falta
            ? 'Salio plata que no esta cargada: un gasto del resumen que falta, una transferencia a otra cuenta que no se cargo, o una comision/impuesto al cheque que el banco debito solo.'
            : 'Entro plata que no esta cargada: un cobro que no esta en Xubio ni cargado a mano, una transferencia desde otra cuenta que falta, o un aporte de socios.'),
      };
    });
  const difsSinDescartar = subSaldos.filter((x) => x.estado === 'pendiente').length;
  pasos.push({
    id: 'saldos_diferencias',
    titulo: 'Chequear las diferencias contra el resumen',
    estado: sinSaldoReal > 0 ? 'pendiente' : difsSinDescartar > 0 ? 'pendiente' : 'listo',
    detalle: sinSaldoReal > 0
      ? `Faltan ${sinSaldoReal} saldo(s) real(es) por cargar: hasta que esten, no hay diferencia que mirar.`
      : subSaldos.length === 0
        ? 'Ninguna cuenta tiene diferencia: lo que dice el resumen es lo que la app calculo.'
        : difsSinDescartar > 0
          ? `${difsSinDescartar} de ${subSaldos.length} diferencia(s) sin revisar. Tildala cuando la hayas buscado, la encuentres o no.`
          : `Las ${subSaldos.length} diferencias estan revisadas.`,
    ayuda: 'La diferencia es la conciliacion: la app sabe cuanto DEBERIA haber en cada cuenta y vos cargas cuanto hay. '
      + 'Si no dan, falta cargar algo -- casi siempre un gasto del resumen, una transferencia entre cuentas o una comision '
      + 'que el banco debito solo. Tildar la diferencia no la hace desaparecer: deja dicho que alguien la miro, para que '
      + 'el checklist no quede en rojo por algo que ya se decidio dejar asi. '
      + 'Las que tengan explicacion conviene arreglarlas cargando lo que falta: la diferencia se va sola.',
    href: '#cuentas',
    subpasos: subSaldos,
  });

  // ══ 5. Previsiones ═════════════════════════════════════════════════════════════════
  //
  // El href era /eerr?anio=..&mes=..#previsiones, y Marcos dijo "estoy apretando el boton y
  // no me lleva a ningun lado". El ancla existe: el problema es que ya estas EN esa URL, asi
  // que el Link de Next hace una navegacion suave a la misma ruta y el hash no se aplica
  // nunca. Con el hash solo la pantalla lo resuelve con un <a> de toda la vida, que si
  // scrollea. Mismo motivo en los subpasos de arriba que apuntan a #cuentas.
  //
  // Las previsiones ya no son una tarea: se guardan solas una vez por mes (ver
  // /api/cron/previsiones). Queda en la lista porque hay que poder ver que estan y
  // corregirlas si el mes tuvo algo que ninguna formula sabe.
  // ── Por que este paso se puede tildar a mano ──────────────────────────────────────
  //
  // El paso queda en pendiente cuando lo guardado no coincide con lo que daria la formula
  // hoy, y eso esta bien: avisa que se cargo un sueldo despues de que se guardaron. Pero
  // hay meses en los que el numero de a mano es el correcto —una indemnizacion que la
  // formula no sabe, un sueldo que no corresponde al mes— y entonces el paso no se puede
  // cerrar nunca y el checklist queda en rojo para siempre. Un checklist que no se puede
  // terminar es un checklist que nadie mira. Lo pidio Marcos el 9-dic-2026: "dejame
  // completar el paso de alguna manera".
  //
  // Tildarlo no cambia los numeros: deja dicho que alguien miro la diferencia y decidio.
  // Mismo criterio que las diferencias de saldo del paso 4.
  const previsionDesfasada = !!(previsionGuardada && previsionDeHoy
    && Math.abs((previsionGuardada.despidos + previsionGuardada.sac) - (previsionDeHoy.despidos + previsionDeHoy.sac)) >= 1);
  pasos.push({
    id: 'previsiones',
    titulo: 'Previsiones del mes - se guardan solas',
    // Manual solo cuando hay algo que decidir. Si estan guardadas y coinciden con la
    // formula, el tilde no agregaria nada: la app ya lo puede verificar sola.
    manual: hayPrevision && previsionDesfasada,
    estado: !hayPrevision ? 'pendiente'
      : (previsionDesfasada && !marcados.has('previsiones')) ? 'pendiente' : 'listo',
    href: '#previsiones',
    detalle: hayPrevision
      ? (() => {
        const g = previsionGuardada, h = previsionDeHoy;
        const desfasada = g && h && Math.abs((g.despidos + g.sac) - (h.despidos + h.sac)) >= 1;
        const quien = g?.usuario === 'automático' ? 'Guardadas solas' : 'Guardadas a mano';
        if (desfasada) {
          return `${quien}, pero quedaron viejas: con los sueldos que hay cargados hoy darian `
            + `${plata(h!.despidos + h!.sac)} en vez de ${plata(g!.despidos + g!.sac)}. `
            + 'Se cargo un sueldo despues de que se guardaron: abajo tenes "Usar la sugerencia", que llena los dos '
            + 'campos con lo que da la formula hoy. Si el numero de a mano es el que corresponde, tilda este paso '
            + 'y queda dicho que lo miraste.';
        }
        return `${quien} para este mes. Restan del resultado y vuelven en el puente de caja: es plata comprometida que todavia esta en la cuenta.`;
      })()
      : 'Todavia no estan guardadas. Se guardan solas a partir del dia 5 del mes siguiente, cuando ya estan los sueldos cargados; '
        + 'si necesitas que esten ahora, guardalas mas abajo en esta misma pantalla.',
    ayuda: 'Despidos y SAC salen de la masa salarial del mes (6% y un doceavo) y se guardan automaticamente una vez por mes. '
      + 'Guardarlas es lo que hace que el mes quede fijo: si no, los numeros del cierre cambiarian solos el dia que se '
      + 'corrija un sueldo cargado tarde, y un cierre que se mueve no sirve para comparar. Alquiler y EPE van a mano, y '
      + 'cualquier valor que se edite a mano le gana al automatico.',
  });

  // ── "Comparar contra tu Excel", sacado ─────────────────────────────────────────────
  //
  // Lo saco Marcos el 7-dic-2026: "no comparo mas contra el excel". Era un paso manual que
  // sumaba al total, asi que ademas dejaba el cierre en "falta 1" hasta que alguien lo
  // tildara por algo que ya nadie hace.

  // ── 8 ──────────────────────────────────────────────────────────────────────────────
  //
  // Último a propósito: es el que dice que el mes está cerrado. Que sea manual no es una
  // limitación —es una decisión que tiene que tomar una persona mirando los números, no una
  // verificación automática que podría dar ✓ sobre datos cargados a medias.
  pasos.push({
    id: 'cierre_validado',
    titulo: 'Dar el mes por cerrado',
    estado: 'recordatorio',
    manual: true,
    detalle: 'Cuando los pasos de arriba estén y el resultado tenga sentido, marcá acá: el mes queda como revisado y '
      + 'salen los informes por mail —EERR, ventas, operaciones y stocks—, cada uno a quien esté cargado en Admin → Avisos. '
      + 'Pregunta antes de mandarlos: un mail no se puede dar de baja.',
  });

  return pasos;
}

// Cuántos pasos cuentan para el "X de Y".
//
// Cuentan los que la app puede verificar MÁS los que se marcan a mano: los manuales son
// pasos reales del cierre, y dejarlos afuera del total mientras la pantalla los sumaba a los
// hechos daba "8 de 5 · faltan −3" en cuanto se tildaban los tres.
//
// Lo que no cuenta es un paso informativo que no pide nada —"ninguna compra de insumos
// cargada este mes"—: no hay nada que hacer ahí, así que no es algo que falte.
export function resumenChecklist(pasos: PasoCierre[]): { listos: number; pendientes: number; total: number } {
  const cuentan = pasos.filter((p) => p.estado !== 'recordatorio' || p.manual);
  return {
    listos: cuentan.filter((p) => p.estado === 'listo').length,
    pendientes: cuentan.filter((p) => p.estado === 'pendiente').length,
    total: cuentan.length,
  };
}
