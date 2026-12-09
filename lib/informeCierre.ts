import { calcularMes, cargarDatosHistorico, MESES_CORTO_EERR, type MesEERR } from './eerrHistorico';
import type { OrigenAplicacion } from './origenAplicacion';
import { LINEAS_VARIABLE, FIJOS } from './eerr';
import { readSheet } from './sheets';
import { destinatariosDe } from './avisosConfig';
import type { ConfigItem, Gasto } from './types';

// Los cierres van a los cuatro, no a una casilla sola. Se carga en la hoja
// Configuracion desde Admin -> Avisos por mail: una direccion personal de otra
// persona no se versiona en el repo.
export const CLAVE_INFORME_CIERRE = 'email_informe_cierre';

// ── Informe del cierre mensual, por mail y A PEDIDO ───────────────────────────────────
//
// A pedido y no por cron. El cierre es manual: primero se cargan el resumen de la tarjeta,
// los stocks finales, los saldos reales y las previsiones, y eso lleva varios días del mes
// siguiente. Un mail automático llegaría siempre antes de que esté todo cargado, mostrando
// un mes incompleto como si fuera el cierre — y un informe que miente la mitad de las veces
// deja de leerse entero, incluso las veces que está bien.
//
// Así que lo dispara Marcos cuando terminó de cargar, desde la pantalla del cierre.
//
// El informe es el EERR del mes contra el anterior, con la diferencia en plata Y en
// porcentaje. Las dos, porque no dicen lo mismo: una línea chica que se duplica da +100% y
// son dos mangos, y un 5% de sueldos es mucha plata.

const $ = (n: number) => (n < 0 ? '−$' : '$') + Math.abs(Math.round(n)).toLocaleString('es-AR');

// ── A partir de cuánta plata una diferencia se pinta ───────────────────────────────
//
// Marcos, 9-dic-2026: "usá ROJO para diferencias mayores a $200.000". Antes se pintaba
// todo: una línea que empeoró $3.000 salía del mismo rojo que una que empeoró $800.000, y
// con veinte renglones en rojo el color dejaba de señalar nada. Debajo del umbral la
// diferencia se muestra igual —es plata que se movió— pero en gris: pasó, y no es el
// titular del mes.
export const UMBRAL_COLOR_DIF = 200000;

interface FilaInforme {
  label: string;
  monto: number;
  anterior: number;
  nivel: 'total' | 'detalle' | 'resultado';
  // En las líneas de costo subir es malo; en ventas y resultados es al revés.
  subirEsBueno?: boolean;
}

function filasDelInforme(act: MesEERR, ant: MesEERR): FilaInforme[] {
  const e = act.eerr, a = ant.eerr;
  const linea = (bloque: 'costoVariable' | 'costosFijos', label: string): FilaInforme => ({
    label, nivel: 'detalle',
    monto: e[bloque].lineas.find((l) => l.label === label)?.monto ?? 0,
    anterior: a[bloque].lineas.find((l) => l.label === label)?.monto ?? 0,
  });
  const venta = (label: string): FilaInforme => ({
    label, nivel: 'detalle', subirEsBueno: true,
    monto: e.ventas.porCultivo.find((c) => c.label === label)?.monto ?? 0,
    anterior: a.ventas.porCultivo.find((c) => c.label === label)?.monto ?? 0,
  });

  const filas: FilaInforme[] = [
    { label: 'Ventas', monto: e.ventas.total, anterior: a.ventas.total, nivel: 'total', subirEsBueno: true },
    venta('Rúcula'), venta('Lechuga'), venta('Albahaca'),
    { label: 'Costo variable', monto: e.costoVariable.total, anterior: a.costoVariable.total, nivel: 'total' },
    ...LINEAS_VARIABLE.map((l) => linea('costoVariable', l.label)),
    { label: 'Costos fijos', monto: e.costosFijos.total, anterior: a.costosFijos.total, nivel: 'total' },
    ...FIJOS.map((l) => linea('costosFijos', l.label)),
    { label: 'Resultado final', monto: e.resultado, anterior: a.resultado, nivel: 'resultado', subirEsBueno: true },
    { label: 'Resultado sin inversión', monto: e.resultadoSinInversion, anterior: a.resultadoSinInversion, nivel: 'resultado', subirEsBueno: true },
  ];
  // Las líneas de detalle vacías en los dos meses se van; los totales y resultados quedan
  // siempre, porque un bloque en cero es información.
  return filas.filter((f) => f.nivel !== 'detalle' || Math.round(f.monto) !== 0 || Math.round(f.anterior) !== 0);
}

