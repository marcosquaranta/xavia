'use client';
import React, { useState, useMemo, useRef } from 'react';
import { calcularValorizacionMes } from '@/lib/valorizacionStock';
import { emparejarHistoricos, usoHistoricoDe } from '@/lib/usosHistoricos';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import type { Articulo, StockMes, Lote, Movimiento, VentaDia, PrecioVenta, ClienteVenta, Gasto } from '@/lib/types';
import { MEDIOS_PAGO } from '@/lib/types';
import { calcularDriversMes, calcularUsoReferencia, categoriaSinUsoTeorico, usoTeoricoDeArticulo, DRIVERS } from '@/lib/usoTeorico';
import { analizarDesviosDeUso, UMBRAL_PCT } from '@/lib/destacadosStock';
import { matchArticuloPorTexto } from '@/lib/matchArticulo';
import { UNIDADES_MEDIDA } from '@/lib/articulos';

function copiarTSV(filas: (string | number)[][]) {
  const texto = filas.map((f) => f.join('\t')).join('\n');
  if (navigator.clipboard) navigator.clipboard.writeText(texto).catch(() => {});
}

const MESES = ['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'];

// Orden fijo de categorías pedido explícitamente (no alfabético) — lo que no está en esta
// lista se muestra al final, alfabético. Comparación sin tildes/mayúsculas para no
// depender de cómo esté tipeada la categoría en la planilla.
const ORDEN_CATEGORIAS = ['Acido','Packaging','Cajones Plasticos','Espuma Fenolica','Fertilizantes','Fletes','Foliares','Semillas','Energia + Agua','Insumos Limpieza','Cultivos de Reventa','Varios'];
function normalizarCategoria(s: string) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
}
const ORDEN_CATEGORIAS_NORM = ORDEN_CATEGORIAS.map(normalizarCategoria);

interface Props {
  articulos: Articulo[]; stocks: StockMes[]; lotes: Lote[];
  siembras: Movimiento[]; // solo los movimientos de siembra: es lo que usa el uso teórico
  ventas: VentaDia[]; precios: PrecioVenta[]; clientes: ClienteVenta[];
  gastosSugeridos: Gasto[]; usuario: string;
  // El mes en curso lo calcula el servidor: ver el comentario de arriba.
  anioActual: number;
  mesActual: number;
}

function num(v: any) { const n = Number(v); return isNaN(n) ? 0 : n; }

// ══ Carga masiva (Compras o Stock final): pegar filas "Artículo <tab/coma/espacios> Cantidad" ══
function parseNumero(s: string): number {
  let t = String(s || '').trim().replace(/[^\d.,-]/g, '');
  if (t.includes(',') && t.includes('.')) t = t.replace(/\./g, '').replace(',', '.');
  else if (t.includes(',')) t = t.replace(',', '.');
  const n = parseFloat(t);
  return isNaN(n) ? NaN : n;
}
interface FilaPreview { linea: string; nombreDetectado: string; cantidad: number; id_articulo: string }
function parsearPegado(texto: string, articulos: Articulo[]): FilaPreview[] {
  const lineas = texto.split('\n').map((l) => l.trim()).filter(Boolean);
  return lineas.map((linea) => {
    let partes = linea.split('\t').map((s) => s.trim()).filter(Boolean);
    if (partes.length < 2) partes = linea.split(',').map((s) => s.trim()).filter(Boolean);
    if (partes.length < 2) partes = linea.split(/\s{2,}/).map((s) => s.trim()).filter(Boolean);
    let nombreRaw = '', cantidadRaw = '';
    if (partes.length >= 2) {
      cantidadRaw = partes[partes.length - 1];
      nombreRaw = partes.slice(0, -1).join(' ');
    } else {
      const m = /^(.*?)[\s:–-]+([\d.,]+)\s*$/.exec(linea);
      if (m) { nombreRaw = m[1]; cantidadRaw = m[2]; } else { nombreRaw = linea; }
    }
    const cantidad = parseNumero(cantidadRaw);
    const art = matchArticuloPorTexto(nombreRaw, articulos);
    return { linea, nombreDetectado: nombreRaw, cantidad: isNaN(cantidad) ? 0 : cantidad, id_articulo: art?.id_articulo || '' };
  });
}

function fmt(n: number, maxFrac = 3) { return n.toLocaleString('es-AR', { maximumFractionDigits: maxFrac }); }

// Los estados —:hover, :focus— no se pueden escribir con style={}, y son justamente lo que
// hace que un campo editable se vea como un número hasta que alguien lo va a tocar. Por eso
// esto es CSS y no estilos inline como el resto del archivo.
const CSS_TABLA = `
.stk-tbl { width: 100%; border-collapse: collapse; font-size: 12.5px; min-width: 860px; table-layout: fixed; }
.stk-tbl th { font-weight: 600; font-size: 10px; letter-spacing: .4px; text-transform: uppercase;
  color: #9ca3af; padding: 0 8px 5px; vertical-align: bottom; white-space: nowrap; }
.stk-bloques th { font-size: 9.5px; color: #c4c8cf; padding-bottom: 2px; text-align: left; }
.stk-bloques th.stk-sep { text-align: left; }
.stk-tbl td { padding: 7px 8px; vertical-align: top; }
.stk-fila td { border-top: 1px solid #f4f5f7; }
.stk-pend td { background: #fefce8; }
.stk-art { text-align: left; min-width: 220px; }
.stk-num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; overflow-wrap: break-word; }
/* Separador solo ENTRE bloques. Una línea por columna es una grilla de Excel: el ojo la
   recorre toda igual y no queda nada agrupado. */
.stk-sep { border-left: 1px solid #e8eaed; }
/* La linea de abajo (mes pasado, % s/ teorico, cierre anterior) PUEDE cortarse. Con nowrap
   se desbordaba de su columna y se metia encima de la de al lado, que es lo que hacia ver la
   tabla torcida aunque los numeros estuvieran bien. */
.stk-sub { display: block; font-size: 10px; font-weight: 400; margin-top: 1px; white-space: normal; line-height: 1.25; }
.stk-sub-total td { border-top: 2px solid #e5e7eb; font-size: 11px; color: #6b7280; font-weight: 700; padding-top: 7px; }
/* Campo editable: se ve como texto, el marco aparece recién al apuntarlo. */
.stk-in { width: 100%; text-align: right; font-size: 12.5px; font-variant-numeric: tabular-nums;
  color: #111827; background: transparent; border: 1px solid transparent; border-radius: 4px;
  padding: 2px 5px; font-family: inherit; }
.stk-in::placeholder { color: #d1d5db; }
.stk-in:hover { border-color: #e5e7eb; background: #fff; }
.stk-in:focus, .stk-in-on { border-color: #2563eb; background: #fff; outline: none; }
.stk-in::-webkit-outer-spin-button, .stk-in::-webkit-inner-spin-button { -webkit-appearance: none; margin: 0; }
.stk-in[type=number] { -moz-appearance: textfield; }
.stk-lapiz { opacity: 0; background: none; border: none; cursor: pointer; font-size: 11px;
  padding: 0; line-height: 1; transition: opacity .1s; }
.stk-edit:hover .stk-lapiz, .stk-lapiz:focus { opacity: 1; }
`;

// ── Que medio de pago es una tarjeta de credito ───────────────────────────────────────
//
// Una compra pagada con tarjeta se carga dos veces sin que nada avise: una acá, articulo por
// articulo, y otra cuando el resumen del mes entra como un solo gasto por el total. Las dos
// son plausibles, ninguna es un error por si misma, y el doble conteo recien aparece en el
// resultado del mes como "los insumos se fueron al doble".
//
// Por el nombre y no por el dato, a diferencia de lo que hace el editor de cuentas: aca no
// hay saldos a mano para mirarles el signo, solo la lista de medios de pago. Si algun dia hay
// otra tarjeta, va en esta lista.
const TARJETAS = ['visa', 'mastercard', 'amex', 'tarjeta'];
const esTarjeta = (medio: string): boolean => {
  const m = String(medio || '').toLowerCase();
  return !!m && TARJETAS.some((t) => m.includes(t));
};

