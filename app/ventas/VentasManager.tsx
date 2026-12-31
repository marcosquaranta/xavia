'use client';
import { useState, useEffect, useRef, useCallback } from 'react';
import VentasPorCliente from './VentasPorCliente';
import { choquesDeCarga } from '@/lib/cargaMezclada';
import { repetidaDeAlLado, textoRepetida, type Repetida } from '@/lib/ventaRepetida';
import Link from 'next/link';
import type { ClienteVenta, PrecioVenta, VentaDia, PedidoFijo } from '@/lib/types';
import { ventasCargadasSemana, precioFinal } from '@/lib/estadisticasVentas';
import { nombreClienteVisible } from '@/lib/clientes';
import { ARTICULOS_UNIDAD, KEYS_UNIDAD, KEYS_KG, KG_POR_CAJON, kgDeCajones, cajonesDeKg, type Articulo } from '@/lib/articulos';
import AcuseFacturacion, { type Acuse } from '@/components/AcuseFacturacion';
import { DIAS_CAMARA_ALERTA } from '@/lib/camara';

// Los artículos salen del catálogo (lib/articulos.ts), no de una lista escrita acá: esa
// lista estaba repetida en veinticinco archivos y agregar un producto significaba
// encontrarlos todos. Se cargan solo los ACTIVOS —la bandeja de rúcula ya no se hace— pero
// las ventas viejas que la tienen se siguen leyendo y valorizando igual.
// Los artículos dados de alta desde Admin → Artículos de venta llegan por props y se
// mezclan acá con los del código: una sola lista, armada en un solo lugar. Si se leyeran
// del módulo, un producto nuevo no aparecería hasta el próximo deploy, que es justo lo que
// esta pantalla dejó de necesitar.
function listasDe(extras: Articulo[]) {
  const unidad = [...ARTICULOS_UNIDAD, ...extras.filter(a => a.activo && a.unidad === 'unidad')];
  const PP = unidad.filter(a => a.principal);
  const PE = unidad.filter(a => !a.principal && !a.seccionAparte);
  return {
    unidad,
    PP, PE, ALL: [...PP, ...PE],
    // Los de sección aparte van en su propia tabla, abajo, y solo con los clientes que los
    // compran. Como columnas de la grilla principal aparecían para los veinte clientes que
    // no los compran, y esa grilla ya tiene una fila por sucursal: se volvía ilegible.
    APARTE: unidad.filter(a => a.seccionAparte),
  };
}

interface LineaCarga {
  id_control:string; nombre_cliente:string;
  // Las cantidades van por clave de artículo: agregar uno no cambia este tipo.
  [key:string]:string|number;
}
// Resumen de texto (cantidades por cliente y por producto) para el mensaje de "Cargar ventas".
function resumenCarga(lineas: LineaCarga[], articulosUnidad: Articulo[]): string {
  // La lista completa y no ALL: el mensaje de confirmación tiene que nombrar TODO lo que se
  // cargó, incluidas las ensaladas, que se cargan en su propia sección. Si sale de la misma
  // lista que arma la grilla, lo que no está en la grilla se confirma en silencio.
  const claveProd = [...articulosUnidad.map(p=>({key:p.key as keyof LineaCarga & string, label:p.label, u:'u'})), {key:'rucula_kg' as const,label:'Rúcula',u:'kg'}, {key:'lechuga_kg_crespa' as const,label:'Lechuga Crespa',u:'kg'}, {key:'lechuga_kg_roble' as const,label:'Lechuga Roble',u:'kg'}];

  // El desglose por CULTIVO dentro de cada cliente, que es contra lo que se controla lo que
  // se subió al camión. El total por cliente solo no alcanza: "La Esperanza 60 u" no dice
  // si fueron 40 rúculas y 20 crespas o al revés, que es justo lo que hay que verificar.
  // Las unidades y los kilos se cuentan SEPARADOS.
  //
  // Antes iban al mismo total: un cliente con 40 rúculas y 22,5 kg aparecía como "62,5 u".
  // No es un número con una unidad rara, es un número que no significa nada — y es contra
  // ese número que se controla lo que se subió al camión. Ese era el "a veces suma mal".
  const porCliente = new Map<string, { unidades: number; kilos: number; prods: Map<string, number> }>();
  const porProducto = new Map<string, number>();
  for (const l of lineas) {
    for (const p of claveProd) {
      const v = Number((l as any)[p.key]) || 0;
      if (v <= 0) continue;
      const etiqueta = `${p.label}${p.u === 'kg' ? ' (kg)' : ''}`;
      if (!porCliente.has(l.nombre_cliente)) porCliente.set(l.nombre_cliente, { unidades: 0, kilos: 0, prods: new Map() });
      const c = porCliente.get(l.nombre_cliente)!;
      if (p.u === 'kg') c.kilos += v; else c.unidades += v;
      c.prods.set(etiqueta, (c.prods.get(etiqueta) || 0) + v);
      porProducto.set(`${p.label} (${p.u})`, (porProducto.get(`${p.label} (${p.u})`) || 0) + v);
    }
  }

  const fmt = (n:number) => n.toLocaleString('es-AR');
  const bloquesCliente = Array.from(porCliente.entries())
    // Por unidades y, a igualdad, por kilos: ordenar por la suma de las dos cosas sería
    // volver a mezclarlas.
    .sort((a,b)=> (b[1].unidades-a[1].unidades) || (b[1].kilos-a[1].kilos))
    .map(([cliente, d]) => {
      const detalle = Array.from(d.prods.entries())
        .sort((a,b)=>b[1]-a[1])
        .map(([prod, cant]) => `    ${fmt(cant)} ${prod}`)
        .join('\n');
      const cabecera = [
        d.unidades > 0 ? `${fmt(d.unidades)} u` : '',
        d.kilos > 0 ? `${fmt(Math.round(d.kilos * 10) / 10)} kg` : '',
      ].filter(Boolean).join(' · ');
      return `${cliente.toUpperCase()} — ${cabecera}\n${detalle}`;
    })
    .join('\n\n');
  const lineasProducto = Array.from(porProducto.entries()).sort((a,b)=>b[1]-a[1]).map(([p,t])=>`· ${p}: ${fmt(t)}`).join('\n');
  return `\n${bloquesCliente}\n\nTotal por producto:\n${lineasProducto}`;
}
// Las claves que se pueden cargar hoy. Derivadas del catálogo: antes era una unión escrita
// a mano y cada Record<PK,...> de abajo había que actualizarlo a mano también.
type PK = string;
// Un registro vacío con todas las claves activas. Reemplaza los seis objetos literales que
// había que mantener en paralelo.
const vacio = <T,>(v: T): Record<PK, T> => Object.fromEntries(KEYS_UNIDAD.map(k => [k, v])) as Record<PK, T>;
type SV = { rucula:number; lechuga_crespa:number; hoja_roble:number };
// lechuga_kg (legacy, sin distinguir variedad) sigue en el shape porque calcStats la
// sigue sumando para no perder historial, aunque esta pantalla ya no la usa.
type SKG = { rucula_kg:number; lechuga_kg:number; lechuga_kg_crespa:number; lechuga_kg_roble:number };
type Stats = { semanaActual:SV; semanaAnterior:SV; mesActual:SV; mesAnterior:SV; kg:{semanaActual:SKG;semanaAnterior:SKG;mesActual:SKG;mesAnterior:SKG} };
interface Fila { id_control:string; nombre_cliente:string; sucursal:string; nombre_display:string; tipo:string; unidad:'paq'|'kg'|'' }
type Ctds = Record<string, Record<PK,string>>;
// Claves KG editables desde esta pantalla — lechuga_kg (legacy, precio único sin variedad)
// ya no se carga acá, solo se preserva lo ya guardado (ver /api/ventas/guardar).
type KGK = 'rucula_kg'|'lechuga_kg_crespa'|'lechuga_kg_roble';
type CKG = Record<string, Record<KGK,string>>;
type Ests = Record<string, Record<PK,'idle'|'saving'|'saved'|'error'>>;
const EQ: Record<PK,string> = vacio('');
const EQ_KG: Record<KGK,string> = { rucula_kg:'', lechuga_kg_crespa:'', lechuga_kg_roble:'' };

function mkFilas(cs: ClienteVenta[], freq: Record<string,number>): Fila[] {
  const out: Fila[] = [];
  const ordenMap: Record<string,number> = {};
  for (const c of cs) {
    if (c.activo!=='SI') continue;
    ordenMap[c.id_control] = Number(c.orden) || 0;
    const unidad = c.unidad || 'paq';
    const sucs = c.sucursales ? c.sucursales.split('|').map(s=>s.trim()).filter(Boolean) : [];
    if (!sucs.length) { out.push({id_control:c.id_control,nombre_cliente:c.nombre_xubio,sucursal:c.nombre_xubio,nombre_display:nombreClienteVisible(c),tipo:c.tipo_factura,unidad}); }
    else { for (const s of sucs) out.push({id_control:c.id_control,nombre_cliente:c.nombre_xubio,sucursal:s,nombre_display:`${nombreClienteVisible(c)} · ${s.split(' ').slice(-1)[0]}`,tipo:c.tipo_factura,unidad}); }
  }
  // Orden manual (Admin → Clientes de venta) tiene prioridad si está fijado — más bajo
  // primero. Sin orden fijado (0), cae al criterio de siempre: frecuencia de compra
  // descendente. Un cliente con orden fijado siempre va antes que uno sin fijar.
  return out.sort((a,b)=>{
    const oa=ordenMap[a.id_control]||0, ob=ordenMap[b.id_control]||0;
    if (oa>0 && ob>0) return oa-ob;
    if (oa>0) return -1;
    if (ob>0) return 1;
    return (freq[b.id_control]||0)-(freq[a.id_control]||0);
  });
}