// ── El peso de cada rubro sobre las ventas ──────────────────────────────────────────
//
// La plata sola engaña cuando las ventas se mueven: un costo que sube $400.000 en un mes
// que vendió 30% más puede estar pesando MENOS que antes, y al revés. El peso sobre las
// ventas es lo que dice si el rubro mejoró o empeoró de verdad.
//
// La variación va en PUNTOS PORCENTUALES, no en %: pasar de 30% a 35% es +5 p.p., no
// +16,7%. Decirlo en % de un % es la forma más rápida de que nadie entienda el número.
//
// Y el color se da vuelta para los costos: que un costo pese MENOS es bueno y va en verde,
// aunque el número baje. Es lo contrario de la columna de plata, y es a propósito —
// `subirEsBueno` ya marca cuál es cuál.
function pesoSobreVentas(monto: number, ventas: number): number | null {
  return ventas > 0 ? Math.round((monto / ventas) * 1000) / 10 : null;
}

function filaHtml(f: FilaInforme, ventas: number, ventasAnt: number): string {
  const dif = Math.round(f.monto) - Math.round(f.anterior);
  const hayRef = Math.round(f.anterior) !== 0;
  const pct = hayRef ? Math.round((dif / Math.abs(Math.round(f.anterior))) * 100) : null;
  // Sin mes anterior la plata SÍ se puede decir —es plata que salió— pero el % no: una línea
  // nueva daría siempre "+100%", que no significa nada.
  const bueno = dif === 0 ? null : f.subirEsBueno ? dif > 0 : dif < 0;
  // Solo las diferencias grandes se pintan. Ver UMBRAL_COLOR_DIF.
  const pesa = Math.abs(dif) >= UMBRAL_COLOR_DIF;
  const color = bueno === null || !pesa ? '#6b7280' : bueno ? '#059669' : '#dc2626';
  const fuerte = pesa ? 800 : 500;
  const esTotal = f.nivel === 'total', esRes = f.nivel === 'resultado';
  const peso = esTotal || esRes ? 800 : 400;
  const bd = 'border-bottom:1px solid #eee';
  const fondo = esRes ? 'background:#fafaf9;' : '';
  const sangria = f.nivel === 'detalle' ? 'padding-left:26px' : '';

  // En la fila de Ventas el peso es siempre 100% y no dice nada: se deja vacío.
  const esVentas = f.label === 'Ventas';
  const pA = esVentas ? null : pesoSobreVentas(f.monto, ventas);
  const pB = esVentas ? null : pesoSobreVentas(f.anterior, ventasAnt);
  const pp = pA !== null && pB !== null ? Math.round((pA - pB) * 10) / 10 : null;
  // Para un costo, pesar menos es bueno. Para ventas y resultados, pesar más.
  const ppBueno = pp === null || pp === 0 ? null : (f.subirEsBueno ? pp > 0 : pp < 0);
  const colorPp = ppBueno === null ? '#9ca3af' : ppBueno ? '#059669' : '#dc2626';

  return `<tr>
    <td style="padding:6px 10px;${bd};${fondo}font-weight:${peso};${sangria}">${f.label}</td>
    <td style="padding:6px 10px;${bd};${fondo}text-align:right;font-weight:${esTotal || esRes ? 800 : 600};${esRes && f.monto < 0 ? 'color:#dc2626' : ''}">${$(f.monto)}</td>
    <td style="padding:6px 10px;${bd};${fondo}text-align:right;color:#9ca3af">${$(f.anterior)}</td>
    <td style="padding:6px 10px;${bd};${fondo}text-align:right;color:${color};font-weight:${fuerte}">${dif === 0 ? '·' : `${dif > 0 ? '+' : '−'}${$(Math.abs(dif))}`}</td>
    <td style="padding:6px 10px;${bd};${fondo}text-align:right;color:${color};font-weight:${fuerte}">${pct === null ? '—' : pct === 0 ? '·' : `${pct > 0 ? '↑' : '↓'} ${Math.abs(pct)}%`}</td>
    <td style="padding:6px 10px;${bd};${fondo}text-align:right;color:#6b7280">${pA === null ? '—' : `${pA.toString().replace('.', ',')}%`}</td>
    <td style="padding:6px 10px;${bd};${fondo}text-align:right;color:${colorPp};font-weight:700">${pp === null || pp === 0 ? '·' : `${pp > 0 ? '↑' : '↓'} ${Math.abs(pp).toString().replace('.', ',')} p.p.`}</td>
  </tr>`;
}

