import { NextRequest, NextResponse } from 'next/server';
import { isAdmin } from '@/lib/auth';
import { readSheet } from '@/lib/sheets';
import type { ClienteVenta, ConfigItem } from '@/lib/types';
import { comprobantesParaMirar, cobranzasParaMirar } from '@/lib/xubioLectura';
import { facturasPorCliente } from '@/lib/facturasCliente';
import { leerSaldadas, numerosSaldados } from '@/lib/facturasSaldadas';
import { leerEdiciones, imputacionesManuales } from '@/lib/cobranzasEdit';
import { leerAjustes } from '@/lib/ajusteFactura';
import { correccionesConNotas } from '@/lib/notasAplicadas';
import { mayorDeCliente } from '@/lib/mayorDeCliente';
import { estaImpaga } from '@/lib/conciliacionCobro';
import { leerNotas } from '@/lib/notaCredito';
import { claveComprobante } from '@/lib/comprobantes';
import { nombreClienteVisible } from '@/lib/clientes';
import { HOJA_COBROS, type CobroRegistrado } from '@/lib/cobros';
import { destinatariosDe } from '@/lib/avisosConfig';
import { fechaArgentinaHoy } from '@/lib/ocupacion';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

// ── Cuentas por cobrar, los domingos a la noche ──────────────────────────────────────
//
// Qué debe cada cliente, cuántas facturas y hace cuánto que está la más vieja. Es la foto
// que se mira para decidir a quién llamar, y hasta ahora había que entrar a Cobranzas y
// pedir el resumen de impagas a mano — que es justo lo que no se hace cuando nadie lo
// reclama.
//
// Sale los DOMINGOS a la noche (Marcos, 30-nov-2026). Antes salía el 8 y el 21: cada 15
// días es mucho para una foto que cambia todos los días, y la pregunta "quién me debe" se
// terminaba respondiendo abriendo mail por mail. El domingo a la noche es el momento en que
// sirve: la semana ya cerró y el lunes se llama.
//
// No lleva marca de "ya se mandó" como el reporte de precios: con un día exacto el cron no
// puede repetirse, porque corre una sola vez por día. El costo es que si justo ese día
// falla, se pierde esa vuelta — a cambio de no poder mandarlo once veces, que es lo que
// pasó con el otro.
//
// El cálculo es el MISMO que el de la pantalla de Cobranzas, importado: impaga = ni
// imputada desde la app, ni cubierta por los cobros de Xubio, ni dada por saldada a mano.
// Si acá se decidiera distinto, el mail y la pantalla dirían cosas diferentes sobre la
// misma plata.
const CLAVE_CONFIG = 'email_cuentas_por_cobrar';
const DIAS_VENTANA = 365;
// A partir de cuántos días la factura más vieja se marca. No es una regla de cobranza: es
// dónde cortar para que el mail empiece por algo y no por los treinta clientes.
const DIAS_ALERTA = 45;
// Qué día de la semana sale: 0 = domingo. Se mira contra la fecha ARGENTINA y no la del
// servidor: el cron corre a las 00:00 UTC, que en Argentina son las 21 del domingo. Si se
// mirara la fecha del servidor, ya sería lunes y el mail no saldría nunca.
const DIA_SEMANA = 0;
const NOMBRE_DIA = 'domingo';
const URL_COBRANZAS = 'https://xavia-self.vercel.app/cobranzas?ver=impagas';

const fmtDia = (f: string) => { const [y, m, d] = String(f || '').split('-'); return d ? `${d}/${m}/${y}` : String(f || ''); };
const fmt$ = (n: number) => `$${Math.round(n).toLocaleString('es-AR')}`;

