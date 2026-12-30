// ── ¿El cobro cierra con sus facturas? ───────────────────────────────────────────────
//
// Marcos, 30-dic-2026: "los cobros están medios cruzados". En La Reina había dos cobros que
// juntaban siete órdenes de pago y no daban con sus facturas. Los dos se cargaron a mano, con
// la retención mal: uno sin ella y otro sumada arriba del total. La pantalla no lo dijo
// porque comparaba el importe con las facturas SIN contar la retención.
//
// La cuenta es una sola: lo que entró + lo que retuvieron = lo que valen las facturas. Va acá
// para que la carga a mano y la bandeja la hagan igual y la digan igual.

const $ = (n: number) => '$' + Math.round(Math.abs(n)).toLocaleString('es-AR');
const num = (v: any) => Math.round(Number(v) || 0);

// Positivo: se cobró de más. Negativo: falta. Hasta $2 es el redondeo de los centavos.
export function diferenciaDeCobro(importe: any, retencion: any, facturas: number): number {
  const d = num(importe) + num(retencion) - num(facturas);
  return Math.abs(d) <= 2 ? 0 : d;
}

// Lo que tiene que haber entrado al banco para cancelar esas facturas.
export function importeQueCancela(facturas: number, retencion: any): number {
  return Math.max(0, num(facturas) - num(retencion));
}

// Lo que va en el cartel de confirmación. Vacío si no hay nada que avisar.
export function advertenciaDeCobro({ importe, retencion, facturas, pctRetencion = 0 }: {
  importe: any; retencion: any; facturas: number; pctRetencion?: number;
}): string {
  if (!(facturas > 0)) return '';
  const avisos: string[] = [];
  const d = diferenciaDeCobro(importe, retencion, facturas);
  if (d) {
    const con = num(retencion) > 0 ? ' con la retención' : '';
    avisos.push(`NO CIERRA: las facturas suman ${$(facturas)} y estás cargando ${$(num(importe) + num(retencion))}${con}. ${d > 0 ? 'Sobran' : 'Faltan'} ${$(d)}.`);
  }
  if (pctRetencion > 0 && !(num(retencion) > 0)) {
    avisos.push('Este cliente te retiene y no pusiste retención. El importe tiene que ser lo que entró al banco, y la retención va aparte.');
  }
  return avisos.map((a) => `⚠ ${a}`).join('\n\n');
}