// ── El control de flujo de fondos, en el mail ───────────────────────────────────────
//
// El estado de resultados dice cuánto ganó el mes; esto dice dónde está esa plata. Son dos
// preguntas distintas y la segunda es la que se hace cualquiera al ver un resultado
// positivo y una caja que no creció.
//
// Usa origenYAplicacion, la misma función que la pantalla: un puente calculado aparte
// daría otro número y no habría forma de saber cuál mirar.
function flujoHtml(f: OrigenAplicacion | null): string {
  if (!f) return '';
  const fila = (label: string, monto: number, detalle: string, fuerte = false) => `<tr>
    <td style="padding:5px 10px;border-bottom:1px solid #f3f4f6;font-weight:${fuerte ? 700 : 400}">
      ${label}${detalle ? `<span style="display:block;font-size:11px;color:#9ca3af">${detalle}</span>` : ''}
    </td>
    <td style="padding:5px 10px;border-bottom:1px solid #f3f4f6;text-align:right;font-weight:${fuerte ? 800 : 700};color:${monto === 0 ? '#9ca3af' : monto > 0 ? '#059669' : '#b45309'}">
      ${monto === 0 ? '·' : `${monto > 0 ? '+' : '−'}${$(Math.abs(monto))}`}
    </td></tr>`;

  return `
  <h3 style="font-size:14px;margin:22px 0 6px">¿Dónde está esa plata?</h3>
  <p style="font-size:12px;color:#6b7280;margin:0 0 8px">
    Un resultado positivo y una caja que no creció es lo normal, no un error: se vendió y todavía no se cobró,
    se compró a crédito, se previsionó. Esto es el puente entre los dos.
  </p>
  <table style="border-collapse:collapse;width:100%;font-size:13px">
    <tbody>
      ${fila('Resultado del mes', f.resultado, '', true)}
      ${f.lineas.map((l) => fila(l.label, l.monto, l.detalle)).join('')}
      ${fila('Debería haber quedado en caja', f.cajaEsperada, '', true)}
      ${f.cajaReal === null
        ? `<tr><td colspan="2" style="padding:6px 10px;color:#b45309;font-size:12px">
             No hay saldos del resumen cargados, así que no hay contra qué comparar. Cargalos en el EERR y el
             control cierra solo.</td></tr>`
        : `${fila('Lo que de verdad se movió la caja', f.cajaReal, '', true)}
           <tr style="background:${Math.abs(f.sinExplicar || 0) > 1000 ? '#fffbeb' : '#f0fdf4'}">
             <td style="padding:6px 10px;font-weight:700;color:${Math.abs(f.sinExplicar || 0) > 1000 ? '#92400e' : '#166534'}">
               ${Math.abs(f.sinExplicar || 0) > 1000 ? 'Sin explicar' : '✓ Cierra'}
               ${(f.pistas || []).length
                 ? `<span style="display:block;font-size:11px;font-weight:400;color:#92400e">
                      Por dónde buscar: ${(f.pistas || []).slice(0, 3).map((x) => `${x.titulo} (${$(x.monto)})`).join(' · ')}
                    </span>`
                 : ''}
             </td>
             <td style="padding:6px 10px;text-align:right;font-weight:800;color:${Math.abs(f.sinExplicar || 0) > 1000 ? '#92400e' : '#166534'}">
               ${$(f.sinExplicar || 0)}
             </td>
           </tr>`}
    </tbody>
  </table>`;
}

