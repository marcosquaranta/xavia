import { NextRequest, NextResponse } from 'next/server';
import { isAdmin, getCurrentUser } from '@/lib/auth';
import { appendRowObj, asegurarHoja, readRaw, readSheet, setRowByHeader } from '@/lib/sheets';
import { HOJA_PRECIOS_HIST, HEADERS_PRECIOS_HIST, detectarCambios, type CambioPrecio } from '@/lib/preciosHistorico';
import type { PrecioVenta } from '@/lib/types';
import { PROD_KEYS } from '@/lib/articulos';
import { leerArticulosExtra } from '@/lib/articulosVenta';
import { asegurarColumnasArticulos } from '@/lib/articulosSheets';
import { fechaArgentinaHoy } from '@/lib/ocupacion';

// ── Guardar muchos precios de una ────────────────────────────────────────────────────
//
// Existe por la grilla de precios (app/admin/precios): ahí se aumenta a veinte clientes en
// una pasada. Con el endpoint de a uno, eso son veinte POST y cada uno vuelve a leer la hoja
// Precios entera y a releerla en crudo — cuarenta lecturas de Sheets en fila, que tarda
// minutos y se corta a la mitad dejando la mitad de los clientes aumentados y la otra mitad
// no. Un aumento aplicado a medias es peor que uno que no se aplicó: no hay forma de saber
// desde afuera dónde quedó.
//
// Acá la hoja se lee UNA vez, se escriben todas las filas, y el historial se anota al final.
// La escritura sigue siendo fila por fila porque Precios no tiene id único y hay que ubicar
// cada una por id_control + sucursal_obs, pero las lecturas son dos en total.
//
// Lo que NO hace es transacción: Sheets no la ofrece. Si falla a mitad de camino, devuelve
// cuáles se guardaron y cuáles no, con nombre. Que la pantalla pueda decir exactamente qué
// quedó a medias es lo más cerca de atómico que se puede estar acá.
export const maxDuration = 300;

interface CambioPedido {
  id_control: string;
  nombre_cliente?: string;
  sucursal_obs: string;
  // Solo los productos que se tocaron. Los demás se preservan de lo que ya estaba.
  precios: Record<string, number>;
}

export async function POST(req: NextRequest) {
  await asegurarColumnasArticulos();
  if (!(await isAdmin())) return NextResponse.json({ error: 'no_auth' }, { status: 401 });

  try {
    const body = await req.json();
    const pedidos: CambioPedido[] = Array.isArray(body?.cambios) ? body.cambios : [];
    if (!pedidos.length) return NextResponse.json({ error: 'sin_cambios' }, { status: 400 });

    const clavesTodas = [...PROD_KEYS, ...(await leerArticulosExtra()).map((a) => a.key)];
    const validas = new Set(clavesTodas);

    const precios = await readSheet<PrecioVenta>('Precios');
    const raw = await readRaw('Precios');
    const headers = raw[0] || [];
    const idxId = headers.indexOf('id_control'), idxSuc = headers.indexOf('sucursal_obs');

    const guardados: string[] = [];
    const fallados: { cliente: string; error: string }[] = [];
    const paraHistorial: { pedido: CambioPedido; cambios: ReturnType<typeof detectarCambios> }[] = [];

    for (const p of pedidos) {
      const id = String(p?.id_control || '').trim();
      const suc = String(p?.sucursal_obs || '').trim();
      const quien = `${p?.nombre_cliente || id}${suc ? ` (${suc})` : ''}`;
      if (!id || !suc) { fallados.push({ cliente: quien, error: 'faltan id_control o sucursal' }); continue; }

      try {
        const existe = precios.find((x) => String(x.id_control) === id && x.sucursal_obs === suc);
        // Lo pedido manda; lo que no se pidió se preserva. Toda clave del catálogo va en el
        // objeto aunque no haya cambiado: setRowByHeader escribe la fila ENTERA y una columna
        // que falte queda en blanco, que es un precio borrado sin aviso.
        const camposObj: Record<string, any> = {
          id_control: id,
          nombre_cliente: p.nombre_cliente || (existe as any)?.nombre_cliente || '',
          sucursal_obs: suc,
          ...Object.fromEntries(clavesTodas.map((k) => {
            const pedido = p.precios?.[k];
            const usa = pedido !== undefined && validas.has(k) && Number.isFinite(Number(pedido));
            return [k, usa ? Math.max(0, Number(pedido)) : (Number((existe as any)?.[k]) || 0)];
          })),
        };

        const cambios = detectarCambios(existe as any, camposObj);

        if (existe) {
          const rowIdx = raw.findIndex((r, i) => i > 0 && String(r[idxId]) === id && r[idxSuc] === suc);
          if (rowIdx <= 0) throw new Error('no se encontró la fila en la planilla');
          await setRowByHeader('Precios', rowIdx + 1, headers, camposObj);
        } else {
          await appendRowObj('Precios', camposObj);
        }
        guardados.push(quien);
        if (cambios.length) paraHistorial.push({ pedido: { ...p, id_control: id, sucursal_obs: suc }, cambios });
      } catch (e: any) {
        fallados.push({ cliente: quien, error: e?.message || 'error al guardar' });
      }
    }

    // El historial va DESPUÉS y no rompe la respuesta si falla: perder el precio nuevo por
    // no poder anotar el cambio sería mucho peor que quedarse sin el dato histórico. Es la
    // misma decisión que toma el endpoint de a uno.
    let historial = 0;
    try {
      if (paraHistorial.length) {
        await asegurarHoja(HOJA_PRECIOS_HIST, HEADERS_PRECIOS_HIST);
        const previos = await readSheet<CambioPrecio>(HOJA_PRECIOS_HIST).catch(() => [] as CambioPrecio[]);
        let seq = previos.reduce((a, c) => Math.max(a, parseInt(String(c.id_cambio).replace(/\D/g, ''), 10) || 0), 0);
        const user = await getCurrentUser();
        const hoy = fechaArgentinaHoy();
        for (const { pedido, cambios } of paraHistorial) {
          for (const c of cambios) {
            seq++;
            await appendRowObj(HOJA_PRECIOS_HIST, {
              id_cambio: `PH-${String(seq).padStart(5, '0')}`,
              fecha: hoy,
              id_control: pedido.id_control,
              nombre_cliente: pedido.nombre_cliente || '',
              sucursal_obs: pedido.sucursal_obs,
              producto: c.producto,
              precio_anterior: c.anterior,
              precio_nuevo: c.nuevo,
              variacion_pct: c.variacionPct,
              usuario: user?.email || '',
            });
            historial++;
          }
        }
      }
    } catch (e) {
      console.error('[precios/grilla] no se pudo registrar el historial:', e);
    }

    return NextResponse.json({
      ok: fallados.length === 0,
      guardados: guardados.length,
      historial,
      // Con nombre y no solo un número: si quedó a medias, hay que poder decir cuáles.
      fallados,
    }, { status: fallados.length && !guardados.length ? 500 : 200 });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'server_error' }, { status: 500 });
  }
}
