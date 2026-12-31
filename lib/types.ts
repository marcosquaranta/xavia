// 'reparto' es mas chico que 'usuario', no una variante: ve UNA pantalla (/reparto) y
// nada mas. Lo usa el que entrega, desde el celular, para decir que dejo en cada cliente.
export type Rol = 'admin' | 'usuario' | 'reparto';
export type Fase = 'plantin' | 'fase_1' | 'fase_2';
export type EstadoLote = 'activo' | 'cosechado' | 'descartado' | 'borrado';
export type TipoMovimiento = 'siembra' | 'trasplante' | 'cosecha' | 'descarte' | 'division';
export type NivelAlerta = '' | 'verde' | 'amarillo' | 'rojo';
export type DestinoCosecha = 'planta' | 'paquete' | 'bandeja' | 'cajon';

export interface Usuario {
  email: string; password_hash: string; rol: Rol; nombre: string;
  activo: 'SI' | 'NO'; fecha_alta: string;
}
export interface UsuarioPublico { email: string; rol: Rol; nombre: string; }

export interface Lote {
  id_lote: string; variedad: string; fecha_siembra: string;
  plantines_iniciales: number; fase_actual: Fase; ubicacion_actual: string;
  tubos_ocupados_actual: number | ''; plantas_estimadas_actual: number | '';
  fecha_ult_movimiento: string; fecha_f1: string; fecha_f2: string; fecha_cosecha: string;
  dias_plantinera: number | ''; dias_f1: number | ''; dias_f2: number | ''; dias_total: number | '';
  unidades_cosechadas: number | ''; plantas_por_unidad_real: number | '';
  descarte_reportado: number | ''; peso_muestra_kg: number | '';
  peso_total_estimado_kg: number | ''; usuario_creador: string;
  foto_url: string; lote_origen: string; semilla_id: string;
  destino_cosecha: DestinoCosecha | ''; notas: string; estado: EstadoLote;
  cajones_armados: number | '';
  peso_muestra_paquete_gr: number | '';
}

export interface Movimiento {
  id_movimiento: number; id_lote: string; fecha: string;
  tipo: TipoMovimiento; fase_origen: Fase | ''; fase_destino: Fase | '';
  ubicacion_origen: string; ubicacion_destino: string;
  tubos_ocupados: number | ''; plantas_estimadas: number | '';
  unidades_cosechadas: number | ''; plantas_por_unidad_real: number | '';
  tubos_consumidos_bandejas: number | ''; bandejas_armadas: number | '';
  descarte_reportado: number | ''; descarte_calculado: number | '';
  desvio_porcentaje: number | ''; nivel_alerta: NivelAlerta;
  alerta_revisada: 'SI' | 'NO' | ''; alerta_comentario: string;
  cosechador: string; usuario: string; foto_url: string; notas: string;
}

export interface Variedad {
  variedad: string; fases_aplicables: string; dias_estimados_cosecha: number;
  unidad_venta: 'planta' | 'paquete'; plantas_por_unidad_esperado: number;
  imagen_url: string; activo: 'SI' | 'NO';
}

export interface Ubicacion {
  id_ubicacion: string; nave: number; tipo: 'plantinera' | 'mesada';
  nombre: string; sector_fase: Fase; variedad_asignada: 'lechuga' | 'rucula' | 'mixta' | 'albahaca';
  modulos: number; perfiles_por_modulo: number; orificios_por_perfil: number;
  capacidad_calculada: number; metros_cuadrados: number;
  orden_visual: number; activo: 'SI' | 'NO'; notas: string;
}

export interface Semilla {
  id_semilla: string; batch: string; variedad: string; proveedor: string;
  fecha_recepcion: string; cantidad_recibida: number; unidad: string;
  precio_total: number | ''; stock_estimado: string; activo: 'SI' | 'NO'; notas: string;
}

export interface ConfigItem { clave: string; valor: string | number; descripcion: string; }

export interface Cliente {
  id_cliente: string; nombre: string; tipo: string; contacto: string;
  telefono: string; direccion: string; notas: string;
  activo: 'SI' | 'NO'; fecha_alta: string;
}

