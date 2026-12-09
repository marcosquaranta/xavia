import { readSheet } from './sheets';
import type { ConfigItem } from './types';
import { destinatariosDe } from './avisosConfig';
import { enviarInformeCierre } from './informeCierre';
import { alertasDelInforme, type AlertaInforme, type AreaAlerta } from './alertasInforme';
import { datosDelMes, type DatosMes } from './datosMensuales';

// ══ Los tres informes de fin de mes ═══════════════════════════════════════════════════
//
// Marcos, 9-dic-2026: "cuando aprieto terminar el mes, que se manden los 3 por separado"
// — EERR, ventas y operaciones.
//
// Tres mails y no uno. Los lee gente distinta: el EERR es plata y es solo de Marcos; el de
// ventas lo mira quien decide precios y clientes; el de operaciones, quien está en la nave.
// En un solo mail cada uno recibe dos tercios que no le tocan, y el que recibe ruido deja
// de abrirlo — incluidas las veces que trae algo suyo. Separados, además, cada uno se puede
// mandar a quien corresponda sin tener que decidir quién ve la plata.
//
// ── Por qué el mail no es la pantalla ────────────────────────────────────────────────
//
// /estadisticas/mensual tiene veinte gráficos, y los gráficos son SVG: los clientes de
// mail (Outlook sobre todo) no los renderizan de forma confiable. La pantalla resuelve eso
// convirtiéndolos a PNG EN EL NAVEGADOR, con un canvas — algo que un cron no puede hacer.
//
// Mandar los SVG igual sería mandar un mail que en la mitad de las casillas llega roto. Así
// que el mail lleva lo que sí sobrevive a cualquier cliente: qué hay que mirar, los números
// del mes en una tabla, y el link a la pantalla para el que quiera los gráficos. Es menos
// de lo que se ve en pantalla, y es a propósito: un informe que llega bien y dice tres
// cosas sirve más que uno completo que llega roto.

const URL_BASE = 'https://xavia-self.vercel.app/estadisticas/mensual';
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

export const CLAVE_VENTAS = 'email_informe_ventas';
export const CLAVE_OPERACIONES = 'email_informe_operaciones';

const N = (n: number) => Math.round(n).toLocaleString('es-AR');
const esc = (s: string) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const COLOR_NIVEL: Record<string, string> = { alta: '#b91c1c', media: '#92400e', info: '#1d4ed8' };

// El bloque de "qué mirar", que es lo primero del mail por el mismo motivo por el que es lo
// primero de la pantalla: si el informe no dice por dónde empezar, se lee entero o no se lee.
function htmlAlertas(alertas: AlertaInforme[]): string {
  if (alertas.length === 0) {
    return `<p style="margin:0;padding:11px 13px;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;color:#166534;font-size:14px">
      ✓ Nada se movió fuera de lo normal este mes.</p>`;
  }
  const hayAlta = alertas.some((a) => a.nivel === 'alta');
  return `<div style="padding:11px 13px;background:${hayAlta ? '#fef2f2' : '#fafafa'};border:2px solid ${hayAlta ? '#fecaca' : '#e5e7eb'};border-radius:8px">
    <p style="margin:0 0 7px;font-size:12px;font-weight:800;color:#374151;letter-spacing:.5px">QUÉ MIRAR DE ESTE MES</p>
    <ul style="margin:0;padding-left:18px">
      ${alertas.map((a) => `<li style="margin-bottom:5px;font-size:14px;line-height:1.5">
        <strong style="color:${COLOR_NIVEL[a.nivel] || '#374151'}">${esc(a.titulo)}</strong>
        ${a.detalle ? `<span style="color:#6b7280"> — ${esc(a.detalle)}</span>` : ''}
      </li>`).join('')}
    </ul>
  </div>`;
}

function tabla(titulo: string, filas: [string, string][]): string {
  const conDatos = filas.filter(([, v]) => v !== '' && v !== '—');
  if (!conDatos.length) return '';
  return `<p style="margin:18px 0 6px;font-size:12px;font-weight:800;color:#6b7280;letter-spacing:.5px">${esc(titulo).toUpperCase()}</p>
  <table style="width:100%;border-collapse:collapse;font-size:14px">
    ${conDatos.map(([k, v]) => `<tr style="border-top:1px solid #f3f4f6">
      <td style="padding:6px 4px;color:#4b5563">${k}</td>
      <td style="padding:6px 4px;text-align:right;font-weight:700;color:#111827">${v}</td>
    </tr>`).join('')}
  </table>`;
}

