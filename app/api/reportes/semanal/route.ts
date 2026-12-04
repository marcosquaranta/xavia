import { NextRequest, NextResponse } from 'next/server';
import { isAdmin } from '@/lib/auth';
import { enviarReporteSemanal, obtenerDatosReporteSemanal } from '@/lib/reporteSemanal';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

// Reporte semanal por mail (ventas, cosecha, ciclos, ocupación, siembra, alertas).
// Lo dispara Vercel Cron (vercel.json) todos los viernes a las 9am (ART).
//
// ── `?descarte=1`: qué lotes figuran descartados, y en qué ventana ──────────────────────
//
// La alerta de "Descarte alto" da un porcentaje de cuatro semanas, lo compara contra tres
// ventanas distintas y lista seis lotes. Cuando un número no cierra —el 4-dic-2026 salió
// "esta semana 43% · el mes 0%"— no había forma de ver el detalle sin abrir la planilla de
// Movimientos y filtrar a mano. Marcos preguntó exactamente eso: "¿me podés indicar qué
// lotes figuran descartados esta semana?".
//
// Esto lo contesta: cada ventana por separado, con TODOS los lotes y cuánto descartó cada
// uno. No manda ningún mail — solo lee.
export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const authHeader = req.headers.get('authorization');
  const cronSecret = process.env.CRON_SECRET;
  const esCron = !cronSecret || authHeader === `Bearer ${cronSecret}`;

  // Mirar no es mandar: para ver el detalle alcanza con ser admin. Para disparar el mail a
  // todo el equipo, sigue haciendo falta el cron (o un admin, que es quien lo pediría).
  const verDescarte = url.searchParams.get('descarte') === '1';
  if (!esCron && !(await isAdmin())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  if (verDescarte) {
    const d = await obtenerDatosReporteSemanal();
    const ventana = (lista: typeof d.descartePorFase) => lista.map((f) => ({
      cultivo: f.cultivo,
      fases: {
        'plantin_f1': { descarte: f.plantinF1, base: f.basePlantinF1, pct: f.basePlantinF1 > 0 ? Math.round((f.plantinF1 / f.basePlantinF1) * 1000) / 10 : null, lotes: f.detallePlantinF1 },
        'f1_f2': { descarte: f.f1F2, base: f.baseF1F2, pct: f.baseF1F2 > 0 ? Math.round((f.f1F2 / f.baseF1F2) * 1000) / 10 : null, lotes: f.detalleF1F2 },
        'f2_cosecha': { descarte: f.f2Cosecha, base: f.baseF2Cosecha, pct: f.baseF2Cosecha > 0 ? Math.round((f.f2Cosecha / f.baseF2Cosecha) * 1000) / 10 : null, lotes: f.detalleF2Cosecha },
      },
      camara: { paquetes: f.camara, plantas: f.camaraPlantas, base: f.baseCamara },
    }));
    return NextResponse.json({
      ok: true,
      generado: d.fechaGenerado,
      // Qué significa cada ventana, dicho acá: sin esto hay que ir a leer el código para
      // saber si "el mes" es el mes en curso o el pasado, que es de dónde salió la duda.
      ventanas: {
        estaSemana: 'los últimos 7 días, de hoy hacia atrás',
        semanaAnterior: 'los 7 días anteriores a esos',
        mesPasado: 'el mes calendario anterior, completo',
        ultimas4Semanas: 'desde el lunes de hace 4 semanas hasta hoy — es el número del título de la alerta',
      },
      estaSemana: ventana(d.descarteSemana),
      semanaAnterior: ventana(d.descarteSemanaAnterior),
      mesPasado: ventana(d.descarteMes),
      ultimas4Semanas: ventana(d.descartePorFase),
    });
  }

  const r = await enviarReporteSemanal();
  return NextResponse.json(r, { status: r.ok ? 200 : 500 });
}