export interface Articulo {
  id_articulo: string;
  categoria: string;
  articulo: string;
  unidad_medida: string;
  activo: string;
  formula_uso: string;   // clave de DriverKey (ver lib/usoTeorico.ts), vacío = sin fórmula configurada
  factor_uso: number | string;  // uso teórico = driver(formula_uso) × factor_uso
  // Con cuántos días de stock se avisa que hay que reponer. Vacío = el default de su
  // categoría (ver lib/alertasPanel.ts). Es el número que decide si una alerta sale o no, así
  // que tiene que poder cambiarse sin tocar código: lo que para un insumo con un proveedor a
  // la vuelta son 15 días, para algo importado son 60.
  dias_stock_seguridad?: number | string;
}

export interface StockMes {
  id_stock: string;
  id_articulo: string;
  categoria: string;
  articulo: string;
  unidad_medida: string;
  anio: number | string;
  mes: number | string;
  stock_inicial: number | string;
  compras: number | string;
  stock_final: number | string;
  uso_calculado: number | string;
  precio_unitario: number | string;  // precio de la última compra registrada de ese artículo, para valorizar stock final
  notas: string;
  usuario: string;
  fecha_carga: string;
}

// Las categorías son las líneas del EERR: cada una cae en costo variable, en costo fijo o
// afuera del resultado. Fletes y Energía + Agua son COSTO VARIABLE aunque se carguen como
// gasto y no pasen por Stocks — el cierre las toma de acá y NO de la planilla de stock, para
// no contarlas dos veces si además existiera un artículo de esa categoría.
export type CategoriaGasto =
  | 'insumos' | 'gastos_generales' | 'sueldos' | 'adelanto_sueldo' | 'mantenimiento'
  | 'inversion_equipamiento' | 'inversion_nave3' | 'abonos' | 'impuestos' | 'retenciones_sufridas'
  | 'alquiler' | 'staff' | 'fletes_combustible' | 'energia_agua' | 'cultivos_reventa'
  | 'otros_ingresos' | 'movimiento_interno';
export const CATEGORIAS_GASTO: { value: CategoriaGasto; label: string }[] = [
  { value: 'gastos_generales', label: 'Gastos generales' },
  { value: 'insumos', label: 'Insumos' },
  { value: 'fletes_combustible', label: 'Fletes y combustible' },
  { value: 'energia_agua', label: 'Energía y agua' },
  { value: 'cultivos_reventa', label: 'Cultivos de reventa' },
  { value: 'sueldos', label: 'Sueldos' },
  // Un adelanto no es un gasto nuevo del mes: es parte del sueldo, pagada antes. Se carga
  // como gasto igual —la plata salió de una caja y tiene que figurar— pero va con categoría
  // propia para poder descontarlo del sueldo a fin de mes y no contarlo dos veces.
  { value: 'adelanto_sueldo', label: 'Adelanto de sueldo' },
  { value: 'mantenimiento', label: 'Mantenimiento' },
  { value: 'alquiler', label: 'Alquiler' },
  { value: 'staff', label: 'Staff (contador, marketing, asesoramiento)' },
  { value: 'inversion_equipamiento', label: 'Inversión en equipamiento' },
  { value: 'inversion_nave3', label: 'Inversión 3ra Nave' },
  { value: 'abonos', label: 'Abonos' },
  { value: 'impuestos', label: 'Impuestos' },
  // La retención que un cliente descuenta de la factura y le paga a AFIP en nombre nuestro.
  // Se carga sola al registrar el cobro, con el medio de pago de la cuenta donde entró: así el
  // saldo de esa cuenta recibe el neto aunque en Xubio la factura figure cancelada entera.
  //
  // Categoría propia y no 'impuestos' porque es plata que se recupera —es un crédito fiscal,
  // no un impuesto pagado— y mezclarla con los impuestos reales esconde las dos cosas.
  { value: 'retenciones_sufridas', label: 'Retenciones sufridas (las descuenta el cliente)' },
  { value: 'otros_ingresos', label: 'Otros ingresos (FCI, intereses)' },
  { value: 'movimiento_interno', label: 'Movimiento entre medios de pago (no es gasto)' },
];

