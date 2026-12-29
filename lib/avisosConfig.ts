// ══ A quién le llega cada aviso automático ═════════════════════════════════════════════
//
// Los destinatarios no van hardcodeados en cada cron: el día que cambie quién sigue a los
// clientes, o quién mira las cobranzas, no debería hacer falta un deploy. Viven en la hoja
// `Configuracion` y se editan desde Admin → Avisos por mail.
//
// El default de cada aviso está acá y no en blanco a propósito: un aviso configurado "a
// nadie" no falla, se manda al vacío, y nadie se entera de que existía. Con un default
// razonable el aviso funciona desde el primer día y cambiarlo es opcional.

export interface AvisoConfigurable {
  clave: string;
  titulo: string;
  descripcion: string;
  porDefecto: string[];
}

export const AVISOS: AvisoConfigurable[] = [
  {
    clave: 'email_facturas_listas',
    titulo: 'Facturas esperando el OK',
    descripcion: 'Todos los días a las 14, y otra vez a las 18 y a las 8 si quedó algo. Las entregas para facturar, separadas en correctas, sin confirmar y dudosas. Si la facturación está en automático, cuenta además cuáles salieron solas.',
    porDefecto: ['marcos.quaranta@gmail.com'],
  },
  {
    clave: 'email_notas_pendientes',
    titulo: 'Notas de crédito esperando aprobación',
    descripcion: 'En el momento. Cada vez que el reparto o el barrido de Xubio dejan una nota de crédito anotada para aprobar. Hasta que alguien la apruebe, al cliente no le llega nada.',
    porDefecto: ['marcos.quaranta@gmail.com'],
  },
  {
    clave: 'email_clientes_sin_pedir',
    titulo: 'Clientes que dejaron de pedir',
    descripcion: 'Lunes y jueves. Los clientes que hace más de 6 días que no cargan un pedido (y menos de 20), ordenados por cuánto compraban.',
    porDefecto: ['juanpablosoroeta@gmail.com'],
  },
  {
    clave: 'email_ventas_sin_facturar',
    titulo: 'Ventas cargadas sin facturar',
    descripcion: 'Todos los días a la mañana, solo si hay algo. Ventas cargadas hace más de 2 días que nunca se mandaron a Xubio, separando las que faltan facturar de las que parecen carga repetida.',
    porDefecto: ['marcos.quaranta@gmail.com'],
  },
  {
    clave: 'email_alertas_stocks',
    titulo: 'Alertas de stocks e insumos (Franco)',
    descripcion: 'Todos los días a la mañana, solo si hay algo. Insumos por debajo del mínimo de días de uso, y los que quedan en pausa porque falta el cierre del mes anterior.',
    // El mail del responsable se carga en Admin → Avisos por mail, no acá: una
    // dirección personal de otra persona no tiene por qué quedar versionada en el
    // repositorio. Mientras no esté cargada, el aviso llega al dueño de la cuenta —que
    // es mejor que mandarlo al vacío y que nadie se entere de que existía.
    porDefecto: ['marcos.quaranta@gmail.com'],
  },
  {
    clave: 'email_alertas_produccion',
    titulo: 'Alertas de producción (Marcelo)',
    descripcion: 'Todos los días a la mañana, solo si hay algo. Ocupación y mesadas bajas o vacías, falta de siembras, producto viejo en cámara.',
    // El mail del responsable se carga en Admin → Avisos por mail, no acá: una
    // dirección personal de otra persona no tiene por qué quedar versionada en el
    // repositorio. Mientras no esté cargada, el aviso llega al dueño de la cuenta —que
    // es mejor que mandarlo al vacío y que nadie se entere de que existía.
    porDefecto: ['marcos.quaranta@gmail.com'],
  },
  {
    clave: 'email_alertas_ventas',
    titulo: 'Alertas de ventas (Juan Pablo)',
    descripcion: 'Todos los días a la mañana, solo si hay algo. Cajones que no vuelven. Los clientes que dejaron de pedir y las ventas sin facturar tienen aviso propio, acá no se repiten.',
    porDefecto: ['juanpablosoroeta@gmail.com'],
  },
  {
    clave: 'email_alertas_plata',
    titulo: 'Alertas de cobranzas y gastos (Marcos)',
    descripcion: 'Todos los días a la mañana, solo si hay algo. Compras a proveedores vencidas.',
    porDefecto: ['marcos.quaranta@gmail.com'],
  },
  {
    clave: 'email_pagos_pendientes',
    titulo: 'Pagos pendientes',
    descripcion: 'Los lunes a la mañana, solo si hay algo. Todas las compras cargadas con "todavía no lo pagué": qué vence primero, a qué alias transferir y cuánto se le debe a cada proveedor. Reemplaza las solicitudes de pago por mail.',
    porDefecto: ['marcos.quaranta@gmail.com'],
  },
  {
    clave: 'email_reporte_precios',
    titulo: 'Precios por cliente (quincenal)',
    descripcion: 'El 5 y el 20 de cada mes. Qué precios le cobramos a cada cliente, cuándo fue su último aumento y de cuánto fue —en porcentaje y en plata por mes—, del que más compra al que menos. Destaca a los que llevan más de 90 días sin aumento.',
    porDefecto: ['marcos.quaranta@gmail.com', 'juanpablosoroeta@gmail.com'],
  },
  {
    clave: 'email_resumen_facturacion',
    titulo: 'Facturado y sin facturar, por día (Juan Pablo)',
    descripcion: 'Todos los días a la mañana, solo si hay algo. Qué se facturó y qué no cada día de los últimos 10, con las dos columnas juntas para poder ver si algo salió dos veces. Marca los clientes con dos comprobantes el mismo día y los que tienen una carga pendiente el día que ya se les facturó.',
    // El mail del responsable se carga en Admin → Avisos por mail, no acá: una dirección
    // personal de otra persona no tiene por qué quedar versionada en el repositorio.
    porDefecto: ['marcos.quaranta@gmail.com'],
  },
  {
    clave: 'email_cajones_lunes',
    titulo: 'Cajones sin volver (Juan Pablo)',
    descripcion: 'Los lunes, solo si hay algo. Los clientes con cajones afuera y mas de 7 dias sin movimiento. La alerta sigue en Ventas, plegada: esto es para que no dependa de que alguien la abra.',
    // La direccion del responsable se carga en Admin -> Avisos por mail, no aca: una
    // direccion personal de otra persona no tiene por que quedar versionada en el
    // repositorio. Mientras no este cargada, el aviso llega al dueno de la cuenta.
    porDefecto: ['marcos.quaranta@gmail.com'],
  },
  {
    // ── El reporte semanal completo ─────────────────────────────────────────────────
    //
    // Hasta ahora iba fijo a administracion@: la mirada de conjunto la mira uno solo. La
    // decisión de Marcos (nov-2026) es que la vean los cuatro que manejan cada área, para
    // que cada uno vea su parte en el contexto del resto y no solo su mail de alertas.
    //
    // El default lleva solo las direcciones que ya estaban en el repositorio. Las de Franco
    // y Marcelo se cargan desde Admin → Avisos por mail, como el resto: una dirección
    // personal de otra persona no tiene por qué quedar versionada acá.
    clave: 'email_reporte_semanal',
    titulo: 'Reporte semanal completo',
    descripcion: 'Los viernes. La mirada de conjunto: ventas de la semana y del mes, cosecha, ciclos, pesos, descarte, ocupación y las alertas de venta. Va a los cuatro responsables — agregar acá a Franco y a Marcelo.',
    porDefecto: ['marcos.quaranta@gmail.com', 'juanpablosoroeta@gmail.com'],
  },
  {
    clave: 'email_protocolo_semanal',
    titulo: 'Protocolo y aplicaciones (Marcelo)',
    descripcion: 'Los viernes, solo si hay algo que corregir. Le llega SOLO a Marcelo: cargar su dirección acá reemplaza al default. Todo lo que se aplico y se midio en la semana —producto, dosis, litros, condiciones y responsable—, lo que quedo sin registrar, y las alertas: agua de osmosis fuera de limite, foliares aplicadas fuera de rango, dosis desviadas y calibracion del instrumental. El detalle de todo lo que se hizo no va por mail: esta en la pantalla de Protocolo.',
    // La direccion del responsable se carga en Admin -> Avisos por mail, no aca: una
    // direccion personal de otra persona no tiene por que quedar versionada en el repo.
    porDefecto: ['marcos.quaranta@gmail.com'],
  },
  {
    clave: 'email_cuentas_por_cobrar',
    titulo: 'Cuentas por cobrar (domingos a la noche)',
    descripcion: 'Los domingos a la noche. Que debe cada cliente, cuantas facturas y cuantos dias tiene la mas vieja, del que mas debe al que menos. Mismo criterio que la pantalla de Cobranzas, con las notas de credito ya descontadas.',
    porDefecto: ['marcos.quaranta@gmail.com'],
  },
  {
    clave: 'email_diferencias_entrega',
    titulo: 'Diferencias entre lo cargado y lo entregado (Juan Pablo)',
    descripcion: 'Todos los dias a las 14, solo si hubo diferencias. Que recibio cada cliente contra lo que le habiamos cargado, valorizado, y que pedidos fijos quedaron viejos. Lo confirma el reparto desde el celular.',
    porDefecto: ['juanpablosoroeta@gmail.com'],
  },
  {
    clave: 'email_factura_al_cargar',
    titulo: 'Facturas que salen al cargar la venta (La Gallega)',
    descripcion: 'En el momento en que pasa. Los clientes marcados se facturan al cargar la venta, sin esperar el remito, con el CAE y el mail al cliente al instante. Es la unica factura que sale sin que nadie la mire, asi que el aviso sale siempre: cuando se emite y cuando falla.',
    porDefecto: ['marcos.quaranta@gmail.com'],
  },
  {
    // Le llega a los cuatro por pedido de Marcos: el peso de la planta lo deciden la
    // producción (cuándo se cosecha) y la venta (qué acepta el cliente), así que no hay un
    // solo responsable. El default lleva las direcciones que ya estaban en el repo; las de
    // Franco y Marcelo se cargan desde Admin → Avisos por mail, como el resto.
    clave: 'email_peso_lechuga',
    titulo: 'Lechuga fuera de rango de peso (todos)',
    descripcion: 'En el momento de cargar la cosecha. Cuando el pesaje testigo de una lechuga queda por debajo de 200 g (salió chica) o por encima de 270 g (salió pasada), con el lote, la fecha y quién lo cargó. Al día siguiente ya no sirve: las plantas estarían entregadas.',
    porDefecto: ['marcos.quaranta@gmail.com', 'juanpablosoroeta@gmail.com'],
  },
  {
    clave: 'email_cobro_automatico',
    titulo: 'Cobros que se registran solos',
    descripcion: 'En el momento en que pasa. Cuando llega un aviso de pago y las facturas que nombra suman exactamente lo que declara, la app registra la cobranza en Xubio sola y avisa al instante, con el detalle y el link para anularla.',
    porDefecto: ['marcos.quaranta@gmail.com'],
  },
  // ── Los informes de fin de mes ────────────────────────────────────────────────
  //
  // No salen por cron: los dispara Marcos al tildar "Dar el mes por cerrado" en el
  // cierre. Un cron los mandaría siempre antes de que esté todo cargado, y un informe
  // que miente la mitad de las veces deja de leerse incluso las veces que está bien.
  //
  // Van separados del EERR y entre sí porque los lee gente distinta: la plata es solo de
  // Marcos, las ventas las mira quien decide precios y clientes, y operaciones quien
  // está en la nave. Juntos, cada uno recibe dos tercios que no le tocan.
  {
    clave: 'email_prevision_cosecha',
    titulo: 'Previsión de cosecha sin hacer',
    descripcion: 'Cuando pasan 7 días (y después 14, 21...) sin que nadie releve las naves. Mientras tanto la app ubica los lotes sola por promedio, y esa cuenta se equivoca unos 5 días — lo justo para que una cosecha caiga en el otro bloque.',
    // El mail de Marcelo se carga en Admin → Avisos por mail: una dirección personal de otra
    // persona no tiene por qué quedar versionada en el repositorio.
    porDefecto: ['marcos.quaranta@gmail.com'],
  },
  {
    clave: 'email_informe_cierre',
    titulo: 'Informe del cierre (EERR) del mes',
    descripcion: 'Al cerrar el mes. El estado de resultados contra el mes anterior, el peso de cada rubro sobre las ventas y el puente de caja. Es el informe que tiene la plata.',
    porDefecto: ['administracion@xavia.com.ar'],
  },
  {
    clave: 'email_informe_stocks',
    titulo: 'Informe de stocks y usos del mes',
    descripcion: 'Al cerrar el mes. Qué quedó en cámara y en qué insumos el consumo real no da contra la teoría. Es el de Franco.',
    porDefecto: ['marcos.quaranta@gmail.com'],
  },
  {
    clave: 'email_informe_ventas',
    titulo: 'Informe de ventas del mes',
    descripcion: 'Al cerrar el mes. Qué se vendió por cultivo, cuánto se facturó, los que más compraron y los clientes que vienen cayendo.',
    porDefecto: ['marcos.quaranta@gmail.com'],
  },
  {
    clave: 'email_informe_operaciones',
    titulo: 'Informe de operaciones del mes',
    descripcion: 'Al cerrar el mes. Ocupación, eficiencia siembra→cosecha, productividad, ciclos y el descarte del mes en plantas.',
    // El mail de Marcelo se carga en Admin → Avisos por mail: una dirección personal de
    // otra persona no tiene por qué quedar versionada en el repositorio.
    porDefecto: ['marcos.quaranta@gmail.com'],
  },
];

// Los mails de un aviso: lo que esté cargado en la planilla, y si no, el default.
//
// Se acepta coma o punto y coma como separador porque las dos cosas se escriben sin pensar,
// y se descarta lo que no tenga arroba: una dirección mal escrita no hace fallar el envío,
// hace que el mail se mande a menos gente sin avisar.
export function destinatariosDe(
  clave: string,
  config: { clave: string; valor: any }[],
): string[] {
  const def = AVISOS.find((a) => a.clave === clave)?.porDefecto || [];
  const crudo = String(config.find((c) => String(c.clave).trim() === clave)?.valor || '').trim();
  if (!crudo) return def;
  const mails = crudo.split(/[,;]/).map((x) => x.trim()).filter((x) => x.includes('@'));
  return mails.length ? mails : def;
}