// ── Las cuatro tarjetas de arriba ──────────────────────────────────────────────────
//
// El diseño lo pidió Marcos (9-dic-2026) con una maqueta. Los CONCEPTOS son los nuestros y
// no los de la maqueta: ahí decía "Margen de Contribución" y "EBITDA", que no son las
// líneas que calculamos. Mostrar un nombre contable que el EERR no calcula sería inventar
// un número; lo que cambia es cómo se presenta, no qué se presenta.
//
// Va en tabla y no en flex: Outlook ignora flex y apila las cuatro tarjetas en una columna.
function tarjetasHtml(act: MesEERR, ant: MesEERR): string {
  const e = act.eerr, a = ant.eerr;
  const ventas = e.ventas.total;
  const tarjeta = (titulo: string, monto: number, anterior: number, subirEsBueno: boolean, mostrarPeso: boolean) => {
    const dif = Math.round(monto) - Math.round(anterior);
    const pct = Math.round(anterior) ? Math.round((dif / Math.abs(Math.round(anterior))) * 1000) / 10 : null;
    const bueno = dif === 0 ? null : subirEsBueno ? dif > 0 : dif < 0;
    const pesa = Math.abs(dif) >= UMBRAL_COLOR_DIF;
    const color = bueno === null || !pesa ? '#6b7280' : bueno ? '#059669' : '#dc2626';
    const fondo = bueno === null || !pesa ? '#f3f4f6' : bueno ? '#ecfdf5' : '#fef2f2';
    const peso = mostrarPeso && ventas > 0 ? Math.round((monto / ventas) * 1000) / 10 : null;
    return `<td width="25%" valign="top" style="padding:0 5px">
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse">
        <tr><td style="border:1px solid #e5e7eb;border-radius:8px;padding:10px 12px">
          <p style="margin:0;font-size:11px;color:#6b7280;font-weight:600">${titulo}</p>
          <p style="margin:3px 0 0;font-size:17px;font-weight:800;color:${monto < 0 ? '#dc2626' : '#111827'}">${$(monto)}</p>
          <p style="margin:5px 0 0;font-size:11px">
            <span style="background:${fondo};color:${color};font-weight:700;padding:2px 6px;border-radius:999px">
              ${pct === null ? '—' : `${pct > 0 ? '+' : ''}${String(pct).replace('.', ',')}%`}
            </span>
            <span style="color:#9ca3af"> vs ${ant.label}</span>
          </p>
          ${peso === null ? '' : `<p style="margin:3px 0 0;font-size:11px;color:#9ca3af">${String(peso).replace('.', ',')}% s/ventas</p>`}
        </td></tr>
      </table>
    </td>`;
  };
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;margin:0 0 16px">
    <tr>
      ${tarjeta('Ventas', ventas, a.ventas.total, true, false)}
      ${tarjeta('Costo variable', e.costoVariable.total, a.costoVariable.total, false, true)}
      ${tarjeta('Costos fijos', e.costosFijos.total, a.costosFijos.total, false, true)}
      ${tarjeta('Resultado final', e.resultado, a.resultado, true, true)}
    </tr>
  </table>`;
}

// ── La segunda parte: qué hay adentro de los rubros bolsa ──────────────────────────
//
// Pedido de Marcos (9-dic-2026). Mantenimiento, Inversión y Otros son los tres renglones
// donde entra cualquier cosa: ver "$1.450.000 de Otros" y no saber de qué es hace que la
// línea no se pueda discutir, y es justo donde se esconde un gasto que no tendría que
// estar. Los otros rubros no hacen falta — un sueldo es un sueldo y un alquiler es un
// alquiler.
//
// Sale de los gastos del mes, filtrados por las MISMAS categorías que arma cada línea del
// EERR (se importan de lib/eerr): si acá se eligieran a mano, el detalle podría no sumar
// el total de la línea que dice explicar.
const RUBROS_A_DETALLAR = ['Mantenimiento', 'Inversión en equipamiento', 'Otros (abonos, seguros, trámites)'];

function detalleGastosHtml(gastos: Gasto[], anio: number, mes: number): string {
  const mm = String(mes).padStart(2, '0');
  const desde = `${anio}-${mm}-01`;
  const hasta = `${anio}-${mm}-${String(new Date(anio, mes, 0).getDate()).padStart(2, '0')}`;
  const delMes = (gastos || []).filter((g) => {
    const f = String(g.fecha || '').split(/[T ]/)[0];
    return f >= desde && f <= hasta;
  });

  const bloques = RUBROS_A_DETALLAR.map((label) => {
    const def = FIJOS.find((l) => l.label === label);
    if (!def) return '';
    const filas = delMes
      .filter((g) => def.cats.includes(g.categoria))
      .map((g) => ({
        fecha: String(g.fecha || '').split(/[T ]/)[0].slice(5).split('-').reverse().join('/'),
        que: String(g.descripcion || g.proveedor || '(sin descripción)'),
        proveedor: String(g.proveedor || ''),
        monto: Number(g.monto) || 0,
      }))
      .sort((a, b) => b.monto - a.monto);
    if (!filas.length) return '';
    const total = filas.reduce((a, f) => a + f.monto, 0);
    return `<p style="margin:16px 0 6px;font-size:13px;font-weight:800;color:#374151">
        ${label} <span style="color:#9ca3af;font-weight:600">— ${$(total)} en ${filas.length} gasto${filas.length === 1 ? '' : 's'}</span>
      </p>
      <table style="border-collapse:collapse;width:100%;font-size:12.5px">
        ${filas.map((f) => `<tr>
          <td style="padding:4px 8px;border-bottom:1px solid #f3f4f6;color:#9ca3af;width:46px">${f.fecha}</td>
          <td style="padding:4px 8px;border-bottom:1px solid #f3f4f6">
            ${f.que}${f.proveedor && f.proveedor !== f.que ? `<span style="color:#9ca3af"> · ${f.proveedor}</span>` : ''}
          </td>
          <td style="padding:4px 8px;border-bottom:1px solid #f3f4f6;text-align:right;font-weight:700;white-space:nowrap">${$(f.monto)}</td>
        </tr>`).join('')}
      </table>`;
  }).filter(Boolean);

  if (!bloques.length) return '';
  return `<div style="margin-top:22px;padding-top:14px;border-top:2px solid #e5e7eb">
    <h3 style="margin:0 0 2px;font-size:15px">Qué hay adentro de los rubros bolsa</h3>
    <p style="margin:0 0 4px;font-size:11.5px;color:#9ca3af">
      Mantenimiento, inversión y otros, gasto por gasto. Son los tres renglones donde entra
      cualquier cosa, y los únicos que no se pueden discutir mirando solo el total.
    </p>
    ${bloques.join('')}
  </div>`;
}

export function construirHtmlCierre(act: MesEERR, ant: MesEERR, fondos: OrigenAplicacion | null = null, gastos: Gasto[] = []): string {
  const filas = filasDelInforme(act, ant);
  const e = act.eerr;
  const margen = e.ventas.total > 0 ? Math.round((e.resultado / e.ventas.total) * 1000) / 10 : null;
  const margenAnt = ant.eerr.ventas.total > 0 ? Math.round((ant.eerr.resultado / ant.eerr.ventas.total) * 1000) / 10 : null;

  const avisos = [
    // En un mail no hay a dónde hacer click que sirva igual, así que va el texto. El link
    // vive en la pantalla, que es donde se arregla.
    ...e.avisos.map((a) => a.texto),
    // Un mes sin previsiones confirmadas no está cerrado, y en un informe que se manda por
    // mail eso no se puede dejar implícito: el resultado se lee como definitivo.
    ...(act.previsionesConfirmadas ? [] : ['Las previsiones de despidos y SAC no están confirmadas: el resultado no las incluye.']),
  ];

  return `<div style="font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;max-width:720px;color:#111">
    <h2 style="margin:0 0 2px;font-size:20px">Cierre de ${MESES_CORTO_EERR[act.mes - 1]} ${act.anio}</h2>
    <p style="margin:0 0 16px;font-size:12.5px;color:#6b7280">
      Estado de resultados · comparado contra ${ant.label} · valores en pesos
    </p>

    ${tarjetasHtml(act, ant)}

    <table style="border-collapse:collapse;width:100%;font-size:13px;margin-bottom:10px">
      <thead><tr style="background:#f5f5f5">
        <th style="padding:6px 10px;text-align:left">Concepto</th>
        <th style="padding:6px 10px;text-align:right">${act.label}</th>
        <th style="padding:6px 10px;text-align:right">${ant.label}</th>
        <th style="padding:6px 10px;text-align:right">Dif. $</th>
        <th style="padding:6px 10px;text-align:right">Dif. %</th>
        <th style="padding:6px 10px;text-align:right">% s/ventas</th>
        <th style="padding:6px 10px;text-align:right">Δ p.p.</th>
      </tr></thead>
      <tbody>${filas.map((f) => filaHtml(f, e.ventas.total, ant.eerr.ventas.total)).join('')}</tbody>
    </table>

    <p style="margin:0 0 16px;font-size:12px;color:#6b7280">
      Margen sobre ventas: <strong>${margen === null ? '—' : margen + '%'}</strong>
      ${margenAnt === null ? '' : ` <span style="color:#9ca3af">(${margenAnt}% en ${ant.label})</span>`}
      · Inversión en equipamiento del mes: <strong>${$(e.inversion)}</strong>
    </p>

    <p style="margin:0 0 16px;font-size:11px;color:#9ca3af">
      En rojo lo que empeoró por más de ${$(UMBRAL_COLOR_DIF)}: un costo que subió o un resultado que bajó.
      Las diferencias más chicas se muestran en gris — pasaron, pero no son el titular del mes. Van el % y la plata porque no dicen lo mismo —
      una línea chica que se duplica da +100% y son dos mangos, y un 5% de sueldos es mucha plata. Una línea que no existía
      el mes anterior muestra la plata y deja el % vacío, porque ahí el porcentaje no está definido.
      <br />La columna <strong>% s/ventas</strong> es cuánto pesa cada rubro sobre lo vendido, y <strong>Δ p.p.</strong>
      cuánto cambió ese peso contra ${ant.label}, en puntos porcentuales. Ahí el color va al revés de la plata: que un
      costo pese MENOS es bueno aunque el número baje. Es lo que dice si el rubro mejoró de verdad — un costo puede
      subir en plata y pesar menos, si las ventas subieron más que él.
    </p>

    ${flujoHtml(fondos)}

    ${avisos.length === 0 ? '' : `
    <div style="border:1px solid #fde68a;background:#fffbeb;border-radius:8px;padding:10px 12px;font-size:12.5px">
      <strong>Para revisar antes de dar el mes por cerrado:</strong>
      <ul style="margin:6px 0 0;padding-left:18px">${avisos.map((a) => `<li style="margin:2px 0">${a}</li>`).join('')}</ul>
    </div>`}

    ${detalleGastosHtml(gastos, act.anio, act.mes)}
  </div>`;
}

export function construirTextoCierre(act: MesEERR, ant: MesEERR): string {
  const L: string[] = [`*Cierre de ${act.label}* (vs. ${ant.label})`, ''];
  for (const f of filasDelInforme(act, ant)) {
    if (f.nivel === 'detalle') continue;  // en texto, solo los totales y los resultados
    const dif = Math.round(f.monto) - Math.round(f.anterior);
    const pct = Math.round(f.anterior) ? Math.round((dif / Math.abs(Math.round(f.anterior))) * 100) : null;
    // Sin cambio no se escribe "(+$0)": es ruido en una lista que se lee de un vistazo.
    if (dif === 0) { L.push(`${f.label}: ${$(f.monto)} (igual)`); continue; }
    L.push(`${f.label}: ${$(f.monto)} (${dif > 0 ? '+' : '−'}${$(Math.abs(dif))}${pct === null ? '' : `, ${pct > 0 ? '↑' : '↓'}${Math.abs(pct)}%`})`);
  }
  if (!act.previsionesConfirmadas) L.push('', '⚠️ Previsiones sin confirmar: el resultado no las incluye.');
  return L.join('\n');
}

// Manda el informe de un mes puntual. Devuelve el error en vez de tirarlo, para que la
// pantalla pueda decir qué pasó y no un "algo falló".
export async function enviarInformeCierre(anio: number, mes: number, destino?: string): Promise<{ ok: boolean; error?: string }> {
  if (!process.env.RESEND_API_KEY) return { ok: false, error: 'RESEND_API_KEY no configurada' };
  try {
    // A quién va lo dice la hoja Configuracion, igual que el resto de los avisos. El
    // `destino` explícito sigue ganando: es para mandarse una prueba a uno mismo sin
    // tocar la configuración de todos.
    const destinatarios = destino
      ? [destino]
      : destinatariosDe(CLAVE_INFORME_CIERRE, await readSheet<ConfigItem>('Configuracion').catch(() => []) as any);
    if (!destinatarios.length) return { ok: false, error: 'sin destinatarios' };
    const d = await cargarDatosHistorico();
    const act = calcularMes(d, anio, mes);
    let mesPrev = mes - 1, anioPrev = anio;
    if (mesPrev === 0) { mesPrev = 12; anioPrev--; }
    const ant = calcularMes(d, anioPrev, mesPrev);

    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'Xavia App <ventas@xavia.com.ar>',
        to: destinatarios,
        subject: `Cierre ${act.label} — Xavia`,
        html: construirHtmlCierre(act, ant, null, d.datos.gastos),
        text: construirTextoCierre(act, ant),
      }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      return { ok: false, error: (err as any).message || `HTTP ${res.status}` };
    }
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: e?.message || 'Error al armar el informe' };
  }
}
