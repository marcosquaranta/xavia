import { NextRequest, NextResponse } from 'next/server';
import { isAdmin } from '@/lib/auth';
import { correrRecordatoriosCobro } from '@/lib/recordatoriosCobro';

export const dynamic = 'force-dynamic';
// 300 y no 60 por el mismo motivo que el cierre de entregas: esto manda un mail por
// cliente, en serie, y antes escribia ademas una fila en la planilla por cada uno. Si se
// pasa del limite, Vercel mata la funcion con parte de los mails ya mandados y sin
// registrar, y la corrida siguiente los manda de nuevo.
export const maxDuration = 300;

// Recordatorios de cobro semanales (ver lib/recordatoriosCobro.ts). Lo dispara Vercel Cron
// los lunes con las facturas de la semana; un admin también puede correrlo a mano desde
// /cobranzas, y con ?simular=1 ve qué saldría sin que se mande nada.
//
// ── La hora ──
//
// En vercel.json está en el slot de las 11 UTC = 8 de la mañana de Buenos Aires (Argentina
// no tiene horario de verano, así que el offset es siempre -3). Lo pidió Marcos el
// 7-dic-2026: antes estaba en el slot de las 9.
//
// Pero el slot NO es la hora exacta: Vercel dispara el cron en algún momento de esa hora, y
// en esta cuenta cae sistemáticamente cerca del final. Las corridas registradas en la hoja
// RecordatoriosCobro, con el slot de las 12 UTC, están todas a las 12:53. Así que esto sale
// entre las 8 y las 9, en la práctica cerca de las 8:50. Si alguna vez hace falta que salga
// antes de las 8 en punto, hay que bajar el slot a las 10 UTC y aceptar que puede salir
// desde las 7.
export async function GET(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  const cronSecret = process.env.CRON_SECRET;
  const esCron = !cronSecret || authHeader === `Bearer ${cronSecret}`;
  const admin = await isAdmin();
  if (!esCron && !admin) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  // Simular es solo para el admin logueado: el cron nunca simula, manda.
  const params = new URL(req.url).searchParams;
  const soloSimular = admin && params.get('simular') === '1';
  // La vista previa se puede pedir para otro día ("qué va a salir el lunes"). Solo simulando.
  const dia = params.get('fecha') || '';
  const hoy = soloSimular && /^\d{4}-\d{2}-\d{2}$/.test(dia) ? dia : undefined;
  // Envío puntual a un cliente, sin esperar al lunes. Solo para admin logueado: el cron
  // nunca manda a un cliente suelto, manda la corrida completa.
  const soloCliente = admin ? (params.get('cliente') || '') : '';
  // Insistir: re-reclamar facturas que ya se reclamaron. Solo con cliente puntual y admin —
  // el cron nunca insiste, si no repetiría todo a todos cada lunes.
  const reclamarDeNuevo = admin && !!soloCliente && params.get('insistir') === '1';
  const r = await correrRecordatoriosCobro({ soloSimular, soloCliente, reclamarDeNuevo, hoy, usuario: admin ? 'admin' : 'cron' });
  return NextResponse.json(r, { status: r.ok ? 200 : 500 });
}