function envoltorio(titulo: string, label: string, cuerpo: string, url: string): string {
  return `<div style="font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;max-width:680px;margin:0 auto;padding:18px;color:#111827">
    <p style="margin:0;font-size:11px;font-weight:700;color:#9ca3af;letter-spacing:.6px">XAVIA · ${esc(label).toUpperCase()}</p>
    <h1 style="margin:2px 0 14px;font-size:21px;font-weight:800">${esc(titulo)}</h1>
    ${cuerpo}
    <p style="margin:22px 0 0;padding-top:12px;border-top:1px solid #e5e7eb;font-size:13px">
      <a href="${url}" style="color:#1d4ed8;font-weight:700;text-decoration:none">Ver el informe completo con los gráficos →</a>
    </p>
    <p style="margin:6px 0 0;font-size:11px;color:#9ca3af;line-height:1.5">
      Este mail lleva los números y lo que hay que mirar. Los gráficos quedan en la pantalla:
      no viajan bien por mail y preferimos que llegue bien lo que importa.
    </p>
  </div>`;
}

export function htmlVentas(d: DatosMes, alertas: AlertaInforme[], url: string): string {
  const { ventas: v } = d;
  const cuerpo = htmlAlertas(alertas)
    // Una fila por cultivo y ningún total: en rúcula la unidad es el paquete (3 plantas) y
    // en lechuga y albahaca es la planta. Sumarlas da un número que no es ni una cosa ni
    // la otra — es el mismo motivo por el que el gráfico tiene una columna por cultivo.
    + tabla('Vendido en el mes', [
      ['Rúcula', v.rucula > 0 ? `${N(v.rucula)} paq` : '—'],
      ['Lechuga', v.lechuga > 0 ? `${N(v.lechuga)} pl` : '—'],
      ['Albahaca', v.albahaca > 0 ? `${N(v.albahaca)} pl` : '—'],
      ['Salido en cajón', v.cajones > 0 ? `${N(v.cajones)} cajones · ${v.pctCajones}% del volumen` : '—'],
      ['Facturado', v.facturado > 0 ? `$${N(v.facturado)}` : '—'],
    ])
    + tabla('Contra el mes anterior', [
      ['Rúcula', v.varRucula === null ? '—' : `${v.varRucula >= 0 ? '+' : ''}${v.varRucula}%`],
      ['Lechuga', v.varLechuga === null ? '—' : `${v.varLechuga >= 0 ? '+' : ''}${v.varLechuga}%`],
      ['Facturado', v.varFacturado === null ? '—' : `${v.varFacturado >= 0 ? '+' : ''}${v.varFacturado}%`],
    ])
    + (v.topClientes.length
      ? tabla('Los que más compraron', v.topClientes.map((c) => [
          esc(c.nombre),
          `${N(c.unidades)} u${c.varPct === null ? '' : ` · ${c.varPct >= 0 ? '+' : ''}${c.varPct}%`}`,
        ] as [string, string]))
      : '');
  return envoltorio(`Ventas — ${d.label}`, 'Informe de ventas', cuerpo, url);
}

