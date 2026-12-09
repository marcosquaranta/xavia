// ── Los pasos del cierre que se marcan a mano ────────────────────────────────────────
//
// Hay pasos que la app puede verificar sola —si el stock está cargado, si los saldos
// cuadran— y otros que no: bajar el resumen del banco, comparar contra el Excel, dar el mes
// por cerrado. Esos últimos venían como recordatorio en gris, sin forma de tildarlos, así
// que cada vez que se volvía a la pantalla había que acordarse de cuáles ya estaban hechos.
//
// Se guarda por mes y por paso. Y se guarda el id del paso, no su posición: si mañana se
// agrega un paso en el medio, un marcado guardado como "paso 4" pasaría a tildar otra cosa.

import { appendRowObj, asegurarHoja, readSheet, updateRow } from './sheets';

export const HOJA_CIERRE = 'CierreChecklist';
export const HEADERS_CIERRE = ['clave', 'anio', 'mes', 'paso', 'hecho', 'usuario', 'fecha'];

export interface PasoManual {
  clave: string;   // anio-mes-paso
  anio: number | string;
  mes: number | string;
  paso: string;
  hecho: string;   // 'SI' o vacío
  usuario: string;
  fecha: string;
}

const clave = (anio: number, mes: number, paso: string) => `${anio}-${mes}-${paso}`;

export async function leerPasosManuales(): Promise<PasoManual[]> {
  return readSheet<PasoManual>(HOJA_CIERRE).catch(() => []);
}

// Los pasos marcados de un mes, como set de ids.
export function marcadosDelMes(filas: PasoManual[], anio: number, mes: number): Set<string> {
  const out = new Set<string>();
  for (const f of filas || []) {
    if (String(f?.hecho || '').toUpperCase() !== 'SI') continue;
    if (String(f?.anio) !== String(anio) || String(f?.mes) !== String(mes)) continue;
    const p = String(f?.paso || '').trim();
    if (p) out.add(p);
  }
  return out;
}

export async function marcarPaso(args: {
  anio: number; mes: number; paso: string; hecho: boolean; usuario: string;
}): Promise<void> {
  await asegurarHoja(HOJA_CIERRE, HEADERS_CIERRE);
  const k = clave(args.anio, args.mes, args.paso);
  const previas = await leerPasosManuales();
  const campos = {
    hecho: args.hecho ? 'SI' : '',
    usuario: args.usuario,
    fecha: new Date().toISOString().slice(0, 10),
  };
  if (previas.some((f) => String(f.clave) === k)) {
    await updateRow(HOJA_CIERRE, 'clave', k, campos);
  } else {
    await appendRowObj(HOJA_CIERRE, {
      clave: k, anio: args.anio, mes: args.mes, paso: args.paso, ...campos,
    });
  }
}

// ── En qué mes tiene que abrir un informe ────────────────────────────────────────────
//
// Nunca en el mes en curso. Un informe del mes actual siempre está mal y de la peor
// manera: muestra los ingresos de los días que van contra gastos fijos que ya se pagaron
// enteros, y la mitad de las ventas todavía no se facturaron. El resultado da cualquier
// cosa, y el que entra a mirar "cómo venimos" se encuentra con un número que no significa
// nada — o peor, que parece una alarma.
//
// La regla es el mes anterior, salvo que ya se haya dado un mes MÁS RECIENTE por cerrado:
// el que cierra diciembre el 31 de diciembre quiere ver diciembre, no noviembre. Al revés
// no: si hace tres meses que nadie tilda el cierre, igual abre en el mes anterior y no en
// el último tildado, porque un informe clavado tres meses atrás se lee como que la app
// dejó de actualizarse.
//
// El mes en curso se sigue pudiendo ver: está a un click del botón de siguiente.
export function mesDelInforme(filas: PasoManual[], hoy: Date = new Date()): { anio: number; mes: number } {
  const previo = new Date(hoy.getFullYear(), hoy.getMonth() - 1, 1);
  let anio = previo.getFullYear(), mes = previo.getMonth() + 1;

  for (const f of filas || []) {
    if (String(f?.paso || '').trim() !== 'cierre_validado') continue;
    if (String(f?.hecho || '').toUpperCase() !== 'SI') continue;
    const a = Number(f?.anio), m = Number(f?.mes);
    if (!a || !m || m < 1 || m > 12) continue;
    // Un mes futuro tildado por error no puede arrastrar el informe adelante.
    if (a * 12 + m > hoy.getFullYear() * 12 + (hoy.getMonth() + 1)) continue;
    if (a * 12 + m > anio * 12 + mes) { anio = a; mes = m; }
  }
  return { anio, mes };
}
