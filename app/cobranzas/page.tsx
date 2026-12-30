import { redirect } from 'next/navigation';
import Link from 'next/link';
import { getCurrentUser } from '@/lib/auth';
import { readSheet } from '@/lib/sheets';
import { comprobantesParaMirar, cobranzasParaMirar } from '@/lib/xubioLectura';
import { HOJA_COMPROBANTES } from '@/lib/xubioCache';
import ActualizarXubio from '@/components/ActualizarXubio';
import MovimientosCobranza from '@/components/MovimientosCobranza';
import { HOJA_COBRANZAS_CACHE, type CobranzaCache } from '@/lib/xubioCache';
import {
  HOJA_RECORDATORIOS, COL_ACTIVO, COL_EMAIL, CONFIG_DATOS_PAGO, DATOS_PAGO_DEFAULT,
  ANTIGUEDAD_DEFAULT, ANTIGUEDAD_HASTA_DEFAULT, COL_ANTIGUEDAD, COL_ANTIGUEDAD_HASTA, type RecordatorioCobro, diasEntre } from '@/lib/recordatoriosCobro';
import { nombreClienteVisible } from '@/lib/clientes';
import { HOJA_COBROS, type CobroRegistrado } from '@/lib/cobros';
import { getCuentas, getCobranzas, getComprobantes, type CuentaXubio } from '@/lib/xubio';
import { facturasPorCliente, notasSinAplicar, notasYaAplicadas, type FacturaCliente, type NotaSuelta } from '@/lib/facturasCliente';
import { cuentasFaltantes } from '@/lib/cuentasCobro';
import { sugerirCombinaciones } from '@/lib/conciliacionCobro';
import { claveComprobante } from '@/lib/comprobantes';
import { leerAjustes } from '@/lib/ajusteFactura';
import { correccionesConNotas } from '@/lib/notasAplicadas';
import { estaImpaga } from '@/lib/conciliacionCobro';
import { leerNotas } from '@/lib/notaCredito';
import { fechaArgentinaHoy } from '@/lib/ocupacion';
import type { ClienteVenta } from '@/lib/types';
import Header from '@/components/Header';
import { ClientesRecordatorio, type ClienteFila } from '@/components/CobranzasConfig';
import RegistrarCobro from '@/components/RegistrarCobro';
import { leerEdiciones, indiceEdiciones, aplicarEdicion, imputacionesManuales } from '@/lib/cobranzasEdit';
import BandejaCobranzas from '@/components/BandejaCobranzas';
import { HOJA_BANDEJA, HOJA_ALIAS, type ItemBandeja, type AliasCobranza } from '@/lib/bandejaCobranzas';
import { comprometidasDeBandeja, DIAS_GRACIA_COMPROMISO } from '@/lib/comprometidas';
import { cobrosEsperando, esPendiente, resumenEspera } from '@/lib/cobrosDiferidos';
import FacturasViejas from '@/components/FacturasViejas';
import ResumenImpagas from '@/components/ResumenImpagas';
import { leerSaldadas, numerosSaldados, type FacturaSaldada } from '@/lib/facturasSaldadas';
import { leerRevisiones, ultimaRevisionPorCliente, DIAS_REVISION_VIEJA, type RevisionCliente } from '@/lib/revisionCliente';

export const dynamic = 'force-dynamic';

// Cuánto para atrás se mira. Es la misma ventana que el recordatorio: lo que se ve en
// pantalla tiene que ser lo mismo que se le reclama al cliente.
const DIAS_PAGINA = 365;

// Mismo criterio que el resto: sin acentos, sin mayúsculas y sin puntuación, porque
// "NAF S.R.L." y "NAF SRL" son el mismo cliente.
const normNombreCuenta = (x: any) => String(x || '')
  .toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');