// 'VISA' registra el CONSUMO con tarjeta, con la fecha en que se consumió. El pago del
// resumen a fin de mes NO es un gasto nuevo: es plata que va del banco a la tarjeta, y va
// cargado con categoría 'movimiento_interno'. Si se cargara como gasto, cada compra con
// tarjeta contaría dos veces en el resultado del mes.
// 'Aporte socios' es financiamiento, no costo: entra al flujo de fondos, nunca al resultado.
//
// ── Montos negativos ────────────────────────────────────────────────────
//
// Un negativo es plata que VUELVE: una devolución, un pago de más que el proveedor
// reintegra, una compra que se anuló. Eso no es un ingreso nuevo —no vendimos nada—,
// es el gasto que se deshace, y por eso tiene que ir contra la MISMA categoría del gasto
// original. Si una devolución de mercadería fuera a "otros ingresos", mercadería quedaría
// inflada para siempre y el costo por kilo mentiría, aunque el total del mes cerrara.
//
// Marcos, 15-dic-2026: "dejame poner devoluciones de gastos o gastos negativos".
//
// La máquina ya lo soporta sin tocar nada: en el saldo de la cuenta un gasto negativo es
// plata que entra, y en el EERR resta de su línea. Lo único que faltaba era permitirlo.
//
// Se permite en todas menos dos, donde el signo no significa "al revés" sino otra cosa:
//   · adelanto_sueldo: un adelanto negativo le SUMARÍA al sueldo de fin de mes en vez de
//     descontarle. Si hay que devolver un adelanto, se corrige el adelanto original.
//   · movimiento_interno: ya tiene las dos puntas (sale de / entra a). Para invertirlo se
//     dan vuelta las cuentas, no el signo; en negativo quedarían los dos saldos al revés.
export const CATEGORIAS_SIN_NEGATIVO = ['adelanto_sueldo', 'movimiento_interno'];
export function admiteMontoNegativo(categoria: string): boolean {
  return !CATEGORIAS_SIN_NEGATIVO.includes(String(categoria || ''));
}

export type MedioPagoGasto = 'Brubank' | 'Macro' | 'VISA' | 'Caja MQ' | 'Caja FL' | 'Caja Marce' | 'Caja JP' | 'Aporte socios';
export const MEDIOS_PAGO: MedioPagoGasto[] = ['Brubank', 'Macro', 'VISA', 'Caja MQ', 'Caja FL', 'Caja Marce', 'Caja JP', 'Aporte socios'];
export interface Gasto {
  id_gasto: string;
  fecha: string;
  descripcion: string;
  categoria: CategoriaGasto;
  monto: number | string;
  medio_pago: MedioPagoGasto | string;   // de dónde sale la plata
  // Solo para categoria 'movimiento_interno': a dónde entra. Un movimiento entre cuentas
  // tiene dos puntas —sale de Macro, entra a VISA— y con una sola no se puede reconstruir
  // ningún saldo: la plata desaparecería de un lado sin aparecer del otro.
  medio_pago_destino: MedioPagoGasto | string;
  // Solo para categoria 'adelanto_sueldo': a qué empleado se le adelantó (su workno). Es lo
  // que permite descontarlo del sueldo de esa persona a fin de mes; sin esto el adelanto
  // sería un gasto suelto que nadie ata a nadie.
  empleado: string;
  // Compra a crédito: mientras `estado_pago` sea 'pendiente', la plata todavía no salió.
  // Vacío = pagado, que es como se cargó siempre y lo que hay en las filas viejas.
  estado_pago: string;
  proveedor: string;
  vencimiento: string;
  // A qué alias/CBU hay que transferirle para pagarla. Opcional: no toda compra pendiente
  // se paga por transferencia, y obligarlo haría que se cargue cualquier cosa con tal de
  // guardar. Cuando está, es el dato que falta para poder pagar sin preguntarle a nadie —
  // que es el motivo por el que alguien manda una solicitud de pago por mail.
  alias_pago: string;
  // Cuándo salió la plata. Distinta de `fecha`, que es cuándo se compró: el resultado del
  // mes usa la de compra y los saldos de caja usan esta. Vacío en las filas viejas, que se
  // cargaban recién al pagarse — para ellas vale `fecha`.
  fecha_pago: string;
  usuario: string;
  fecha_carga: string;
  aplicado_stock: 'SI' | 'NO' | '';  // 'SI' = ya confirmado (o descartado) como compra de Stocks, no debe volver a sugerirse
  id_articulo: string;   // artículo vinculado directo (si se cargó como insumo detallado) — vacío si no aplica
  cantidad: number | string;  // cantidad física comprada — junto con monto define el precio unitario (monto/cantidad)
  // ── Compra en cuotas (ver lib/gastoCuotas.ts) ─────────────────────────────────────────
  // Una compra en cuotas son N filas, una por mes. Las tres columnas dicen de qué compra es
  // cada fila y qué lugar ocupa, para poder verlas, corregirlas o borrarlas como un conjunto
  // en vez de como N gastos sueltos que casualmente se parecen.
  cuota_grupo: string;            // el id_gasto de la primera cuota — identifica la compra
  cuota_nro: number | string;     // 1..cuota_total
  cuota_total: number | string;   // cuántas cuotas tiene la compra
  // El precio de la COMPRA, no el de la cuota. Solo va en la primera cuota, y solo cuando la
  // compra entra al stock: `monto` ahí es una fracción, y usarlo para valorizar el artículo
  // daría un precio unitario N veces más chico que el real.
  monto_compra_total: number | string;
}

