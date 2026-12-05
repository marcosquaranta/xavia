import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { appendRow, appendRowObj, readSheet, updateRow } from '@/lib/sheets';
import { calcularDesvioCosecha, codigoCultivo } from '@/lib/lotes';
import { equivalenciaDeCajones } from '@/lib/cosechaCajones';
import { proximoIdMovimiento } from '@/lib/movimientos';
import { avisarPesoLechuga } from '@/lib/avisoPesoLechuga';
import { generarIdDivision, completarIdEnTrasplante } from '@/lib/loteId';
import type { Lote, Movimiento } from '@/lib/types';

function diasEntre(desde: string, hasta: string): number {
  if (!desde || !hasta) return 0;
  try {
    const d1 = new Date(desde); const d2 = new Date(hasta);
    return Math.max(0, Math.round((d2.getTime() - d1.getTime()) / 86400000));
  } catch { return 0; }
}

// Esta ruta escribe lotes y movimientos y ahora, al final, manda el aviso de peso fuera de
// rango. Con el tope por defecto de 15 s una cosecha con varias escrituras más un mail puede
// quedar cortada a mitad de camino: lo mismo que le pasó a la nota de crédito en
// /api/ventas/guardar, que se emitía y se quedaba sin CAE.
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'no_auth' }, { status: 401 });

  try {
    const body = await req.json();
    const {
      id_lote, fecha, modo, es_por_paquete,
      plantas_cosechadas, descarte,
      peso_muestra_gr,
      paquetes_armados, plantas_por_paquete,
      peso_muestra_paquete_gr,
      bandejas_armadas, tubos_consumidos_bandejas,
      peso_muestra_bandeja_gr,
      cajones_armados, kg_por_cajon, peso_total_kg_cajon,
      plantas_estimadas_lote, usuario,
    } = body;
    const modoFinal: 'planta' | 'paquete' | 'cajon' = modo || (es_por_paquete ? 'paquete' : 'planta');

    // Pesaje testigo obligatorio — ya se valida en el cliente, pero se repite acá para
    // que quede garantizado sin depender del formulario (llamadas directas, bundles
    // viejos en caché, etc.).
    if (modoFinal === 'planta' && !(Number(peso_muestra_gr) > 0)) {
      return NextResponse.json({ error: 'El pesaje testigo (peso del paquete en gramos) es obligatorio' }, { status: 400 });
    }
    // También en modo cajón, y por un motivo más fuerte que en paquete: lo que entra a la
    // cámara por un cajón se calcula dividiendo los kilos del cajón por el peso del paquete
    // (ver lib/cosechaCajones.ts). Sin pesaje, esa división usa el peso de referencia y la
    // cantidad que entra al stock es una estimación disfrazada de dato.
    if ((modoFinal === 'paquete' || modoFinal === 'cajon') && !(Number(peso_muestra_paquete_gr) > 0)) {
      return NextResponse.json({ error: 'El pesaje testigo (peso del paquete en gramos) es obligatorio' }, { status: 400 });
    }

    const [lotes, movimientos] = await Promise.all([
      readSheet<Lote>('Lotes'),
      readSheet<Movimiento>('Movimientos'),
    ]);

    const lote = lotes.find((l) => l.id_lote === id_lote);
    if (!lote) return NextResponse.json({ error: 'lote_no_encontrado' }, { status: 404 });

    const plantasEst = Number(plantas_estimadas_lote) || Number(lote.plantas_estimadas_actual) || Number(lote.plantines_iniciales) || 0;
    // En lechuga, 1 paquete = 1 planta (mismo criterio que el pesaje testigo) — un
    // faltante de paquetes ahí SÍ es descarte real. En rúcula no: paquetes de menos
    // puede ser solo paquetes más grandes de lo esperado, no pérdida real, así que el
    // descarte de cosecha en rúcula queda en 0 salvo que se declare a mano.
    const esRuculaLote = codigoCultivo(lote.variedad) === 'R';

    let unidades: number, plantasUsadas: number, pesoKg: number, descarteEf: number;
    if (modoFinal === 'planta') {
      // ── Lechuga que sale en cajones a granel ──────────────────────────────────────
      //
      // En lechuga el descarte se deduce: lo que estaba en la mesada menos lo cosechado.
      // Esa cuenta daba por descartada TODA planta que no saliera en paquete — incluidas
      // las que se usaron para armar cajones a granel, que es producto vendido, no
      // pérdida. Leo lo describió exacto: carga 63 plantas en paquete, usa el resto para
      // cajones, y la pantalla le dice "descarte 93 plantas, 59,6%".
      //
      // Un descarte inventado no es solo un número feo: dispara la alerta del panel, ensucia
      // el rendimiento del lote y hace que la mercadería que SÍ se cosechó no entre al stock
      // de cámara. Tenía que llevar a cargar mal a propósito para que las cuentas cerraran.
      //
      // Los cajones se convierten a paquetes-equivalente por peso, igual que en rúcula (ver
      // lib/cosechaCajones.ts). En lechuga un paquete es una planta, así que ese equivalente
      // son plantas: se suman a lo cosechado y dejan de restar como descarte.
      const eqPlanta = equivalenciaDeCajones({
        variedad: String(lote.variedad || ''),
        cajones: Number(cajones_armados) || 0,
        kgPorCajon: Number(kg_por_cajon) || 0,
        // El pesaje testigo de la cosecha por planta es el peso del paquete: en lechuga el
        // paquete ES la planta, así que sirve igual para convertir los cajones.
        pesoPaqueteGr: Number(peso_muestra_gr) || Number(peso_muestra_paquete_gr) || 0,
      });
      unidades = (Number(plantas_cosechadas) || 0) + eqPlanta.paquetesEquivalentes;
      descarteEf = Math.max(0, plantasEst - unidades);
      plantasUsadas = unidades + descarteEf;
      pesoKg = ((Number(peso_muestra_gr) || 0) > 0 ? ((Number(plantas_cosechadas) || 0) * Number(peso_muestra_gr)) / 1000 : 0)
        + eqPlanta.kgTotales;
    } else if (modoFinal === 'cajon') {
      unidades = Number(cajones_armados) || 0;
      plantasUsadas = plantasEst;
      descarteEf = 0;
      pesoKg = Number(peso_total_kg_cajon) || (unidades * (Number(kg_por_cajon) || 0));
    } else {
      // ── Paquetes y cajones en la misma tanda ────────────────────────────────────────
      //
      // Una cosecha puede salir parte en paquetes y parte en cajones. Los cajones se cuentan
      // como PAQUETES-EQUIVALENTE por peso (ver lib/cosechaCajones.ts): si entraran como
      // unidades sueltas, diez cajones sumarían diez al stock de cámara cuando son más de
      // doscientos paquetes, y el peso promedio y las plantas por paquete quedarían corridos.
      const eq = equivalenciaDeCajones({
        variedad: String(lote.variedad || ''),
        cajones: Number(cajones_armados) || 0,
        kgPorCajon: Number(kg_por_cajon) || 0,
        pesoPaqueteGr: Number(peso_muestra_paquete_gr) || 0,
      });
      const paquetesReales = Number(paquetes_armados) || 0;
      unidades = paquetesReales + eq.paquetesEquivalentes;
      if (esRuculaLote) {
        plantasUsadas = plantasEst;
        descarteEf = 0;
      } else {
        descarteEf = Math.max(0, plantasEst - unidades);
        plantasUsadas = unidades + descarteEf;
      }
      pesoKg = ((Number(peso_muestra_paquete_gr) || 0) * paquetesReales + (Number(peso_muestra_bandeja_gr) || 0) * (Number(bandejas_armadas) || 0)) / 1000
        + eq.kgTotales;
    }

    // El pesaje testigo de esta cosecha, en gramos por planta. En modo 'planta' viene en
    // peso_muestra_gr y en modo 'paquete' en peso_muestra_paquete_gr; en cajones no hay
    // pesaje y no hay nada que controlar. Si queda fuera de la banda de lechuga sale el
    // aviso (ver lib/avisoPesoLechuga.ts), pero NUNCA puede frenar la carga: la cosecha ya
    // pasó, y perderla porque el mail falló sería mucho peor que no avisar.
    const gramosTestigo = Number(peso_muestra_gr) || Number(peso_muestra_paquete_gr) || 0;
    const avisarPeso = (unidadesCosechadas: number) => avisarPesoLechuga({
      id_lote, variedad: String(lote.variedad || ''), fecha: String(fecha || ''),
      gramos: gramosTestigo, unidades: unidadesCosechadas, usuario: user.email || '',
    }).catch(() => undefined);

    const { desvio, nivel } = calcularDesvioCosecha(plantasUsadas, plantasEst);
    const pesoMuestra = modoFinal === 'paquete'
      ? (Number(peso_muestra_paquete_gr) || 0) / 1000
      : modoFinal === 'cajon'
        ? (Number(kg_por_cajon) || 0)
        : (Number(peso_muestra_gr) || 0) / 1000;

    // Calcular días por fase para análisis
    const movsLote = movimientos
      .filter((m) => m.id_lote === id_lote)
      .sort((a, b) => String(a.fecha || '').localeCompare(String(b.fecha || '')));

    const movSiembra = movsLote.find((m) => m.tipo === 'siembra');
    const movF1 = movsLote.find((m) => m.tipo === 'trasplante' && m.fase_destino === 'fase_1');
    const movF2 = movsLote.find((m) => m.tipo === 'trasplante' && m.fase_destino === 'fase_2');

    const fechaSiembra = String(movSiembra?.fecha || lote.fecha_siembra || '');
    const fechaF1 = String(movF1?.fecha || '');
    const fechaF2 = String(movF2?.fecha || '');

    // Días por fase
    const diasPlantinera = fechaF1
      ? diasEntre(fechaSiembra, fechaF1)
      : fechaF2
        ? diasEntre(fechaSiembra, fechaF2)
        : diasEntre(fechaSiembra, fecha);

    const diasF1 = fechaF1
      ? diasEntre(fechaF1, fechaF2 || fecha)
      : 0;

    const diasF2 = fechaF2
      ? diasEntre(fechaF2, fecha)
      : 0;

    const diasTotal = diasEntre(fechaSiembra, fecha);

    const plantasQuedan = Number(body.plantas_quedan) || 0;
    const esParcial = body.parcial === true && plantasQuedan > 0 && plantasQuedan < plantasEst;
    const destino = modoFinal === 'cajon' ? 'cajon' : modoFinal === 'paquete' ? (Number(bandejas_armadas) > 0 ? 'bandeja' : 'paquete') : 'planta';

    if (esParcial) {
      // ── COSECHA PARCIAL: divide el lote. Un hijo cosechado con lo cosechado, el padre queda en la mesada ──
      const tubosPadre = Number(lote.tubos_ocupados_actual) || 0;
      const tubosPadreNuevo = tubosPadre > 0 ? Math.max(0, Math.round(tubosPadre * plantasQuedan / plantasEst)) : 0;
      const tubosHijo = Math.max(0, tubosPadre - tubosPadreNuevo);
      const plantasHijo = Math.max(1, plantasEst - plantasQuedan);
      const descarteHijo = (modoFinal === 'planta' || (modoFinal === 'paquete' && !esRuculaLote))
        ? Math.max(0, plantasHijo - unidades) : 0;

      // Id del hijo (división): N1L-007 → N1L-007B
      const idPadreCompleto = /^N[12][LRA]-/.test(lote.id_lote) ? lote.id_lote : completarIdEnTrasplante(lote.id_lote, codigoCultivo(lote.variedad));
      const idHijo = await generarIdDivision(idPadreCompleto, lotes.map(l => l.id_lote));

      await appendRowObj('Lotes', {
        id_lote: idHijo,
        variedad: lote.variedad,
        fecha_siembra: lote.fecha_siembra,
        plantines_iniciales: plantasHijo,
        fase_actual: lote.fase_actual,
        ubicacion_actual: lote.ubicacion_actual,
        tubos_ocupados_actual: tubosHijo,
        plantas_estimadas_actual: plantasHijo,
        fecha_ult_movimiento: fecha,
        fecha_f1: fechaF1 || lote.fecha_f1 || '',
        fecha_f2: fechaF2 || lote.fecha_f2 || '',
        fecha_cosecha: fecha,
        dias_plantinera: diasPlantinera,
        dias_f1: diasF1 || '',
        dias_f2: diasF2 || '',
        dias_total: diasTotal,
        unidades_cosechadas: unidades,
        plantas_por_unidad_real: es_por_paquete ? (Number(plantas_por_paquete) || 0) : 1,
        descarte_reportado: descarteHijo,
        peso_muestra_kg: pesoMuestra,
        peso_total_estimado_kg: pesoKg > 0 ? pesoKg.toFixed(3) : '',
        cajones_armados: Number(cajones_armados) > 0 ? Number(cajones_armados) : '',
        peso_muestra_paquete_gr: modoFinal === 'planta' ? '' : (Number(peso_muestra_paquete_gr) || ''),
        destino_cosecha: destino,
        estado: 'cosechado',
        lote_origen: id_lote,
        usuario_creador: user.email,
        notas: `Cosecha parcial de ${id_lote}`,
      });

      // El padre queda activo con lo que sobra
      await updateRow('Lotes', 'id_lote', id_lote, {
        plantas_estimadas_actual: plantasQuedan,
        tubos_ocupados_actual: tubosPadreNuevo,
        fecha_ult_movimiento: fecha,
      });

      const idMov = await proximoIdMovimiento();
      await appendRow('Movimientos', [
        idMov, idHijo, fecha, 'cosecha',
        lote.fase_actual, '',
        lote.ubicacion_actual, '',
        tubosHijo || '',
        plantasHijo, unidades,
        es_por_paquete ? (Number(plantas_por_paquete) || 0) : '',
        tubos_consumidos_bandejas || '', bandejas_armadas || '',
        descarteHijo, descarteHijo,
        '', '',
        '', '', '',
        user.email || lote.usuario_creador, '',
        `Cosecha parcial de ${id_lote}: ${unidades} ${es_por_paquete ? 'paquetes' : 'plantas'} (quedan ${plantasQuedan})`,
      ]);

      await avisarPeso(unidades);
      return NextResponse.json({ ok: true, parcial: true, id_hijo: idHijo, plantas_quedan: plantasQuedan });
    }

    await updateRow('Lotes', 'id_lote', id_lote, {
      fecha_cosecha: fecha,
      unidades_cosechadas: unidades,
      plantas_por_unidad_real: es_por_paquete ? (Number(plantas_por_paquete) || 0) : 1,
      descarte_reportado: descarteEf,
      peso_muestra_kg: pesoMuestra,
      peso_total_estimado_kg: pesoKg > 0 ? pesoKg.toFixed(3) : '',
      // Los cajones se anotan SIEMPRE que se hayan armado, no solo en modo cajon. Una
      // cosecha mixta —parte en paquete o en planta, parte en cajones— los perdia: el
      // stock de camara los lee de aca (ver lib/camara.ts) y quedaban fuera, aunque el
      // peso y las unidades ya los contaban. Dos numeros del mismo hecho, distintos.
      cajones_armados: (Number(cajones_armados) || 0) > 0 ? (Number(cajones_armados) || 0) : '',
      peso_muestra_paquete_gr: modoFinal === 'planta' ? '' : (Number(peso_muestra_paquete_gr) || ''),
      destino_cosecha: destino,
      estado: 'cosechado',
      fecha_ult_movimiento: fecha,
      // Columnas de análisis
      fecha_f1: fechaF1 || '',
      fecha_f2: fechaF2 || '',
      dias_plantinera: diasPlantinera,
      dias_f1: diasF1 || '',
      dias_f2: diasF2 || '',
      dias_total: diasTotal,
    });

    const idMov = await proximoIdMovimiento();
    await appendRow('Movimientos', [
      idMov, id_lote, fecha, 'cosecha',
      lote.fase_actual, '',
      lote.ubicacion_actual, '',
      lote.tubos_ocupados_actual || '',
      plantasUsadas, unidades,
      es_por_paquete ? (Number(plantas_por_paquete) || 0) : '',
      tubos_consumidos_bandejas || '',
      bandejas_armadas || '',
      descarteEf, descarteEf,
      desvio, nivel,
      '', '', '',
      user.email || lote.usuario_creador, '',
      es_por_paquete
        ? `Cosecha ${unidades} paquetes${Number(bandejas_armadas) > 0 ? ` + ${bandejas_armadas} bandejas` : ''}`
        : `Cosecha ${plantas_cosechadas} plantas`,
    ]);

    await avisarPeso(unidades);
    return NextResponse.json({ ok: true });

  } catch (err: any) {
    console.error('Error cosechando:', err);
    return NextResponse.json({ error: err.message || 'server_error' }, { status: 500 });
  }
}
