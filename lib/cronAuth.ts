import type { NextRequest } from 'next/server';

// ── ¿Esto lo disparó el reloj de Vercel? ─────────────────────────────────────────────
//
// Para los procesos que solo mandan un mail nuestro. Exigir CRON_SECRET los dejaba afuera en
// silencio, porque no está cargada en Vercel: el 30-dic-2026 no salieron ni el mail de
// facturas para aprobar ni el reporte de comprobantes. Marcos pidió no depender de la clave
// (31-dic-2026). Si algún día se la carga, vuelve a ser lo único que vale.
//
// Sin clave se lo reconoce por cómo se presenta, y eso se puede imitar. Por eso `conClave`:
// lo que emite comprobantes tiene que pedir eso, o una sesión de administrador.
export function delReloj(req: NextRequest): { es: boolean; conClave: boolean } {
  const clave = process.env.CRON_SECRET;
  if (clave) {
    const es = req.headers.get('authorization') === `Bearer ${clave}`;
    return { es, conClave: es };
  }
  return { es: /^vercel-cron\//i.test(req.headers.get('user-agent') || ''), conClave: false };
}
