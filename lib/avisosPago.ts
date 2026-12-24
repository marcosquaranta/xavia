// ── Avisos de pago ───────────────────────────────────────────────────────────────────
//
// Los clientes avisan que pagaron por mail o por WhatsApp, y ese aviso trae justo lo que
// el resumen del banco NO trae: QUÉ FACTURAS está cancelando el pago. El banco dice
// "transferencia de Dar Supermercados $1.284.000" y nada más; la orden de pago dice
// "A-00002-00000849 y A-00002-00000851, menos retención de IIBB".
//
// Esto lee ese texto —pegado tal cual, con el encabezado del mail y todo— y saca lo que
// sirve: el importe, las facturas y la fecha. No decide nada: arma un candidato para la
// bandeja, igual que una línea del resumen bancario.
//
// Está escrito para texto sucio a propósito. Un aviso de pago real viene con firmas,
// disclaimers legales, CUITs, números de operación y la palabra "total" cinco veces. Lo
// que hace que esto funcione no es entender el mail, es saber qué ignorar.

export interface AvisoPago {
  importe: number | null;
  fecha: string | null;          // YYYY-MM-DD
  comprobantes: string[];
  importesEncontrados: number[]; // todos, por si el elegido no es el correcto
  retencion: number | null;      // si el aviso la menciona aparte
}

// Palabras que suelen estar pegadas al importe que de verdad se pagó.
const CLAVES_TOTAL = [
  'neto a pagar', 'total a pagar', 'importe a pagar', 'neto', 'total pagado',
  'importe transferido', 'monto transferido', 'total', 'importe',
];
// Las retenciones. Hay que reconocerlas por dos razones opuestas: para NO confundirlas con
// el neto, y para SUMARLAS —el total de la orden de pago es el neto más las retenciones, y
// así es como se arma la cobranza en Xubio (ver lib/cobros.ts: totalCobranza = importe +
// retencion).
//
// 'ret.' a secas está porque las órdenes de pago las rotulan así y nada más: "RET. GANANCIAS",
// "RET. SUSS". `iva` suelto NO está: aparece dentro de "privada" y de "deriva", y una palabra
// que matchea de casualidad hace descartar el número correcto.
const CLAVES_RETENCION = [
  'retencion', 'retención', 'retenc', 'ret.', 'ret ',
  'iibb', 'ingresos brutos', 'ganancias', 'suss', 'sicore', 'percepcion', 'sufrida',
];

const sinAcentos = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

// Un número en formato argentino ($ 1.284.000,00) o inglés. Devuelve null si el texto no
// es un importe plausible.
export function importeDeTexto(t: string): number | null {
  const limpio = String(t || '').replace(/[$\s]/g, '');
  if (!limpio || !/[\d]/.test(limpio)) return null;
  const tieneComa = limpio.includes(','), tienePunto = limpio.includes('.');
  let norm = limpio;
  if (tieneComa && tienePunto) {
    norm = limpio.lastIndexOf(',') > limpio.lastIndexOf('.')
      ? limpio.replace(/\./g, '').replace(',', '.')
      : limpio.replace(/,/g, '');
  } else if (tieneComa) {
    const dec = limpio.length - limpio.lastIndexOf(',') - 1;
    norm = dec === 3 ? limpio.replace(/,/g, '') : limpio.replace(',', '.');
  } else if (tienePunto) {
    // Un punto solo: si deja 3 dígitos a la derecha es separador de miles (1.284.000).
    const dec = limpio.length - limpio.lastIndexOf('.') - 1;
    if (dec === 3) norm = limpio.replace(/\./g, '');
  }
  // Sin separadores queda tal cual: "500000" es 500000.
  const n = Number(norm);
  return Number.isFinite(n) && n > 0 ? n : null;
}

// Números de comprobante en cualquiera de las formas en que se escriben: A-0002-00000849,
// A 00002 00000849, 0002-00000849. Se normalizan todos a la forma larga con letra, que es
// como los devuelve Xubio, para que después matcheen contra las facturas del cliente.
// El número del propio aviso no es una factura nuestra. Una orden de pago arranca con
// "ORDEN DE PAGO 00001-01115235", que tiene exactamente la forma de un comprobante y entraba
// a la lista como si fuera una factura a cancelar. No rompe nada —no matchea con ninguna
// factura del cliente— pero ensucia la pantalla justo donde hay que decidir si el aviso
// cancela lo que dice que cancela.
const ROTULOS_PROPIOS = ['orden de pago', 'ordenes de pago', 'op n', 'recibo', 'nro. orden', 'numero de orden', 'n° orden'];

