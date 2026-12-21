'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { ClienteVenta, PrecioVenta } from '@/lib/types';
import { ARTICULOS_UNIDAD } from '@/lib/articulos';
import type { CambioPrecio } from '@/lib/preciosHistorico';
import { historialDeCliente, textoParaCliente } from '@/lib/historialPrecios';
import { semaforoDe, diasEntre, type Semaforo } from '@/lib/reportePrecios';
import { ID_LISTA, NOMBRE_LISTA, SUCURSAL_LISTA, clientesDeLista, esExcepcion, filaLista, repartirLista } from '@/lib/listaPrecios';

// ── La grilla ────────────────────────────────────────────────────────────────────────
//
// Ver app/admin/precios/page.tsx para por qué existe. Acá van las decisiones de la pantalla.

// Los cortes del semáforo, los mismos que el reporte quincenal. Si acá fueran otros, el mail
// diría que un cliente está en rojo y la grilla lo mostraría en amarillo, y el que mira las
// dos cosas no sabe a cuál creerle.
const DIAS_AMARILLO = 30;
const DIAS_ROJO = 60;

// Qué productos mueven el reloj del semáforo: rúcula y lechuga, igual que en el reporte. La
// albahaca no cuenta — ver el comentario de PRODUCTOS_QUE_CUENTAN en el cron.
const PRODUCTOS_QUE_CUENTAN = [
  'rucula', 'bandeja_rucula', 'rucula_kg',
  'lechuga_crespa', 'hoja_roble', 'lechuga_kg', 'lechuga_kg_crespa', 'lechuga_kg_roble',
];

const KG_LABELS = [
  { key: 'rucula_kg', label: 'Rúcula KG' },
  { key: 'lechuga_kg_crespa', label: 'Crespa KG' },
  { key: 'lechuga_kg_roble', label: 'Roble KG' },
];

// ── Los dos grupos de la tabla ───────────────────────────────────────────────────────
//
// La hoja verde es el negocio: cuatro productos que compra casi todo el mundo y donde un
// punto de porcentaje son muchos pesos. Las ensaladas, el berro y los microgreens los
// compran tres o cuatro clientes y tienen otra lógica de precio.
//
// Mezclados en una sola tira de columnas, la vista salta de "esto hay que mirarlo todas las
// semanas" a "esto casi no existe" sin ningún aviso. Una línea vertical alcanza para separar
// las dos cosas sin agregar un encabezado más.
const HOJA_VERDE = new Set(['rucula', 'lechuga_crespa', 'hoja_roble', 'albahaca']);

// ── Cuándo un precio está desfasado ──────────────────────────────────────────────────
//
// Dos cortes y no uno. Un 4% abajo de la mediana es ruido —redondeos, un aumento que entró
// una semana después— y pintarlo igual que un 24% hace que el rojo deje de significar algo.
//
// Sólo se marca para ABAJO. Cobrar más que la mediana no es un problema que haya que ir a
// resolver, y pintar de verde a quien paga bien convierte la tabla en un semáforo de dos
// colores donde la mitad pide atención sin motivo.
const DESVIO_ROJO = -10;   // % contra la mediana de la columna
const DESVIO_AMBAR = -1;

const COLOR: Record<Semaforo, { bg: string; fg: string; borde: string }> = {
  verde: { bg: '#DCFCE7', fg: '#166534', borde: '#86EFAC' },
  amarillo: { bg: '#FEF3C7', fg: '#92400E', borde: '#FCD34D' },
  rojo: { bg: '#FEE2E2', fg: '#991B1B', borde: '#FCA5A5' },
};

const $ = (n: number) => '$' + Math.round(n).toLocaleString('es-AR');
const fmtDia = (f: string) => { const [y, m, d] = String(f || '').split('-'); return d ? `${d}/${m}/${y.slice(2)}` : f; };

// La facturación en corto. "$9.370.000" ocupa toda la columna y no se lee más rápido que
// "$9,37M"; lo que hace falta de ese número es el orden de magnitud, para saber cuánto pesa
// el cliente, y eso lo da el millón con dos decimales.
function montoCorto(n: number): string {
  if (n >= 1_000_000) return '$' + (n / 1_000_000).toFixed(2).replace('.', ',') + 'M';
  if (n >= 1_000) return '$' + Math.round(n / 1_000) + 'K';
  return $(n);
}

// El nombre comercial, sin los alias. En la planilla el alias de Poly es
// "POLY|POLY PN|POLY SUR|…": sirve para que el buscador lo encuentre escrito de cualquier
// forma, pero en la columna de cliente ocupa tres renglones y empuja toda la tabla hacia
// abajo. Se muestra el primero y el resto queda en el tooltip.
const nombreCorto = (s: string) => String(s || '').split('|')[0].trim();

// La mediana y no el promedio. Un cliente con un precio muy fuera de línea —o una casilla en
// cero— corre el promedio y arrastra la referencia justo cuando más se la necesita. La
// mediana no se mueve por un outlier, que es exactamente lo que se le pide a una referencia.
function mediana(xs: number[]): number {
  const v = xs.filter((x) => x > 0).sort((a, b) => a - b);
  if (!v.length) return 0;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : Math.round((v[m - 1] + v[m]) / 2);
}

type Filtro = 'todos' | 'aldia' | 'atrasados' | 'criticos' | 'desvio';
type Orden = 'facturacion' | 'dias';

interface Props {
  clientes: ClienteVenta[];
  precios: PrecioVenta[];
  // La hoja PreciosLista: una sola fila, la de la lista común.
  filasLista?: PrecioVenta[];
  historial: CambioPrecio[];
  hoy: string;
  diasVolumen: number;
  volumen: { id_control: string; monto: number }[];
  extras: { key: string; label: string; unidad: string }[];
}