export function htmlOperaciones(d: DatosMes, alertas: AlertaInforme[], url: string): string {
  const { operaciones: o } = d;
  const cuerpo = htmlAlertas(alertas)
    + tabla('Los KPIs del mes', [
      ['Ocupación de posiciones', o.ocupacionPct === null ? '—' : `${o.ocupacionPct}%${o.ocupacionObjetivo ? ` (objetivo ${o.ocupacionObjetivo}%)` : ''}`],
      ['Eficiencia siembra → cosecha', o.eficienciaPct === null ? '—' : `${o.eficienciaPct}%${o.eficienciaObjetivo ? ` (objetivo ${o.eficienciaObjetivo}%)` : ''}`],
      ['Productividad', o.plantasPorHora === null ? '—' : `${N(o.plantasPorHora)} plantas/hora`],
    ])
    // Todo en plantas, cámara incluida: en rúcula un paquete son 3 plantas, y dejar esa
    // columna en paquetes hacía que el descarte más caro —producto terminado— pareciera
    // el más chico de la tabla.
    + tabla('Descarte del mes (plantas)', [
      ['Plantín → F1', o.descarte.plantinF1 > 0 ? N(o.descarte.plantinF1) : '—'],
      ['F1 → F2', o.descarte.f1F2 > 0 ? N(o.descarte.f1F2) : '—'],
      ['F2 → Cosecha', o.descarte.f2Cosecha > 0 ? N(o.descarte.f2Cosecha) : '—'],
      ['Cámara (producto terminado)', o.descarte.camara > 0 ? N(o.descarte.camara) : '—'],
      ['Lotes dados de baja', o.descarte.bajas > 0 ? N(o.descarte.bajas) : '—'],
      ['<strong>Total perdido</strong>', o.descarte.total > 0 ? `<strong>${N(o.descarte.total)}</strong>` : '—'],
    ])
    + tabla('Ciclo F2 promedio', [
      ['Rúcula', o.cicloRucula > 0 ? `${o.cicloRucula} días` : '—'],
      ['Lechuga', o.cicloLechuga > 0 ? `${o.cicloLechuga} días` : '—'],
    ]);
  return envoltorio(`Operaciones — ${d.label}`, 'Informe de operaciones', cuerpo, url);
}

async function mandar(para: string[], subject: string, html: string): Promise<{ ok: boolean; error?: string }> {
  if (!process.env.RESEND_API_KEY) return { ok: false, error: 'RESEND_API_KEY no configurada' };
  if (!para.length) return { ok: false, error: 'sin destinatarios' };
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: 'Xavia App <ventas@xavia.com.ar>', to: para, subject, html }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    return { ok: false, error: (err as any).message || `HTTP ${res.status}` };
  }
  return { ok: true };
}

export interface ResultadoInformes {
  // Uno por informe, con su propio ok. Un mail que falla no puede llevarse puestos a los
  // otros dos: son tres avisos independientes y el que salió, salió.
  resultados: { nombre: string; ok: boolean; error?: string }[];
}

// Los tres, cada uno por su lado. No se cortan entre sí: si el de ventas falla por un
// problema de Resend, el de operaciones tiene que salir igual — y la pantalla tiene que
// poder decir exactamente cuál no salió, para volver a mandar ese y no los tres.
export async function enviarInformesDelMes(anio: number, mes: number): Promise<ResultadoInformes> {
  const resultados: { nombre: string; ok: boolean; error?: string }[] = [];

  const rEerr = await enviarInformeCierre(anio, mes).catch((e) => ({ ok: false, error: e?.message || 'error' }));
  resultados.push({ nombre: 'EERR', ok: !!rEerr.ok, error: (rEerr as any).error });

  try {
    const [config, datos] = await Promise.all([
      readSheet<ConfigItem>('Configuracion').catch(() => [] as ConfigItem[]),
      datosDelMes(anio, mes),
    ]);
    const alertas = alertasDelInforme(datos.entradaAlertas);
    const de = (area: AreaAlerta) => alertas.filter((a) => a.area === area);
    const label = `${MESES[mes - 1]} ${anio}`.replace(/^./, (c) => c.toUpperCase());
    const url = (v: string) => `${URL_BASE}?anio=${anio}&mes=${mes}&vista=${v}`;

    const rVentas = await mandar(
      destinatariosDe(CLAVE_VENTAS, config as any),
      `Ventas ${label} — Xavia`,
      htmlVentas(datos, de('ventas'), url('ventas')),
    ).catch((e) => ({ ok: false, error: e?.message || 'error' }));
    resultados.push({ nombre: 'Ventas', ok: !!rVentas.ok, error: (rVentas as any).error });

    const rOps = await mandar(
      destinatariosDe(CLAVE_OPERACIONES, config as any),
      `Operaciones ${label} — Xavia`,
      htmlOperaciones(datos, de('operaciones'), url('operaciones')),
    ).catch((e) => ({ ok: false, error: e?.message || 'error' }));
    resultados.push({ nombre: 'Operaciones', ok: !!rOps.ok, error: (rOps as any).error });
  } catch (e: any) {
    const err = e?.message || 'No se pudieron armar los informes';
    resultados.push({ nombre: 'Ventas', ok: false, error: err });
    resultados.push({ nombre: 'Operaciones', ok: false, error: err });
  }

  return { resultados };
}