// Una pasada sola por el texto: las facturas que el aviso cancela, y aparte los números
// que son del propio aviso. Los segundos también hay que devolverlos —no solo saltearlos—
// porque el buscador de importes tiene que sacarlos de la búsqueda: "ORDEN DE PAGO
// 00001-01115235" leído como plata es 1.115.235, que es el número MÁS GRANDE del aviso,
// exactamente el que se elige cuando ninguna palabra clave gana.
export function numerosDeComprobanteDeTexto(texto: string): { comprobantes: string[]; propios: string[] } {
  const out = new Set<string>();
  const propios = new Set<string>();
  const plano = sinAcentos(texto);
  const re = /\b([ABCEM])?[\s-]?(\d{4,5})[\s-](\d{6,8})\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(texto)) !== null) {
    const antes = plano.slice(Math.max(0, m.index - 40), m.index);
    if (ROTULOS_PROPIOS.some((k) => antes.includes(sinAcentos(k)))) { propios.add(m[0]); continue; }
    const letra = (m[1] || 'A').toUpperCase();
    const pv = m[2].padStart(5, '0');
    const nro = m[3].padStart(8, '0');
    out.add(`${letra}-${pv}-${nro}`);
  }
  return { comprobantes: [...out], propios: [...propios] };
}

export function comprobantesDeTexto(texto: string): string[] {
  return numerosDeComprobanteDeTexto(texto).comprobantes;
}