export interface ClienteVenta {
  id_control: string;
  nombre_xubio: string;
  nombre_display: string;
  alias: string;
  tipo_factura: string;
  punto_venta: string;
  sucursales: string;  // separadas por |
  activo: string;
  unidad: 'paq' | 'kg' | '';  // 'kg' para clientes que compran por KG (cajón)
  email: string;  // para enviarle el detalle de venta cuando es Factura B
  // Orden manual en la carga de Ventas — más bajo aparece primero. Vacío/0 = sin orden
  // fijado, el cliente cae al final ordenado por frecuencia de compra (comportamiento
  // de siempre). Ver mkFilas() en app/ventas/VentasManager.tsx.
  orden: number | string;
  // 'SI' = emitir una factura A XUBIO SEPARADA por cada sucursal (misma razón social,
  // comprobantes distintos) en vez de una sola factura combinada con todas las
  // sucursales adentro — para clientes tipo "La Esperanza" que piden un comprobante por
  // sucursal aunque compartan CUIT. '' o 'NO' = comportamiento de siempre (combinado).
  // Ver emitirPendientes() en lib/facturacionEmitir.ts.
  facturar_por_sucursal: 'SI' | 'NO' | '';
  // 'SI' = se le factura al CARGAR la venta, sin esperar a que el reparto confirme el
  // remito. Es para el cliente que necesita la factura en la mano cuando le bajan la
  // mercaderia (La Gallega, 7 de la manana): ahi se factura primero y, si despues se
  // entrego otra cosa, va una nota de credito. Para todos los demas es al reves.
  factura_al_cargar: 'SI' | 'NO' | '';
  // 'SI' = a este cliente se le manda el remito por mail SIEMPRE, solo, al facturar. El
  // remito sale de la factura que acaba de emitirse (ver lib/remitos.ts), asi que dice
  // exactamente lo que se facturo. '' o 'NO' = se le manda a mano desde el historial,
  // cuando alguien lo pide.
  remito_por_mail: 'SI' | 'NO' | '';
  // ── No facturar hasta la manana siguiente ─────────────────────────────────────────
  //
  // 'SI' = las ventas de este cliente NO se facturan el dia que se cargan. Quedan
  // PENDIENTE y el comprobante se crea recien en la pasada de las 8 de la manana
  // (api/cron/facturar-diferidos), que le pide el CAE y lo manda, todo junto.
  //
  // Lo pidio Marcos para La Gallega (3-dic-2026), para tener la tarde y la noche de margen
  // por si el reparto o Juan Pablo corrigen algo.
  //
  // ── Por que no se emite y se difiere solo el CAE ──
  //
  // Porque eso no funciona, y casi lo usamos. Xubio le asigna el numero al comprobante
  // cuando se CREA; AFIP autoriza los numeros de un punto de venta en orden correlativo y
  // con fechas que no retroceden. Una venta de otro cliente cargada despues salia con el
  // numero siguiente y se autorizaba en el momento, y a la manana el comprobante diferido
  // ya no podia autorizarse: numero anterior al ultimo CAE. Todos los clientes A comparten
  // el punto de venta 00002 (ver PV_ID_A en lib/xubio.ts), asi que el choque no era un caso
  // raro: era el caso normal.
  //
  // No creando el comprobante, no hay numero reservado y no hay nada fuera de orden. El
  // margen para corregir queda igual —se corrige la VENTA en la app, que es mas facil que
  // corregir un comprobante en Xubio— y la factura sale a la manana con el numero que le
  // toca en ese momento.
  //
  // '' o 'NO' = se factura, se autoriza y se envia en el momento, que es lo que necesita
  // quien la quiere en la mano a las 7.
  comprobante_diferido?: 'SI' | 'NO' | '';
  // Direcciones nuestras que reciben COPIA de los comprobantes que se le mandan a este
  // cliente. Separadas por coma. Pedido de Marcos (3-dic-2026): "copiame en las facturas
  // que le enviemos a La Gallega".
  //
  // Es una copia interna: va con el mismo envío de Xubio, así que lo que llega es
  // exactamente lo que recibió el cliente, no una reconstrucción.
  email_copia_comprobante?: string;
  // Direccion del CLIENTE a la que van sus NOTAS DE CREDITO, cuando no es la misma que
  // recibe las facturas. Rosental lo pidio asi (9-dic-2026): las facturas las recibe quien
  // las carga, pero la NC la tiene que ver Compras, que es quien reclamo la diferencia.
  //
  // Vacio = van al mismo mail que las facturas, que es lo normal. Es un campo aparte y no
  // un reemplazo porque solo cambia el destino de las NC: si se cargara en `email`, las
  // facturas tambien empezarian a ir a Compras.
  email_nc?: string;
  // El lugar fisico donde se baja la mercaderia, cuando no alcanza con el nombre del
  // cliente. Heroica son DOS razones sociales que se facturan por separado y se entregan
  // en un solo lugar: para el repartidor eso es una parada, no dos clientes distintos que
  // por casualidad quedan cerca. Vacio = el cliente es su propio punto de entrega.
  punto_entrega: string;
  // Porcentaje de retención de ganancias que este cliente aplica al pagar. Vacío o 0 = no
  // retiene. Con esto la app propone sola cuánto retuvo en cada cobro, en vez de que haya
  // que sacar la cuenta cada vez — y es una cuenta que se saca mal seguido (ver
  // retencionDesdeImporte en lib/retenciones.ts).
  retencion_ganancias_pct: number | string;
  // En qué cuenta entran SIEMPRE los cobros de este cliente ('Macro', 'Brubank'…). Vacío = lo
  // que diga el aviso o la última usada. Ver cuentaFija en lib/cuentasCobro.ts.
  cuenta_cobro?: string;
}

