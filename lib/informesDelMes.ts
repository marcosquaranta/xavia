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
// ── Los gráficos del mail ────────────────────────────────────────────────────────────
//
// Marcos, 9-dic-2026: "¿no podemos mandar un HTML por mail, así tiene diseño y demás?".
// El mail siempre fue HTML; lo que le faltaba eran los gráficos, y eso tiene un motivo
// concreto: los de la pantalla son SVG, y Outlook no renderiza SVG. La pantalla lo
// resuelve pasándolos a PNG en el navegador, con un canvas, y eso el servidor no lo puede
// hacer.
//
// Pero "sin SVG" no es lo mismo que "sin gráficos". Las barras de acá abajo son TABLAS con
// una celda de fondo de color: HTML del año 2003, que entra igual en Gmail, en Outlook de
// escritorio y en el iPhone. No tienen animación ni tooltip, y no les hace falta — lo que
// un informe de cierre tiene que contestar es "cuánto, y más o menos que el mes pasado",
// y eso una barra de color lo contesta de un vistazo.
//
// Todo va con estilos inline y sin flexbox ni grid: Outlook los ignora y la nota se
// desarma. Por eso las tablas anidadas, que de otro modo serían un disparate.

const URL_BASE = 'https://xavia-self.vercel.app/estadisticas/mensual';
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

export const CLAVE_VENTAS = 'email_informe_ventas';
export const CLAVE_OPERACIONES = 'email_informe_operaciones';
export const CLAVE_STOCKS = 'email_informe_stocks';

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

interface FilaBarra { label: string; valor: number; texto?: string; color?: string; nota?: string }

const VERDE = '#16a34a', NARANJA = '#d97706', ROJO = '#dc2626', GRIS = '#9ca3af', AZUL = '#1d4ed8';

// Una barra horizontal por fila, proporcional al mayor del grupo. El mayor ocupa el 100%:
// escalar contra un máximo fijo haría que un mes flojo se viera como un gráfico vacío, y
// lo que se compara acá es una fila contra las otras, no contra un techo.
function barras(titulo: string, filas: FilaBarra[], colorPorDefecto = AZUL): string {
  const conDatos = filas.filter((f) => f.valor > 0);
  if (!conDatos.length) return '';
  const max = Math.max(...conDatos.map((f) => f.valor));
  return `<p style="margin:20px 0 8px;font-size:12px;font-weight:800;color:#6b7280;letter-spacing:.5px">${esc(titulo).toUpperCase()}</p>
  <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse">
    ${conDatos.map((f) => {
      // Mínimo 2%: una fila con un valor chico pero real no puede quedar sin barra, porque
      // entonces se lee como un cero y el cero es otra cosa.
      const pct = Math.max(2, Math.round((f.valor / max) * 100));
      const color = f.color || colorPorDefecto;
      return `<tr>
        <td style="padding:5px 8px 5px 0;font-size:13px;color:#374151;white-space:nowrap;vertical-align:middle;width:1%">${esc(f.label)}</td>
        <td style="padding:5px 0;vertical-align:middle">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse">
            <tr>
              <td style="width:${pct}%;background:${color};height:18px;border-radius:3px;font-size:1px;line-height:18px">&nbsp;</td>
              <td style="padding-left:8px;font-size:13px;font-weight:700;color:#111827;white-space:nowrap">
                ${esc(f.texto || N(f.valor))}${f.nota ? `<span style="font-weight:400;color:#9ca3af"> ${esc(f.nota)}</span>` : ''}
              </td>
            </tr>
          </table>
        </td>
      </tr>`;
    }).join('')}
  </table>`;
}