const sumarDiasISO = (fecha: string, dias: number) => {
  const d = new Date(fecha + 'T12:00:00');
  d.setDate(d.getDate() + dias);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const fmtFechaHora = (iso: string) => {
  const [f, h] = String(iso || '').split('T');
  const [y, m, d] = (f || '').split('-');
  return d ? `${d}/${m} ${(h || '').slice(0, 5)}` : '—';
};

export default async function CobranzasPage({ searchParams }: { searchParams: { ver?: string } }) {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  if (user.rol !== 'admin') redirect('/panel');

  let clientes: ClienteVenta[] = [], enviados: RecordatorioCobro[] = [], configRows: { clave: string; valor: any }[] = [];
  let cobros: CobroRegistrado[] = [];
  let bandeja: ItemBandeja[] = [];
  let aliasRows: AliasCobranza[] = [];
  let saldadas: FacturaSaldada[] = [];
  let revisiones: RevisionCliente[] = [];
  let cacheXubio: { actualizado?: string }[] = [];
  let cobranzasCache: CobranzaCache[] = [];
  let edicionesRaw: Awaited<ReturnType<typeof leerEdiciones>> = [];
  let ajustesRaw: Awaited<ReturnType<typeof leerAjustes>> = [];
  // Las notas de crédito emitidas desde la app. Bajan lo que hay que cobrar de la factura
  // que acreditan, y salen de la hoja de la app y no de Xubio porque la NC de hoy no está
  // en la foto de Xubio hasta mañana.
  let notasParaDeuda: Awaited<ReturnType<typeof leerNotas>> = [];
  // Xubio arranca junto con las planillas, no después. Son las dos consultas más lentas de
  // la página y ninguna depende de la otra: esperarlas en serie hacía que entrar a
  // Cobranzas tardara la suma de las dos. Se lanzan acá y se esperan más abajo.
  const hoyF = fechaArgentinaHoy();
  const desdeF = sumarDiasISO(hoyF, -DIAS_PAGINA);
  // De la caché local, no de Xubio: ver lib/xubioLectura.ts. Las cuentas donde imputar sí
  // se le piden a Xubio —son pocas y tienen que ser las de ahora—, pero el año de
  // comprobantes y cobranzas sale de la hoja que llena el cron.
  const pedidoXubio = Promise.all([
    comprobantesParaMirar(desdeF, hoyF),
    cobranzasParaMirar(desdeF, hoyF),
  ]).catch(() => [[], []] as [any[], any[]]);

  try {
    [clientes, enviados, configRows, cobros, bandeja, aliasRows, saldadas, revisiones, cacheXubio, cobranzasCache, edicionesRaw, ajustesRaw, notasParaDeuda] = await Promise.all([
      readSheet<ClienteVenta>('Clientes').catch(() => []),
      readSheet<RecordatorioCobro>(HOJA_RECORDATORIOS).catch(() => []),
      readSheet<{ clave: string; valor: any }>('Configuracion').catch(() => []),
      readSheet<CobroRegistrado>(HOJA_COBROS).catch(() => []),
      // La hoja no existe hasta la primera importación del resumen bancario.
      readSheet<ItemBandeja>(HOJA_BANDEJA).catch(() => []),
      readSheet<AliasCobranza>(HOJA_ALIAS).catch(() => []),
      // La hoja no existe hasta que se marca la primera factura a mano.
      leerSaldadas(),
      // La hoja no existe hasta la primera revisión registrada.
      leerRevisiones(),
      // Solo para saber de cuándo son los datos de Xubio que se están mostrando.
      readSheet<{ actualizado?: string }>(HOJA_COMPROBANTES).catch(() => []),
      // Las cobranzas tal como están en Xubio, para el movimiento del mes.
      readSheet<CobranzaCache>(HOJA_COBRANZAS_CACHE).catch(() => []),
      leerEdiciones(),
      // Las facturas corregidas después de emitidas: ahí lo que hay que cobrar no es lo que
      // dice el comprobante. La hoja no existe hasta la primera corrección.
      leerAjustes(),
      leerNotas(),
    ]);
  } catch {}

  // Lo pendiente de imputar, de lo más nuevo a lo más viejo.
  // Las facturas que estos avisos ya cubren. Misma función que usan los recordatorios, así
  // que lo que la pantalla dice que no se reclama es exactamente lo que no se reclama.
  const comprometidas = comprometidasDeBandeja(bandeja, hoyF, claveComprobante);
  // Los cobros registrados en la app que todavía no llegaron a Xubio. La factura ya figura
  // cobrada; lo que falta es el comprobante del otro lado, y eso tiene que verse: un
  // pendiente que nadie mira es plata cobrada que no llega a la contabilidad.
  const esperandoXubio = resumenEspera(cobrosEsperando(cobros as any, hoyF));

  const itemsBandeja = bandeja
    .filter((i) => String(i.estado || '').trim() === 'pendiente')
    .map((i) => ({
      id_item: String(i.id_item),
      // Para poder identificar la fila aunque el id_item se repita (ver el PATCH de
      // /api/cobranzas/bandeja). El hash lleva el importe, así que no choca entre filas.
      hash: String((i as any).hash || ''),
      fecha: String(i.fecha || '').split('T')[0],
      importe: Number(i.importe) || 0,
      descripcion: String(i.descripcion || ''),
      id_control: String(i.id_control || '').trim(),
      cliente: String(i.cliente || ''),
      nota: String(i.nota || ''),
      // Las facturas que el propio aviso dice estar pagando. Las saca la IA del mail o del
      // PDF adjunto y quedan guardadas, pero no se estaban usando para nada: la pantalla
      // las recalculaba por importe, que es adivinar algo que el aviso ya dijo.
      comprobantes: String(i.comprobantes || ''),
      origen: String(i.origen || 'banco'),
      // El aviso como llegó, para poder leerlo cuando la IA no sacó lo que hacía falta.
      texto_mail: String((i as any).texto_mail || ''),
      adjuntos: String((i as any).adjuntos || ''),
    }))
    .sort((a, b) => b.fecha.localeCompare(a.fecha) || b.importe - a.importe);

  // Los alias que la app fue aprendiendo. Se muestran para poder borrar uno aprendido mal:
  // no falla de forma ruidosa, acierta siempre con la respuesta equivocada.
  // Las facturas de TODOS los clientes, en una sola consulta, y la sugerencia ya resuelta
  // para cada movimiento. Antes cada fila pedía las suyas al abrirse: con diez movimientos
  // para imputar eran diez consultas a Xubio de varios segundos cada una, justo cuando la
  // persona está esperando para decidir.
  const edicionesCobranzas = indiceEdiciones(edicionesRaw);
  const saldadasSet = numerosSaldados(saldadas);
  // Las imputaciones hechas a mano sobre los cobros de Xubio: qué factura paga cada uno.
  // Mandan sobre el reparto automático — ver lib/cobranzasEdit.ts.
  const imputadas = imputacionesManuales(edicionesRaw, claveComprobante);

  // ── Qué factura paga cada cobranza de Xubio ─────────────────────────────────────────
  //
  // Hay DOS lugares donde eso puede estar dicho, y la pantalla miraba uno solo:
  //
  //   · la imputación a mano, que se guarda en XubioCobranzasEdit;
  //   · el cobro registrado DESDE la app —desde la bandeja, desde "Registrar cobro" o por el
  //     registro automático—, que guarda sus comprobantes en CobrosRegistrados junto con el
  //     transaccionid que devolvió Xubio.
  //
  // Mirando solo el primero, todos los cobros que la app registró ella misma aparecían como
  // "sin imputar" aunque se hubiera elegido la factura al cargarlos. Y es el peor lugar para
  // equivocarse: invita a imputar de nuevo algo que ya estaba imputado.
  //
  // El transaccionid es el mismo número de los dos lados, así que une una cosa con la otra sin
  // adivinar nada.
  const comprobantesDeCobros = new Map<string, string[]>();
  for (const c of cobros) {
    if (String(c.estado) === 'anulado') continue;
    const tid = String(c.transaccionid || '').trim();
    const nums = String(c.comprobantes || '').split(',').map((x) => x.trim()).filter(Boolean);
    if (!tid || !nums.length) continue;
    comprobantesDeCobros.set(tid, nums);
  }

  // Qué sección pesada se pidió ver. Plegar con <details> esconde pero NO ahorra: el
  // servidor arma el contenido igual y lo manda. Lo que hace lenta esta página es
  // justamente eso —el detalle de facturas de un año, serializado y transferido—, así que
  // las secciones que no son el trabajo del día no se arman hasta que se piden.
  const ver = String(searchParams?.ver || '');

  // Cuándo se trajo lo último de Xubio. Mostrarlo importa: la pantalla lee una foto local,
  // y una foto sin fecha a la vista se lee como si fuera el estado de ahora.
  const actualizadoXubio = (() => {
    const iso = cacheXubio
      .map((f) => String(f.actualizado || ''))
      .filter(Boolean)
      .sort()
      .pop();
    if (!iso) return '';
    const [f, h] = iso.split('T');
    const [y, m, d] = (f || '').split('-');
    return d ? `${d}/${m} ${(h || '').slice(0, 5)}` : '';
  })();

  // La última revisión de cada cliente, para la columna "Revisado" del resumen.
  const revisionesUI = Object.fromEntries(
    Object.entries(ultimaRevisionPorCliente(revisiones)).map(([id, r]) => [id, {
      id_control: String(r.id_control), fecha: String(r.fecha), usuario: String(r.usuario || ''),
      facturas_abiertas: Number(r.facturas_abiertas) || 0, monto_abierto: Number(r.monto_abierto) || 0,
    }]),
  );

  // Solo se traen las facturas de los clientes con el recordatorio prendido.
  //
  // Antes se armaba el detalle de TODOS los clientes de un año entero y se mandaba al
  // navegador tres veces —lo necesitan la bandeja, el resumen de impagas y la limpieza de
  // facturas viejas—, y eso es lo que hacía que la página tardara una eternidad: el peso no
  // estaba en calcularlo sino en transferirlo.
  //
  // No se pierde nada: si entra un cobro de un cliente sin recordatorio, al abrir esa fila
  // de la bandeja sus facturas se piden en el momento, que es como funcionaba antes de
  // precargarlas.
  const conRecordatorio = new Set(
    clientes
      .filter((c) => String((c as any)[COL_ACTIVO] || '').trim().toUpperCase() === 'SI')
      .map((c) => String(c.id_control)),
  );

  let facturasCliente: Record<string, FacturaCliente[]> = {};
  // Separado del anterior a propósito: uno es lo poco que la bandeja necesita siempre, el
  // otro es el detalle completo que solo se arma cuando se abre el resumen.
  const impagasCliente: Record<string, FacturaCliente[]> = {};
  // Las notas de crédito vivas en Xubio que no le bajan ninguna factura a nadie. No
  // cambian ningún número de esta pantalla: se muestran al lado de la deuda, porque hasta
  // ahora no restaban Y no se veían, que es lo que hacía que el total no se pudiera
  // explicar. Ver notasSinAplicar() en lib/facturasCliente.ts.
  let notasSueltas: Record<string, NotaSuelta[]> = {};
  let cuentasXubio: CuentaXubio[] = [];
  let errorCuentas: string | null = null;
  let compsXubio: any[] = [];
  // Cuánto debe cada cliente y desde cuándo. Sale de las MISMAS facturas que ya se arman
  // acá abajo para la bandeja — no se consulta nada de más— y va a la tabla de
  // recordatorios: un cliente al que hace tres semanas no se le reclama y debe dos
  // millones tiene que poder verse sin abrir nada.
  const deudaPorCliente: Record<string, { monto: number; cantidad: number; masVieja: string }> = {};
  let cortesPorCliente: Record<string, { numero: string; fecha: string; importe: number; restaba: number }> = {};
  try {
    const [comps, cobs] = await pedidoXubio;
    compsXubio = comps;
    // Dónde se cortó el reparto de cada cliente. Es la explicación del caso más
    // desconcertante de esta pantalla —un cliente que aparece debiendo el año entero porque
    // su cobro no alcanzó a cubrir entera la factura más vieja— y hasta ahora el cálculo lo
    // sabía y no lo decía.
    const cortesReparto = new Map<string, { numero: string; fecha: string; importe: number; restaba: number }>();
    // Ajustes a mano y TODAS las notas de crédito, digan o no de qué factura son.
    const ajustes = correccionesConNotas({
      clientes, comps, cobranzas: cobs, saldadas, ajustes: ajustesRaw,
      notas: notasParaDeuda, ediciones: edicionesRaw, cobrosApp: cobros, hoy: hoyF,
    });
    const todas = facturasPorCliente(comps, cobros, clientes, saldadasSet, cobs, imputadas, ajustes, { cortes: cortesReparto });
    // Las mismas correcciones que ya se usaron para restar deciden qué cuenta como
    // aplicada: lo que resta y lo que queda suelto tienen que salir de la misma fuente, o
    // una nota podría figurar en los dos lados o en ninguno.
    notasSueltas = notasSinAplicar(comps, clientes, notasParaDeuda, notasYaAplicadas(ajustes));
    cortesPorCliente = Object.fromEntries(cortesReparto);
    for (const [id, fs] of Object.entries(todas)) {
      // Impaga = ni imputada desde la app, ni cubierta por los cobros de Xubio, ni dada por
      // saldada a mano. Es el mismo criterio con el que se decide qué reclamar, así que el
      // número de la tabla y el del mail no se pueden contradecir.
      // Una factura que las notas dejaron en cero no se debe ni se cuenta.
      const impagas = fs.filter((f) => estaImpaga(f) && Math.round(f.importe) > 0);
      if (!impagas.length) continue;
      deudaPorCliente[String(id)] = {
        monto: impagas.reduce((a, f) => a + (Number(f.importe) || 0), 0),
        cantidad: impagas.length,
        masVieja: impagas.map((f) => f.fecha).sort()[0] || '',
      };
    }
    // Para la bandeja alcanza con los clientes que TIENEN algo pendiente de imputar, que
    // son un puñado: es lo único que se mira al abrir la pantalla. El resumen de impagas,
    // que sí necesita a todos, se arma aparte y solo cuando se lo pide.
    const deLaBandeja = new Set(itemsBandeja.map((i) => String(i.id_control)).filter(Boolean));
    for (const id of deLaBandeja) if (todas[id]) facturasCliente[id] = todas[id];
    // Todos los clientes, no solo los que tienen el recordatorio prendido. Filtrarlos
    // escondía deuda real: un cliente sin recordatorio debe igual, y mirando esta tabla no
    // había forma de saber que faltaba gente. Los que no reciben recordatorio quedan
    // marcados en la tabla, que es la información útil —esa plata no se reclama sola— sin
    // dejarlos afuera.
    if (ver === 'impagas') {
      // Solo las impagas, no todas las facturas del año. Ahora que van TODOS los clientes y
      // no solo los que tienen recordatorio, mandar el detalle completo multiplica por diez
      // lo que se serializa y se transfiere — que es exactamente lo que hacía lenta esta
      // pantalla. El resumen no muestra otra cosa, así que no se pierde nada.
      for (const id of Object.keys(todas)) {
        const abiertas = todas[id].filter((f) => estaImpaga(f) && Math.round(f.importe) > 0);
        if (abiertas.length) impagasCliente[id] = abiertas;
      }
    }
    cuentasXubio = (await getCuentas(cobs)).cuentas;
    if (!cuentasXubio.length) errorCuentas = 'Xubio no devolvió ninguna cuenta donde imputar el cobro.';
  } catch (e: any) {
    // Si Xubio no responde, la bandeja sigue funcionando: cada fila pide sus facturas al
    // abrirse, que es como funcionaba antes.
    errorCuentas = e?.message || 'No se pudo conectar con Xubio.';
  }

  // ── Qué facturas nombra cada aviso, con nombre y link ──────────────────────────────
  //
  // Decía "12 factura(s)" y nada más: no había forma de saber cuáles eran ni de abrirlas.
  // Se agrupan por aviso, las notas de crédito se cuentan aparte (no son facturas) y la que
  // ya está cobrada se dice, porque entonces lo que sobra es el aviso.
  const avisosConFacturas = (() => {
    const porClave = new Map<string, { tipo: number; id: number }>();
    for (const c of compsXubio) {
      const k = claveComprobante(c?.numeroDocumento);
      if (k) porClave.set(`${Number(c?.tipo)}|${k}`, { tipo: Number(c?.tipo), id: Number(c?.transaccionid) || 0 });
    }
    const clavesNotas = new Set(notasParaDeuda.map((n) => claveComprobante(n.numero_nc)));
    const cobradas = new Set<string>(saldadasSet);
    for (const c of cobros) {
      if (String(c.estado) === 'anulado') continue;
      for (const n of String(c.comprobantes || '').split(',')) { const k = claveComprobante(n); if (k) cobradas.add(k); }
    }
    return itemsBandeja.map((i) => {
      const nums = i.comprobantes.split(/[,;]+/).map((x) => x.trim()).filter(Boolean).map((numero) => {
        const k = claveComprobante(numero);
        const factura = porClave.get(`1|${k}`);
        const nota = factura ? undefined : porClave.get(`3|${k}`);
        return {
          numero, corto: String(numero).split('-').pop()!.replace(/^0+/, ''),
          esNota: !factura && (!!nota || clavesNotas.has(k)),
          id: (factura || nota)?.id || 0, cobrada: !!factura && cobradas.has(k),
        };
      });
      return { id_item: i.id_item, cliente: i.cliente, importe: i.importe, facturas: nums.filter((n) => !n.esNota), notas: nums.filter((n) => n.esNota) };
    }).filter((a) => a.facturas.length);
  })();

  // Qué queda elegido al abrir la fila. Lo que DICE el aviso gana sobre lo que se deduce
  // del importe: si la orden de pago nombra las facturas, eso no es una hipótesis.
  const sugeridasPorItem: Record<string, string[]> = {};
  for (const item of itemsBandeja) {
    if (!item.id_control) continue;
    const facturas = facturasCliente[item.id_control];
    if (!facturas?.length) continue;

    // Se cruzan contra las facturas reales del cliente para quedarse con el número tal
    // como está en Xubio, y para no elegir una que no existe si la IA leyó mal un dígito.
    const declaradas = item.comprobantes
      .split(/[,;]+/).map((x) => claveComprobante(x)).filter(Boolean);
    if (declaradas.length) {
      const encontradas = facturas
        .filter((f) => declaradas.includes(claveComprobante(f.numero)))
        .map((f) => f.numero);
      if (encontradas.length === declaradas.length) {
        sugeridasPorItem[item.id_item] = encontradas;
        continue;
      }
    }

    const mejor = sugerirCombinaciones(facturas, item.importe)[0];
    if (mejor) sugeridasPorItem[item.id_item] = mejor.numeros;
  }

  const aliasAprendidos = aliasRows
    .filter((a) => String(a.alias || '').trim().length >= 3)
    .map((a) => ({ alias: String(a.alias).trim(), cliente: String(a.cliente || ''), fecha: String(a.fecha_aprendido || '') }))
    .sort((a, b) => b.fecha.localeCompare(a.fecha));

  // El último recordatorio que SALIÓ. Los omitidos no cuentan: justamente la pregunta que
  // esto contesta es "¿hace cuánto que no le reclamamos?", y una fila que dice que NO se le
  // reclamó sería la respuesta contraria.
  const ultimoEnvio = new Map<string, string>();
  for (const r of enviados) {
    if (String(r.estado || '') !== 'enviado') continue;
    const id = String(r.id_control || '').trim();
    const f = String(r.fecha_envio || '');
    if (!id || !f) continue;
    if (!ultimoEnvio.has(id) || f > ultimoEnvio.get(id)!) ultimoEnvio.set(id, f);
  }

  // Dónde entró la plata de cada cliente la última vez.
  //
  // Un cliente paga casi siempre a la misma cuenta. Tener que elegirla de nuevo en cada
  // cobro es una decisión que ya está tomada, y es justo el campo donde equivocarse manda la
  // plata a la cuenta que no es. Sale de las cobranzas que ya están en Xubio (la copia
  // local), que es el registro de lo que realmente pasó.
  const ultimaCuentaPorCliente: Record<string, string> = {};
  {
    const clavePorNombre = new Map<string, string>();
    for (const c of clientes) {
      const k = normNombreCuenta(c.nombre_xubio);
      if (k) clavePorNombre.set(k, String(c.id_control));
    }
    const masReciente: Record<string, string> = {};
    for (const cob of cobranzasCache) {
      const cuenta = String(cob.cuenta || '').trim();
      if (!cuenta) continue;
      const id = clavePorNombre.get(normNombreCuenta(String(cob.cliente || '')));
      if (!id) continue;
      const f = String(cob.fecha || '').slice(0, 10);
      if (!masReciente[id] || f > masReciente[id]) {
        masReciente[id] = f;
        // Una cobranza puede tener dos instrumentos (parte efectivo, parte transferencia) y
        // entonces `cuenta` trae los dos nombres. Se usa el primero: es el que más pesó.
        ultimaCuentaPorCliente[id] = cuenta.split(/\s*[+,]\s*/)[0].trim();
      }
    }
  }

  // La cuenta fija de la ficha gana sobre la última usada.
  const cuentaFijaPorCliente: Record<string, string> = {};
  for (const c of clientes) {
    const fija = String(c.cuenta_cobro || '').trim();
    if (!fija) continue;
    cuentaFijaPorCliente[String(c.id_control)] = fija;
    ultimaCuentaPorCliente[String(c.id_control)] = fija;
  }

  // ── Los dados de baja que todavía deben ─────────────────────────────────────────
  //
  // Un cliente inactivo se sacaba de esta lista. Parece razonable —ya no se le vende— pero
  // la deuda no se da de baja con el cliente: seguía apareciendo en "Facturas impagas por
  // cliente" marcada "sin recordatorio", y al ir a prendérselo no estaba. Dos pantallas
  // diciendo cosas distintas sobre el mismo cliente, sin forma de saber cuál tenía razón.
  //
  // Entran los que deben algo. Los dados de baja sin deuda no: esos sí terminaron.
  const debeAlgo = (id: string) => (deudaPorCliente[String(id)]?.cantidad ?? 0) > 0;
  const filas: ClienteFila[] = clientes
    .filter((c) => String(c.activo || '').toUpperCase() !== 'NO' || debeAlgo(c.id_control))
    .map((c) => ({
      id_control: c.id_control,
      nombre: nombreClienteVisible(c),
      activo: String((c as any)[COL_ACTIVO] || '').trim().toUpperCase() === 'SI',
      email: String((c as any)[COL_EMAIL] || ''),
      emailGeneral: String(c.email || ''),
      antiguedad: Number((c as any)[COL_ANTIGUEDAD]) > 0 ? Number((c as any)[COL_ANTIGUEDAD]) : ANTIGUEDAD_DEFAULT,
      antiguedadHasta: Number((c as any)[COL_ANTIGUEDAD_HASTA]) > 0 ? Number((c as any)[COL_ANTIGUEDAD_HASTA]) : ANTIGUEDAD_HASTA_DEFAULT,
      diasSinReclamo: (() => {
        const f = ultimoEnvio.get(String(c.id_control).trim());
        // null = nunca se le mandó uno. No es lo mismo que "hace mucho": es que el
        // recordatorio nunca funcionó para ese cliente, y eso es lo que hay que mirar.
        return f ? diasEntre(f.slice(0, 10), hoyF) : null;
      })(),
      deuda: deudaPorCliente[String(c.id_control)]?.monto ?? null,
      deudaFacturas: deudaPorCliente[String(c.id_control)]?.cantidad ?? 0,
      deudaDesde: deudaPorCliente[String(c.id_control)]?.masVieja ?? '',
    }))
    // Los prendidos primero: son los que se miran.
    .sort((a, b) => (a.activo === b.activo ? a.nombre.localeCompare(b.nombre) : a.activo ? -1 : 1));

  const datosPagoFila = configRows.find((r) => String(r.clave).trim() === CONFIG_DATOS_PAGO);
  const datosPago = String(datosPagoFila?.valor || '').trim() || DATOS_PAGO_DEFAULT;

  // Solo la última semana. El historial completo vive en la planilla; acá lo único que se
  // mira es si la corrida del lunes salió bien, y para eso 25 filas viejas son ruido.
  const desdeHistorial = sumarDiasISO(hoyF, -7);
  const historial = [...enviados]
    .filter((r) => String(r.fecha_envio || '').slice(0, 10) >= desdeHistorial)
    .sort((a, b) => String(b.fecha_envio || '').localeCompare(String(a.fecha_envio || '')));
  // Cuántas facturas de cada cliente están dadas por saldadas a mano. Es la respuesta a
  // "ya las marqué y me siguen apareciendo": si acá dice 0, la marca nunca se guardó; si
  // dice 88, las que quedan en la lista son otras. Sin este número las dos situaciones se
  // ven igual —una lista larga— y no hay forma de saber cuál es.
  //
  // Se cuenta por id_control y también por nombre: `marcarSaldadas` acepta el id como
  // opcional, así que las marcadas desde pantallas que no lo mandaban quedaron sin él.
  const saldadasPorCliente: Record<string, { cantidad: number; monto: number }> = {};
  {
    const porNombre = new Map(clientes.map((c) => [nombreClienteVisible(c).trim().toLowerCase(), String(c.id_control)]));
    for (const f of saldadas) {
      if (String(f.estado) === 'revertida') continue;
      const id = String(f.id_control || '').trim() || porNombre.get(String(f.cliente || '').trim().toLowerCase()) || '';
      if (!id) continue;
      const acc = saldadasPorCliente[id] ||= { cantidad: 0, monto: 0 };
      acc.cantidad += 1;
      acc.monto += Number(f.importe) || 0;
    }
  }

  const prendidos = filas.filter((f) => f.activo).length;

  // ── El color dice qué hace cada cosa ────────────────────────────────────────────────
  //
  // Todo era una pila de tarjetas blancas idénticas, y las tres cosas que se hacen acá no
  // son la misma: imputar lo que entró es el trabajo del día, cargar a mano toca la
  // contabilidad, y los informes solo se miran. Con todo del mismo color hay que leer cada
  // título para saber dónde estás parado.
  //
  // Verde = lo que hay que hacer hoy. Azul = mueve plata en Xubio. Ámbar = cambia la app
  // pero NO toca Xubio. Gris = solo se mira.
  // ── El tamaño dice cuántas veces por semana se usa cada cosa ────────────────────
  //
  // El color ya decía qué hace cada cosa, pero todos los títulos pesaban igual: la bandeja
  // —que se abre todos los días— se veía igual que la lista de clientes con recordatorio,
  // que se toca cuando entra un cliente nuevo. Una pantalla donde todo grita no prioriza
  // nada, y lo que se usa todos los días queda a la misma distancia que lo que se toca una
  // vez por mes.
  //
  // Tres niveles, por frecuencia de uso real:
  //   1 · Todos los días → bandeja e impagas. Título grande, borde grueso, color fuerte.
  //   2 · Cuando hace falta → cargar a mano, saldar, reclamar. Plegados, con su color.
  //   3 · De vez en cuando → informes y configuración. Gris, chico, sin barra de color.
  //
  // Por eso "Facturas impagas por cliente" subió al nivel 1 y salió de Informes: dejó de
  // ser una tabla para mirar cuando se le agregaron los tildes para dar por cobradas y el
  // ✎ para corregir importes. Es la cuenta corriente, se trabaja ahí.
  const tituloZona = (peso: 1 | 2 | 3): React.CSSProperties => ({
    margin: peso === 1 ? '8px 0 10px' : '26px 0 8px',
    fontSize: peso === 1 ? '13px' : peso === 3 ? '11px' : '12px',
    fontWeight: peso === 1 ? 800 : 700,
    textTransform: 'uppercase', letterSpacing: '0.7px',
    color: peso === 1 ? '#374151' : '#9ca3af',
  });
  const tarjeta = (color: string, grosor = 4): React.CSSProperties => ({
    background: 'white', border: '1px solid #e5e7eb', borderLeft: `${grosor}px solid ${color}`,
    borderRadius: '10px', padding: grosor >= 5 ? '15px 17px' : '13px 15px', marginBottom: '12px',
  });
  const encabezado = (color: string, tam = 14): React.CSSProperties => ({
    margin: 0, fontSize: `${tam}px`, fontWeight: tam >= 14 ? 800 : 700, color,
    cursor: 'pointer', listStyle: 'revert',
  });
  const bajada: React.CSSProperties = { margin: '3px 0 0', fontSize: '12px', color: '#6b7280', lineHeight: 1.5 };

  return (
    <>
      <Header user={user} current="cobranzas" />
      <div className="container">
        <h1 className="page-title">Cobranzas</h1>
        <p className="page-subtitle">
          Registrar cobros en Xubio · recordatorios semanales a los clientes elegidos (salen los lunes a la mañana)
          con todo lo que les figura impago
        </p>

        <ActualizarXubio actualizado={actualizadoXubio} />

        {/* ══ 1. LO QUE HAY QUE HACER ══ */}
        <p style={tituloZona(1)}>Todos los días</p>
        <div style={tarjeta('#166534', 5)}>
          <p style={{ margin: 0, fontSize: '17px', fontWeight: 800, color: '#166534' }}>Bandeja — cobros por imputar</p>
          <p style={bajada}>Nada se registra en Xubio hasta que lo confirmás.</p>
          {/* ── Lo que esta bandeja está silenciando ────────────────────────────────────
              Mientras un aviso espera acá, sus facturas no salen en el reclamo del lunes.
              Es lo correcto —el cliente ya contestó— pero deja a la bandeja decidiendo algo
              que no se ve desde ninguna otra pantalla. Dicho acá, la fila deja de ser "una
              cosa pendiente" y pasa a ser "la razón por la que no le estamos reclamando a
              este cliente", que es lo que hace que alguien la cierre. */}
          {/* ── Cheques y efectivo: cobrado, pero falta otra cosa ──────────────────────
              Un cheque en la mano y la plata en efectivo ya son cobros: esas facturas no
              vuelven al reclamo aunque pase la fecha prometida. Pero cada uno deja algo
              abierto que no es el cobro, y que antes no existía en ninguna pantalla:
              depositar el cheque, y decir a qué caja entró el efectivo.

              Lo segundo es el caso de La Esperanza: paga en persona a la caja de alguno de
              los socios. La factura está cobrada; lo que no se sabe es dónde quedó la
              plata, y ese es un problema propio que merece su propio renglón. */}
          {esperandoXubio.cantidad > 0 && (
            <p style={{ margin: '8px 0 0', fontSize: '11.5px', color: esperandoXubio.demorados || esperandoXubio.conError ? '#991b1b' : '#374151', background: esperandoXubio.demorados || esperandoXubio.conError ? '#fef2f2' : '#f9fafb', border: `1px solid ${esperandoXubio.demorados || esperandoXubio.conError ? '#fecaca' : '#e5e7eb'}`, borderRadius: '6px', padding: '7px 10px', lineHeight: 1.55 }}>
              <strong>{esperandoXubio.cantidad} cobro(s)</strong> por ${Math.round(esperandoXubio.monto).toLocaleString('es-AR')} están registrados acá y todavía no en Xubio.
              {' '}Las facturas ya figuran cobradas; el comprobante sale en la tanda de la noche.
              {esperandoXubio.demorados > 0 && (
                <> <strong>{esperandoXubio.demorados} lleva(n) más de un día esperando</strong>, así que o el envío no corrió o Xubio los rechaza.</>
              )}
              {esperandoXubio.conError > 0 && (
                <> {esperandoXubio.conError} tiene(n) un error guardado de Xubio.</>
              )}
            </p>
          )}
          {comprometidas.aDepositar.length > 0 && (
            <p style={{ margin: '8px 0 0', fontSize: '11.5px', color: '#3730a3', background: '#eef2ff', border: '1px solid #c7d2fe', borderRadius: '6px', padding: '7px 10px', lineHeight: 1.55 }}>
              <strong>{comprometidas.aDepositar.length} cheque(s) sin depositar</strong> — {comprometidas.aDepositar.map((c) => c.cliente).join(', ')}.
              {' '}Esas facturas ya están cobradas y no se reclaman. Lo que falta es llevarlos al banco.
            </p>
          )}
          {comprometidas.sinDestino.length > 0 && (
            <p style={{ margin: '8px 0 0', fontSize: '11.5px', color: '#92400e', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '6px', padding: '7px 10px', lineHeight: 1.55 }}>
              <strong>{comprometidas.sinDestino.length} cobro(s) en efectivo sin imputar</strong> — {comprometidas.sinDestino.map((c) => `${c.cliente} ($${Math.round(c.importe).toLocaleString('es-AR')})`).join(', ')}.
              {' '}El cliente pagó y la factura no se reclama, pero <strong>no está dicho a qué caja entró esa plata</strong>. Abrí el aviso en la bandeja y poné la cuenta.
            </p>
          )}
          {comprometidas.sinImputar.length > 0 && (
            <p style={{ margin: '8px 0 0', fontSize: '11.5px', color: '#1e3a8a', background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '6px', padding: '7px 10px', lineHeight: 1.55 }}>
              Los clientes avisaron que pagan estas facturas, así que no se les reclaman. Falta <strong>confirmar el cobro acá abajo</strong>:
              {avisosConFacturas.map((a) => (
                <span key={a.id_item} style={{ display: 'block', marginTop: '4px' }}>
                  <a href={`#${a.id_item}`} style={{ color: '#1e3a8a', fontWeight: 700 }}>{a.cliente || 'Sin reconocer'} · ${Math.round(a.importe).toLocaleString('es-AR')}</a>
                  {' '}— {a.facturas.length === 1 ? 'factura' : `${a.facturas.length} facturas`}:{' '}
                  {a.facturas.map((f, i) => (
                    <span key={f.numero}>
                      {i > 0 && ', '}
                      {f.id ? <Link href={`/facturacion/comprobante/${f.id}`} prefetch={false} style={{ color: '#2563eb' }}>{f.corto}</Link> : f.corto}
                      {f.cobrada && ' (ya cobrada)'}
                    </span>
                  ))}
                  {a.notas.length > 0 && <> · descuenta NC {a.notas.map((n) => n.corto).join(', ')}</>}
                  {a.facturas.every((f) => f.cobrada) && <strong style={{ color: '#92400e' }}> · ya está todo cobrado: este aviso se puede descartar</strong>}
                </span>
              ))}
              {comprometidas.vencidas.length > 0 && (
                <><span style={{ color: '#991b1b', fontWeight: 700 }}>
                  {comprometidas.vencidas.length} ya pasaron {DIAS_GRACIA_COMPROMISO} días de la fecha prometida y volvieron al reclamo.
                </span></>
              )}
            </p>
          )}
          <div style={{ marginTop: '10px' }}>
            <BandejaCobranzas
              items={itemsBandeja}
              clientes={filas.map((f) => ({
                id_control: f.id_control,
                nombre: f.nombre,
                retencionPct: Number(clientes.find((c) => String(c.id_control) === String(f.id_control))?.retencion_ganancias_pct) || 0,
              }))}
              cuentas={cuentasXubio.map((c) => ({ id: c.id, nombre: c.nombre }))}
              cuentasFaltantes={cuentasFaltantes(cuentasXubio)}
              aliases={aliasAprendidos}
              facturasPorCliente={facturasCliente}
              ultimaCuentaPorCliente={ultimaCuentaPorCliente}
              cuentaFijaPorCliente={cuentaFijaPorCliente}
              sugeridas={sugeridasPorItem}
            />
          </div>
        </div>

        {/* ══ QUIÉN DEBE QUÉ ══ */}
        {ver !== 'impagas' ? (
          <div style={{ ...tarjeta('#4338ca', 5), display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
            <div>
              <p style={{ margin: 0, fontSize: '16px', fontWeight: 800, color: '#3730a3' }}>Facturas impagas por cliente</p>
              <p style={bajada}>Quién debe qué, desde cuándo y hace cuánto que no se revisa.</p>
            </div>
            <Link href="/cobranzas?ver=impagas" className="btn secondary" style={{ fontSize: '13px', whiteSpace: 'nowrap' }}>Ver →</Link>
          </div>
        ) : (
        <div style={tarjeta('#4338ca', 5)}>
          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
            <p style={{ margin: 0, fontSize: '16px', fontWeight: 800, color: '#3730a3' }}>Facturas impagas por cliente</p>
            <Link href="/cobranzas" style={{ fontSize: '12px', color: '#2563eb' }}>Ocultar</Link>
          </div>
          <p className="card-sub">
            Todo lo facturado en los últimos {DIAS_PAGINA} días que <strong>nosotros</strong> no dimos por cobrado:
            ni imputado desde la app, ni imputado a mano, ni dado por saldado. Los cobros de Xubio ya no cuentan acá.
            Están <strong>todos los clientes</strong>, incluidos los dados de baja que todavía deben: esa deuda existe
            igual y no se reclama sola.
          </p>
          {/* De dónde sale esta cuenta. No es un detalle: el 16-dic-2026 dos facturas de Mamina
              nunca se anotaron en la planilla y el saldo del cliente estuvo bien igual, porque
              se arma con Xubio. Si alguien supone que sale de las ventas de la app, va a
              desconfiar del número correcto. El botón de cada cliente compara los dos lados. */}
          <p className="card-sub" style={{ marginTop: '4px' }}>
            <strong>La cuenta se arma con los comprobantes de Xubio</strong>, no con las ventas cargadas en la app:
            ahí es donde las facturas existen de verdad, frente a ARCA y frente al cliente. Abriendo un cliente podés
            comparar las dos cosas y ver si quedó algo entregado sin facturar.
          </p>
          <div style={{ marginTop: '10px' }}>
            <ResumenImpagas
              clientes={clientes
                .map((c) => ({
                  id_control: String(c.id_control), nombre: nombreClienteVisible(c),
                  // Dado de baja. Se pasa para que la tabla pueda decir el motivo real por
                  // el que no se le reclama, que no es el mismo que "tiene el aviso apagado".
                  inactivo: String(c.activo || '').toUpperCase() === 'NO',
                }))
                .sort((a, b) => a.nombre.localeCompare(b.nombre))}
              facturasPorCliente={impagasCliente}
              notasSueltas={notasSueltas}
              conRecordatorio={[...conRecordatorio]}
              revisiones={revisionesUI}
              diasRevisionVieja={DIAS_REVISION_VIEJA}
              cortes={cortesPorCliente}
              saldadasPorCliente={saldadasPorCliente}
            />
          </div>
        </div>
        )}

        {/* ══ 2. CARGAR A MANO ══
            Los dos caminos, visibles a la vez. Antes estaban uno adentro del otro adentro
            de un tercero: tres clicks para llegar a cualquiera de los dos, y ninguno se veía
            hasta abrir el primero. Son dos cosas distintas y la diferencia importa —uno
            mueve plata en Xubio y el otro no— así que van en paralelo y con colores
            distintos, no en una lista anidada. */}
        <p style={tituloZona(2)}>Cuando hace falta</p>
        {/* Uno abajo del otro y no en dos columnas: adentro hay tablas anchas —la de
            clientes con recordatorio tiene siete columnas— y en media pantalla quedan
            ilegibles. El ancho acá vale más que la compacidad. */}
        <div style={{ marginBottom: '12px' }}>

        <details style={tarjeta('#1d4ed8')}>
          <summary style={encabezado('#1d4ed8')}>Registrar un cobro</summary>
          <p style={{ ...bajada, color: '#1e40af', fontWeight: 600 }}>Mueve la contabilidad: la cobranza se crea en Xubio en la tanda de la noche.</p>
          <p style={bajada}>
            La factura queda cobrada en el acto. La cobranza entra a la cuenta corriente del cliente
            como cobro a cuenta: la API de Xubio no permite imputarlo a una factura puntual, eso sigue
            siendo a mano si hace falta. Un cobro mal cargado se puede anular desde acá.
          </p>
          <div style={{ marginTop: '10px' }}>
            <RegistrarCobro
              cuentasIniciales={cuentasXubio}
              errorCuentas={errorCuentas}
              // La cuenta a la que paga cada cliente, igual que en la bandeja. Es el mismo
              // dato y la misma fuente: si acá se dedujera de otro lado, la cuenta que
              // propone la carga a mano y la que propone la bandeja podrían diferir.
              ultimaCuentaPorCliente={ultimaCuentaPorCliente}
              // La lista de facturas sale de la foto de Xubio, no de Xubio en vivo. Sin
              // esta fecha a la vista, una factura emitida hoy parece perdida.
              actualizadoXubio={actualizadoXubio}
              clientes={filas.map((f) => ({
                id_control: f.id_control,
                nombre: f.nombre,
                retencionPct: Number(clientes.find((c) => String(c.id_control) === String(f.id_control))?.retencion_ganancias_pct) || 0,
              }))}
              cobros={[...cobros]
                .sort((a, b) => String(b.fecha_registro || '').localeCompare(String(a.fecha_registro || '')))
                .slice(0, 15)
                .map((c) => ({
                  id_cobro: c.id_cobro, cliente: c.cliente, fecha: c.fecha,
                  fecha_registro: String(c.fecha_registro || ''),
                  importe: Number(c.importe) || 0, numero_recibo: String(c.numero_recibo || ''),
                  transaccionid: String(c.transaccionid || ''), estado: String(c.estado || ''),
                  observacion: String(c.observacion || ''),
                }))}
            />
          </div>
        </details>

        <details style={tarjeta('#b45309')}>
          <summary style={encabezado('#b45309')}>Marcar facturas como saldadas</summary>
          <p style={{ ...bajada, color: '#92400e', fontWeight: 600 }}>No toca Xubio: la contabilidad queda como está.</p>
          <p style={bajada}>
            Para las que se cobraron por fuera de la app —un cheque, una compensación, un cobro cargado
            a mano en Xubio— o las que ya no se van a cobrar. Dejan de aparecer al imputar y en los
            reclamos. Se puede deshacer.
          </p>
          <div style={{ marginTop: '10px' }}>
            {/* Solo los clientes con recordatorio prendido. La lista completa son todos los
                clientes que existieron alguna vez, y buscar entre ellos al que se quiere
                limpiar es peor que no tener la lista. Lo que importa es lo que se reclama:
                una factura vieja de un cliente al que no se le manda nada no molesta a
                nadie, y si alguna vez hay que limpiarla, alcanza con prenderle el
                recordatorio un rato.

                Sin precarga: las facturas se piden al elegir el cliente. Precargar unas
                pocas no ahorraba nada —igual hay que pedir las de los demás— y hacía que un
                cliente se viera al instante y otro tardara, sin razón aparente. */}
            <FacturasViejas
              clientes={clientes
                .map((c) => ({ id_control: String(c.id_control), nombre: nombreClienteVisible(c) }))
                .sort((a, b) => a.nombre.localeCompare(b.nombre))}
              facturasPorCliente={{}}
              diasVentana={DIAS_PAGINA}
              // Para ordenar el desplegable por deuda. Sale del MISMO cálculo que la lista de
              // impagas —ya está hecho más arriba—, así que el número que se ve al lado del
              // nombre no puede contradecir al de la tabla.
              deuda={deudaPorCliente}
              saldadas={saldadas
                .filter((f) => String(f.estado) !== 'revertida')
                .map((f) => ({
                  numero: String(f.numero), cliente: String(f.cliente || ''),
                  importe: Number(f.importe) || 0, fecha_marcado: String(f.fecha_marcado || ''),
                  motivo: String(f.motivo || ''), usuario: String(f.usuario || ''),
                }))}
            />
          </div>
        </details>


        </div>

        {/* ══ 4. SOLO PARA MIRAR ══ */}
        <p style={tituloZona(3)}>De vez en cuando · informes y ajustes</p>

        {/* ══ COBRANZAS DEL MES ══ */}
        {ver !== 'movimientos' ? (
          <div className="card" style={{ marginBottom: '14px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
            <div>
              <p style={{ margin: 0, fontSize: '13px', fontWeight: 700, color: '#6b7280' }}>Cobranzas del mes</p>
              <p className="card-sub" style={{ margin: '2px 0 0' }}>Lo que entró, por medio de cobro y por cliente.</p>
            </div>
            <Link href="/cobranzas?ver=movimientos" className="btn secondary" style={{ fontSize: '13px', whiteSpace: 'nowrap' }}>Ver →</Link>
          </div>
        ) : (
        <div className="card" style={{ marginBottom: '14px' }}>
          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
            <p style={{ margin: 0, fontSize: '13px', fontWeight: 700, color: '#6b7280' }}>Cobranzas del mes</p>
            <Link href="/cobranzas" style={{ fontSize: '12px', color: '#2563eb' }}>Ocultar</Link>
          </div>
          <p className="card-sub">
            Todas las cobranzas que hay en Xubio, no solo las que se registraron desde la app, más las registradas
            hoy que salen a Xubio esta noche.
          </p>
          <div style={{ marginTop: '10px' }}>
            <MovimientosCobranza
              // Primero las que la app ya registró y Xubio todavía no tiene. Sin ellas, un cobro
              // cargado hoy no aparecía hasta mañana y parecía que no se había guardado.
              cobranzas={[...cobros.filter((c) => esPendiente(c)).map((c) => ({
                fecha: String(c.fecha || '').slice(0, 10),
                cliente: String(c.cliente || ''),
                // Con la retención adentro, igual que va a quedar en Xubio.
                importe: (Number(c.importe) || 0) + (Number(c.retencion) || 0),
                cuenta: cuentasXubio.find((x) => Number(x.id) === Number(c.cuenta_id))?.nombre || '',
                numero: '', pendiente: true, imputadoAlRegistrar: true,
                comprobantes: String(c.comprobantes || '').split(',').map((x) => x.trim()).filter(Boolean),
              })), ...cobranzasCache.map((c) => {
                const fila = aplicarEdicion({
                  transaccionid: String(c.transaccionid || ''),
                  fecha: String(c.fecha || '').slice(0, 10),
                  cliente: String(c.cliente || ''),
                  importe: Number(c.importe) || 0,
                  cuenta: String(c.cuenta || ''),
                  numero: String(c.numero || ''),
                }, edicionesCobranzas);
                // La imputación a mano gana sobre la del registro: si alguien la corrigió
                // después de cargar el cobro, fue porque la original estaba mal.
                const delCobro = comprobantesDeCobros.get(String(c.transaccionid || '').trim()) || [];
                return {
                  ...fila,
                  comprobantes: fila.comprobantes.length ? fila.comprobantes : delCobro,
                  // De dónde salió, para poder decirlo en la fila: imputarlo al registrarlo no
                  // es lo mismo que haberlo relacionado a mano después.
                  imputadoAlRegistrar: !fila.comprobantes.length && delCobro.length > 0,
                };
              })]}
              clientesApp={clientes.map((c) => nombreClienteVisible(c)).filter(Boolean).sort()}
              // Con el id, para poder traer las facturas del cliente y decir cuál paga cada
              // cobro. El nombre solo no alcanza: el de Xubio y el de la app pueden diferir.
              clientesConId={clientes.map((c) => ({
                id_control: String(c.id_control),
                nombre: nombreClienteVisible(c),
                nombreXubio: String(c.nombre_xubio || ''),
              }))}
              cuentasApp={cuentasXubio.map((c) => c.nombre).sort()}
              anioActual={new Date(hoyF + 'T12:00:00').getFullYear()}
              mesActual={new Date(hoyF + 'T12:00:00').getMonth() + 1}
            />
          </div>
        </div>
        )}


        <details className="card">
          <summary style={encabezado('#6b7280', 13)}>
            Clientes con recordatorio
            <span style={{ fontWeight: 400, color: prendidos > 0 ? '#059669' : '#b45309', fontSize: '12.5px' }}> · {prendidos} prendido{prendidos === 1 ? '' : 's'}</span>
          </summary>
          <p style={bajada}>
            {prendidos === 0 ? 'Ninguno prendido todavía' : `${prendidos} prendido${prendidos > 1 ? 's' : ''}`}
            {' · '}
            {/* El mail también está en la ficha del cliente, que es donde se lo busca cuando
                hay que actualizar un contacto. Es la misma columna: se edite donde se edite,
                es el mismo dato. */}
            <Link href="/admin/clientes-venta" style={{ color: '#2563eb' }}>
              también se edita en la ficha de cada cliente →
            </Link>
          </p>
          <div style={{ marginTop: '10px' }}>
            <ClientesRecordatorio clientes={filas} />
          </div>
        </details>

        {/* Plegado: es para revisar que la corrida del lunes haya salido, no algo que se
            mire todos los días. */}
        <details className="card">
          <summary style={encabezado('#6b7280', 13)}>
            Recordatorios enviados — últimos 7 días
            <span style={{ fontWeight: 400, color: '#9ca3af', fontSize: '12.5px' }}> · {historial.length}</span>
          </summary>
          {historial.length === 0 ? (
            <p style={{ margin: '8px 0 0', fontSize: '12.5px', color: '#9ca3af' }}>Ninguno en los últimos 7 días.</p>
          ) : (
            <div style={{ overflowX: 'auto', marginTop: '10px' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px', minWidth: '560px' }}>
                <thead>
                  <tr style={{ background: '#f9fafb', color: '#6b7280' }}>
                    <th style={{ textAlign: 'left', padding: '6px 8px', fontWeight: 600 }}>Enviado</th>
                    <th style={{ textAlign: 'left', padding: '6px 8px', fontWeight: 600 }}>Cliente</th>
                    <th style={{ textAlign: 'left', padding: '6px 8px', fontWeight: 600 }}>Comprobantes</th>
                    <th style={{ textAlign: 'right', padding: '6px 8px', fontWeight: 600 }}>Importe</th>
                    <th style={{ textAlign: 'left', padding: '6px 8px', fontWeight: 600 }}>Estado</th>
                  </tr>
                </thead>
                <tbody>
                  {historial.map((r) => (
                    <tr key={r.id_recordatorio} style={{ borderTop: '1px solid #f3f4f6' }}>
                      <td style={{ padding: '6px 8px', color: '#6b7280' }}>{fmtFechaHora(r.fecha_envio)}</td>
                      <td style={{ padding: '6px 8px', fontWeight: 600 }}>
                        {r.cliente}
                        {r.destinatarios && (
                          <span style={{ display: 'block', fontWeight: 400, fontSize: '10.5px', color: '#9ca3af' }}>
                            {String(r.destinatarios)}
                          </span>
                        )}
                      </td>
                      <td style={{ padding: '6px 8px', fontFamily: 'monospace', fontSize: '11px' }}>{r.comprobantes}</td>
                      <td style={{ padding: '6px 8px', textAlign: 'right' }}>${Math.round(Number(r.importe) || 0).toLocaleString('es-AR')}</td>
                      <td style={{ padding: '6px 8px', color: String(r.estado) === 'enviado' ? '#059669' : String(r.estado) === 'omitido' ? '#b45309' : '#dc2626', fontWeight: 600 }}>
                        {String(r.estado) === 'enviado' ? '✓ Enviado' : String(r.estado) === 'omitido' ? '— No se le reclamó' : `✕ ${r.estado}`}
                        {r.detalle && <span style={{ color: '#9ca3af', fontWeight: 400 }}> · {r.detalle}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </details>
      </div>
    </>
  );
}