function diasEntre(desde: string, hasta: string): number {
  const a = Date.parse(`${desde}T12:00:00Z`), b = Date.parse(`${hasta}T12:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.round((b - a) / 86_400_000);
}

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  const cronSecret = process.env.CRON_SECRET;
  const esCron = !cronSecret || authHeader === `Bearer ${cronSecret}`;
  if (!esCron && !(await isAdmin())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const url = new URL(req.url);
  const soloVer = url.searchParams.get('ver') === '1';
  const forzar = url.searchParams.get('forzar') === 'si';

  const hoy = fechaArgentinaHoy();
  const dia = Number(hoy.slice(8, 10));
  const diaSemana = new Date(`${hoy}T12:00:00Z`).getUTCDay();
  if (!soloVer && !forzar && diaSemana !== DIA_SEMANA) {
    return NextResponse.json({ ok: true, enviado: false, hoy, motivo: `sale los ${NOMBRE_DIA}s a la noche` });
  }

  try {
    const desde = (() => {
      const d = new Date(`${hoy}T12:00:00Z`);
      d.setUTCDate(d.getUTCDate() - DIAS_VENTANA);
      return d.toISOString().slice(0, 10);
    })();

    const [comps, cobranzas, clientes, cobros, saldadas, edicionesRaw, ajustesRaw, notas, config] = await Promise.all([
      comprobantesParaMirar(desde, hoy),
      cobranzasParaMirar(desde, hoy),
      readSheet<ClienteVenta>('Clientes'),
      readSheet<CobroRegistrado>(HOJA_COBROS).catch(() => [] as CobroRegistrado[]),
      leerSaldadas(),
      leerEdiciones(),
      leerAjustes(),
      leerNotas(),
      readSheet<ConfigItem>('Configuracion').catch(() => [] as ConfigItem[]),
    ]);

    const correcciones = correccionesConNotas({
      clientes: clientes, comps: comps, cobranzas: cobranzas, saldadas: saldadas, ajustes: ajustesRaw,
      notas: notas, ediciones: edicionesRaw, cobrosApp: cobros, hoy,
    });
    const todas = facturasPorCliente(
      comps, cobros, clientes, numerosSaldados(saldadas), cobranzas,
      imputacionesManuales(edicionesRaw, claveComprobante),
      correcciones,
    );

    const filas: { id_control: string; cliente: string; monto: number; cantidad: number; masVieja: string; dias: number; nc: number }[] = [];
    for (const [id, fs] of Object.entries(todas)) {
      const impagas = fs.filter((f) => estaImpaga(f) && Math.round(f.importe) > 0);
      if (!impagas.length) continue;
      const cli = clientes.find((c) => String(c.id_control) === String(id));
      const masVieja = impagas.map((f) => f.fecha).filter(Boolean).sort()[0] || '';
      filas.push({
        id_control: String(id),
        cliente: nombreClienteVisible(cli) || String(id),
        monto: impagas.reduce((a, f) => a + (Number(f.importe) || 0), 0),
        cantidad: impagas.length,
        masVieja,
        dias: masVieja ? diasEntre(masVieja, hoy) : 0,
        // Lo que las notas de crédito ya le bajaron a estas facturas. El monto es el final.
        nc: impagas.reduce((a, f) => a + (f.notasCredito || []).reduce((b, n) => b + n.importe, 0), 0),
      });
    }
    // Del que más debe al que menos: es el orden en el que se llama.
    filas.sort((a, b) => b.monto - a.monto);

    const total = filas.reduce((a, f) => a + f.monto, 0);
    const facturas = filas.reduce((a, f) => a + f.cantidad, 0);
    const viejos = filas.filter((f) => f.dias >= DIAS_ALERTA);

    // Los cobros cargados esta semana que no dan con sus facturas. Solo los de la semana: el
    // que ya se miró y se dejó así no vuelve cada domingo. Los de La Reina estuvieron tres
    // meses mal porque la diferencia solo se veía abriendo la cuenta de ese cliente.
    const desdeSemana = new Date(Date.parse(`${hoy}T12:00:00Z`) - 7 * 86_400_000).toISOString().slice(0, 10);
    const noCierran = clientes.flatMap((cliente) => mayorDeCliente({
      cliente, comps, cobranzas, saldadas, ajustes: ajustesRaw, notas, ediciones: edicionesRaw,
      cobrosApp: cobros, desde, hoy,
    }).cobrosQueNoCierran
      .filter((x) => x.cargadoEl > desdeSemana)
      .map((x) => ({ cliente: nombreClienteVisible(cliente) || String(cliente.id_control), texto: x.texto })))
      // Un cliente con dos fichas daría dos veces lo mismo.
      .filter((x, i, l) => l.findIndex((y) => y.texto === x.texto) === i);

    if (soloVer) return NextResponse.json({ hoy, dia, clientes: filas.length, total, facturas, noCierran, filas });

    if (!filas.length) return NextResponse.json({ ok: true, enviado: false, hoy, motivo: 'no hay nada por cobrar' });
    if (!process.env.RESEND_API_KEY) return NextResponse.json({ ok: false, error: 'RESEND_API_KEY no configurada' }, { status: 500 });

    const destinatarios = destinatariosDe(CLAVE_CONFIG, config);
    if (!destinatarios.length) return NextResponse.json({ ok: false, error: `${CLAVE_CONFIG} no tiene ningún mail válido` }, { status: 500 });

    const filasHtml = filas.map((f) => {
      const viejo = f.dias >= DIAS_ALERTA;
      return `<tr>
        <td style="padding:8px 10px;border-bottom:1px solid #f0f0f0">
          <a href="${URL_COBRANZAS}&cliente=${encodeURIComponent(f.id_control)}" style="color:#1d4ed8;font-weight:800;text-decoration:none">${f.cliente}</a>
        </td>
        <td style="padding:8px 10px;border-bottom:1px solid #f0f0f0;text-align:right;font-weight:800;white-space:nowrap">
          ${fmt$(f.monto)}
          ${f.nc > 0 ? `<br><span style="font-weight:400;font-size:10.5px;color:#9ca3af">ya descontados ${fmt$(f.nc)} de NC</span>` : ''}
        </td>
        <td style="padding:8px 10px;border-bottom:1px solid #f0f0f0;text-align:right;white-space:nowrap">${f.cantidad}</td>
        <td style="padding:8px 10px;border-bottom:1px solid #f0f0f0;text-align:right;white-space:nowrap;color:${viejo ? '#b91c1c' : '#6b7280'};font-weight:${viejo ? 800 : 600}">
          ${f.masVieja ? `${f.dias} días` : '—'}
          ${f.masVieja ? `<br><span style="font-weight:400;font-size:10.5px;color:#9ca3af">desde ${fmtDia(f.masVieja)}</span>` : ''}
        </td>
      </tr>`;
    }).join('');

    // Breve a propósito (Marcos, 30-nov-2026): la tabla, el total y el link. El mail se
    // mira el domingo a la noche para saber a quién llamar el lunes, no para leer cómo se
    // calcula — eso está en la pantalla de Cobranzas, que es a donde lleva el botón.
    const html = `
      <div style="font-family:system-ui,Arial,sans-serif;color:#111;max-width:680px">
        <h2 style="margin:0 0 10px;font-size:18px">Deuda por cliente — ${fmt$(total)}</h2>

        <table style="border-collapse:collapse;width:100%;font-size:13px">
          <thead><tr style="background:#f5f5f5">
            <th style="padding:6px 10px;text-align:left">Cliente</th>
            <th style="padding:6px 10px;text-align:right">Debe</th>
            <th style="padding:6px 10px;text-align:right">Fact.</th>
            <th style="padding:6px 10px;text-align:right">La más vieja</th>
          </tr></thead>
          <tbody>${filasHtml}</tbody>
        </table>

        ${noCierran.length ? `
        <h3 style="margin:18px 0 6px;font-size:14px;color:#b45309">Cobros de esta semana que no cierran con sus facturas</h3>
        <ul style="margin:0;padding-left:18px;font-size:12.5px">
          ${noCierran.map((x) => `<li style="margin-bottom:4px"><strong>${x.cliente}</strong> — ${x.texto}</li>`).join('')}
        </ul>` : ''}

        <p style="margin:14px 0 0">
          <a href="${URL_COBRANZAS}" style="background:#166534;color:white;text-decoration:none;padding:9px 16px;border-radius:6px;font-weight:700;display:inline-block">
            Ver factura por factura
          </a>
        </p>
      </div>`;

    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'Xavia App <ventas@xavia.com.ar>',
        to: destinatarios,
        subject: `Cuentas por cobrar — ${fmt$(total)} en ${filas.length} cliente(s)`,
        html,
      }),
    });
    if (!res.ok) {
      const err = await res.text().catch(() => '');
      return NextResponse.json({ ok: false, error: `Resend ${res.status}: ${err.slice(0, 200)}` }, { status: 500 });
    }

    return NextResponse.json({ ok: true, enviado: true, hoy, clientes: filas.length, total, facturas, destinatarios });
  } catch (err: any) {
    console.error('[cron/cuentas-por-cobrar] error:', err);
    return NextResponse.json({ error: err?.message || 'server_error' }, { status: 500 });
  }
}
