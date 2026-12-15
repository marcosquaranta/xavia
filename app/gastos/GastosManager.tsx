'use client';
import { Fragment, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { CATEGORIAS_GASTO, MEDIOS_PAGO, admiteMontoNegativo, type Gasto, type CategoriaGasto, type Articulo } from '@/lib/types';
import NumberInput from '@/components/NumberInput';

import { estaPagado } from '@/lib/proveedores';
import { planDeCuotas, motivoSinCuotas, MAX_CUOTAS } from '@/lib/gastoCuotas';
import { avisoMontoSospechoso } from '@/lib/montoSospechoso';
import { categoriaLocal } from '@/lib/categoriaDeDescripcion';
const MESES = ['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'];
const MEDIOS = MEDIOS_PAGO;
const LABEL_CAT: Record<string, string> = Object.fromEntries(CATEGORIAS_GASTO.map((c) => [c.value, c.label]));
// ── Categorías que se MUESTRAN dentro de otra ────────────────────────────────────────
//
// Un adelanto no es un gasto distinto del sueldo: es parte del sueldo de esa persona,
// pagada antes. Separarlos en dos tarjetas obligaba a sumar a ojo para saber qué costó el
// equipo este mes —y en octubre los adelantos eran más que los sueldos, así que la tarjeta
// de "Sueldos" mostraba menos de la mitad de lo real—.
//
// Se agrupan para MOSTRAR, no en el dato: la categoría de la fila sigue siendo
// adelanto_sueldo, que es lo que permite descontarla del sueldo a fin de mes y no contarla
// dos veces. Lo mismo hace el EERR, donde ya suman dentro de "Sueldos equipo".
//
// VA ANTES DE ORDEN_CAT y no después: ORDEN_CAT la usa en su propia definición, y un
// `const` leído antes de su línea no es undefined, tira ReferenceError. Eso pasa al cargar
// el módulo, así que no rompía el formulario: rompía la pantalla entera de Gastos, en
// blanco. El build no lo ve porque el uso está adentro de un closure.
const AGRUPA_EN: Record<string, CategoriaGasto> = { adelanto_sueldo: 'sueldos' };
const catDeVista = (cat: string): string => AGRUPA_EN[cat] || cat;

const ORDEN_CAT: CategoriaGasto[] = CATEGORIAS_GASTO.map((c) => c.value).filter((c) => !(c in AGRUPA_EN));
const HOY = new Date();
const hoyISO = () => HOY.toISOString().split('T')[0];
const fmtMoneda = (n: number) => '$' + Math.round(n).toLocaleString('es-AR');
// Arriba de este monto, el gasto se nombra aparte en el resumen: es lo bastante grande como
// para que alguien pregunte "¿y esto qué fue?" al ver el total de la categoría.
const UMBRAL_DETALLE = 200000;
const fmtDiaMes = (f: string) => { const [, m, d] = f.split('-'); return d && m ? `${d}/${m}` : f; };
const fmtFecha = (s: string) => { const [y, m, d] = String(s || '').split(/[T ]/)[0].split('-'); return d && m ? `${d}/${m}` : s; };
// Con el año: un plan de cuotas cruza diciembre y "14/03" no dice si es este marzo o el que
// viene — que es justo lo que se quiere ver al cargar doce cuotas.
const fmtFechaAnio = (s: string) => { const [y, m, d] = String(s || '').split(/[T ]/)[0].split('-'); return d && m ? `${d}/${m}/${String(y).slice(2)}` : s; };
const MES_CORTO = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const fmtMesAnio = (s: string) => { const [y, m] = String(s || '').split('-'); return m ? `${MES_CORTO[Number(m) - 1]}-${String(y).slice(2)}` : s; };

interface Props {
  gastos: Gasto[]; articulos: Articulo[]; usuario: string;
  // Para elegir a quién se le adelantó el sueldo. Opcional: si la hoja de empleados no se
  // puede leer, el resto de la carga de gastos tiene que seguir funcionando igual.
  empleados?: { workno: string; nombre: string }[];
  // Medio de pago con el que abrir la lista ya filtrada. Lo manda el checklist del
  // cierre, que tiene un subpaso por cuenta: "cargar los gastos de Macro" tiene que
  // abrir en Macro, o el link vuelve a llevar a cualquier lado.
  medioInicial?: string;
  // Las tarjetas que arma la página del lado del servidor —cargar varios, deuda a
  // proveedores—. Llegan como children para que el ORDEN de la pantalla se decida en un
  // solo lugar: el formulario de nuevo gasto es lo que se usa todos los días y va primero,
  // y lo demás abajo. Copiarlas acá adentro no se puede: leen de la planilla.
  children?: React.ReactNode;
}

export default function GastosManager({ gastos, articulos, usuario, empleados = [], medioInicial = '', children }: Props) {
  const router = useRouter();
  const [anio, setAnio] = useState(HOY.getFullYear());
  const [mes, setMes] = useState(HOY.getMonth() + 1);
  // La vista por mes y categoría sirve para cerrar el mes; para encontrar UN gasto y
  // corregirlo —que es cuando hay que buscar por lo que uno recuerda, no por el mes— hace
  // falta la lista completa, plana y por fecha.
  const [vista, setVista] = useState<'mes' | 'todos'>('mes');
  const [busqueda, setBusqueda] = useState('');
  const [filtroCat, setFiltroCat] = useState('');
  const [filtroMedio, setFiltroMedio] = useState(medioInicial || '');
  // ── Ordenar por importe, para cazar duplicados ───────────────────────────────────
  //
  // Lo pidio Marcos el 7-dic-2026: "dejame ordenar por importe a ver si veo duplicados,
  // sin dividir por rubro, asi puedo ver repetidos al margen del rubro que sea". Por fecha
  // un gasto cargado dos veces con fechas distintas queda lejos y no se ve; por importe
  // quedan pegados, y dos renglones con el mismo numero saltan solos.
  const [orden, setOrden] = useState<'fecha' | 'importe'>('fecha');
  // Se dibujan de a tandas: son miles de filas y renderizarlas todas de golpe tranca el
  // navegador justo cuando uno está buscando algo.
  const [limite, setLimite] = useState(300);

  // Alta
  const [fecha, setFecha] = useState(hoyISO());
  const [descripcion, setDescripcion] = useState('');
  const [categoria, setCategoria] = useState<CategoriaGasto>('gastos_generales');
  const [medioDestino, setMedioDestino] = useState('');
  const esMovimiento = categoria === 'movimiento_interno';
  // Un adelanto se carga como gasto —la plata salió de una caja— pero atado a un empleado,
  // que es lo que después permite descontarlo del sueldo a fin de mes.
  const esAdelanto = categoria === 'adelanto_sueldo';
  // Compra a crédito: la plata todavía no salió. No cuenta como gasto hasta que se marque
  // pagada desde Deuda a proveedores.
  const [pendiente, setPendiente] = useState(false);
  const [proveedor, setProveedor] = useState('');
  const [vencimiento, setVencimiento] = useState('');
  // A dónde transferirle. Opcional: no toda compra se paga por transferencia.
  const [aliasPago, setAliasPago] = useState('');
  // Compra en cuotas: `monto` sigue siendo el precio de LA COMPRA y las cuotas se calculan
  // sobre eso. Pedir "el monto de la cuota" sería la otra opción, pero obliga a hacer la
  // división a mano en la cabeza y es donde se cuelan los errores — y en el ticket el número
  // que figura es el total.
  const [cuotas, setCuotas] = useState(1);
  const aceptaNegativo = admiteMontoNegativo(categoria);
  const [monto, setMonto] = useState(0);
  const [medioPago, setMedioPago] = useState<string>(MEDIOS[0]);
  const [idArticulo, setIdArticulo] = useState('');
  const [cantidad, setCantidad] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);
  // La confirmación se va sola a los 8 segundos. Si quedara fija, la de hace tres gastos se
  // leería como la del que se acaba de cargar — que es peor que no tener confirmación.
  useEffect(() => {
    if (!okMsg) return;
    const t = setTimeout(() => setOkMsg(null), 8000);
    return () => clearTimeout(t);
  }, [okMsg]);

  const unidadArticulo = useMemo(
    () => String(articulos.find((a) => a.id_articulo === idArticulo)?.unidad_medida || '').trim(),
    [articulos, idArticulo],
  );
  const categoriasArticulo = useMemo(() => Array.from(new Set(articulos.map((a) => a.categoria))).sort(), [articulos]);
  const precioUnitarioCalc = monto > 0 && Number(cantidad) > 0 ? monto / Number(cantidad) : null;
  // El plan se calcula con la MISMA función que usa el servidor al guardar. Lo que se ve en
  // pantalla antes de confirmar es, cuota por cuota y fecha por fecha, exactamente lo que va
  // a quedar cargado.
  const sinCuotas = motivoSinCuotas(categoria);
  const planCuotas = useMemo(
    () => cuotas > 1 && monto !== 0 && !sinCuotas ? planDeCuotas({ fecha, descripcion: descripcion.trim() || 'Compra', montoTotal: monto, cuotas }) : [],
    [cuotas, monto, fecha, descripcion, sinCuotas],
  );

  // Edición inline
  const [editId, setEditId] = useState<string | null>(null);
  const [empleadoAdelanto, setEmpleadoAdelanto] = useState('');
  const [editVals, setEditVals] = useState<{ fecha: string; descripcion: string; categoria: CategoriaGasto; monto: number; medio_pago: string } | null>(null);
  const [borrando, setBorrando] = useState<string | null>(null);
  const [exportando, setExportando] = useState(false);
  const [verResumen, setVerResumen] = useState(false);
  // ── La categoría se pone sola ──────────────────────────────────────────────────────
  //
  // Primero por lo que ya se cargó antes: gratis, instantáneo, y refleja cómo clasifica
  // Marcos —si él pone los peajes en Mantenimiento, el historial lo respeta y una regla
  // general no—. Solo si el historial no sabe nada se le pregunta a la IA.
  //
  // `tocada` es lo que hace que esto no moleste: en cuanto alguien elige una categoría a
  // mano, no se vuelve a pisar. Una sugerencia que sobrescribe lo que vos elegiste deja de
  // ser una ayuda.
  const [catTocada, setCatTocada] = useState(false);
  const [catAuto, setCatAuto] = useState<'historial' | 'ia' | null>(null);
  const [catBuscando, setCatBuscando] = useState(false);

  const previosParaCat = useMemo(
    () => gastos.slice(-1500).map((g) => ({ descripcion: String(g.descripcion || ''), categoria: String(g.categoria || '') })),
    [gastos],
  );

  // El alias con el que se le pagó a ese proveedor la última vez.
  //
  // No se completa solo: el alias es a dónde se va la plata, y un campo que aparece lleno
  // sin que nadie lo haya escrito se confirma sin mirarlo. Se ofrece con un click, que deja
  // el acto de elegirlo del lado de la persona y le ahorra buscarlo igual.
  const aliasSugerido = useMemo(() => {
    const clave = proveedor.trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ');
    if (!clave) return '';
    for (let i = gastos.length - 1; i >= 0; i--) {
      const g: any = gastos[i];
      const p = String(g?.proveedor || '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ');
      const a = String(g?.alias_pago || '').trim();
      if (p === clave && a) return a;
    }
    return '';
  }, [gastos, proveedor]);

  async function sugerirCategoria(desc: string) {
    if (catTocada || !desc.trim()) return;
    const local = categoriaLocal(desc, previosParaCat);
    if (local) { setCategoria(local as CategoriaGasto); setCatAuto('historial'); return; }
    // Solo lo que nunca se cargó llega hasta acá, que es una minoría: el costo es despreciable.
    setCatBuscando(true);
    try {
      const r = await fetch('/api/gastos/categoria', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ descripcion: desc }),
      });
      const j = await r.json();
      // Se vuelve a chequear `catTocada`: entre que salió el pedido y volvió, la persona
      // pudo elegir una a mano, y pisarla sería lo contrario de ayudar.
      if (j?.categoria && !catTocada) { setCategoria(j.categoria); setCatAuto('ia'); }
    } catch { /* adivinar no puede romper la carga */ }
    setCatBuscando(false);
  }
  // El gasto escrito en una frase, y lo que la app entendió de él. `leido` queda en
  // pantalla después de completar el formulario: es lo que permite distinguir un dato que
  // estaba escrito de uno que el modelo dedujo, y sin esa diferencia los dos se ven igual
  // de seguros.
  const [textoGasto, setTextoGasto] = useState('');
  const [interpretando, setInterpretando] = useState(false);
  const [leido, setLeido] = useState<{ razon: string; asumidos: string[] } | null>(null);
  // Lo que se acaba de cargar solo. Queda en pantalla hasta que se cierra: es el reemplazo
  // del paso de confirmar, y sin él la carga automática sería invisible.
  const [cargado, setCargado] = useState<any>(null);

  // Guarda el gasto leído y lo deja a la vista. Si el guardado falla, NO se pierde: los
  // campos ya quedaron cargados en el formulario y el error se muestra ahí, así que el
  // camino de salida es el de siempre.
  async function cargarDirecto(p: any) {
    setGuardando(true);
    try {
      const res = await enviarGasto({
        fecha: p.fecha, descripcion: p.descripcion, categoria: p.categoria,
        monto: p.monto, medio_pago: p.medio_pago,
        ...(p.proveedor ? { proveedor: p.proveedor } : {}),
        ...(p.categoria === 'adelanto_sueldo' ? { empleado: p.empleado } : {}),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || 'Error al guardar');
      setCargado({ ...p, id_gasto: j.id_gasto || '' });
      setLeido(null);
      setTextoGasto('');
      // El formulario vuelve a cero: lo que se cargó ya está en la lista de abajo, y dejarlo
      // lleno invita a guardarlo de nuevo.
      setDescripcion(''); setMonto(0); setProveedor(''); setEmpleadoAdelanto('');
      setFecha(hoyISO()); setCategoria('gastos_generales'); setMedioPago(MEDIOS[0]);
      router.refresh();
    } catch (err: any) {
      setError((err.message || 'Error al guardar') + ' — quedó cargado en el formulario de abajo, revisalo y guardalo desde ahí.');
    } finally { setGuardando(false); }
  }

  // Deja el formulario armado para pagar el resumen de la tarjeta. No guarda: el monto
  // sale del resumen que manda el banco, que la app no lee, así que lo pone una persona.
  function prepararPagoTarjeta() {
    setCategoria('movimiento_interno');
    setMedioDestino('VISA');
    setDescripcion(`Pago resumen VISA`);
    setMonto(0);
    setFecha(hoyISO());
    setCuotas(1); setPendiente(false); setIdArticulo(''); setCantidad('');
    setLeido(null); setCargado(null);
    setOkMsg(consumoTarjetaMesPasado > 0
      ? `Con la tarjeta se consumieron ${fmtMoneda(consumoTarjetaMesPasado)} el mes pasado. El débito del resumen debería andar por ahí — poné el importe real que te debitaron.`
      : 'Poné el importe que te debitaron y de qué cuenta salió.');
  }

  async function interpretar() {
    setInterpretando(true); setError(null); setLeido(null);
    try {
      const r = await fetch('/api/gastos/interpretar', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ texto: textoGasto }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'No pude interpretarlo');
      const p = j.propuesta;
      // Se escribe campo por campo en el formulario de siempre. No hay un "modo texto"
      // aparte: a partir de acá es un gasto como cualquier otro, con los mismos controles
      // y la misma validación. Un segundo camino de guardado sería un segundo lugar donde
      // las reglas se pueden quedar viejas.
      if (p.descripcion) setDescripcion(p.descripcion);
      if (p.categoria) setCategoria(p.categoria);
      if (p.monto) setMonto(p.monto);
      if (p.medio_pago) setMedioPago(p.medio_pago);
      if (p.fecha) setFecha(p.fecha);
      if (p.proveedor) setProveedor(p.proveedor);
      if (p.empleado) setEmpleadoAdelanto(p.empleado);
      setLeido({ razon: p.razon, asumidos: p.asumidos || [] });

      // ── Si no falta nada, se carga sola ────────────────────────────────────────────
      //
      // Confirmar un gasto que ya está completo y bien leído no agrega control: nadie mira
      // dos veces lo que ya vio bien. El paso que vale es el de DESPUÉS — queda a la vista
      // lo que se cargó, con Editar al lado.
      //
      // La puerta es angosta a propósito. Pide las cuatro cosas que no se pueden deducir ni
      // corregir de memoria (monto, categoría, medio de pago, y que el modelo haya estado
      // seguro), y deja afuera a los gastos que necesitan un dato que el texto NO puede
      // traer:
      //   · insumos → sin artículo y cantidad no entra al stock, y el consumo del mes sale
      //     mal sin que nada avise
      //   · movimiento interno → necesita la cuenta de destino: sin ella la plata sale de
      //     un lado y no aparece del otro
      //   · adelanto de sueldo sin empleado → sería un adelanto que no se le descuenta a
      //     nadie a fin de mes
      // Ésos siguen pasando por el formulario, que es donde esos campos existen.
      const completo = p.asumidos?.length === 0 && p.confianza === 'alta'
        && Number(p.monto) !== 0 && isFinite(Number(p.monto)) && !!p.categoria && !!p.medio_pago
        && p.categoria !== 'insumos' && p.categoria !== 'movimiento_interno'
        && !(p.categoria === 'adelanto_sueldo' && !p.empleado);
      if (completo) await cargarDirecto(p);
    } catch (e: any) { setError(e.message); }
    finally { setInterpretando(false); }
  }

  const [msgExport, setMsgExport] = useState<string | null>(null);

  const delMes = useMemo(() => {
    const ini = `${anio}-${String(mes).padStart(2, '0')}-01`;
    const finDia = new Date(anio, mes, 0).getDate();
    const fin = `${anio}-${String(mes).padStart(2, '0')}-${String(finDia).padStart(2, '0')}`;
    // Todo lo del mes, pagado o no: el gasto pertenece al mes en que se compró. Es el mismo
    // criterio con el que el EERR arma el resultado, así que los dos números coinciden —que
    // es justamente para lo que se mira esta pantalla—. Lo pendiente va marcado, y lo que
    // falta pagar se totaliza aparte.
    return gastos.filter((g) => {
      const f = String(g.fecha || '').split(/[T ]/)[0];
      return f >= ini && f <= fin;
    });
  }, [gastos, anio, mes]);

  const porCategoria = useMemo(() => {
    return ORDEN_CAT.map((cat) => ({
      cat, items: delMes.filter((g) => catDeVista(g.categoria) === cat).sort((a, b) => String(a.fecha).localeCompare(String(b.fecha))),
    })).filter((g) => g.items.length > 0);
  }, [delMes]);

  const totalGeneral = delMes.reduce((a, g) => a + (Number(g.monto) || 0), 0);
  // Todos los gastos, del más nuevo al más viejo. El filtro corre sobre TODO y no sobre lo
  // que se muestra: si no, buscar algo viejo no lo encontraría nunca.
  const todos = useMemo(() => {
    const txt = busqueda.trim().toLowerCase();
    return gastos
      .filter((g) => {
        if (filtroCat && g.categoria !== filtroCat) return false;
        if (filtroMedio && g.medio_pago !== filtroMedio) return false;
        if (!txt) return true;
        return `${g.descripcion || ''} ${g.categoria || ''} ${g.medio_pago || ''} ${g.monto || ''}`
          .toLowerCase().includes(txt);
      })
      .sort((a, b) => (orden === 'importe'
        // Del mas grande al mas chico, y a igual importe por fecha: asi los repetidos
        // quedan uno abajo del otro y en el orden en que se cargaron.
        ? ((Number(b.monto) || 0) - (Number(a.monto) || 0)) || String(a.fecha).localeCompare(String(b.fecha))
        : String(b.fecha).localeCompare(String(a.fecha)) || String(b.id_gasto).localeCompare(String(a.id_gasto))));
  }, [gastos, busqueda, filtroCat, filtroMedio, orden]);

  // Los importes que aparecen mas de una vez en lo que se esta mirando. No afirma que sean
  // duplicados --dos cargas de nafta del mismo monto pasan-- pero son los unicos renglones
  // que vale la pena mirar dos veces, y marcarlos es la diferencia entre encontrarlos y
  // recorrer trescientas filas.
  const repetidos = useMemo(() => {
    const cuenta = new Map<number, number>();
    for (const g of todos) {
      const m = Math.round(Number(g.monto) || 0);
      if (m > 0) cuenta.set(m, (cuenta.get(m) || 0) + 1);
    }
    return new Set([...cuenta.entries()].filter(([, n]) => n > 1).map(([m]) => m));
  }, [todos]);
  const totalTodos = todos.reduce((a, g) => a + (Number(g.monto) || 0), 0);

  // Cuánto de ese total todavía no salió de la caja. Sin esto, el total del mes se lee como
  // plata gastada cuando puede incluir compras a crédito que se pagan el mes que viene.
  const pendienteDelMes = delMes.filter((g) => !estaPagado(g)).reduce((a, g) => a + (Number(g.monto) || 0), 0);

  // Resumen por categoría para mandar por mail: solo concepto y monto, de mayor a menor.
  // Los movimientos entre medios de pago quedan afuera — no son gasto, es plata que va de
  // una cuenta a otra, y sumarlos infla el total con algo que nadie gastó.
  const resumenCategorias = useMemo(() => {
    const map = new Map<string, number>();
    for (const g of delMes) {
      if (g.categoria === 'movimiento_interno') continue;
      map.set(catDeVista(g.categoria), (map.get(catDeVista(g.categoria)) || 0) + (Number(g.monto) || 0));
    }
    const filas = Array.from(map.entries())
      .map(([cat, monto]) => ({
        cat, label: LABEL_CAT[cat] || cat, monto,
        // Los gastos grandes, uno por uno. Un total de categoría no dice nada por sí solo:
        // "Insumos $1.400.000" puede ser un sustrato que se compró una vez o veinte cosas
        // chicas, y son conversaciones distintas. Arriba del umbral se nombra el gasto.
        //
        // Si la categoría es un solo gasto, no se detalla: repetir el mismo número dos
        // veces seguidas no agrega nada y ensucia la captura.
        grandes: (() => {
          // Math.abs: una devolución grande mueve el total tanto como un gasto grande, y si
          // se filtrara por el signo el renglon cambiaría sin que el detalle lo explique.
          const items = delMes.filter((g) => g.categoria === cat && Math.abs(Number(g.monto) || 0) > UMBRAL_DETALLE);
          if (items.length <= 1 && Math.abs(monto - (Number(items[0]?.monto) || 0)) < 1) return [];
          return items
            .map((g) => ({ id: String(g.id_gasto), fecha: String(g.fecha || '').split(/[T ]/)[0], descripcion: String(g.descripcion || '').trim(), monto: Number(g.monto) || 0 }))
            .sort((a, b) => b.monto - a.monto);
        })(),
      }))
      .sort((a, b) => b.monto - a.monto);
    const total = filas.reduce((a, f) => a + f.monto, 0);
    return { filas, total };
  }, [delMes]);
  const totalesPorMedio = useMemo(() => {
    const map = new Map<string, number>();
    for (const g of delMes) map.set(g.medio_pago, (map.get(g.medio_pago) || 0) + (Number(g.monto) || 0));
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }, [delMes]);

  // El POST, en un solo lugar. Lo usan el formulario y la carga directa por texto: si cada
  // uno armara su pedido, una regla nueva del servidor se podría cumplir por un camino y
  // no por el otro, y eso no se nota hasta que un gasto sale distinto según cómo se cargó.
  async function enviarGasto(payload: Record<string, any>) {
    return fetch('/api/gastos/nuevo', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  }

  async function agregar(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!descripcion.trim()) { setError('Ingresá una descripción'); return; }
    if (monto === 0) { setError('Ingresá un monto'); return; }
    if (monto < 0 && !aceptaNegativo) {
      setError(categoria === 'adelanto_sueldo'
        ? 'Un adelanto no puede ir en negativo: en vez de sumarle al sueldo, corregií el adelanto original.'
        : 'Un movimiento entre cuentas no va en negativo: da vuelta "sale de" y "entra a".');
      return;
    }
    // Una devolución en cuotas no existe: el plan reparte el total de UNA compra, y en
    // negativo dejaría cuotas negativas sueltas que nadie va a poder atar a nada.
    if (monto < 0 && cuotas > 1 && !sinCuotas) { setError('Una devolución va en un solo pago, no en cuotas.'); return; }
    if (esMovimiento && !medioDestino) { setError('Elegí a qué cuenta entra la plata'); return; }
    if (esAdelanto && !empleadoAdelanto) { setError('Elegí a qué empleado se le adelantó'); return; }
    if (pendiente && !proveedor.trim()) { setError('Poné a qué proveedor se le debe'); return; }
    if (cuotas > 1) {
      if (sinCuotas) { setError(sinCuotas); return; }
      if (pendiente) { setError('Una compra en cuotas no se marca además como pendiente: cada cuota ya es su propio gasto en su mes.'); return; }
      if (!planCuotas.length) { setError('No se pudo armar el plan de cuotas: revisá la fecha y el monto.'); return; }
    }
    if (categoria === 'insumos' && !idArticulo) { setError('Elegí qué artículo se compró: un insumo sin artículo no entra al stock.'); return; }
    if (categoria === 'insumos' && !(Number(cantidad) > 0)) { setError('Poné la cantidad comprada, en la unidad del artículo.'); return; }
    // Un monto muy fuera de escala casi siempre son ceros de más. Se pregunta, no se bloquea:
    // el día que haya una compra grande de verdad tiene que poder cargarse igual.
    const aviso = avisoMontoSospechoso(Number(monto), gastos.map((g) => Number(g.monto) || 0));
    if (aviso && !window.confirm(aviso)) return;
    setGuardando(true);
    try {
      const res = await enviarGasto({
          fecha, descripcion, categoria, monto, medio_pago: medioPago,
          ...(esMovimiento ? { medio_pago_destino: medioDestino } : {}),
          ...(esAdelanto ? { empleado: empleadoAdelanto } : {}),
          ...(pendiente ? { pendiente: true, proveedor: proveedor.trim(), vencimiento, alias_pago: aliasPago.trim() } : {}),
          ...(categoria === 'insumos' ? { id_articulo: idArticulo, cantidad } : {}),
          ...(cuotas > 1 ? { cuotas } : {}),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || 'Error al guardar');
      // Una compra en cuotas escribe varias filas de una vez, y varias con fecha futura: si
      // no se dice, parece que se cargó un gasto solo y que el resto se perdió.
      if (j.cuotas > 1) {
        setOkMsg(`Cargadas ${j.cuotas} cuotas de ${descripcion.trim()}, de ${fmtFechaAnio(j.desde)} a ${fmtFechaAnio(j.hasta)}, con ${medioPago}. Las de meses que vienen ya están contadas en el resultado y en el saldo de esa cuenta.`);
      } else {
        // ── La confirmación de que el gasto entró ────────────────────────────────────
        //
        // Antes el formulario se vaciaba y nada más. Un formulario que se vacía se puede
        // leer de dos maneras —se guardó, o se perdió lo que escribí— y las dos veces que
        // pasa lo segundo nadie vuelve a confiar en la primera. Se dice qué se cargó, con
        // el importe y la cuenta, que es lo que uno quiere verificar de un vistazo.
        setOkMsg(`Cargado: ${descripcion.trim()} · ${fmtMoneda(Number(monto) || 0)} · ${LABEL_CAT[categoria] || categoria} · ${medioPago}`);
      }
      setCuotas(1);
      setDescripcion('');
      setEmpleadoAdelanto('');
      setPendiente(false); setProveedor(''); setVencimiento(''); setAliasPago(''); setMonto(0); setFecha(hoyISO()); setCategoria('gastos_generales'); setMedioPago(MEDIOS[0]); setMedioDestino('');
      setIdArticulo(''); setCantidad('');
      router.refresh();
    } catch (err: any) {
      setError(err.message || 'Error al guardar');
    } finally {
      setGuardando(false);
    }
  }

  function empezarEdicion(g: Gasto) {
    setEditId(g.id_gasto);
    setEditVals({ fecha: String(g.fecha).split(/[T ]/)[0], descripcion: g.descripcion, categoria: g.categoria, monto: Number(g.monto) || 0, medio_pago: g.medio_pago });
  }

  async function guardarEdicion() {
    if (!editId || !editVals) return;
    setGuardando(true);
    try {
      const res = await fetch('/api/gastos/editar', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id_gasto: editId, ...editVals }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || 'Error al guardar');
      setEditId(null); setEditVals(null);
      router.refresh();
    } catch (err: any) {
      setError(err.message || 'Error al guardar');
    } finally {
      setGuardando(false);
    }
  }

  // Borrar una cuota pregunta primero si se va la compra entera. Sin esto, una compra de 12
  // cuotas cargada por error hay que borrarla de a una, y basta olvidarse de la última para
  // dejar un gasto suelto en un mes futuro que después nadie entiende de dónde salió.
  async function borrar(id: string) {
    const g = gastos.find((x) => String(x.id_gasto) === String(id));
    const total = Number(g?.cuota_total) || 0;
    let grupo = false;
    if (total > 1) {
      const nro = Number(g?.cuota_nro) || 0;
      grupo = confirm(
        `Esta es la cuota ${nro} de ${total} de "${g?.descripcion || ''}".\n\n` +
        `OK = borrar la COMPRA COMPLETA (las ${total} cuotas).\n` +
        `Cancelar = volver sin borrar nada.`,
      );
      if (!grupo) return;
    } else if (!confirm('¿Eliminar este gasto?')) return;
    setBorrando(id);
    try {
      await fetch('/api/gastos/borrar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id_gasto: id, ...(grupo ? { grupo: true } : {}) }) });
      router.refresh();
    } catch {} finally { setBorrando(null); }
  }

  async function exportar() {
    setExportando(true); setMsgExport(null);
    try {
      const res = await fetch('/api/gastos/exportar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ anio, mes }) });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || 'Error al exportar');
      const bytes = Uint8Array.from(atob(j.file), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes]));
      const a = document.createElement('a'); a.href = url; a.download = j.filename; a.click(); URL.revokeObjectURL(url);
    } catch (err: any) {
      setMsgExport('Error: ' + (err.message || 'no se pudo exportar'));
    } finally {
      setExportando(false);
    }
  }

  // Lo que se consumió con la tarjeta el mes pasado: la referencia de cuánto debería
  // rondar el débito de este mes. La app no lee el resumen del banco, así que no puede
  // afirmar el monto — solo decir "buscá algo parecido a esto".
  const consumoTarjetaMesPasado = (() => {
    let m = mes - 1, a = anio;
    if (m === 0) { m = 12; a--; }
    const pref = `${a}-${String(m).padStart(2, '0')}`;
    return gastos
      .filter((g) => String(g.medio_pago) === 'VISA' && g.categoria !== 'movimiento_interno'
        && String(g.fecha || '').startsWith(pref))
      .reduce((acc, g) => acc + (Number(g.monto) || 0), 0);
  })();

  const MESES_NOMBRE = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];

  return (
    <div>

      {/* ══ Alta de gasto ══ */}
      <form onSubmit={agregar} className="card" style={{ marginBottom: '14px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: '8px' }}>
          <p className="card-title" style={{ margin: 0 }}>Nuevo gasto</p>
          {/* ── Pagar el resumen de la tarjeta ──────────────────────────────────────────
              Pagar la VISA no es un gasto: los consumos YA se cargaron uno por uno cuando
              se hicieron. Lo que pasa al pagar el resumen es que la plata se mueve de una
              cuenta a la tarjeta, y por eso va como movimiento interno — cargarlo como
              gasto contaría el mes entero de consumos por segunda vez.
              El botón existe porque esa distinción es exactamente la que uno no se acuerda
              una vez por mes, y equivocarse duplica el resultado del mes. */}
          <button type="button" onClick={prepararPagoTarjeta}
            style={{ fontSize: '11.5px', padding: '4px 11px', background: 'white', border: '1px solid #e5e7eb', borderRadius: '5px', cursor: 'pointer', color: '#374151', fontWeight: 600 }}>
            💳 Pago de tarjeta
          </button>
        </div>

        {/* ── Escribirlo en vez de completarlo ──────────────────────────────────────────
            Todo lo que el formulario pide ya está en la frase con que uno se lo contaría a
            otra persona. Lo que costaba no era saberlo: era traducirlo a seis campos. Esto
            hace la traducción y DEJA EL FORMULARIO LLENO — no guarda. Lo que toca plata se
            propone y alguien lo acepta, igual que en la bandeja de cobranzas. */}
        <div style={{ marginBottom: '12px', background: '#f5f8ff', border: '1px solid #bfdbfe', borderRadius: '7px', padding: '9px 11px' }}>
          <div style={{ display: 'flex', gap: '7px', flexWrap: 'wrap', alignItems: 'center' }}>
            <input value={textoGasto} onChange={(e) => setTextoGasto(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); interpretar(); } }}
              placeholder="Escribilo como se lo contarías a alguien: “Marcos pagó 50.000 de nafta”"
              style={{ flex: '1 1 280px', fontSize: '12.5px', padding: '6px 9px', border: '1px solid #dbe4fb', borderRadius: '5px' }} />
            <button type="button" onClick={interpretar} disabled={interpretando || textoGasto.trim().length < 4}
              style={{ fontSize: '12px', padding: '6px 14px', background: '#1e40af', color: 'white', border: 'none', borderRadius: '5px', cursor: 'pointer', fontWeight: 700 }}>
              {interpretando ? 'Leyendo…' : 'Completar'}
            </button>
          </div>
          {/* Lo que se cargó solo. Reemplaza al paso de confirmar: el control no se saca,
              se mueve después del hecho, que es donde todavía sirve y no estorba. */}
          {cargado && (
            <div style={{ marginTop: '8px', background: 'white', border: '1px solid #bbf7d0', borderRadius: '6px', padding: '9px 11px' }}>
              <p style={{ margin: '0 0 5px', fontSize: '12px', fontWeight: 700, color: '#166534' }}>✓ Cargado</p>
              <p style={{ margin: '0 0 7px', fontSize: '12.5px', color: '#111' }}>
                <strong>{cargado.descripcion}</strong> · {fmtMoneda(Number(cargado.monto))} · {CATEGORIAS_GASTO.find(c => c.value === cargado.categoria)?.label || cargado.categoria} · {cargado.medio_pago} · {fmtFecha(cargado.fecha)}
              </p>
              <p style={{ margin: '0 0 7px', fontSize: '11px', color: '#6b7280', lineHeight: 1.5 }}>{cargado.razon}</p>
              <div style={{ display: 'flex', gap: '7px', flexWrap: 'wrap' }}>
                <button type="button" onClick={() => { const g = gastos.find(x => String(x.id_gasto) === String(cargado.id_gasto)); if (g) empezarEdicion(g); setCargado(null); }}
                  disabled={!cargado.id_gasto}
                  style={{ fontSize: '11.5px', padding: '4px 11px', background: 'white', border: '1px solid #e5e7eb', borderRadius: '5px', cursor: 'pointer' }}>
                  Editar
                </button>
                <button type="button" onClick={() => setCargado(null)}
                  style={{ fontSize: '11.5px', padding: '4px 11px', background: 'none', border: 'none', color: '#6b7280', cursor: 'pointer' }}>
                  Listo
                </button>
              </div>
            </div>
          )}

          {leido && (
            <div style={{ marginTop: '8px', fontSize: '11.5px', color: '#1e3a8a', lineHeight: 1.55 }}>
              <strong>Entendí:</strong> {leido.razon}
              {leido.asumidos.length > 0 && (
                <div style={{ marginTop: '4px', color: '#92400e', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '5px', padding: '5px 8px' }}>
                  Esto <strong>no estaba en el texto</strong> y quedó sin resolver: {leido.asumidos.join(', ')}. Completalo abajo antes de guardar.
                </div>
              )}
              <div style={{ marginTop: '4px', color: '#6b7280' }}>
                Quedó cargado abajo. Revisá y guardá como siempre — todavía no se guardó nada.
              </div>
            </div>
          )}
        </div>

        {error && <div className="alert-box error" style={{ marginBottom: '10px' }}>{error}</div>}
        {okMsg && (
          <div style={{ marginBottom: '10px', fontSize: '13.5px', fontWeight: 600, color: '#065f46', background: '#ecfdf5', border: '2px solid #6ee7b7', borderRadius: '8px', padding: '11px 13px', display: 'flex', gap: '9px', alignItems: 'flex-start' }}>
            <span style={{ fontSize: '16px', lineHeight: 1 }}>✓</span><span>{okMsg}</span>
            <button onClick={() => setOkMsg(null)} style={{ marginLeft: 'auto', background: 'none', border: 'none', color: '#059669', cursor: 'pointer', fontSize: '13px' }}>×</button>
          </div>
        )}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '12px', marginBottom: '12px' }}>
          <div>
            <label>Fecha</label>
            <input type="date" value={fecha} onChange={(e) => setFecha(e.target.value)} disabled={guardando} />
          </div>
          <div style={{ gridColumn: 'span 2' }}>
            <label>Descripción</label>
            <input type="text" value={descripcion}
              onChange={(e) => setDescripcion(e.target.value)}
              onBlur={(e) => sugerirCategoria(e.target.value)}
              placeholder="Ej: Compra de cubos Oasis" disabled={guardando} />
          </div>
          <div>
            <label>Categoría</label>
            <select value={categoria}
              onChange={(e) => { setCategoria(e.target.value as CategoriaGasto); setCatTocada(true); setCatAuto(null); }}
              disabled={guardando}
              style={catAuto ? { borderColor: '#bfdbfe', background: '#f5f8ff' } : undefined}>
              {CATEGORIAS_GASTO.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
            </select>
            {/* Decir que la puso la app, y de dónde la sacó. Una categoría que cambia sola
                sin avisar se lee como un error de la pantalla; dicha, es una ayuda que se
                puede aceptar o corregir. */}
            {catBuscando && <p style={{ margin: '3px 0 0', fontSize: '10.5px', color: '#9ca3af' }}>buscando la categoría…</p>}
            {!catBuscando && catAuto && (
              <p style={{ margin: '3px 0 0', fontSize: '10.5px', color: '#1d4ed8' }}>
                {catAuto === 'historial' ? 'puesta sola · así la cargaste antes' : 'puesta sola'} — cambiala si no va
              </p>
            )}
          </div>
          <div>
            <label>Monto</label>
            <NumberInput value={monto} onChange={setMonto} min={aceptaNegativo ? undefined : 0} disabled={guardando} placeholder="0" />
            {aceptaNegativo && (
              <p style={{ margin: '3px 0 0', fontSize: '10.5px', color: '#6b7280' }}>
                {categoria === 'otros_ingresos'
                  ? <>Un ingreso (rendimiento del FCI, intereses) va en <strong>negativo</strong>: resta costo y sube el resultado.</>
                  : <>¿Te devolvieron plata de un gasto? Cargá el monto en <strong>negativo</strong>, con esta misma
                    categoría: se descuenta de acá y vuelve a la cuenta.</>}
              </p>
            )}
          </div>
          <div>
            <label>{esMovimiento ? 'Sale de' : 'Medio de pago'}</label>
            <select value={medioPago} onChange={(e) => setMedioPago(e.target.value)} disabled={guardando}>
              {MEDIOS.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </div>
          {esAdelanto && (
            <div>
              <label style={{ color: empleadoAdelanto ? undefined : '#dc2626' }}>¿A quién?</label>
              <select value={empleadoAdelanto} onChange={(e) => setEmpleadoAdelanto(e.target.value)} disabled={guardando}
                style={{ borderColor: empleadoAdelanto ? undefined : '#dc2626' }}>
                <option value="">Elegí el empleado…</option>
                {empleados.map((e) => <option key={e.workno} value={e.workno}>{e.nombre}</option>)}
              </select>
            </div>
          )}
          {esMovimiento && (
            <div>
              <label style={{ color: medioDestino ? undefined : '#dc2626' }}>Entra a</label>
              <select value={medioDestino} onChange={(e) => setMedioDestino(e.target.value)} disabled={guardando}
                style={{ borderColor: medioDestino ? undefined : '#dc2626' }}>
                <option value="">Elegí la cuenta…</option>
                {MEDIOS.filter((m) => m !== medioPago).map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
            </div>
          )}
        </div>

        {/* ── Compra en cuotas ──────────────────────────────────────────────────────────
            Una compra en cuotas son N gastos, uno por mes, cada uno con su fecha y con este
            mismo medio de pago. Se escriben las N filas al confirmar, así la compra entera
            queda a la vista y cada mes —incluidos los que todavía no llegaron— ya tiene su
            cuota contada en el resultado y en el saldo de la cuenta.

            El plan se muestra ANTES de confirmar, con la misma función que usa el servidor
            para guardarlo: lo que se ve es lo que queda. */}
        {!esMovimiento && !esAdelanto && (
          <div style={{ marginBottom: '12px' }}>
            <div style={{ display: 'flex', alignItems: 'flex-end', gap: '10px', flexWrap: 'wrap' }}>
              <div>
                <label>¿En cuántas cuotas?</label>
                {/* Al pasar a cuotas se apaga "todavía no lo pagué": son dos formas de decir
                    lo mismo encima de la misma compra, y dejarlo prendido mandaría el total
                    como deuda Y repartido en cuotas. */}
                <select value={cuotas} onChange={(e) => { const n = Number(e.target.value); setCuotas(n); if (n > 1) { setPendiente(false); setVencimiento(''); setAliasPago(''); } }} disabled={guardando}
                  style={{ fontWeight: cuotas > 1 ? 700 : 400, borderColor: cuotas > 1 ? '#2563eb' : undefined, color: cuotas > 1 ? '#1e40af' : undefined }}>
                  <option value={1}>Un solo pago</option>
                  {[2, 3, 4, 6, 9, 10, 12, 18, 24].filter((n) => n <= MAX_CUOTAS).map((n) => (
                    <option key={n} value={n}>{n} cuotas</option>
                  ))}
                </select>
              </div>
              {cuotas > 1 && (
                <p style={{ margin: '0 0 7px', fontSize: '11px', color: '#6b7280', maxWidth: '420px', lineHeight: 1.45 }}>
                  El monto de arriba es el <strong>precio total de la compra</strong>, no el de la cuota.
                  Se reparte solo, y cada cuota sale con <strong>{medioPago}</strong>.
                </p>
              )}
            </div>

            {cuotas > 1 && sinCuotas && (
              <p style={{ margin: '8px 0 0', fontSize: '11.5px', color: '#991b1b', background: '#fef2f2', border: '1px solid #fecaca', borderRadius: '6px', padding: '8px 10px' }}>
                {sinCuotas}
              </p>
            )}

            {planCuotas.length > 1 && (
              <div style={{ marginTop: '8px', background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '8px', padding: '10px 12px' }}>
                <p style={{ margin: '0 0 7px', fontSize: '12px', fontWeight: 700, color: '#1e40af' }}>
                  Así va a quedar cargado · {planCuotas.length} cuotas con {medioPago}
                </p>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px 14px', fontSize: '11.5px', color: '#1e3a8a' }}>
                  {planCuotas.map((c) => (
                    <span key={c.nro} style={{ whiteSpace: 'nowrap' }}>
                      <strong>{fmtMesAnio(c.fecha)}</strong> {fmtMoneda(c.monto)}
                    </span>
                  ))}
                </div>
                {/* La suma, siempre a la vista. Es el único control que importa acá: si la
                    suma de las cuotas no da el precio de la compra, hay un error. */}
                <p style={{ margin: '7px 0 0', paddingTop: '6px', borderTop: '1px solid #bfdbfe', fontSize: '11.5px', color: '#1e3a8a' }}>
                  Suman <strong>{fmtMoneda(planCuotas.reduce((a, c) => a + c.monto, 0))}</strong>
                  {' '}· primera el {fmtFechaAnio(planCuotas[0].fecha)}, última el {fmtFechaAnio(planCuotas[planCuotas.length - 1].fecha)}
                </p>
                {categoria === 'insumos' && (
                  <p style={{ margin: '6px 0 0', fontSize: '11px', color: '#1e40af' }}>
                    La mercadería entra al stock <strong>una sola vez</strong>, con la primera cuota y con el
                    precio total de la compra — las otras cuotas son solo el pago.
                  </p>
                )}
              </div>
            )}
          </div>
        )}

        {/* Compra a crédito. No se ofrece para movimientos entre cuentas ni adelantos: esos,
            por definición, son plata que ya se movió. Ni junto con cuotas: el total quedaría
            contado dos veces, una como deuda y otra repartido en las cuotas. */}
        {!esMovimiento && !esAdelanto && cuotas === 1 && (
          <div style={{ marginBottom: '12px' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: '#374151', cursor: 'pointer', fontWeight: 600 }}>
              <input type="checkbox" checked={pendiente} onChange={(e) => setPendiente(e.target.checked)} disabled={guardando} />
              Todavía no lo pagué (queda como deuda a un proveedor)
            </label>
            {pendiente && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(160px,1fr))', gap: '8px', marginTop: '8px' }}>
                <div>
                  <label style={{ color: proveedor.trim() ? undefined : '#dc2626' }}>Proveedor</label>
                  <input type="text" value={proveedor} onChange={(e) => setProveedor(e.target.value)} disabled={guardando}
                    placeholder="A quién se le debe" style={{ borderColor: proveedor.trim() ? undefined : '#dc2626' }} />
                </div>
                <div>
                  <label>Vence el</label>
                  <input type="date" value={vencimiento} onChange={(e) => setVencimiento(e.target.value)} disabled={guardando} />
                </div>
                {/* A dónde transferir. Opcional a propósito: no toda compra se paga por
                    transferencia, y obligarlo haría que se escriba cualquier cosa con tal de
                    poder guardar. Cuando está, es justo el dato que falta para pagar sin
                    tener que preguntar — que es el motivo por el que alguien manda una
                    solicitud de pago por mail. */}
                <div>
                  <label>Alias o CBU para pagar <span style={{ color: '#9ca3af', fontWeight: 400 }}>(opcional)</span></label>
                  <input type="text" value={aliasPago} onChange={(e) => setAliasPago(e.target.value)} disabled={guardando}
                    placeholder="ej: orenmas.sa.arg" />
                  {aliasSugerido && !aliasPago.trim() && (
                    <button type="button" onClick={() => setAliasPago(aliasSugerido)} disabled={guardando}
                      style={{ marginTop: '4px', fontSize: '11px', background: 'none', border: 'none', padding: 0, color: '#2563eb', cursor: 'pointer', fontWeight: 700, textDecoration: 'underline' }}>
                      Usar el de la última vez: {aliasSugerido}
                    </button>
                  )}
                </div>
              </div>
            )}
            {pendiente && (
              <p style={{ margin: '8px 0 0', fontSize: '11.5px', color: '#92400e', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '6px', padding: '8px 10px' }}>
                Queda en la lista de <strong>pagos pendientes</strong>, que sale por mail todas las mañanas.
                Esta compra NO va a contar como gasto hasta que la marques pagada en <strong>Deuda a proveedores</strong>.
                Mientras tanto figura como deuda, y el medio de pago que elegiste arriba se va a poder cambiar al pagarla
                —que es cuando se sabe de dónde salió la plata—.
              </p>
            )}
          </div>
        )}

        {esAdelanto && (
          <p style={{ margin: '0 0 12px', fontSize: '11.5px', color: '#92400e', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '6px', padding: '8px 10px' }}>
            El adelanto queda registrado como gasto —la plata salió— y además se descuenta solo del sueldo de esa
            persona en Control de personal, en el mes de la fecha que pongas arriba. A fin de mes vas a ver cuánto
            le queda por cobrar.
          </p>
        )}

        {esMovimiento && (
          <p style={{ margin: '0 0 12px', fontSize: '11.5px', color: '#6b7280', background: '#f9fafb', border: '1px solid #e5e7eb', borderRadius: '6px', padding: '8px 10px' }}>
            Esto no es un gasto: es plata que cambia de cuenta —por ejemplo pagar el resumen de la tarjeta desde el banco—
            y por eso no entra al resultado del mes. El gasto ya quedó registrado cuando se hizo el consumo.
          </p>
        )}

        {categoria === 'insumos' && (
          <div style={{ background: '#f9fafb', border: '1px solid #e5e7eb', borderRadius: '8px', padding: '12px', marginBottom: '12px' }}>
            <p style={{ margin: '0 0 8px', fontSize: '11px', fontWeight: 700, color: '#6b7280', textTransform: 'uppercase' }}>
              Detalle del insumo — obligatorio
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '12px' }}>
              <div>
                <label>Artículo</label>
                <select value={idArticulo} onChange={(e) => setIdArticulo(e.target.value)} disabled={guardando}>
                  <option value="">— sin especificar —</option>
                  {categoriasArticulo.map((cat) => (
                    <optgroup key={cat} label={cat}>
                      {articulos.filter((a) => a.categoria === cat).map((a) => (
                        <option key={a.id_articulo} value={a.id_articulo}>{a.articulo}</option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </div>
              <div>
                {/* La unidad del artículo, a la vista: sin esto no se sabe si van 50 bolsas,
                    50 kilos o 50 planchas, y el stock termina en otra unidad que el consumo. */}
                <label>
                  Cantidad comprada
                  {unidadArticulo && <span style={{ color: '#2563eb', fontWeight: 700 }}> · en {unidadArticulo}</span>}
                </label>
                <input type="number" value={cantidad} onChange={(e) => setCantidad(e.target.value)} min={0} step={0.001} disabled={guardando}
                  placeholder={unidadArticulo ? `Ej: 50 ${unidadArticulo}` : 'Eleg\u00ed primero el art\u00edculo'} />
                {idArticulo && (
                  <a href="/admin/articulos" style={{ fontSize: '10.5px', color: '#2563eb' }}>
                    cambiar la unidad del artículo →
                  </a>
                )}
              </div>
              <div>
                <label style={{ color: '#9ca3af' }}>Precio unitario (calculado)</label>
                <p style={{ margin: 0, padding: '7px 0', fontSize: '14px', fontWeight: 700, color: precioUnitarioCalc !== null ? '#111827' : '#d1d5db' }}>
                  {precioUnitarioCalc !== null ? fmtMoneda(precioUnitarioCalc) : '—'}
                </p>
              </div>
            </div>
            <p style={{ margin: '8px 0 0', fontSize: '11px', color: '#9ca3af' }}>
              Un insumo sin artículo entra al gasto pero no al stock, y el consumo del mes (había + compró − quedó) queda mal sin que nada avise.
              Si el artículo no está en la lista, creálo en <strong>Admin → Artículos de stock</strong>.
            </p>
          </div>
        )}

        <button type="submit" className="btn" disabled={guardando}>{guardando ? 'Guardando…' : '+ Agregar gasto'}</button>
      </form>

      {/* Cargar varios y la deuda a proveedores, que arma la página. Van DEBAJO del
          formulario: lo que se usa todos los días va primero y lo ocasional después. */}
      {children}

      {/* ══ Resumen por categoría, pensado para sacarle una captura ══
          Sin medio de pago, sin detalle, sin botones adentro del recuadro: lo que se
          recorta y se pega en un mail tiene que ser solo conceptos y montos. */}
      <div className="card" style={{ marginBottom: '14px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: '8px' }}>
          <p className="card-title" style={{ margin: 0 }}>Resumen por categoría</p>
          <button type="button" onClick={() => setVerResumen((v) => !v)}
            style={{ background: 'none', border: '1px solid #e5e7eb', borderRadius: '5px', padding: '3px 10px', fontSize: '11px', cursor: 'pointer', color: '#6b7280' }}>
            {verResumen ? 'Ocultar' : 'Ver para copiar'}
          </button>
        </div>
        {verResumen && (
          resumenCategorias.filas.length === 0 ? (
            <p style={{ margin: '10px 0 0', fontSize: '13px', color: '#9ca3af' }}>No hay gastos cargados en este mes.</p>
          ) : (
            <>
              <div style={{ marginTop: '10px', background: 'white', border: '1px solid #e5e7eb', borderRadius: '8px', padding: '16px 18px', maxWidth: '460px' }}>
                <p style={{ margin: '0 0 2px', fontSize: '16px', fontWeight: 800, color: '#111827' }}>
                  Gastos de {MESES_NOMBRE[mes - 1]} {anio}
                </p>
                <p style={{ margin: '0 0 12px', fontSize: '11.5px', color: '#9ca3af' }}>Xavia</p>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '14px' }}>
                  <tbody>
                    {resumenCategorias.filas.map((f) => (
                      <Fragment key={f.cat}>
                        <tr style={{ borderBottom: f.grandes.length ? 'none' : '1px solid #f3f4f6' }}>
                          <td style={{ padding: '6px 0', color: '#374151' }}>{f.label}</td>
                          <td style={{ padding: '6px 0', textAlign: 'right', fontWeight: 600, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                            {fmtMoneda(f.monto)}
                          </td>
                        </tr>
                        {/* Los gastos grandes de la categoría, indentados: se leen como
                            detalle de la línea de arriba, no como categorías nuevas. */}
                        {f.grandes.map((g, i) => (
                          <tr key={g.id} style={{ borderBottom: i === f.grandes.length - 1 ? '1px solid #f3f4f6' : 'none' }}>
                            <td style={{ padding: '1px 0 1px 16px', fontSize: '12px', color: '#9ca3af' }}>
                              {fmtDiaMes(g.fecha)} · {g.descripcion || 'sin detalle'}
                            </td>
                            <td style={{ padding: '1px 0', textAlign: 'right', fontSize: '12px', color: '#9ca3af', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                              {fmtMoneda(g.monto)}
                            </td>
                          </tr>
                        ))}
                      </Fragment>
                    ))}
                    <tr>
                      <td style={{ padding: '10px 0 0', fontWeight: 800, fontSize: '15px' }}>Total</td>
                      <td style={{ padding: '10px 0 0', textAlign: 'right', fontWeight: 800, fontSize: '15px', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                        {fmtMoneda(resumenCategorias.total)}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <p style={{ margin: '7px 0 0', fontSize: '10.5px', color: '#9ca3af', lineHeight: 1.5 }}>
                Recortá el recuadro blanco y pegalo en el mail. Abajo de cada categoría van los
                gastos de más de {fmtMoneda(UMBRAL_DETALLE)}. No incluye los movimientos entre
                medios de pago: no son gasto, es plata que pasa de una cuenta a otra.
              </p>
            </>
          )
        )}
      </div>

      {/* ══ Vista: el mes para cerrar, o todo para buscar ══ */}
      <div style={{ display: 'flex', gap: '6px', marginBottom: '10px', flexWrap: 'wrap' }}>
        {([['mes', 'Por mes y categoría'], ['todos', 'Todos los gastos']] as const).map(([k, label]) => (
          <button key={k} type="button" onClick={() => setVista(k)}
            style={{
              fontSize: '12.5px', padding: '6px 12px', borderRadius: '6px', cursor: 'pointer', fontWeight: vista === k ? 700 : 400,
              border: '1px solid ' + (vista === k ? '#111827' : '#e5e7eb'),
              background: vista === k ? '#111827' : '#fff', color: vista === k ? '#fff' : '#374151',
            }}>{label}</button>
        ))}
      </div>

      {/* ══ Selector de mes + export ══ */}
      <div style={{ display: vista === 'mes' ? 'flex' : 'none', gap: '12px', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap' }}>
        <select value={anio} onChange={(e) => setAnio(Number(e.target.value))} style={{ width: '90px' }}>
          {[2024, 2025, 2026, 2027].map((y) => <option key={y}>{y}</option>)}
        </select>
        <select value={mes} onChange={(e) => setMes(Number(e.target.value))} style={{ width: '130px' }}>
          {MESES.map((m, i) => <option key={i + 1} value={i + 1}>{m}</option>)}
        </select>
        <button onClick={exportar} className="btn secondary" disabled={exportando || !delMes.length} style={{ fontSize: '12px' }}>
          {exportando ? 'Exportando…' : '⬇ Exportar mes (Excel)'}
        </button>
        {msgExport && <span style={{ fontSize: '12px', color: '#dc2626' }}>{msgExport}</span>}
      </div>

      {/* ══ Totales del mes ══ */}
      {vista === 'mes' && delMes.length > 0 && (
        <div className="card" style={{ marginBottom: '14px' }}>
          <p style={{ margin: '0 0 10px', fontSize: '11px', fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
            Totales — {MESES[mes - 1]} {anio}
          </p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '10px' }}>
            {totalesPorMedio.map(([medio, total]) => (
              <div key={medio} style={{ background: '#f9fafb', borderRadius: '7px', padding: '10px 12px' }}>
                <p style={{ margin: '0 0 2px', fontSize: '10px', color: '#6b7280', textTransform: 'uppercase' }}>{medio}</p>
                <p style={{ margin: 0, fontSize: '17px', fontWeight: 700 }}>{fmtMoneda(total)}</p>
              </div>
            ))}
            <div style={{ background: '#111827', borderRadius: '7px', padding: '10px 12px' }}>
              <p style={{ margin: '0 0 2px', fontSize: '10px', color: '#d1d5db', textTransform: 'uppercase' }}>Total general</p>
              <p style={{ margin: 0, fontSize: '17px', fontWeight: 800, color: 'white' }}>{fmtMoneda(totalGeneral)}</p>
            </div>
          </div>
        </div>
      )}

      {/* ══ Listado por categoría ══ */}
      {/* ══ TODOS LOS GASTOS ══ */}
      {vista === 'todos' && (
        <div className="card" style={{ marginBottom: '12px' }}>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center', marginBottom: '10px' }}>
            <input type="text" value={busqueda} onChange={(e) => { setBusqueda(e.target.value); setLimite(300); }}
              placeholder="Buscar por descripción, categoría, medio o monto"
              style={{ flex: 1, minWidth: '220px', fontSize: '12.5px', padding: '6px 9px', border: '1px solid #d1d5db', borderRadius: '6px' }} />
            <select value={filtroCat} onChange={(e) => { setFiltroCat(e.target.value); setLimite(300); }}
              style={{ fontSize: '12.5px', padding: '6px 8px', border: '1px solid #d1d5db', borderRadius: '6px' }}>
              <option value="">Todas las categorías</option>
              {CATEGORIAS_GASTO.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
            </select>
            <select value={filtroMedio} onChange={(e) => { setFiltroMedio(e.target.value); setLimite(300); }}
              style={{ fontSize: '12.5px', padding: '6px 8px', border: '1px solid #d1d5db', borderRadius: '6px' }}>
              <option value="">Todos los medios</option>
              {MEDIOS.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
            <select value={orden} onChange={(e) => { setOrden(e.target.value as 'fecha' | 'importe'); setLimite(300); }}
              title="Por importe los repetidos quedan pegados"
              style={{ fontSize: '12.5px', padding: '6px 8px', border: '1px solid #d1d5db', borderRadius: '6px' }}>
              <option value="fecha">Por fecha</option>
              <option value="importe">Por importe (buscar repetidos)</option>
            </select>
            <span style={{ fontSize: '12.5px', fontWeight: 700, whiteSpace: 'nowrap' }}>
              {todos.length} {todos.length === 1 ? 'gasto' : 'gastos'} · {fmtMoneda(totalTodos)}
            </span>
            {orden === 'importe' && repetidos.size > 0 && (
              <span style={{ fontSize: '11.5px', fontWeight: 700, color: '#b45309', whiteSpace: 'nowrap' }}>
                {repetidos.size} importe(s) aparecen mas de una vez
              </span>
            )}
          </div>

          {todos.length === 0 ? (
            <p style={{ margin: 0, fontSize: '13px', color: '#9ca3af' }}>No hay gastos que coincidan.</p>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ fontSize: '12px', width: '100%', minWidth: '680px' }}>
                <thead>
                  <tr>
                    <th style={{ textAlign: 'left', width: '70px' }}>Fecha</th>
                    <th style={{ textAlign: 'left' }}>Descripción</th>
                    <th style={{ textAlign: 'left', width: '150px' }}>Categoría</th>
                    <th style={{ textAlign: 'left', width: '120px' }}>Medio de pago</th>
                    <th style={{ textAlign: 'right', width: '110px' }}>Monto</th>
                    <th style={{ width: '70px' }}></th>
                  </tr>
                </thead>
                <tbody>
                  {todos.slice(0, limite).map((g) => {
                    const editando = editId === g.id_gasto;
                    if (editando && editVals) {
                      return (
                        <tr key={g.id_gasto} style={{ background: '#fefce8' }}>
                          <td style={{ padding: '2px 4px' }}><input type="date" value={editVals.fecha} onChange={(e) => setEditVals({ ...editVals, fecha: e.target.value })} style={{ fontSize: '11px', padding: '3px' }} /></td>
                          <td style={{ padding: '2px 4px' }}><input type="text" value={editVals.descripcion} onChange={(e) => setEditVals({ ...editVals, descripcion: e.target.value })} style={{ width: '100%', fontSize: '12px', padding: '3px 6px', border: '1px solid #e5e7eb', borderRadius: '4px' }} /></td>
                          {/* Acá SÍ se puede cambiar la categoría: media carga masiva cae en
                              "Gastos generales" y corregirla es el motivo principal para
                              entrar a esta lista. */}
                          <td style={{ padding: '2px 4px' }}>
                            <select value={editVals.categoria} onChange={(e) => setEditVals({ ...editVals, categoria: e.target.value as any })} style={{ fontSize: '11px', padding: '3px', width: '100%' }}>
                              {CATEGORIAS_GASTO.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
                            </select>
                          </td>
                          <td style={{ padding: '2px 4px' }}>
                            <select value={editVals.medio_pago} onChange={(e) => setEditVals({ ...editVals, medio_pago: e.target.value })} style={{ fontSize: '11px', padding: '3px' }}>
                              {MEDIOS.map((m) => <option key={m} value={m}>{m}</option>)}
                            </select>
                          </td>
                          <td style={{ padding: '2px 4px' }}>
                            <input type="number" value={editVals.monto} onChange={(e) => setEditVals({ ...editVals, monto: Number(e.target.value) || 0 })} style={{ width: '100%', textAlign: 'right', fontSize: '12px', padding: '3px 6px', border: '1px solid #e5e7eb', borderRadius: '4px' }} min={admiteMontoNegativo(editVals.categoria) ? undefined : 0} step={0.01} />
                          </td>
                          <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
                            <button onClick={guardarEdicion} disabled={guardando} style={{ background: '#059669', color: 'white', border: 'none', borderRadius: '4px', padding: '3px 7px', fontSize: '11px', cursor: 'pointer', marginRight: '3px' }}>✓</button>
                            <button onClick={() => { setEditId(null); setEditVals(null); }} style={{ background: 'none', border: 'none', color: '#6b7280', cursor: 'pointer', fontSize: '11px' }}>✕</button>
                          </td>
                        </tr>
                      );
                    }
                    return (
                      <tr key={g.id_gasto}>
                        <td style={{ whiteSpace: 'nowrap', color: '#6b7280' }}>{fmtFecha(g.fecha)}</td>
                        <td>
                          {g.descripcion || <span style={{ color: '#d1d5db' }}>sin detalle</span>}
                          {/* La descripción ya dice "(cuota 3/6)", pero el chip hace que se
                              lea de un barrido que esta fila es parte de una compra más
                              grande y que su monto no es el precio de nada. */}
                          {Number(g.cuota_total) > 1 && (
                            <span title={`Cuota ${g.cuota_nro} de ${g.cuota_total} de una compra en cuotas`}
                              style={{ marginLeft: '5px', fontSize: '10px', fontWeight: 700, color: '#1e40af', background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '4px', padding: '1px 5px', whiteSpace: 'nowrap' }}>
                              {g.cuota_nro}/{g.cuota_total}
                            </span>
                          )}
                        </td>
                        <td style={{ color: '#6b7280' }}>{LABEL_CAT[g.categoria] || g.categoria}</td>
                        <td style={{ color: '#6b7280' }}>
                          {g.medio_pago}{g.medio_pago_destino ? ` → ${g.medio_pago_destino}` : ''}
                          {!estaPagado(g) && <span style={{ color: '#b45309', fontWeight: 700 }}> · sin pagar</span>}
                        </td>
                        <td style={{ textAlign: 'right', fontWeight: 600 }}>{fmtMoneda(Number(g.monto) || 0)}</td>
                        <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
                          <button onClick={() => empezarEdicion(g)} title="Editar" style={{ background: 'none', border: 'none', color: '#2563eb', cursor: 'pointer', fontSize: '12px', marginRight: '4px' }}>✎</button>
                          <button onClick={() => borrar(g.id_gasto)} title="Eliminar" disabled={borrando === g.id_gasto} style={{ background: 'none', border: 'none', color: '#dc2626', cursor: 'pointer', fontSize: '13px' }}>×</button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {todos.length > limite && (
                <button type="button" onClick={() => setLimite((l) => l + 300)}
                  style={{ marginTop: '10px', fontSize: '12.5px', padding: '6px 12px', background: 'white', border: '1px solid #e5e7eb', borderRadius: '6px', cursor: 'pointer', fontWeight: 600 }}>
                  Ver 300 más ({todos.length - limite} sin mostrar)
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {vista === 'mes' && porCategoria.length === 0 ? (
        <div className="card" style={{ textAlign: 'center', padding: '30px', color: '#9ca3af' }}>Sin gastos cargados en {MESES[mes - 1]} {anio}.</div>
      ) : vista === 'mes' ? porCategoria.map(({ cat, items }) => {
        const subtotal = items.reduce((a, g) => a + (Number(g.monto) || 0), 0);
        return (
          <div key={cat} className="card" style={{ marginBottom: '12px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: '10px' }}>
              <p style={{ margin: 0, fontSize: '13px', fontWeight: 700 }}>{LABEL_CAT[cat] || cat}</p>
              <span style={{ fontSize: '13px', fontWeight: 700, color: '#059669' }}>{fmtMoneda(subtotal)}</span>
            </div>
            <table style={{ fontSize: '12px', width: '100%' }}>
              <thead>
                <tr>
                  <th style={{ textAlign: 'left', width: '60px' }}>Fecha</th>
                  <th style={{ textAlign: 'left' }}>Descripción</th>
                  <th style={{ textAlign: 'left', width: '120px' }}>Medio de pago</th>
                  <th style={{ textAlign: 'right', width: '110px' }}>Monto</th>
                  <th style={{ width: '70px' }}></th>
                </tr>
              </thead>
              <tbody>
                {items.map((g) => {
                  const editando = editId === g.id_gasto;
                  if (editando && editVals) {
                    return (
                      <tr key={g.id_gasto} style={{ background: '#fefce8' }}>
                        <td style={{ padding: '2px 4px' }}><input type="date" value={editVals.fecha} onChange={(e) => setEditVals({ ...editVals, fecha: e.target.value })} style={{ fontSize: '11px', padding: '3px' }} /></td>
                        <td style={{ padding: '2px 4px' }}><input type="text" value={editVals.descripcion} onChange={(e) => setEditVals({ ...editVals, descripcion: e.target.value })} style={{ width: '100%', fontSize: '12px', padding: '3px 6px', border: '1px solid #e5e7eb', borderRadius: '4px' }} /></td>
                        <td style={{ padding: '2px 4px' }}>
                          <select value={editVals.medio_pago} onChange={(e) => setEditVals({ ...editVals, medio_pago: e.target.value })} style={{ fontSize: '11px', padding: '3px' }}>
                            {MEDIOS.map((m) => <option key={m} value={m}>{m}</option>)}
                          </select>
                        </td>
                        <td style={{ padding: '2px 4px' }}>
                          <input type="number" value={editVals.monto} onChange={(e) => setEditVals({ ...editVals, monto: Number(e.target.value) || 0 })} style={{ width: '100%', textAlign: 'right', fontSize: '12px', padding: '3px 6px', border: '1px solid #e5e7eb', borderRadius: '4px' }} min={admiteMontoNegativo(editVals.categoria) ? undefined : 0} step={0.01} />
                        </td>
                        <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
                          <button onClick={guardarEdicion} disabled={guardando} style={{ background: '#059669', color: 'white', border: 'none', borderRadius: '4px', padding: '3px 7px', fontSize: '11px', cursor: 'pointer', marginRight: '3px' }}>✓</button>
                          <button onClick={() => { setEditId(null); setEditVals(null); }} style={{ background: 'none', border: 'none', color: '#6b7280', cursor: 'pointer', fontSize: '11px' }}>✕</button>
                        </td>
                      </tr>
                    );
                  }
                  return (
                    <tr key={g.id_gasto}>
                      <td>{fmtFecha(g.fecha)}</td>
                      <td>{g.descripcion}</td>
                      <td style={{ color: '#6b7280' }}>
                        {g.medio_pago}{g.medio_pago_destino ? ` → ${g.medio_pago_destino}` : ''}
                      </td>
                      <td style={{ textAlign: 'right', fontWeight: 600 }}>{fmtMoneda(Number(g.monto) || 0)}</td>
                      <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
                        <button onClick={() => empezarEdicion(g)} title="Editar" style={{ background: 'none', border: 'none', color: '#2563eb', cursor: 'pointer', fontSize: '12px', marginRight: '4px' }}>✎</button>
                        <button onClick={() => borrar(g.id_gasto)} title="Eliminar" disabled={borrando === g.id_gasto} style={{ background: 'none', border: 'none', color: '#dc2626', cursor: 'pointer', fontSize: '13px' }}>×</button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        );
      }) : null}
    </div>
  );
}