// Un KPI contra su objetivo: el número grande, y abajo la barra con una marca donde está
// el objetivo. El color sale de si llega o no — que es lo único que hay que saber de un
// KPI antes de decidir si vale la pena mirarlo en detalle.
function kpi(titulo: string, pct: number | null, objetivo: number | null, sufijo = '%'): string {
  if (pct === null) {
    return `<td style="width:33%;padding:0 5px;vertical-align:top">
      <div style="border:1px solid #e5e7eb;border-radius:8px;padding:11px 12px">
        <p style="margin:0;font-size:11.5px;color:#6b7280">${esc(titulo)}</p>
        <p style="margin:3px 0 0;font-size:24px;font-weight:800;color:#d1d5db">—</p>
        <p style="margin:0;font-size:11px;color:#9ca3af">sin datos</p>
      </div></td>`;
  }
  const llega = objetivo === null || pct >= objetivo;
  const color = llega ? VERDE : pct >= (objetivo ?? 0) * 0.9 ? NARANJA : ROJO;
  const ancho = Math.max(2, Math.min(100, Math.round(pct)));
  return `<td style="width:33%;padding:0 5px;vertical-align:top">
    <div style="border:1px solid #e5e7eb;border-radius:8px;padding:11px 12px">
      <p style="margin:0;font-size:11.5px;color:#6b7280">${esc(titulo)}</p>
      <p style="margin:3px 0 5px;font-size:24px;font-weight:800;color:${color}">${N(pct)}${sufijo}</p>
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;background:#f3f4f6;border-radius:3px">
        <tr><td style="width:${ancho}%;background:${color};height:7px;border-radius:3px;font-size:1px;line-height:7px">&nbsp;</td><td style="font-size:1px;line-height:7px">&nbsp;</td></tr>
      </table>
      <p style="margin:4px 0 0;font-size:11px;color:#9ca3af">${objetivo !== null ? `objetivo ${objetivo}${sufijo}` : 'sin objetivo fijado'}</p>
    </div></td>`;
}

