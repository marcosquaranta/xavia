// ── La cuenta corriente de un cliente, sin contar nada dos veces ─────────────────────
//
// Marcos, 23-dic-2026: "yo quiero poder mirar la app y que refleje lo correcto". El libro
// mayor de Poly decía $233.200 y las facturas abiertas sumaban $1.622.500. No era una
// diferencia de criterio: la cuenta estaba mal por cuatro motivos, y ninguno era de Poly.
//
//  1. Las notas de crédito vienen de Xubio en NEGATIVO y el mayor las restaba: sumaban.
//  2. Además ya estaban descontadas del importe de su factura.
//  3. Una factura "saldada a mano" restaba entera, y el cobro de Xubio que la había pagado
//     también. La marca dice "esto ya se cobró": no es plata aparte del cobro.
//  4. Un cobro registrado en la app que no está en la foto de Xubio —porque es de hoy, o
//     porque allá lo borraron— no aparecía, y sus facturas figuraban cobradas igual.
//
// La regla: los DOCUMENTOS (facturas, notas, cobros) van por su importe real, y lo que NO
// es un documento (ajuste, marca de saldada) lleva solo lo que ningún documento explica.
//
// Con eso el saldo da lo mismo que las facturas abiertas, salvo por lo que de verdad no
// cierra: un cobro anotado dos veces, una nota sin factura. Eso no se tapa: se nombra.

import { claveComprobante } from './comprobantes';

const num = (v: any) => Math.round(Number(v) || 0);
const $ = (n: number) => '$' + Math.round(Math.abs(n)).toLocaleString('es-AR');
const diasEntre = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;
const dia = (f: string) => { const [, m, d] = String(f || '').split('-'); return d ? `${d}/${m}` : f; };

export interface FacturaCuenta {
  numero: string;
  fecha: string;
  importeFactura: number;   // lo que dice el comprobante
  importe: number;          // lo que hay que cobrar
  // Cuándo se la dio por saldada a mano. Vacío = no está marcada.
  saldadaEl?: string;
  excluido?: boolean;
}

export interface NotaCuenta {
  numero: string;
  fecha: string;
  importe: number;          // positivo: lo que se le acreditó
  factura: string;          // a qué factura va; vacío = no se sabe
  sugerida?: string;        // la que dice una fila que no cuenta (anulada acá, viva en Xubio)
  excluido?: boolean;
}

export interface CobroCuenta {
  id: string;
  fecha: string;
  importe: number;
  comprobantes: string[];   // las facturas que paga, si alguien lo dijo
  parciales?: { factura: string; importe: number }[]; // y las que paga solo en parte
  // Cargado antes de esta fecha. Un cheque diferido tiene fecha posterior a la carga, y lo
  // que decide si una marca de saldada ya lo contemplaba es cuándo se cargó.
  cargadoEl: string;
  etiqueta: string;
  oculto?: boolean;
}

// Una nota sin factura, descontada sola de una factura abierta.
export interface NotaAplicada { nota: string; fecha: string; factura: string; importe: number }

export interface ResultadoCuenta {
  // Las notas sin factura que se descuentan de lo que está abierto.
  aplicadas: NotaAplicada[];
  // Por clave de factura: lo que hay que mostrar como ajuste y como saldada.
  ajuste: Map<string, number>;
  saldada: Map<string, number>;
  abiertas: number;
  // Qué separa el saldo de las facturas abiertas. `monto` positivo = a favor del cliente.
  // La suma de los montos es exactamente (abiertas − saldo).
  // `cargadoEl`: cuándo se cargó el último cobro del grupo, si la diferencia es de un cobro.
  motivos: { monto: number; texto: string; cargadoEl?: string }[];
}