export default function StocksManager({ articulos, stocks, lotes, siembras, ventas, precios, clientes, gastosSugeridos, usuario, anioActual, mesActual }: Props) {
  const router = useRouter();
  const [anio, setAnio] = useState(anioActual);
  const [mes, setMes] = useState(mesActual);
  const [vista, setVista] = useState<'carga' | 'informe' | 'valorizado'>('carga');
  const [saving, setSaving] = useState<string | null>(null);
  const [errorGuardado, setErrorGuardado] = useState<string | null>(null);
  const [editValues, setEditValues] = useState<Record<string, { ini: string; comp: string; fin: string; precio: string; notas: string }>>({});
  const [mostrarUsos, setMostrarUsos] = useState(false);
  const [copiado, setCopiado] = useState<string | null>(null);
  function copiarConAviso(filas: (string | number)[][], aviso: string) {
    copiarTSV(filas);
    setCopiado(aviso);
    setTimeout(() => setCopiado(null), 2000);
  }

  // Crear artículo nuevo desde la sugerencia de compra (Gastos), cuando no está en la lista
  const [creandoArticuloPara, setCreandoArticuloPara] = useState<string | null>(null);
  const [nuevoArt, setNuevoArt] = useState({ articulo: '', categoria: '', unidad_medida: '' });
  const [guardandoArt, setGuardandoArt] = useState(false);

  // Carga masiva de compras / stock final
  const [mostrarCarga, setMostrarCarga] = useState(false);
  const [campoCarga, setCampoCarga] = useState<'compras' | 'stock_final'>('compras');
  const [pegado, setPegado] = useState('');
  const [filasCarga, setFilasCarga] = useState<FilaPreview[] | null>(null);
  const [guardandoMasivo, setGuardandoMasivo] = useState(false);
  const [resultadoMasivo, setResultadoMasivo] = useState<string | null>(null);

  function analizarPegado() {
    setFilasCarga(parsearPegado(pegado, artActivos));
    setResultadoMasivo(null);
  }
  function actualizarFilaCarga(i: number, patch: Partial<FilaPreview>) {
    setFilasCarga((prev) => prev ? prev.map((f, j) => j === i ? { ...f, ...patch } : f) : prev);
  }
  function quitarFilaCarga(i: number) {
    setFilasCarga((prev) => prev ? prev.filter((_, j) => j !== i) : prev);
  }
  async function confirmarCargaMasiva() {
    if (!filasCarga) return;
    const items = filasCarga.filter((f) => f.id_articulo && f.cantidad >= 0).map((f) => ({ id_articulo: f.id_articulo, compras: f.cantidad }));
    if (!items.length) return;
    setGuardandoMasivo(true);
    try {
      const res = await fetch('/api/stocks/compras-masivas', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ anio, mes, items, campo: campoCarga }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || 'Error');
      setResultadoMasivo(`✓ ${j.actualizados} actualizados, ${j.creados} nuevos.`);
      setFilasCarga(null); setPegado('');
      router.refresh();
    } catch (err: any) {
      setResultadoMasivo('Error: ' + (err.message || 'no se pudo guardar'));
    } finally {
      setGuardandoMasivo(false);
    }
  }

  // Ingresar compra puntual de un artículo — crea el Gasto (categoría insumos) y suma la
  // cantidad a "Compras" de este mes en un solo paso, pidiendo cantidad, precio unitario
  // y medio de pago (obligatorio: sin medio de pago no deja confirmar). Una sola entrada:
  // el botón "Cargar compra" de arriba de todo, donde se elige el artículo. Antes había
  // además un 🛒 por fila con su propio panel — dos caminos al mismo lugar, y en la fila
  // convivía con un campo "Compras" editable que hacía lo mismo pero SIN medio de pago.
  // Las compras se cargan desde el boton grande de arriba; en la lista solo se ven. Este
  // estado es para corregir a mano lo ya cargado de un articulo en el mes.
  const [editandoCompras, setEditandoCompras] = useState<string | null>(null);
  const [compraGeneral, setCompraGeneral] = useState(false);
  const [compraGeneralArticulo, setCompraGeneralArticulo] = useState('');
  const [compraCantidad, setCompraCantidad] = useState('');
  const [compraPrecio, setCompraPrecio] = useState('');
  const [compraMedioPago, setCompraMedioPago] = useState('');
  // La fecha de la compra. Antes no se preguntaba y el gasto quedaba con la fecha de HOY:
  // cargando una compra de septiembre en octubre, el stock iba a septiembre y el gasto a
  // octubre. El costo del mes y el saldo de la cuenta quedaban cada uno en un mes distinto.
  const [compraFecha, setCompraFecha] = useState('');
  const [compraDetalle, setCompraDetalle] = useState('');
  // A 30 días: el costo es de este mes, la plata sale después.
  const [compraPendiente, setCompraPendiente] = useState(false);
  const [compraProveedor, setCompraProveedor] = useState('');
  const [compraVencimiento, setCompraVencimiento] = useState('');
  const [guardandoCompra, setGuardandoCompra] = useState(false);
  const [errorCompra, setErrorCompra] = useState<string | null>(null);

  // El último día del mes que se está cargando: es el default razonable para una compra que
  // se registra al cerrar, y nunca cae fuera del mes al que va el stock.
  const ultimoDiaDelMes = `${anio}-${String(mes).padStart(2, '0')}-${String(new Date(anio, mes, 0).getDate()).padStart(2, '0')}`;

  function resetFormCompra() {
    setCompraCantidad(''); setCompraPrecio(''); setCompraMedioPago(''); setErrorCompra(null);
    setCompraFecha(ultimoDiaDelMes); setCompraDetalle('');
    setCompraPendiente(false); setCompraProveedor(''); setCompraVencimiento('');
  }
  function abrirCompraGeneral() {
    setCompraGeneral(true); setCompraGeneralArticulo(''); setCreandoArticuloPara(null);
    resetFormCompra();
  }
  async function confirmarCompra(id_articulo: string) {
    const cant = Number(compraCantidad), precio = Number(compraPrecio);
    if (!id_articulo) { setErrorCompra('Elegí un artículo.'); return; }
    if (!(cant > 0)) { setErrorCompra('Ingresá una cantidad válida.'); return; }
    if (!(precio > 0)) { setErrorCompra('Ingresá un precio válido.'); return; }
    if (!compraMedioPago) { setErrorCompra('Elegí un medio de pago.'); return; }
    if (compraPendiente && !compraProveedor.trim()) {
      setErrorCompra('Una compra a pagar necesita el proveedor: si no, la deuda queda sin dueño.');
      return;
    }
    setGuardandoCompra(true); setErrorCompra(null);
    try {
      const items = [
        { id_articulo, cantidad: cant, precio_unitario: precio },
        ...compraExtra
          .filter((x) => x.id_articulo && Number(x.cantidad) > 0 && Number(x.precio) > 0)
          .map((x) => ({ id_articulo: x.id_articulo, cantidad: Number(x.cantidad), precio_unitario: Number(x.precio) })),
      ];
      if (new Set(items.map((i) => i.id_articulo)).size !== items.length) {
        setErrorCompra('Hay dos renglones con el mismo artículo. Juntá las cantidades en uno solo.');
        setGuardandoCompra(false);
        return;
      }
      const res = await fetch('/api/stocks/comprar', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          anio, mes, medio_pago: compraMedioPago, items,
          fecha: compraFecha || ultimoDiaDelMes,
          descripcion: compraDetalle.trim(),
          pendiente: compraPendiente,
          proveedor: compraProveedor.trim(),
          vencimiento: compraVencimiento,
        }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || 'Error');
      setCompraGeneral(false); setCompraExtra([]);
      router.refresh();
    } catch (err: any) {
      setErrorCompra(err.message || 'No se pudo guardar la compra');
    } finally {
      setGuardandoCompra(false);
    }
  }

  const categorias = useMemo(() => {
    const todas = Array.from(new Set(articulos.map((a) => a.categoria)));
    return todas.sort((a, b) => {
      const ia = ORDEN_CATEGORIAS_NORM.indexOf(normalizarCategoria(a));
      const ib = ORDEN_CATEGORIAS_NORM.indexOf(normalizarCategoria(b));
      if (ia === -1 && ib === -1) return a.localeCompare(b);
      if (ia === -1) return 1;
      if (ib === -1) return -1;
      return ia - ib;
    });
  }, [articulos]);

  // Drivers de producción/ventas del mes seleccionado — alimentan el Uso Teórico configurado por artículo.
  const drivers = useMemo(() => calcularDriversMes(lotes, siembras, ventas, precios, clientes, anio, mes), [lotes, siembras, ventas, precios, clientes, anio, mes]);

  const { anioPrev, mesPrev } = useMemo(() => {
    let m = mes - 1, a = anio;
    if (m === 0) { m = 12; a--; }
    return { anioPrev: a, mesPrev: m };
  }, [anio, mes]);

  // Drivers del mes anterior — sólo se usan para artículos SIN fórmula de uso teórico, como
  // base de comparación de venta ("Uso de referencia": ver calcularUsoReferencia).
  const driversMesAnterior = useMemo(() => calcularDriversMes(lotes, siembras, ventas, precios, clientes, anioPrev, mesPrev), [lotes, siembras, ventas, precios, clientes, anioPrev, mesPrev]);

  // Stock del mes seleccionado
  const stockMes = useMemo(() =>
    stocks.filter((s) => String(s.anio) === String(anio) && String(s.mes) === String(mes)),
    [stocks, anio, mes]
  );

  function getStock(id_articulo: string) {
    return stockMes.find((s) => s.id_articulo === id_articulo);
  }

  // ── El stock inicial ──────────────────────────────────────────────────────────────
  //
  // Por definición es el stock final del mes anterior, y ese sigue siendo el valor que
  // aparece solo. Pero no editarlo nunca tiene un costo: cuando el recuento del mes pasado
  // quedó mal, o el artículo arranca a mitad de camino, la cadena no se puede corregir desde
  // ningún lado y el consumo del mes sale mal para siempre.
  //
  // Así que se edita, y lo que se escribe se marca en ámbar cuando no coincide con el cierre
  // del mes anterior. No se bloquea: a veces hay que romper la cadena a propósito. Lo que no
  // puede pasar es romperla sin que se note.
  function stockInicialHeredado(id: string): string {
    let mesPrev = mes - 1, anioPrev = anio;
    if (mesPrev === 0) { mesPrev = 12; anioPrev--; }
    const sPrev = stocks.find((st) => st.id_articulo === id && String(st.anio) === String(anioPrev) && String(st.mes) === String(mesPrev));
    return sPrev && num(sPrev.stock_final) > 0 ? String(num(sPrev.stock_final)) : '';
  }

  function getEdit(id: string) {
    const heredado = stockInicialHeredado(id);
    const s = getStock(id);
    // Lo guardado gana sobre lo heredado: si alguien corrigió el inicial, corregirlo tiene
    // que servir de algo. Cuando no hay nada guardado —que es el caso normal— vale la cadena.
    const guardado = s && String(s.stock_inicial ?? '').trim() !== '' ? String(num(s.stock_inicial)) : '';
    const ini = guardado || heredado;
    if (editValues[id]) return { ...editValues[id] };
    if (s) return { ini, comp: String(num(s.compras)), fin: String(num(s.stock_final)), precio: num(s.precio_unitario) > 0 ? String(num(s.precio_unitario)) : '', notas: s.notas || '' };
    return { ini, comp: '', fin: '', precio: '', notas: '' };
  }

  // Último precio de compra conocido de un artículo, a la fecha del mes visualizado
  // (o antes) — usa el valor recién tipeado en pantalla si lo hay, si no busca hacia
  // atrás en Stocks el registro más reciente con precio_unitario cargado.
  function precioUltimoConocido(id_articulo: string, precioTipeado?: number): number | null {
    if (precioTipeado && precioTipeado > 0) return precioTipeado;
    const claveActual = anio * 12 + mes;
    const candidatos = stocks.filter((s) =>
      s.id_articulo === id_articulo && num(s.precio_unitario) > 0 && (Number(s.anio) * 12 + Number(s.mes)) <= claveActual
    );
    if (!candidatos.length) return null;
    candidatos.sort((a, b) => (Number(a.anio) * 12 + Number(a.mes)) - (Number(b.anio) * 12 + Number(b.mes)));
    return num(candidatos[candidatos.length - 1].precio_unitario);
  }

  // ── El último precio pagado por unidad, y de cuándo es ────────────────────────────
  //
  // `precioUltimoConocido` ya devuelve el precio pero no de qué mes, y eso cambia cuánto vale
  // el dato: un precio de hace dos meses en un insumo importado no sirve para estimar nada, y
  // hay que poder verlo antes de usarlo.
  //
  // Las comparaciones van con String() de los dos lados: readSheet convierte las columnas que
  // parecen numéricas, así que el mismo id puede ser 7 en un lado y "7" en el otro.
  function precioHistorico(id_articulo: string): { precio: number; anio: number; mes: number } | null {
    const claveActual = anio * 12 + mes;
    const candidatos = stocks
      .filter((x) => String(x.id_articulo) === String(id_articulo) && num(x.precio_unitario) > 0
        && (Number(x.anio) * 12 + Number(x.mes)) <= claveActual)
      .sort((a, b) => (Number(a.anio) * 12 + Number(a.mes)) - (Number(b.anio) * 12 + Number(b.mes)));
    const ult = candidatos[candidatos.length - 1];
    if (!ult) return null;
    return { precio: num(ult.precio_unitario), anio: Number(ult.anio), mes: Number(ult.mes) };
  }

  // Lo que se puede decir del artículo elegido en una fila de sugerencias: en qué unidad hay
  // que cargar la cantidad, a cuánto se pagó la última vez, y cuánta cantidad daría ese
  // importe a ese precio.
  //
  // Lo último es lo que de verdad hace falta: el gasto dice $59.524 y el remito no está a
  // mano. Con el precio por unidad la cantidad deja de ser una adivinanza — y se ofrece como
  // sugerencia para apretar, no se completa sola: el precio pudo cambiar, y una cantidad
  // puesta por la app sin que nadie la mire entra al stock como si fuera un dato contado.
  function pistaDeCantidad(id_articulo: string, monto: number) {
    const art = artActivos.find((a) => String(a.id_articulo) === String(id_articulo));
    if (!art) return null;
    const h = precioHistorico(id_articulo);
    const estimada = h && h.precio > 0 && monto > 0 ? Math.round((monto / h.precio) * 100) / 100 : null;
    return { unidad: String(art.unidad_medida || ''), hist: h, estimada };
  }

  function setField(id: string, field: string, val: string) {
    const cur = getEdit(id);
    setEditValues((prev) => ({ ...prev, [id]: { ...cur, [field]: val } }));
  }

  // Autoguardado: no se espera un click en "✓" — al salir de una celda (blur) se guarda
  // solo, si quedó algo sin guardar. Con un pequeño debounce por artículo para no disparar
  // un guardado por cada campo de la misma fila si el usuario va tabulando rápido entre
  // Stock inicial → Compras → Precio → Stock final.
  const autosaveTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  function autoguardar(id_articulo: string) {
    if (editValues[id_articulo] === undefined) return; // sin cambios pendientes, nada que guardar
    if (autosaveTimers.current[id_articulo]) clearTimeout(autosaveTimers.current[id_articulo]);
    autosaveTimers.current[id_articulo] = setTimeout(() => {
      const art = artActivos.find((a) => a.id_articulo === id_articulo);
      if (art) guardar(art);
    }, 400);
  }

  async function guardar(art: Articulo) {
    setSaving(art.id_articulo); setErrorGuardado(null);
    const vals = getEdit(art.id_articulo);
    try {
      const res = await fetch('/api/stocks/guardar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id_articulo: art.id_articulo, anio, mes,
          stock_inicial: vals.ini, compras: vals.comp,
          stock_final: vals.fin, precio_unitario: vals.precio, notas: vals.notas,
        }),
      });
      const j = await res.json().catch(() => ({}));
      // Antes no se chequeaba res.ok: si el guardado fallaba en el servidor (ej. un error
      // de Sheets), igual se borraba la marca de "sin guardar" acá abajo y quedaba como
      // si hubiera funcionado — el usuario nunca se enteraba de que en realidad no se
      // guardó nada (reportado con "editar el precio de compra no queda guardado").
      if (!res.ok) throw new Error(j.error || 'Error al guardar');
      setEditValues((prev) => { const n = { ...prev }; delete n[art.id_articulo]; return n; });
      router.refresh();
    } catch (err: any) {
      setErrorGuardado(`${art.articulo}: ${err.message || 'no se pudo guardar'}`);
    } finally {
      setSaving(null);
    }
  }

  // Informe: últimos 6 meses por artículo
  function getMesesAnteriores() {
    const meses: { anio: number; mes: number; label: string }[] = [];
    const hoy = new Date();
    const esMesEnCurso = (a: number, m: number) => a === hoy.getFullYear() && m === hoy.getMonth() + 1;
    let a = anio, m = mes;
    // Si el mes elegido es el actual se arranca del anterior: el mes en curso no tiene
    // stock final contado, así que su "uso" es todo lo que entró y se lee como un consumo
    // enorme al lado de los meses cerrados.
    if (esMesEnCurso(a, m)) { m--; if (m === 0) { m = 12; a--; } }
    for (let i = 0; i < 6; i++) {
      meses.unshift({ anio: a, mes: m, label: MESES[m - 1].slice(0, 3) + ' ' + a });
      m--; if (m === 0) { m = 12; a--; }
    }
    return meses;
  }

  const mesesInforme = getMesesAnteriores();

  const paresHistoricos = useMemo(() => emparejarHistoricos(articulos.map((a) => a.articulo)), [articulos]);

  function getUso(id_articulo: string, a: number, m: number) {
    const art = articulos.find((x) => x.id_articulo === id_articulo);
    const hist = art ? usoHistoricoDe(art.articulo, a, m, paresHistoricos) : null;
    if (hist !== null) return hist;
    const s = stocks.find((s) => s.id_articulo === id_articulo && String(s.anio) === String(a) && String(s.mes) === String(m));
    if (s) return num(s.uso_calculado);
    return null;
  }

  // De dónde salió ese número. La pantalla lo marca: un uso del Excel viejo no se mide
  // igual que uno calculado contra el stock contado del mes.
  function usoEsHistorico(id_articulo: string, a: number, m: number) {
    const art = articulos.find((x) => x.id_articulo === id_articulo);
    return !!art && usoHistoricoDe(art.articulo, a, m, paresHistoricos) !== null;
  }

  const artActivos = articulos.filter((a) => a.activo === 'SI');

  // Resumen real/teórico/diferencia por artículo para el mes seleccionado — reutilizado
  // por la tabla principal y por la vista consolidada.
  const resumenArticulos = useMemo(() => {
    return artActivos.map((art) => {
      const vals = getEdit(art.id_articulo);
      const ini = num(vals.ini), comp = num(vals.comp), fin = num(vals.fin);
      const usoReal = ini + comp - fin;
      const usoTeorico = usoTeoricoDeArticulo(art, drivers);
      const diff = usoTeorico !== null ? usoReal - usoTeorico : null;
      const pct = usoTeorico !== null && usoTeorico !== 0 ? (diff! / usoTeorico) * 100 : null;
      // Sin fórmula configurada: en vez de "—", una referencia = uso del mes anterior
      // escalado por la variación de venta total mes vs. mes anterior. No aplica a las
      // categorías excluidas: ahí el uso no sigue a la venta y la referencia sería tan
      // inventada como el teórico (ver categoriaSinUsoTeorico).
      let usoReferencia: number | null = null;
      if (usoTeorico === null && !categoriaSinUsoTeorico(art.categoria)) {
        const usoMesAnterior = getUso(art.id_articulo, anioPrev, mesPrev);
        usoReferencia = calcularUsoReferencia(usoMesAnterior, drivers.paquetes_vendidos_total, driversMesAnterior.paquetes_vendidos_total);
      }
      const esReferencia = usoTeorico === null && usoReferencia !== null;
      const precio = precioUltimoConocido(art.id_articulo, num(vals.precio));
      const valorizado = precio !== null ? fin * precio : null;
      // Uso del mes pasado (real, ya cerrado) — para comparar contra el uso real de este
      // mes y ver de un vistazo si se usó más o menos, sin depender de que haya fórmula
      // de uso teórico configurada.
      const usoMesPasado = getUso(art.id_articulo, anioPrev, mesPrev);
      const pctVsMesPasado = usoMesPasado !== null && usoMesPasado !== 0 ? ((usoReal - usoMesPasado) / Math.abs(usoMesPasado)) * 100 : null;
      // Vacío no es lo mismo que cero: si el recuento de fin de mes no se hizo, no hay uso
      // real que comparar (ver analizarDesviosDeUso).
      const finCargado = String(vals.fin ?? '').trim() !== '';
      return { art, ini, comp, fin, finCargado, usoReal, usoTeorico, diff, pct, usoReferencia, esReferencia, precio, valorizado, usoMesPasado, pctVsMesPasado };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [artActivos, editValues, stockMes, drivers, driversMesAnterior, stocks, anio, mes, anioPrev, mesPrev]);

  // Cuántos artículos se consumieron más que el mes pasado. Es lo único del resumen de
  // arriba que no se puede leer de un total: dice dónde mirar.
  const consumosArriba = useMemo(
    () => resumenArticulos.filter((r) => (r.ini || r.comp || r.fin) && (r.pctVsMesPasado ?? 0) > 5).length,
    [resumenArticulos],
  );

  // Vista consolidada del mes
  const consolidado = useMemo(() => {
    const conFormula = resumenArticulos.filter((r) => r.usoTeorico !== null && (r.ini || r.comp || r.fin));
    const rojos = conFormula.filter((r) => (r.diff ?? 0) > 0);
    const verdes = conFormula.filter((r) => (r.diff ?? 0) <= 0);
    const top = [...conFormula].filter((r) => r.pct !== null).sort((a, b) => Math.abs(b.pct!) - Math.abs(a.pct!)).slice(0, 3);
    const valorizacionTotal = resumenArticulos.reduce((acc, r) => acc + (r.valorizado ?? 0), 0);
    const sinPrecio = resumenArticulos.filter((r) => r.fin > 0 && r.precio === null).length;
    const porCategoria = Array.from(new Set(resumenArticulos.map((r) => r.art.categoria)))
      .map((cat) => ({ categoria: cat, valorizado: resumenArticulos.filter((r) => r.art.categoria === cat).reduce((acc, r) => acc + (r.valorizado ?? 0), 0) }))
      .filter((c) => c.valorizado > 0)
      .sort((a, b) => b.valorizado - a.valorizado);
    return {
      total: conFormula.length, rojos: rojos.length, verdes: verdes.length, top,
      sinConfigurar: artActivos.filter((a) => !a.formula_uso).length,
      valorizacionTotal, sinPrecio, porCategoria,
    };
  }, [resumenArticulos, artActivos]);

  // Los tres o cuatro artículos que se fueron de línea este mes, para no tener que leer la
  // tabla entera buscándolos. La lógica de qué es "grande" vive en lib/destacadosStock.ts.
  const analisisUso = useMemo(() => analizarDesviosDeUso(resumenArticulos.map((r) => ({
    id: r.art.id_articulo,
    articulo: r.art.articulo,
    unidad: r.art.unidad_medida,
    ini: r.ini, comp: r.comp, fin: r.fin, finCargado: r.finCargado,
    usoReal: r.usoReal,
    usoTeorico: r.usoTeorico,
    usoMesPasado: r.usoMesPasado,
    precio: r.precio,
  }))), [resumenArticulos]);

  // Gastos "insumos" del mes seleccionado, aún no aplicados — sugerencia de compra.
  const [matchOverride, setMatchOverride] = useState<Record<string, string>>({});
  const [cantidadGasto, setCantidadGasto] = useState<Record<string, string>>({});
  // Insumos adicionales de un mismo gasto, además del principal. El importe por renglón es
  // opcional: solo hace falta cuando hay más de uno, para saber a qué precio entró cada
  // artículo — sin eso se podría repartir el total en partes iguales, pero eso inventa un
  // precio unitario que después valoriza el stock.
  const [itemsExtra, setItemsExtra] = useState<Record<string, { id_articulo: string; cantidad: string; monto: string }[]>>({});
  const [montoItem, setMontoItem] = useState<Record<string, string>>({});
  // Las sugerencias ya resueltas en esta sesión. La página se arma en el servidor: hasta que
  // vuelve el refresh la fila sigue en la lista y parece que el click no hizo nada.
  const [aplicados, setAplicados] = useState<string[]>([]);
  // Artículos adicionales de la MISMA compra. Una factura del proveedor con bolsas, cubos y
  // fertilizante es una sola compra: cargarla de a un artículo dejaba tres gastos donde hubo
  // uno, y obligaba a repetir fecha y medio de pago tres veces.
  const [compraExtra, setCompraExtra] = useState<{ id_articulo: string; cantidad: string; precio: string }[]>([]);
  const [procesandoGasto, setProcesandoGasto] = useState<string | null>(null);
  const gastosDelMes = useMemo(() => {
    return gastosSugeridos.filter((g) => {
      if (aplicados.includes(g.id_gasto)) return false;
      const f = String(g.fecha || '').split(/[T ]/)[0];
      const [gy, gm] = f.split('-').map(Number);
      return gy === anio && gm === mes;
    });
  }, [gastosSugeridos, anio, mes, aplicados]);

  // Una factura puede traer dos insumos —bolsas de rúcula y de lechuga en el mismo
  // comprobante— y antes solo se podía imputar a uno: el otro quedaba sin entrar al stock.
  async function confirmarGasto(g: Gasto, idArticulo: string, cantidadStr: string) {
    const cant = Number(cantidadStr);
    if (!idArticulo || idArticulo === '__nuevo__' || !(cant > 0)) return;
    const extra = (itemsExtra[g.id_gasto] || [])
      .filter((i) => i.id_articulo && i.id_articulo !== '__nuevo__' && Number(i.cantidad) > 0);
    const items = [
      { id_articulo: idArticulo, cantidad: cant, monto: Number(montoItem[g.id_gasto] || '') || undefined },
      ...extra.map((i) => ({ id_articulo: i.id_articulo, cantidad: Number(i.cantidad), monto: Number(i.monto) || undefined })),
    ];
    if (new Set(items.map((i) => i.id_articulo)).size !== items.length) {
      alert('Hay dos renglones con el mismo artículo. Juntá las cantidades en uno solo.');
      return;
    }
    setProcesandoGasto(g.id_gasto);
    try {
      const r = await fetch('/api/stocks/gastos-aplicar', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id_gasto: g.id_gasto, anio, mes, items }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setAplicados((p) => [...p, g.id_gasto]);
      router.refresh();
    } catch (e: any) {
      alert(`No se pudo aplicar al stock: ${e?.message || 'error'}`);
    }
    setProcesandoGasto(null);
  }

  function agregarItem(idGasto: string) {
    setItemsExtra((p) => ({ ...p, [idGasto]: [...(p[idGasto] || []), { id_articulo: '', cantidad: '', monto: '' }] }));
  }
  function cambiarItem(idGasto: string, i: number, campo: 'id_articulo' | 'cantidad' | 'monto', valor: string) {
    setItemsExtra((p) => {
      const lista = [...(p[idGasto] || [])];
      lista[i] = { ...lista[i], [campo]: valor };
      return { ...p, [idGasto]: lista };
    });
  }
  function sacarItem(idGasto: string, i: number) {
    setItemsExtra((p) => ({ ...p, [idGasto]: (p[idGasto] || []).filter((_, j) => j !== i) }));
  }
  async function descartarGasto(g: Gasto) {
    setProcesandoGasto(g.id_gasto);
    try {
      const r = await fetch('/api/stocks/gastos-aplicar', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id_gasto: g.id_gasto, descartar: true }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setAplicados((p) => [...p, g.id_gasto]);
      router.refresh();
    } catch (e: any) {
      alert(`No se pudo descartar: ${e?.message || 'error'}`);
    }
    setProcesandoGasto(null);
  }

  // Alta de artículo nuevo en el momento — reusada desde dos lugares: la sugerencia de
  // compra de Gastos y el panel general de "Cargar compra" de arriba (ambos ofrecen
  // "+ Crear artículo nuevo…" en su desplegable cuando el insumo todavía no existe).
  const [errorCrearArt, setErrorCrearArt] = useState<string | null>(null);
  async function crearArticulo(): Promise<string | null> {
    if (!nuevoArt.articulo.trim() || !nuevoArt.categoria.trim() || !nuevoArt.unidad_medida.trim()) return null;
    setGuardandoArt(true); setErrorCrearArt(null);
    try {
      const res = await fetch('/api/admin/articulos', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(nuevoArt),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || 'Error');
      setNuevoArt({ articulo: '', categoria: '', unidad_medida: '' });
      router.refresh();
      return j.id_articulo as string;
    } catch (err: any) {
      setErrorCrearArt(err.message || 'No se pudo crear el artículo');
      return null;
    } finally {
      setGuardandoArt(false);
    }
  }
  async function crearArticuloYAsignar(idGasto: string) {
    const id = await crearArticulo();
    if (!id) return;
    setMatchOverride((p) => ({ ...p, [idGasto]: id }));
    setCreandoArticuloPara(null);
  }
  async function crearArticuloParaCompra() {
    const id = await crearArticulo();
    if (!id) return;
    setCompraGeneralArticulo(id);
    setCreandoArticuloPara(null);
  }
  async function crearArticuloParaExtra(i: number) {
    const id = await crearArticulo();
    if (!id) return;
    setCompraExtra((p) => p.map((y, j) => j === i ? { ...y, id_articulo: id } : y));
    setCreandoArticuloPara(null);
  }

  return (
    <div>
      {/* Selector de mes y vista */}
      <div style={{ display: 'flex', gap: '12px', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap' }}>
        <select value={anio} onChange={(e) => setAnio(Number(e.target.value))} style={{ width: '90px' }}>
          {[2024, 2025, 2026, 2027].map((y) => <option key={y}>{y}</option>)}
        </select>
        <select value={mes} onChange={(e) => setMes(Number(e.target.value))} style={{ width: '130px' }}>
          {MESES.map((m, i) => <option key={i + 1} value={i + 1}>{m}</option>)}
        </select>
        <div style={{ display: 'flex', gap: '6px' }}>
          <button onClick={() => setVista('carga')} className={vista === 'carga' ? 'btn' : 'btn secondary'} style={{ fontSize: '12px' }}>
            Carga mensual
          </button>
          <button onClick={() => setVista('informe')} className={vista === 'informe' ? 'btn' : 'btn secondary'} style={{ fontSize: '12px' }}>
            Informe comparativo
          </button>
          <button onClick={() => setVista('valorizado')} className={vista === 'valorizado' ? 'btn' : 'btn secondary'} style={{ fontSize: '12px' }}>
            Stock valorizado
          </button>
        </div>
        {vista === 'carga' && (
          <button onClick={() => { setMostrarCarga((v) => !v); setResultadoMasivo(null); }} className="btn secondary" style={{ fontSize: '12px' }}>
            📋 Carga masiva
          </button>
        )}
      </div>

      {/* Botón grande de "Cargar compra" — a pedido explícito, arriba de todo y bien visible,
          para no tener que buscar la fila del artículo dentro de su categoría para el 🛒
          chico. Si el insumo todavía no está dado de alta, se puede crear acá mismo. */}
      {vista === 'carga' && (
        <div style={{ marginBottom: '14px' }}>
          {!compraGeneral ? (
            <button onClick={abrirCompraGeneral} className="btn" style={{ fontSize: '15px', fontWeight: 700, padding: '13px 24px' }}>
              🛒 Cargar compra
            </button>
          ) : (
            <div className="card" style={{ border: '1px solid #93c5fd', background: '#eff6ff' }}>
              <p style={{ margin: '0 0 10px', fontSize: '13px', fontWeight: 700, color: '#1e40af' }}>
                🛒 Cargar compra — {MESES[mes - 1]} {anio}
              </p>
              <div style={{ display: 'flex', gap: '10px', alignItems: 'flex-end', flexWrap: 'wrap' }}>
                <div style={{ minWidth: '240px' }}>
                  <label style={{ fontSize: '10px' }}>Artículo</label>
                  <select
                    value={creandoArticuloPara === '__top__' ? '__nuevo__' : compraGeneralArticulo}
                    onChange={(e) => {
                      if (e.target.value === '__nuevo__') { setCreandoArticuloPara('__top__'); setNuevoArt({ articulo: '', categoria: '', unidad_medida: '' }); setErrorCrearArt(null); }
                      else { setCreandoArticuloPara(null); setCompraGeneralArticulo(e.target.value); }
                    }}
                    disabled={guardandoCompra}
                    style={{ width: '100%', fontSize: '13px', padding: '6px 8px', color: compraGeneralArticulo || creandoArticuloPara === '__top__' ? '#111827' : '#dc2626' }}>
                    <option value="">— elegir artículo —</option>
                    <option value="__nuevo__">+ Crear artículo nuevo…</option>
                    {categorias.map((cat) => (
                      <optgroup key={cat} label={cat}>
                        {artActivos.filter((a) => a.categoria === cat).map((a) => <option key={a.id_articulo} value={a.id_articulo}>{a.articulo}</option>)}
                      </optgroup>
                    ))}
                  </select>
                </div>

                {creandoArticuloPara === '__top__' && (
                  <>
                    <div>
                      <label style={{ fontSize: '10px' }}>Nombre</label>
                      <input type="text" value={nuevoArt.articulo} onChange={(e) => setNuevoArt((p) => ({ ...p, articulo: e.target.value }))}
                        style={{ fontSize: '12px', padding: '5px 8px' }} placeholder="Ej: Cubos Oasis" disabled={guardandoArt} />
                    </div>
                    <div>
                      <label style={{ fontSize: '10px' }}>Categoría</label>
                      <input type="text" value={nuevoArt.categoria} onChange={(e) => setNuevoArt((p) => ({ ...p, categoria: e.target.value }))}
                        style={{ fontSize: '12px', padding: '5px 8px' }} placeholder="Ej: Sustratos" disabled={guardandoArt} list="categorias-existentes-top" />
                      <datalist id="categorias-existentes-top">{categorias.map((c) => <option key={c} value={c} />)}</datalist>
                    </div>
                    <div>
                      <label style={{ fontSize: '10px' }}>Unidad</label>
                      <select value={nuevoArt.unidad_medida} onChange={(e) => setNuevoArt((p) => ({ ...p, unidad_medida: e.target.value }))}
                        style={{ fontSize: '12px', padding: '5px 8px', width: '110px' }} disabled={guardandoArt}>
                        <option value="">— elegir —</option>
                        {UNIDADES_MEDIDA.map((u) => <option key={u} value={u}>{u}</option>)}
                      </select>
                    </div>
                    <button onClick={crearArticuloParaCompra} className="btn" style={{ fontSize: '12px', padding: '6px 14px' }}
                      disabled={guardandoArt || !nuevoArt.articulo.trim() || !nuevoArt.categoria.trim() || !nuevoArt.unidad_medida.trim()}>
                      {guardandoArt ? 'Creando…' : 'Crear y elegir'}
                    </button>
                  </>
                )}

                {compraGeneralArticulo && creandoArticuloPara !== '__top__' && (
                  <>
                    <div>
                      <label style={{ fontSize: '10px' }}>Cantidad ({artActivos.find((a) => a.id_articulo === compraGeneralArticulo)?.unidad_medida})</label>
                      <input type="number" min={0} step={0.001} value={compraCantidad} onChange={(e) => setCompraCantidad(e.target.value)}
                        style={{ width: '110px', fontSize: '12px', padding: '5px 8px' }} disabled={guardandoCompra} />
                    </div>
                    <div>
                      <label style={{ fontSize: '10px', color: '#dc2626', fontWeight: 700 }}>Precio unitario (IVA incluido)</label>
                      <input type="number" min={0} step={0.1} value={compraPrecio} onChange={(e) => setCompraPrecio(e.target.value)}
                        style={{ width: '110px', fontSize: '12px', padding: '5px 8px' }} disabled={guardandoCompra} />
                    </div>
                    <div>
                      <label style={{ fontSize: '10px' }}>Medio de pago</label>
                      <select value={compraMedioPago} onChange={(e) => setCompraMedioPago(e.target.value)}
                        style={{ width: '140px', fontSize: '12px', padding: '5px 8px', color: compraMedioPago ? '#111827' : '#dc2626' }} disabled={guardandoCompra}>
                        <option value="">— elegir —</option>
                        {MEDIOS_PAGO.map((m) => <option key={m} value={m}>{m}</option>)}
                      </select>
                    </div>
                    {/* La fecha de la compra. Antes no se preguntaba: el stock iba al mes
                        elegido arriba y el gasto se cargaba con la fecha de HOY, así que
                        cargando septiembre en octubre el costo y el stock quedaban en meses
                        distintos. */}
                    <div>
                      <label style={{ fontSize: '10px' }}>Fecha de la compra</label>
                      <input type="date" value={compraFecha} onChange={(e) => setCompraFecha(e.target.value)}
                        disabled={guardandoCompra}
                        title="La fecha del remito o la factura. El stock va al mes elegido arriba; esta fecha es la del gasto."
                        style={{ fontSize: '12px', padding: '5px 8px' }} />
                    </div>
                    <div style={{ flex: '1 1 180px', minWidth: '160px' }}>
                      <label style={{ fontSize: '10px' }}>Detalle (opcional)</label>
                      <input type="text" value={compraDetalle} onChange={(e) => setCompraDetalle(e.target.value)}
                        disabled={guardandoCompra} placeholder="Ej: remito 0012 Agroquímica"
                        style={{ width: '100%', fontSize: '12px', padding: '5px 8px' }} />
                    </div>
                    {Number(compraCantidad) > 0 && Number(compraPrecio) > 0 && (
                      <p style={{ margin: '0 0 8px', fontSize: '12px', color: '#6b7280' }}>
                        Total: <strong>${fmt(Number(compraCantidad) * Number(compraPrecio), 0)}</strong>
                      </p>
                    )}
                    {esTarjeta(compraMedioPago) && (
                      <div style={{ flex: '1 1 100%', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '6px', padding: '7px 10px', fontSize: '11.5px', color: '#92400e', lineHeight: 1.5 }}>
                        <strong>Ojo con el resumen de la tarjeta.</strong> Esta compra se carga como un gasto más. Si el
                        resumen de {compraMedioPago} también se cargó <em>por el total</em>, este insumo queda contado dos
                        veces: una acá y otra adentro de ese total. El resumen va consumo por consumo —en Gastos,
                        «Cargar varios gastos de una»— y ahí este renglón se destilda.
                      </div>
                    )}
                    {/* A 30 días. El costo pertenece a este mes igual —criterio devengado—
                        pero la plata no salió, así que no puede bajar el saldo de la cuenta
                        todavía. Sin esto, toda compra cargada acá quedaba como pagada el día
                        de la compra y el saldo bajaba un mes antes de tiempo. */}
                    <label style={{ display: 'flex', alignItems: 'center', gap: '5px', fontSize: '11.5px', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                      <input type="checkbox" checked={compraPendiente} disabled={guardandoCompra}
                        onChange={(e) => setCompraPendiente(e.target.checked)} />
                      Se paga después (a 30 días)
                    </label>
                    {compraPendiente && (
                      <>
                        <div>
                          <label style={{ fontSize: '10px', color: '#dc2626', fontWeight: 700 }}>Proveedor</label>
                          <input type="text" value={compraProveedor} onChange={(e) => setCompraProveedor(e.target.value)}
                            disabled={guardandoCompra} placeholder="a quién se le debe"
                            style={{ width: '160px', fontSize: '12px', padding: '5px 8px' }} />
                        </div>
                        <div>
                          <label style={{ fontSize: '10px' }}>Vence</label>
                          <input type="date" value={compraVencimiento} onChange={(e) => setCompraVencimiento(e.target.value)}
                            disabled={guardandoCompra} style={{ fontSize: '12px', padding: '5px 8px' }} />
                        </div>
                      </>
                    )}
                    <button onClick={() => setCompraExtra((p) => [...p, { id_articulo: '', cantidad: '', precio: '' }])}
                      disabled={guardandoCompra} className="btn secondary" style={{ fontSize: '12px', padding: '6px 14px' }}>
                      + otro artículo
                    </button>
                    <button onClick={() => confirmarCompra(compraGeneralArticulo)} disabled={guardandoCompra} className="btn" style={{ fontSize: '12px', padding: '6px 14px' }}>
                      {guardandoCompra ? 'Guardando…' : '✓ Confirmar compra'}
                    </button>
                  </>
                )}
                <button onClick={() => { setCompraGeneral(false); setCreandoArticuloPara(null); }} className="btn secondary" style={{ fontSize: '12px', padding: '6px 14px' }} disabled={guardandoCompra}>
                  Cancelar
                </button>
              </div>
              {/* Los demás artículos de esta misma compra. Comparten fecha y medio de pago;
                  cada uno lleva su cantidad y su precio, que es lo que valoriza el stock. */}
              {compraExtra.map((x, i) => (
                <div key={i} style={{ display: 'flex', gap: '10px', alignItems: 'flex-end', flexWrap: 'wrap', marginTop: '8px', paddingTop: '8px', borderTop: '1px dashed #bfdbfe' }}>
                  <div style={{ minWidth: '240px' }}>
                    <label style={{ fontSize: '10px' }}>Artículo</label>
                    {/* También se puede crear acá. Que solo el primer renglón lo
                        permitiera obligaba a cancelar la compra entera para dar de alta un
                        insumo que aparecía recién en el tercer item del remito. */}
                    <select value={creandoArticuloPara === `extra-${i}` ? '__nuevo__' : x.id_articulo} disabled={guardandoCompra}
                      onChange={(e) => {
                        if (e.target.value === '__nuevo__') {
                          setCreandoArticuloPara(`extra-${i}`);
                          setNuevoArt({ articulo: '', categoria: '', unidad_medida: '' });
                          setErrorCrearArt(null);
                        } else {
                          setCreandoArticuloPara(null);
                          setCompraExtra((p) => p.map((y, j) => j === i ? { ...y, id_articulo: e.target.value } : y));
                        }
                      }}
                      style={{ width: '100%', fontSize: '13px', padding: '6px 8px', color: x.id_articulo || creandoArticuloPara === `extra-${i}` ? '#111827' : '#dc2626' }}>
                      <option value="">— elegir artículo —</option>
                      <option value="__nuevo__">+ Crear artículo nuevo…</option>
                      {categorias.map((cat) => (
                        <optgroup key={cat} label={cat}>
                          {artActivos.filter((a) => a.categoria === cat).map((a) => <option key={a.id_articulo} value={a.id_articulo}>{a.articulo}</option>)}
                        </optgroup>
                      ))}
                    </select>
                  </div>
                  {creandoArticuloPara === `extra-${i}` && (
                    <>
                      <div>
                        <label style={{ fontSize: '10px' }}>Nombre</label>
                        <input type="text" value={nuevoArt.articulo} onChange={(e) => setNuevoArt((p) => ({ ...p, articulo: e.target.value }))}
                          style={{ fontSize: '12px', padding: '5px 8px' }} placeholder="Ej: Cubos Oasis" disabled={guardandoArt} />
                      </div>
                      <div>
                        <label style={{ fontSize: '10px' }}>Categoría</label>
                        <input type="text" value={nuevoArt.categoria} onChange={(e) => setNuevoArt((p) => ({ ...p, categoria: e.target.value }))}
                          style={{ fontSize: '12px', padding: '5px 8px' }} placeholder="Ej: Sustratos" disabled={guardandoArt} list="categorias-existentes-top" />
                      </div>
                      <div>
                        <label style={{ fontSize: '10px' }}>Unidad</label>
                        <select value={nuevoArt.unidad_medida} onChange={(e) => setNuevoArt((p) => ({ ...p, unidad_medida: e.target.value }))}
                          style={{ fontSize: '12px', padding: '5px 8px', width: '110px' }} disabled={guardandoArt}>
                          <option value="">— elegir —</option>
                          {UNIDADES_MEDIDA.map((u) => <option key={u} value={u}>{u}</option>)}
                        </select>
                      </div>
                      <button onClick={() => crearArticuloParaExtra(i)} className="btn" style={{ fontSize: '12px', padding: '6px 14px' }}
                        disabled={guardandoArt || !nuevoArt.articulo.trim() || !nuevoArt.categoria.trim() || !nuevoArt.unidad_medida.trim()}>
                        {guardandoArt ? 'Creando…' : 'Crear y elegir'}
                      </button>
                      {errorCrearArt && <span style={{ fontSize: '11.5px', color: '#dc2626' }}>{errorCrearArt}</span>}
                    </>
                  )}
                  <div>
                    <label style={{ fontSize: '10px' }}>
                      Cantidad {x.id_articulo ? `(${artActivos.find((a) => a.id_articulo === x.id_articulo)?.unidad_medida || ''})` : ''}
                    </label>
                    <input type="number" min={0} step={0.001} value={x.cantidad} disabled={guardandoCompra}
                      onChange={(e) => setCompraExtra((p) => p.map((y, j) => j === i ? { ...y, cantidad: e.target.value } : y))}
                      style={{ width: '110px', fontSize: '12px', padding: '5px 8px' }} />
                  </div>
                  <div>
                    <label style={{ fontSize: '10px', color: '#dc2626', fontWeight: 700 }}>Precio unitario</label>
                    <input type="number" min={0} step={0.1} value={x.precio} disabled={guardandoCompra}
                      onChange={(e) => setCompraExtra((p) => p.map((y, j) => j === i ? { ...y, precio: e.target.value } : y))}
                      style={{ width: '110px', fontSize: '12px', padding: '5px 8px' }} />
                  </div>
                  {Number(x.cantidad) > 0 && Number(x.precio) > 0 && (
                    <span style={{ fontSize: '12px', color: '#6b7280' }}>${fmt(Number(x.cantidad) * Number(x.precio), 0)}</span>
                  )}
                  <button onClick={() => setCompraExtra((p) => p.filter((_, j) => j !== i))} disabled={guardandoCompra}
                    style={{ background: 'none', border: 'none', color: '#dc2626', cursor: 'pointer', fontSize: '15px' }}>×</button>
                </div>
              ))}
              {errorCrearArt && creandoArticuloPara === '__top__' && <p style={{ margin: '8px 0 0', fontSize: '12px', color: '#dc2626' }}>{errorCrearArt}</p>}
              {errorCompra && <p style={{ margin: '8px 0 0', fontSize: '12px', color: '#dc2626' }}>{errorCompra}</p>}
              <p style={{ margin: '8px 0 0', fontSize: '11px', color: '#6b7280' }}>
                Esto suma la cantidad a "Compras" del mes elegido y crea el gasto en la planilla de Gastos (categoría Insumos),
                con todo lo que haría falta cargar allá: fecha, medio de pago, detalle y, si se paga después, el proveedor y el
                vencimiento. No hay que volver a cargarlo en Gastos.
              </p>
            </div>
          )}
        </div>
      )}

      {errorGuardado && (
        <div className="alert-box error" style={{ marginBottom: '14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
          <span>⚠️ No se guardó: {errorGuardado}</span>
          <button onClick={() => setErrorGuardado(null)} style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', fontSize: '16px', lineHeight: 1 }}>×</button>
        </div>
      )}

      {/* ===== VISTA: CARGA MENSUAL ===== */}
      {vista === 'carga' && (
        <div>
          {/* Vista consolidada del mes */}
          <div id="resumen-mes" className="card" style={{ marginBottom: '12px', scrollMarginTop: '16px' }}>
            <p style={{ margin: '0 0 8px', fontSize: '11px', fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
              Resumen del mes — {MESES[mes - 1]} {anio}
            </p>
            <div style={{ display: 'flex', gap: '20px', flexWrap: 'wrap', alignItems: 'center' }}>
              <div>
                <span style={{ fontSize: '22px', fontWeight: 800, color: '#dc2626' }}>{consolidado.rojos}</span>
                <span style={{ fontSize: '11px', color: '#6b7280', marginLeft: '6px' }}>por encima del teórico</span>
              </div>
              <div>
                <span style={{ fontSize: '22px', fontWeight: 800, color: '#059669' }}>{consolidado.verdes}</span>
                <span style={{ fontSize: '11px', color: '#6b7280', marginLeft: '6px' }}>en línea o por debajo</span>
              </div>
              <div>
                <span style={{ fontSize: '22px', fontWeight: 800, color: '#111827' }}>${fmt(consolidado.valorizacionTotal, 0)}</span>
                <span style={{ fontSize: '11px', color: '#6b7280', marginLeft: '6px' }}>stock final valorizado</span>
              </div>
              {consolidado.sinConfigurar > 0 && (
                <div>
                  <span style={{ fontSize: '13px', color: '#9ca3af' }}>{consolidado.sinConfigurar} artículo(s) sin fórmula configurada</span>
                </div>
              )}
            </div>
            {/* Lo que se fue de línea: arriba de todo, para no tener que barrer la tabla. */}
            <div style={{ marginTop: '12px', borderTop: '1px solid #f3f4f6', paddingTop: '10px' }}>
              <p style={{ margin: '0 0 8px', fontSize: '10px', color: '#9ca3af', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                Lo que se fue de línea — {MESES[mes - 1]} {anio}
              </p>
              {analisisUso.destacados.length === 0 ? (
                <p style={{ margin: 0, fontSize: '12px', color: analisisUso.sinStockFinal > 0 ? '#92400e' : '#059669' }}>
                  {analisisUso.sinStockFinal > 0
                    ? `Todavía no se puede comparar: faltan cargar ${analisisUso.sinStockFinal} stock(s) final(es) de este mes.`
                    : `Ningún artículo se desvió más de ${UMBRAL_PCT}% de su referencia este mes.`}
                </p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  {analisisUso.destacados.map((d) => {
                    const mas = d.desvio > 0;
                    const color = mas ? '#dc2626' : '#059669';
                    return (
                      <div key={d.id} style={{ borderLeft: `3px solid ${color}`, paddingLeft: '10px' }}>
                        <p style={{ margin: 0, fontSize: '13px', display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'baseline' }}>
                          <span style={{ fontWeight: 700 }}>{d.articulo}</span>
                          <span style={{ color, fontWeight: 800 }}>
                            {mas ? '+' : '−'}{fmt(Math.abs(d.desvio))} {d.unidad}
                            {d.desvioPct !== null && ` (${mas ? '+' : ''}${fmt(d.desvioPct, 0)}%)`}
                          </span>
                          {d.desvioPesos !== null && (
                            <span style={{ color, fontWeight: 700, fontSize: '12px' }}>
                              ≈ {mas ? '+' : '−'}${fmt(Math.abs(d.desvioPesos), 0)}
                            </span>
                          )}
                        </p>
                        <p style={{ margin: '1px 0 0', fontSize: '11.5px', color: '#4b5563' }}>
                          Usó <strong>{fmt(d.usoReal)} {d.unidad}</strong> y {d.referencia === 'teorico' ? 'el teórico' : 'el mes pasado'} daba{' '}
                          <strong>{fmt(d.esperado)} {d.unidad}</strong> · <span style={{ color: '#9ca3af' }}>{d.detalle}</span>
                        </p>
                        <p style={{ margin: '1px 0 0', fontSize: '11px', color: '#6b7280' }}>{d.nota}</p>
                      </div>
                    );
                  })}
                  {analisisUso.sinStockFinal > 0 && (
                    <p style={{ margin: '2px 0 0', fontSize: '11px', color: '#92400e' }}>
                      Quedan {analisisUso.sinStockFinal} artículo(s) sin stock final cargado este mes: hasta que se cuenten, su uso no se puede comparar.
                    </p>
                  )}
                </div>
              )}
            </div>
            {consolidado.sinConfigurar > 0 && (
              <p style={{ margin: '8px 0 0', fontSize: '11px', color: '#92400e', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '6px', padding: '6px 10px' }}>
                El "Uso teórico" de cada artículo se calcula con los números de "Usos del sistema" de abajo (planchas sembradas, paquetes vendidos, etc.) — asignale una fórmula y un factor en{' '}
                <Link href="/admin/articulos" style={{ color: '#92400e', fontWeight: 700, textDecoration: 'underline' }}>Admin → Artículos</Link> para tener un target preciso. Mientras tanto, esos artículos muestran un "Uso ref." (≈) estimado a partir del uso del mes anterior ajustado por la venta total — solo orientativo.
              </p>
            )}
            {consolidado.sinPrecio > 0 && (
              <p style={{ margin: '8px 0 0', fontSize: '11px', color: '#9ca3af' }}>
                {consolidado.sinPrecio} artículo(s) con stock final pero sin precio de compra cargado aún — no entran en la valorización.
              </p>
            )}
            {consolidado.porCategoria.length > 0 && (
              <div style={{ marginTop: '10px', borderTop: '1px solid #f3f4f6', paddingTop: '8px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                  <p style={{ margin: 0, fontSize: '10px', color: '#9ca3af', textTransform: 'uppercase' }}>Stock valorizado por categoría — {MESES[mes - 1]} {anio}</p>
                  <button
                    onClick={() => copiarConAviso(
                      [['Categoría', 'Valorizado'], ...consolidado.porCategoria.map((c) => [c.categoria, Math.round(c.valorizado)]),
                        ['TOTAL', Math.round(consolidado.valorizacionTotal)]],
                      'Categorías copiadas — pegalo en Excel'
                    )}
                    className="btn secondary" style={{ fontSize: '11px', padding: '3px 8px' }}
                  >
                    📋 Copiar
                  </button>
                </div>
                <table style={{ fontSize: '12px', width: '100%', maxWidth: '360px' }}>
                  <tbody>
                    {consolidado.porCategoria.map((c) => (
                      <tr key={c.categoria}>
                        <td style={{ color: '#6b7280', padding: '2px 0' }}>{c.categoria}</td>
                        <td style={{ textAlign: 'right', fontWeight: 700, padding: '2px 0' }}>${fmt(c.valorizado, 0)}</td>
                      </tr>
                    ))}
                    <tr style={{ borderTop: '1px solid #e5e7eb' }}>
                      <td style={{ fontWeight: 700, padding: '4px 0' }}>Total</td>
                      <td style={{ textAlign: 'right', fontWeight: 800, padding: '4px 0' }}>${fmt(consolidado.valorizacionTotal, 0)}</td>
                    </tr>
                  </tbody>
                </table>
                {copiado && <p style={{ margin: '6px 0 0', fontSize: '11px', color: '#059669', fontWeight: 600 }}>✓ {copiado}</p>}
              </div>
            )}
          </div>

          {/* Sugerencias de compra desde Gastos */}
          {gastosDelMes.length > 0 && (
            <div className="card" id="insumos-pendientes" style={{ marginBottom: '12px', scrollMarginTop: '16px', border: '1px solid #fde68a', background: '#fffbeb' }}>
              <p style={{ margin: '0 0 2px', fontSize: '13px', fontWeight: 700 }}>Compras de insumos sin aplicar a Stocks — {gastosDelMes.length} pendiente(s)</p>
              <p style={{ margin: '0 0 8px', fontSize: '11.5px', color: '#92400e', lineHeight: 1.45 }}>
                Son gastos cargados con categoría Insumos que todavía no entraron a ningún stock. Decí qué artículo se
                compró y cuánto, y la cantidad se suma al stock del mes de la compra.
              </p>
              <table style={{ fontSize: '12px', width: '100%' }}>
                <thead>
                  <tr>
                    <th style={{ textAlign: 'left' }}>Fecha</th>
                    <th style={{ textAlign: 'left' }}>Descripción</th>
                    <th style={{ textAlign: 'right', width: '90px' }}>Monto</th>
                    <th style={{ textAlign: 'left', width: '200px' }}>Artículo</th>
                    <th style={{ textAlign: 'right', width: '100px' }}>Cantidad</th>
                    <th style={{ width: '140px' }}></th>
                  </tr>
                </thead>
                <tbody>
                  {gastosDelMes.map((g) => {
                    // Preferir el vínculo directo cargado en Gastos (detalle de insumo); si no
                    // hay, caer al match difuso por descripción como antes.
                    const matchAuto = matchArticuloPorTexto(g.descripcion, artActivos);
                    const idSel = matchOverride[g.id_gasto] ?? (g.id_articulo || matchAuto?.id_articulo || '');
                    const cantidadDefault = cantidadGasto[g.id_gasto] ?? (num(g.cantidad) > 0 ? String(num(g.cantidad)) : '');
                    const creandoAqui = creandoArticuloPara === g.id_gasto;
                    return (
                      <React.Fragment key={g.id_gasto}>
                        <tr key={g.id_gasto}>
                          <td style={{ color: '#6b7280' }}>{String(g.fecha).split(/[T ]/)[0]}</td>
                          <td>{g.descripcion}</td>
                          <td style={{ textAlign: 'right' }}>${fmt(num(g.monto), 0)}</td>
                          <td style={{ padding: '2px 4px' }}>
                            <select value={idSel === '__nuevo__' ? '__nuevo__' : idSel}
                              onChange={(e) => {
                                if (e.target.value === '__nuevo__') { setCreandoArticuloPara(g.id_gasto); setNuevoArt({ articulo: '', categoria: '', unidad_medida: '' }); }
                                else setMatchOverride((p) => ({ ...p, [g.id_gasto]: e.target.value }));
                              }}
                              style={{ width: '100%', fontSize: '12px', color: idSel ? '#111827' : '#dc2626' }}>
                              <option value="">— sin coincidencia —</option>
                              <option value="__nuevo__">+ Crear artículo nuevo…</option>
                              {artActivos.map((a) => <option key={a.id_articulo} value={a.id_articulo}>{a.articulo}</option>)}
                            </select>
                          </td>
                          <td style={{ padding: '2px 4px' }}>
                            {(() => {
                              const pista = idSel && idSel !== '__nuevo__' ? pistaDeCantidad(String(idSel), num(g.monto)) : null;
                              return (
                                <>
                                  <input type="number" min={0} step={0.001} value={cantidadDefault}
                                    onChange={(e) => setCantidadGasto((p) => ({ ...p, [g.id_gasto]: e.target.value }))}
                                    style={{ width: '100%', textAlign: 'right', fontSize: '12px' }}
                                    placeholder={pista?.unidad || 'cant.'} />
                                  {pista && (
                                    <span style={{ display: 'block', fontSize: '10px', color: '#6b7280', textAlign: 'right', marginTop: '2px', lineHeight: 1.35 }}>
                                      {/* La unidad va SIEMPRE que haya artículo: es lo que hace
                                          falta para saber qué escribir, y no depende de que
                                          haya historial de precios. */}
                                      <span style={{ display: 'block', color: '#374151' }}>
                                        en <strong>{pista.unidad || 'unidad sin definir'}</strong>
                                      </span>
                                      {pista.hist ? (
                                        <>
                                          <span style={{ display: 'block' }}
                                            title={`Último precio unitario conocido, de ${MESES[pista.hist.mes - 1]} ${pista.hist.anio}`}>
                                            ${fmt(pista.hist.precio, 1)}/{pista.unidad || 'u'} · {MESES[pista.hist.mes - 1].slice(0, 3).toLowerCase()} {String(pista.hist.anio).slice(2)}
                                          </span>
                                          {pista.estimada !== null && (
                                            <button type="button"
                                              onClick={() => setCantidadGasto((p) => ({ ...p, [g.id_gasto]: String(pista.estimada) }))}
                                              title="Usar esta cantidad. Es una estimación con el último precio conocido: si el precio cambió, no da."
                                              style={{ background: 'none', border: 'none', padding: 0, color: '#2563eb', cursor: 'pointer', fontSize: '10px', fontWeight: 700 }}>
                                              ≈ {fmt(pista.estimada, 2)} {pista.unidad} →
                                            </button>
                                          )}
                                        </>
                                      ) : (
                                        <span style={{ display: 'block', color: '#b45309' }}>sin precio anterior</span>
                                      )}
                                    </span>
                                  )}
                                </>
                              );
                            })()}
                          </td>
                          <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
                            <button onClick={() => confirmarGasto(g, idSel, cantidadDefault)} disabled={procesandoGasto === g.id_gasto || !idSel || idSel === '__nuevo__' || !(Number(cantidadDefault) > 0)}
                              className="btn" style={{ fontSize: '11px', padding: '3px 8px', marginRight: '4px' }}>
                              {procesandoGasto === g.id_gasto ? '…' : 'Confirmar'}
                            </button>
                            <button onClick={() => descartarGasto(g)} disabled={procesandoGasto === g.id_gasto}
                              className="btn secondary" style={{ fontSize: '11px', padding: '3px 8px' }}>
                              Descartar
                            </button>
                            <button onClick={() => agregarItem(g.id_gasto)} disabled={procesandoGasto === g.id_gasto}
                              title="Este gasto trae más de un insumo"
                              style={{ display: 'block', margin: '3px auto 0', background: 'none', border: 'none', fontSize: '10.5px', color: '#2563eb', cursor: 'pointer', fontWeight: 600 }}>
                              + otro insumo
                            </button>
                          </td>
                        </tr>

                        {/* Los insumos adicionales del mismo gasto. El importe por renglón
                            solo hace falta cuando hay más de uno: es lo que define a qué
                            precio entró cada artículo. */}
                        {(itemsExtra[g.id_gasto] || []).map((it, i) => (
                          <tr key={`${g.id_gasto}-x${i}`} style={{ background: '#fefce8' }}>
                            <td />
                            <td style={{ fontSize: '11px', color: '#92400e', fontWeight: 600 }}>↳ también trae</td>
                            <td style={{ padding: '2px 4px' }}>
                              <input type="number" min={0} step={0.01} value={it.monto}
                                onChange={(e) => cambiarItem(g.id_gasto, i, 'monto', e.target.value)}
                                style={{ width: '100%', textAlign: 'right', fontSize: '12px' }} placeholder="$ de este" />
                            </td>
                            <td style={{ padding: '2px 4px' }}>
                              <select value={it.id_articulo} onChange={(e) => cambiarItem(g.id_gasto, i, 'id_articulo', e.target.value)}
                                style={{ width: '100%', fontSize: '12px' }}>
                                <option value="">— elegí el artículo —</option>
                                {artActivos.map((a) => <option key={a.id_articulo} value={a.id_articulo}>{a.articulo}</option>)}
                              </select>
                            </td>
                            <td style={{ padding: '2px 4px' }}>
                              {(() => {
                                const pista = it.id_articulo ? pistaDeCantidad(String(it.id_articulo), Number(it.monto) || 0) : null;
                                return (
                                  <>
                                    <input type="number" min={0} step={0.001} value={it.cantidad}
                                      onChange={(e) => cambiarItem(g.id_gasto, i, 'cantidad', e.target.value)}
                                      style={{ width: '100%', textAlign: 'right', fontSize: '12px' }}
                                      placeholder={pista?.unidad || 'cant.'} />
                                    {pista && (
                                      <span style={{ display: 'block', fontSize: '10px', color: '#6b7280', textAlign: 'right', marginTop: '2px' }}>
                                        en <strong>{pista.unidad || 'unidad sin definir'}</strong>
                                        {pista.hist && <> · ${fmt(pista.hist.precio, 1)}/{pista.unidad || 'u'}</>}
                                        {pista.estimada !== null && (
                                          <button type="button"
                                            onClick={() => cambiarItem(g.id_gasto, i, 'cantidad', String(pista.estimada))}
                                            style={{ background: 'none', border: 'none', padding: '0 0 0 4px', color: '#2563eb', cursor: 'pointer', fontSize: '10px', fontWeight: 700 }}>
                                            ≈ {fmt(pista.estimada, 2)} →
                                          </button>
                                        )}
                                      </span>
                                    )}
                                  </>
                                );
                              })()}
                            </td>
                            <td style={{ textAlign: 'center' }}>
                              <button onClick={() => sacarItem(g.id_gasto, i)}
                                style={{ background: 'none', border: 'none', color: '#dc2626', cursor: 'pointer', fontSize: '13px' }}>×</button>
                            </td>
                          </tr>
                        ))}
                        {(itemsExtra[g.id_gasto] || []).length > 0 && (
                          <tr style={{ background: '#fefce8' }}>
                            <td />
                            <td colSpan={5} style={{ fontSize: '10.5px', color: '#92400e', paddingBottom: '6px' }}>
                              Con más de un insumo, poné cuánto del gasto corresponde a cada uno — incluido el primero, acá abajo.
                              Sin eso la cantidad entra igual, pero el precio unitario no se actualiza: repartir el total en partes
                              iguales inventaría un precio que después valoriza el stock.
                              <input type="number" min={0} step={0.01} value={montoItem[g.id_gasto] || ''}
                                onChange={(e) => setMontoItem((p) => ({ ...p, [g.id_gasto]: e.target.value }))}
                                placeholder={`$ del primero (de $${fmt(num(g.monto), 0)})`}
                                style={{ marginLeft: '8px', width: '160px', fontSize: '11.5px', padding: '2px 6px' }} />
                            </td>
                          </tr>
                        )}
                        {creandoAqui && (
                          <tr>
                            <td colSpan={6} style={{ background: '#eff6ff', padding: '8px', borderRadius: '6px' }}>
                              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
                                <div>
                                  <label style={{ fontSize: '10px' }}>Nombre</label>
                                  <input type="text" value={nuevoArt.articulo} onChange={(e) => setNuevoArt((p) => ({ ...p, articulo: e.target.value }))}
                                    style={{ fontSize: '12px', padding: '4px 6px' }} placeholder="Ej: Cubos Oasis" disabled={guardandoArt} />
                                </div>
                                <div>
                                  <label style={{ fontSize: '10px' }}>Categoría</label>
                                  <input type="text" value={nuevoArt.categoria} onChange={(e) => setNuevoArt((p) => ({ ...p, categoria: e.target.value }))}
                                    style={{ fontSize: '12px', padding: '4px 6px' }} placeholder="Ej: Sustratos" disabled={guardandoArt} list="categorias-existentes" />
                                  <datalist id="categorias-existentes">{categorias.map((c) => <option key={c} value={c} />)}</datalist>
                                </div>
                                <div>
                                  <label style={{ fontSize: '10px' }}>Unidad</label>
                                  <select value={nuevoArt.unidad_medida} onChange={(e) => setNuevoArt((p) => ({ ...p, unidad_medida: e.target.value }))}
                                    style={{ fontSize: '12px', padding: '4px 6px', width: '105px' }} disabled={guardandoArt}>
                                    <option value="">— elegir —</option>
                                    {UNIDADES_MEDIDA.map((u) => <option key={u} value={u}>{u}</option>)}
                                  </select>
                                </div>
                                <button onClick={() => crearArticuloYAsignar(g.id_gasto)} className="btn" style={{ fontSize: '11px', padding: '5px 10px' }}
                                  disabled={guardandoArt || !nuevoArt.articulo.trim() || !nuevoArt.categoria.trim() || !nuevoArt.unidad_medida.trim()}>
                                  {guardandoArt ? 'Creando…' : 'Crear y asignar'}
                                </button>
                                <button onClick={() => setCreandoArticuloPara(null)} className="btn secondary" style={{ fontSize: '11px', padding: '5px 10px' }} disabled={guardandoArt}>
                                  Cancelar
                                </button>
                              </div>
                              {errorCrearArt && <p style={{ margin: '6px 0 0', fontSize: '11px', color: '#dc2626' }}>{errorCrearArt}</p>}
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
              <p style={{ margin: '8px 0 0', fontSize: '11px', color: '#92400e' }}>
                Confirmar suma la cantidad indicada a "Compras" del artículo para este mes. Descartar la oculta sin tocar el stock (ej: gastos que no son insumos físicos).
                Si el gasto ya trae artículo y cantidad cargados (Gastos → detalle de insumo), quedan pre-completados acá.
                {' '}Debajo de cada cantidad va <strong>en qué unidad</strong> se carga ese artículo y <strong>a cuánto se pagó la última vez</strong>, con el mes.
                El <strong>≈</strong> es la cantidad que daría ese importe a ese precio: se ofrece para apretar, no se completa sola — si el precio cambió no da,
                y una cantidad puesta por la app sin que nadie la mire entra al stock como si fuera un dato contado.
              </p>
            </div>
          )}

          {/* Panel de carga masiva */}
          {mostrarCarga && (
            <div className="card" style={{ marginBottom: '12px', border: '1px solid #93c5fd', background: '#eff6ff' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                <p style={{ margin: 0, fontSize: '13px', fontWeight: 700 }}>Carga masiva — {MESES[mes - 1]} {anio}</p>
                <div style={{ display: 'flex', gap: '4px' }}>
                  <button onClick={() => setCampoCarga('compras')} className={campoCarga === 'compras' ? 'btn' : 'btn secondary'} style={{ fontSize: '11px', padding: '3px 10px' }}>Compras</button>
                  <button onClick={() => setCampoCarga('stock_final')} className={campoCarga === 'stock_final' ? 'btn' : 'btn secondary'} style={{ fontSize: '11px', padding: '3px 10px' }}>Stock final</button>
                </div>
              </div>
              <p style={{ margin: '0 0 10px', fontSize: '11px', color: '#6b7280' }}>
                Pegá filas de tu remito, conteo o planilla, una por artículo: <code>Nombre del artículo · Cantidad</code> (funciona con tabulaciones, comas o espacios, tal cual se copia de Excel/Sheets). Esto <strong>reemplaza</strong> el valor de {campoCarga === 'compras' ? 'Compras' : 'Stock final'} de ese mes para cada artículo, no lo suma.
              </p>
              {!filasCarga ? (
                <>
                  <textarea rows={6} value={pegado} onChange={(e) => setPegado(e.target.value)}
                    placeholder={'Cubos Oasis\t50\nGreen Up\t20\nBandejas rúcula\t300'}
                    style={{ width: '100%', fontFamily: 'monospace', fontSize: '12px', border: '1px solid #e5e7eb', borderRadius: '6px', padding: '8px', resize: 'vertical' }} />
                  <div style={{ marginTop: '8px' }}>
                    <button onClick={analizarPegado} className="btn" style={{ fontSize: '12px' }} disabled={!pegado.trim()}>Analizar</button>
                  </div>
                </>
              ) : (
                <>
                  <table style={{ fontSize: '12px', width: '100%' }}>
                    <thead>
                      <tr>
                        <th style={{ textAlign: 'left' }}>Línea pegada</th>
                        <th style={{ textAlign: 'left', width: '220px' }}>Artículo</th>
                        <th style={{ textAlign: 'right', width: '100px' }}>{campoCarga === 'compras' ? 'Compras' : 'Stock final'}</th>
                        <th style={{ width: '30px' }}></th>
                      </tr>
                    </thead>
                    <tbody>
                      {filasCarga.map((f, i) => (
                        <tr key={i} style={{ background: f.id_articulo ? 'transparent' : '#fef2f2' }}>
                          <td style={{ color: '#9ca3af', fontFamily: 'monospace', fontSize: '11px' }}>{f.linea}</td>
                          <td style={{ padding: '2px 4px' }}>
                            <select value={f.id_articulo} onChange={(e) => actualizarFilaCarga(i, { id_articulo: e.target.value })}
                              style={{ width: '100%', fontSize: '12px', border: '1px solid #e5e7eb', borderRadius: '4px', padding: '3px 4px', color: f.id_articulo ? '#111827' : '#dc2626' }}>
                              <option value="">— sin coincidencia —</option>
                              {artActivos.map((a) => <option key={a.id_articulo} value={a.id_articulo}>{a.articulo}</option>)}
                            </select>
                          </td>
                          <td style={{ padding: '2px 4px' }}>
                            <input type="number" value={f.cantidad} onChange={(e) => actualizarFilaCarga(i, { cantidad: Number(e.target.value) || 0 })}
                              style={{ width: '100%', textAlign: 'right', fontSize: '12px', border: '1px solid #e5e7eb', borderRadius: '4px', padding: '3px 6px' }}
                              min={0} step={0.001} />
                          </td>
                          <td style={{ textAlign: 'center' }}>
                            <button onClick={() => quitarFilaCarga(i)} title="Quitar" style={{ background: 'none', border: 'none', color: '#dc2626', cursor: 'pointer', fontSize: '14px' }}>×</button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {filasCarga.some((f) => !f.id_articulo) && (
                    <p style={{ margin: '8px 0 0', fontSize: '11px', color: '#dc2626' }}>⚠ Las filas en rojo no encontraron artículo — elegilo del desplegable o quitá la fila.</p>
                  )}
                  <div style={{ marginTop: '10px', display: 'flex', gap: '8px', alignItems: 'center' }}>
                    <button onClick={confirmarCargaMasiva} className="btn" style={{ fontSize: '12px' }}
                      disabled={guardandoMasivo || !filasCarga.some((f) => f.id_articulo)}>
                      {guardandoMasivo ? 'Guardando…' : `Confirmar carga (${filasCarga.filter((f) => f.id_articulo).length})`}
                    </button>
                    <button onClick={() => { setFilasCarga(null); }} className="btn secondary" style={{ fontSize: '12px' }} disabled={guardandoMasivo}>
                      ← Volver a pegar
                    </button>
                  </div>
                </>
              )}
              {resultadoMasivo && <p style={{ margin: '10px 0 0', fontSize: '12px', fontWeight: 600, color: resultadoMasivo.startsWith('Error') ? '#dc2626' : '#059669' }}>{resultadoMasivo}</p>}
            </div>
          )}

          {/* ── Resumen de arriba ────────────────────────────────────────────────
              Una línea antes de la tabla. No es decoración: son las tres preguntas que se
              vienen a contestar acá —cuántos artículos, cuánto vale el stock, dónde se
              consumió más que el mes pasado— y hasta ahora había que leer la tabla entera
              para contestar cualquiera de las tres. */}
          {artActivos.length > 0 && (
            <p style={{ margin: '0 0 10px', fontSize: '12.5px', color: '#6b7280' }}>
              <strong style={{ color: '#111827' }}>{artActivos.length}</strong> {artActivos.length === 1 ? 'producto' : 'productos'}
              {' · '}Stock valorizado <strong style={{ color: '#111827' }}>${fmt(consolidado.valorizacionTotal, 0)}</strong>
              {consumosArriba > 0 && (
                <>
                  {' · '}
                  <span style={{ color: '#b45309' }}>
                    {consumosArriba} {consumosArriba === 1 ? 'consumo' : 'consumos'} arriba del mes pasado
                  </span>
                </>
              )}
              {/* El estado del guardado, uno solo para toda la tabla. Antes cada fila
                  mostraba su propio "✓ guardado": doce avisos de que todo está normal
                  compitiendo por la atención con los números, que es lo que hay que mirar.
                  Lo que importa saber es si quedó algo sin guardar, y eso es uno. */}
              {saving ? (
                <span style={{ marginLeft: '10px', color: '#2563eb', fontWeight: 600 }}>Guardando…</span>
              ) : Object.keys(editValues).length > 0 ? (
                <span style={{ marginLeft: '10px', color: '#d97706', fontWeight: 600 }}
                  title="Se guarda solo al salir del campo">
                  ● {Object.keys(editValues).length} sin guardar
                </span>
              ) : null}
            </p>
          )}

          <style>{CSS_TABLA}</style>

          {categorias.map((cat) => {
            const artscat = artActivos.filter((a) => a.categoria === cat);
            const resumenCat = artscat.map((a) => resumenArticulos.find((x) => x.art.id_articulo === a.id_articulo)!);
            const valorizadoCat = resumenCat.reduce((acc, r) => acc + (r?.valorizado ?? 0), 0);
            // La columna "Vs. teórico" solo existe si en este rubro hay algo con qué
            // comparar. Una columna de guiones ocupa el mismo ancho que una con datos y no
            // dice nada: en los rubros sin fórmula configurada era la mitad de la tabla.
            // La columna "Vs. teórico" se muestra SIEMPRE, aunque el rubro no tenga fórmula.
            //
            // Antes se escondía cuando no había con qué comparar, y el resultado fue que cada
            // rubro armaba su tabla con distinta cantidad de columnas: las de Packaging no
            // quedaban alineadas con las de Sustratos y la pantalla entera se veía torcida.
            // Una columna con guiones molesta menos que ocho columnas que bailan de bloque en
            // bloque — y además se puede recorrer la página de arriba abajo leyendo en vertical.
            const hayTeorico = resumenCat.some((r) => r && (r.usoTeorico !== null || r.esReferencia));
            const cols = 8;
            return (
              <div key={cat} className="card" style={{ marginBottom: '12px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: '8px', gap: '8px', flexWrap: 'wrap' }}>
                  <p style={{ margin: 0, fontSize: '11px', fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                    {cat}
                    <span style={{ fontWeight: 400, textTransform: 'none', letterSpacing: 0, color: '#9ca3af' }}>
                      {' · '}{artscat.length} {artscat.length === 1 ? 'producto' : 'productos'}
                      {valorizadoCat > 0 && ` · $${fmt(valorizadoCat, 0)}`}
                    </span>
                  </p>
                  {valorizadoCat > 0 && (
                    <button
                      onClick={() => copiarConAviso(
                        [['Artículo', 'Stock final', 'Valorizado'],
                          ...artscat.map((a) => {
                            const r = resumenArticulos.find((x) => x.art.id_articulo === a.id_articulo);
                            return [a.articulo, r?.fin ?? 0, Math.round(r?.valorizado ?? 0)];
                          }),
                          ['TOTAL', '', Math.round(valorizadoCat)]],
                        `Detalle de ${cat} copiado — pegalo en Excel`
                      )}
                      style={{ background: 'none', border: 'none', fontSize: '11px', color: '#2563eb', cursor: 'pointer', fontWeight: 600, padding: 0 }}
                    >
                      Copiar detalle
                    </button>
                  )}
                </div>
                <div style={{ overflowX: 'auto' }}>
                <table className="stk-tbl">
                  {/* Mismos anchos en todos los rubros: es lo que hace que las columnas se
                      lean en vertical de arriba abajo de la pagina en vez de bailar en cada
                      bloque. */}
                  <colgroup>
                    <col style={{ width: '24%' }} />
                    <col style={{ width: '10%' }} />
                    <col style={{ width: '10%' }} />
                    <col style={{ width: '9%' }} />
                    <col style={{ width: '10%' }} />
                    <col style={{ width: '13%' }} />
                    <col style={{ width: '13%' }} />
                    <col style={{ width: '11%' }} />
                  </colgroup>
                  <thead>
                    {/* Los tres bloques. El ojo no tiene que elegir entre ocho columnas
                        sueltas, sino entre "cuánto hay", "cuánto se usó" y "cuánto vale". */}
                    <tr className="stk-bloques">
                      <th />
                      <th colSpan={4}>Inventario</th>
                      <th colSpan={2} className="stk-sep">Consumo</th>
                      <th className="stk-sep">Valorización</th>
                    </tr>
                    <tr>
                      <th className="stk-art">Artículo</th>
                      <th className="stk-num">Stock inicial</th>
                      <th className="stk-num">Compras</th>
                      <th className="stk-num">Precio</th>
                      <th className="stk-num">Stock final</th>
                      <th className="stk-num stk-sep">Uso real</th>
                      <th className="stk-num" title="Uso real contra el teórico de la fórmula configurada. ≈ = referencia estimada (sin fórmula), no un target preciso.">
                        {hayTeorico ? 'Vs. teórico' : ''}
                      </th>
                      <th className="stk-num stk-sep">Valor stock</th>
                    </tr>
                  </thead>
                  <tbody>
                    {artscat.map((art) => {
                      const r = resumenArticulos.find((x) => x.art.id_articulo === art.id_articulo)!;
                      const vals = getEdit(art.id_articulo);
                      const modificado = editValues[art.id_articulo] !== undefined;
                      const hayDatos = !!(r.ini || r.comp || r.fin);
                      const diffRef = r.esReferencia && r.usoReferencia !== null ? r.usoReal - r.usoReferencia : null;
                      // Color solo cuando dice algo. Antes el uso real estaba siempre en
                      // verde: un color que aparece en todas las filas no distingue nada, y
                      // de paso le quitaba fuerza al rojo de las que sí están desviadas.
                      const sobreTeorico = r.diff !== null && hayDatos && r.diff > 0;
                      const pctAlto = r.pct !== null && Math.abs(r.pct) >= 20;
                      return (
                        <tr key={art.id_articulo} className={modificado ? 'stk-fila stk-pend' : 'stk-fila'}>
                          <td className="stk-art">
                            <span style={{ fontWeight: 600, color: '#111827' }}>{art.articulo}</span>
                            {art.unidad_medida && (
                              <span style={{ color: '#9ca3af', fontWeight: 400, fontSize: '11px' }}> · {art.unidad_medida}</span>
                            )}
                          </td>
                          {(() => {
                            const heredado = stockInicialHeredado(art.id_articulo);
                            // Rompió la cadena: lo que dice el inicial de este mes no es el
                            // final del anterior. Puede ser a propósito, pero tiene que verse.
                            const roto = heredado !== '' && Math.abs(num(vals.ini) - num(heredado)) > 0.0001;
                            return (
                              <td className="stk-num stk-edit">
                                <input type="number" className="stk-in" value={vals.ini}
                                  onChange={(e) => setField(art.id_articulo, 'ini', e.target.value)}
                                  onBlur={() => autoguardar(art.id_articulo)}
                                  onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                                  min={0} step={0.001} placeholder="—"
                                  style={roto ? { borderColor: '#f59e0b', background: '#fffbeb', color: '#92400e', fontWeight: 600 } : undefined}
                                  title={roto
                                    ? `No coincide con el stock final del mes anterior (${fmt(num(heredado))}). Si es a propósito, está bien; si no, revisá el recuento del mes pasado.`
                                    : 'Es el stock final del mes anterior. Se puede corregir: lo que escribas se guarda como el inicial de este mes.'} />
                                {roto && (
                                  <span className="stk-sub" style={{ color: '#b45309' }}>
                                    cierre anterior {fmt(num(heredado))}
                                  </span>
                                )}
                              </td>
                            );
                          })()}
                          {/* Compras: se edita, pero se ve como un número. El lápiz y el
                              borde aparecen al pasar por encima — un campo con marco en
                              cada fila convierte la tabla en un formulario. */}
                          <td className="stk-num stk-edit">
                            {editandoCompras === art.id_articulo ? (
                              <input type="number" className="stk-in stk-in-on" value={vals.comp} autoFocus
                                onChange={(e) => setField(art.id_articulo, 'comp', e.target.value)}
                                onBlur={() => { autoguardar(art.id_articulo); setEditandoCompras(null); }}
                                onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                                min={0} step={0.001} />
                            ) : (
                              <span style={{ display: 'inline-flex', gap: '5px', alignItems: 'center', justifyContent: 'flex-end' }}>
                                <span style={{ color: num(vals.comp) > 0 ? '#111827' : '#d1d5db', fontWeight: num(vals.comp) > 0 ? 600 : 400 }}>
                                  {num(vals.comp) > 0 ? fmt(num(vals.comp)) : '—'}
                                </span>
                                <button onClick={() => setEditandoCompras(art.id_articulo)} className="stk-lapiz"
                                  title="Corregir a mano lo comprado de este artículo este mes. Para registrar una compra nueva con su medio de pago, usá Cargar compra arriba.">
                                  ✏️
                                </button>
                                {num(vals.comp) > 0 && (
                                  <button className="stk-lapiz" onClick={() => {
                                    if (!confirm(`Se borra la compra de ${fmt(num(vals.comp))} de "${art.articulo}" en este mes. El GASTO no se toca: la plata salió igual. Esto solo saca la cantidad del stock. ¿Confirmás?`)) return;
                                    setField(art.id_articulo, 'comp', '0');
                                    setTimeout(() => autoguardar(art.id_articulo), 0);
                                  }} title="Borrar la compra de este artículo en este mes" style={{ color: '#dc2626' }}>
                                    ×
                                  </button>
                                )}
                              </span>
                            )}
                          </td>
                          <td className="stk-num" title="Se carga junto con la compra, no acá">
                            <span style={{ color: r.precio !== null ? '#374151' : '#d1d5db' }}>
                              {r.precio !== null ? '$' + fmt(r.precio, 1) : '—'}
                            </span>
                          </td>
                          <td className="stk-num stk-edit">
                            <input type="number" className="stk-in" value={vals.fin}
                              onChange={(e) => setField(art.id_articulo, 'fin', e.target.value)}
                              onBlur={() => autoguardar(art.id_articulo)}
                              onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                              min={0} step={0.001} placeholder="—" />
                          </td>
                          {/* Uso real con el mes pasado debajo: es la misma pregunta
                              —cuánto se usó— no dos. En columnas separadas había que
                              cruzar la vista de un lado al otro para compararlos. */}
                          <td className="stk-num stk-sep">
                            <span style={{ fontWeight: 700, fontSize: '13.5px', color: hayDatos ? (r.usoReal < 0 ? '#dc2626' : '#111827') : '#d1d5db' }}>
                              {hayDatos ? fmt(r.usoReal) : '—'}
                            </span>
                            {r.usoMesPasado !== null && (
                              <span className="stk-sub">
                                {hayDatos && r.pctVsMesPasado !== null ? (
                                  <>
                                    <span style={{ color: r.pctVsMesPasado > 5 ? '#b45309' : '#9ca3af', fontWeight: r.pctVsMesPasado > 5 ? 600 : 400 }}>
                                      {r.pctVsMesPasado > 0 ? '↑' : r.pctVsMesPasado < 0 ? '↓' : '·'}{fmt(Math.abs(r.pctVsMesPasado), 0)}%
                                    </span>
                                    <span style={{ color: '#9ca3af' }}> vs {fmt(r.usoMesPasado)}</span>
                                  </>
                                ) : (
                                  <span style={{ color: '#9ca3af' }}>mes pasado {fmt(r.usoMesPasado)}</span>
                                )}
                              </span>
                            )}
                          </td>
                          {(
                            <td className="stk-num">
                              {r.diff !== null && hayDatos ? (
                                <>
                                  <span style={{ fontWeight: 600, color: sobreTeorico ? (pctAlto ? '#dc2626' : '#b45309') : '#374151' }}>
                                    {r.diff > 0 ? '+' : ''}{fmt(r.diff)}
                                  </span>
                                  {r.pct !== null && (
                                    <span className="stk-sub" style={{ color: sobreTeorico ? (pctAlto ? '#dc2626' : '#b45309') : '#9ca3af' }}>
                                      {r.pct > 0 ? '+' : ''}{fmt(r.pct, 0)}% s/ {fmt(r.usoTeorico!)}
                                    </span>
                                  )}
                                </>
                              ) : diffRef !== null && hayDatos ? (
                                <>
                                  <span style={{ fontWeight: 600, color: diffRef > 0 ? '#b45309' : '#374151' }} title="Diferencia contra la referencia (uso del mes anterior ajustado por la variación de venta), no contra un teórico configurado.">
                                    ≈{diffRef > 0 ? '+' : ''}{fmt(diffRef)}
                                  </span>
                                  <span className="stk-sub" style={{ color: '#9ca3af' }}>ref. {fmt(r.usoReferencia!)}</span>
                                </>
                              ) : <span style={{ color: '#d1d5db' }}>—</span>}
                            </td>
                          )}
                          <td className="stk-num stk-sep">
                            <span style={{ color: r.valorizado !== null ? '#111827' : '#d1d5db' }}>
                              {r.valorizado !== null ? `$${fmt(r.valorizado, 0)}` : '—'}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                    {valorizadoCat > 0 && (
                      <tr className="stk-sub-total">
                        <td colSpan={cols - 1} className="stk-num">Subtotal {cat}</td>
                        <td className="stk-num stk-sep" style={{ fontWeight: 800 }}>${fmt(valorizadoCat, 0)}</td>
                      </tr>
                    )}
                  </tbody>
                </table>
                </div>
              </div>
            );
          })}

          {/* El total de todo, al pie. Los subtotales por rubro ya estaban; el número que
              se busca —cuánto vale el stock— había que sumarlo a mano. */}
          {consolidado.valorizacionTotal > 0 && (
            <div className="card" style={{ marginBottom: '12px', display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' }}>
              <span style={{ fontSize: '12.5px', fontWeight: 700, color: '#374151' }}>Valor total del stock</span>
              <span style={{ fontSize: '18px', fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}>${fmt(consolidado.valorizacionTotal, 0)}</span>
            </div>
          )}

          {/* Usos del sistema — referencia de los drivers de producción/venta del mes, colapsado */}
          <div className="card" style={{ marginBottom: '12px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer' }} onClick={() => setMostrarUsos((v) => !v)}>
              <p style={{ margin: 0, fontSize: '11px', fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                Usos del sistema (referencia) — {MESES[mes - 1]} {anio}
              </p>
              <span style={{ fontSize: '11px', color: '#9ca3af' }}>{mostrarUsos ? '▲' : '▼'}</span>
            </div>
            {mostrarUsos && (
              <div style={{ marginTop: '10px' }}>
                <p style={{ margin: '0 0 8px', fontSize: '11px', color: '#6b7280' }}>
                  Estos son los mismos números que alimentan el "Uso teórico" de cada artículo (asigná fórmula y factor en{' '}
                  <Link href="/admin/articulos" style={{ color: '#2563eb', fontWeight: 600 }}>Admin → Artículos</Link>).
                </p>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '8px' }}>
                {DRIVERS.map((d) => (
                  <div key={d.key} style={{ background: '#f9fafb', borderRadius: '6px', padding: '10px 12px' }}>
                    <p style={{ margin: '0 0 2px', fontSize: '10px', color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.3px' }}>{d.label}</p>
                    <p style={{ margin: 0, fontSize: '18px', fontWeight: 700, color: '#111827' }}>{fmt((drivers as any)[d.key] || 0)}</p>
                  </div>
                ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ===== VISTA: STOCK VALORIZADO ===== */}
      {vista === 'valorizado' && (() => {
        // Cuánta plata hay parada en insumos al cierre del mes: stock final × último precio
        // de compra conocido. Es el mismo número que usa el EERR para el costo variable, así
        // que si acá falta un precio, allá falta también.
        const val = calcularValorizacionMes(articulos, stocks, anio, mes);
        // Los artículos con stock pero sin precio conocido: su valor cuenta como cero y eso
        // baja el total sin que se note. Es el único error posible de esta pantalla.
        const sinPrecio = articulos
          .filter((a) => a.activo === 'SI')
          .map((a) => {
            const st = stocks.find((x) => x.id_articulo === a.id_articulo && String(x.anio) === String(anio) && String(x.mes) === String(mes));
            return { art: a, fin: st ? num(st.stock_final) : 0, precio: precioUltimoConocido(a.id_articulo) };
          })
          .filter((x) => x.fin > 0 && x.precio === null);
        return (
          <div className="card">
            <p className="card-title">Stock valorizado — {MESES[mes - 1]} {anio}</p>
            <p className="card-sub">Stock final de cada artículo por su último precio de compra conocido.</p>

            {val.porCategoria.length === 0 ? (
              <p style={{ margin: '10px 0 0', fontSize: '13px', color: '#9ca3af' }}>
                No hay stock final cargado en este mes, así que no hay nada que valorizar.
              </p>
            ) : (
              <>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px', marginTop: '10px', maxWidth: '480px' }}>
                  <tbody>
                    {val.porCategoria.map((c) => (
                      <tr key={c.categoria} style={{ borderBottom: '1px solid #f3f4f6' }}>
                        <td style={{ padding: '7px 0', color: '#374151' }}>{c.categoria}</td>
                        <td style={{ padding: '7px 0', textAlign: 'right', fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
                          ${fmt(c.valorizado, 0)}
                        </td>
                        <td style={{ padding: '7px 0 7px 14px', textAlign: 'right', fontSize: '11.5px', color: '#9ca3af', whiteSpace: 'nowrap' }}>
                          {val.total > 0 ? `${Math.round((c.valorizado / val.total) * 100)}%` : ''}
                        </td>
                      </tr>
                    ))}
                    <tr>
                      <td style={{ padding: '10px 0 0', fontWeight: 800, fontSize: '15px' }}>Total</td>
                      <td style={{ padding: '10px 0 0', textAlign: 'right', fontWeight: 800, fontSize: '15px', fontVariantNumeric: 'tabular-nums' }}>
                        ${fmt(val.total, 0)}
                      </td>
                      <td />
                    </tr>
                  </tbody>
                </table>

                {sinPrecio.length > 0 && (
                  <p style={{ margin: '12px 0 0', fontSize: '11.5px', color: '#b45309', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '6px', padding: '7px 9px' }}>
                    Estos artículos tienen stock pero ningún precio de compra conocido, así que entran valorizados en <strong>cero</strong>
                    {' '}y el total de arriba queda corto:{' '}
                    <strong>{sinPrecio.map((x) => `${x.art.articulo} (${fmt(x.fin)} ${x.art.unidad_medida})`).join(', ')}</strong>.
                    {' '}Se arregla cargando una compra de ese artículo con su precio.
                  </p>
                )}
              </>
            )}
          </div>
        );
      })()}

      {/* ===== VISTA: INFORME COMPARATIVO ===== */}
      {vista === 'informe' && (
        <div className="card">
          <p className="card-title">Uso mensual comparativo — últimos 6 meses</p>
          <p className="card-sub">
            Uso = Stock inicial + Compras − Stock final. Los meses hasta agosto de 2026 salen del Excel anterior a la app
            y van marcados con <strong>·h</strong>; de septiembre en adelante los calcula la app con el stock contado.
          </p>
          {(() => {
            // Lo que la app emparejó sola se muestra para poder desconfiar, y lo que no pudo
            // se nombra: sin eso esa fila no aparece y nadie se entera de que falta.
            const aprox = paresHistoricos.filter((x) => x.articulo && !x.exacto);
            const sinMatch = paresHistoricos.filter((x) => !x.articulo && x.tieneConsumo);
            const ok = paresHistoricos.filter((x) => x.articulo || !x.tieneConsumo).length;
            if (!aprox.length && !sinMatch.length) {
              return (
                <p style={{ margin: '0 0 8px', fontSize: '11px', color: '#166534' }}>
                  ✓ Los {ok} insumos del histórico (abr–ago 2026) están emparejados con el catálogo.
                </p>
              );
            }
            return (
              <div style={{ margin: '0 0 8px', fontSize: '11px', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '6px', padding: '7px 9px' }}>
                {aprox.length > 0 && (
                  <p style={{ margin: 0, color: '#92400e' }}>
                    Nombres emparejados por parecido:{' '}
                    {aprox.map((x) => `"${x.excel}" → ${x.articulo}`).join(' · ')}.
                    {' '}Si alguno no corresponde, avisame.
                  </p>
                )}
                {sinMatch.length > 0 && (
                  <p style={{ margin: aprox.length ? '5px 0 0' : 0, color: '#b45309' }}>
                    Sin artículo en el catálogo (no aparecen en la tabla):{' '}
                    <strong>{sinMatch.map((x) => x.excel).join(', ')}</strong>.
                    {' '}Creálos en Admin → Artículos de stock o decime cómo se llaman acá.
                  </p>
                )}
              </div>
            );
          })()}
          <div style={{ overflowX: 'auto' }}>
            <table style={{ fontSize: '12px', minWidth: '700px' }}>
              <thead>
                <tr>
                  <th>Artículo</th>
                  <th style={{ textAlign: 'center', width: '50px' }}>U.</th>
                  {mesesInforme.map((m) => (
                    <th key={m.label} style={{ textAlign: 'right', width: '90px', whiteSpace: 'nowrap' }}>{m.label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {categorias.map((cat) => {
                  const artscat = artActivos.filter((a) => a.categoria === cat);
                  const hayDatos = artscat.some((a) =>
                    mesesInforme.some((m) => getUso(a.id_articulo, m.anio, m.mes) !== null) ||
                    resumenArticulos.find((x) => x.art.id_articulo === a.id_articulo)?.esReferencia
                  );
                  if (!hayDatos) return null;
                  return (
                    <>
                      <tr key={'cat-' + cat} style={{ background: '#f8fafc' }}>
                        <td colSpan={2 + mesesInforme.length} style={{ fontWeight: 700, fontSize: '11px', color: '#374151', textTransform: 'uppercase', letterSpacing: '0.3px', padding: '6px 8px' }}>{cat}</td>
                      </tr>
                      {artscat.map((art) => {
                        const usos = mesesInforme.map((m) => getUso(art.id_articulo, m.anio, m.mes));
                        const rActual = resumenArticulos.find((x) => x.art.id_articulo === art.id_articulo);
                        if (usos.every((u) => u === null) && !rActual?.esReferencia) return null;
                        const maxUso = Math.max(...usos.filter((u): u is number => u !== null));
                        const ultimoIdx = mesesInforme.length - 1;
                        return (
                          <tr key={art.id_articulo}>
                            <td style={{ fontWeight: 500 }}>{art.articulo}</td>
                            <td style={{ textAlign: 'center', color: '#9ca3af', fontSize: '11px' }}>{art.unidad_medida}</td>
                            {usos.map((u, i) => {
                              // Mes actual sin carga todavía + artículo sin fórmula: mostramos la
                              // referencia estimada en vez de un guión, para que sirva como comparación.
                              if (u === null && i === ultimoIdx && rActual?.esReferencia) {
                                return (
                                  <td key={i} style={{ textAlign: 'right', fontStyle: 'italic', color: '#7c6fda' }}
                                    title="Referencia estimada: uso del mes anterior ajustado por variación de venta total.">
                                    ≈{fmt(rActual.usoReferencia!)}
                                  </td>
                                );
                              }
                              return (
                                <td key={i} style={{
                                  textAlign: 'right',
                                  fontWeight: u === maxUso && u > 0 ? 700 : 400,
                                  color: u === null ? '#e5e7eb' : u > 0 ? '#1f2937' : '#dc2626',
                                  background: u !== null && u > 0 && maxUso > 0
                                    ? `rgba(5, 150, 105, ${0.05 + (u / maxUso) * 0.2})`
                                    : 'transparent',
                                }}>
                                  {u === null ? '—' : u.toLocaleString('es-AR', { maximumFractionDigits: 3 })}
                                  {usoEsHistorico(art.id_articulo, mesesInforme[i].anio, mesesInforme[i].mes) && (
                                    <span title="Dato del Excel anterior a la app" style={{ color: '#9ca3af', fontSize: '9px' }}> ·h</span>
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        );
                      })}
                    </>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
