import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { readSheet } from '@/lib/sheets';
import type { VentaDia, ClienteVenta, ConfigItem } from '@/lib/types';
import { mapaNombresClientes } from '@/lib/clientes';
import { catalogoDeVenta } from '@/lib/articulosVenta';
import {
  KEYS_ROLLUP, otrosDeVenta, esperaElReparto, horaArgentina, diasEntreISO, HORA_CIERRE_ENTREGAS,
  type EntradaExpCliente, type EntradaPend,
} from '@/lib/historialVentas';
import { fechaArgentinaHoy } from '@/lib/ocupacion';
import { esperaLaManana } from '@/lib/facturacionEmitir';
import { DIAS_ARRASTRE_CIERRE } from '@/lib/entregas';
import { HOJA_NOTAS, type NotaCreditoRegistrada } from '@/lib/notaCredito';
import { HOJA_FACT_CORRECCION, type FacturaPorCorreccion } from '@/lib/facturaCorreccion';

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'no_auth' }, { status: 401 });
    // Plata = solo admin, igual que la pantalla. Cerrar la pantalla y dejar la API abierta
    // no cierra nada: la pantalla es una cortina, la API es la puerta.
  if (user.rol !== 'admin') return NextResponse.json({ error: 'Solo un administrador puede ver o cambiar esto.' }, { status: 403 });
  try {
    const [ventas, clientes, config, cat, notasNC, correcciones, emitidas] = await Promise.all([
      readSheet<VentaDia>('Ventas'),
      readSheet<ClienteVenta>('Clientes'),
      readSheet<ConfigItem>('Config'),
      // El catálogo completo, también los artículos dados de alta desde la app. Sin esto la
      // pantalla solo conoce los que están escritos en el código y los microgreens no
      // existen para ella.
      catalogoDeVenta(),
      // ── Las notas de crédito y las facturas por corrección, en la misma pantalla ──────
      //
      // Hasta acá esta pantalla mostraba lo que se facturó y lo que no, y las notas de
      // crédito no estaban en ningún lado: se emitían desde acá, salían en un mail al día
      // siguiente, y después no se podían ni ver ni corregir. El 13-dic-2026 Marcos quiso
      // sacar una NC repetida que ya había borrado en Xubio y no tenía dónde. Un
      // comprobante que la app emite y después no puede mostrar es un agujero.
      readSheet<NotaCreditoRegistrada>(HOJA_NOTAS).catch(() => [] as NotaCreditoRegistrada[]),
      readSheet<FacturaPorCorreccion>(HOJA_FACT_CORRECCION).catch(() => [] as FacturaPorCorreccion[]),
      // Para completar el CAE que falta en las otras dos hojas. Ver `caeDe` más abajo.
      readSheet<{ numero: string; cae: string }>('FacturasEmitidas').catch(() => [] as { numero: string; cae: string }[]),
    ]);

    const clienteMap = mapaNombresClientes(clientes);
    // Todo lo que no entra en las cuatro columnas de siempre. Se arma del catálogo y no de
    // una lista escrita acá: dar de alta un artículo desde la app tiene que alcanzar para
    // que aparezca en esta pantalla, que es justamente lo que no pasaba.
    const keysOtros = cat.todos.map((a) => a.key).filter((k) => !KEYS_ROLLUP.has(k));

    const porExpCliente = new Map<string, EntradaExpCliente>();
    // Por fecha Y cliente, no solo por fecha.
    //
    // Agrupado solo por fecha, "no facturado el 18/10" no se podía resolver: había que
    // abrir la carga de ese día y mirar fila por fila de quién era. Y el caso más común
    // —que ese cliente SÍ se facturó, en otra tanda, y lo que quedó suelto es una fila
    // repetida— no se veía de ninguna manera.
    const pendientes = new Map<string, EntradaPend>();
    // Qué se facturó a cada cliente en cada fecha, para poder cruzarlo contra lo pendiente.
    const facturadoPorClienteFecha = new Map<string, { id_exportacion: string; fecha_exportacion: string }[]>();

    for (const v of ventas) {
      if (!v.fecha) continue;
      const fecha = String(v.fecha).split(/[\sT]/)[0];
      const expId = String(v.exportado || '');
      const nombre = clienteMap.get(String(v.id_control)) || String(v.id_control);
      const suc = String(v.sucursal || '').trim();

      // PENDIENTE no es "facturado": es una venta que se marcó para facturar y Xubio todavía
      // no emitió (falló, o quedó a mitad). Mostrarla entre lo facturado decía "ya enviado a
      // Xubio" de algo que Xubio no tiene, y además juntaba en una sola línea ventas de días
      // distintos. Va con lo no facturado, marcada aparte.
      const marcada = expId.trim() === 'PENDIENTE';
      if (expId && expId !== '' && !marcada) {
        const key = `${expId}__${v.id_control}`;
        const ex = porExpCliente.get(key) || {
          id_exportacion: expId, fecha, fecha_exportacion: String(v.fecha_carga || fecha), cliente: nombre, id_control: String(v.id_control),
          sucursales: [],
          rucula: 0, lechuga: 0, rucula_kg: 0, lechuga_kg: 0, otros: {},
        };
        if (suc && !ex.sucursales.includes(suc)) ex.sucursales.push(suc);
        ex.rucula    += Number(v.rucula || 0);
        ex.lechuga   += Number(v.lechuga_crespa || 0) + Number(v.hoja_roble || 0);
        ex.rucula_kg  += Number(v.rucula_kg || 0);
        // lechuga_kg acá es el total en kg (rollup, igual que "lechuga" ya rollupea crespa+roble
        // en paquete) — suma la columna legacy + las dos nuevas por variedad.
        ex.lechuga_kg += Number(v.lechuga_kg || 0) + Number(v.lechuga_kg_crespa || 0) + Number(v.lechuga_kg_roble || 0);
        otrosDeVenta(v, keysOtros, ex.otros);
        porExpCliente.set(key, ex);

        const kcf = `${fecha}__${v.id_control}`;
        const lista = facturadoPorClienteFecha.get(kcf) || [];
        if (!lista.some((x) => x.id_exportacion === expId)) {
          lista.push({ id_exportacion: expId, fecha_exportacion: String(v.fecha_carga || fecha) });
        }
        facturadoPorClienteFecha.set(kcf, lista);
      } else {
        const key = `${fecha}__${v.id_control}__${marcada ? 'M' : ''}`;
        const p = pendientes.get(key) || {
          fecha, id_control: String(v.id_control), cliente: nombre, filas: 0, sucursales: [],
          rucula: 0, lechuga: 0, rucula_kg: 0, lechuga_kg: 0, otros: {},
          facturadoMismoDia: [], marcada,
        };
        p.filas++;
        // La carga MÁS NUEVA del grupo: si alguien tocó la venta a las 16:40, lo que vale
        // para saber si llegó antes del cierre es esa, no la primera fila del día.
        const fcar = String(v.fecha_carga || '').split(/[T ]/)[0];
        if (fcar && fcar > String(p.fecha_carga || '')) p.fecha_carga = fcar;
        const mcar = Number(v.momento_carga) || 0;
        if (mcar > (p.momento_carga || 0)) p.momento_carga = mcar;
        if (suc && !p.sucursales.includes(suc)) p.sucursales.push(suc);
        p.rucula    += Number(v.rucula || 0);
        p.lechuga   += Number(v.lechuga_crespa || 0) + Number(v.hoja_roble || 0);
        p.rucula_kg  += Number(v.rucula_kg || 0);
        p.lechuga_kg += Number(v.lechuga_kg || 0) + Number(v.lechuga_kg_crespa || 0) + Number(v.lechuga_kg_roble || 0);
        otrosDeVenta(v, keysOtros, p.otros);
        pendientes.set(key, p);
      }
    }

    // Con algo cargado en CUALQUIER artículo, no solo en los cuatro de siempre.
    //
    // Antes el filtro era `rucula > 0 || lechuga > 0 || …kg > 0`, así que una venta de solo
    // microgreens o solo ensaladas desaparecía de las dos listas. En el historial se veía
    // como si nunca se hubiera facturado; en lo pendiente, peor: no aparecía como pendiente
    // y nadie se enteraba de que había quedado sin facturar.
    const tieneAlgo = (e: { rucula: number; lechuga: number; rucula_kg: number; lechuga_kg: number; otros: Record<string, number> }) =>
      e.rucula > 0 || e.lechuga > 0 || e.rucula_kg > 0 || e.lechuga_kg > 0
      || Object.values(e.otros).some((n) => Number(n) > 0);

    // ── Una factura emitida se muestra aunque haya quedado en cero ───────────────────
    //
    // `tieneAlgo` existe para lo PENDIENTE: una fila cargada sin cantidades es basura y no
    // hay que mirarla. Pero del lado de lo FACTURADO el mismo filtro escondía comprobantes
    // que existen en AFIP. Cuando una nota de crédito acredita la factura entera, la
    // corrección deja la venta en cero y la factura desaparecía de la pantalla.
    //
    // Pasó con Redil (14-dic-2026): la A-00002-00001027 no estaba en el historial, y al
    // mismo tiempo se le reclamaba al cliente por mail. Marcos: "en la cuenta que le envío
    // al Redil está una factura que en el registro no está más". Un comprobante que existe
    // en AFIP tiene que poder verse, sobre todo cuando quedó en cero — que es justo cuando
    // uno necesita entender qué pasó.
    const exportaciones = [...porExpCliente.values()]
      .map((e) => ({ ...e, sinCantidades: !tieneAlgo(e) }))
      .sort((a, b) => b.fecha.localeCompare(a.fecha) || b.id_exportacion.localeCompare(a.id_exportacion) || a.cliente.localeCompare(b.cliente))
      .slice(0, 600);

    // ── Lo que espera al reparto va aparte ──────────────────────────────────────────
    //
    // Quién decide la hora es el servidor, no el navegador: el reloj de la máquina del que
    // mira puede estar en otro huso y decir que el cierre de las 14 ya pasó cuando el
    // camión todavía está saliendo. La pantalla recibe la raya ya trazada.
    const hoyAR = fechaArgentinaHoy();
    const horaAR = horaArgentina();

    // Los clientes a los que se les factura a la mañana siguiente, a propósito. La pregunta
    // la responde la misma función que usa el emisor: si acá se leyera la columna a mano, el
    // día que cambie la regla la pantalla diría una cosa y la facturación haría otra.
    //
    // `String(...)` no es decoración. La planilla se lee con UNFORMATTED_VALUE, así que un
    // id_control que es todo dígitos vuelve como NÚMERO (3), y del otro lado la clave del
    // pendiente se arma con String(v.id_control) ("3"). Un Set de números nunca contesta
    // que sí a una clave de texto: `difiere` quedaba lleno y `difiere.has('3')` daba false
    // siempre, así que TODA venta de un cliente diferido caía en "sin facturar". Las dos
    // puntas de una comparación se normalizan en el mismo lugar o no se comparan.
    const difiere = new Set(clientes.filter((c) => esperaLaManana(c)).map((c) => String(c.id_control)));

    // ¿A esta venta de un cliente diferido todavía no le llegó su pasada de las 8?
    // La hora va acá y no escrita en dos lugares: es la misma que corre el cron.
    const HORA_DIFERIDOS = 8;
    const esperaSuManana = (fecha: string, hoy: string, hora: number) => {
      const f = String(fecha || '').split(/[T ]/)[0];
      if (!f) return false;
      if (f > hoy) return true;          // la venta es para mañana: su mañana no llegó
      return hora < HORA_DIFERIDOS;      // es de hoy o de antes: espera solo hasta las 8
    };

    const todosPend = [...pendientes.values()]
      .filter(tieneAlgo)
      .map((p) => ({
        ...p,
        facturadoMismoDia: facturadoPorClienteFecha.get(`${p.fecha}__${p.id_control}`) || [],
        // ── Un diferido en PENDIENTE no es un error: es el estado normal ──────────
        //
        // Esto decía `!p.marcada && difiere.has(...)`, y por eso La Gallega salía SIEMPRE
        // en rojo con "se mandó a facturar y Xubio no la emitió". A los clientes con
        // comprobante_diferido la carga les marca la venta PENDIENTE a propósito —así la
        // encuentra la pasada de las 8— así que `marcada` es exactamente lo que se espera
        // de ellos, no una falla. Con ese `!p.marcada` adelante, la condición no se cumplía
        // nunca y todas sus ventas caían en "No facturado".
        //
        // Un diferido deja de estar esperando cuando SU mañana ya pasó: la pasada de las 8
        // emite las ventas con fecha <= hoy (ver /api/cron/facturar-diferidos), así que una
        // venta para mañana espera, una de hoy espera hasta las 8, y una de hoy o antes que
        // a las 8 y pico sigue en PENDIENTE sí es una falla y tiene que verse en rojo.
        diferido: difiere.has(p.id_control) && esperaSuManana(p.fecha, hoyAR, horaAR),
        // Espera al reparto, o espera la mañana porque así está la ficha. Las dos son el
        // estado normal de una venta que todavía no se facturó, y van en la misma lista.
        espera: esperaElReparto(p, hoyAR, horaAR) || (difiere.has(p.id_control) && esperaSuManana(p.fecha, hoyAR, horaAR)),
        // Dentro de la ventana de arrastre la levanta sola el cierre de mañana. Se calcula
        // con la MISMA constante que usa el cron: si acá se escribiera un 7 a mano, el día
        // que cambie la ventana la pantalla seguiría prometiendo lo que ya no pasa.
        arrastre: !!p.fecha && p.fecha < hoyAR
          && diasEntreISO(p.fecha, hoyAR) <= DIAS_ARRASTRE_CIERRE && !p.marcada,
      }))
      .sort((a, b) => b.fecha.localeCompare(a.fecha) || a.cliente.localeCompare(b.cliente));

    // El tope se aplica a cada lista por separado. Con un solo tope, las que esperan al
    // reparto —que son siempre las más nuevas, y por lo tanto las primeras— empujaban fuera
    // de la lista justamente a las viejas, que son las que hay que mirar.
    // Por cliente son más filas que por fecha. 10 alcanzaba cuando era una por día y
    // ahora esconde pendientes reales.
    const pendientesArr = [
      ...todosPend.filter((p) => !p.espera).slice(0, 80),
      ...todosPend.filter((p) => p.espera).slice(0, 80),
    ];

    // ── Lo emitido para corregir una factura ya emitida ──────────────────────────────
    //
    // Las dos caras de la misma cosa: cuando la corrección resta sale una nota de crédito,
    // cuando suma sale una factura nueva. Van juntas y ordenadas por cuándo se emitieron,
    // porque la pregunta que contestan es una sola: "¿qué comprobante salió ayer y por qué?".
    //
    // Las anuladas se muestran igual, tachadas. Sacarlas de la lista sería volver al
    // problema de origen: algo que la app emitió y después no se puede mirar.
    // ── El CAE vive en otra hoja y por eso parecía no existir ────────────────────────
    //
    // Xubio no devuelve el CAE en el mismo momento en que emite: lo asigna después, y
    // quien lo sale a buscar es el barrido de las 15 (cron/cae-y-mail), que lo escribe en
    // FacturasEmitidas. La hoja de facturas por corrección se escribe en el instante de
    // emitir, así que su columna `cae` queda vacía para siempre aunque el comprobante SÍ
    // tenga CAE y ya se le haya mandado al cliente.
    //
    // Sin esto la pantalla decía "sin CAE" de una factura perfectamente válida —pasó con
    // la A-00002-00001083 de La Reina, que tiene CAE 86507581233981 desde el 12-dic— y una
    // alarma falsa sobre AFIP es peor que no avisar nada: la próxima no se mira.
    const caePorNumero = new Map<string, string>();
    for (const e of emitidas || []) {
      const num = String(e?.numero || '').trim();
      const cae = String(e?.cae || '').trim();
      if (num && cae && !caePorNumero.has(num)) caePorNumero.set(num, cae);
    }
    const caeDe = (numero: any, propio: any) =>
      String(propio || '').trim() || caePorNumero.get(String(numero || '').trim()) || '';

    const soloDiaISO = (f: any) => String(f || '').split(/[T ]/)[0];
    const cuando = (f: any, alta: any) => soloDiaISO(f) || soloDiaISO(alta);
    const notas = (notasNC || []).map((n) => ({
      tipo: 'nc' as const,
      numero: String(n.numero_nc || ''),
      numero_factura: String(n.numero_factura || ''),
      cliente: String(n.cliente || ''),
      fecha: cuando(n.fecha, n.fecha_carga),
      fecha_carga: String(n.fecha_carga || ''),
      importe: Number(n.importe) || 0,
      cae: caeDe(n.numero_nc, n.cae),
      // La clave que distingue una fila de otra con el mismo número: el id de la
      // transacción de Xubio. Hay tres filas con el número A-00002-00000073 y sin esto no
      // hay manera de tocar una sin tocar las otras dos.
      transaccionid: String(n.transaccionid || ''),
      detalle: String(n.detalle || ''),
      usuario: String(n.usuario || ''),
      // Por qué salió: el repartidor, una corrección en la app, una mano, el asistente o
      // el barrido de CAE. Ver ORIGEN_NC. Las filas viejas no lo tienen.
      origen: String((n as any).origen || ''),
      duplicada: !!(n as any).duplicada,
      estado: String(n.estado || 'emitida'),
    }));
    const extras = (correcciones || []).map((f) => ({
      tipo: 'correccion' as const,
      numero: String(f.numero_nuevo || ''),
      numero_factura: String(f.numero_original || ''),
      cliente: String(f.cliente || ''),
      fecha: cuando(f.fecha, f.fecha_carga),
      fecha_carga: String(f.fecha_carga || ''),
      importe: Number(f.importe) || 0,
      cae: caeDe(f.numero_nuevo, f.cae),
      transaccionid: String(f.transaccionid || ''),
      detalle: String(f.detalle || ''),
      usuario: String(f.usuario || ''),
      origen: 'Una corrección le sumó mercadería a una factura ya emitida',
      duplicada: false,
      estado: String(f.estado || 'emitida'),
    }));
    // ── Las repetidas quedan marcadas acá, no en el mail ─────────────────────────────
    //
    // Dos notas vivas sobre la misma factura por el mismo importe acreditan dos veces lo
    // mismo. El aviso diario solo las nombra mientras sean de los últimos días (si no,
    // volvería todos los días con el enredo del 30-nov y se dejaría de leer); el lugar
    // donde un duplicado viejo tiene que seguir viéndose es este, que es además donde se
    // lo puede sacar de la cuenta.
    const vecesPorFacturaImporte = new Map<string, number>();
    for (const n of notas) {
      if (n.estado === 'anulada') continue;
      const k = `${n.numero_factura.trim()}__${Math.round(Number(n.importe) || 0)}`;
      if (!n.numero_factura.trim() || !Math.round(Number(n.importe) || 0)) continue;
      vecesPorFacturaImporte.set(k, (vecesPorFacturaImporte.get(k) || 0) + 1);
    }
    for (const n of notas) {
      (n as any).duplicada = n.estado !== 'anulada'
        && (vecesPorFacturaImporte.get(`${n.numero_factura.trim()}__${Math.round(Number(n.importe) || 0)}`) || 0) > 1;
    }

    const correctivos = [...notas, ...extras]
      .sort((a, b) => String(b.fecha_carga || b.fecha).localeCompare(String(a.fecha_carga || a.fecha)))
      .slice(0, 120);

    const lastA = Number(config.find(c => c.clave === 'last_factura_a')?.valor || 665);
    const lastB = Number(config.find(c => c.clave === 'last_factura_b')?.valor || 575);
    return NextResponse.json({
      exportaciones, pendientes: pendientesArr, correctivos, lastA, lastB,
      // Para que la pantalla pueda explicar la raya con las mismas palabras que la usó.
      cierre: { hoy: hoyAR, hora: horaAR, horaCierre: HORA_CIERRE_ENTREGAS },
      // Las columnas que la pantalla tiene que saber dibujar, con su etiqueta. Los artículos
      // de la hoja no están en el código del navegador, así que el nombre tiene que viajar.
      articulos: keysOtros.map((k) => ({ key: k, label: cat.labels[k] || k })),
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