// Pedido recurrente de un cliente para un día fijo de la semana (0=domingo..6=sábado,
// igual que Date.getDay()) — se usa para pre-cargar la carga de Ventas de ese día,
// sin pisar nada si ya hay algo cargado.
export interface PedidoFijo {
  id_pedido_fijo: string;
  id_control: string;
  nombre_cliente: string;
  sucursal: string;
  dia_semana: number | string;
  rucula: number | string;
  lechuga_crespa: number | string;
  hoja_roble: number | string;
  bandeja_rucula: number | string;  // dado de baja: sigue por los pedidos fijos ya cargados
  albahaca: number | string;
  ensalada_rucula_parmesano: number | string;
  ensalada_clasica: number | string;
  activo: 'SI' | 'NO';
  notas: string;
}

export interface PrecioVenta {
  id_control: string;
  nombre_cliente: string;
  sucursal_obs: string;  // sucursal o nombre cliente si sin sucursales
  rucula: string;
  lechuga_crespa: string;
  hoja_roble: string;
  bandeja_rucula: string;  // dado de baja: se conserva para valorizar ventas viejas
  albahaca: string;
  ensalada_rucula_parmesano: string;
  ensalada_clasica: string;
  rucula_kg: string;   // precio por KG de rúcula (para clientes unidad=kg)
  lechuga_kg: string;  // LEGACY — precio por KG de lechuga sin distinguir variedad. Ya no se
                        // edita desde el admin (ver KG_LABELS en ClientesVentaManager); se
                        // mantiene solo para no perder el valor de clientes cargados antes del
                        // split. Los precios nuevos van en lechuga_kg_crespa/lechuga_kg_roble.
  lechuga_kg_crespa: string;
  lechuga_kg_roble: string;
}

