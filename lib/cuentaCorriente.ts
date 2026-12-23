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
  excluido?: boolean;
}

export interface CobroCuenta {
  id: string;
  fecha: string;
  importe: number;
  comprobantes: string[];   // las facturas que paga, si alguien lo dijo
  // Cargado antes de esta fecha. Un cheque diferido tiene fecha posterior a la carga, y lo
  // que decide si una marca de saldada ya lo contemplaba es cuándo se cargó.
  cargadoEl: string;
  etiqueta: string;
  oculto?: boolean;
}

export interface ResultadoCuenta {
  // Por clave de factura: lo que hay que mostrar como ajuste y como saldada.
  ajuste: Map<string, number>;
  saldada: Map<string, number>;
  abiertas: number;
  // Qué separa el saldo de las facturas abiertas. `monto` positivo = a favor del cliente.
  // La suma de los montos es exactamente (abiertas − saldo).
  motivos: { monto: number; texto: string }[];
}

export function cuentaCorriente(
  { facturas, notas, cobros }: { facturas: FacturaCuenta[]; notas: NotaCuenta[]; cobros: CobroCuenta[] },
): ResultadoCuenta {
  const vivas = facturas.filter((f) => !f.excluido);
  const porClave = new Map(vivas.map((f) => [claveComprobante(f.numero), f]));
  const claves = (c: CobroCuenta) =>
    [...new Set(c.comprobantes.map(claveComprobante))].filter((k) => porClave.has(k));

  const cobrosVivos = cobros.filter((c) => !c.oculto);
  const pagadas = new Set(cobros.flatMap(claves));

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
    const resto = falta > 0
      ? consumir(falta, sueltas.filter((s) => s.resta > 0 && s.n.fecha >= f.fecha))
      : falta;
    if (resto) ajuste.set(k, resto);
  }

  // ── Saldadas a mano: solo lo que ningún cobro ni nota explica ──────────────────────
  const sinAsignar = cobrosVivos.filter((c) => !claves(c).length).map((c) => ({ c, resta: num(c.importe) }));
  const saldada = new Map<string, number>();
  for (const f of recientes) {
    const k = claveComprobante(f.numero);
    if (!f.saldadaEl || pagadas.has(k)) continue;
    const marca = f.saldadaEl;
    let falta = consumir(num(f.importe), sinAsignar.filter((s) => s.resta > 0 && s.c.cargadoEl <= marca));
    falta = consumir(falta, sueltas.filter((s) => s.resta > 0 && s.n.fecha >= f.fecha && s.n.fecha <= marca));
    if (falta > 0) saldada.set(k, falta);
  }

  const abiertas = vivas
    .filter((f) => !f.saldadaEl && !pagadas.has(claveComprobante(f.numero)))
    .reduce((a, f) => a + num(f.importe), 0);

  // ── Lo que no cierra, con nombre ───────────────────────────────────────────────────
  const motivos: ResultadoCuenta['motivos'] = [];
  for (const s of sueltas) {
    if (s.resta > 0) motivos.push({ monto: s.resta, texto: `La nota de crédito ${s.n.numero} (${dia(s.n.fecha)}) no dice de qué factura es: ${$(s.resta)} a favor del cliente que no se descuentan de ninguna.` });
  }
  for (const s of sinAsignar) {
    if (s.resta > 0) motivos.push({ monto: s.resta, texto: `${s.c.etiqueta} no está asignado a ninguna factura: sobran ${$(s.resta)}.` });
  }
  for (const [k, cred] of acreditado) {
    const f = porClave.get(k)!;
    const extra = cred - num(f.importeFactura);
    if (extra > 0) motivos.push({ monto: extra, texto: `Las notas de crédito de ${f.numero} suman ${$(extra)} más que la factura.` });
  }

  // Cobros y facturas se agrupan por lo que comparten: dos cobros sobre la misma factura
  // son un solo problema, y mirarlos por separado no diría cuál sobra.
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
    const cobrado = [...grupo].filter((c) => !c.oculto).reduce((a, c) => a + num(c.importe), 0);
    const debido = [...ks].reduce((a, k) => a + num(porClave.get(k)!.importe), 0);
    const dif = cobrado - debido;
    if (!dif) continue;
    const quienes = [...grupo].map((c) => c.etiqueta + (c.oculto ? ' (sacado de la cuenta)' : '')).join(' + ');
    const cuales = [...ks].map((k) => porClave.get(k)!.numero).join(', ');
    motivos.push({
      monto: dif,
      texto: `${quienes} contra ${cuales}, que ${ks.size === 1 ? 'vale' : 'suman'} ${$(debido)}: `
        + (dif > 0 ? `se cobraron ${$(dif)} de más${grupo.size > 1 ? ' (¿un pago cargado dos veces?)' : ''}.` : `faltan ${$(dif)}.`),
    });
  }
  motivos.sort((a, b) => Math.abs(b.monto) - Math.abs(a.monto));
  return { ajuste, saldada, abiertas, motivos };
}