export function cuentaCorriente(
  { facturas, notas, cobros, aplicarDesde = '' }: {
    facturas: FacturaCuenta[]; notas: NotaCuenta[]; cobros: CobroCuenta[];
    // Las notas anteriores a esta fecha no se descuentan de nada: su factura puede haber
    // quedado fuera de la ventana y no hay cómo saber si ya se usó.
    aplicarDesde?: string;
  },
): ResultadoCuenta {
  const vivas = facturas.filter((f) => !f.excluido);
  const porClave = new Map(vivas.map((f) => [claveComprobante(f.numero), f]));
  const claves = (c: CobroCuenta) =>
    [...new Set(c.comprobantes.map(claveComprobante))].filter((k) => porClave.has(k));

  const cobrosVivos = cobros.filter((c) => !c.oculto);
  const pagadas = new Set(cobros.flatMap(claves));
  // Lo pagado a cuenta de cada factura, y cuánto de cada cobro se fue en eso.
  const aCuenta = new Map<string, number>();
  const enParciales = (c: CobroCuenta) => (c.parciales || [])
    .filter((p) => porClave.has(claveComprobante(p.factura))).reduce((a, p) => a + num(p.importe), 0);
  for (const c of cobrosVivos) for (const p of c.parciales || []) {
    const k = claveComprobante(p.factura);
    if (porClave.has(k)) aCuenta.set(k, (aCuenta.get(k) || 0) + num(p.importe));
  }
  const debe = (f: FacturaCuenta) => Math.max(0, num(f.importe) - (aCuenta.get(claveComprobante(f.numero)) || 0));

  // ── Notas: las que tienen factura y las sueltas ────────────────────────────────────
  const acreditado = new Map<string, number>();
  const sueltas: { n: NotaCuenta; resta: number }[] = [];
  for (const n of notas) {
    if (n.excluido) continue;
    const k = claveComprobante(n.factura);
    if (k && porClave.has(k)) acreditado.set(k, (acreditado.get(k) || 0) + num(n.importe));
    else sueltas.push({ n, resta: num(n.importe) });
  }

  // Consume de `fuentes` hasta cubrir `falta`; primero la de importe exacto, que casi
  // seguro es la que corresponde. Devuelve lo que quedó sin cubrir.
  const consumir = <T extends { resta: number }>(falta: number, fuentes: T[]): number => {
    const exacta = fuentes.find((f) => f.resta > 0 && Math.abs(f.resta - falta) <= 100);
    for (const f of exacta ? [exacta, ...fuentes] : fuentes) {
      if (falta <= 0) break;
      const usa = Math.min(falta, f.resta);
      f.resta -= usa;
      falta -= usa;
    }
    return falta;
  };

  // ── Las notas sin factura se descuentan solas ──────────────────────────────────────
  //
  // Marcos, 27-dic-2026: "que las NC se apliquen siempre". Restarlas todas a ciegas daría
  // de menos: casi todas son viejas y el cliente ya las descontó al pagar. Entonces primero
  // se saca lo que ya se usó (ajustes, saldadas, pagos que vinieron cortos justo por esa
  // plata) y lo que queda baja las facturas abiertas. El orden:
  //   1. la que vale lo mismo que una factura abierta la anula: es de esa y de ninguna otra;
  //   2. lo ya usado;
  //   3. el resto, más abajo.
  const libre = new Map(vivas
    .filter((f) => !f.saldadaEl && !pagadas.has(claveComprobante(f.numero)))
    .map((f) => [claveComprobante(f.numero), debe(f)]));
  const aplicadas: NotaAplicada[] = [];
  const aplicar = (s: { n: NotaCuenta; resta: number }, f?: FacturaCuenta) => {
    const k = claveComprobante(f?.numero);
    const usa = Math.min(s.resta, libre.get(k) || 0);
    if (!f || usa <= 0) return;
    s.resta -= usa;
    libre.set(k, libre.get(k)! - usa);
    aplicadas.push({ nota: s.n.numero, fecha: s.n.fecha, factura: f.numero, importe: usa });
  };
  for (const s of sueltas) {
    if (s.n.fecha < aplicarDesde) continue;
    aplicar(s, vivas.find((f) => f.fecha <= s.n.fecha && Math.abs((libre.get(claveComprobante(f.numero)) || 0) - s.resta) <= 2));
  }

  // De la más nueva a la más vieja: lo suelto que se conoce es lo más reciente.
  const recientes = [...vivas].sort((a, b) => b.fecha.localeCompare(a.fecha));

  // ── Ajustes: la parte que una nota suelta ya explica no se repite ──────────────────
  const ajuste = new Map<string, number>();
  for (const f of recientes) {
    const k = claveComprobante(f.numero);
    const cred = acreditado.get(k) || 0;
    const bruto = num(f.importeFactura);
    const falta = Math.max(0, bruto - cred) - num(f.importe);
    if (!falta) continue;
    // La de importe casi igual puede ser de unos días antes: la nota y la refacturación se
    // cruzan (La Gallega, nota 58 del 5/11 y factura 996 del 9/11).
    const gemela = sueltas.find((s) => Math.abs(s.resta - falta) <= 100 && diasEntre(s.n.fecha, f.fecha) <= 15);
    const resto = falta > 0
      ? consumir(falta, gemela ? [gemela] : sueltas.filter((s) => s.resta > 0 && s.n.fecha >= f.fecha))
      : falta;
    if (resto) ajuste.set(k, resto);
  }

  // ── Saldadas a mano: solo lo que ningún cobro ni nota explica ──────────────────────
  const sinAsignar = cobrosVivos.filter((c) => !claves(c).length).map((c) => ({ c, resta: num(c.importe) - enParciales(c) }));
  const saldada = new Map<string, number>();
  for (const f of recientes) {
    const k = claveComprobante(f.numero);
    if (!f.saldadaEl || pagadas.has(k)) continue;
    const marca = f.saldadaEl;
    let falta = consumir(debe(f), sinAsignar.filter((s) => s.resta > 0 && s.c.cargadoEl <= marca));
    falta = consumir(falta, sueltas.filter((s) => s.resta > 0 && s.n.fecha >= f.fecha && s.n.fecha <= marca));
    if (falta > 0) saldada.set(k, falta);
  }

  // ── Cobros y facturas agrupados por lo que comparten ───────────────────────────────
  //
  // Dos cobros sobre la misma factura son un solo problema, y mirarlos por separado no
  // diría cuál sobra.
  const grupos: { ks: Set<string>; cobros: CobroCuenta[]; dif: number }[] = [];
  const visto = new Set<string>();
  for (const k0 of pagadas) {
    if (visto.has(k0)) continue;
    const ks = new Set([k0]);
    const grupo = new Set<CobroCuenta>();
    for (let creció = true; creció;) {
      creció = false;
      for (const c of cobros) {
        if (grupo.has(c) || !claves(c).some((k) => ks.has(k))) continue;
        grupo.add(c); claves(c).forEach((k) => ks.add(k)); creció = true;
      }
    }
    ks.forEach((k) => visto.add(k));
    const cobrado = [...grupo].filter((c) => !c.oculto).reduce((a, c) => a + num(c.importe) - enParciales(c), 0);
    const debido = [...ks].reduce((a, k) => a + debe(porClave.get(k)!), 0);
    grupos.push({ ks, cobros: [...grupo], dif: cobrado - debido });
  }

  // Un pago que vino corto justo por lo que valen una o más notas: el cliente ya la usó.
  for (const g of grupos) {
    if (g.dif >= 0) continue;
    const desdeG = [...g.ks].map((k) => porClave.get(k)!.fecha).sort()[0];
    const hastaG = g.cobros.map((c) => (c.cargadoEl > c.fecha ? c.cargadoEl : c.fecha)).sort().pop() || '';
    const cand = sueltas.filter((s) => s.resta > 0 && s.n.fecha >= desdeG && s.n.fecha <= hastaG);
    // Todas las combinaciones, prefiriendo la de menos notas. Hasta 10: más que eso no pasa.
    let usadas: typeof cand = [];
    for (let bits = 1; cand.length <= 10 && bits < 1 << cand.length; bits++) {
      const xs = cand.filter((_, i) => bits & (1 << i));
      if (usadas.length && xs.length >= usadas.length) continue;
      if (Math.abs(xs.reduce((a, s) => a + s.resta, 0) + g.dif) <= 100) usadas = xs;
    }
    for (const s of usadas) { g.dif += s.resta; s.resta = 0; }
  }

  // Lo que queda baja las facturas abiertas: primero la que alguien anotó, después la
  // última emitida antes de la nota donde entra entera, y si no entra en ninguna, se
  // reparte. Solo queda suelta si el cliente no debe nada: ahí es saldo a favor.
  for (const s of [...sueltas].sort((a, b) => a.n.fecha.localeCompare(b.n.fecha))) {
    if (s.resta <= 0 || s.n.fecha < aplicarDesde) continue;
    aplicar(s, porClave.get(claveComprobante(s.n.sugerida)));
    const previas = recientes.filter((f) => f.fecha <= s.n.fecha);
    const posteriores = recientes.filter((f) => f.fecha > s.n.fecha).reverse();
    aplicar(s, previas.find((f) => (libre.get(claveComprobante(f.numero)) || 0) >= s.resta));
    for (const f of [...previas, ...posteriores]) aplicar(s, f);
  }

  const abiertas = [...libre.values()].reduce((a, n) => a + n, 0);

  // ── Lo que no cierra, con nombre ───────────────────────────────────────────────────
  const motivos: ResultadoCuenta['motivos'] = [];
  for (const s of sueltas) {
    if (s.resta > 0) motivos.push({ monto: s.resta, texto: `La nota de crédito ${s.n.numero} (${dia(s.n.fecha)}) no dice de qué factura es y no hay ninguna abierta donde descontarla: ${$(s.resta)} a favor del cliente.` });
  }
  for (const s of sinAsignar) {
    if (s.resta > 0) motivos.push({ monto: s.resta, texto: `${s.c.etiqueta} no está asignado a ninguna factura: sobran ${$(s.resta)}.` });
  }
  for (const [k, cred] of acreditado) {
    const f = porClave.get(k)!;
    const extra = cred - num(f.importeFactura);
    if (extra > 0) motivos.push({ monto: extra, texto: `Las notas de crédito de ${f.numero} suman ${$(extra)} más que la factura.` });
  }

  for (const { ks, cobros: delGrupo, dif } of grupos) {
    if (!dif) continue;
    const grupo = new Set(delGrupo);
    const debido = [...ks].reduce((a, k) => a + debe(porClave.get(k)!), 0);
    const quienes = [...grupo].map((c) => c.etiqueta + (c.oculto ? ' (sacado de la cuenta)' : '')).join(' + ');
    const cuales = [...ks].map((k) => porClave.get(k)!.numero).join(', ');
    motivos.push({
      monto: dif,
      cargadoEl: delGrupo.map((c) => c.cargadoEl).sort().pop() || '',
      texto: `${quienes} contra ${cuales}, que ${ks.size === 1 ? 'vale' : 'suman'} ${$(debido)}: `
        + (dif > 0 ? `se cobraron ${$(dif)} de más${grupo.size > 1 ? ' (¿un pago cargado dos veces?)' : ''}.` : `faltan ${$(dif)}.`),
    });
  }
  motivos.sort((a, b) => Math.abs(b.monto) - Math.abs(a.monto));
  return { ajuste, saldada, abiertas, aplicadas, motivos };
}