export interface VentaDia {
  id_venta: string;
  fecha: string;
  id_control: string;
  nombre_cliente: string;
  sucursal: string;
  rucula: string;
  lechuga_crespa: string;
  hoja_roble: string;
  bandeja_rucula: string;  // dado de baja: se conserva para no perder las ventas cargadas
  albahaca: string;
  ensalada_rucula_parmesano: string;
  ensalada_clasica: string;
  rucula_kg: string;
  lechuga_kg: string;  // LEGACY — ver comentario en PrecioVenta. Las cargas nuevas usan
                        // lechuga_kg_crespa/lechuga_kg_roble; esta columna sigue existiendo
                        // solo para no perder las ventas por kg cargadas antes del split.
  exportado: string;
  usuario: string;
  fecha_carga: string;
  // ── A qué hora se cargó ────────────────────────────────────────────────────────────
  //
  // `fecha_carga` es solo la fecha, y con eso no se puede responder la pregunta que
  // importa: si la venta se cargó ANTES o DESPUÉS del cierre de las 14 (ver
  // app/api/cron/cierre-entregas). Una venta de hoy cargada a las 16:40 no es "el reparto
  // todavía no confirmó": es una venta que entró cuando el cierre ya había pasado, y que
  // nadie va a facturar sola. Las dos se veían igual.
  //
  // Milisegundos desde epoch (Date.now()), igual que `momento_carga` en los conteos de
  // cámara. Vacío en las filas cargadas antes de que esta columna existiera: ahí lo único
  // que se sabe es el día.
  momento_carga?: number | string;
  lechuga_kg_crespa: string;
  lechuga_kg_roble: string;
}

export interface ConfigItem {
  clave: string;
  valor: string | number;
}

// Totales mensuales de venta previos a llevar el detalle día a día en Xavia (o meses
// incompletos) — en paquete/planta-equivalente, ya convertido. Pisan el cálculo real
// para ese mes en la evolución por artículo.
export interface VentaHistorica {
  mes: string;   // YYYY-MM
  rucula: string;
  lechuga: string;
}

// Movimiento de cajones plásticos reutilizables: se entregan con la mercadería y hay que
// recuperarlos — cada fila es UN evento (una entrega o una devolución puntual), el saldo
// por cliente se calcula sumando (ver lib/cajones.ts).
export interface CajonMovimiento {
  id_movimiento: string;
  fecha: string;
  id_control: string;
  nombre_cliente: string;
  // ── A qué sucursal ────────────────────────────────────────────────────────────────
  //
  // Los cajones se llevan a una sucursal, no a una razón social. Sin esto, Marcelo
  // registraba una entrega a "Mamina" sin poder decir si era Newbery o Roldán, y el
  // saldo del cliente no decía en cuál de las tres están los cajones — que es el
  // único dato que sirve para ir a buscarlos.
  //
  // Vacío en los movimientos viejos y en los clientes de una sola dirección: ahí el
  // saldo del cliente YA dice dónde están.
  sucursal?: string;
  // 'ajuste' = corrección manual del saldo en la calle a partir de un conteo físico —
  // a diferencia de 'entrega'/'devolucion' (que suman/restan), acá `cantidad` es el
  // saldo TOTAL contado (absoluto, mismo criterio que StockCamara.cantidad_paq), no un
  // delta. La diferencia contra el saldo teórico de ese momento queda registrada en
  // diferencia_paq — negativa = cajones perdidos, positiva = aparecieron de más.
  tipo: 'entrega' | 'devolucion' | 'ajuste';
  cantidad: number | string;
  usuario: string;
  notas: string;
  diferencia_paq: number | string;
}

