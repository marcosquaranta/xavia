// ── Probar el lector de avisos de pago ───────────────────────────────────────────────
//
// Los clientes avisan que pagaron con formatos que no se parecen entre si: una orden de pago
// de Rosental, una captura de MODO, un WhatsApp escrito a mano. Cada formato nuevo que entra
// toca el mismo archivo (lib/avisosPago.ts), y arreglar uno es la forma mas facil de romper
// otro — el aviso que se rompe no avisa, solo entra con el importe equivocado.
//
// Asi que cada formato que aparece deja un caso aca. Para correrlo:
//
//   npx tsx scripts/probar-avisos-pago.ts
//
// No prueba la lectura con IA (lib/extraerAvisoIA.ts): eso necesita la clave y cuesta plata.
// Esto es el camino por patrones, que es el que resuelve la mayoria y es gratis.

import { parsearAvisoPago } from '../lib/avisosPago';

const casos: { nombre: string; texto: string; espera: { importe: number | null; retencion: number | null; comprobantes?: string[] } }[] = [
  {
    nombre: 'orden de pago Rosental (dos retenciones + e-cheq)',
    texto: `ROSENTAL S.A.
ORDEN DE PAGO 00001-01115235   Fecha: 02/12/2026
FACTURA 00002-00001007 358.420,00
FACTURA 00002-00001018 357.399,00
TOTAL 715.819,00
RET. GANANCIAS 8.476,00
RET. SUSS 6.478,00
E-CHEQ 700.865,00`,
    espera: { importe: 700865, retencion: 14954, comprobantes: ['A-00002-00001007', 'A-00002-00001018'] },
  },
  {
    nombre: 'retencion antes del neto, una sola linea',
    texto: 'Retención 34680. Total transferido 1249320',
    espera: { importe: 1249320, retencion: 34680 },
  },
  {
    nombre: 'transferencia simple sin retencion',
    texto: 'Buenas, te transferí 500000 por las facturas A-00002-00000849 y A 00002 00000851.',
    espera: { importe: 500000, retencion: null, comprobantes: ['A-00002-00000849', 'A-00002-00000851'] },
  },
  {
    nombre: 'aviso con IIBB',
    texto: 'Pago factura A-00005-00001234 por $ 1.284.000,00 menos retención de IIBB $ 23.112,00. Neto a pagar $ 1.260.888,00',
    espera: { importe: 1260888, retencion: 23112 },
  },
  {
    nombre: 'sin importe reconocible',
    texto: 'Hola, ya te pagamos lo del mes. Saludos.',
    espera: { importe: null, retencion: null },
  },
];

let fallas = 0;
for (const c of casos) {
  const r = parsearAvisoPago(c.texto);
  const malImporte = r.importe !== c.espera.importe;
  const malRet = (r.retencion ?? null) !== c.espera.retencion;
  const malComp = c.espera.comprobantes && JSON.stringify(r.comprobantes) !== JSON.stringify(c.espera.comprobantes);
  if (malImporte || malRet || malComp) {
    fallas++;
    console.log(`FALLA — ${c.nombre}`);
    console.log('  esperaba', JSON.stringify(c.espera));
    console.log('  dio     ', JSON.stringify({ importe: r.importe, retencion: r.retencion, comprobantes: r.comprobantes }));
  } else {
    console.log(`ok — ${c.nombre}`);
  }
}
console.log(fallas ? `${fallas} fallas` : 'todos bien');
