import { NextRequest, NextResponse } from 'next/server';
import { isAdmin } from '@/lib/auth';
import { readSheet } from '@/lib/sheets';
import { getComprobantes } from '@/lib/xubio';
import { nombreClienteComprobante, sumarDias } from '@/lib/recordatoriosCobro';
import { HOJA_COBROS, type CobroRegistrado } from '@/lib/cobros';
import { HOJA_RECORDATORIOS, type RecordatorioCobro } from '@/lib/recordatoriosCobro';
import { fechaArgentinaHoy } from '@/lib/ocupacion';
import type { ClienteVenta } from '@/lib/types';

import { getCobranzas, importeCobranza } from '@/lib/xubio';
import { leerSaldadas, numerosSaldados } from '@/lib/facturasSaldadas';
import { claveComprobante } from '@/lib/comprobantes';
import { notasDelCliente } from '@/lib/notasHuerfanas';
import { cubrirConCobrosDeXubio, cierresDeCobrosApp, type CierreFactura } from '@/lib/facturasCliente';
import { comprobantesParaMirar, cobranzasParaMirar } from '@/lib/xubioLectura';
import { leerEdiciones, imputacionesManuales } from '@/lib/cobranzasEdit';
import { HOJA_BANDEJA, type ItemBandeja } from '@/lib/bandejaCobranzas';
import { leerAjustes } from '@/lib/ajusteFactura';
import { importeAReclamar, explicarCorreccion } from '@/lib/correccionesFactura';
import { correccionesConNotas } from '@/lib/notasAplicadas';
import { leerNotas } from '@/lib/notaCredito';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const norm = (s: any) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
const soloFecha = (v: any) => String(v || '').split(/[T ]/)[0];