// La fecha de HOY en Argentina, no en UTC.
//
// `new Date().toISOString()` da la fecha UTC, y acá son UTC−3: entre las 21 y la medianoche
// toISOString ya devuelve el día siguiente. Eso corría un día la fecha por defecto del
// formulario y, peor, la ventana de "comprometido": las ventas de hoy se iban al bucket de
// los próximos días. Cargando a la tarde-noche, que es cuando se carga, los totales daban
// distinto que a la mañana — ese era el "a veces suma mal".
function hoyArg(): string {
  return new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString().split('T')[0];
}
function sumarDiasStr(f: string, n: number): string {
  const d = new Date(f + 'T12:00:00');
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const soloDia = (v: any) => String(v || '').split(/[T ]/)[0];

export default function VentasManager({clientes,precios,frecuencias,stats,pedidosFijos,initialFecha,articulosExtra=[]}:{clientes:ClienteVenta[];precios:PrecioVenta[];frecuencias:Record<string,number>;stats:Stats;pedidosFijos:PedidoFijo[];initialFecha?:string;articulosExtra?:Articulo[]}) {
  // El catálogo de esta pantalla = los del código + los dados de alta desde Admin.
  const {unidad:ARTS_UNIDAD, PP, PE, ALL, APARTE} = listasDe(articulosExtra);
  // ── Las claves que se mandan al guardar ───────────────────────────────────────────
  //
  // La pantalla MUESTRA los artículos dados de alta en Admin (ARTS_UNIDAD los trae), pero
  // al armar el pedido usaba KEYS_UNIDAD, la lista del código. Resultado: se tipeaba la
  // cantidad de berro, se veía en pantalla, y al guardar esa columna iba en cero. La venta
  // se perdía sin un solo error.
  const KEYS_ENVIO = ARTS_UNIDAD.map((a) => a.key);
  const hoy = hoyArg();
  const [fecha,setFecha]=useState(initialFecha || hoy);
  const [fc,setFc]=useState<Record<string,string>>({});
  const [ctds,setCtds]=useState<Ctds>({});
  const [ests,setEsts]=useState<Ests>({});
  const [disp,setDisp]=useState<Record<PK,string>>(vacio(''));
  const [loading,setLoading]=useState(false);
  const [exp,setExp]=useState(false);
  const [msg,setMsg]=useState<{t:'ok'|'err';s:string}|null>(null);
  // ── Cargar sobre un día ya facturado ────────────────────────────────
  //
  // El servidor no guarda una venta nueva de un cliente al que ya se le facturó esa fecha:
  // ahí nació la duplicación del 26-nov-2026 (ver /api/ventas/guardar). Contesta 409 con el
  // detalle, y acá se pregunta.
  //
  // El guardado de esta pantalla es automático al salir de la celda, así que un 409 sin
  // esto dejaba la celda en rojo y nada más: el peor resultado posible — la advertencia más
  // importante de la pantalla, convertida en un borde de color.
  const [avisoSegunda,setAvisoSegunda]=useState<{
    clave:string; cliente:string; sucursal:string; comprobantes:string[]; reintentar:()=>void;
  }|null>(null);
  // Las que ya se confirmaron en esta sesión: no se vuelve a preguntar por cada celda del
  // mismo cliente. Es una ref y no estado porque la lee `save` en el mismo tick del click.
  const segundasOk=useRef<Set<string>>(new Set());
  // El acuse de la última carga. Se muestra como pantalla completa: confirma lo que Xubio
  // tiene de verdad, no solo que el pedido salió.
  const [acuse,setAcuse]=useState<Acuse|null>(null);
  // El resumen de la ultima carga, para mostrarlo DENTRO del acuse.
  const [resumenCargaTxt,setResumenCarga]=useState<string>('');
  const [delDia,setDelDia]=useState<VentaDia[]>([]);
  // ── La confirmación previa a precargar ──────────────────────────────────────────────
  //
  // El botón escribía en la planilla de una. El que carga venía de tipear veinte celdas y
  // el único control de lo que estaba por guardar era volver a mirar la grilla.
  // `pedirConfirmacion` arma el resumen, lo muestra y DEJA LA PROMESA ABIERTA hasta que la
  // persona decide: así la tarjeta sigue esperando y recién pasa a la sucursal siguiente
  // cuando el guardado terminó de verdad.
  const [confirmacion,setConfirmacion]=useState<null|{
    idControl:string; cliente:string; total:number;
    filas:{sucursal:string; detalle:string; importe:number; yaCargado:string; igual:boolean}[];
  }>(null);
  // ── ¿Es la misma venta del día de al lado? ──────────────────────────────────────
  //
  // Al revisar antes de cargar se comparan las cantidades con las del día anterior y el
  // siguiente (ver lib/ventaRepetida.ts). Con una igual no se puede cargar hasta decir si es
  // real o eliminarla. `reales` son las ya contestadas, por destino.
  const [repes,setRepes]=useState<Record<string,Repetida>>({});
  const [reales,setReales]=useState<Set<string>>(new Set());
  const [sinComparar,setSinComparar]=useState(false);
  const [eliminando,setEliminando]=useState('');
  const revisando=useRef(false);
  const resolverConfirmacion=useRef<null|((r:{ok:boolean;error?:string;cancelado?:boolean})=>void)>(null);

  // ── Por cliente o por articulo ────────────────────────────────────────────────────
  //
  // La grilla esta organizada por ARTICULO: un mismo cliente aparece en tres tablas y hay
  // que buscarlo en cada una. La vista por cliente lo da vuelta: se elige el cliente una
  // vez y se carga todo lo suyo junto.
  //
  // Las dos conviven y no es indecision: cargar rucula a dieciseis clientes de corrido se
  // hace mejor en una grilla, y eso lo dijo Juan Pablo antes de que esto existiera. La que
  // se elige queda guardada en el navegador, asi que cada uno abre en la suya.
  const [vista,setVista]=useState<'cliente'|'grilla'>('cliente');
  useEffect(()=>{
    try{ const v=localStorage.getItem('xavia_vista_ventas'); if(v==='grilla'||v==='cliente') setVista(v); }catch{}
  },[]);
  function cambiarVista(v:'cliente'|'grilla'){
    setVista(v);
    try{ localStorage.setItem('xavia_vista_ventas',v); }catch{}
  }

  const [showP,setShowP]=useState(false);
  // Mostrar también los clientes sin precio de paquete. Apagado: son los que no compran así.
  const [mostrarSinPrecio,setMostrarSinPrecio]=useState(false);
  const [showPreExport,setShowPreExport]=useState(false);
  // El paso intermedio antes de facturar. Lo que sale de aca se emite en AFIP y no se
  // deshace: tiene que poder mirarse antes, no despues.
  const [preCargar,setPreCargar]=useState<LineaCarga[]|null>(null);
  const [correlaA,setCorrelaA]=useState<string>('');
  const [correlaB,setCorrelaB]=useState<string>('');
  const [enviarEmail,setEnviarEmail]=useState(true);
  const [limpiando,setLimpiando]=useState(false);
  type CamaraCultivo = { stockActual:number; diasPromedio:number; diasMasViejo:number; cantidadMasVieja:number; cajones?:{stockActual:number;diasPromedio:number;diasMasViejo:number;cantidadMasVieja:number} };
  const [stockCamara,setStockCamara]=useState<{rucula:CamaraCultivo;lechuga_crespa:CamaraCultivo;lechuga_roble:CamaraCultivo;albahaca:CamaraCultivo;factorGrPaq:{rucula:number;lechuga_crespa:number;lechuga_roble:number;albahaca:number};ventasHoyYaDescontadas:boolean}|null>(null);
  const [ctdsKg,setCtdsKg]=useState<CKG>({});
  // ── Avisar antes de irse con una venta a medio cargar ─────────────────────────────
  //
  // Lo que se tipea acá no está guardado hasta que se aprieta Cargar: hay un guardado
  // automático con retraso, pero cerrar la pestaña en el medio se lleva lo último, y una
  // venta que se escribió y no se mandó no existe en ningún lado —ni en la app, ni en
  // Xubio— y nadie se entera hasta que el cliente reclama la factura.
  //
  // El navegador no deja elegir el texto del cartel (lo fija él, por seguridad): lo único
  // que se puede decidir es si aparece. Por eso aparece solo cuando hay algo tipeado sin
  // enviar, y no siempre: un cartel que sale cada vez que uno se va se aprende a ignorar.
  const hayCargaSinEnviar = Object.values(ctds).some((fila: any) =>
    Object.values(fila || {}).some((v: any) => Number(v) > 0),
  ) || Object.values(ctdsKg).some((fila: any) =>
    Object.values(fila || {}).some((v: any) => Number(v) > 0),
  );
  useEffect(() => {
    if (!hayCargaSinEnviar) return;
    const avisar = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', avisar);
    return () => window.removeEventListener('beforeunload', avisar);
  }, [hayCargaSinEnviar]);
  const [ventas7,setVentas7]=useState<VentaDia[]>([]);
  const [facturadasHoy,setFacturadasHoy]=useState<VentaDia[]>([]);
  const [ventasSemana,setVentasSemana]=useState<VentaDia[]>([]);
  // Ventas ya cargadas (facturadas o no) para hoy/mañana/pasado — a diferencia del resto
  // de esta pantalla (que carga día por día), esto mira 3 días para adelante porque las
  // ventas se cargan con un día de anticipación, para la fecha de entrega correcta.
  const [ventasComprometidas,setVentasComprometidas]=useState<VentaDia[]>([]);
  const [verDetalleComprometido,setVerDetalleComprometido]=useState(false);
  // Detalle por cliente de "Ventas de hoy"/"Comprometidas Xd más" en las tarjetas de
  // stock por cultivo — key: `${cultivo}__${bucket}` del que está expandido, o null.
  const [detalleAbierto,setDetalleAbierto]=useState<string|null>(null);
  // Cosecha prevista — a pedido explícito, NO se calcula sola: campo libre para cargar a
  // mano si se la quiere contemplar en "disponible para venta" ese día en particular.
  const [cosechaManual,setCosechaManual]=useState<Record<'rucula'|'lechuga_crespa'|'lechuga_roble',string>>({rucula:'',lechuga_crespa:'',lechuga_roble:''});
  // Celdas pre-cargadas desde un Pedido fijo (todavía no tocadas por el usuario) — se
  // marcan distinto para dejar en claro que es una sugerencia, no algo ya guardado.
  const [prefijo,setPrefijo]=useState<Set<string>>(new Set());
  const ctdsKgLive=useRef<CKG>({});
  // De qué fecha son las cantidades que hay en pantalla ('' = todavía no se leyó).
  const diaCargado=useRef('');
  const turnoCarga=useRef(0);
  const fechaActual=useRef(fecha); fechaActual.current=fecha;
  const [errorCarga,setErrorCarga]=useState(false);
  // Referencias directas a los inputs KG del DOM — fuente de verdad para saveKg
  const kgInputRefs=useRef<Record<string,Record<KGK,HTMLInputElement|null>>>({});
  type EstKG = Record<string,Record<KGK,'idle'|'saving'|'saved'|'error'>>;
  const [estsKg,setEstsKg]=useState<EstKG>({});
  const tmrs=useRef<Record<string,ReturnType<typeof setTimeout>>>({});

  // ── Sin tilde: si tiene precio, se muestra ────────────────────────────────────────
  //
  // Había un tilde "Albahaca" que agregaba o sacaba esos artículos de la grilla. Hoy sobra:
  // cada celda ya se decide sola por el precio del cliente —sin precio no se deja cargar—,
  // así que un cliente que no compra albahaca ve "sin precio" y listo. El tilde solo
  // agregaba una forma de esconder sin querer un artículo que sí se vende.
  const prods = ALL;
  const filas = mkFilas(clientes,frecuencias);
  // Solo los clientes con precio cargado en alguna ensalada. Tener precio es lo que
  // significa "a este cliente se le vende esto": sin precio la venta se cargaría en
  // cantidad y saldría en $0 en la factura.
  //
  // Se mira con `precioFinal` y no con el precio exacto de la sucursal, igual que la grilla
  // de paquetes. Con la comparación exacta, un cliente con la lista cargada a nivel cliente
  // (sin sucursal) o en otra sucursal aparecía en paquetes y NO acá: el precio estaba puesto
  // y la sección seguía sin mostrarlo, sin ninguna forma de darse cuenta por qué.
  const tienePrecioEnsalada = (f: Fila) => {
    const cli = clientes.find((c) => String(c.id_control) === String(f.id_control));
    return APARTE.some((a) => precioFinal(precios, String(f.id_control), f.sucursal, a.key, cli) > 0);
  };
  // El mismo escape que en paquetes: esconder a alguien que SÍ compra porque falta cargarle
  // el precio deja una venta sin forma de cargarse, y eso es peor que la fila de más.
  // Sin filtrar por `unidad`: un cliente de cajón puede comprar ensaladas o albahaca, y
  // excluirlo por cómo se le vende la rúcula lo dejaba sin dónde cargarlas.
  const filasEnsalada = mostrarSinPrecio ? filas : filas.filter(tienePrecioEnsalada);
  const totsEnsalada: Record<string,number> = Object.fromEntries(
    APARTE.map(a=>[a.key, filasEnsalada.reduce((acc,f)=>acc+(Number(q(f.id_control,f.sucursal,a.key))||0),0)]),
  );

  function pr(id:string,suc:string,k:PK){const r=precios.find(p=>String(p.id_control)===String(id)&&p.sucursal_obs===suc);return r?Number((r as any)[k]||0):0;}
  function q(id:string,suc:string,k:PK){return ctds[`${id}__${suc}`]?.[k]||'';}
  function e(id:string,suc:string,k:PK){return ests[`${id}__${suc}`]?.[k]||'idle';}
  function se(id:string,suc:string,k:PK,v:'idle'|'saving'|'saved'|'error'){
    setEsts(p=>({...p,[`${id}__${suc}`]:{...(p[`${id}__${suc}`]||{}),[k]:v}as any}));
  }

  // Cargar stock en cámara
  useEffect(()=>{
    fetch('/api/stocks/camara').then(r=>r.json()).then(j=>{ if(j.rucula&&j.lechuga_crespa&&j.lechuga_roble) setStockCamara(j); }).catch(()=>{});
  },[]);

  // Cargar correlativo actual al iniciar
  useEffect(()=>{
    fetch('/api/ventas/historial').then(r=>r.json()).then(j=>{
      if(j.lastA) setCorrelaA(String(j.lastA+1));
      if(j.lastB) setCorrelaB(String(j.lastB+1));
    }).catch(()=>{});
  },[]);

  async function limpiarDia(todo=false){
    const msg2 = todo ? '¿Limpiar TODAS las ventas de la hoja? Esto no se puede deshacer.' : `¿Limpiar todas las ventas del ${fecha}?`;
    if(!confirm(msg2)) return;
    setLimpiando(true);
    try{
      await fetch('/api/ventas/limpiar',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({fecha,limpiarTodo:todo})});
      setCtds({}); setEsts({});
      setMsg({t:'ok',s:todo?'Hoja limpiada':'Día limpiado'});
    }catch(e:any){setMsg({t:'err',s:e.message});}
    setLimpiando(false);
  }

  // ── Lo que la pantalla muestra es lo que hay en la planilla ────────────────────────
  //
  // Esto era un useEffect y nada mas: se sembraba al entrar y al cambiar de fecha. El
  // problema aparecia despues de precargar. Precargar GUARDA la venta y, con fecha de hoy
  // o de mañana, no factura nada: la fila queda en la planilla, sin exportar, esperando al
  // reparto. Pero la tarjeta se limpiaba igual —se borraba del estado local, que es lo
  // unico que lee `q()`— y el cliente volvia a decir "sin cargar".
  //
  // Para el que esta cargando eso se ve exactamente como que se perdio la venta. Y lo que
  // venia despues era peor: el boton "Cargar ventas" manda lo que la pantalla TIENE y el
  // servidor lo compara contra la planilla, asi que las filas invisibles salian como
  // "esta en la planilla sin facturar pero NO estaba en lo que revisaste" y no se cargaba
  // nada. (Marcos, 21-dic-2026, cargando el 22/12: "pongo precargar en otros clientes y se
  // borra lo que puse y no queda cargado".)
  //
  // Ahora no se limpia nunca a mano: despues de cada operacion se vuelve a leer la fecha y
  // la pantalla queda mostrando lo que la planilla tiene sin facturar. Las dos cosas salen
  // de la misma lectura, asi que no pueden discrepar. Lo que SE facturo desaparece solo,
  // porque esta lectura solo trae las filas sin exportar — y lo que fallo al facturar se
  // queda a la vista, que antes tambien se borraba.
  //
  // ── Lo que hay en pantalla es de UN día, y se sabe de cuál ───────────────────────
  //
  // Al cambiar de fecha, si la lectura del día nuevo fallaba o llegaba después que otra, las
  // cantidades del día anterior quedaban en pantalla con la fecha nueva puesta. El 30-dic-2026
  // se cargó La Esperanza para el 31 y se guardaron con ella Mamina y Refinería del 30.
  // Ahora se vacía antes de leer, una respuesta vieja se descarta, y sin saber de qué día es
  // lo que se ve no se guarda nada (ver `delDiaCorrecto`).
  const cargarDelDia = useCallback((silencioso=false)=>{
    // La relectura de un guardado que terminó después de cambiar de fecha: ya no corresponde.
    if(fechaActual.current!==fecha) return Promise.resolve();
    const turno=++turnoCarga.current;
    if(!silencioso){
      setLoading(true);setMsg(null);
      diaCargado.current='';ctdsKgLive.current={};
      setDelDia([]);setCtds({});setCtdsKg({});setPrefijo(new Set());setErrorCarga(false);
    }
    return fetch(`/api/ventas/fecha?fecha=${fecha}`).then(r=>{if(!r.ok)throw new Error();return r.json();}).then((data:VentaDia[])=>{
      if(turno!==turnoCarga.current) return;
      const c:Ctds={}; const ckg:CKG={};
      for(const v of data){
        const key=`${v.id_control}__${v.sucursal}`;
        c[key]=Object.fromEntries(KEYS_UNIDAD.map(k=>[k,String((v as any)[k]||'')])) as Record<PK,string>;
        // Lo guardado está en kilos; en pantalla se muestran cajones.
        ckg[key]={
          rucula_kg:v.rucula_kg?String(cajonesDeKg('rucula_kg',Number(v.rucula_kg))):'',
          lechuga_kg_crespa:v.lechuga_kg_crespa?String(cajonesDeKg('lechuga_kg_crespa',Number(v.lechuga_kg_crespa))):'',
          lechuga_kg_roble:v.lechuga_kg_roble?String(cajonesDeKg('lechuga_kg_roble',Number(v.lechuga_kg_roble))):'',
        };
      }
      // Pedidos fijos de ese día de la semana: pre-cargan solo lo que todavía no tiene
      // nada guardado — nunca pisan una carga ya existente. Quedan editables y marcados
      // aparte (ver `prefijo`) hasta que se guarden como cualquier otra celda.
      const diaSemana = new Date(fecha+'T12:00:00').getDay();
      const nuevoPrefijo = new Set<string>();
      for (const pf of pedidosFijos) {
        if (Number(pf.dia_semana) !== diaSemana) continue;
        const key = `${pf.id_control}__${pf.sucursal}`;
        if (c[key]) continue;
        const vals = {...EQ};
        let tieneAlgo = false;
        for (const k of KEYS_UNIDAD) {
          const n = Number((pf as any)[k]) || 0;
          if (n > 0) { vals[k] = String(n); tieneAlgo = true; nuevoPrefijo.add(`${key}__${k}`); }
        }
        if (tieneAlgo) c[key] = vals;
      }
      ctdsKgLive.current = ckg;
      // Lo que la planilla YA tiene guardado y sin facturar, aparte de `ctds`. Hace falta
      // para poder decir, antes de precargar, qué de lo que se ve ya estaba cargado: `ctds`
      // mezcla lo guardado con lo recién tipeado y no distingue uno de otro.
      setDelDia(data);
      diaCargado.current=fecha;
      setCtds(c); setCtdsKg(ckg); setEsts({}); setEstsKg({}); setPrefijo(nuevoPrefijo);
    }).catch(()=>{ if(turno===turnoCarga.current&&!silencioso) setErrorCarga(true); })
      .finally(()=>{ if(turno===turnoCarga.current) setLoading(false); });
  },[fecha,pedidosFijos]);
  function delDiaCorrecto():boolean{ return diaCargado.current===fecha; }
  useEffect(()=>{ cargarDelDia(); },[cargarDelDia]);

  // Ventas del mismo día de la semana pasada (para la comparación por cliente) — se
  // recalcula según la fecha seleccionada, no según "hoy" (si no, la comparación quedaba
  // pegada a la semana pasada de hoy aunque estés viendo otro día).
  useEffect(()=>{
    const d=new Date(fecha+'T12:00:00'); d.setDate(d.getDate()-7);
    const fecha7=d.toISOString().split('T')[0];
    fetch(`/api/ventas/fecha?fecha=${fecha7}`).then(r=>r.json()).then(setVentas7).catch(()=>setVentas7([]));
  },[fecha]);

  // Ventas ya facturadas (exportadas) de la fecha seleccionada — para avisar de posibles
  // duplicados, ya que el fetch de arriba solo trae lo NO facturado todavía.
  useEffect(()=>{
    fetch(`/api/ventas/fecha?fecha=${fecha}&facturadas=1`).then(r=>r.json()).then(setFacturadasHoy).catch(()=>setFacturadasHoy([]));
  },[fecha]);

  // Ventas cargadas de la semana en curso (lunes → hoy, según la fecha real de hoy — no
  // la fecha seleccionada en el selector), para el recuadro "Ventas de esta semana".
  function cargarVentasSemana(){
    const hoy=new Date();
    const dow=hoy.getDay();
    const lunes=new Date(hoy); lunes.setDate(hoy.getDate()-(dow===0?6:dow-1));
    const f=(d:Date)=>d.toISOString().split('T')[0];
    fetch(`/api/ventas/fecha?desde=${f(lunes)}&hasta=${f(hoy)}`).then(r=>r.json()).then(setVentasSemana).catch(()=>setVentasSemana([]));
  }
  useEffect(()=>{ cargarVentasSemana(); },[]);

  // Ventas comprometidas hoy/mañana/pasado (real, no proyectado por pedido fijo) — se
  // cargan con hasta 1 día de anticipación, así que mirando 3 días adelante ya se ve lo
  // que efectivamente está anotado, no solo una estimación. Se toma la fecha REAL de hoy
  // (no la `fecha` seleccionada arriba, que es para cargar un día puntual).
  useEffect(()=>{
    const hoyReal=new Date();
    const f=(d:Date)=>d.toISOString().split('T')[0];
    const hasta=new Date(hoyReal); hasta.setDate(hasta.getDate()+2);
    fetch(`/api/ventas/fecha?desde=${f(hoyReal)}&hasta=${f(hasta)}`).then(r=>r.json())
      .then((data:VentaDia[])=>setVentasComprometidas(data.filter(v=>!v.exportado||v.exportado==='')))
      .catch(()=>setVentasComprometidas([]));
  },[]);

  function onChange(f:Fila,k:PK,v:string){
    setCtds(p=>({...p,[`${f.id_control}__${f.sucursal}`]:{...(p[`${f.id_control}__${f.sucursal}`]||EQ),[k]:v}}));
    se(f.id_control,f.sucursal,k,'idle');
    const pk=`${f.id_control}__${f.sucursal}__${k}`;
    if(prefijo.has(pk)) setPrefijo(prev=>{const n=new Set(prev);n.delete(pk);return n;});
  }
  function onBlur(f:Fila,k:PK){const tk=`${f.id_control}__${f.sucursal}__${k}`;clearTimeout(tmrs.current[tk]);tmrs.current[tk]=setTimeout(()=>save(f,k),400);}
  async function save(f:Fila,k:PK){
    if(q(f.id_control,f.sucursal,k)===''||!delDiaCorrecto())return;
    se(f.id_control,f.sucursal,k,'saving');
    try{
      const r=await fetch('/api/ventas/guardar',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({fecha,id_exportacion:null,segundaEntrega:[...segundasOk.current],lineas:[{id_control:f.id_control,nombre_cliente:f.nombre_cliente,sucursal:f.sucursal,...Object.fromEntries(KEYS_ENVIO.map(k=>[k,Number(q(f.id_control,f.sucursal,k))||0]))}]})});
      if(r.status===409){
        const j=await r.json().catch(()=>({} as any));
        const d=(j as any)?.sobreFacturado?.[0];
        if(d){
          se(f.id_control,f.sucursal,k,'idle');
          setAvisoSegunda({clave:d.clave,cliente:d.cliente,sucursal:d.sucursal,comprobantes:d.comprobantes||[],
            reintentar:()=>{segundasOk.current.add(d.clave);setAvisoSegunda(null);save(f,k);}});
          return;
        }
      }
      if(!r.ok)throw new Error();
      se(f.id_control,f.sucursal,k,'saved');setTimeout(()=>se(f.id_control,f.sucursal,k,'idle'),2000);
      cargarVentasSemana();
    }catch{se(f.id_control,f.sucursal,k,'error');}
  }
  // Lo que se dice cuando el guardado quedó esperando la confirmación de segunda entrega.
  // Tiene que decir las tres cosas: que no se guardó nada, por qué, y dónde está el botón.
  // Un "No se pudo facturar" pelado es lo peor posible acá — parece una falla del sistema
  // cuando en realidad la app está esperando una respuesta que nadie ve que le pidieron.
  const AVISO_SEGUNDA_TXT = 'A este cliente ya se le facturó ese día, así que no se guardó nada todavía. '
    + 'Arriba de la tabla está el aviso con el botón "Es una segunda entrega — guardar aparte": '
    + 'tocalo y se factura lo que falta, aparte de lo que ya salió.';
  const avisoRef = useRef<HTMLDivElement|null>(null);

  // ── Guardar TODO antes de facturar, pidiendo permiso si hace falta ───────────────
  //
  // Los tres botones que facturan o exportan guardan primero. Hasta acá ese guardado iba
  // sin `segundaEntrega`, así que el aviso de "a este cliente ya se le facturó esta fecha"
  // no tenía manera de contestarse: el tilde de "es una segunda entrega" existe en el
  // guardado automático de cada casillero, pero el botón de facturar lo ignoraba y volvía
  // a chocar con el mismo 409. En pantalla aparecía el texto rojo entero, sin botón, y la
  // segunda venta del día no se podía cargar de ninguna forma.
  // (Marcos, 12-dic-2026: "quiero cargar la 2da parte de una venta, y no me deja... y eso
  // que son otros artículos y cantidades".)
  //
  // Devuelve true si guardó. Si contesta false ya dejó el aviso en pantalla con el botón
  // para reintentar: el que sigue no tiene que hacer nada más que cortar.
  async function guardarTodo(lineas:any[], reintentar:()=>void): Promise<boolean>{
    if(!delDiaCorrecto()) throw new Error('No se guardó nada: la pantalla todavía no leyó las ventas de esta fecha. Recargá la página.');
    const r=await fetch('/api/ventas/guardar',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({fecha,id_exportacion:null,segundaEntrega:[...segundasOk.current],lineas})});
    if(r.ok) return true;
    const j=await r.json().catch(()=>({} as any));
    const lista=(j as any)?.sobreFacturado;
    if(r.status===409&&Array.isArray(lista)&&lista.length){
      const d=lista[0];
      setAvisoSegunda({
        clave:d.clave,
        // Se nombran TODOS los que chocaron, no solo el primero: con "Facturar las 3
        // sucursales" puede haber más de uno, y autorizar uno solo para volver a chocar
        // con el siguiente es hacerle dar la vuelta tres veces.
        cliente:lista.length>1?`${d.cliente} y ${lista.length-1} más`:d.cliente,
        sucursal:lista.length>1?'':d.sucursal,
        comprobantes:[...new Set(lista.flatMap((x:any)=>x.comprobantes||[]))] as string[],
        reintentar:()=>{for(const x of lista) segundasOk.current.add(x.clave);setAvisoSegunda(null);reintentar();},
      });
      // El aviso vive arriba de la tabla y el botón que lo disparó puede estar tres
      // pantallas más abajo, adentro de la tarjeta del cliente. Sin esto, la respuesta de
      // la app queda fuera de la vista y parece que no hizo nada.
      setTimeout(()=>avisoRef.current?.scrollIntoView({behavior:'smooth',block:'center'}),60);
      return false;
    }
    throw new Error((j as any).error||'Error al guardar ventas');
  }

  const KGK_ALL: KGK[] = ['rucula_kg','lechuga_kg_crespa','lechuga_kg_roble'];
  function qKg(id:string,suc:string,k:KGK){return ctdsKg[`${id}__${suc}`]?.[k]||'';}
  function seKg(id:string,suc:string,k:KGK,v:'idle'|'saving'|'saved'|'error'){
    setEstsKg(p=>({...p,[`${id}__${suc}`]:{...(p[`${id}__${suc}`]||{rucula_kg:'idle',lechuga_kg_crespa:'idle',lechuga_kg_roble:'idle'}),[k]:v}}));
  }
  function onChangeKg(f:Fila,k:KGK,v:string){
    setCtdsKg(p=>{const next={...p,[`${f.id_control}__${f.sucursal}`]:{...(p[`${f.id_control}__${f.sucursal}`]||EQ_KG),[k]:v}};ctdsKgLive.current=next;return next;});
    seKg(f.id_control,f.sucursal,k,'idle');
  }
  async function saveKg(f:Fila){
    if(!delDiaCorrecto())return;
    // El input del DOM cuando está dibujado —es más fresco que el estado mientras se
    // tipea— y el estado cuando no. Ver cajonesDe: en la vista por cliente hay una sola
    // tarjeta abierta y los inputs de las demás no existen.
    // El input tiene CAJONES; a la hoja van KILOS.
    const cj=cajonesDe(f.id_control,f.sucursal);
    const rkg=kgDeCajones('rucula_kg',cj.rucula_kg);
    const lkgC=kgDeCajones('lechuga_kg_crespa',cj.lechuga_kg_crespa);
    const lkgR=kgDeCajones('lechuga_kg_roble',cj.lechuga_kg_roble);
    KGK_ALL.forEach(k=>seKg(f.id_control,f.sucursal,k,'saving'));
    try{
      const r=await fetch('/api/ventas/guardar',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({fecha,id_exportacion:null,segundaEntrega:[...segundasOk.current],lineas:[{id_control:f.id_control,nombre_cliente:f.nombre_cliente,sucursal:f.sucursal,...vacio(0),rucula_kg:rkg,lechuga_kg_crespa:lkgC,lechuga_kg_roble:lkgR}]})});
      if(r.status===409){
        const j=await r.json().catch(()=>({} as any));
        const d=(j as any)?.sobreFacturado?.[0];
        if(d){
          KGK_ALL.forEach(kk=>seKg(f.id_control,f.sucursal,kk,'idle'));
          setAvisoSegunda({clave:d.clave,cliente:d.cliente,sucursal:d.sucursal,comprobantes:d.comprobantes||[],
            reintentar:()=>{segundasOk.current.add(d.clave);setAvisoSegunda(null);saveKg(f);}});
          return;
        }
      }
      if(!r.ok){const j=await r.json().catch(()=>({}));throw new Error((j as any).error||'Error');};
      KGK_ALL.forEach(k=>{seKg(f.id_control,f.sucursal,k,'saved');setTimeout(()=>seKg(f.id_control,f.sucursal,k,'idle'),2000);});
      cargarVentasSemana();
    }catch(err:any){
      KGK_ALL.forEach(k=>seKg(f.id_control,f.sucursal,k,'error'));
      setMsg({t:'err',s:`Error al guardar KG de ${f.nombre_display}: ${err.message}`});
    }
  }
  // ── Que se va a mandar ────────────────────────────────────────────────────────────
  //
  // Una sola definicion, usada por la vista previa Y por el envio. Si la pantalla de
  // confirmacion armara su propia lista, podria mostrar una cosa y mandarse otra — y lo
  // que se manda se factura en AFIP, que no se deshace.
  // ── Los cajones de una fila, sin depender de que su input exista ──────────────────
  //
  // Esto leía SOLO los inputs del DOM. En la grilla funciona —están todos dibujados— pero
  // en la vista por cliente hay una sola tarjeta abierta a la vez: las sucursales cerradas
  // no tienen input, el valor salía 0, la línea se filtraba por "sin cantidad" y no entraba
  // en lo que se manda a facturar.
  //
  // El síntoma era el de Juan Pablo: confirmaba Mamina Newbery y el servidor contestaba
  // "Roldan y Newbery están en la planilla sin facturar pero NO estaban en lo que
  // revisaste", y no facturaba nada. Correcto de parte del servidor —esa comparación existe
  // para no emitir lo que nadie vio— sobre una lista que la pantalla armó mal.
  //
  // Ahora manda el estado, que existe esté o no dibujada la fila, y el input del DOM solo
  // pisa cuando está presente: ahí es más fresco que el estado, que puede venir un render
  // atrasado mientras se tipea.
  function cajonesDe(id:string,suc:string){
    const dom=kgInputRefs.current[`${id}__${suc}`];
    const est=(ctdsKgLive.current[`${id}__${suc}`]||{}) as Record<string,any>;
    const leer=(k:KGK)=>{
      const el=dom?.[k];
      if(el && el.isConnected) return Number(el.value)||0;
      return Number(est[k])||0;
    };
    return {rucula_kg:leer('rucula_kg'),lechuga_kg_crespa:leer('lechuga_kg_crespa'),lechuga_kg_roble:leer('lechuga_kg_roble')};
  }

  function armarLineas(): LineaCarga[] {
    // Un cliente que compra por cajon Y por unidad esta en las dos listas, y cada una arma
    // su propia linea para el mismo cliente, el mismo dia y la misma sucursal: dos filas
    // para una sola venta. La de cajones ya incluye las cantidades por unidad, asi que es
    // la que vale — de las normales se saca a los que tambien estan alla.
    const clavesKg = new Set(filasKg.map(f=>`${f.id_control}__${f.sucursal}`));
    return [
      ...filasNormales.filter(f=>!clavesKg.has(`${f.id_control}__${f.sucursal}`)).map(f=>({id_control:f.id_control,nombre_cliente:f.nombre_cliente,sucursal:f.sucursal,...Object.fromEntries(KEYS_ENVIO.map(k=>[k,Number(q(f.id_control,f.sucursal,k))||0])),rucula_kg:0,lechuga_kg_crespa:0,lechuga_kg_roble:0})),
      ...filasKg.map(f=>{const cj=cajonesDe(f.id_control,f.sucursal);return{id_control:f.id_control,nombre_cliente:f.nombre_cliente,sucursal:f.sucursal,...Object.fromEntries(KEYS_ENVIO.map(k=>[k,Number(q(f.id_control,f.sucursal,k))||0])),rucula_kg:kgDeCajones('rucula_kg',cj.rucula_kg),lechuga_kg_crespa:kgDeCajones('lechuga_kg_crespa',cj.lechuga_kg_crespa),lechuga_kg_roble:kgDeCajones('lechuga_kg_roble',cj.lechuga_kg_roble)};}),
    ].filter((l:LineaCarga)=>[...KEYS_ENVIO,...KEYS_KG].some(k=>Number(l[k])>0));
  }

  const claveDe=(l:any)=>`${l.id_control}__${l.sucursal}`;
  async function buscarRepetidas(lineas:LineaCarga[]){
    const encontradas:Record<string,Repetida>={}; let yaReales:string[]=[]; let fallo=false;
    try{
      const r=await fetch(`/api/ventas/repetidas?fecha=${fecha}`);
      if(!r.ok) throw new Error();
      const j=await r.json();
      yaReales=j.reales||[];
      for(const l of lineas){
        const rep=repetidaDeAlLado(l as any,fecha,j.ventas||[],[...KEYS_ENVIO,...KEYS_KG]);
        if(rep) encontradas[claveDe(l)]=rep;
      }
    }catch{ fallo=true; }
    setRepes(encontradas); setReales(new Set(yaReales)); setSinComparar(fallo);
  }
  async function revisarTodo(){
    if(exp||revisando.current) return;
    revisando.current=true;
    const dia=fecha;
    try{
      await buscarRepetidas(armarLineas());
      if(fechaActual.current===dia) setPreCargar(armarLineas());
    }finally{ revisando.current=false; }
  }
  // Lo que se contestó "es real" queda anotado para que Facturación no lo pregunte otra vez.
  // Si no se puede anotar no se pierde nada: aparece ahí como dudosa.
  async function anotarReales(lineas:any[]){
    const destinos=lineas.map(claveDe).filter((k)=>repes[k]&&reales.has(k));
    if(!destinos.length) return;
    await fetch('/api/ventas/repetidas',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({fecha,destinos})}).catch(()=>null);
  }
  // Saca esa venta de la pantalla y, si el guardado automático ya la había escrito, la deja en
  // cero en la planilla. La del otro día no se toca.
  async function eliminarRepetida(idControl:string,sucursal:string){
    const f=filas.find((x)=>String(x.id_control)===String(idControl)&&String(x.sucursal)===String(sucursal));
    if(!f||eliminando) return;
    const key=claveDe(f);
    setEliminando(key);
    try{
      for(const t of Object.keys(tmrs.current)) if(t.startsWith(`${key}__`)) clearTimeout(tmrs.current[t]);
      const vacia:any={id_control:f.id_control,nombre_cliente:f.nombre_cliente,sucursal:f.sucursal,...Object.fromEntries([...KEYS_ENVIO,...KEYS_KG].map((k)=>[k,0]))};
      if(!await guardarTodo([vacia],()=>{})) throw new Error('No se pudo eliminar.');
      ctdsKgLive.current={...ctdsKgLive.current,[key]:EQ_KG};
      setCtds((p)=>({...p,[key]:EQ})); setCtdsKg((p)=>({...p,[key]:EQ_KG}));
      setDelDia((p)=>p.filter((v)=>!(String(v.id_control)===String(f.id_control)&&String(v.sucursal||'')===String(f.sucursal||''))));
      const quedan=(preCargar||[]).filter((l)=>claveDe(l)!==key);
      if(preCargar) setPreCargar(quedan.length?quedan:null);
      if(confirmacion){
        const fs=confirmacion.filas.filter((x)=>x.sucursal!==String(f.sucursal||''));
        if(fs.length) setConfirmacion({...confirmacion,filas:fs,total:fs.reduce((a,x)=>a+x.importe,0)});
        else cerrarConfirmacion(false);
      }
      cargarVentasSemana();
    }catch(err:any){ alert(err?.message||'No se pudo eliminar.'); }
    setEliminando('');
  }
  function cartelRepetida(idControl:string,sucursal:string){
    const key=`${idControl}__${sucursal}`; const rep=repes[key];
    if(!rep) return null;
    const esReal=reales.has(key);
    const [,m,d]=fecha.split('-');
    return (
      <div style={{margin:'6px 0 2px',fontSize:'12.5px',background:esReal?'#f0fdf4':'#fef2f2',border:`1px solid ${esReal?'#bbf7d0':'#fca5a5'}`,borderRadius:'7px',padding:'8px 10px',color:esReal?'#166534':'#991b1b'}}>
        {esReal ? <span>✓ Confirmada como otra entrega.</span> : <>
          <b>¿Es una entrega real?</b> {textoRepetida(rep)}
          <span style={{display:'flex',gap:'8px',marginTop:'8px',flexWrap:'wrap'}}>
            <button type="button" disabled={!!eliminando} onClick={()=>setReales((p)=>new Set(p).add(key))}
              style={{background:'white',color:'#166534',border:'1px solid #166534',borderRadius:'7px',padding:'8px 14px',fontSize:'12.5px',fontWeight:700,cursor:'pointer'}}>
              Sí, es real
            </button>
            <button type="button" disabled={!!eliminando} onClick={()=>eliminarRepetida(idControl,sucursal)}
              style={{background:'#b91c1c',color:'white',border:'none',borderRadius:'7px',padding:'8px 14px',fontSize:'12.5px',fontWeight:700,cursor:'pointer'}}>
              {eliminando===key?'Eliminando…':`Eliminar la del ${d}/${m}`}
            </button>
          </span>
        </>}
      </div>
    );
  }
  const avisoSinComparar = sinComparar && (
    <p style={{margin:'0 0 8px',fontSize:'12px',color:'#92400e'}}>No se pudo comparar con las ventas del día anterior. Fijate que no estén repetidas.</p>
  );

  async function cargarVentas(){
    setExp(true);setMsg(null);
    try{
      setShowPreExport(false);setPreCargar(null);
      Object.values(tmrs.current).forEach(t=>clearTimeout(t));
      // Flush de todas las cantidades cargadas (igual que en exportar)
      // Un cliente que compra por cajón Y por unidad está en las dos listas, y cada una
      // arma su propia línea para el mismo cliente, el mismo día y la misma sucursal: dos
      // filas para una sola venta. La de cajones ya incluye las cantidades por unidad, así
      // que es la que vale — de las normales se saca a los que también están allá.
      const todasLineas = armarLineas();
      if(!await guardarTodo(todasLineas,()=>{cargarVentas();})){setMsg({t:'err',s:AVISO_SEGUNDA_TXT});setExp(false);return;}
      // ── Facturar exactamente lo que se revisó ──────────────────────────────────
      //
      // La pantalla de confirmación muestra una lista, pero lo que se factura sale de la
      // planilla, no de esa lista. Si las dos no coinciden —una fila de otro cliente que
      // quedó de antes, una cantidad que no llegó a guardarse— se emitía en AFIP algo que
      // nadie había visto. Mandando lo revisado, el servidor compara antes de emitir y no
      // factura nada si difiere.
      await anotarReales(todasLineas);
      const r=await fetch('/api/ventas/cargar',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({fecha,esperado:todasLineas,soloCargar:true})});
      const j=await r.json();if(!r.ok)throw new Error(j.error);
      // El acuse ocupa la pantalla: lo que informa es irreversible del lado de AFIP y un
      // renglón al pie no se mira. El mensaje de siempre queda abajo como respaldo, para
      // cuando el acuse no se pudo armar (si Xubio no contesta, por ejemplo).
      if (j.acuse) setAcuse(j.acuse);
      // Con `soloCargar` no hay emision ni acuse: la venta queda cargada esperando que el
      // reparto confirme el remito. Que se facturo y que no se ve en Ventas cargadas.
      if(j.cargadas){
        const yaFact=(j.facturadosAlCargar||[]) as string[];
        const errFact=(j.errores||[]) as any[];
        setResumenCarga(`OK — ${j.clientes} cliente(s) cargados\n${resumenCarga(todasLineas, ARTS_UNIDAD)}`
          + (yaFact.length ? `\n\n✓ Facturado y enviado al cliente en el momento:\n${yaFact.map((x) => `• ${x}`).join('\n')}` : '')
          + (errFact.length ? `\n\n⚠ No se pudo facturar:\n${errFact.map((e: any) => `• ${e.cliente}: ${e.error}`).join('\n')}` : '')
          + `\n\nLa factura espera tu OK en Facturación.`);
        setMsg(null);
        // Lo mismo que en la tarjeta por cliente: con `soloCargar` no se facturó nada, así
        // que vaciar la pantalla haría desaparecer ventas que están cargadas y vivas.
        setEsts({});setEstsKg({});setFc({});
        await cargarDelDia(true);
        cargarVentasSemana();
        setExp(false);
        return;
      }
      const nEmit=(j.emitidas||[]).length, nErr=(j.errores||[]).length;
      // Antes solo se mostraba la cantidad de errores ("revisá en Facturación") sin el
      // detalle — y esa página no guarda el error en ningún lado, solo lo muestra al
      // momento de reintentar ahí. Mostrar el mensaje real acá evita ese callejón sin salida.
      const detalleErrores = (j.errores||[]).map((e:any)=>`• ${e.cliente}: ${e.error}`).join('\n');
      const txt = nEmit>0
        ? `✓ Facturas cargadas OK\n${resumenCarga(todasLineas, ARTS_UNIDAD)}${nErr>0?`\n\n⚠ ${nErr} con error:\n${detalleErrores}`:''}`
        : nErr>0 ? `No se pudo emitir ninguna (${nErr} con error):\n${detalleErrores}` : `${j.clientes} cliente(s) cargados.`;
      // Con el acuse en pantalla, el renglon al pie sobra: el resumen va adentro del
      // acuse. Dos lugares diciendo lo mismo es como uno de los dos no se lee, y el que
      // se pierde es siempre el de abajo de todo.
      setResumenCarga(txt);
      // El servidor ahora manda el acuse SIEMPRE, asi que esto es el ultimo recurso: un
      // bundle viejo en cache, o una respuesta sin acuse. La misma operacion tiene que
      // terminar siempre en la misma pantalla.
      if (!j.acuse) setMsg({t: nErr>0 && nEmit===0 ? 'err' : 'ok', s: txt});
      else setMsg(null);
      // Acá sí se emitió. Releer en vez de vaciar hace la diferencia justo cuando algo
      // falla: lo que se facturó desaparece solo (queda exportado) y lo que NO se pudo
      // emitir se queda en pantalla, cargado, en vez de borrarse junto con el resto.
      setEsts({});setEstsKg({});setFc({});
      await cargarDelDia(true);
      cargarVentasSemana();
    }catch(err:any){setMsg({t:'err',s:err.message});}
    setExp(false);
  }
  // ── Lo que se va a cargar, antes de cargarlo ──────────────────────────────────────
  //
  // Se arma con las MISMAS funciones que escriben: `armarLineas` es la que manda las filas
  // y `precioFinal` es la que pone el precio. Un resumen calculado aparte sería un segundo
  // número que puede no coincidir con el que se guarda, y entonces confirmar no confirma
  // nada.
  async function pedirConfirmacion(idControl:string):Promise<{ok:boolean;error?:string;cancelado?:boolean}>{
    if(exp) return {ok:false,error:'Esperá a que termine la carga anterior.'};
    // Una sola confirmación abierta por vez. Abrir otra dejaría la promesa de la primera
    // sin resolver y su tarjeta esperando para siempre.
    if(resolverConfirmacion.current||revisando.current) return {ok:false,cancelado:true};
    const suyas=()=>armarLineas().filter((l:any)=>String(l.id_control)===String(idControl));
    if(!suyas().length) return {ok:false,error:'Ese cliente no tiene nada cargado.'};
    const dia=fecha;
    revisando.current=true;
    try{ await buscarRepetidas(suyas()); }finally{ revisando.current=false; }
    if(fechaActual.current!==dia) return {ok:false,cancelado:true};
    const delCliente = suyas();
    if(!delCliente.length) return {ok:false,cancelado:true};
    const cli = clientes.find((c)=>String(c.id_control)===String(idControl));
    const arts = [...ARTS_UNIDAD.map(a=>({key:a.key,label:a.label,u:''})),
      {key:'rucula_kg',label:'Rúcula',u:' kg'},{key:'lechuga_kg_crespa',label:'Crespa',u:' kg'},{key:'lechuga_kg_roble',label:'Roble',u:' kg'}];
    const filasConf = delCliente.map((l:any)=>{
      const partes:string[]=[]; let importe=0;
      for(const a of arts){
        const v=Number(l[a.key])||0; if(v<=0) continue;
        partes.push(`${v.toLocaleString('es-AR')} ${a.label}${a.u}`);
        importe += v * precioFinal(precios,String(idControl),String(l.sucursal),String(a.key),cli);
      }
      // ── Si ese destino ya tiene venta cargada ese día ────────────────────────────
      //
      // Guardar PISA la fila del día, no suma. Mientras el aviso no existió, un pedido
      // cargado dos veces —el mensaje reenviado, o una segunda entrega de verdad— se
      // reemplazaba sin que nadie lo viera.
      const previa = delDia.find((v)=>String(v.id_control)===String(idControl) && String(v.sucursal||'')===String(l.sucursal||''));
      const antes = previa ? arts.map(a=>{const n=Number((previa as any)[a.key])||0;return n>0?`${n.toLocaleString('es-AR')} ${a.label}${a.u}`:'';}).filter(Boolean) : [];
      return {
        sucursal:String(l.sucursal||''),
        detalle:partes.join(' · '),
        importe,
        yaCargado:antes.join(' · '),
        igual:antes.length>0 && antes.join(' · ')===partes.join(' · '),
      };
    });
    setConfirmacion({
      idControl, cliente: nombreClienteVisible(cli)||delCliente[0].nombre_cliente,
      total: filasConf.reduce((a,f)=>a+f.importe,0),
      filas: filasConf,
    });
    return new Promise((res)=>{ resolverConfirmacion.current = res; });
  }

  async function cerrarConfirmacion(ok:boolean){
    const c = confirmacion; const res = resolverConfirmacion.current;
    setConfirmacion(null); resolverConfirmacion.current = null;
    if(!c || !res) return;
    // Cancelar no es un error: no se escribió nada y no hay nada que avisar. `cancelado`
    // existe para que la tarjeta no muestre "no se pudo facturar" ni pase a la siguiente.
    if(!ok){ res({ok:false,cancelado:true}); return; }
    res(await facturarCliente(c.idControl));
  }

  // ── Facturar UN cliente, desde su tarjeta ─────────────────────────────────────────
  //
  // Lo que resuelve: antes se cargaba todo el día y se facturaba al final, y si alguien se
  // iba en el medio quedaban ventas cargadas y sin facturar — que no existen ni en la app
  // ni en Xubio hasta que alguien se acuerda. Ahora cada cliente se cierra al terminarlo.
  //
  // Pasa por el MISMO camino que el botón de abajo: guarda todo lo tipeado, manda lo que
  // mostró para que el servidor lo compare contra la planilla antes de emitir, y termina
  // en el mismo acuse. Lo único que agrega es `soloCliente`.
  async function facturarCliente(idControl:string):Promise<{ok:boolean;error?:string}>{
    if(exp) return {ok:false,error:'Esperá a que termine la carga anterior.'};
    setExp(true);setMsg(null);
    try{
      Object.values(tmrs.current).forEach(t=>clearTimeout(t));
      const todas = armarLineas();
      const delCliente = todas.filter((l:any)=>String(l.id_control)===String(idControl));
      if(!delCliente.length){setExp(false);return {ok:false,error:'Ese cliente no tiene nada cargado.'};}
      // Se guarda TODO lo tipeado, no solo lo del cliente: si quedaran cantidades de otros
      // sin guardar y la pantalla se recarga con el acuse, se perderían.
      //
      // Menos los pedidos fijos de otros clientes que nadie tocó: son una sugerencia, y la
      // confirmación que se aprobó no los nombra. Vuelven a aparecer al releer el día.
      const aGuardar = todas.filter((l:any)=>String(l.id_control)===String(idControl)
        || [...KEYS_ENVIO,...KEYS_KG].some((k)=>Number(l[k])>0&&!prefijo.has(`${l.id_control}__${l.sucursal}__${k}`)));
      if(!await guardarTodo(aGuardar,()=>{facturarCliente(idControl);})){setExp(false);return {ok:false,error:AVISO_SEGUNDA_TXT};}
      await anotarReales(delCliente);
      // Cargar nunca emite, tampoco un día pasado: la factura espera el OK en Facturación.
      const r=await fetch('/api/ventas/cargar',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({fecha,esperado:delCliente,soloCliente:String(idControl),soloCargar:true})});
      const j=await r.json();
      if(!r.ok)throw new Error(j.error);
      if(j.acuse) setAcuse(j.acuse);
      const nErr=(j.errores||[]).length;
      const emitidas=(j.emitidas||[]) as any[];
      const alCargar=(j.facturadosAlCargar||[]) as string[];
      setResumenCarga(nErr>0
        ? `${(j.errores||[]).map((e:any)=>`• ${e.cliente}: ${e.error}`).join('\n')}`
        // Decir SIEMPRE si salió la factura o no. Un "✓" a secas se lee como "ya está
        // facturado", y en la carga del día no lo está: queda esperando al reparto.
        : `✓ ${resumenCarga(delCliente, ARTS_UNIDAD)}`
          + (emitidas.length
            ? `\n\nFacturado y enviado al cliente:\n${emitidas.map((e:any)=>`• ${e.cliente}: ${e.numero}`).join('\n')}`
            : alCargar.length
              ? `\n\nFacturado y enviado al cliente:\n${alCargar.map((x)=>`• ${x}`).join('\n')}`
              : '\n\nQueda cargada, SIN facturar. La factura espera tu OK en Facturación.'));
      // ── No se borra nada: se vuelve a leer la planilla ───────────────────────────
      //
      // Antes se limpiaba del estado local lo de ESE cliente, dando por hecho que ya no
      // hacía falta mostrarlo. Con fecha de hoy o de mañana eso es falso: precargar guarda
      // la venta y no factura, así que la fila sigue viva y sin facturar — y la tarjeta
      // pasaba a decir "sin cargar" como si se hubiera perdido.
      //
      // Releer deja las dos cosas iguales por construcción: lo facturado se va solo (esta
      // lectura trae únicamente lo no exportado) y lo precargado se queda a la vista.
      await cargarDelDia(true);
      cargarVentasSemana();
      setExp(false);
      return {ok:true};
    }catch(err:any){
      setExp(false);
      return {ok:false,error:err?.message||'No se pudo facturar'};
    }
  }

  async function exportar(){
    setExp(true);setMsg(null);
    try{
      setShowPreExport(false);
      // Cancelar timers pendientes y guardar TODO en UN solo request antes de exportar
      Object.values(tmrs.current).forEach(t=>clearTimeout(t));
      // Mismo cuidado que al cargar: el cliente que está en las dos listas se manda una
      // sola vez, desde la de cajones, que ya lleva también las cantidades por unidad.
      const todasLineas = armarLineas();
      if(!await guardarTodo(todasLineas,()=>{exportar();})){setMsg({t:'err',s:AVISO_SEGUNDA_TXT});setExp(false);return;}
      const r=await fetch('/api/ventas/exportar',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({fecha,fechasCliente:fc,correlaA:Number(correlaA),correlaB:Number(correlaB),enviarEmail})});
      const j=await r.json();if(!r.ok)throw new Error(j.error);
      const bytes=Uint8Array.from(atob(j.file),c=>c.charCodeAt(0));
      const url=URL.createObjectURL(new Blob([bytes]));
      const a=document.createElement('a');a.href=url;a.download=j.filename;a.click();URL.revokeObjectURL(url);
      const emailTxt = j.emailOk ? ' · Email ✓' : enviarEmail ? ` · Email falló: ${j.emailError||'error'}` : '';
      setMsg({t:'ok',s:`${j.facturas} facturas · A→${j.lastA} · B→${j.lastB}${emailTxt}`});
      setCorrelaA(String(j.lastA+1)); setCorrelaB(String(j.lastB+1));
      // Limpiar estado local (la hoja conserva los valores como registro histórico)
      setCtds({});setEsts({});setCtdsKg({});ctdsKgLive.current={};setFc({});
      cargarVentasSemana();
    }catch(err:any){setMsg({t:'err',s:err.message});}
    setExp(false);
  }

  // ── Quién entra en la grilla de paquetes ────────────────────────────────────────────
  //
  // Un cliente sin ningún precio cargado para los artículos por unidad no compra por paquete:
  // tenerlo en la grilla es una fila más entre cuarenta donde hay que mirar si tiene algo
  // cargado, y si alguien le escribe una cantidad por error la venta se emite a precio cero.
  //
  // Se usa `precioFinal` y no el precio exacto de la sucursal porque un cliente puede tener la
  // lista cargada a nivel cliente y no por sucursal: comparar literal lo escondería teniendo
  // precio.
  function tienePrecioPaquete(f: Fila): boolean {
    const cli = clientes.find((c) => String(c.id_control) === String(f.id_control));
    return ALL.some((a) => precioFinal(precios, String(f.id_control), f.sucursal, a.key, cli) > 0)
      || APARTE.some((a) => precioFinal(precios, String(f.id_control), f.sucursal, a.key, cli) > 0);
  }
  // Lo mismo para los de cajón: tener precio en algún artículo por kilo.
  function tienePrecioKg(f: Fila): boolean {
    const cli = clientes.find((c) => String(c.id_control) === String(f.id_control));
    return KGK_ALL.some((k) => precioFinal(precios, String(f.id_control), f.sucursal, k, cli) > 0);
  }

  // ── Un cliente puede estar en las dos secciones ─────────────────────────────────────
  //
  // `unidad` del cliente decidía TODO: con 'kg' aparecía solo en la tabla de cajones y con
  // cualquier otra cosa solo en la grilla de paquetes. Pero hay clientes que llevan rúcula
  // y lechuga por cajón Y además ensaladas, albahaca o berro por unidad, y para esos había
  // que elegir cuál de las dos ventas se podía cargar: la otra no tenía dónde entrar.
  //
  // Ahora `unidad` es solo el default de cómo se le vende, y lo que decide en qué sección
  // aparece es lo mismo que decide todo lo demás acá: tener precio cargado. Es la misma
  // regla que ya usaban la grilla de paquetes y la sección de otros productos, aplicada
  // también a la de cajones — tres secciones preguntando lo mismo en vez de dos reglas
  // distintas.
  //
  // El default sigue valiendo para el que todavía no tiene ningún precio: sin esto, un
  // cliente nuevo no aparecería en ninguna parte hasta que alguien le cargue la lista.
  const porPaquete = filas.filter((f) => tienePrecioPaquete(f) || (f.unidad !== 'kg' && !tienePrecioKg(f)));
  const sinPrecioPaquete = porPaquete.filter((f) => !tienePrecioPaquete(f));
  // Se pueden mostrar igual. Esconder a alguien que SÍ compra porque falta cargarle el precio
  // dejaría una venta sin forma de cargarse, y eso es peor que la fila de más.
  const filasNormales = mostrarSinPrecio ? porPaquete : porPaquete.filter(tienePrecioPaquete);
  // Mismo criterio del otro lado: entra el que tiene precio por kilo, y además el que está
  // marcado como cliente de cajón aunque todavía no se lo hayan cargado.
  const filasKg = mostrarSinPrecio
    ? filas.filter((f) => tienePrecioKg(f) || f.unidad === 'kg')
    : filas.filter((f) => tienePrecioKg(f) || (f.unidad === 'kg' && !tienePrecioPaquete(f)));
  const tots:Record<PK,number>=vacio(0);
  for(const f of filasNormales)for(const p of ALL)tots[p.key]+=Number(q(f.id_control,f.sucursal,p.key))||0;
  const totsKg={rucula_kg:0,lechuga_kg_crespa:0,lechuga_kg_roble:0};
  for(const f of filasKg)for(const k of KGK_ALL) totsKg[k]+=Number(qKg(f.id_control,f.sucursal,k))||0;
  // Las ensaladas cuentan para habilitar "Cargar ventas". Al quedar fuera de `tots` —que
  // sale de la grilla de paquetes— un día de solo ensaladas dejaba el botón apagado y no
  // había forma de facturarlas.
  const hayV=Object.values(tots).some(v=>v>0)||Object.values(totsKg).some(v=>v>0)||Object.values(totsEnsalada).some(v=>v>0);
  const diasSemana = ventasCargadasSemana(ventasSemana, clientes);

  // Total por cliente hace 7 días (para comparación)
  function total7d(id_control:string, sucursal:string): number {
    const v = ventas7.find(v=>String(v.id_control)===String(id_control)&&v.sucursal===sucursal);
    if(!v) return 0;
    return KEYS_UNIDAD
      .reduce((acc,k)=>acc+Number((v as any)[k]||0),0);
  }
  function totalHoy(id_control:string, sucursal:string): number {
    return (prods as any[]).reduce((acc:number,p:any)=>acc+Number(q(id_control,sucursal,p.key))||0, 0);
  }
  const totalHoyGlobal = filas.reduce((acc,f)=>acc+totalHoy(f.id_control,f.sucursal),0);
  const total7dGlobal = ventas7.reduce((acc,v)=>acc+KEYS_UNIDAD.reduce((a,k)=>a+Number((v as any)[k]||0),0),0);

  // Lo ya facturado (exportado) hoy para un cliente — el fetch normal de la fecha solo
  // trae lo NO facturado, así que esto es lo único que muestra que ya se cargó algo.
  const PK_ALL: PK[] = KEYS_UNIDAD;
  function facturadoDe(id_control:string, sucursal:string): { sum: Record<PK,number>; total: number } | null {
    const rows = facturadasHoy.filter(v=>String(v.id_control)===String(id_control)&&v.sucursal===sucursal);
    if(!rows.length) return null;
    const sum = vacio(0);
    for(const r of rows) for(const k of PK_ALL) sum[k]+=Number((r as any)[k])||0;
    const total = PK_ALL.reduce((a,k)=>a+sum[k],0);
    return total>0 ? { sum, total } : null;
  }
  // ¿Lo que hay tipeado ahora coincide exactamente con lo que ya se facturó hoy para este cliente?
  function esPosibleDuplicado(id_control:string, sucursal:string): boolean {
    const fact = facturadoDe(id_control,sucursal);
    if(!fact) return false;
    const hoyT = totalHoy(id_control,sucursal);
    if(hoyT<=0) return false;
    return PK_ALL.every(k=>(Number(q(id_control,sucursal,k))||0)===fact.sum[k]);
  }

  // Venta comprometida REAL hoy/mañana/pasado (no una proyección por pedido fijo) —
  // suma lo que ya está cargado en Ventas para esos 3 días, esté facturado o no, por
  // cultivo. hoja_roble (campo de Ventas) mapea a la clave 'lechuga_roble' del stock
  // en cámara. `ventasComprometidas` es un snapshot que se trae del server una sola vez
  // al entrar a la pantalla — para el día que se está cargando AHORA (el de `fecha`, si
  // cae dentro de la ventana de 3 días) se descarta ese snapshot y se suma en vivo desde
  // `ctds` en su lugar: así "Disp. para venta" se actualiza al toque con cada celda que
  // se toca (y también contempla lo pre-cargado de un Pedido fijo, que ya vive en `ctds`
  // desde que se hidrata más arriba), en vez de quedar pegado al valor de cuando se
  // entró a la pantalla hasta recargar la página.
  // Desglosado por día (no un solo "comprometido 3d") — a pedido explícito: una factura
  // cargada con FECHA de hoy pero pensada para mañana antes se mezclaba sin distinguir en
  // el total de 3 días, y el stock disponible cambiaba de una forma que no se entendía de
  // dónde salía. Separado así se puede ver de un vistazo si lo que aparece en "Ventas de
  // hoy" tiene sentido, sin que quede tapado por mañana/pasado.
  const DIAS_COMPROMETIDO = 3;
  type CultivoStock = 'rucula' | 'lechuga_crespa' | 'lechuga_roble' | 'albahaca';
  interface DetalleLinea { nombre: string; cantidad: number }
  interface ComprometidoDia { hoy: number; siguientes2: number; detalleHoy: DetalleLinea[]; detalleSiguientes2: DetalleLinea[] }
  // Junta el total Y el detalle por cliente (qué cantidad de cada uno la compone) en una
  // sola pasada — a pedido explícito: "Ventas de hoy" y "Comprometidas Xd más" antes solo
  // mostraban el número, sin decir a quién corresponde.
  // Las filas ya traen nombre_display (alias del cliente + sucursal); v.nombre_cliente es
  // la RAZÓN SOCIAL que quedó guardada en la venta al facturar ("NAF S.R.L."), que no es
  // como se le dice al cliente en la quinta. Se busca la fila por id+sucursal y se cae a
  // la razón social solo si el cliente ya no existe en la lista.
  function nombreVisible(id_control: string, sucursal: string, nombreGuardado?: string): string {
    const fila = filas.find(f => f.id_control === id_control && f.sucursal === sucursal)
      || filas.find(f => f.id_control === id_control);
    return fila?.nombre_display || nombreGuardado || id_control;
  }

  function comprometidoPorCultivoYDia(): Record<CultivoStock, ComprometidoDia> {
    const cultivosList: CultivoStock[] = ['rucula', 'lechuga_crespa', 'lechuga_roble', 'albahaca'];
    const acc: Record<CultivoStock, { hoy: number; siguientes2: number; mapaHoy: Map<string, number>; mapaSiguientes2: Map<string, number> }> = {
      rucula: { hoy: 0, siguientes2: 0, mapaHoy: new Map(), mapaSiguientes2: new Map() },
      lechuga_crespa: { hoy: 0, siguientes2: 0, mapaHoy: new Map(), mapaSiguientes2: new Map() },
      lechuga_roble: { hoy: 0, siguientes2: 0, mapaHoy: new Map(), mapaSiguientes2: new Map() },
      albahaca: { hoy: 0, siguientes2: 0, mapaHoy: new Map(), mapaSiguientes2: new Map() },
    };
    const hoyRealStr = hoyArg();
    const desdeVentana = hoyRealStr;
    const hastaVentana = sumarDiasStr(hoyRealStr, 2);
    const fechaEnVentana = fecha >= desdeVentana && fecha <= hastaVentana;

    function sumar(bucket: 'hoy' | 'siguientes2', nombre: string, valores: Record<CultivoStock, number>) {
      for (const c of cultivosList) {
        const qty = valores[c]; if (qty <= 0) continue;
        const a = acc[c];
        a[bucket] += qty;
        const mapa = bucket === 'hoy' ? a.mapaHoy : a.mapaSiguientes2;
        mapa.set(nombre, (mapa.get(nombre) || 0) + qty);
      }
    }
    for (const v of ventasComprometidas) {
      const vFecha = soloDia(v.fecha);
      if (fechaEnVentana && vFecha === fecha) continue; // ese día se reemplaza por el vivo de abajo
      const bucket = vFecha === hoyRealStr ? 'hoy' : 'siguientes2';
      const nombre = nombreVisible(String(v.id_control), String(v.sucursal || ''), v.nombre_cliente);
      sumar(bucket, nombre, { rucula: Number(v.rucula) || 0, lechuga_crespa: Number(v.lechuga_crespa) || 0, lechuga_roble: Number(v.hoja_roble) || 0, albahaca: Number(v.albahaca) || 0 });
    }
    if (fechaEnVentana) {
      const bucket = fecha === hoyRealStr ? 'hoy' : 'siguientes2';
      for (const fl of filas) {
        const vals = ctds[`${fl.id_control}__${fl.sucursal}`]; if (!vals) continue;
        // La MISMA función que la rama de arriba. Con dos formas de armar el nombre, el
        // mismo cliente podía quedar bajo dos etiquetas y el detalle no sumaba el total.
        const nombre = nombreVisible(String(fl.id_control), String(fl.sucursal || ''), fl.nombre_cliente);
        sumar(bucket, nombre, { rucula: Number(vals.rucula) || 0, lechuga_crespa: Number(vals.lechuga_crespa) || 0, lechuga_roble: Number(vals.hoja_roble) || 0, albahaca: Number(vals.albahaca) || 0 });
      }
    }

    const ordenar = (m: Map<string, number>) => Array.from(m.entries()).map(([nombre, cantidad]) => ({ nombre, cantidad })).sort((a, b) => b.cantidad - a.cantidad);
    const out = {} as Record<CultivoStock, ComprometidoDia>;
    for (const c of cultivosList) {
      const a = acc[c];
      out[c] = { hoy: a.hoy, siguientes2: a.siguientes2, detalleHoy: ordenar(a.mapaHoy), detalleSiguientes2: ordenar(a.mapaSiguientes2) };
    }
    return out;
  }
  const comprometidoDia = comprometidoPorCultivoYDia();

  // Detalle por cliente (y fecha) de lo comprometido — para poder chequear a quién se le
  // debe qué, no solo el número total. Mismo criterio que comprometidoPorCultivo(): el
  // día que se está cargando ahora (si cae en la ventana) sale de `ctds` en vivo, no del
  // snapshot del server, para que el detalle nunca desentone con el total de arriba.
  interface DetalleComprometidoCliente { nombre: string; fecha: string; rucula: number; lechuga_crespa: number; lechuga_roble: number; total: number }
  function detalleComprometidoPorCliente(): DetalleComprometidoCliente[] {
    const desdeVentana = hoyArg();
    const hastaVentana = sumarDiasStr(desdeVentana, 2);
    const fechaEnVentana = fecha >= desdeVentana && fecha <= hastaVentana;

    const map = new Map<string, DetalleComprometidoCliente>();
    function acumular(id_control: string, nombre_cliente: string, sucursal: string, fechaLinea: string, rucula: number, lechuga_crespa: number, lechuga_roble: number) {
      const total = rucula + lechuga_crespa + lechuga_roble;
      if (total <= 0) return;
      const key = `${id_control}__${sucursal}__${fechaLinea}`;
      const ex = map.get(key);
      if (ex) { ex.rucula += rucula; ex.lechuga_crespa += lechuga_crespa; ex.lechuga_roble += lechuga_roble; ex.total += total; }
      else map.set(key, { nombre: nombreVisible(id_control, sucursal, nombre_cliente), fecha: fechaLinea, rucula, lechuga_crespa, lechuga_roble, total });
    }
    for (const v of ventasComprometidas) {
      const vFecha = soloDia(v.fecha);
      if (fechaEnVentana && vFecha === fecha) continue;
      acumular(v.id_control, v.nombre_cliente, v.sucursal, vFecha, Number(v.rucula) || 0, Number(v.lechuga_crespa) || 0, Number(v.hoja_roble) || 0);
    }
    if (fechaEnVentana) {
      for (const fl of filas) {
        const vals = ctds[`${fl.id_control}__${fl.sucursal}`]; if (!vals) continue;
        acumular(fl.id_control, fl.nombre_cliente, fl.sucursal, fecha, Number(vals.rucula) || 0, Number(vals.lechuga_crespa) || 0, Number(vals.hoja_roble) || 0);
      }
    }
    return Array.from(map.values()).sort((a, b) => a.fecha === b.fecha ? b.total - a.total : a.fecha.localeCompare(b.fecha));
  }
  const detalleComprometido = detalleComprometidoPorCliente();
  const hoyDiff0 = hoyArg();
  function etiquetaDia(f: string): string {
    if (f === hoyDiff0) return 'Hoy';
    if (f === sumarDiasStr(hoyDiff0, 1)) return 'Mañana';
    return 'Pasado';
  }

  return (
    <div>
      {acuse && <AcuseFacturacion acuse={acuse} resumen={resumenCargaTxt} onCerrar={() => setAcuse(null)} />}
      {/* ── Confirmar antes de escribir ─────────────────────────────────────────────────
          Lo que muestra sale de armarLineas() y precioFinal(), que son las mismas que
          escriben: si acá dice 120 crespas, 120 crespas es lo que se guarda. */}
      {confirmacion && (
        <div style={{position:'fixed',inset:0,background:'rgba(0,0,0,.45)',zIndex:60,display:'flex',alignItems:'center',justifyContent:'center',padding:'16px'}}
          onClick={()=>cerrarConfirmacion(false)}>
          <div onClick={(e)=>e.stopPropagation()}
            style={{background:'white',borderRadius:'12px',maxWidth:'520px',width:'100%',maxHeight:'88vh',overflowY:'auto',padding:'18px 20px',boxShadow:'0 12px 40px rgba(0,0,0,.3)'}}>
            <p style={{margin:'0 0 2px',fontSize:'15px',fontWeight:800}}>
              Precargar {confirmacion.cliente}
            </p>
            <p style={{margin:'0 0 12px',fontSize:'12px',color:'#6b7280'}}>
              {new Date(fecha+'T12:00:00').toLocaleDateString('es-AR',{weekday:'long',day:'2-digit',month:'2-digit'})}
              {' · queda cargada, la factura espera tu OK en Facturación'}
            </p>
            {avisoSinComparar}
            {confirmacion.filas.map((f,i)=>(
              <div key={i} style={{borderTop:'1px solid #f3f4f6',padding:'8px 0'}}>
                <p style={{margin:0,fontSize:'12.5px',fontWeight:700}}>{f.sucursal}</p>
                <p style={{margin:'2px 0 0',fontSize:'12.5px'}}>{f.detalle}</p>
                <p style={{margin:'2px 0 0',fontSize:'12px',color:'#6b7280'}}>${Math.round(f.importe).toLocaleString('es-AR')}</p>
                {f.yaCargado && (
                  <p style={{margin:'6px 0 0',fontSize:'12px',background:'#fef3c7',border:'1px solid #fcd34d',borderRadius:'6px',padding:'6px 8px',color:'#78350f'}}>
                    <b>Ya tiene venta cargada este día:</b> {f.yaCargado}.{' '}
                    {f.igual
                      ? 'Es exactamente lo mismo que estás por cargar. Si era una segunda entrega, no la cargues así: la reemplaza.'
                      : 'Al confirmar queda como dice arriba — reemplaza, no suma.'}
                  </p>
                )}
                {cartelRepetida(confirmacion.idControl,f.sucursal)}
              </div>
            ))}
            <div style={{borderTop:'2px solid #e5e7eb',marginTop:'4px',paddingTop:'8px',display:'flex',justifyContent:'space-between',fontSize:'13px',fontWeight:800}}>
              <span>Total</span><span>${Math.round(confirmacion.total).toLocaleString('es-AR')}</span>
            </div>
            <div style={{display:'flex',gap:'8px',marginTop:'14px'}}>
              <button type="button" onClick={()=>cerrarConfirmacion(false)}
                style={{flex:'0 0 auto',background:'white',border:'1px solid #d1d5db',borderRadius:'8px',padding:'9px 16px',fontSize:'13px',fontWeight:700,cursor:'pointer'}}>
                Cancelar
              </button>
              <button type="button" onClick={()=>cerrarConfirmacion(true)}
                disabled={!!eliminando||confirmacion.filas.some((f)=>{const k=`${confirmacion.idControl}__${f.sucursal}`;return !!repes[k]&&!reales.has(k);})}
                style={{flex:1,background:confirmacion.filas.some((f)=>{const k=`${confirmacion.idControl}__${f.sucursal}`;return !!repes[k]&&!reales.has(k);})?'#9ca3af':'#166534',color:'white',border:'none',borderRadius:'8px',padding:'9px 16px',fontSize:'13px',fontWeight:800,cursor:'pointer'}}>
                {confirmacion.filas.some((f)=>{const k=`${confirmacion.idControl}__${f.sucursal}`;return !!repes[k]&&!reales.has(k);})
                  ? 'Contestá arriba si es real'
                  : `Precargar — $${Math.round(confirmacion.total).toLocaleString('es-AR')}`}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Stock disponible — cerca de donde se carga, para chequear de un vistazo antes de cargar */}
      <div style={{background:'#f0fdf4',border:'1px solid #bbf7d0',borderRadius:'8px',padding:'8px 14px',marginBottom:'12px'}}>
        <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:'8px',flexWrap:'wrap',gap:'6px'}}>
          <p style={{margin:0,fontSize:'12px',fontWeight:700,color:'#166534'}}>🥬 Stock inicial de hoy − Ventas comprometidas, por cultivo</p>
          {detalleComprometido.length > 0 && (
            <button onClick={()=>setVerDetalleComprometido(v=>!v)} style={{background:'none',border:'none',color:'#166534',fontSize:'11px',fontWeight:600,cursor:'pointer',padding:0,textDecoration:'underline'}}>
              {verDetalleComprometido ? 'Ocultar detalle por cliente' : 'Ver detalle por cliente'}
            </button>
          )}
        </div>
        <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit, minmax(240px, 1fr))',gap:'10px'}}>
          {(['rucula','lechuga_crespa','lechuga_roble'] as const).map(cultivo=>{
            const sc = stockCamara?.[cultivo]?.stockActual ?? 0;
            const { hoy: compHoy, siguientes2: compSig2 } = comprometidoDia[cultivo];
            const manual = Number(cosechaManual[cultivo]) || 0;
            // Si ya pasó el mediodía, "Stock inicial de hoy" (stockActual) ya viene con las
            // ventas de hoy descontadas (regla del mediodía, ver lib/camara.ts) — restarlas
            // de nuevo acá las contaría dos veces. Antes del mediodía todavía no están
            // descontadas, así que sí hay que restarlas.
            const yaDescontadas = stockCamara?.ventasHoyYaDescontadas ?? false;
            const disponibleParaVenta = yaDescontadas ? (sc - compSig2 + manual) : (sc - compHoy - compSig2 + manual);
            const label  = cultivo==='rucula'?'Rúcula':cultivo==='lechuga_crespa'?'Lechuga Crespa':'Lechuga Roble';
            const color  = cultivo==='rucula'?'#b45309':cultivo==='lechuga_crespa'?'#4d7c0f':'#166534';
            const bg     = cultivo==='rucula'?'#fffbeb':cultivo==='lechuga_crespa'?'#f7fee7':'#f0fdf4';
            const border = cultivo==='rucula'?'#fde68a':cultivo==='lechuga_crespa'?'#d9f99d':'#bbf7d0';
            return (
              <div key={cultivo} style={{background:bg,border:`1px solid ${border}`,borderRadius:'8px',padding:'8px 12px',display:'flex',flexDirection:'column',gap:'4px'}}>
                <div style={{display:'flex',justifyContent:'space-between',alignItems:'baseline'}}>
                  <span style={{fontSize:'12px',fontWeight:700,color}}>{label}</span>
                  <span style={{fontSize:'11px',color:'#6b7280'}}>
                    Disp. para venta: <strong style={{fontSize:'15px',color: disponibleParaVenta<0?'#dc2626':'#111827'}}>{disponibleParaVenta} u</strong>
                  </span>
                </div>
                <div style={{display:'flex',gap:'12px',alignItems:'baseline',flexWrap:'wrap'}}>
                  <span style={{fontSize:'10.5px',color:'#6b7280'}}>
                    Stock inicial de hoy <span style={{color: yaDescontadas ? '#166534' : '#b45309', fontWeight:600}}>({yaDescontadas ? 'ya cuenta las ventas de hoy' : 'no cuenta las ventas de hoy todavía'})</span>: <strong style={{color:'#111827'}}>{sc}</strong>
                  </span>
                </div>
                {/* Lo más viejo que queda. El promedio esconde justo esto: 500 paquetes de
                    ayer y 40 de hace ocho días promedian día y medio, parece fresco, y hay
                    40 a punto de tirarse. Va con la cantidad porque "hace 8 días" solo no
                    dice si hay que correr: con 12 paquetes se regalan, con 600 hay que
                    llamar a un cliente hoy. */}
                {(() => {
                  const cam = stockCamara?.[cultivo];
                  if (!cam || !cam.cantidadMasVieja) return null;
                  const viejo5 = cam.diasMasViejo >= DIAS_CAMARA_ALERTA;
                  return (
                    <span style={{fontSize:'10.5px', color: viejo5 ? '#dc2626' : '#6b7280', fontWeight: viejo5 ? 700 : 400}}
                      title={`Lo más viejo que queda en cámara de este cultivo. A partir de ${DIAS_CAMARA_ALERTA} días conviene sacarlo.`}>
                      {viejo5 ? '⚠ ' : ''}Lo más viejo: <strong>{cam.cantidadMasVieja} u</strong> de hace <strong>{cam.diasMasViejo} {cam.diasMasViejo === 1 ? 'día' : 'días'}</strong>
                      {viejo5 ? ' — sacarlo primero' : ''}
                    </span>
                  );
                })()}
                {/* Los cajones son una pila aparte: otro bulto, otro cliente, y se sacan de
                    la cámara por separado. Mezclarlos con los paquetes daba un número que no
                    se podía contar contra nada — nadie cuenta "paquetes equivalentes". */}
                {(() => {
                  const caj = stockCamara?.[cultivo]?.cajones;
                  if (!caj || caj.stockActual <= 0) return null;
                  const viejoCaj = caj.diasMasViejo >= DIAS_CAMARA_ALERTA;
                  return (
                    <span style={{fontSize:'10.5px', color: viejoCaj ? '#dc2626' : '#6b7280', fontWeight: viejoCaj ? 700 : 400}}>
                      {viejoCaj ? '⚠ ' : ''}Cajones en cámara: <strong>{caj.stockActual}</strong>
                      {' '}(≈{Math.round((KG_POR_CAJON[cultivo === 'rucula' ? 'rucula_kg' : 'lechuga_kg_crespa'] * 1000) / (stockCamara?.factorGrPaq?.[cultivo] || (cultivo === 'rucula' ? 210 : 330)))} paq cada uno)
                      {caj.cantidadMasVieja > 0 && <> · el más viejo de hace <strong>{caj.diasMasViejo}d</strong></>}
                      {viejoCaj ? ' — sacarlo primero' : ''}
                    </span>
                  );
                })()}
                <div style={{display:'flex',flexDirection:'column',gap:'2px'}}>
                  {([
                    { bucket:'hoy' as const, texto:'Ventas de hoy', valor:compHoy, detalle:comprometidoDia[cultivo].detalleHoy, extra: yaDescontadas ? ' (informativo, ya está en el stock)' : '' },
                    { bucket:'siguientes2' as const, texto:`Comprometidas ${DIAS_COMPROMETIDO-1}d más`, valor:compSig2, detalle:comprometidoDia[cultivo].detalleSiguientes2, extra:'' },
                  ]).map(({bucket, texto, valor, detalle, extra}) => {
                    const key = `${cultivo}__${bucket}`;
                    const abierto = detalleAbierto === key;
                    return (
                      <div key={key}>
                        <span
                          onClick={() => valor > 0 && setDetalleAbierto(abierto ? null : key)}
                          style={{fontSize:'10.5px', color:'#6b7280', cursor: valor > 0 ? 'pointer' : 'default', userSelect:'none'}}>
                          {valor > 0 && (abierto ? '▾ ' : '▸ ')}− {texto}: <strong style={{color:'#111827'}}>{valor}</strong>{extra && <span style={{color:'#9ca3af'}}>{extra}</span>}
                        </span>
                        {abierto && (
                          <div style={{marginTop:'3px', marginLeft:'12px', paddingLeft:'6px', borderLeft:'2px solid #e5e7eb', display:'flex', flexDirection:'column', gap:'1px'}}>
                            {detalle.length === 0
                              ? <span style={{fontSize:'10px', color:'#9ca3af'}}>Sin clientes cargados todavía.</span>
                              : detalle.map(d => (
                                  <span key={d.nombre} style={{fontSize:'10px', color:'#6b7280'}}>{d.nombre}: <strong style={{color:'#374151'}}>{d.cantidad}</strong></span>
                                ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
                <div style={{display:'flex',alignItems:'center',gap:'6px',marginTop:'2px'}}>
                  <span style={{fontSize:'10.5px',color:'#6b7280'}}>+ Cosecha prevista (manual):</span>
                  <input type="number" value={cosechaManual[cultivo]} onChange={ev=>setCosechaManual(p=>({...p,[cultivo]:ev.target.value}))}
                    placeholder="0" style={{width:'70px',fontSize:'11px',padding:'2px 5px'}} />
                </div>
              </div>
            );
          })}
        </div>
        {verDetalleComprometido && detalleComprometido.length > 0 && (
          <div style={{marginTop:'10px',paddingTop:'10px',borderTop:'1px solid #bbf7d0',overflowX:'auto'}}>
            <table style={{fontSize:'11.5px',width:'100%'}}>
              <thead><tr>
                <th style={{textAlign:'left'}}>Día</th>
                <th style={{textAlign:'left'}}>Cliente</th>
                <th style={{textAlign:'right'}}>Rúcula</th>
                <th style={{textAlign:'right'}}>Crespa</th>
                <th style={{textAlign:'right'}}>Roble</th>
                <th style={{textAlign:'right'}}>Total</th>
              </tr></thead>
              <tbody>
                {detalleComprometido.map((d,i)=>(
                  <tr key={i} style={{borderTop:'1px solid #ecfdf5'}}>
                    <td style={{color:'#6b7280'}}>{etiquetaDia(d.fecha)}</td>
                    <td style={{fontWeight:500}}>{d.nombre}</td>
                    <td style={{textAlign:'right'}}>{d.rucula || '—'}</td>
                    <td style={{textAlign:'right'}}>{d.lechuga_crespa || '—'}</td>
                    <td style={{textAlign:'right'}}>{d.lechuga_roble || '—'}</td>
                    <td style={{textAlign:'right',fontWeight:700}}>{d.total}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Controles */}
      <div style={{display:'flex',gap:'10px',alignItems:'flex-end',flexWrap:'wrap',marginBottom:'8px'}}>
        <div>
          <label style={{fontSize:'10px',color:'#6b7280',display:'block',marginBottom:'2px'}}>FECHA FACTURACIÓN</label>
          <input type="date" value={fecha} onChange={ev=>setFecha(ev.target.value)} style={{fontSize:'14px',fontWeight:600,border:'1px solid #e5e7eb',borderRadius:'7px',padding:'6px 10px'}}/>
        </div>
        <button onClick={()=>limpiarDia(false)} disabled={limpiando}
          style={{background:'none',border:'1px solid #fca5a5',borderRadius:'8px',padding:'8px 12px',fontWeight:600,fontSize:'12px',cursor:'pointer',color:'#dc2626',marginTop:'14px'}}>
          🗑 Limpiar día
        </button>
        <button onClick={()=>{ if(hayV&&!exp) setShowPreExport(true); }} disabled={!hayV||exp} title="Descargar Excel de respaldo"
          style={{background:'white',color:hayV?'#6b7280':'#d1d5db',border:'1px solid #e5e7eb',borderRadius:'8px',padding:'8px 12px',fontWeight:600,fontSize:'12px',cursor:hayV&&!exp?'pointer':'not-allowed',marginLeft:'auto',display:'flex',alignItems:'center',gap:'4px'}}>
          <span>⬇</span>Excel
        </button>
        <button onClick={()=>{ if(hayV&&!exp) revisarTodo(); }} disabled={!hayV||exp}
          style={{background:hayV&&!exp?'#1d4ed8':'#e5e7eb',color:hayV&&!exp?'white':'#9ca3af',border:'none',borderRadius:'8px',padding:'8px 18px',fontWeight:700,fontSize:'13px',cursor:hayV&&!exp?'pointer':'not-allowed',display:'flex',alignItems:'center',gap:'5px'}}>
          <span>📥</span>{exp?'Cargando…':'Cargar ventas'}
        </button>
        <Link href="/ventas/historial"
          style={{background:'white',color:'#6b7280',border:'1px solid #e5e7eb',borderRadius:'8px',padding:'8px 12px',fontWeight:600,fontSize:'12px',textDecoration:'none',display:'flex',alignItems:'center',gap:'4px',marginTop:'14px'}}>
          📊 Historial de facturación →
        </Link>
      </div>


      {/* Panel pre-exportación */}
      {/* ── Confirmar antes de facturar ──────────────────────────────────────────────
          Lo que sale de acá se emite en AFIP y no se deshace: una nota de crédito no
          borra la factura, la compensa. Antes el botón facturaba directo y la única
          forma de ver qué se había mandado era el acuse, cuando ya estaba hecho.

          Lista lo MISMO que se va a mandar — las dos cosas salen de armarLineas() —
          valorizado con los precios vigentes, para que un precio que falta o una
          cantidad de más se vean antes y no después. */}
      {preCargar && (()=>{
        const items = preCargar.map((l)=>{
          const cli = clientes.find((c)=>String(c.id_control)===String(l.id_control));
          const nombre = (filas.find((f)=>f.id_control===l.id_control&&f.sucursal===l.sucursal)?.nombre_display)
            || String(l.nombre_cliente||l.id_control);
          const detalle: {label:string;cant:number;monto:number;sinPrecio:boolean}[] = [];
          let monto = 0, sinPrecio = 0;
          for (const k of [...KEYS_ENVIO,...KEYS_KG]) {
            const cant = Number((l as any)[k])||0;
            if (cant<=0) continue;
            const unit = precioFinal(precios, String(l.id_control), String(l.sucursal), String(k), cli);
            const sub = cant*unit;
            monto += sub;
            if (unit<=0) sinPrecio++;
            const art = [...ARTS_UNIDAD,...PE].find((a)=>a.key===k);
            detalle.push({ label: art?.label || String(k).replace(/_/g,' '), cant, monto: sub, sinPrecio: unit<=0 });
          }
          // El MISMO cultivo en unidades y en cajones. Unidades y cajones juntos es
          // normal —rúcula en cajón y albahaca en paquete—; el mismo cultivo de las dos
          // formas, no. Ver lib/cargaMezclada.ts.
          const choques = choquesDeCarga(l as any);
          return { id_control: String(l.id_control), nombre, sucursal: l.sucursal, tipo: String(cli?.tipo_factura||'?'), detalle, monto, sinPrecio, choques };
        }).sort((a,b)=>b.monto-a.monto);
        const total = items.reduce((a,x)=>a+x.monto,0);
        const conProblema = items.filter((x)=>x.sinPrecio>0);
        const sinContestar = items.filter((x)=>{const k=`${x.id_control}__${x.sucursal}`;return !!repes[k]&&!reales.has(k);}).length;
        const fmt=(n:number)=>'$'+Math.round(n).toLocaleString('es-AR');
        return (
          <div style={{background:'#fff',border:'2px solid #1d4ed8',borderRadius:'10px',padding:'16px',marginBottom:'12px'}}>
            <div style={{display:'flex',justifyContent:'space-between',alignItems:'baseline',gap:'10px',flexWrap:'wrap',marginBottom:'4px'}}>
              <p style={{margin:0,fontSize:'14px',fontWeight:800,color:'#1d4ed8'}}>Revisar antes de cargar — {fecha}</p>
              <p style={{margin:0,fontSize:'12px',color:'#6b7280'}}>{items.length} factura(s) · <strong style={{color:'#111827'}}>{fmt(total)}</strong></p>
            </div>
            <p style={{margin:'0 0 10px',fontSize:'11.5px',color:'#6b7280'}}>
              Esto se emite en AFIP y no se deshace: una nota de crédito no borra la factura, la compensa. Los importes son con el IVA de cada cliente, a los precios vigentes.
            </p>

            {(()=>{
              const mezclados = items.filter((x:any)=>x.choques?.length);
              if(!mezclados.length) return null;
              const nombreArt=(k:string)=>[...ARTS_UNIDAD,...PE].find((a:any)=>a.key===k)?.label||k.replace(/_/g,' ');
              return (
                <div style={{background:'#fef2f2',border:'1px solid #fecaca',borderRadius:'7px',padding:'8px 11px',marginBottom:'10px'}}>
                  <p style={{margin:0,fontSize:'12px',color:'#b91c1c',lineHeight:1.5}}>
                    <strong>Un cultivo cargado de las dos formas:</strong>{' '}
                    {mezclados.map((x:any)=>`${x.nombre}${x.sucursal?` (${x.sucursal})`:''} — ${x.choques.map((c:any)=>nombreArt(c.keyUnidad)).join(', ')}`).join(' · ')}.
                    Ese cultivo está en unidades y también en cajones, y se vende de una forma o de la otra.
                    Revisá que no haya una cantidad en la fila equivocada antes de facturar. Si de verdad va así, seguí.
                  </p>
                </div>
              );
            })()}
            {conProblema.length>0 && (
              <div style={{background:'#fffbeb',border:'1px solid #fde68a',borderRadius:'7px',padding:'8px 11px',marginBottom:'10px'}}>
                <p style={{margin:0,fontSize:'12px',color:'#92400e'}}>
                  {/* Decía "esa línea iría en $0", y es peor que eso: Xubio rechaza la
                      factura ENTERA. La venta queda sin facturar y el motivo solo se ve
                      entrando a Facturación. Hoy la carga ya no deja poner cantidad sin
                      precio, así que esto queda para las ventas cargadas de antes. */}
                  <strong>{conProblema.length} cliente(s) tienen algún artículo sin precio cargado.</strong>{' '}
                  Xubio <strong>rechaza la factura entera</strong> si un renglón va sin precio — no sale en $0, no sale.
                  Cargá el precio en Admin → Clientes, o sacá esa cantidad. Están marcados abajo.
                </p>
              </div>
            )}

            {avisoSinComparar}
            <div style={{maxHeight:'320px',overflowY:'auto',border:'1px solid #f3f4f6',borderRadius:'7px'}}>
              <table style={{width:'100%',borderCollapse:'collapse',fontSize:'12px'}}>
                <tbody>
                  {items.map((x,i)=>(
                    <tr key={`${x.nombre}__${x.sucursal}__${i}`} style={{borderTop:i?'1px solid #f3f4f6':'none'}}>
                      <td style={{padding:'6px 9px',verticalAlign:'top'}}>
                        <div style={{fontWeight:700,color:'#111827'}}>
                          {x.nombre}
                          {x.sucursal && <span style={{fontWeight:400,color:'#6b7280'}}> · {x.sucursal}</span>}
                          <span style={{marginLeft:'6px',fontSize:'10px',fontWeight:700,color:x.tipo==='A'?'#1e40af':'#6b7280',background:x.tipo==='A'?'#dbeafe':'#f3f4f6',borderRadius:'4px',padding:'1px 6px'}}>{x.tipo}</span>
                        </div>
                        <div style={{fontSize:'11px',color:'#6b7280',marginTop:'2px'}}>
                          {x.detalle.map((d)=>`${d.cant} ${d.label}${d.sinPrecio?' (sin precio)':''}`).join(' · ')}
                        </div>
                        {cartelRepetida(x.id_control,String(x.sucursal))}
                      </td>
                      <td style={{padding:'6px 9px',textAlign:'right',fontWeight:700,whiteSpace:'nowrap',verticalAlign:'top',color:x.sinPrecio?'#b45309':'#111827'}}>
                        {fmt(x.monto)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div style={{display:'flex',gap:'8px',marginTop:'12px'}}>
              <button onClick={cargarVentas} disabled={exp||sinContestar>0||!!eliminando}
                style={{background:sinContestar>0?'#9ca3af':'#1d4ed8',color:'white',border:'none',borderRadius:'8px',padding:'10px 20px',fontWeight:700,fontSize:'13px',cursor:exp?'wait':'pointer',flex:1}}>
                {exp?'Cargando…':sinContestar>0?`Falta contestar ${sinContestar} repetida${sinContestar>1?'s':''}`:`✓ Cargar ${items.length} cliente(s) por ${fmt(total)}`}
              </button>
              <button onClick={()=>setPreCargar(null)} disabled={exp}
                style={{background:'white',color:'#6b7280',border:'1px solid #e5e7eb',borderRadius:'8px',padding:'10px 16px',fontSize:'13px',cursor:'pointer'}}>
                Cancelar
              </button>
            </div>
          </div>
        );
      })()}

      {showPreExport && (
        <div style={{background:'#eff6ff',border:'2px solid #3b82f6',borderRadius:'10px',padding:'16px',marginBottom:'12px'}}>
          <p style={{margin:'0 0 12px',fontSize:'13px',fontWeight:700,color:'#1d4ed8'}}>📋 Confirmar exportación — {fecha}</p>
          <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(140px,1fr))',gap:'12px',marginBottom:'12px'}}>
            <div>
              <label style={{fontSize:'11px',color:'#6b7280',display:'block',marginBottom:'3px'}}>PRÓXIMA FACTURA A</label>
              <input type="number" value={correlaA} onChange={ev=>setCorrelaA(ev.target.value)}
                style={{width:'100%',fontSize:'16px',fontWeight:700,border:'2px solid #93c5fd',borderRadius:'7px',padding:'7px 10px',color:'#1e40af'}}/>
            </div>
            <div>
              <label style={{fontSize:'11px',color:'#6b7280',display:'block',marginBottom:'3px'}}>PRÓXIMA FACTURA B</label>
              <input type="number" value={correlaB} onChange={ev=>setCorrelaB(ev.target.value)}
                style={{width:'100%',fontSize:'16px',fontWeight:700,border:'2px solid #93c5fd',borderRadius:'7px',padding:'7px 10px',color:'#1e40af'}}/>
            </div>
          </div>
          <label style={{display:'flex',alignItems:'center',gap:'8px',fontSize:'12px',cursor:'pointer',marginBottom:'14px',color:'#374151'}}>
            <input type="checkbox" checked={enviarEmail} onChange={ev=>setEnviarEmail(ev.target.checked)} style={{width:'16px',height:'16px'}}/>
            Enviar por email a administracion@xavia.com.ar
          </label>
          <div style={{display:'flex',gap:'8px'}}>
            <button onClick={exportar} disabled={exp}
              style={{background:'#1d4ed8',color:'white',border:'none',borderRadius:'8px',padding:'9px 20px',fontWeight:700,fontSize:'13px',cursor:'pointer',flex:1}}>
              {exp?'Generando…':'✓ Generar Excel'}
            </button>
            <button onClick={()=>setShowPreExport(false)}
              style={{background:'white',color:'#6b7280',border:'1px solid #e5e7eb',borderRadius:'8px',padding:'9px 16px',fontSize:'13px',cursor:'pointer'}}>
              Cancelar
            </button>
          </div>
        </div>
      )}

      {msg&&<div style={{padding:'9px 14px',borderRadius:'7px',marginBottom:'10px',fontSize:'12px',whiteSpace:'pre-line',background:msg.t==='ok'?'#f0fdf4':'#fef2f2',border:`1px solid ${msg.t==='ok'?'#86efac':'#fca5a5'}`,color:msg.t==='ok'?'#166534':'#dc2626'}}>{msg.s}</div>}

      {/* ── A este cliente ya se le facturó esta fecha ──────────────────────────────
          No se guardó nada. Son dos cosas distintas y solo quien cargó sabe cuál es:
          la misma venta cargada de nuevo (y entonces NO hay que guardarla, porque se
          factura dos veces) o una segunda entrega real. Por eso se pregunta en vez de
          decidir, y el camino que no hace nada es el que está primero. */}
      {avisoSegunda&&(
        <div ref={avisoRef} style={{padding:'12px 14px',borderRadius:'8px',marginBottom:'10px',background:'#fffbeb',border:'2px solid #d97706'}}>
          <p style={{margin:0,fontSize:'14px',fontWeight:800,color:'#92400e'}}>
            ⚠ A {avisoSegunda.cliente}{avisoSegunda.sucursal?` (${avisoSegunda.sucursal})`:''} ya se le facturó el {fecha}
          </p>
          <p style={{margin:'5px 0 0',fontSize:'12.5px',color:'#92400e',lineHeight:1.55}}>
            Ya salió <strong>{avisoSegunda.comprobantes.join(', ')||'un comprobante'}</strong> de esa fecha.
            {' '}<strong>No se guardó nada todavía.</strong> Si estás cargando de nuevo la misma venta,
            no la guardes: se le va a facturar dos veces y después hay que anularla con una nota de crédito.
          </p>
          <div style={{display:'flex',gap:'8px',flexWrap:'wrap',marginTop:'10px'}}>
            <button onClick={()=>setAvisoSegunda(null)}
              style={{padding:'7px 14px',fontSize:'12.5px',fontWeight:700,background:'#92400e',color:'#fff',border:'none',borderRadius:'6px',cursor:'pointer'}}>
              No guardar
            </button>
            <button onClick={avisoSegunda.reintentar}
              style={{padding:'7px 14px',fontSize:'12.5px',fontWeight:700,background:'#fff',color:'#92400e',border:'1.5px solid #d97706',borderRadius:'6px',cursor:'pointer'}}>
              Es una segunda entrega — guardar aparte
            </button>
          </div>
        </div>
      )}

      {/* Ya facturado hoy — para no volver a cargarlo por duplicado */}
      {(()=>{
        const KG_ALL = ['rucula_kg','lechuga_kg','lechuga_kg_crespa','lechuga_kg_roble'] as const;
        const porCliente = new Map<string,{nombre:string;totalPaq:number;totalKg:number}>();
        for(const v of facturadasHoy){
          const totalPaq = PK_ALL.reduce((a,k)=>a+(Number((v as any)[k])||0),0);
          const totalKg = KG_ALL.reduce((a,k)=>a+(Number((v as any)[k])||0),0);
          if(totalPaq<=0 && totalKg<=0) continue;
          const key = `${v.id_control}__${v.sucursal}`;
          const fila = filas.find(f=>f.id_control===v.id_control&&f.sucursal===v.sucursal);
          const nombre = fila?.nombre_display || v.nombre_cliente || v.id_control;
          const prev = porCliente.get(key);
          porCliente.set(key,{nombre,totalPaq:(prev?.totalPaq||0)+totalPaq,totalKg:(prev?.totalKg||0)+totalKg});
        }
        const items = Array.from(porCliente.values()).sort((a,b)=>(b.totalPaq+b.totalKg)-(a.totalPaq+a.totalKg));
        if(!items.length) return null;
        return (
          <div style={{background:'#fffbeb',border:'1px solid #fde68a',borderRadius:'8px',padding:'8px 14px',marginBottom:'12px'}}>
            <p style={{margin:'0 0 6px',fontSize:'12px',fontWeight:700,color:'#92400e'}}>⚠️ Ya facturado hoy — evitá cargarlo de nuevo</p>
            <div style={{display:'flex',flexWrap:'wrap',gap:'6px'}}>
              {items.map(it=>(
                <span key={it.nombre} style={{fontSize:'11px',background:'white',border:'1px solid #fde68a',borderRadius:'5px',padding:'3px 8px',color:'#92400e'}}>
                  {it.nombre}: {it.totalPaq>0&&<strong>{it.totalPaq} u</strong>}{it.totalPaq>0&&it.totalKg>0&&' · '}{it.totalKg>0&&<strong>{it.totalKg.toFixed(1)} kg</strong>}
                </span>
              ))}
            </div>
          </div>
        );
      })()}

      {/* Los que no compran por paquete.
          Se esconden —son fila de ruido entre cuarenta— pero se dice cuántos son y se pueden
          traer de vuelta: si a alguien que SÍ compra le falta cargar el precio, esconderlo
          dejaría su venta sin forma de cargarse, y eso es peor que la fila de más. */}
      {!loading && sinPrecioPaquete.length > 0 && (
        <p style={{margin:'0 0 6px',fontSize:'11.5px',color:'#9ca3af'}}>
          {mostrarSinPrecio
            ? `Se están mostrando ${sinPrecioPaquete.length} cliente(s) sin precio de paquete cargado. Si les cargás una cantidad, la venta sale a precio cero.`
            : `${sinPrecioPaquete.length} cliente(s) no aparecen acá porque no tienen precio de paquete cargado.`}
          {' '}
          <button type="button" onClick={()=>setMostrarSinPrecio(v=>!v)}
            style={{background:'none',border:'none',padding:0,color:'#2563eb',cursor:'pointer',fontSize:'11.5px',fontWeight:600}}>
            {mostrarSinPrecio ? 'ocultarlos' : 'mostrarlos igual'}
          </button>
        </p>
      )}

      {/* Elegir como cargar. Las dos vistas guardan por el MISMO camino: lo que se tipea
          en una aparece en la otra, porque es el mismo estado. */}
      {!loading && (
        <div style={{display:'flex',alignItems:'center',gap:'7px',marginBottom:'10px',flexWrap:'wrap'}}>
          {([['cliente','Por cliente'],['grilla','Grilla por articulo']] as const).map(([v,label])=>(
            <button key={v} type="button" onClick={()=>cambiarVista(v)}
              style={{fontSize:'12px',fontWeight:700,padding:'6px 13px',borderRadius:'8px',cursor:'pointer',
                border:`1px solid ${vista===v?'#1d4ed8':'#e5e7eb'}`,
                background:vista===v?'#eff6ff':'white',
                color:vista===v?'#1d4ed8':'#6b7280'}}>
              {label}
            </button>
          ))}
          <span style={{fontSize:'10.5px',color:'#9ca3af'}}>
            {vista==='cliente'
              ? 'Se elige el cliente y se carga todo lo suyo junto.'
              : 'Un articulo por columna: conviene para cargar lo mismo a muchos clientes.'}
          </span>
        </div>
      )}

      {errorCarga && !loading && (
        <div className="alert-box error" style={{marginBottom:'12px'}}>
          No se pudieron leer las ventas del {fecha}. No cargues nada hasta que aparezcan.{' '}
          <button onClick={()=>cargarDelDia()} style={{marginLeft:'6px',fontWeight:700,cursor:'pointer'}}>Reintentar</button>
        </div>
      )}
      {vista==='cliente' && !loading && !errorCarga && (
        <VentasPorCliente
          filas={filas}
          // El catalogo sale de la misma lista que la grilla: si esta vista tuviera la
          // suya, un articulo dado de alta en Admin aparecia en una y no en la otra.
          articulos={(prods as any[]).map((a:any)=>({key:String(a.key),label:String(a.label||a.key)}))}
          ensaladas={APARTE.map((a:any)=>({key:String(a.key),label:String(a.label||a.key)}))}
          keysKg={KGK_ALL as unknown as string[]}
          labelKg={(k)=>k==='rucula_kg'?'Rucula':k==='lechuga_kg_crespa'?'Lechuga crespa':k==='lechuga_kg_roble'?'Lechuga roble':k}
          // `precioFinal` y no el precio exacto de la sucursal, igual que la grilla: un
          // cliente puede tener la lista cargada a nivel cliente o en otra sucursal, y ese
          // precio vale igual.
          precioDe={(id,suc,key)=>precioFinal(precios,String(id),suc,String(key),clientes.find((c)=>String(c.id_control)===String(id)))}
          q={q as any}
          onChange={onChange as any}
          onBlur={onBlur as any}
          qKg={qKg as any}
          // El campo tiene CAJONES y el precio es por KILO: sin esto el importe de la
          // vista saldria cinco veces mas chico que el de la factura.
          kgDe={(k,c)=>kgDeCajones(k,c)}
          onChangeKg={onChangeKg as any}
          saveKg={saveKg as any}
          // saveKg lee los inputs del DOM y no el estado. Sin registrar los de esta vista,
          // guardar desde aca escribia CEROS y la venta por kilo se perdia sin un error.
          // Solo una de las dos vistas existe a la vez, asi que no se pisan.
          registrarRefKg={(f:any,k:any,el:any)=>{
            const key=`${f.id_control}__${f.sucursal}`;
            if(!kgInputRefs.current[key]) kgInputRefs.current[key]={rucula_kg:null,lechuga_kg_crespa:null,lechuga_kg_roble:null};
            kgInputRefs.current[key][k as KGK]=el;
          }}
          facturadoDe={facturadoDe as any}
          total7d={total7d}
          fecha={fecha}
          // Confirmar factura ESE cliente, con todas sus sucursales. Es lo que evita que
          // queden ventas cargadas sin facturar.
          onConfirmar={pedirConfirmacion}
          trabajando={exp}
        />
      )}

      {/* Tabla */}
      {vista==='cliente'||errorCarga?null:loading?<div style={{textAlign:'center',padding:'24px',color:'#9ca3af'}}>Cargando…</div>:(
        <div style={{overflowX:'auto',marginBottom:'4px'}}>
          <table style={{width:'100%',borderCollapse:'collapse',fontSize:'13px'}}>
            <thead>
              <tr style={{background:'#f8fafc',borderBottom:'2px solid #e5e7eb'}}>
                <th style={{textAlign:'left',padding:'9px 12px',minWidth:'150px'}}>Cliente</th>
                {(prods as any[]).map((p:any)=><th key={p.key} style={{textAlign:'center',padding:'9px 6px',color:p.color,fontWeight:700,minWidth:'82px'}}>{p.label}</th>)}
                <th style={{textAlign:'right',padding:'9px 8px',color:'#374151',fontWeight:700,minWidth:'80px'}}>Total</th>
                <th style={{textAlign:'center',padding:'9px 6px',color:'#9ca3af',minWidth:'92px',fontSize:'10px'}}>Fecha fact.</th>
              </tr>
            </thead>
            <tbody>
              {filasNormales.map((f,i)=>{
                const act=(prods as any[]).some((p:any)=>Number(q(f.id_control,f.sucursal,p.key))>0);
                const dup=esPosibleDuplicado(f.id_control,f.sucursal);
                const tienePrefijo=(prods as any[]).some((p:any)=>prefijo.has(`${f.id_control}__${f.sucursal}__${p.key}`));
                return(
                  <tr key={`${f.id_control}__${f.sucursal}`} style={{background:dup?'#fef2f2':act?'#f0fdf4':(i%2===0?'white':'#fafafa'),borderBottom:'1px solid #f3f4f6'}}>
                    <td style={{padding:'6px 12px'}}>
                      <span style={{fontWeight:act?600:400}}>{f.nombre_display}</span>
                      <span style={{marginLeft:'4px',fontSize:'10px',background:f.tipo==='A'?'#dbeafe':'#fef9c3',color:f.tipo==='A'?'#1e40af':'#92400e',padding:'1px 4px',borderRadius:'3px',fontWeight:600}}>F{f.tipo}</span>
                      {tienePrefijo && (
                        <span title="Pre-cargado desde un pedido fijo — revisá y confirmá" style={{marginLeft:'6px',fontSize:'10px',background:'#fef3c7',color:'#92400e',padding:'1px 6px',borderRadius:'3px',fontWeight:700}}>
                          📌 pedido fijo
                        </span>
                      )}
                      {dup && (
                        <span title="Estos mismos valores ya están facturados hoy para este cliente" style={{marginLeft:'6px',fontSize:'10px',background:'#fee2e2',color:'#dc2626',padding:'1px 6px',borderRadius:'3px',fontWeight:700}}>
                          ⚠ posible duplicado
                        </span>
                      )}
                    </td>
                    {(prods as any[]).map((p:any)=>{
                      // ── Sin precio no se carga la cantidad ─────────────────────────
                      //
                      // Xubio rechaza la factura ENTERA si un renglón va sin precio
                      // ("Debe especificar el precio para el producto Albahaca
                      // Hidroponica"). O sea: un artículo sin precio no sale en $0, hace
                      // que no salga nada — y la venta queda tirada en Facturación sin que
                      // se entienda por qué.
                      //
                      // Antes esto se avisaba recién en la pantalla de confirmación, y como
                      // aviso: se podía apretar igual. Ahora no se deja cargar, que es lo
                      // que pidió Marcos. El precio se carga en Admin → Clientes.
                      //
                      // Se mira con `precioFinal` y no con el precio exacto de la sucursal
                      // por lo mismo que el resto de la pantalla: un cliente puede tener la
                      // lista cargada en otra sucursal y ese precio vale igual.
                      const cliP=clientes.find((c)=>String(c.id_control)===String(f.id_control));
                      if(!(precioFinal(precios,String(f.id_control),f.sucursal,String(p.key),cliP)>0)){
                        return(
                          <td key={p.key} style={{padding:'3px 4px',textAlign:'center'}}>
                            <span title={`${cliP?.nombre_display||f.id_control} no tiene precio cargado para ${p.label||p.key}. Sin precio, Xubio rechaza la factura entera — se carga en Admin → Clientes.`}
                              style={{fontSize:'10px',color:'#d1d5db'}}>sin precio</span>
                          </td>
                        );
                      }
                      const est=e(f.id_control,f.sucursal,p.key);const val=q(f.id_control,f.sucursal,p.key);
                      const esPrefijo=prefijo.has(`${f.id_control}__${f.sucursal}__${p.key}`);
                      return(
                        <td key={p.key} style={{padding:'3px 4px'}}>
                          <input type="number" min={0} value={val} placeholder="—"
                            title={esPrefijo?'Pre-cargado desde un pedido fijo — revisá y confirmá':undefined}
                            onChange={ev=>onChange(f,p.key,ev.target.value)} onBlur={()=>onBlur(f,p.key)}
                            style={{width:'100%',textAlign:'center',fontSize:'15px',fontWeight:700,
                              border:`2px solid ${est==='saving'?'#fbbf24':est==='saved'?'#86efac':est==='error'?'#fca5a5':esPrefijo?'#f59e0b':Number(val)>0?'#86efac':'#e5e7eb'}`,
                              borderRadius:'6px',padding:'5px 4px',background:esPrefijo?'#fffbeb':Number(val)>0?'#f0fdf4':'white',color:esPrefijo?'#92400e':Number(val)>0?'#166534':'#9ca3af',outline:'none'}}/>
                        </td>
                      );
                    })}
                    {(()=>{
                      const hoyT=totalHoy(f.id_control,f.sucursal);
                      const antT=total7d(f.id_control,f.sucursal);
                      const delta=antT>0?Math.round(((hoyT-antT)/antT)*100):null;
                      return(
                        <td style={{padding:'4px 8px',textAlign:'right'}}>
                          <p style={{margin:'0 0 1px',fontSize:'15px',fontWeight:800,color:hoyT>0?'#166534':'#d1d5db'}}>{hoyT>0?hoyT:'—'}</p>
                          {delta!==null&&<p style={{margin:0,fontSize:'9px',fontWeight:700,color:delta>=0?'#059669':'#dc2626'}}>{delta>=0?'↑':'↓'}{Math.abs(delta)}%</p>}
                          {antT>0&&delta===null&&<p style={{margin:0,fontSize:'9px',color:'#9ca3af'}}>ant:{antT}</p>}
                        </td>
                      );
                    })()}
                    <td style={{padding:'3px 5px'}}>
                      <input type="date" value={fc[f.id_control]||fecha} onChange={ev=>setFc(p=>({...p,[f.id_control]:ev.target.value}))}
                        style={{width:'100%',fontSize:'10px',border:`1px solid ${fc[f.id_control]&&fc[f.id_control]!==fecha?'#fbbf24':'#e5e7eb'}`,borderRadius:'5px',padding:'4px 3px',background:fc[f.id_control]&&fc[f.id_control]!==fecha?'#fffbeb':'white',color:fc[f.id_control]&&fc[f.id_control]!==fecha?'#92400e':'#9ca3af'}}/>
                    </td>
                  </tr>
                );
              })}
              {/* Total paquetes */}
              <tr style={{background:'#f0fdf4',borderTop:'2px solid #86efac'}}>
                <td style={{padding:'8px 12px',fontSize:'12px',fontWeight:700,color:'#166534'}}>Total paquetes</td>
                {(prods as any[]).map((p:any)=>(
                  <td key={p.key} style={{textAlign:'center',padding:'8px 4px',fontSize:'15px',fontWeight:800,color:tots[p.key as PK]>0?'#166534':'#d1d5db'}}>
                    {tots[p.key as PK]>0?tots[p.key as PK].toLocaleString('es-AR'):'—'}
                  </td>
                ))}
                <td/>
              </tr>
              {/* Restantes */}
              {(prods as any[]).some((p:any)=>Number(disp[p.key as PK])>0)&&(
                <tr style={{background:'#fafafa',borderTop:'1px dashed #e5e7eb'}}>
                  <td style={{padding:'7px 12px',fontSize:'12px',color:'#6b7280'}}>Restantes</td>
                  {(prods as any[]).map((p:any)=>{const d=Number(disp[p.key as PK])||0;const r=d-tots[p.key as PK];
                    if(!d)return <td key={p.key} style={{textAlign:'center',color:'#d1d5db',fontSize:'13px'}}>—</td>;
                    return <td key={p.key} style={{textAlign:'center',padding:'7px 4px',fontSize:'15px',fontWeight:700,color:r<0?'#dc2626':r===0?'#6b7280':'#059669'}}>{r.toLocaleString('es-AR')}</td>;})}
                  <td/>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* ── Sección KG ──
          Solo en la grilla: en la vista por cliente los cajones van adentro de la tarjeta
          de cada cliente, que es el punto de esa vista. Dejarla acá abajo ademas obligaba
          a bajar a buscar al mismo cliente de nuevo. */}
        {vista==='grilla'&&filasKg.length>0&&(
          <div style={{marginTop:'16px',border:'1px solid #fde68a',borderRadius:'8px',overflow:'hidden'}}>
            <div style={{background:'#fffbeb',padding:'8px 14px',borderBottom:'1px solid #fde68a',display:'flex',alignItems:'center',gap:'8px'}}>
              <span style={{fontSize:'13px',fontWeight:700,color:'#92400e'}}>📫 Venta por cajón</span>
              <span style={{fontSize:'11px',color:'#b45309'}}>
                Rúcula {KG_POR_CAJON.rucula_kg} kg · Lechuga {KG_POR_CAJON.lechuga_kg_crespa} kg · no descuenta paquetes
              </span>
              {/* A cuántos paquetes equivale un cajón, dicho en texto y con la cuenta a la
                  vista. Es la pregunta que aparece siempre al mirar un número en cajones al
                  lado de uno en paquetes, y la respuesta cambia con el peso de la planta:
                  acá se usa el ÚLTIMO pesaje testigo (el de la cámara), que es el peso de lo
                  que se está entregando hoy. */}
              {(() => {
                const grR = stockCamara?.factorGrPaq?.rucula || 210;
                const grL = stockCamara?.factorGrPaq?.lechuga_crespa || 330;
                const paqR = Math.round((KG_POR_CAJON.rucula_kg * 1000) / grR);
                const paqL = Math.round((KG_POR_CAJON.lechuga_kg_crespa * 1000) / grL);
                return (
                  <span style={{fontSize:'11px',color:'#92400e',fontWeight:600,marginLeft:'auto',textAlign:'right',lineHeight:1.4}}>
                    1 cajón ≈ <strong>{paqR} paquetes</strong> de rúcula · ≈ <strong>{paqL}</strong> de lechuga
                    <span style={{display:'block',fontWeight:400,color:'#b45309',fontSize:'10px'}}>
                      con el último pesaje ({grR} g / {grL} g) — cambia con el peso de la planta
                    </span>
                  </span>
                );
              })()}
            </div>
            <table style={{width:'100%',borderCollapse:'collapse',fontSize:'13px'}}>
              <thead>
                <tr style={{background:'#fef3c7',borderBottom:'1px solid #fde68a'}}>
                  <th style={{textAlign:'left',padding:'8px 12px',minWidth:'150px'}}>Cliente</th>
                  <th style={{textAlign:'center',padding:'8px 10px',color:'#166534',fontWeight:700,minWidth:'110px'}}>
                    Rúcula<span style={{display:'block',fontSize:'10px',fontWeight:400,color:'#b45309'}}>cajones de {KG_POR_CAJON.rucula_kg} kg</span>
                  </th>
                  <th style={{textAlign:'center',padding:'8px 10px',color:'#4d7c0f',fontWeight:700,minWidth:'110px'}}>
                    Lechuga Crespa<span style={{display:'block',fontSize:'10px',fontWeight:400,color:'#b45309'}}>cajones de {KG_POR_CAJON.lechuga_kg_crespa} kg</span>
                  </th>
                  <th style={{textAlign:'center',padding:'8px 10px',color:'#65a30d',fontWeight:700,minWidth:'110px'}}>
                    Lechuga Roble<span style={{display:'block',fontSize:'10px',fontWeight:400,color:'#b45309'}}>cajones de {KG_POR_CAJON.lechuga_kg_roble} kg</span>
                  </th>
                  <th style={{textAlign:'right',padding:'8px 10px',color:'#92400e',fontWeight:700,minWidth:'90px'}}>Total</th>
                  <th style={{textAlign:'center',padding:'8px 6px',color:'#9ca3af',minWidth:'92px',fontSize:'10px'}}>Fecha fact.</th>
                </tr>
              </thead>
              <tbody>
                {filasKg.map((f,i)=>{
                  const rkg=Number(qKg(f.id_control,f.sucursal,'rucula_kg'))||0;
                  const lkgC=Number(qKg(f.id_control,f.sucursal,'lechuga_kg_crespa'))||0;
                  const lkgR=Number(qKg(f.id_control,f.sucursal,'lechuga_kg_roble'))||0;
                  const act=rkg>0||lkgC>0||lkgR>0;
                  return(
                    <tr key={`${f.id_control}__${f.sucursal}`} style={{background:act?'#fffbeb':(i%2===0?'white':'#fafafa'),borderBottom:'1px solid #fef3c7'}}>
                      <td style={{padding:'6px 12px'}}>
                        <span style={{fontWeight:act?600:400}}>{f.nombre_display}</span>
                        <span style={{marginLeft:'4px',fontSize:'10px',background:f.tipo==='A'?'#dbeafe':'#fef9c3',color:f.tipo==='A'?'#1e40af':'#92400e',padding:'1px 4px',borderRadius:'3px',fontWeight:600}}>F{f.tipo}</span>
                      </td>
                      {KGK_ALL.map(k=>{
                        // Mismo motivo que arriba: sin precio, Xubio rechaza la factura
                        // entera, así que la cantidad no se deja cargar.
                        const cliK=clientes.find((c)=>String(c.id_control)===String(f.id_control));
                        if(!(precioFinal(precios,String(f.id_control),f.sucursal,String(k),cliK)>0)){
                          return(
                            <td key={k} style={{padding:'3px 8px',textAlign:'center'}}>
                              <span title={`${cliK?.nombre_display||f.id_control} no tiene precio cargado para ese artículo por kilo. Sin precio, Xubio rechaza la factura entera — se carga en Admin → Clientes.`}
                                style={{fontSize:'10px',color:'#d1d5db'}}>sin precio</span>
                            </td>
                          );
                        }
                        const val=qKg(f.id_control,f.sucursal,k);
                        const estKg=estsKg[`${f.id_control}__${f.sucursal}`]?.[k]||'idle';
                        const bdrCol=estKg==='saved'?'#22c55e':estKg==='error'?'#ef4444':Number(val)>0?'#fbbf24':'#e5e7eb';
                        return(
                          <td key={k} style={{padding:'3px 8px',textAlign:'center'}}>
                            <div style={{position:'relative',display:'inline-block'}}>
                              <input type="number" min={0} step={1} value={val} placeholder="0"
                                ref={el=>{if(!kgInputRefs.current[`${f.id_control}__${f.sucursal}`])kgInputRefs.current[`${f.id_control}__${f.sucursal}`]={rucula_kg:null,lechuga_kg_crespa:null,lechuga_kg_roble:null};kgInputRefs.current[`${f.id_control}__${f.sucursal}`][k]=el;}}
                                onChange={ev=>onChangeKg(f,k,ev.target.value)} onBlur={()=>saveKg(f)}
                                style={{width:'90px',textAlign:'center',fontSize:'15px',fontWeight:700,
                                  border:`2px solid ${bdrCol}`,
                                  borderRadius:'6px',padding:'5px 4px',
                                  background:Number(val)>0?'#fffbeb':'white',
                                  color:Number(val)>0?'#92400e':'#9ca3af',outline:'none'}}/>
                              {estKg==='saving'&&<span style={{position:'absolute',right:'4px',top:'50%',transform:'translateY(-50%)',fontSize:'9px',color:'#9ca3af'}}>⏳</span>}
                              {estKg==='saved'&&<span style={{position:'absolute',right:'4px',top:'50%',transform:'translateY(-50%)',fontSize:'9px',color:'#22c55e'}}>✓</span>}
                              {estKg==='error'&&<span style={{position:'absolute',right:'4px',top:'50%',transform:'translateY(-50%)',fontSize:'9px',color:'#ef4444'}}>✗</span>}
                            </div>
                            {/* Los kilos que se van a guardar. Se cargan cajones pero se
                                factura y se valoriza por kilo: tener el número a la vista
                                evita la sorpresa al mirar la factura. */}
                            {Number(val)>0&&(
                              <span style={{display:'block',fontSize:'10px',color:'#b45309',marginTop:'1px'}}>
                                {kgDeCajones(k,Number(val)).toFixed(1)} kg
                              </span>
                            )}
                          </td>
                        );
                      })}
                      <td style={{padding:'4px 10px',textAlign:'right'}}>
                        <p style={{margin:0,fontSize:'15px',fontWeight:800,color:act?'#92400e':'#d1d5db'}}>
                          {act?`${rkg+lkgC+lkgR} cj`:'—'}
                        </p>
                        {act&&(
                          <span style={{fontSize:'10px',color:'#b45309'}}>
                            {(kgDeCajones('rucula_kg',rkg)+kgDeCajones('lechuga_kg_crespa',lkgC)+kgDeCajones('lechuga_kg_roble',lkgR)).toFixed(1)} kg
                          </span>
                        )}
                      </td>
                      <td style={{padding:'3px 5px'}}>
                        <input type="date" value={fc[f.id_control]||fecha} onChange={ev=>setFc(p=>({...p,[f.id_control]:ev.target.value}))}
                          style={{width:'100%',fontSize:'10px',border:`1px solid ${fc[f.id_control]&&fc[f.id_control]!==fecha?'#fbbf24':'#e5e7eb'}`,borderRadius:'5px',padding:'4px 3px',background:fc[f.id_control]&&fc[f.id_control]!==fecha?'#fffbeb':'white',color:fc[f.id_control]&&fc[f.id_control]!==fecha?'#92400e':'#9ca3af'}}/>
                      </td>
                    </tr>
                  );
                })}
                <tr style={{background:'#fef3c7',borderTop:'2px solid #fbbf24'}}>
                  <td style={{padding:'8px 12px',fontSize:'12px',fontWeight:700,color:'#92400e'}}>Total</td>
                  {KGK_ALL.map(k=>(
                    <td key={k} style={{textAlign:'center',padding:'8px',fontSize:'15px',fontWeight:800,color:totsKg[k]>0?(k==='rucula_kg'?'#166534':k==='lechuga_kg_crespa'?'#4d7c0f':'#65a30d'):'#d1d5db'}}>
                      {totsKg[k]>0?`${totsKg[k]} cj`:'—'}
                      {totsKg[k]>0&&<span style={{display:'block',fontSize:'10px',fontWeight:400,color:'#b45309'}}>{kgDeCajones(k,totsKg[k]).toFixed(1)} kg</span>}
                    </td>
                  ))}
                  <td style={{textAlign:'right',padding:'8px 10px',fontSize:'16px',fontWeight:800,color:'#92400e'}}>
                    {totsKg.rucula_kg+totsKg.lechuga_kg_crespa+totsKg.lechuga_kg_roble} cj
                    <span style={{display:'block',fontSize:'10px',fontWeight:400}}>
                      {KGK_ALL.reduce((a,k)=>a+kgDeCajones(k,totsKg[k]),0).toFixed(1)} kg
                    </span>
                  </td>
                  <td/>
                </tr>
              </tbody>
            </table>
          </div>
        )}

        {/* ── Sección Ensaladas ──
            Aparte de la grilla de paquetes a pedido de Marcos: mezcladas ahí se hacía
            confuso. Usa los mismos handlers que la grilla principal, así que guarda igual
            —al salir del campo, con el mismo indicador de color— sin código duplicado. */}
        {/* Igual que los cajones: en la vista por cliente ya están adentro de su tarjeta. */}
        {vista==='grilla'&&APARTE.length>0&&(
          filasEnsalada.length>0?(
          <div style={{marginTop:'16px',border:'1px solid #99f6e4',borderRadius:'8px',overflow:'hidden'}}>
            <div style={{background:'#f0fdfa',padding:'8px 14px',borderBottom:'1px solid #99f6e4',display:'flex',alignItems:'center',gap:'8px',flexWrap:'wrap'}}>
              <span style={{fontSize:'13px',fontWeight:700,color:'#0f766e'}}>🥗 Otros productos</span>
              <span style={{fontSize:'11px',color:'#0d9488'}}>
                Solo los clientes con precio cargado · se cargan aparte de la grilla
              </span>
              {/* Dónde se habilita un cliente nuevo. Sin esto hay que saberlo de memoria:
                  la sección simplemente no lo muestra y no dice qué falta. */}
              <a href="/admin/clientes-venta" style={{fontSize:'11px',color:'#0f766e',marginLeft:'auto',textDecoration:'underline'}}>
                ¿Falta un cliente? Cargale el precio de la ensalada →
              </a>
            </div>
            <table style={{width:'100%',borderCollapse:'collapse',fontSize:'13px'}}>
              <thead>
                <tr style={{background:'#ccfbf1',borderBottom:'1px solid #99f6e4'}}>
                  <th style={{textAlign:'left',padding:'8px 12px',minWidth:'150px'}}>Cliente</th>
                  {APARTE.map(a=>(
                    <th key={a.key} style={{textAlign:'center',padding:'8px 10px',color:a.color,fontWeight:700,minWidth:'120px'}}>{a.labelLargo}</th>
                  ))}
                  <th style={{textAlign:'center',padding:'8px 6px',color:'#9ca3af',minWidth:'92px',fontSize:'10px'}}>Fecha fact.</th>
                </tr>
              </thead>
              <tbody>
                {filasEnsalada.map((f,i)=>(
                  <tr key={`${f.id_control}__${f.sucursal}`} style={{borderTop:'1px solid #f1f5f9',background:i%2?'#fafafa':'white'}}>
                    {/* El alias, no la razón social: "NAF SRL" no le dice nada a quien carga. */}
                    <td style={{padding:'5px 12px',fontWeight:600}}>
                      {f.nombre_display||f.nombre_cliente}
                      {f.sucursal&&<span style={{color:'#9ca3af',fontWeight:400}}> · {f.sucursal}</span>}
                    </td>
                    {APARTE.map(a=>{
                      // Un cliente puede comprar una ensalada y no la otra: la que no tiene
                      // precio no se deja cargar, para no facturarle algo en $0.
                      const precio=pr(f.id_control,f.sucursal,a.key);
                      if(!(precio>0)) return <td key={a.key} style={{textAlign:'center',color:'#d1d5db',fontSize:'11px'}}>sin precio</td>;
                      const est=e(f.id_control,f.sucursal,a.key);const val=q(f.id_control,f.sucursal,a.key);
                      return(
                        <td key={a.key} style={{padding:'3px 6px'}}>
                          <input type="number" min={0} value={val} placeholder="—"
                            onChange={ev=>onChange(f,a.key,ev.target.value)} onBlur={()=>onBlur(f,a.key)}
                            style={{width:'100%',textAlign:'center',fontSize:'15px',fontWeight:700,
                              border:`2px solid ${est==='saving'?'#fbbf24':est==='saved'?'#86efac':est==='error'?'#fca5a5':Number(val)>0?'#5eead4':'#e5e7eb'}`,
                              borderRadius:'6px',padding:'5px 4px',background:Number(val)>0?'#f0fdfa':'white',color:Number(val)>0?'#0f766e':'#9ca3af',outline:'none'}}/>
                        </td>
                      );
                    })}
                    <td style={{padding:'3px 5px'}}>
                      <input type="date" value={fc[f.id_control]||fecha} onChange={ev=>setFc(p=>({...p,[f.id_control]:ev.target.value}))}
                        style={{width:'100%',fontSize:'10px',border:`1px solid ${fc[f.id_control]&&fc[f.id_control]!==fecha?'#fbbf24':'#e5e7eb'}`,borderRadius:'5px',padding:'4px 3px',background:fc[f.id_control]&&fc[f.id_control]!==fecha?'#fffbeb':'white',color:fc[f.id_control]&&fc[f.id_control]!==fecha?'#92400e':'#9ca3af'}}/>
                    </td>
                  </tr>
                ))}
                <tr style={{background:'#f0fdfa',borderTop:'2px solid #5eead4'}}>
                  <td style={{padding:'8px 12px',fontSize:'12px',fontWeight:700,color:'#0f766e'}}>Total</td>
                  {APARTE.map(a=>(
                    <td key={a.key} style={{textAlign:'center',padding:'8px',fontSize:'15px',fontWeight:800,color:totsEnsalada[a.key]>0?'#0f766e':'#d1d5db'}}>
                      {totsEnsalada[a.key]>0?totsEnsalada[a.key].toLocaleString('es-AR'):'—'}
                    </td>
                  ))}
                  <td/>
                </tr>
              </tbody>
            </table>
            {/* Botón propio: el de arriba está lejos, abajo de la grilla de paquetes, y en un
                día de solo ensaladas no hay razón para pasar por ahí. Llama a la MISMA
                función, así que carga todo lo que haya pendiente del día —ensaladas,
                paquetes y kg—. Dos botones que cargaran cosas distintas serían una trampa:
                el segundo parecería no hacer nada, o duplicaría. */}
            <div style={{padding:'8px 12px',background:'#f0fdfa',borderTop:'1px solid #99f6e4',display:'flex',alignItems:'center',gap:'10px',flexWrap:'wrap'}}>
              <button onClick={()=>{ if(hayV&&!exp) revisarTodo(); }} disabled={!hayV||exp}
                style={{background:hayV&&!exp?'#0f766e':'#e5e7eb',color:hayV&&!exp?'white':'#9ca3af',border:'none',borderRadius:'8px',padding:'7px 16px',fontWeight:700,fontSize:'12.5px',cursor:hayV&&!exp?'pointer':'not-allowed',display:'flex',alignItems:'center',gap:'5px'}}>
                <span>📥</span>{exp?'Cargando…':'Cargar ventas'}
              </button>
              <span style={{fontSize:'10.5px',color:'#0d9488'}}>
                Es el mismo botón de arriba: carga todo lo que haya cargado hoy, no solo las ensaladas.
              </span>
            </div>
          </div>
          ):(
            <p style={{marginTop:'14px',fontSize:'11.5px',color:'#92400e',background:'#fffbeb',border:'1px solid #fde68a',borderRadius:'8px',padding:'8px 12px'}}>
              🥗 <strong>Otros productos:</strong> todavía no hay ningún cliente con precio cargado, así que no hay a quién
              cargárselas. Se cargan en Admin → Clientes de venta y esta sección aparece sola.
            </p>
          )
        )}

        {/* ── Resumen del día (en paquetes / unidades) ── */}
        {hayV&&(()=>{
          const fR = stockCamara?.factorGrPaq?.rucula || 210;
          const fLCrespa = stockCamara?.factorGrPaq?.lechuga_crespa || 330;
          const fLRoble = stockCamara?.factorGrPaq?.lechuga_roble || 330;
          const lecPaq = tots.lechuga_crespa+tots.hoja_roble;
          const rKgPaq = Math.round(totsKg.rucula_kg*1000/fR);  // KG cajón → paq equivalentes
          const lKgPaqCrespa = Math.round(totsKg.lechuga_kg_crespa*1000/fLCrespa);
          const lKgPaqRoble = Math.round(totsKg.lechuga_kg_roble*1000/fLRoble);
          const lKgPaq = lKgPaqCrespa + lKgPaqRoble;
          const rTotPaq = tots.rucula + rKgPaq;
          const lTotPaq = lecPaq + lKgPaq;
          return(
          <div style={{marginTop:'12px',background:'#f8fafc',border:'1px solid #e5e7eb',borderRadius:'8px',padding:'10px 14px'}}>
            <p style={{margin:'0 0 8px',fontSize:'12px',fontWeight:700,color:'#374151'}}>📊 Resumen del día</p>
            <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(140px,1fr))',gap:'8px',alignItems:'start'}}>
              {/* Rúcula */}
              <div style={{background:'white',border:'1px solid #e5e7eb',borderTop:'2px solid #166534',borderRadius:'7px',padding:'8px 10px'}}>
                <p style={{margin:'0 0 4px',fontSize:'10px',fontWeight:700,color:'#166534',textTransform:'uppercase'}}>Rúcula</p>
                {tots.rucula>0&&<p style={{margin:'0 0 1px',fontSize:'13px',color:'#374151'}}><strong>{tots.rucula}</strong> paq</p>}
                {totsKg.rucula_kg>0&&<p style={{margin:'0 0 1px',fontSize:'12px',color:'#92400e'}}>{totsKg.rucula_kg.toFixed(1)} kg cajón <span style={{color:'#9ca3af'}}>→ {rKgPaq} paq</span></p>}
                <p style={{margin:'4px 0 0',fontSize:'15px',fontWeight:800,color:'#166534',borderTop:'1px solid #e5e7eb',paddingTop:'4px'}}>{rTotPaq} paq total</p>
              </div>
              {/* Lechuga */}
              <div style={{background:'white',border:'1px solid #e5e7eb',borderTop:'2px solid #4d7c0f',borderRadius:'7px',padding:'8px 10px'}}>
                <p style={{margin:'0 0 4px',fontSize:'10px',fontWeight:700,color:'#4d7c0f',textTransform:'uppercase'}}>Lechuga</p>
                {lecPaq>0&&<p style={{margin:'0 0 1px',fontSize:'13px',color:'#374151'}}><strong>{lecPaq}</strong> paq</p>}
                {tots.lechuga_crespa>0&&tots.hoja_roble>0&&<p style={{margin:'0 0 1px',fontSize:'10px',color:'#9ca3af'}}>{tots.lechuga_crespa} crespa · {tots.hoja_roble} roble</p>}
                {totsKg.lechuga_kg_crespa>0&&<p style={{margin:'0 0 1px',fontSize:'12px',color:'#92400e'}}>{totsKg.lechuga_kg_crespa.toFixed(1)} kg crespa <span style={{color:'#9ca3af'}}>→ {lKgPaqCrespa} paq</span></p>}
                {totsKg.lechuga_kg_roble>0&&<p style={{margin:'0 0 1px',fontSize:'12px',color:'#92400e'}}>{totsKg.lechuga_kg_roble.toFixed(1)} kg roble <span style={{color:'#9ca3af'}}>→ {lKgPaqRoble} paq</span></p>}
                <p style={{margin:'4px 0 0',fontSize:'15px',fontWeight:800,color:'#4d7c0f',borderTop:'1px solid #e5e7eb',paddingTop:'4px'}}>{lTotPaq} paq total</p>
              </div>
              {/* Total consolidado */}
              <div style={{background:'#111827',borderRadius:'7px',padding:'8px 12px',textAlign:'center',minWidth:'80px'}}>
                <p style={{margin:'0 0 2px',fontSize:'9px',color:'#9ca3af',textTransform:'uppercase'}}>Total día</p>
                <p style={{margin:0,fontSize:'20px',fontWeight:800,color:'white',lineHeight:1}}>{rTotPaq+lTotPaq}</p>
                <p style={{margin:'2px 0 0',fontSize:'10px',color:'#6b7280'}}>paq</p>
              </div>
            </div>
          </div>
          );
        })()}

        {/* ── Ventas cargadas de la semana en curso, por día y cliente ── */}
        {diasSemana.length>0 && (
          <div style={{marginTop:'12px',background:'#f8fafc',border:'1px solid #e5e7eb',borderRadius:'8px',padding:'10px 14px'}}>
            <p style={{margin:'0 0 8px',fontSize:'12px',fontWeight:700,color:'#374151'}}>📅 Ventas cargadas esta semana</p>
            <div style={{display:'flex',flexDirection:'column',gap:'8px'}}>
              {diasSemana.map(dia=>(
                <div key={dia.fecha} style={{background:'white',border:'1px solid #e5e7eb',borderRadius:'7px',padding:'8px 10px'}}>
                  <div style={{display:'flex',justifyContent:'space-between',alignItems:'baseline',marginBottom:'5px'}}>
                    <span style={{fontSize:'12px',fontWeight:700,color:'#111827'}}>{dia.label}{dia.fecha===hoy?' · hoy':''}</span>
                    <span style={{fontSize:'11px',color:'#6b7280'}}>
                      {dia.totalPaqDia>0&&<strong style={{color:'#374151'}}>{dia.totalPaqDia} paq</strong>}
                      {dia.totalPaqDia>0&&dia.totalKgDia>0&&' · '}
                      {dia.totalKgDia>0&&<strong style={{color:'#374151'}}>{dia.totalKgDia.toFixed(1)} kg</strong>}
                    </span>
                  </div>
                  <div style={{display:'flex',flexDirection:'column',gap:'2px'}}>
                    {dia.clientes.map(c=>(
                      <div key={c.nombre} style={{display:'flex',justifyContent:'space-between',fontSize:'11.5px',color:'#4b5563'}}>
                        <span>{c.nombre}</span>
                        <span style={{color:'#9ca3af'}}>
                          {c.totalPaq>0&&`${c.totalPaq} paq`}
                          {c.totalPaq>0&&c.totalKg>0&&' · '}
                          {c.totalKg>0&&`${c.totalKg.toFixed(1)} kg`}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

      {/* Precios */}
      <div style={{marginTop:'14px',borderTop:'1px solid #f3f4f6',paddingTop:'10px'}}>
        <button onClick={()=>setShowP(!showP)} style={{background:'none',border:'1px solid #e5e7eb',borderRadius:'6px',padding:'4px 12px',fontSize:'11px',cursor:'pointer',color:'#6b7280'}}>
          {showP?'▲ Ocultar precios':'▼ Ver precios vigentes'}
        </button>
        {showP&&(
          <div style={{marginTop:'10px',overflowX:'auto'}}>
            <p style={{fontSize:'11px',color:'#9ca3af',marginBottom:'6px'}}>Para modificar, editá la hoja <strong>Precios</strong> en Google Sheets.</p>
            <table style={{fontSize:'11px'}}>
              <thead><tr style={{background:'#f8fafc'}}>
                <th style={{textAlign:'left',padding:'5px 10px'}}>Cliente</th>
                {ALL.map(p=><th key={p.key} style={{textAlign:'right',padding:'5px 10px',color:p.color}}>{p.label}</th>)}
              </tr></thead>
              <tbody>{precios.map((p,i)=>(
                <tr key={i} style={{borderBottom:'1px solid #f3f4f6'}}>
                  <td style={{padding:'4px 10px'}}>{p.sucursal_obs}</td>
                  {ALL.map(prod=><td key={prod.key} style={{textAlign:'right',padding:'4px 10px',color:Number((p as any)[prod.key])>0?'#374151':'#d1d5db'}}>{Number((p as any)[prod.key])>0?`$${Number((p as any)[prod.key]).toLocaleString('es-AR')}`:'—'}</td>)}
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