export default function GrillaPrecios({ clientes, precios, filasLista = [], historial, hoy, diasVolumen, volumen, extras }: Props) {
  const router = useRouter();
  // Lo escrito, por "id||producto". Solo lo TOCADO: una casilla sin entrada acá vale lo que
  // dice la planilla. Así "cuántos cambios hay para guardar" es el tamaño de este objeto y
  // no una comparación de toda la tabla contra sí misma.
  const [edit, setEdit] = useState<Record<string, string>>({});
  const [guardando, setGuardando] = useState(false);
  // Pisar las excepciones en el próximo guardado. Es de una vez: se apaga sola al guardar.
  // Un "ignorar siempre las excepciones" haría que la excepción no signifique nada, y
  // entonces no hace falta la excepción.
  const [forzarLista, setForzarLista] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null);
  // Null mientras nadie haya tocado el tilde: ahi manda lo que diga la planilla.
  const [verKgManual, setVerKgManual] = useState<boolean | null>(null);
  const [soloActivos, setSoloActivos] = useState(true);
  const [busca, setBusca] = useState('');
  const [filtro, setFiltro] = useState<Filtro>('todos');
  const [orden, setOrden] = useState<Orden>('facturacion');
  // De qué cliente se está mirando el historial de aumentos.
  const [historialDe, setHistorialDe] = useState<string | null>(null);
  const [copiado, setCopiado] = useState(false);
  // El aumento masivo que se está por aplicar.
  const [pctMasivo, setPctMasivo] = useState('');
  const [marcados, setMarcados] = useState<Set<string>>(new Set());

  // ── Las columnas por cajon no son un extra ──────────────────────────────────────
  //
  // Hay clientes que compran SOLO por cajon, y sus precios viven unicamente en las
  // columnas KG. Con el tilde apagado la grilla les mostraba un guion en TODAS las
  // casillas, como si no tuvieran ningun precio cargado. Eso le pegaba justo a los mas
  // grandes: al 21-dic-2026, Mamina ($10,82M en 60 dias, el primero por facturacion) y
  // Select Food ($5,54M, el quinto) se veian vacios enteros.
  //
  // Asi que el tilde arranca prendido si la planilla tiene alguno de esos, y apagado si
  // no hay ninguno. Tocarlo manda sobre eso: lo que se decide aca es solo con que vista
  // se abre la pantalla, no que puede mirar uno.
  const hayClienteSoloKg = useMemo(() => {
    const keysKg = [...KG_LABELS.map((k) => k.key), ...extras.filter((e) => e.unidad === 'kg').map((e) => e.key)];
    const keysUnidad = [...ARTICULOS_UNIDAD.map((a) => a.key), ...extras.filter((e) => e.unidad === 'unidad').map((e) => e.key)];
    const cargado = (p: PrecioVenta, k: string) => Number((p as unknown as Record<string, unknown>)[k]) > 0;
    return precios.some((p) => keysKg.some((k) => cargado(p, k)) && !keysUnidad.some((k) => cargado(p, k)));
  }, [precios, extras]);
  const verKg = verKgManual ?? hayClienteSoloKg;

  // ── Que el tilde del cajon se note ──────────────────────────────────────────────
  //
  // Las columnas KG se agregan AL FINAL, y la tabla no entra en la pantalla: al tildar
  // pasa de 1.052 a 1.478 px de ancho, con 445 px de scroll a la derecha. Las columnas
  // nuevas aparecian fuera de la vista, asi que desde el asiento de Marcos tildar la
  // casilla no hacia nada —fue literalmente lo que reporto el 21-dic-2026— y lo unico
  // que podia concluir es que el tilde estaba roto. Ahora la tabla se corre sola hasta
  // donde aparecieron, y vuelve al principio al destildar.
  //
  // No corre en el primer render: si la pantalla ya abre con las KG a la vista (porque
  // hay clientes que solo compran por cajon), arrancar con la tabla scrolleada a la
  // derecha esconderia la rucula, que es por lo que se entra aca.
  const cajaTabla = useRef<HTMLDivElement | null>(null);
  const yaMontado = useRef(false);
  useEffect(() => {
    if (!yaMontado.current) { yaMontado.current = true; return; }
    const el = cajaTabla.current;
    if (el) el.scrollTo({ left: verKg ? el.scrollWidth : 0, behavior: 'smooth' });
  }, [verKg]);

  const columnas = useMemo(() => {
    const unidad = [
      ...ARTICULOS_UNIDAD.map((a) => ({ key: a.key, label: a.label, grupo: HOJA_VERDE.has(a.key) ? 'hoja' : 'elaborado' })),
      ...extras.filter((e) => e.unidad === 'unidad').map((e) => ({ key: e.key, label: e.label, grupo: 'elaborado' })),
    ];
    const kg = [
      ...KG_LABELS.map((k) => ({ ...k, grupo: 'kg' })),
      ...extras.filter((e) => e.unidad === 'kg').map((e) => ({ key: e.key, label: e.label, grupo: 'kg' })),
    ];
    // Los KG van entre la hoja y los elaborados, no al final de todo (Marcos, 21-dic-2026).
    // Rúcula, crespa y roble por cajón son el MISMO producto que las tres primeras columnas
    // vendido de otra forma: pegados a ellas se comparan de un vistazo, y mandados al final
    // quedaban del otro lado de las ensaladas, fuera de la pantalla y con 445px de scroll
    // horizontal en el medio. Las ensaladas y el berro quedan últimos: son otro negocio.
    const hoja = unidad.filter((c) => c.grupo === 'hoja');
    const elaborado = unidad.filter((c) => c.grupo === 'elaborado');
    return verKg ? [...hoja, ...kg, ...elaborado] : [...hoja, ...elaborado];
  }, [extras, verKg]);

  // Una fila por CLIENTE y no por sucursal: el precio es uno solo para todas (decisión de
  // Marcos de hace tiempo), así que una fila por sucursal serían tres copias del mismo
  // número con tres chances de que una quede distinta.
  //
  // Esta lista NO tiene aplicado ni el buscador ni las píldoras: es la base sobre la que se
  // calcula la mediana. Ver `medianas` para por qué.
  const base = useMemo(() => {
    const porCliente = new Map<string, PrecioVenta>();
    for (const p of precios) {
      const id = String(p.id_control || '').trim();
      if (id && !porCliente.has(id)) porCliente.set(id, p);
    }
    const montoDe = new Map(volumen.map((v) => [String(v.id_control), v.monto]));

    return clientes
      .filter((c) => !soloActivos || String(c.activo) !== 'NO')
      .map((c) => {
        const id = String(c.id_control);
        const fila = porCliente.get(id);
        const h = historialDeCliente(historial, id, PRODUCTOS_QUE_CUENTAN);
        // Los días desde el último aumento de rúcula o lechuga, que es lo que pinta el
        // semáforo. La misma pregunta que contesta el mail quincenal.
        // La tanda más reciente que SUBIÓ. De ahí salen las dos cosas que dice la píldora:
        // hace cuánto fue y de cuánto fue. Los días solos dicen que hace 60 que no se toca,
        // pero no si lo último fue un 3% o un 30%, que es lo que decide si hay que aumentar.
        const ultima = h.tandas.find((t) => t.subio);
        const dias = ultima ? diasEntre(ultima.fecha, hoy) : null;
        const alias = String(c.alias || c.nombre_display || c.nombre_xubio || id);
        return {
          id,
          nombre: alias,
          nombreVisible: nombreCorto(alias),
          nombreCompleto: String(c.nombre_xubio || ''),
          sucursal: String(fila?.sucursal_obs || c.nombre_xubio || ''),
          // Todas las sucursales del cliente: el guardado escribe en todas.
          sucursales: precios.filter((p) => String(p.id_control) === id).map((p) => String(p.sucursal_obs)),
          fila,
          monto: montoDe.get(id) || 0,
          dias,
          ultimoPct: ultima ? ultima.pctPromedio : null,
          ultimaFecha: ultima ? ultima.fecha : '',
          semaforo: semaforoDe(dias, DIAS_AMARILLO, DIAS_ROJO),
          inactivo: String(c.activo) === 'NO',
        };
      });
  }, [clientes, precios, historial, volumen, hoy, soloActivos]);

  // ── La lista de precio común ──────────────────────────────────────────────────────
  //
  // Una fila más, con la misma forma que las de los clientes, para que `valor`, `guardado`,
  // `escrito` y `cambios` la traten igual que a cualquier otra sin saber que es especial.
  // Lo único que la distingue es dónde se dibuja y que no entra en las medianas: una
  // referencia que se calcule contra sí misma no es una referencia.
  const idsLista = useMemo(() => clientesDeLista(clientes), [clientes]);
  const listaUI = useMemo(() => ({
    id: ID_LISTA,
    nombre: NOMBRE_LISTA,
    nombreVisible: NOMBRE_LISTA,
    nombreCompleto: '',
    sucursal: SUCURSAL_LISTA,
    sucursales: [SUCURSAL_LISTA],
    fila: filaLista(filasLista),
    monto: 0,
    dias: null as number | null,
    ultimoPct: null as number | null,
    ultimaFecha: '',
    semaforo: 'verde' as Semaforo,
    inactivo: false,
  }), [filasLista]);

  const guardado = (f: { fila?: any }, key: string) => Number((f.fila as any)?.[key]) || 0;
  const escrito = (id: string, key: string) => edit[`${id}||${key}`];
  const valor = (f: { id: string; fila?: any }, key: string) => {
    const e = escrito(f.id, key);
    return e !== undefined ? e : (guardado(f, key) ? String(guardado(f, key)) : '');
  };

  // ── La referencia de cada columna ─────────────────────────────────────────────────
  //
  // Se calcula sobre TODOS los clientes activos, no sobre los que quedaron después de
  // buscar o de tocar una píldora. Antes seguía a la lista filtrada, y mientras el único
  // filtro era "solo activos" eso tenía sentido. Con el buscador y las píldoras ya no:
  // escribir "la" en el buscador dejaba tres clientes y la mediana pasaba a ser la de esos
  // tres, así que los desvíos de la pantalla cambiaban según lo que uno hubiera tipeado.
  // Una referencia que se mueve cuando filtrás no es una referencia.
  const medianas = useMemo(() => {
    const m: Record<string, number> = {};
    for (const col of columnas) m[col.key] = mediana(base.map((f) => Number(valor(f, col.key)) || 0));
    return m;
  }, [columnas, base, edit]);

  // Cuánto se despega una casilla de la mediana de su columna. Null = no hay con qué
  // comparar (sin precio cargado, o la columna entera vacía).
  const desvioDe = (f: { id: string; fila?: any }, key: string): number | null => {
    const med = medianas[key];
    const n = Number(valor(f, key)) || 0;
    if (!(med > 0) || !(n > 0)) return null;
    return Math.round(((n - med) / med) * 100);
  };

  const tieneDesvio = (f: typeof base[number]) => columnas.some((c) => (desvioDe(f, c.key) ?? 0) <= DESVIO_ROJO);

  // El buscador, aparte de las píldoras: los contadores de las píldoras tienen que contar
  // sobre lo que el buscador dejó, si no dicen "Críticos (2)" y al tocarlo no aparece
  // ninguno porque esos dos no matchean lo que estás buscando.
  const buscados = useMemo(() => {
    const q = busca.trim().toLowerCase();
    if (!q) return base;
    return base.filter((f) => f.nombre.toLowerCase().includes(q) || f.nombreCompleto.toLowerCase().includes(q));
  }, [base, busca]);

  const conteos = useMemo(() => ({
    todos: buscados.length,
    aldia: buscados.filter((f) => f.semaforo === 'verde').length,
    atrasados: buscados.filter((f) => f.semaforo === 'amarillo').length,
    criticos: buscados.filter((f) => f.semaforo === 'rojo').length,
    desvio: buscados.filter(tieneDesvio).length,
  }), [buscados, medianas, columnas, edit]);

  const filas = useMemo(() => {
    const porFiltro = buscados.filter((f) => {
      if (filtro === 'aldia') return f.semaforo === 'verde';
      if (filtro === 'atrasados') return f.semaforo === 'amarillo';
      if (filtro === 'criticos') return f.semaforo === 'rojo';
      if (filtro === 'desvio') return tieneDesvio(f);
      return true;
    });
    return porFiltro.sort((a, b) => {
      // Por días: del más atrasado al más reciente, y "sin registro" arriba de todo — es
      // el peor caso, no el mejor, aunque no tenga número.
      if (orden === 'dias') {
        const da = a.dias === null ? Infinity : a.dias;
        const db = b.dias === null ? Infinity : b.dias;
        if (da !== db) return db - da;
      }
      // Del que más compra al que menos: la lista tiene que empezar por donde más pesa
      // cada punto de porcentaje.
      return b.monto - a.monto || a.nombre.localeCompare(b.nombre, 'es');
    });
  }, [buscados, filtro, orden, medianas, columnas, edit]);

  const cambios = useMemo(() => {
    const out: { id: string; nombre: string; sucursales: string[]; nombreCompleto: string; precios: Record<string, number> }[] = [];
    // Sobre `base` y no sobre `filas`: un precio tocado y después escondido por un filtro
    // sigue siendo un cambio pendiente. Si esto mirara la lista visible, cambiar de píldora
    // después de editar perdería las ediciones sin decir nada.
    // La lista va al final a propósito: así el endpoint ya tiene en la cola los cambios
    // hechos a mano cuando le toca repartirla, y una celda tocada a mano en el mismo
    // guardado le gana al reparto. Ver el comentario de repartirLista en la API.
    for (const f of [...base, listaUI]) {
      const precs: Record<string, number> = {};
      for (const col of columnas) {
        const e = escrito(f.id, col.key);
        if (e === undefined) continue;
        const n = e.trim() === '' ? 0 : Number(e);
        if (!Number.isFinite(n) || n < 0) continue;
        if (Math.round(n) === Math.round(guardado(f, col.key))) continue;
        precs[col.key] = Math.round(n);
      }
      if (Object.keys(precs).length) {
        out.push({ id: f.id, nombre: f.nombre, nombreCompleto: f.nombreCompleto, sucursales: f.sucursales.length ? f.sucursales : [f.sucursal], precios: precs });
      }
    }
    return out;
  }, [base, listaUI, columnas, edit]);

  const totalCeldas = cambios.reduce((a, c) => a + Object.keys(c.precios).length, 0);

  // ── Pisar las excepciones: alinear a todos con la lista ───────────────────────────
  //
  // Forzar no manda solo las celdas editadas: manda la lista ENTERA. "Pisar las
  // excepciones" quiere decir que después de guardar nadie que siga la lista tenga un
  // precio distinto al de ella, y eso no se consigue con las dos celdas que uno tocó —
  // la excepción de Pablito en crespa sobreviviría porque nadie tocó crespa, y para
  // alcanzarla habría que escribir otro número y volver atrás.
  //
  // Se arma sobre TODAS las claves y no sobre `columnas`: con el tilde del cajón apagado
  // las columnas KG no están en la grilla, y forzar se saltearía justo las tres celdas
  // que más excepciones tienen.
  const clavesTodas = useMemo(() => [
    ...ARTICULOS_UNIDAD.map((a) => a.key),
    ...KG_LABELS.map((k) => k.key),
    ...extras.map((e) => e.key),
  ], [extras]);

  const pedidoListaForzado = useMemo(() => {
    if (!forzarLista) return null;
    const precs: Record<string, number> = {};
    for (const k of clavesTodas) {
      const g = guardado(listaUI, k);
      if (g > 0) precs[k] = g;
    }
    // Lo que se está escribiendo ahora le gana a lo guardado.
    const editado = cambios.find((c) => c.id === ID_LISTA);
    if (editado) Object.assign(precs, editado.precios);
    return Object.keys(precs).length ? precs : null;
  }, [forzarLista, clavesTodas, listaUI, cambios]);

  // ── Qué va a pasar si guardás la lista, ANTES de guardarla ────────────────────────
  //
  // Guardar la lista le cambia el precio a clientes que no están tocados en pantalla, y la
  // primera vez se los cambia a TODOS los que la siguen —todavía no hay ninguna celda que
  // coincida con una lista que no existía, así que no hay ninguna excepción que respetar—.
  // Un guardado que mueve plata de gente que nadie nombró tiene que decirlo antes y no
  // después.
  //
  // Se calcula con la MISMA función que usa el servidor para repartir. Una cuenta parecida
  // hecha acá daría un número que a veces no coincide con lo que después pasa, y un aviso
  // que miente es peor que no tener aviso.
  const previoLista = useMemo(() => {
    const dela = pedidoListaForzado ?? cambios.find((c) => c.id === ID_LISTA)?.precios;
    if (!dela) return null;
    return repartirLista(dela, listaUI.fila, clientes, precios, { forzar: forzarLista });
  }, [cambios, pedidoListaForzado, forzarLista, listaUI, clientes, precios]);

  // ── A quiénes les va a pegar el aumento masivo ────────────────────────────────────
  //
  // Los marcados QUE ADEMÁS están en la lista, no todos los marcados. Se puede marcar tres
  // clientes, cambiar de píldora y que dos queden fuera de la vista: el botón diría
  // "Aplicar a seleccionados (3)" y aumentaría uno. El número de arriba y lo que pasa al
  // apretar tienen que ser el mismo número.
  //
  // Y la lista entra cuando el aumento va "a visibles". Tiene que entrar: si se le aplica
  // +5% a todos los clientes y la lista se queda en el precio viejo, los que la siguen
  // pasan a diferir de ella —o sea, se vuelven excepciones todos juntos— y el próximo
  // guardado de la lista les devolvería el precio de antes. Con los dos subiendo el mismo
  // porcentaje sobre la misma base y el mismo redondeo, siguen coincidiendo.
  //
  // Cuando hay clientes marcados no entra: ahí el aumento es para esos y nadie más.
  const alcance = useMemo(
    () => (marcados.size
      ? filas.filter((f) => marcados.has(f.id))
      : [...filas, ...(listaUI.fila ? [listaUI] : [])]),
    [filas, marcados, listaUI],
  );

  // ── Aumentar a varios de una ──────────────────────────────────────────────────────
  //
  // LLENA las casillas, no guarda. El precio es plata: se mira antes de confirmar, y el
  // botón de guardar sigue siendo el único punto de escritura. Es la misma regla que ya
  // seguía "copiar precios de otro cliente" en la ficha.
  //
  // Redondea a múltiplos de 10: un precio de $2.147 no se le cobra a nadie, y el que lo ve
  // en la factura pregunta de dónde salió.
  function aplicarPct() {
    const pct = Number(pctMasivo);
    if (!Number.isFinite(pct) || pct === 0) { setMsg({ ok: false, texto: 'Poné un porcentaje distinto de cero.' }); return; }
    if (!alcance.length) return;
    const nuevo = { ...edit };
    let tocadas = 0;
    for (const f of alcance) {
      for (const col of columnas) {
        const bse = Number(valor(f, col.key)) || 0;
        // Una casilla vacía queda vacía: aplicarle un porcentaje a un precio que no existe
        // inventaría un precio, y un precio inventado factura.
        if (bse <= 0) continue;
        nuevo[`${f.id}||${col.key}`] = String(Math.round((bse * (1 + pct / 100)) / 10) * 10);
        tocadas++;
      }
    }
    setEdit(nuevo);
    setMsg({ ok: true, texto: `${pct > 0 ? '+' : ''}${pct}% aplicado a ${tocadas} casillas de ${alcance.length} ${alcance.length === 1 ? 'cliente' : 'clientes'}. Revisalas y guardá.` });
  }

  // Sumar o sacar un cliente de la lista común. No toca ningún precio: lo único que
  // cambia es si el próximo guardado de la lista lo alcanza. Los precios que tiene hoy se
  // quedan como están, y el que recién entra sigue mostrando los suyos hasta que la lista
  // se guarde — que es cuando de verdad se decide pisarlos.
  // ── Entrar o salir de la lista, de a uno o de a muchos ────────────────────────────
  //
  // Una sola función para los dos botones —el de la fila y el de la barra de seleccionados—
  // y no una por cada uno. Son la misma operación: si mañana entrar a la lista tiene que
  // hacer algo más, hacerlo en dos lugares es hacerlo bien en uno.
  //
  // Va de a uno contra la planilla a propósito. Son cinco clientes, no quinientos, y un
  // PATCH por cliente deja claro cuál falló si falla uno; un lote a medias sobre Sheets
  // dejaría la mitad adentro sin saber cuál mitad.
  async function toggleListaIds(ids: string[], entra: boolean) {
    if (!ids.length) return;
    setGuardando(true); setMsg(null);
    const nombreDe = (id: string) => base.find((f) => f.id === id)?.nombreVisible || id;
    // Se guardan los IDS que fallaron y no sus nombres: dos clientes pueden mostrarse con
    // el mismo nombre corto, y entonces un fallo de uno taparía al otro en el recuento.
    const fallados: string[] = [];
    const hechos: string[] = [];
    for (const id of ids) {
      try {
        const r = await fetch('/api/admin/clientes-venta', {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id_control: id, lista_precio: entra ? 'SI' : '' }),
        });
        if (!r.ok) throw new Error((await r.json().catch(() => ({})))?.error || 'error');
        hechos.push(id);
      } catch { fallados.push(id); }
    }
    setGuardando(false);
    const n = hechos.length;
    const quien = n === 1 ? nombreDe(hechos[0]) : `${n} clientes`;
    if (fallados.length) {
      setMsg({ ok: false, texto: `No se pudo con ${fallados.map(nombreDe).join(', ')}.` + (n ? ` Sí con ${quien}.` : '') });
    } else {
      setMsg({ ok: true, texto: entra
        ? `${quien} ${n === 1 ? 'sigue' : 'siguen'} la lista común. Los precios NO cambiaron todavía: van a cambiar la próxima vez que guardes la lista, salvo los que tengan un precio distinto al de ella.`
        : `${quien} ${n === 1 ? 'salió' : 'salieron'} de la lista común. Se ${n === 1 ? 'queda' : 'quedan'} con los precios que ${n === 1 ? 'tiene' : 'tienen'} ahora.` });
      setMarcados(new Set());
    }
    router.refresh();
  }

  // De los marcados, quiénes pueden entrar y quiénes pueden salir. Los botones cuentan eso
  // y no los marcados: marcar cinco donde tres ya están adentro y leer "Pasar a la lista
  // común (5)" es el botón mintiendo sobre lo que va a hacer.
  const aLista = useMemo(() => {
    const ids = [...marcados];
    return {
      entran: ids.filter((id) => !idsLista.has(id)),
      salen: ids.filter((id) => idsLista.has(id)),
    };
  }, [marcados, idsLista]);

  async function guardar() {
    if (!cambios.length) return;
    // Se pregunta solo cuando la lista toca clientes que no están tocados a mano: ahí el
    // guardado hace algo que no se ve en pantalla. Si solo se editó la fila de la lista y
    // no alcanza a nadie, no hay nada que confirmar.
    if (previoLista && previoLista.destinos.length) {
      const n = previoLista.destinos.length;
      const r = previoLista.respetadas.length;
      const pis = previoLista.pisadas;
      // Las pisadas se nombran UNA POR UNA, con el precio que tenían y el que van a tener.
      // Forzar borra decisiones que alguien tomó a mano; "4 celdas" no deja ver cuáles ni
      // permite darse cuenta de que una de ellas era el precio negociado de alguien.
      const detalle = pis.slice(0, 12).map((x) => {
        const quien = base.find((f) => f.id === x.id_control)?.nombreVisible || x.id_control;
        const flecha = x.precioLista < x.precioCliente ? '  ◀ BAJA' : '';
        return `· ${quien} — ${etiqueta(x.producto)}: ${$(x.precioCliente)} → ${$(x.precioLista)}${flecha}`;
      }).join('\n');
      // Las que BAJAN, aparte y primero. Alinear con la lista no es lo mismo que aumentar:
      // a quien hoy cobra más que la lista, forzar le baja el precio. Es plata que se deja
      // de facturar, y es el único efecto de este botón que nadie espera al tocarlo.
      const bajan = pis.filter((x) => x.precioLista < x.precioCliente);
      const ok = window.confirm(
        `La lista común le va a cambiar el precio a ${n} ${n === 1 ? 'cliente' : 'clientes'} que la ${n === 1 ? 'sigue' : 'siguen'}.`
        + (bajan.length
          ? `\n\n⚠ A ${bajan.length === 1 ? 'UNA CELDA LE BAJA' : `${bajan.length} CELDAS LES BAJA`} EL PRECIO: hoy cobran más que la lista.`
          : '')
        + (pis.length
          ? `\n\nPISA ${pis.length} ${pis.length === 1 ? 'EXCEPCIÓN' : 'EXCEPCIONES'}:\n${detalle}`
            + (pis.length > 12 ? `\n… y ${pis.length - 12} más.` : '')
          : '')
        + (r ? `\n\n${r} ${r === 1 ? 'celda queda' : 'celdas quedan'} sin tocar por tener un precio distinto al de la lista.` : '')
        + `\n\nTodo queda registrado en el historial de precios, cliente por cliente.`,
      );
      if (!ok) return;
    }
    setGuardando(true); setMsg(null);
    try {
      const r = await fetch('/api/admin/precios/grilla', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          // Una entrada por sucursal: la hoja tiene una fila por sucursal y el precio va
          // igual en todas.
          forzar_lista: forzarLista,
          // Con forzar, el pedido de la lista lleva la lista entera y no solo lo editado.
          // Si además no se tocó ninguna celda de la lista, igual hay que mandarla: "pisar
          // las excepciones" sin cambiar ningún precio es alinear a todos con lo que la
          // lista ya dice, que es una operación válida y la más común de las dos.
          cambios: [
            ...cambios.map((c) => (c.id === ID_LISTA && pedidoListaForzado ? { ...c, precios: pedidoListaForzado } : c)),
            ...(pedidoListaForzado && !cambios.some((c) => c.id === ID_LISTA)
              ? [{ id: ID_LISTA, nombre: NOMBRE_LISTA, nombreCompleto: '', sucursales: [SUCURSAL_LISTA], precios: pedidoListaForzado }]
              : []),
          ].flatMap((c) => c.sucursales.map((suc) => ({
            id_control: c.id, nombre_cliente: c.nombreCompleto, sucursal_obs: suc, precios: c.precios,
          }))),
        }),
      });
      const j = await r.json();
      if (!r.ok && !j?.guardados) throw new Error(j?.error || 'No se pudo guardar.');
      if (j?.fallados?.length) {
        setMsg({ ok: false, texto: `Se guardaron ${j.guardados}, pero fallaron: ${j.fallados.map((x: any) => x.cliente).join(', ')}. Los que fallaron siguen con el precio viejo.` });
      } else {
        // Lo que repartió la lista se dice aparte: un guardado que terminó tocando
        // clientes que nadie nombró en pantalla tiene que decir a cuántos tocó, y cuántas
        // celdas dejó intactas por ser excepción. Si no, la lista mueve plata en silencio.
        const rep = Number(j?.repartidos) || 0;
        const resp = Array.isArray(j?.respetadas) ? j.respetadas.length : 0;
        const pis = Array.isArray(j?.pisadas) ? j.pisadas.length : 0;
        setMsg({ ok: true, texto: `✓ ${totalCeldas} ${totalCeldas === 1 ? 'precio guardado' : 'precios guardados'} en ${cambios.length} ${cambios.length === 1 ? 'cliente' : 'clientes'}.`
          + (rep ? ` La lista común bajó a ${rep} ${rep === 1 ? 'fila' : 'filas'} más.` : '')
          + (pis ? ` Se ${pis === 1 ? 'pisó 1 excepción' : `pisaron ${pis} excepciones`}: ${pis === 1 ? 'quedó' : 'quedaron'} con el precio de la lista. Está en el historial, cliente por cliente.` : '')
          + (resp ? ` ${resp} ${resp === 1 ? 'celda quedó' : 'celdas quedaron'} sin tocar por ser excepción.` : '') });
        setEdit({});
        setMarcados(new Set());
        // El tilde se apaga solo. Dejarlo prendido haría que el siguiente guardado —uno
        // cualquiera, de una celda— pisara todas las excepciones sin que nadie lo pidiera.
        setForzarLista(false);
      }
      router.refresh();
    } catch (e: any) {
      setMsg({ ok: false, texto: e?.message || 'No se pudo guardar.' });
    } finally { setGuardando(false); }
  }

  const etiqueta = (k: string) => columnas.find((c) => c.key === k)?.label
    || KG_LABELS.find((c) => c.key === k)?.label
    || ARTICULOS_UNIDAD.find((a) => a.key === k)?.label
    || k.replace(/_/g, ' ');

  const filaHistorial = historialDe ? base.find((f) => f.id === historialDe) : null;
  const hist = filaHistorial ? historialDeCliente(historial, filaHistorial.id, null) : null;

  // Todas las de la lista marcadas o ninguna: el checkbox del encabezado.
  const todasMarcadas = filas.length > 0 && filas.every((f) => marcados.has(f.id));

  const PILLS: { k: Filtro; label: string; punto?: string; borde?: string }[] = [
    { k: 'todos', label: 'Todos' },
    { k: 'aldia', label: `Al día <${DIAS_AMARILLO}d`, punto: '#16a34a' },
    { k: 'atrasados', label: `Atrasados +${DIAS_AMARILLO}d`, punto: '#eab308' },
    { k: 'criticos', label: `Críticos +${DIAS_ROJO}d`, punto: '#dc2626' },
    { k: 'desvio', label: `Con desvío >${Math.abs(DESVIO_ROJO)}%`, borde: '#FCA5A5' },
  ];

  return (
    <div style={{ paddingBottom: cambios.length ? '72px' : 0 }}>
      {/* Lo único que no se puede hacer con estilos en línea: el hover de las celdas vacías
          y el de los botones de fila. */}
      <style>{`
        .gp-vacia { border-color: transparent !important; background: transparent !important; }
        .gp-vacia:hover, .gp-vacia:focus { border-color: #CBD5E1 !important; background: #fff !important; }
        .gp-fila:hover { background: #F8FAFC; }
        .gp-fila:hover .gp-sticky { background: #F8FAFC !important; }
        /* El hover no puede borrar la marca de la lista: si al pasar el mouse la fila
           deja de verse verde, lo que uno mira es justo lo que pierde el dato. */
        .gp-lista:hover { background: #ECFDF3; }
        .gp-lista:hover .gp-sticky { background: #ECFDF3 !important; }
        .gp-pill:hover { background: #F1F5F9; }
      `}</style>

      {/* ── La barra de arriba ──────────────────────────────────────────────────────── */}
      <div className="card" style={{ marginBottom: '14px', padding: '12px 14px' }}>
        <div style={{ display: 'flex', gap: '14px', alignItems: 'center', flexWrap: 'wrap' }}>
          <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar cliente…"
            style={{ fontSize: '12.5px', padding: '7px 11px', width: '210px', borderRadius: '7px', border: '1px solid #E2E8F0' }} />

          <label style={{ fontSize: '12.5px', color: '#475569', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '6px' }}>
            <input type="checkbox" checked={verKg} onChange={(e) => setVerKgManual(e.target.checked)} />
            Ver precios por cajón
          </label>
          <label style={{ fontSize: '12.5px', color: '#475569', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '6px' }}>
            <input type="checkbox" checked={soloActivos} onChange={(e) => setSoloActivos(e.target.checked)} />
            Solo activos
          </label>

          <div style={{ marginLeft: 'auto', display: 'flex', gap: '7px', alignItems: 'center' }}>
            <span style={{ fontSize: '10px', color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '.04em' }}>
              Aumentar
            </span>
            <input type="number" step="0.5" value={pctMasivo} onChange={(e) => setPctMasivo(e.target.value)}
              placeholder="%" style={{ width: '72px', fontSize: '12.5px', padding: '7px 9px', textAlign: 'right', borderRadius: '7px', border: '1px solid #E2E8F0' }} />
            {/* Dice a cuántos le va a pegar ANTES de tocarlo. Un aumento masivo que se
                aplica a más clientes de los que uno creía se descubre revisando la tabla
                casilla por casilla, que es justo lo que este botón venía a evitar. */}
            <button type="button" className="btn" style={{ fontSize: '12.5px', padding: '7px 14px' }}
              onClick={aplicarPct} disabled={guardando || !alcance.length}>
              {marcados.size
                ? `Aplicar a seleccionados (${alcance.length})`
                : `Aplicar a visibles (${alcance.length})`}
            </button>
          </div>
        </div>

        {/* ── Lo que se puede hacer con los marcados ───────────────────────────────────
            Aparece solo cuando hay alguno. Sin esto, pasar cinco clientes a la lista común
            era abrir cinco filas y tocar cinco veces "propio". */}
        {marcados.size > 0 && (
          <div style={{
            display: 'flex', alignItems: 'center', gap: '9px', marginTop: '11px', flexWrap: 'wrap',
            padding: '8px 12px', borderRadius: '8px', background: '#F0FDF4', border: '1px solid #BBF7D0',
          }}>
            <span style={{ fontSize: '12.5px', fontWeight: 700, color: '#166534' }}>
              {marcados.size} {marcados.size === 1 ? 'marcado' : 'marcados'}
            </span>
            <button type="button" className="btn" disabled={guardando || !aLista.entran.length}
              onClick={() => toggleListaIds(aLista.entran, true)}
              style={{ fontSize: '12.5px', padding: '6px 13px' }}>
              Pasar a la lista común ({aLista.entran.length})
            </button>
            <button type="button" disabled={guardando || !aLista.salen.length}
              onClick={() => toggleListaIds(aLista.salen, false)}
              style={{
                fontSize: '12.5px', padding: '6px 13px', borderRadius: '7px', cursor: 'pointer',
                background: '#fff', color: '#166534', border: '1px solid #BBF7D0',
                opacity: aLista.salen.length ? 1 : 0.5,
              }}>
              Sacar de la lista ({aLista.salen.length})
            </button>
            <button type="button" onClick={() => setMarcados(new Set())} disabled={guardando}
              style={{ fontSize: '12px', background: 'none', border: 'none', color: '#15803d', cursor: 'pointer', marginLeft: 'auto' }}>
              Desmarcar todos
            </button>
          </div>
        )}

        {/* ── Las píldoras ─────────────────────────────────────────────────────────────
            El atajo a la pregunta que trae a esta pantalla: a quién hay que aumentarle.
            Antes había que leer el color de cada fila y acordarse de cuáles eran. */}
        <div style={{ display: 'flex', gap: '7px', marginTop: '11px', flexWrap: 'wrap' }}>
          {PILLS.map((p) => {
            const activa = filtro === p.k;
            const n = conteos[p.k];
            return (
              <button key={p.k} type="button" className="gp-pill" onClick={() => setFiltro(p.k)}
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer',
                  fontSize: '12px', fontWeight: activa ? 700 : 500, padding: '5px 12px', borderRadius: '999px',
                  background: activa ? '#2563EB' : '#fff',
                  color: activa ? '#fff' : '#475569',
                  border: `1px solid ${activa ? '#2563EB' : (p.borde || '#E2E8F0')}`,
                }}>
                {p.punto && <span style={{ width: '7px', height: '7px', borderRadius: '50%', background: activa ? '#fff' : p.punto }} />}
                {p.label} ({n})
              </button>
            );
          })}
        </div>
      </div>

      {msg && (
        <p style={{ margin: '0 0 10px', fontSize: '12px', padding: '7px 11px', borderRadius: '6px',
          background: msg.ok ? '#f0fdf4' : '#fef2f2', color: msg.ok ? '#166534' : '#b91c1c',
          border: `1px solid ${msg.ok ? '#bbf7d0' : '#fecaca'}` }}>{msg.texto}</p>
      )}

      {/* ── La tabla ────────────────────────────────────────────────────────────────── */}
      <div ref={cajaTabla} style={{ overflow: 'auto', maxHeight: '72vh', border: '1px solid #E2E8F0', borderRadius: '10px', background: '#fff' }}>
        <table style={{ borderCollapse: 'separate', borderSpacing: 0, fontSize: '12px', width: '100%' }}>
          <thead>
            <tr>
              {/* Pegado arriba Y a la izquierda: el z-index más alto de la tabla, si no al
                  scrollear en diagonal las celdas de precio le pasan por encima. */}
              <th style={{
                padding: '9px 10px', textAlign: 'left', position: 'sticky', top: 0, left: 0, zIndex: 4,
                background: '#F8FAFC', borderBottom: '1px solid #E2E8F0', borderRight: '1px solid #E2E8F0',
                width: '250px', minWidth: '250px',
              }}>
                {/* El orden cambia la pregunta: por facturación es "dónde pesa", por días
                    sin aumento es "a quién le debo uno". Las dos se miran acá. */}
                <button type="button"
                  onClick={() => setOrden((o) => (o === 'facturacion' ? 'dias' : 'facturacion'))}
                  title={orden === 'facturacion'
                    ? 'Ordenado por facturación. Tocá para ordenar por días sin aumento.'
                    : 'Ordenado por días sin aumento. Tocá para ordenar por facturación.'}
                  style={{
                    background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: '#334155',
                    fontSize: '10.5px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.04em',
                    display: 'inline-flex', alignItems: 'center', gap: '5px',
                  }}>
                  Cliente
                  <span style={{ fontSize: '9.5px', fontWeight: 600, color: '#2563EB', textTransform: 'none', letterSpacing: 0 }}>
                    ↓ {orden === 'facturacion' ? 'facturación' : 'días'}
                  </span>
                </button>
              </th>
              {columnas.map((col, i) => {
                const cambiaGrupo = i > 0 && columnas[i - 1].grupo !== col.grupo;
                return (
                  <th key={col.key} style={{
                    padding: '9px 10px', textAlign: 'right', whiteSpace: 'nowrap',
                    position: 'sticky', top: 0, zIndex: 2, background: '#F8FAFC',
                    borderBottom: '1px solid #E2E8F0',
                    borderLeft: cambiaGrupo ? '1px solid #CBD5E1' : undefined,
                  }}>
                    <span style={{ fontSize: '10.5px', fontWeight: 700, color: '#334155', textTransform: 'uppercase', letterSpacing: '.03em' }}>
                      {col.label}
                    </span>
                    {/* La referencia. Es el motivo por el que esta pantalla existe. */}
                    <span style={{ display: 'block', fontWeight: 400, fontSize: '10px', color: '#94a3b8', marginTop: '1px' }}>
                      Mediana {medianas[col.key] ? $(medianas[col.key]) : '—'}
                    </span>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {filas.length === 0 && (
              <tr><td colSpan={columnas.length + 1} style={{ padding: '26px', textAlign: 'center', color: '#94a3b8', fontSize: '12.5px' }}>
                Ningún cliente entra en este filtro.
              </td></tr>
            )}
            {/* ── La lista común, fija arriba de todo ──────────────────────────────────
                Un precio escrito una vez que baja a todos los que la siguen. Va acá
                adentro y no en una pantalla aparte porque lo que se quiere al tocarla es
                verla contra los precios de los demás: cuánto es "el precio común" solo
                quiere decir algo al lado de lo que paga cada uno.

                No pisa las excepciones. Al guardar, solo se actualizan los clientes cuya
                celda valía lo MISMO que la lista antes del cambio; el que tenía otra cosa
                la sigue teniendo, y se ve marcada en violeta más abajo. */}
            <tr>
              <td className="gp-sticky" style={{
                padding: '7px 10px', position: 'sticky', left: 0, zIndex: 1, background: '#F0FDF4',
                borderTop: '1px solid #F1F5F9', borderRight: '1px solid #E2E8F0',
                borderBottom: '2px solid #BBF7D0', width: '250px', minWidth: '250px',
              }}>
                <span style={{ display: 'block', fontSize: '12.5px', fontWeight: 800, color: '#166534' }}>
                  {NOMBRE_LISTA}
                </span>
                <span style={{ display: 'block', fontSize: '10.5px', color: '#15803d' }}>
                  {idsLista.size === 0
                    ? 'todavía no la sigue nadie'
                    : `${idsLista.size} ${idsLista.size === 1 ? 'cliente la sigue' : 'clientes la siguen'}`}
                </span>
                {previoLista && (
                  <span style={{ display: 'block', fontSize: '10px', marginTop: '2px', fontWeight: 700, color: previoLista.pisadas.length ? '#7c3aed' : '#1d4ed8' }}>
                    al guardar: {previoLista.destinos.length} {previoLista.destinos.length === 1 ? 'cliente' : 'clientes'}
                    {previoLista.pisadas.length > 0 && `, pisa ${previoLista.pisadas.length} exc.`}
                    {previoLista.respetadas.length > 0 && `, respeta ${previoLista.respetadas.length} exc.`}
                  </span>
                )}
                {/* ── Pisar las excepciones, por esta vez ──────────────────────────────
                    Aparece solo si hay alguna excepción que pisar: un tilde que no hace
                    nada invita a probarlo para ver qué hace, y lo que hace es irreversible
                    salvo yendo al historial. Al tildarlo, la lista entera —no solo lo que
                    estés editando— baja a todos los que la siguen. */}
                {idsLista.size > 0 && (
                  <label title="Alinea a TODOS los que siguen la lista con el precio de la lista, incluidas las celdas que hoy tienen otro precio. Vale solo para este guardado: después se apaga."
                    style={{ display: 'flex', alignItems: 'center', gap: '5px', marginTop: '4px', cursor: 'pointer' }}>
                    <input type="checkbox" checked={forzarLista} disabled={guardando}
                      onChange={(e) => setForzarLista(e.target.checked)} />
                    <span style={{ fontSize: '10.5px', fontWeight: forzarLista ? 700 : 500, color: forzarLista ? '#7c3aed' : '#64748b' }}>
                      pisar las excepciones
                    </span>
                  </label>
                )}
              </td>
              {columnas.map((col, i) => {
                const v = valor(listaUI, col.key);
                const bse = guardado(listaUI, col.key);
                const n = Number(v) || 0;
                const tocada = escrito(ID_LISTA, col.key) !== undefined && Math.round(n) !== Math.round(bse);
                const vacia = !v || n <= 0;
                const cambiaGrupo = i > 0 && columnas[i - 1].grupo !== col.grupo;
                return (
                  <td key={col.key} style={{
                    padding: '5px 8px', textAlign: 'right', background: '#F0FDF4',
                    borderTop: '1px solid #F1F5F9', borderBottom: '2px solid #BBF7D0',
                    borderLeft: cambiaGrupo ? '1px solid #CBD5E1' : undefined,
                  }}>
                    <input type="number" min="0" value={v} placeholder="—"
                      title={`Precio común de ${col.label}. Al guardar baja a los clientes que siguen la lista y tienen hoy el precio viejo de la lista.`}
                      onChange={(e) => setEdit((p) => ({ ...p, [`${ID_LISTA}||${col.key}`]: e.target.value }))}
                      disabled={guardando}
                      style={{
                        width: '84px', textAlign: vacia && !tocada ? 'center' : 'right',
                        fontSize: '12.5px', padding: '5px 7px', borderRadius: '6px',
                        border: `1px solid ${tocada ? '#2563EB' : '#BBF7D0'}`,
                        background: tocada ? '#EFF6FF' : '#fff',
                        color: '#0f172a', fontWeight: tocada ? 800 : 700,
                      }} />
                    {tocada && bse > 0 && (
                      <span style={{ display: 'block', fontSize: '10px', fontWeight: 700, marginTop: '1px', color: n > bse ? '#166534' : '#b45309' }}>
                        {n > bse ? '▲' : '▼'} {Math.round(((n - bse) / bse) * 1000) / 10}%
                      </span>
                    )}
                  </td>
                );
              })}
            </tr>

            {filas.map((f) => {
              const c = COLOR[f.semaforo];
              // Los de la lista común, con el fondo marcado. Saber quién la sigue decide si
              // a ese cliente se le toca el precio acá o arriba, en la fila de la lista, y
              // leerlo en la palabra "común" de la celda del nombre obliga a mirar fila por
              // fila. El fondo se ve sin leer.
              //
              // Un verde muy lavado a propósito: las celdas ya usan color para el desvío
              // (rojo y ámbar) y para las excepciones (violeta). Un verde fuerte acá
              // competiría con eso y la tabla pasaría a tener cuatro cosas gritando.
              const enLista = idsLista.has(f.id);
              const fondoFila = enLista ? '#F6FDF9' : undefined;
              return (
                <tr key={f.id} className={enLista ? 'gp-fila gp-lista' : 'gp-fila'}
                  style={{ opacity: f.inactivo ? 0.55 : 1, background: fondoFila }}>
                  <td className="gp-sticky" style={{
                    padding: '7px 10px', position: 'sticky', left: 0, zIndex: 1,
                    background: fondoFila || '#fff',
                    borderLeft: enLista ? '3px solid #86EFAC' : undefined,
                    borderTop: '1px solid #F1F5F9', borderRight: '1px solid #E2E8F0',
                    width: '250px', minWidth: '250px',
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '9px' }}>
                      <input type="checkbox" checked={marcados.has(f.id)} style={{ flexShrink: 0 }}
                        onChange={(e) => setMarcados((p) => { const n = new Set(p); e.target.checked ? n.add(f.id) : n.delete(f.id); return n; })} />
                      <div style={{ minWidth: 0, flex: 1 }}>
                        {/* El nombre abre la ficha y el badge abre el historial: los dos
                            links de antes ocupaban un renglón más por fila, en una tabla
                            donde la altura de fila es lo que decide cuántos clientes
                            entran en una pantalla. */}
                        <Link href={`/admin/clientes-venta?cliente=${encodeURIComponent(f.id)}`}
                          title={f.nombre !== f.nombreVisible ? `${f.nombre}\n\nAbrir la ficha` : 'Abrir la ficha'}
                          style={{
                            display: 'block', fontSize: '12.5px', fontWeight: 700, color: '#0f172a',
                            textDecoration: 'none', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
                          }}>
                          {f.nombreVisible}
                        </Link>
                        <span style={{ display: 'block', fontSize: '10.5px', color: '#94a3b8', whiteSpace: 'nowrap' }}>
                          {f.monto > 0 ? `${montoCorto(f.monto)} (${diasVolumen}d)` : 'sin ventas'}
                          {' · '}
                          {/* Entrar y salir de la lista se decide mirando la fila del
                              cliente, que es donde se ve cuánto pesa y qué precios tiene.
                              En una pantalla aparte habría que acordarse de los dos. */}
                          <button type="button"
                            onClick={() => toggleListaIds([f.id], !idsLista.has(f.id))}
                            title={idsLista.has(f.id)
                              ? 'Sigue la lista común. Tocá para sacarlo: se queda con los precios que tiene.'
                              : 'Tiene precios propios. Tocá para que siga la lista común.'}
                            style={{
                              background: 'none', border: 'none', padding: 0, cursor: 'pointer',
                              fontSize: '10.5px', fontWeight: idsLista.has(f.id) ? 700 : 400,
                              color: idsLista.has(f.id) ? '#166534' : '#cbd5e1',
                            }}>
                            {idsLista.has(f.id) ? 'común' : 'propio'}
                          </button>
                        </span>
                      </div>
                      <button type="button" onClick={() => { setHistorialDe(f.id); setCopiado(false); }}
                        title={f.dias === null
                          ? 'Sin aumento registrado de rúcula o lechuga. Ver el historial.'
                          : `${f.dias} días desde el último aumento de rúcula o lechuga`
                            + (f.ultimoPct ? `, del ${Math.round(f.ultimoPct * 10) / 10}% promedio (${fmtDia(f.ultimaFecha)})` : '')
                            + '. Ver el historial.'}
                        style={{
                          flexShrink: 0, cursor: 'pointer', fontSize: '11px', fontWeight: 700,
                          padding: '3px 9px', borderRadius: '999px', minWidth: '40px',
                          background: c.bg, color: c.fg, border: `1px solid ${c.borde}`,
                          lineHeight: 1.25,
                        }}>
                        {f.dias === null ? 'S/D' : `${f.dias}d`}
                        {/* De cuánto fue ese último aumento. "60d" solo dice que hace mucho
                            que no se toca; con el "+8%" al lado se sabe además si lo último
                            fue un ajuste de nada o uno de verdad, que es lo que decide si
                            hay que volver a aumentar o todavía no. */}
                        {f.ultimoPct ? (
                          <span style={{ display: 'block', fontSize: '9.5px', fontWeight: 600, opacity: 0.85 }}>
                            +{Math.round(f.ultimoPct * 10) / 10}%
                          </span>
                        ) : null}
                      </button>
                    </div>
                  </td>

                  {columnas.map((col, i) => {
                    const v = valor(f, col.key);
                    const bse = guardado(f, col.key);
                    const n = Number(v) || 0;
                    const tocada = escrito(f.id, col.key) !== undefined && Math.round(n) !== Math.round(bse);
                    const dev = desvioDe(f, col.key);
                    const vacia = !v || n <= 0;
                    const cambiaGrupo = i > 0 && columnas[i - 1].grupo !== col.grupo;
                    // Una celda de un cliente de la lista que NO vale lo que la lista: eso
                    // es una excepción, y la lista no la va a pisar. No hace falta
                    // registrarla en ningún lado — el dato ya está en el precio.
                    const excepcion = idsLista.has(f.id)
                      && esExcepcion(bse, guardado(listaUI, col.key));

                    // Una casilla tocada manda sobre el desvío: lo que importa en ese
                    // momento es qué estás por guardar, no cómo quedó contra la mediana.
                    let borde = '#E2E8F0', fondo = '#fff';
                    if (tocada) { borde = '#2563EB'; fondo = '#EFF6FF'; }
                    else if (excepcion) { borde = '#C4B5FD'; fondo = '#F5F3FF'; }
                    else if (dev !== null && dev <= DESVIO_ROJO) { borde = '#FCA5A5'; fondo = '#FEF2F2'; }
                    else if (dev !== null && dev <= DESVIO_AMBAR) { borde = '#FCD34D'; fondo = '#FFFBEB'; }

                    return (
                      <td key={col.key} style={{
                        padding: '5px 8px', textAlign: 'right', borderTop: '1px solid #F1F5F9',
                        borderLeft: cambiaGrupo ? '1px solid #CBD5E1' : undefined,
                      }}>
                        <input type="number" min="0" value={v}
                          className={vacia && !tocada ? 'gp-vacia' : undefined}
                          placeholder="—"
                          onChange={(e) => setEdit((p) => ({ ...p, [`${f.id}||${col.key}`]: e.target.value }))}
                          disabled={guardando}
                          style={{
                            width: '84px', textAlign: vacia && !tocada ? 'center' : 'right',
                            fontSize: '12.5px', padding: '5px 7px', borderRadius: '6px',
                            border: `1px solid ${borde}`, background: fondo,
                            color: '#0f172a', fontWeight: tocada ? 700 : 500,
                          }} />
                        {/* Debajo, una sola línea. Tocada: cuánto cambia contra lo guardado.
                            Sin tocar: cuánto se despega de la mediana. Nunca las dos. */}
                        {tocada && bse > 0 ? (
                          <span style={{ display: 'block', fontSize: '10px', fontWeight: 700, marginTop: '1px', color: n > bse ? '#166534' : '#b45309' }}>
                            {n > bse ? '▲' : '▼'} {Math.round(((n - bse) / bse) * 1000) / 10}%
                          </span>
                        ) : excepcion ? (
                          <span title={`La lista dice ${$(guardado(listaUI, col.key))}. Este precio quedó aparte, así que guardar la lista no lo toca. Para que vuelva a seguirla, poné el mismo número que la lista.`}
                            style={{ display: 'block', fontSize: '10px', marginTop: '1px', fontWeight: 700, color: '#7c3aed' }}>
                            excepción
                          </span>
                        ) : !tocada && dev !== null && dev !== 0 ? (
                          <span title={`${dev > 0 ? 'Arriba' : 'Abajo'} de la MEDIANA de la columna (${$(medianas[col.key] || 0)}), que es el precio del medio de todos los clientes. No es el promedio: un precio muy fuera de línea corre el promedio y no la mediana.`}
                            style={{
                            display: 'block', fontSize: '10px', marginTop: '1px',
                            fontWeight: dev <= DESVIO_AMBAR ? 700 : 500,
                            color: dev <= DESVIO_ROJO ? '#dc2626' : dev <= DESVIO_AMBAR ? '#b45309' : '#16a34a',
                          }}>
                            {dev < 0 ? '▼' : '▲'} {dev > 0 ? '+' : ''}{dev}%
                          </span>
                        ) : !tocada && dev === 0 ? (
                          <span style={{ display: 'block', fontSize: '10px', marginTop: '1px', color: '#cbd5e1' }}>=</span>
                        ) : (
                          <span style={{ display: 'block', fontSize: '10px', marginTop: '1px' }}>&nbsp;</span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Marcar toda la lista de una. Va abajo y no en el encabezado: el encabezado está
          pegado arriba y un checkbox ahí se toca sin querer al scrollear. */}
      {filas.length > 0 && (
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', marginTop: '9px', fontSize: '11.5px', color: '#64748b', cursor: 'pointer' }}>
          <input type="checkbox" checked={todasMarcadas}
            onChange={(e) => setMarcados(e.target.checked ? new Set(filas.map((f) => f.id)) : new Set())} />
          Marcar los {filas.length} de la lista
        </label>
      )}

      {/* ── La barra de guardar ─────────────────────────────────────────────────────────
          Flotante y abajo: con 16 clientes y diez columnas, el botón al pie de la tabla
          quedaba fuera de pantalla justo cuando había cambios para guardar. */}
      {cambios.length > 0 && (
        <div style={{
          position: 'fixed', left: 0, right: 0, bottom: 0, zIndex: 40,
          background: '#0f172a', color: '#fff', padding: '12px 20px',
          display: 'flex', alignItems: 'center', gap: '14px', flexWrap: 'wrap',
          boxShadow: '0 -4px 16px rgba(15,23,42,.18)',
        }}>
          <strong style={{ fontSize: '13.5px' }}>
            {totalCeldas} {totalCeldas === 1 ? 'precio modificado' : 'precios modificados'}
          </strong>
          <span style={{ fontSize: '12px', color: '#94a3b8' }}>
            en {cambios.length} {cambios.length === 1 ? 'cliente' : 'clientes'}
          </span>
          <div style={{ marginLeft: 'auto', display: 'flex', gap: '9px', alignItems: 'center' }}>
            <button type="button" onClick={() => { setEdit({}); setMsg(null); }} disabled={guardando}
              style={{ fontSize: '12.5px', padding: '7px 14px', background: 'none', border: '1px solid #475569', borderRadius: '7px', cursor: 'pointer', color: '#cbd5e1' }}>
              Descartar
            </button>
            <button type="button" onClick={guardar} disabled={guardando}
              style={{ fontSize: '12.5px', fontWeight: 700, padding: '7px 16px', background: '#2563EB', border: 'none', borderRadius: '7px', cursor: 'pointer', color: '#fff' }}>
              {guardando ? 'Guardando…' : 'Guardar cambios'}
            </button>
          </div>
        </div>
      )}

      {/* ── El historial de un cliente ──────────────────────────────────────────────────
          Marcos: «que los clientes tengan un historial de aumentos para ver, por si se
          quejan, poder decirles las subas que hicimos». El botón de copiar es el punto: la
          conversación es por WhatsApp o por mail, y lo que hace falta es el texto, no una
          tabla que haya que transcribir. */}
      {filaHistorial && hist && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.35)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px', zIndex: 50 }}
          onClick={() => setHistorialDe(null)}>
          <div className="card" style={{ maxWidth: '620px', width: '100%', maxHeight: '80vh', overflowY: 'auto', background: 'white' }}
            onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '8px' }}>
              <p className="card-title" style={{ margin: 0 }}>Aumentos de {filaHistorial.nombreVisible}</p>
              <button type="button" onClick={() => setHistorialDe(null)}
                style={{ background: 'none', border: 'none', fontSize: '12px', color: '#2563eb', cursor: 'pointer' }}>Cerrar</button>
            </div>

            {hist.tandas.length === 0 ? (
              <p style={{ margin: '8px 0 0', fontSize: '12.5px', color: '#6b7280', lineHeight: 1.5 }}>
                No hay aumentos registrados. El historial se empezó a llenar en septiembre de 2026: antes de eso los
                precios se cambiaban sin dejar rastro, así que esto no quiere decir que nunca se le haya aumentado.
              </p>
            ) : (
              <>
                <p style={{ margin: '3px 0 10px', fontSize: '11.5px', color: '#6b7280', lineHeight: 1.5 }}>
                  {hist.subas} {hist.subas === 1 ? 'suba registrada' : 'subas registradas'} desde el {fmtDia(hist.desde)}
                  {hist.acumuladoRucula !== null && (
                    <> · la rúcula acumula <strong style={{ color: '#166534' }}>{hist.acumuladoRucula > 0 ? '+' : ''}{hist.acumuladoRucula}%</strong></>
                  )}
                  . El historial arranca en septiembre de 2026: lo anterior no quedó asentado.
                </p>

                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
                  <tbody>
                    {hist.tandas.map((t) => (
                      <tr key={t.fecha} style={{ borderTop: '1px solid #f3f4f6' }}>
                        <td style={{ padding: '5px 8px 5px 0', whiteSpace: 'nowrap', verticalAlign: 'top', fontWeight: 600 }}>
                          {fmtDia(t.fecha)}
                          <span style={{ display: 'block', fontSize: '10.5px', fontWeight: 700, color: t.subio ? '#166534' : '#b45309' }}>
                            {t.pctPromedio > 0 ? '+' : ''}{t.pctPromedio}%
                          </span>
                        </td>
                        <td style={{ padding: '5px 0', fontSize: '11.5px', color: '#4b5563', lineHeight: 1.5 }}>
                          {t.productos.map((p) => (
                            <span key={p.producto} style={{ display: 'block' }}>
                              {etiqueta(p.producto)} {$(p.anterior)} → {$(p.nuevo)}{' '}
                              <span style={{ color: p.variacionPct > 0 ? '#166534' : '#b45309' }}>
                                ({p.variacionPct > 0 ? '+' : ''}{p.variacionPct}%)
                              </span>
                            </span>
                          ))}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>

                <button type="button" className="btn secondary" style={{ fontSize: '12px', marginTop: '12px' }}
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(
                        textoParaCliente(hist, filaHistorial.nombreCompleto || filaHistorial.nombre, etiqueta),
                      );
                      setCopiado(true); setTimeout(() => setCopiado(false), 2500);
                    } catch { setCopiado(false); }
                  }}>
                  {copiado ? '✓ Copiado' : 'Copiar para mandarle al cliente'}
                </button>
                <p style={{ margin: '5px 0 0', fontSize: '10.5px', color: '#9ca3af', lineHeight: 1.45 }}>
                  Copia los hechos —fechas, precios de ida y vuelta, porcentajes— y nada más. El argumento lo ponés vos,
                  que sabés a quién le estás escribiendo.
                </p>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
