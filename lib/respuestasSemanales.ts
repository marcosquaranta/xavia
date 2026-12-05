// ══ Las respuestas de cada responsable al reporte semanal ═════════════════════════════
//
// Pedido de Marcos (5-dic-2026): "sería ideal que me pongas abajo 'hacer una respuesta
// sobre sus temas', donde le ponga las alertas y le dé la opción de contestar a cada una
// rápidamente, y que después pueda enviar un mail con el resumen de lo que contestó".
//
// Hasta acá el reporte iba en una sola dirección: salía los viernes, cada uno lo leía, y
// lo que hizo al respecto no volvía nunca. La semana siguiente el mismo cliente aparecía
// otra vez sin pedir y no había forma de saber si alguien lo había llamado.
//
// ── Por qué se guardan las alertas y no se recalculan ──
//
// La pantalla de respuestas podría volver a calcular el reporte y mostrar las alertas de
// hoy. Sería más simple y estaría mal: el reporte se manda el viernes y se contesta el
// lunes, y para entonces los números cambiaron. Alguien contestaría sobre una lista que no
// es la que recibió, y la respuesta quedaría pegada a una alerta distinta de la que leyó.
//
// Entonces: cuando el reporte se manda, sus alertas quedan escritas acá con la fecha de
// esa semana. La pantalla muestra ESAS, y la respuesta se guarda en la misma fila.

import { asegurarHoja, readSheet, updateRow, appendRowObj } from './sheets';
import type { Destacado, AreaDestacado } from './reporteSemanal';

export const HOJA_RESPUESTAS = 'RespuestasSemanales';
export const HEADERS_RESPUESTAS = [
  'id_fila', 'semana', 'area', 'tono', 'titulo', 'detalle',
  'respuesta', 'respondido_por', 'respondido_en',
];

export interface RespuestaSemanal {
  // semana + un número de orden. Es la clave con la que la pantalla guarda: el título solo
  // no sirve, porque dos clientes pueden generar alertas con el mismo texto.
  id_fila: string;
  semana: string;        // el viernes en que salió el reporte (ISO)
  area: string;          // 'ventas' | 'operaciones'
  tono: string;
  titulo: string;
  detalle: string;
  respuesta: string;
  respondido_por: string;
  respondido_en: string;
}

// Deja escritas las alertas de esta semana. Se llama al mandar el reporte.
//
// Si la semana ya estaba escrita no se duplica ni se pisa: el reporte se puede volver a
// mandar a mano, y reescribir las filas borraría las respuestas que ya estaban cargadas.
export async function guardarAlertasDeLaSemana(
  semana: string, destacados: Destacado[],
): Promise<{ ok: boolean; guardadas: number; error?: string }> {
  try {
    await asegurarHoja(HOJA_RESPUESTAS, HEADERS_RESPUESTAS);
    const previas = await leerRespuestas();
    if (previas.some((r) => r.semana === semana)) {
      return { ok: true, guardadas: 0 };
    }
    // Solo lo que hay que mirar. Un "la venta subió 30%" es una buena noticia, no un tema
    // que alguien tenga que contestar, y llenar la pantalla con eso hace que las tres que
    // sí importan se pierdan.
    const paraResponder = destacados.filter((x) => x.tono === 'malo' || x.tono === 'aviso');
    let i = 0;
    for (const x of paraResponder) {
      i += 1;
      await appendRowObj(HOJA_RESPUESTAS, {
        id_fila: `${semana}-${String(i).padStart(2, '0')}`,
        semana, area: x.area, tono: x.tono,
        titulo: x.titulo, detalle: x.detalle,
        respuesta: '', respondido_por: '', respondido_en: '',
      });
    }
    return { ok: true, guardadas: paraResponder.length };
  } catch (e: any) {
    return { ok: false, guardadas: 0, error: e?.message || 'no se pudieron guardar las alertas' };
  }
}

export async function leerRespuestas(): Promise<RespuestaSemanal[]> {
  return readSheet<RespuestaSemanal>(HOJA_RESPUESTAS).catch(() => []);
}

// Las alertas del área, de la última semana que haya. "La última" y no "la de hoy": el
// reporte sale el viernes y se contesta el lunes o el martes, y pedir la fecha exacta
// obligaría a que el link caduque en tres días.
export async function alertasPendientes(area: AreaDestacado): Promise<{
  semana: string; filas: RespuestaSemanal[];
}> {
  const todas = await leerRespuestas();
  const semanas = [...new Set(todas.map((r) => String(r.semana || '')).filter(Boolean))].sort();
  const semana = semanas[semanas.length - 1] || '';
  if (!semana) return { semana: '', filas: [] };
  return {
    semana,
    filas: todas.filter((r) => r.semana === semana && String(r.area) === area),
  };
}

export async function guardarRespuestas(
  filas: { id_fila: string; respuesta: string }[], usuario: string,
): Promise<number> {
  const ahora = new Date().toISOString();
  let n = 0;
  for (const f of filas) {
    const txt = String(f.respuesta || '').trim();
    // Sin texto no se escribe nada: dejar un renglón en blanco no es una respuesta, y
    // marcarlo como respondido haría pensar que alguien lo miró.
    if (!txt) continue;
    await updateRow(HOJA_RESPUESTAS, 'id_fila', String(f.id_fila), {
      respuesta: txt, respondido_por: usuario, respondido_en: ahora,
    }).catch(() => false);
    n += 1;
  }
  return n;
}