function fechaDeTexto(texto: string): string | null {
  const iso = texto.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const dmy = texto.match(/\b(\d{1,2})[\/.-](\d{1,2})[\/.-](20\d{2}|\d{2})\b/);
  if (dmy) {
    let anio = dmy[3];
    if (anio.length === 2) anio = `20${anio}`;
    return `${anio}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
  }
  return null;
}

// Palabras que, cerca de un número pelado, lo convierten en un importe. Hacen falta porque
// un número sin separadores ni decimales no se distingue de cualquier otro número: es el
// contexto el que dice que 500000 es plata y no un número de operación.
const CLAVES_IMPORTE = [
  'importe', 'monto', 'total', 'neto', 'pago', 'pagamos', 'abonamos', 'abonado', 'pagado',
  'transferi', 'transferimos', 'transferencia', 'deposito', 'depositamos', 'acreditado',
  'por un valor de', 'la suma de', 'valor',
  // Las retenciones también son importes: hay que reconocerlas para poder DESCARTARLAS
  // después. Si no se capturan, no se las puede distinguir del neto.
  'retencion', 'iibb', 'ingresos brutos', 'ganancias',
];

// Un importe pelado tiene que tener al menos esta magnitud para que se lo considere plata.
// Por debajo, un número suelto es casi siempre otra cosa (una cantidad, un piso, una hora).
const MINIMO_IMPORTE_PELADO = 1000;

// Todos los importes del texto, con la porción de línea que los precede — que es lo que
// permite distinguir el neto a pagar de una retención o del total de una factura suelta.
function importesConContexto(texto: string): { valor: number; contexto: string; idx: number }[] {
  const out: { valor: number; contexto: string; idx: number }[] = [];
  const agregar = (crudo: string, idx: number) => {
    const valor = importeDeTexto(crudo);
    if (valor === null) return;
    if (out.some(o => o.idx === idx)) return; // ya lo tomó el patrón anterior
    // El contexto es la FRASE en la que está el número, no los 60 caracteres anteriores:
    // en "Retención 34680. Total transferido 1249320" la ventana ancha metía "retención"
    // dentro del contexto del neto y lo hacía descartar el número correcto.
    const desde = Math.max(0, idx - 60);
    const bruto = texto.slice(desde, idx);
    const corte = Math.max(bruto.lastIndexOf('. '), bruto.lastIndexOf('\n'), bruto.lastIndexOf(';'));
    const contexto = corte >= 0 ? bruto.slice(corte + 1) : bruto;
    out.push({ valor, contexto: sinAcentos(contexto), idx });
  };

  // 1. Con separadores de miles o decimales: 1.284.000,00 · 1,284,000.00 · 450000,50
  const conFormato = /(\$\s?)?(\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{1,2})?|\d+[.,]\d{2})/g;
  let m: RegExpExecArray | null;
  while ((m = conFormato.exec(texto)) !== null) agregar(m[0], m.index);

  // 2. Número PELADO con el signo pesos adelante: "$500000". Sin el $ no se puede saber que
  //    es plata, con el $ no hay duda.
  const conPeso = /\$\s?(\d{4,12})\b/g;
  while ((m = conPeso.exec(texto)) !== null) agregar(m[0], m.index);

  // 3. Número pelado cerca de una palabra que hable de plata: "te transferí 500000",
  //    "importe 1699320". Es el caso de los avisos escritos a mano, que son la mitad.
  const plano = sinAcentos(texto);
  const pelado = /\b(\d{4,12})\b/g;
  while ((m = pelado.exec(texto)) !== null) {
    const valor = Number(m[1]);
    if (!(valor >= MINIMO_IMPORTE_PELADO)) continue;
    const ctx = plano.slice(Math.max(0, m.index - 40), m.index);
    if (!CLAVES_IMPORTE.some(k => ctx.includes(sinAcentos(k)))) continue;
    // "Adjunto pagos de las facturas 1013 y 1022": 1022 es una factura, no $1.022.
    if (m[1].length === 4 && /\b(facturas?|fact|fc|boletas?|comprobantes?)\b[\s.:n°º#]*(?:\d{3,4}\s*(?:,|y|e|-|\/)\s*)*$/.test(ctx)) continue;
    agregar(m[1], m.index);
  }

  return out.sort((a, b) => a.idx - b.idx);
}

// ── Lo que escribió el cliente, separado de lo que viene citado ──────────────────────
//
// El cliente contesta NUESTRO recordatorio, y abajo de su respuesta queda citado el
// recordatorio entero: la lista de facturas y un renglón que dice "Total $542.555". Leído
// como un texto solo, ese total gana siempre —"total" es la palabra que más pesa— y se
// registraba como transferido lo que nosotros reclamábamos. Pasó con Ruggieri (mandó el
// comprobante de la 964 y se anotaron dos facturas) y con Refinería (un cobro de $426.530
// que no existió).
//
// Se sacan los renglones citados (">") y también nuestro recordatorio cuando llega citado
// sin esa marca, que es lo que hace Outlook. El encabezado de un reenvío se queda.
const RECORDATORIO_NUESTRO = /Les\s+enviamos\s+el\s+detalle\s+de\s+(?:los|el)\s+comprobantes?\s+que[\s\S]*?(?:Administraci[oó]n\s*[—–-]+\s*Xavia|$)/gi;

export function separarCitas(texto: string): { propio: string; citado: string } {
  const propio: string[] = [];
  const citado: string[] = [];
  for (const l of String(texto || '').split(/\r?\n/)) (/^\s*>/.test(l) ? citado : propio).push(l);
  const limpio = propio.join('\n').replace(RECORDATORIO_NUESTRO, (bloque) => { citado.push(bloque); return ' '; });
  return { propio: limpio, citado: citado.join('\n') };
}

// El mismo texto, para la IA: lo citado va igual —ayuda a entender de qué se habla— pero
// aparte y dicho, para que no tome de ahí el importe.
export function textoConCitasMarcadas(texto: string): string {
  const { propio, citado } = separarCitas(texto);
  if (!citado.trim()) return propio;
  return `${propio.trim()}\n\n[LO QUE SIGUE ES HISTORIAL CITADO, NO ES EL AVISO. Los importes y totales de acá son lo que Xavia reclamaba o pagos anteriores: NO los uses como importe de este pago.]\n${citado}`;
}

export function parsearAvisoPago(texto: string): AvisoPago {
  const t = separarCitas(texto).propio;
  const { comprobantes, propios } = numerosDeComprobanteDeTexto(t);

  // Los números de comprobante tienen forma de importe si se los mira de reojo. Se saca de
  // la búsqueda de importes cualquier número que sea parte de un comprobante detectado.
  let limpio = t;
  for (const c of comprobantes) {
    const [, pv, nro] = c.split('-');
    limpio = limpio.replace(new RegExp(`\\b[ABCEM]?[\\s-]?0*${Number(pv)}[\\s-]0*${Number(nro)}\\b`, 'g'), ' ');
  }
  // Los CUIT también: 30-71840929-9 no es un importe.
  limpio = limpio.replace(/\b\d{2}-?\d{8}-?\d\b/g, ' ');
  // Y el número del propio aviso, por el mismo motivo. Se saca por el texto exacto que se
  // encontró, sin armar una expresión regular con el rótulo: una regex construida a partir de
  // texto ajeno es una forma silenciosa de romperse con el primer aviso que traiga un
  // paréntesis.
  for (const p of propios) limpio = limpio.split(p).join(' ');

  const candidatos = importesConContexto(limpio);
  const importesEncontrados = [...new Set(candidatos.map(c => c.valor))].sort((a, b) => b - a);

  const esRetencion = (ctx: string) => CLAVES_RETENCION.some(k => ctx.includes(sinAcentos(k)));
  // ── TODAS las retenciones, sumadas ──────────────────────────────────────────────
  //
  // Antes se tomaba la primera y nada mas. Una orden de pago de Rosental discrimina dos
  // —"RET. GANANCIAS 8.476" y "RET. SUSS 6.478"— y quedarse con una sola deja la cobranza
  // $6.478 corta: en Xubio la cobranza se arma como importe + retencion (ver lib/cobros.ts),
  // asi que una retencion que falta es una factura que queda sin cancelar del todo.
  const retenciones = candidatos.filter(c => esRetencion(c.contexto));
  const retencion = retenciones.reduce((a, c) => a + c.valor, 0);
  const sinRetencion = candidatos.filter(c => !esRetencion(c.contexto));

  // El importe pagado: primero el que esté pegado a una palabra de "neto/total a pagar"
  // (sin ser una retención), y si ninguno lo está, el más grande que no sea retención. El
  // más grande funciona porque el neto de una orden de pago es casi siempre el número
  // mayor del aviso; por eso igual se devuelven todos, para poder corregir.
  let elegido: number | null = null;

  // ── El neto, deducido de la forma de la orden de pago ──────────────────────────────
  //
  // Una orden de pago dice tres cosas: el total de las facturas que aplica, las retenciones,
  // y el valor con el que paga la diferencia (una transferencia, un cheque, un e-cheq).
  //
  //   FACTURA 00002-00001007   358.420      TOTAL      715.819
  //   FACTURA 00002-00001018   357.399      RET. GAN.    8.476
  //                                         RET. SUSS    6.478
  //                                         E-CHEQ     700.865
  //
  // Lo que hay que registrar es 700.865 con 14.954 de retencion, no 715.819: el total ya
  // incluye las retenciones, y en Xubio la cobranza se arma sumandolas de nuevo (importe +
  // retencion), asi que tomar el total las cuenta dos veces.
  //
  // La palabra clave no alcanza para distinguirlos —el total esta rotulado "TOTAL", que es
  // justo la primera clave de la lista— pero la ARITMETICA si: si hay dos importes y uno es
  // el otro menos las retenciones, el chico es el neto y el grande es el total. Eso no
  // depende de como rotule el cliente su planilla.
  if (retencion > 0) {
    const neto = sinRetencion.find((c) => sinRetencion.some((t) => Math.abs(t.valor - (c.valor + retencion)) < 1));
    if (neto) elegido = neto.valor;
  }

  if (elegido === null) for (const clave of CLAVES_TOTAL) {
    const k = sinAcentos(clave);
    const hit = candidatos.find(c => c.contexto.includes(k) && !esRetencion(c.contexto));
    if (hit) { elegido = hit.valor; break; }
  }
  if (elegido === null) {
    elegido = sinRetencion.length ? Math.max(...sinRetencion.map(c => c.valor)) : null;
  }

  return {
    importe: elegido,
    fecha: fechaDeTexto(t),
    comprobantes,
    importesEncontrados,
    retencion: retencion > 0 ? retencion : null,
  };
}