// Lectura puntual del odómetro de un vehículo (km TOTALES acumulados, no el recorrido de
// la semana) — cada fila es UNA lectura en una fecha; el km recorrido por semana se
// calcula como la diferencia entre lecturas consecutivas (ver lib/kilometraje.ts).
export interface KilometrajeVehiculo {
  id_km: string;
  fecha: string;
  vehiculo: string;
  km_acumulado: number | string;
  notas: string;
  usuario: string;
}

// Caché diaria de horas-hombre reales (CrossChex), cargada por el cron
// /api/cron/productividad-diaria — CrossChex limita a 1 pedido cada 15 segundos, así que
// pedirle en vivo varios meses de fichajes en cada carga del Panel/Estadísticas (como se
// hacía antes) satura la API y deja el indicador de Productividad vacío. El cron trae solo
// "ayer" una vez por día (2-3 pedidos, entra cómodo en el límite) y lo deja acá; Panel y
// Estadísticas suman estas filas en vez de llamar a CrossChex directo.
export interface ProductividadDiaria {
  fecha: string; // YYYY-MM-DD
  horas_hombre: number | string;
  actualizado: string; // ISO — cuándo se cargó/actualizó esta fila
}

export interface StockCamara {
  id_registro: string;
  // 'lechuga' queda solo por compatibilidad con registros viejos (antes del split
  // crespa/roble) — los nuevos conteos van directo a 'lechuga_crespa'/'lechuga_roble'.
  cultivo: 'rucula' | 'lechuga' | 'lechuga_crespa' | 'lechuga_roble' | 'albahaca';
  fecha: string;
  // 'descarte' es producto que se tiró en cámara. A diferencia de los otros dos, su
  // `cantidad_paq` va en CERO y lo que vale es `descarte_paq`: no es un recuento del stock
  // sino una baja. Por eso una fila 'descarte' nunca puede servir de base para calcular el
  // stock — ver calcularCamara en lib/camara.ts.
  tipo: 'inicial' | 'ajuste' | 'descarte';
  cantidad_paq: number | string;
  // El recuento de CAJONES de ese mismo conteo. Vacío en los registros anteriores a que se
  // cosechara en cajones: ahí la pila arranca en cero y lo que se ve es lo cosechado menos lo
  // vendido, igual que pasaba con los paquetes antes del primer conteo.
  cantidad_cajones?: number | string;
  notas: string;
  usuario: string;
  fecha_carga: string;
  // Momento REAL de carga (ms desde epoch, Date.now()) — a diferencia de fecha_carga
  // (solo fecha), esto permite saber si el conteo se cargó antes o después del mediodía
  // el mismo día en que se registró, para las entregas (8-12hs) del día en curso. Vacío
  // en registros viejos, de antes de este campo — ver lib/camara.ts::momentoDeRegistro.
  momento_carga: number | string;
  // Cuánto de la diferencia de este ajuste es descarte EN CÁMARA explícito (producto que
  // se tira al hacer el conteo — podrido, pasado, etc.), en paquetes — opcional, se carga
  // junto con el ajuste. Alimenta "Descarte por fase" en Estadísticas como una etapa más
  // (además de Plantín→F1, F1→F2, F2→Cosecha). No se suma al indicador "Eficiencia
  // Siembra → Cosecha" de los KPIs operativos de Marcelo — ese queda explícitamente
  // acotado a producción (siembra→cosecha), sin cámara ni ventas.
  descarte_paq: number | string;
  // ── De cuándo es lo que se contó ──────────────────────────────────────────────────────
  //
  // Un recuento dice CUÁNTO hay, no desde cuándo está. Sin este dato, la pila arranca de
  // nuevo el día del conteo y todo lo que había pasa a tener cero días: la alerta de
  // antigüedad se reinicia sola cada vez que alguien cuenta, justo cuando más hace falta.
  //
  // `fecha` sigue siendo el corte (desde cuándo cuentan las cosechas y ventas posteriores);
  // `fecha_origen` es solo la EDAD de lo contado. Vacío = lo contado es de ese mismo día.
  fecha_origen: string;
}

