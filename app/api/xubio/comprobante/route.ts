import { NextRequest, NextResponse } from 'next/server';
import { isAdmin } from '@/lib/auth';
import { xubioGet, getComprobantes } from '@/lib/xubio';
import { claveComprobante } from '@/lib/comprobantes';
import { fechaArgentinaHoy } from '@/lib/ocupacion';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// ── Un comprobante de Xubio, entero y crudo ──────────────────────────────────────────
//
// Por qué hace falta: la LISTA de comprobantes (comprobanteVentaBean?fechaDesde=…) viene
// resumida, y el campo que vincula una nota de crédito con su factura NO aparece ahí. De esa
// lista salió, hace unas semanas, la conclusión equivocada de que Xubio no exponía el campo.
//
// Esto lee UN comprobante por su id y devuelve el bean tal cual, sin filtrar ni renombrar
// nada. Si Marcos vinculó una NC a mano en Xubio, acá se ve con qué nombre y en qué forma
// viaja el vínculo — que es el único dato que no se puede deducir leyendo nuestro código.
//
//   /api/xubio/comprobante?numero=A-00002-00000073
//   /api/xubio/comprobante?id=123456
//
// Solo lectura, solo admin.
export async function GET(req: NextRequest) {
  if (!(await isAdmin())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    const url = new URL(req.url);
    const numero = String(url.searchParams.get('numero') || '').trim();
    const idPedido = Number(url.searchParams.get('id')) || 0;
    const dias = Math.min(730, Math.max(30, Number(url.searchParams.get('dias')) || 120));

    let transaccionid = idPedido;
    let resumen: any = null;

    if (!transaccionid) {
      if (!numero) return NextResponse.json({ error: 'Pasá ?numero=A-00002-00000073 o ?id=<transaccionid>' }, { status: 400 });
      const hoy = fechaArgentinaHoy();
      const desde = new Date(Date.parse(`${hoy}T12:00:00Z`) - dias * 86400000).toISOString().slice(0, 10);
      const comps = await getComprobantes(desde, hoy);
      const clave = claveComprobante(numero);
      resumen = comps.find((c: any) => claveComprobante(c?.numeroDocumento) === clave) || null;
      if (!resumen) {
        return NextResponse.json({
          ok: false,
          error: `No se encontró ${numero} en los últimos ${dias} días. Probá con ?dias=365 o pasá ?id=<transaccionid>.`,
        }, { status: 404 });
      }
      transaccionid = Number(resumen.transaccionid) || 0;
    }

    // El bean completo. Se prueban las dos formas de pedirlo porque Xubio no es consistente
    // entre endpoints, y lo que importa acá es traerlo, no cuál de las dos funcionó.
    const intentos = [`comprobanteVentaBean/${transaccionid}`, `comprobanteVentaBean?transaccionid=${transaccionid}`];
    let bean: any = null;
    const errores: string[] = [];
    for (const path of intentos) {
      try {
        const r = await xubioGet<any>(path);
        const uno = Array.isArray(r) ? r[0] : r;
        if (uno && typeof uno === 'object') { bean = uno; break; }
      } catch (e: any) {
        errores.push(`${path}: ${e?.message || e}`);
      }
    }

    if (!bean) {
      return NextResponse.json({ ok: false, transaccionid, resumen, errores, error: 'No se pudo leer el comprobante entero.' }, { status: 502 });
    }

    // Las claves cuyo nombre suena a vínculo con otro comprobante. Es un atajo para no
    // tener que leer el bean entero a ojo.
    const sospechosas = Object.keys(bean).filter((k) => /asoc|relac|origen|referen|comprob/i.test(k));

    return NextResponse.json({
      ok: true,
      transaccionid,
      numeroDocumento: bean?.numeroDocumento ?? resumen?.numeroDocumento ?? null,
      tipo: bean?.tipo ?? null,
      clavesQueSuenanAVinculo: Object.fromEntries(sospechosas.map((k) => [k, bean[k]])),
      claves: Object.keys(bean).sort(),
      bean,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'server_error' }, { status: 500 });
  }
}
