import { readSheet, appendRowObj, updateRow, asegurarHoja } from './sheets';

// ── Un turno para facturar: la misma venta no la emiten dos pedidos a la vez ─────────
//
// 29-dic-2026, La Reina: el reparto confirmó Funes, Oroño y San Martín con 3 segundos entre
// una y otra. Cada confirmación factura todo lo pendiente del cliente en ese día, y las tres
// leyeron la hoja antes de que ninguna hubiera marcado nada. Salieron la 1117 (las tres
// sucursales), la 1118 (dos de ellas, otra vez) y la 1119 (una, otra vez).
//
// El control contra Xubio (ver facturaDuplicada.ts) no lo ve: compara importes, y acá los
// tres eran distintos. Lo que se repite es la VENTA, así que el turno se saca por venta.
//
// Cómo funciona: antes de emitir se agrega una fila con las ventas que se van a facturar y
// se relee la hoja. Google agrega las filas de a una, así que el orden de las filas es un
// orden que todos ven igual: por cada venta, gana la primera que la pidió.
export const HOJA_TURNOS = 'EmisionTurnos';
export const HEADERS_TURNOS = ['token', 'fecha_hora', 'ventas', 'estado', 'emitidas'];

export interface FilaTurno {
  token: string; fecha_hora: string; ventas: string; estado: string; emitidas: string;
}

// Un turno abierto se respeta un poco más que lo que puede durar una función (300 s). Si la
// corrida murió, pasado ese rato la venta se vuelve a poder facturar.
export const MINUTOS_ABIERTO = 6;
// Y lo ya emitido se recuerda un rato: el celular reenvía una confirmación que no contestó, y
// ese reenvío vuelve a poner en PENDIENTE una venta que recién se facturó.
export const MINUTOS_EMITIDA = 15;

export interface Turno {
  token: string;
  mias: Set<string>;
  enCurso: Set<string>;
  // id_venta → número de la factura con la que ya salió
  yaEmitidas: Map<string, string>;
}

const ids = (s: any) => String(s || '').split(/\s+/).filter(Boolean);

function leerEmitidas(s: any): Record<string, string> {
  try { const o = JSON.parse(String(s || '{}')); return o && typeof o === 'object' ? o : {}; } catch { return {}; }
}

// La cuenta sola, sin leer ni escribir nada.
export function repartirTurnos(filas: FilaTurno[], token: string, pedidas: string[], ahora: number): Turno {
  const pos = filas.findIndex((f) => String(f.token) === token);
  // Si la fila propia no aparece no se sabe en qué orden quedó: no se emite nada.
  if (pos < 0) return { token, mias: new Set(), enCurso: new Set(pedidas), yaEmitidas: new Map() };

  const enCurso = new Set<string>();
  const yaEmitidas = new Map<string, string>();
  for (const f of filas.slice(0, pos)) {
    const t = Date.parse(String(f.fecha_hora));
    const min = Number.isFinite(t) ? (ahora - t) / 60000 : Infinity;
    if (String(f.estado) === 'cerrado') {
      if (min > MINUTOS_EMITIDA) continue;
      for (const [id, numero] of Object.entries(leerEmitidas(f.emitidas))) yaEmitidas.set(id, String(numero));
    } else if (min <= MINUTOS_ABIERTO) {
      for (const id of ids(f.ventas)) enCurso.add(id);
    }
  }
  const mias = new Set(pedidas.filter((id) => !enCurso.has(id) && !yaEmitidas.has(id)));
  return { token, mias, enCurso, yaEmitidas };
}

export async function tomarTurno(ventas: string[]): Promise<Turno> {
  // Si dos pedidos la crean a la vez, el segundo falla porque ya existe: no es un problema.
  await asegurarHoja(HOJA_TURNOS, HEADERS_TURNOS).catch(() => undefined);
  const token = `T-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await appendRowObj(HOJA_TURNOS, {
    token, fecha_hora: new Date().toISOString(), ventas: ventas.join(' '), estado: 'abierto', emitidas: '',
  });
  const filas = await readSheet<FilaTurno>(HOJA_TURNOS);
  return repartirTurnos(filas, token, ventas, Date.now());
}

// Las ventas que se están facturando en este momento.
export async function ventasEnEmision(): Promise<Set<string>> {
  const filas = await readSheet<FilaTurno>(HOJA_TURNOS).catch(() => [] as FilaTurno[]);
  const out = new Set<string>();
  for (const f of filas) {
    if (String(f.estado) === 'cerrado') continue;
    if (Date.now() - Date.parse(String(f.fecha_hora)) <= MINUTOS_ABIERTO * 60000) for (const id of ids(f.ventas)) out.add(id);
  }
  return out;
}

// Si esto falla, el turno queda abierto y se vence solo.
export async function cerrarTurno(token: string, emitidas: Record<string, string>): Promise<void> {
  await updateRow(HOJA_TURNOS, 'token', token, {
    estado: 'cerrado', emitidas: Object.keys(emitidas).length ? JSON.stringify(emitidas) : '',
  }).catch((e) => { console.error('[emisionReserva] no se pudo cerrar el turno', token, e); return false; });
}