// Facturas de un cliente para elegir al registrar un cobro: de la más reciente a la más
// vieja, con fecha e importe. Marca las que ya fueron cubiertas por un cobro cargado desde
// la app — no es lo mismo que "paga" (Xubio no expone eso), es "la app ya la contó", que
// alcanza para no cobrarla dos veces desde acá.
export async function GET(req: NextRequest) {
  if (!(await isAdmin())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const idControl = new URL(req.url).searchParams.get('id_control') || '';
  if (!idControl) return NextResponse.json({ error: 'Falta el cliente.' }, { status: 400 });
  // 365 días, la misma ventana que usa la pantalla de Cobranzas (DIAS_PAGINA). No es un
  // detalle estético: lo que se da por cubierto se calcula imputando los cobros del cliente
  // de la factura más vieja a la más nueva, y con 120 días se ven menos cobros y menos
  // facturas que con 365. El reparto da distinto y la MISMA factura aparece cobrada en una
  // lista y abierta en la otra — dos listas de la misma pantalla contradiciéndose es peor
  // que cualquiera de las dos por separado.
  const dias = Math.min(365, Math.max(30, Number(new URL(req.url).searchParams.get('dias')) || 365));

  try {
    const clientes = await readSheet<ClienteVenta>('Clientes');
    const cli = clientes.find((c) => String(c.id_control) === idControl);
    if (!cli) return NextResponse.json({ error: 'No se encontró el cliente.' }, { status: 404 });

    const hoy = fechaArgentinaHoy();
    const desde = sumarDias(hoy, -dias);
    const bandejaFilas = await readSheet<ItemBandeja>(HOJA_BANDEJA).catch(() => [] as ItemBandeja[]);
    const [comps, cobros, reclamos, cobranzas, saldadasFilas, edicionesRaw, ajustesRaw, notasRaw] = await Promise.all([
      comprobantesParaMirar(desde, hoy),
      readSheet<CobroRegistrado>(HOJA_COBROS).catch(() => [] as CobroRegistrado[]),
      readSheet<RecordatorioCobro>(HOJA_RECORDATORIOS).catch(() => [] as RecordatorioCobro[]),
      cobranzasParaMirar(desde, hoy),
      leerSaldadas(),
      leerEdiciones(),
      leerAjustes(),
      leerNotas(),
    ]);
    const saldadas = numerosSaldados(saldadasFilas);
    // Las imputaciones hechas a mano. Van por el mismo camino que en la pantalla de
    // Cobranzas: si acá se decidieran distinto, la misma factura figuraría cobrada en una
    // lista y abierta en la otra, que es exactamente el lío que esto viene a terminar.
    const imputadas = imputacionesManuales(edicionesRaw, claveComprobante);
    // Las facturas corregidas después de emitidas: lo que hay que cobrar no es lo que dice
    // el comprobante. Mismo criterio que la pantalla de Cobranzas.
    // Ajustes a mano Y notas de crédito. Las NC no se restaban en ninguna pantalla: se
    // corregía una factura en el historial, salía la NC, y acá seguía figurando el importe
    // original. Se restan de la hoja de la app y no de la foto de Xubio porque la NC de hoy
    // no está en esa foto hasta mañana, y esperar un día para ver el efecto de una
    // corrección es exactamente lo que no puede pasar.
    const correcciones = correccionesConNotas({
      clientes: [cli], comps: comps, cobranzas: cobranzas, saldadas: saldadasFilas, ajustes: ajustesRaw,
      notas: notasRaw, ediciones: edicionesRaw, cobrosApp: cobros, hoy,
    });

    const k = norm(cli.nombre_xubio || cli.nombre_display);

    // Por qué cada factura figura cerrada (ver facturasCliente.ts). Sin el nombre de la
    // cuenta: traerlo serían una consulta más a Xubio en el camino que se recorre cada vez
    // que alguien abre una fila, y el cobro ya se puede abrir para verla.
    const porCobroApp = cierresDeCobrosApp(cobros, claveComprobante);

    // ── El comprobante de pago que originó cada cobro ────────────────────────────────
    //
    // Marcos, 10-dic-2026: "cuando se asigna un cobro a un comprobante, se pueda ver ese
    // comprobante de pago en las cobranzas".
    //
    // La factura dice "cobrada el 12/11 por $X" y eso es lo que la app ANOTÓ. El respaldo
    // —la transferencia que mandó el cliente, el comprobante del banco— está en el aviso de
    // la bandeja que se confirmó para registrar ese cobro, con su adjunto. Hasta ahora no
    // había forma de llegar de una a la otra: quien dudaba de un cobro tenía que buscar el
    // aviso a ojo en la bandeja, entre todos los del cliente, por importe y fecha.
    //
    // El puente es `id_cobro`: la bandeja lo guarda al confirmar. El adjunto no se guarda
    // (se vuelve a pedir a Resend por email_id, ver /api/cobranzas/adjunto), así que acá va
    // solo la referencia.
    const avisoPorCobro = new Map<string, { idItem: string; adjuntos: string[]; fecha: string; remitente: string }>();
    for (const b of bandejaFilas) {
      const idCobro = String((b as any).id_cobro || '').trim();
      if (!idCobro || avisoPorCobro.has(idCobro)) continue;
      avisoPorCobro.set(idCobro, {
        idItem: String(b.id_item || ''),
        adjuntos: String((b as any).adjuntos || '').split(',').map((x) => x.trim()).filter(Boolean),
        fecha: String(b.fecha || '').slice(0, 10),
        remitente: String((b as any).remitente || ''),
      });
    }
    const cierreDe = (kf: string): CierreFactura | undefined => {
      const imp = imputadas.porFactura.get(kf);
      if (imp) {
        return {
          via: 'imputada', fecha: '',
          detalle: `Alguien la relacionó a mano con un cobro de Xubio desde la app`
            + (imp.transaccionid ? ` (movimiento ${imp.transaccionid})` : '') + '.',
          transaccionid: String(imp.transaccionid || ''),
        };
      }
      const c = porCobroApp.get(kf);
      if (c) return c;
      if (saldadas.has(kf)) {
        return { via: 'manual', fecha: '', detalle: 'Alguien la dio por saldada a mano, sin movimiento en Xubio. El motivo está en la pantalla de facturas saldadas.' };
      }
      return undefined;
    };
    const facturas = comps
      .filter((c: any) => Number(c?.tipo) === 1 && norm(nombreClienteComprobante(c)) === k)
      .map((c: any) => {
        const numero = String(c?.numeroDocumento || '').trim();
        const importeXubio = Number(c?.importetotal) || 0;
        const aj = correcciones.get(claveComprobante(numero));
        const importe = importeAReclamar(importeXubio, aj);
        return {
          numero,
          fecha: soloFecha(c?.fecha),
          importe,
          importeFactura: importeXubio,
          ajustada: !!aj && importe !== importeXubio,
          correccion: aj ? explicarCorreccion(importeXubio, aj) : '',
          notasCredito: aj?.notas || [],
        };
      })
      .filter((f) => f.numero)
      // De la más reciente a la más vieja, que es como se las busca al cobrar.
      .sort((a, b) => b.fecha.localeCompare(a.fecha));

    // Las notas de crédito del período, para poder avisar que el saldo no es la suma simple.
    const compsDelCliente = comps.filter((c: any) => norm(nombreClienteComprobante(c)) === k);
    const notasCredito = compsDelCliente
      .filter((c: any) => Number(c?.tipo) === 3)
      .reduce((a: number, c: any) => a + (Number(c?.importetotal) || 0), 0);

    // Las notas que están en Xubio y no dicen de qué factura son. Son las que hacen que un
    // pago no cierre con ninguna combinación: el cliente las descontó y acá no figuran en
    // ninguna factura. Van a la pantalla para poder asignarlas en el momento, que es el
    // único rato en que alguien sabe cuál era.
    // Van TODAS: las que no dicen de qué factura son, y las que están en otra. Las
    // segundas son el caso de La Reina — la nota estaba bien puesta y el cliente la
    // descontó de otra factura. Ver lib/notasHuerfanas.ts.
    // Una que se descuenta sola muestra de qué factura; anotarla a mano en otra la mueve.
    const auto = new Map([...correcciones].flatMap(([, c]) => c.notas.map((n) => [claveComprobante(n.numero), n] as const)));
    const facturaDeNota = (numero: string) => facturas.find((f) => f.notasCredito.some((n) => n === auto.get(claveComprobante(numero))))?.numero || '';
    const notasCliente = notasDelCliente(compsDelCliente, notasRaw).map((n) => (n.factura ? n : { ...n, factura: facturaDeNota(n.numero) }));

    // Por CLAVE y no por texto literal, igual que la precarga: el mismo comprobante escrito
    // distinto no se reconocía y una factura ya cobrada se seguía ofreciendo como abierta.
    const yaCobradas = new Set<string>();
    for (const c of cobros) {
      if (String(c.estado) === 'anulado') continue;
      for (const n of String((c as any).comprobantes || '').split(',')) {
        const k2 = claveComprobante(n);
        if (k2) yaCobradas.add(k2);
      }
    }

    // Cuánto cobró este cliente según Xubio, para dar por cubiertas las más viejas — misma
    // reconstrucción que usa la pantalla de Cobranzas. Sin esto, pedir las facturas de un
    // cliente a mano devolvía como abiertas las que la precarga ya daba por cubiertas, y
    // los dos caminos mostraban cosas distintas para el mismo cliente.
    // Los cobros cuya imputación ya está dicha no entran: su plata está asignada a facturas
    // concretas y dejarla en el pozo la contaría dos veces, tapando otras que siguen
    // abiertas. Mismo criterio que facturasPorCliente.
    const explicadas = new Set<string>(imputadas.transaccionesImputadas);
    for (const c of cobros) {
      if (String(c.estado) === 'anulado') continue;
      if (!String((c as any).comprobantes || '').trim()) continue;
      const tid = String((c as any).transaccionid || '').trim();
      if (tid) explicadas.add(tid);
    }
    const cobradoTotal = cobranzas
      .filter((cob: any) => norm(nombreClienteComprobante(cob)) === k)
      .filter((cob: any) => !explicadas.has(String(cob?.transaccionid || '').trim()))
      .reduce((a: number, cob: any) => a + importeCobranza(cob), 0);

    // Cuándo se reclamó cada factura (si se reclamó): al armar un reclamo manual es el
    // dato que evita mandar dos veces lo mismo sin darse cuenta.
    const reclamadas = new Map<string, string>();
    for (const r of reclamos) {
      if (String(r.estado) !== 'enviado') continue;
      const cuando = soloFecha(r.fecha_envio);
      for (const n of String(r.comprobantes || '').split(',')) {
        const t = n.trim();
        if (t && (!reclamadas.has(t) || cuando > reclamadas.get(t)!)) reclamadas.set(t, cuando);
      }
    }

    // ── Los cobros que producen las "cubierta" ──────────────────────────────────────
    //
    // "Cubierta" no sale de ningún movimiento que se pueda abrir: es una deducción. La app
    // suma lo que el cliente cobró en Xubio y lo reparte de la factura más vieja a la más
    // nueva, porque Xubio no dice qué factura cancela cada cobranza.
    //
    // Eso deja a quien mira sin nada que revisar: ve "CUBIERTA" y no tiene cómo llegar a la
    // plata que la cubre. Acá van esos cobros, para poder mirarlos y —lo que importa—
    // imputarlos a facturas concretas: imputado deja de ser una deducción y pasa a ser un
    // hecho, y recién entonces se puede discutir.
    const cobrosXubio = cobranzas
      .filter((cob: any) => norm(nombreClienteComprobante(cob)) === k)
      .map((cob: any) => {
        const tid = String(cob?.transaccionid || '').trim();
        return {
          transaccionid: tid,
          fecha: soloFecha(cob?.fecha),
          importe: Math.round(importeCobranza(cob)),
          numero: String(cob?.numeroDocumento || '').trim(),
          // Las facturas que este cobro ya tiene imputadas. Vacío = este cobro es de los
          // que se están repartiendo solos, que es lo que produce las "cubierta".
          imputadas: imputadas.porTransaccion.get(tid) || [],
        };
      })
      .sort((a: any, b: any) => b.fecha.localeCompare(a.fecha));

    return NextResponse.json({
      ok: true,
      cliente: cli.nombre_display || cli.nombre_xubio,
      dias,
      cobrosXubio,
      facturas: cubrirConCobrosDeXubio(
        facturas.map((f) => ({
          ...f,
          yaCobrada: yaCobradas.has(claveComprobante(f.numero)),
          saldadaManual: saldadas.has(claveComprobante(f.numero)),
          imputadaManual: imputadas.porFactura.has(claveComprobante(f.numero)),
          // A QUÉ cobro se imputó. Sin esto la factura dice "imputada" y no hay forma de
          // llegar al movimiento: la pregunta que sigue siempre es "¿a cuál?", y había que
          // buscarlo a ojo entre todos los cobros del cliente.
          imputadaA: imputadas.porFactura.get(claveComprobante(f.numero))?.transaccionid || '',
          // Y POR QUÉ figura cerrada. Mismo criterio que la precarga de la pantalla: si los
          // dos caminos lo explicaran distinto, la misma factura tendría dos historias.
          cerradaPor: cierreDe(claveComprobante(f.numero)),
          // El aviso de pago que respalda el cobro que la cerró, cuando lo hay.
          avisoDePago: (() => {
            const c = cierreDe(claveComprobante(f.numero));
            return c?.idCobro ? avisoPorCobro.get(c.idCobro) || null : null;
          })(),
        })),
        cobradoTotal,
      ).map((f) => ({ ...f, reclamadaEl: reclamadas.get(f.numero) || '' })),
      notasCredito: Math.round(notasCredito),
      notasDelCliente: notasCliente,
      // Lo cobrado que todavía NO está asignado a ninguna factura: es la plata que la app
      // reparte sola, y por lo tanto lo único que explica qué figura cubierto por deducción.
      cobradoTotal: Math.round(cobradoTotal),
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'server_error' }, { status: 500 });
  }
}