// La variación contra el mes anterior, en color. Verde y rojo nada más donde el sentido es
// inequívoco: que las ventas suban es bueno, que el descarte suba no — por eso quien llama
// dice para qué lado es bueno en vez de que esto lo adivine.
function flecha(pct: number | null, subirEsBueno = true): string {
  if (pct === null) return '<span style="color:#d1d5db">—</span>';
  const color = pct === 0 ? GRIS : (pct > 0) === subirEsBueno ? VERDE : ROJO;
  return `<span style="color:${color};font-weight:700">${pct > 0 ? '▲' : pct < 0 ? '▼' : ''} ${pct > 0 ? '+' : ''}${pct}%</span>`;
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

// Una tabla de N columnas. Las barras sirven para comparar magnitudes; esto, para lo que
// se lee fila por fila: tres meses de productividad, el descarte abierto por cultivo, el
// ciclo por nave. Inline y sin flex: Outlook ignora todo lo demás.
function tablaCols(titulo: string, cabeceras: string[], filas: (string | number)[][], subtitulo = ''): string {
  if (!filas.length) return '';
  const th = (t: string, i: number) => `<th align="${i === 0 ? 'left' : 'right'}" style="padding:5px 4px;border-bottom:1px solid #e5e7eb;font-size:11px;color:#6b7280;font-weight:700">${esc(t)}</th>`;
  return `<p style="margin:20px 0 ${subtitulo ? '2px' : '8px'};font-size:12px;font-weight:800;color:#6b7280;letter-spacing:.5px">${esc(titulo).toUpperCase()}</p>
  ${subtitulo ? `<p style="margin:0 0 8px;font-size:11.5px;color:#9ca3af">${subtitulo}</p>` : ''}
  <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;font-size:13px">
    <tr>${cabeceras.map(th).join('')}</tr>
    ${filas.map((f) => `<tr>${f.map((c, i) => `<td align="${i === 0 ? 'left' : 'right'}" style="padding:5px 4px;border-bottom:1px solid #f3f4f6;${i === 0 ? '' : 'font-weight:600;'}">${c}</td>`).join('')}</tr>`).join('')}
  </table>`;
}

function envoltorio(titulo: string, label: string, cuerpo: string, url: string): string {
  return `<div style="font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;max-width:680px;margin:0 auto;padding:18px;color:#111827">
    <p style="margin:0;font-size:11px;font-weight:700;color:#9ca3af;letter-spacing:.6px">XAVIA · ${esc(label).toUpperCase()}</p>
    <h1 style="margin:2px 0 14px;font-size:21px;font-weight:800">${esc(titulo)}</h1>
    ${cuerpo}
    <p style="margin:22px 0 0;padding-top:12px;border-top:1px solid #e5e7eb;font-size:13px">
      <a href="${url}" style="color:#1d4ed8;font-weight:700;text-decoration:none">Abrir en la app →</a>
    </p>
    <p style="margin:6px 0 0;font-size:11px;color:#9ca3af;line-height:1.5">
      El informe va completo en este mail. En la app están además los gráficos de evolución
      mes a mes, que son los mismos números a lo largo del tiempo.
    </p>
  </div>`;
}

export function htmlVentas(d: DatosMes, alertas: AlertaInforme[], url: string): string {
  const { ventas: v } = d;
  const cuerpo = htmlAlertas(alertas)
    // El facturado arriba de todo y solo: es el número del mes, el que se busca al abrir
    // el mail. Lo demás explica de dónde salió.
    + `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;margin:18px 0 0;border-collapse:collapse">
        <tr><td style="border:1px solid #e5e7eb;border-radius:8px;padding:13px 15px">
          <p style="margin:0;font-size:11.5px;color:#6b7280">Facturado en ${esc(d.label.toLowerCase())}</p>
          <p style="margin:3px 0 0;font-size:28px;font-weight:800;color:#111827">
            ${v.facturado > 0 ? `$${N(v.facturado)}` : '—'}
            <span style="font-size:14px">&nbsp;${flecha(v.varFacturado)}</span>
          </p>
          <p style="margin:1px 0 0;font-size:11.5px;color:#9ca3af">contra el mes anterior</p>
        </td></tr>
      </table>`
    // Una barra por cultivo y ningún total: en rúcula la unidad es el PAQUETE (3 plantas) y
    // en lechuga y albahaca es la PLANTA. Sumarlas da un número que no es ni una cosa ni la
    // otra — el mismo motivo por el que el gráfico de la pantalla tiene una columna por
    // cultivo. Las barras tampoco se comparan entre sí por eso; cada una se compara con su
    // propio mes anterior, que es lo que dice la flecha de la derecha.
    + barras('Vendido en el mes — cada cultivo en su unidad', [
      { label: 'Rúcula', valor: v.rucula, texto: `${N(v.rucula)} paq`, color: '#166534', nota: v.varRucula === null ? '' : `(${v.varRucula > 0 ? '+' : ''}${v.varRucula}% vs. mes anterior)` },
      { label: 'Lechuga', valor: v.lechuga, texto: `${N(v.lechuga)} pl`, color: '#65a30d', nota: v.varLechuga === null ? '' : `(${v.varLechuga > 0 ? '+' : ''}${v.varLechuga}% vs. mes anterior)` },
      { label: 'Albahaca', valor: v.albahaca, texto: `${N(v.albahaca)} pl`, color: '#0d9488' },
    ])
    + (v.cajones > 0
      ? `<p style="margin:9px 0 0;font-size:12.5px;color:#6b7280">
           Salieron <strong style="color:#111827">${N(v.cajones)} cajones</strong> a granel, el ${v.pctCajones}% del volumen.
         </p>`
      : '')
    + (v.topClientes.length
      ? barras('Los que más compraron', v.topClientes.map((c) => ({
          label: c.nombre,
          valor: c.unidades,
          texto: `${N(c.unidades)} u`,
          nota: c.varPct === null ? '' : `(${c.varPct > 0 ? '+' : ''}${c.varPct}%)`,
          // Rojo el que viene cayendo: en una lista ordenada por volumen, el que se está
          // yendo queda arriba de todo y pasa desapercibido justo por ser grande.
          color: c.varPct !== null && c.varPct < -15 ? ROJO : AZUL,
        })))
      : '')
    // ── Precio promedio ─────────────────────────────────────────────────────────────
    // Final, con IVA, ponderado por unidades: es el precio que de verdad se cobró, no el
    // de la lista. Lo que se mira es contra el mes anterior y contra la inflación.
    + ((v.precioRucula > 0 || v.precioLechuga > 0)
      ? tabla('Precio promedio cobrado', ([
          ['Rúcula', v.precioRucula, v.precioRuculaAnt],
          ['Lechuga', v.precioLechuga, v.precioLechugaAnt],
        ] as [string, number, number][])
          .filter(([, act]) => act > 0)
          .map(([nom, act, ant]) => {
            const varPct = ant > 0 ? Math.round(((act - ant) / ant) * 100) : null;
            return [nom, `$${N(act)}${varPct === null ? '' : ` <span style="font-weight:400;color:#9ca3af">(${varPct > 0 ? '+' : ''}${varPct}% vs. mes anterior)</span>`}`] as [string, string];
          }))
      : '')
    // ── Ensaladas ───────────────────────────────────────────────────────────────────
    // Sección propia: otra unidad y otro precio que el resto. Sumarlas al volumen de
    // cultivos daría un total que no es de nada.
    + (v.ensaladas.total > 0
      ? tabla(`Ensaladas vendidas — ${N(v.ensaladas.total)} en el mes${v.ensaladas.varPct === null ? '' : ` (${v.ensaladas.varPct > 0 ? '+' : ''}${v.ensaladas.varPct}%)`}`,
          [
            ...v.ensaladas.porTipo.map((t) => [t.label, `${N(t.cantidad)}`] as [string, string]),
            ...(v.ensaladas.clientes > 0 ? [['Clientes distintos', String(v.ensaladas.clientes)] as [string, string]] : []),
          ])
      : '')
    // ── Cajones en la calle ─────────────────────────────────────────────────────────
    // A hoy y no al cierre del mes: un cajón que sigue afuera sigue afuera. Ordenados por
    // tiempo sin moverse, no por cantidad: el que tiene cuarenta y los mueve todas las
    // semanas está trabajando; el que tiene ocho hace dos meses es el que se pierde.
    + (v.cajonesEnLaCalle > 0
      ? tablaCols('Cajones entregados y no recuperados',
          ['Cliente', 'En la calle', 'Sin mover'],
          v.cajonesPorCliente.map((c) => {
            const grave = (c.dias ?? 0) >= 30, quieto = (c.dias ?? 0) >= 14;
            const color = grave ? ROJO : quieto ? NARANJA : '#9ca3af';
            return [
              grave ? `<strong style="color:${ROJO}">${esc(c.nombre)}</strong>` : esc(c.nombre),
              N(c.saldo),
              `<span style="color:${color}">${c.dias === null ? '—' : `${c.dias} d`}</span>`,
            ];
          }),
          `${N(v.cajonesEnLaCalle)} cajones afuera, a hoy. En rojo, más de un mes parados.`)
      : '')
    // ── Clientes que dejaron de pedir ───────────────────────────────────────────────
    + (v.sinPedir.length
      ? tablaCols('Clientes que dejaron de pedir',
          ['Cliente', 'Hace', 'Compraba'],
          v.sinPedir.map((c) => [
            esc(c.nombre),
            `<span style="color:${c.dias >= 14 ? ROJO : NARANJA}">${c.dias} d</span>`,
            c.unidades > 0 ? `${N(c.unidades)} u` : '—',
          ]),
          'A hoy. Ordenados por tiempo sin pedir; lo que compraban es en las últimas 8 semanas.')
      : '');
  return envoltorio(`Ventas — ${d.label}`, 'Informe de ventas', cuerpo, url);
}

// Stocks y usos, que salió del informe de operaciones porque es de Franco. Lleva dos
// cosas: qué quedó en cámara, y en qué insumos el consumo real no da contra la teoría.
export function htmlStocks(d: DatosMes, alertas: AlertaInforme[], url: string): string {
  const { stocks: st } = d;
  const cuerpo = htmlAlertas(alertas)
    + barras('Stock en cámara al cierre', st.camara.map((c) => ({
      label: c.label, valor: c.paquetes, texto: `${N(c.paquetes)} paq`, color: '#0f766e',
    })), '#0f766e')
    // Solo los que se despegan. Un artículo que usa lo que tiene que usar no necesita
    // revisión, y listar los veinte hacía que las tres diferencias que importan se
    // perdieran entre filas correctas.
    // Cuánto pesa cada rubro de insumos en el costo del mes. Va ANTES de la tabla de
    // desvíos porque es lo que dice en qué orden leerla: un artículo que se despegó 300%
    // sobre un rubro de $90.000 no es el problema del mes.
    + (st.costoPorRubro.length
      ? barras('Lo que costó cada rubro este mes', st.costoPorRubro.slice(0, 8).map((r) => ({
          label: r.label, valor: r.monto, texto: `$${N(r.monto)}`, color: '#1d4ed8',
        })))
      : '')
    + (st.desvios.length
      ? `<p style="margin:20px 0 2px;font-size:12px;font-weight:800;color:#6b7280;letter-spacing:.5px">INSUMOS QUE NO DAN CONTRA LA TEORÍA</p>
         <p style="margin:0 0 8px;font-size:11.5px;color:#9ca3af">
           Ordenados por lo que pesa el rubro en el costo variable del mes, no por el porcentaje:
           un desvío grande sobre un rubro chico mueve menos plata que uno chico sobre packaging.
         </p>
         <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;font-size:13px">
           <tr>
             <th align="left" style="padding:5px 4px;border-bottom:1px solid #e5e7eb;font-size:11px;color:#6b7280;font-weight:700">ARTÍCULO</th>
             <th align="left" style="padding:5px 4px;border-bottom:1px solid #e5e7eb;font-size:11px;color:#6b7280;font-weight:700">RUBRO</th>
             <th align="right" style="padding:5px 4px;border-bottom:1px solid #e5e7eb;font-size:11px;color:#6b7280;font-weight:700">REAL</th>
             <th align="right" style="padding:5px 4px;border-bottom:1px solid #e5e7eb;font-size:11px;color:#6b7280;font-weight:700">TEÓRICO</th>
             <th align="right" style="padding:5px 4px;border-bottom:1px solid #e5e7eb;font-size:11px;color:#6b7280;font-weight:700">DIF.</th>
           </tr>
           ${st.desvios.slice(0, 14).map((f) => `<tr>
             <td style="padding:5px 4px;border-bottom:1px solid #f3f4f6">${esc(f.articulo)}</td>
             <td style="padding:5px 4px;border-bottom:1px solid #f3f4f6;font-size:11.5px;color:#6b7280">
               ${esc(f.rubro)}${f.costoRubro > 0 ? `<span style="display:block;color:#9ca3af">$${N(f.costoRubro)} en el mes</span>` : ''}
             </td>
             <td align="right" style="padding:5px 4px;border-bottom:1px solid #f3f4f6">${N(f.real)} ${esc(f.unidad)}</td>
             <td align="right" style="padding:5px 4px;border-bottom:1px solid #f3f4f6;color:#6b7280">${N(f.teorico)} ${esc(f.unidad)}</td>
             <td align="right" style="padding:5px 4px;border-bottom:1px solid #f3f4f6;font-weight:700;color:${f.pct > 0 ? ROJO : VERDE}">${f.pct > 0 ? '+' : ''}${f.pct}%</td>
           </tr>`).join('')}
         </table>
         <p style="margin:8px 0 0;font-size:11.5px;color:#9ca3af">
           De ${st.revisados} artículo${st.revisados === 1 ? '' : 's'} revisado${st.revisados === 1 ? '' : 's'}.
           Se listan solo los que se despegan más de 10%: por debajo de eso es merma normal y error de conteo.
         </p>`
      : `<p style="margin:20px 0 0;font-size:13px;color:#166534">
           ✓ Ningún insumo se despega más de 10% de la teoría${st.revisados ? ` (${st.revisados} revisados)` : ''}.
         </p>`);
  return envoltorio(`Stocks y usos — ${d.label}`, 'Informe de stocks y usos', cuerpo, url);
}

export function htmlOperaciones(d: DatosMes, alertas: AlertaInforme[], url: string): string {
  const { operaciones: o } = d;
  const cuerpo = htmlAlertas(alertas)
    // Los dos KPIs con objetivo, uno al lado del otro. La productividad va aparte porque no
    // es un porcentaje: meterla en la misma fila obligaría a que la barra midiera otra cosa
    // que las de al lado, que es la forma más rápida de que tres números se lean mal.
    + `<p style="margin:20px 0 8px;font-size:12px;font-weight:800;color:#6b7280;letter-spacing:.5px">LOS KPIS DEL MES</p>
       <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse">
         <tr>
           ${kpi('Ocupación de posiciones', o.ocupacionPct, o.ocupacionObjetivo)}
           ${kpi('Eficiencia siembra → cosecha', o.eficienciaPct, o.eficienciaObjetivo)}
         </tr>
       </table>`
    // La ocupación abierta por cultivo: el total dice que algo anda mal, no cuál.
    + ((o.ocupacionRucula !== null || o.ocupacionLechuga !== null)
      ? `<p style="margin:9px 0 0;font-size:12.5px;color:#6b7280">
           Ocupación por cultivo:
           ${o.ocupacionRucula !== null ? `<strong style="color:#111827">rúcula ${o.ocupacionRucula}%</strong>` : ''}
           ${o.ocupacionRucula !== null && o.ocupacionLechuga !== null ? ' · ' : ''}
           ${o.ocupacionLechuga !== null ? `<strong style="color:#111827">lechuga ${o.ocupacionLechuga}%</strong>` : ''}
         </p>`
      : '')
    // ── Productividad, los tres meses ───────────────────────────────────────────────
    // Los tres cortados en el mismo día para que se puedan comparar. "Plantas movidas" es
    // cosechadas más trasplantadas: un mes de mucho trasplante no es un mes flojo.
    + tablaCols('Productividad — plantas movidas por hora',
        ['Mes', 'Cosechadas', 'Trasplantadas', 'Horas', 'Pl/hora'],
        o.productividad.map((m, i) => [
          i === o.productividad.length - 1 ? `<strong>${esc(m.label)}</strong>` : esc(m.label),
          N(m.cosechadas), N(m.trasplantadas), N(m.horas),
          m.plantasPorHora === null
            ? '—'
            : `<strong style="font-size:14px">${m.plantasPorHora.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong>`,
        ]),
        'Cosechadas + trasplantadas contra cada hora fichada. Los tres meses van cortados en el mismo día.')
    // Todo en plantas, cámara incluida: en rúcula un paquete son 3 plantas, y dejarla en
    // paquetes hacía que el descarte más caro —producto terminado, que ya pagó semilla,
    // agua, cosecha y empaque— pareciera el más chico de la tabla. Acá además se ve: la
    // barra de cámara mide lo que de verdad se perdió.
    + barras('Dónde se perdieron plantas este mes', [
      { label: 'Plantín → F1', valor: o.descarte.plantinF1, color: '#fbbf24' },
      { label: 'F1 → F2', valor: o.descarte.f1F2, color: '#f97316' },
      { label: 'F2 → Cosecha', valor: o.descarte.f2Cosecha, color: ROJO },
      // Violeta y con la aclaración al lado: es producto terminado, no una planta que no
      // llegó, y cuesta varias veces más que las otras tres.
      { label: 'Cámara', valor: o.descarte.camara, color: '#7c3aed', nota: 'producto terminado' },
      // Gris: un lote dado de baja no es descarte de una fase, es un lote que se perdió
      // entero. Ver el comentario de `bajas` en lib/descarte.ts.
      { label: 'Lotes de baja', valor: o.descarte.bajas, color: GRIS },
    ])
    + (o.descarte.total > 0
      ? `<p style="margin:9px 0 0;font-size:13px;color:#374151">
           Total perdido en el mes: <strong style="color:#111827">${N(o.descarte.total)} plantas</strong>.
         </p>`
      : '')
    // ── El descarte abierto por cultivo ─────────────────────────────────────────────
    // Las barras de arriba dicen en qué etapa se perdió; esto, en qué cultivo. Todo en
    // plantas, cámara incluida: en rúcula un paquete son 3 plantas.
    + tablaCols('Descarte por cultivo — todo en plantas',
        ['Cultivo', 'Plantín→F1', 'F1→F2', 'F2→Cosecha', 'Cámara', 'De baja', 'Total'],
        o.descartePorCultivo.map((f) => [
          esc(f.cultivo),
          f.plantinF1 ? N(f.plantinF1) : '—',
          f.f1F2 ? N(f.f1F2) : '—',
          f.f2Cosecha ? N(f.f2Cosecha) : '—',
          f.camara ? `<span style="color:#7c3aed">${N(f.camara)}</span>` : '—',
          f.bajas ? `<span style="color:#9ca3af">${N(f.bajas)}</span>` : '—',
          `<strong>${N(f.total)}</strong>`,
        ]),
        'Cámara es producto terminado que se tiró, pasado a plantas. "De baja" son lotes que se perdieron enteros, sin cosechar nada.')
    + tabla('Ciclo F2 promedio', [
      ['Rúcula', o.cicloRucula > 0 ? `${o.cicloRucula} días` : '—'],
      ['Lechuga', o.cicloLechuga > 0 ? `${o.cicloLechuga} días` : '—'],
    ])
    // ── Ciclo por nave ──────────────────────────────────────────────────────────────
    // Lo único de esta tabla sobre lo que se puede hacer algo: si una nave tarda más con
    // el mismo cultivo, hay un motivo físico que se puede ir a buscar.
    + tablaCols('Ciclo de fase 2 por nave',
        ['Cultivo', 'Nave', 'Días F2', 'Cosechas'],
        o.ciclosPorNave.map((c) => [esc(c.cultivo), `N${c.nave}`, `${c.f2} d`, String(c.n)]),
        'Con el mismo cultivo, una diferencia de dos días o más entre naves es física: luz, temperatura o solución.');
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

    const rStocks = await mandar(
      destinatariosDe(CLAVE_STOCKS, config as any),
      `Stocks y usos ${label} — Xavia`,
      htmlStocks(datos, de('stocks'), url('stocks')),
    ).catch((e) => ({ ok: false, error: e?.message || 'error' }));
    resultados.push({ nombre: 'Stocks', ok: !!rStocks.ok, error: (rStocks as any).error });
  } catch (e: any) {
    const err = e?.message || 'No se pudieron armar los informes';
    resultados.push({ nombre: 'Ventas', ok: false, error: err });
    resultados.push({ nombre: 'Operaciones', ok: false, error: err });
    resultados.push({ nombre: 'Stocks', ok: false, error: err });
  }

  return { resultados };
}
