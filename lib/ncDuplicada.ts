import { readSheet, appendRowObj, updateRow, asegurarHoja } from './sheets';

// ── Que no salgan dos notas de crédito por lo mismo ───────────────────────────────────
//
// Pasó tres veces, siempre igual:
//
//  · 30-nov-2026 — tres filas con el número A-00002-00000073 sobre A-00002-00001055.
//  · 12-dic-2026 — Refinería, A-82 y A-83 por $112.710 cada una, 52 segundos de diferencia.
//  · 17-dic-2026 — La Gallega sobre A-00002-00001092, $117.589,8 por duplicado.
//
// El mecanismo es siempre el mismo y no es un descuido de nadie: emitir una NC lleva varias
// llamadas a Xubio en fila y la función tiene 60 segundos. Cuando Xubio tarda, el pedido se
// corta DESPUÉS de que la nota salió pero ANTES de que la app la registre. La pantalla dice
// "no se pudo emitir" —y desde donde mira, es verdad— así que se aprieta de nuevo. La
// segunda sale igual de bien que la primera.
//
// Por eso la marca se escribe ANTES de llamar a Xubio. Si la función se muere en el medio,
// la marca ya está, y el segundo intento se encuentra con ella. Registrar después nunca iba
// a servir: el caso que hay que atajar es justamente aquel en el que no se llega a registrar.
//
// ── Por qué una ventana de tiempo y no un bloqueo para siempre ──────────────────────
//
// Dos notas de crédito sobre la misma factura pueden ser legítimas: se acredita una cosa el
// martes y otra el jueves. Lo que NO puede ser legítimo es una segunda a los diez minutos de
// la primera. Media hora separa limpiamente las dos situaciones, así que no hace falta
// ningún botón de "sí, igual emitila": nada que alguien quiera hacer de verdad queda
// bloqueado, y el reintento a ciegas no pasa.
export const HOJA_INTENTOS = 'NotasCreditoIntentos';
export const HEADERS_INTENTOS = [
  'token', 'numero_factura', 'fecha_hora', 'usuario', 'resultado', 'numero_nc', 'detalle',
];
interface FilaIntento {
  token: string; numero_factura: string; fecha_hora: string; usuario: string;
  resultado: string; numero_nc: string; detalle: string;
}

export const VENTANA_MINUTOS = 30;

// Las dos escrituras del mismo comprobante no siempre escriben el número igual (con ceros,
// sin ceros, con o sin letra). Se compara por los dígitos, que es lo único que no cambia.
const clave = (n: any) => String(n || '').replace(/\D/g, '');

const minutosDesde = (iso: string): number => {
  const t = Date.parse(iso);
  if (isNaN(t)) return Infinity;
  return (Date.now() - t) / 60000;
};

export type Reserva = { ok: true; token: string } | { ok: false; error: string };

export async function reservarNC(numeroFactura: string, usuario: string): Promise<Reserva> {
  const k = clave(numeroFactura);
  // Sin número de factura no hay contra qué comparar. No se bloquea: se deja pasar, porque
  // frenar una emisión buena es peor que no atajar un caso que ni siquiera sabemos si existe.
  if (!k) return { ok: true, token: '' };

  await asegurarHoja(HOJA_INTENTOS, HEADERS_INTENTOS);
  const previos = await readSheet<FilaIntento>(HOJA_INTENTOS).catch(() => [] as FilaIntento[]);
  const reciente = previos.find((p) => clave(p.numero_factura) === k && minutosDesde(String(p.fecha_hora)) < VENTANA_MINUTOS);

  if (reciente) {
    const hace = Math.max(1, Math.round(minutosDesde(String(reciente.fecha_hora))));
    const salio = String(reciente.resultado) === 'ok';
    return {
      ok: false,
      error: salio
        ? `Ya se emitió una nota de crédito sobre ${numeroFactura} hace ${hace} minuto(s)`
          + `${reciente.numero_nc ? ` (${reciente.numero_nc})` : ''}`
          + `, por ${reciente.usuario || 'otro usuario'}. No se emite otra: mirá en Xubio antes de insistir.`
        : `Hace ${hace} minuto(s) se mandó una nota de crédito sobre ${numeroFactura} y no se sabe cómo terminó`
          + ` (el pedido se cortó). Lo más probable es que Xubio SÍ la haya emitido. Mirá en Xubio antes de`
          + ` reintentar: si salió, emitir de nuevo deja dos notas y ninguna de las dos se puede borrar.`,
    };
  }

  const token = `NC-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await appendRowObj(HOJA_INTENTOS, {
    token, numero_factura: String(numeroFactura), fecha_hora: new Date().toISOString(),
    usuario: String(usuario || ''), resultado: '', numero_nc: '', detalle: '',
  });
  return { ok: true, token };
}

// Cierra la marca con lo que pasó. Que falle no rompe nada: una marca sin cerrar se lee como
// "no se sabe cómo terminó", que es el estado más conservador de los tres.
export async function cerrarNC(token: string, resultado: 'ok' | 'error', numeroNC = '', detalle = ''): Promise<void> {
  if (!token) return;
  await updateRow(HOJA_INTENTOS, 'token', token, {
    resultado, numero_nc: numeroNC, detalle: String(detalle || '').slice(0, 300),
  }).catch(() => false);
}