// Configuración por empleado para Control de personal (horas/CrossChex) — workno es el
// número de legajo tal cual figura en CrossChex, para cruzar los fichajes.
export interface Empleado {
  workno: string;
  nombre: string;
  sueldo_hora: number | string;
  horas_teoricas_quincena: number | string; // manual — solo se usa si horas_lv está vacío/0 (fallback)
  horas_lv: number | string;      // horas por día, lunes a viernes — si está cargado, las horas
                                   // teóricas de la quincena se calculan solas según el calendario
  horas_sabado: number | string;  // horas por sábado (horario diferenciado) — 0/vacío = no trabaja sábados
  presentismo: number | string; // monto fijo — se pierde por falta o por 2+ tardanzas en la quincena
  hora_entrada_esperada: string; // "08:00" — lunes a viernes
  horas_sabado_desde?: number | string; // 202701 = trabaja sábados desde enero 2027; antes de ese mes, 0. Vacío = siempre
  hora_entrada_esperada_sabado: string; // "09:00" — vacío = usa la de lunes a viernes
  hora_salida_esperada: string;  // "17:00"
  activo: 'SI' | 'NO';
}

// Ajustes puntuales por empleado + quincena (no son atributos permanentes del empleado,
// se cargan quincena a quincena): si cumplió presentismo a mano, un extra $ suelto, y
// horas extra a pagar por fuera de las teóricas.
export interface PersonalQuincena {
  id: string; // `${workno}-${anio}-${mes}-${quincena}`
  workno: string;
  anio: number | string;
  mes: number | string;
  quincena: number | string;
  presentismo_manual: 'SI' | 'NO' | '';
  extras: number | string;
  horas_extras: number | string;
  // Si las horas extra de ese período se pagan. Vacío = NO: por defecto las horas de más
  // quedan informadas pero no se liquidan, y pagarlas es una decisión explícita mes a mes.
  pagar_extras: 'SI' | 'NO' | '';
}

// Registro del protocolo de aplicaciones (ver lib/protocoloTareas.ts). Una fila por
// ejecución de una tarea fija, o por decisión de Marcelo sobre la aplicación del sábado.
// `fuera_de_rango` se calcula al guardar (condiciones ambientales de las foliares, o los
// límites de conductividad/pH del agua de ósmosis), para no depender de que alguien lo
// marque a mano y poder auditarlo después.
export interface RegistroProtocolo {
  id_registro: string;
  id_tarea: string;
  tipo_registro: 'ejecucion' | 'decision';
  fecha: string;   // YYYY-MM-DD del día que corresponde la tarea
  hora: string;    // HH:MM real de la aplicación
  responsable: string;
  estado: 'hecha' | 'no_aplica';
  producto: string;
  dosis: string;
  temperatura: number | string;
  humedad: number | string;
  ph: number | string;            // agua de ósmosis (una sola medición)
  conductividad: number | string;
  ph4: number | string;           // control de instrumental: lectura en la solución patrón pH 4
  ph7: number | string;           // ídem en la solución patrón pH 7
  // Lectura del conductímetro contra la solución patrón de 12,88 mS/cm, y litros de la
  // aplicación. Estaban en la hoja desde el principio pero faltaban acá, así que ninguna
  // pantalla los podía mostrar: quedaban cargados y sin poder consultarse.
  conductividad_patron: number | string;
  litros: number | string;
  calibro: 'SI' | 'NO' | '';      // si hubo que calibrar el peachímetro
  fuera_de_rango: 'SI' | 'NO' | '';
  notas: string;
  usuario: string;
  creado: string;  // ISO — cuándo se cargó la fila
}
