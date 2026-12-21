import { NextRequest, NextResponse } from 'next/server';
import { isAdmin, getCurrentUser } from '@/lib/auth';
import { appendRowObj, asegurarColumnas, asegurarHoja, readRaw, readSheet, setRowByHeader } from '@/lib/sheets';
import { HOJA_PRECIOS_HIST, HEADERS_PRECIOS_HIST, detectarCambios, type CambioPrecio } from '@/lib/preciosHistorico';
import type { ClienteVenta, PrecioVenta } from '@/lib/types';
import { COL_LISTA, HOJA_LISTA, ID_LISTA, esFilaLista, filaLista, repartirLista, type ReparticionLista } from '@/lib/listaPrecios';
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
    // Pisar las excepciones, solo en este guardado. No se guarda en ningun lado: viene
    // marcado desde la pantalla cada vez que se quiere, y se apaga al terminar.
    const forzarLista = body?.forzar_lista === true;
    if (!pedidos.length) return NextResponse.json({ error: 'sin_cambios' }, { status: 400 });

    const clavesTodas = [...PROD_KEYS, ...(await leerArticulosExtra()).map((a) => a.key)];
    const validas = new Set(clavesTodas);

    // La columna que dice quien sigue la lista comun. Se asegura al guardar y no al leer:
    // es el unico momento en que importa que exista.
    await asegurarColumnas('Clientes', [COL_LISTA]).catch(() => {});

    const precios = await readSheet<PrecioVenta>('Precios');
    const filasLista = await readSheet<PrecioVenta>(HOJA_LISTA).catch(() => [] as PrecioVenta[]);
    const raw = await readRaw('Precios');
    const headers = raw[0] || [];
    const idxId = headers.indexOf('id_control'), idxSuc = headers.indexOf('sucursal_obs');

    // ── La lista comun reparte sola ────────────────────────────────────────────────
    //
    // Si entre los cambios viene la fila de la lista, se agregan a la cola los clientes
    // que la siguen. No se decide nada nuevo aca: repartirLista() ya sabe a quien le toca
    // —al que tenia el precio VIEJO de la lista— y a quien no —al que tenia otra cosa,
    // que es por definicion una excepcion puesta a mano—.
    //
    // Se agregan como pedidos normales a proposito. Asi escriben por el mismo camino que
    // todo lo demas, quedan en el mismo historial de precios con su propia fila por
    // cliente, y si uno falla se reporta con nombre igual que cualquier otro. Una lista
    // que escribiera por un atajo propio seria una segunda forma de cambiar un precio, y
    // el dia que los numeros no cierren habria dos lugares donde buscar.
    let respetadas: ReparticionLista['respetadas'] = [];
    let pisadas: ReparticionLista['pisadas'] = [];
    let repartidos = 0;
    const idxLista = pedidos.findIndex((p) => esFilaLista(p));
    // Se saca de la cola: su fila va a PreciosLista y no a Precios, así que no puede pasar
    // por el bucle de abajo, que escribe clientes.
    const pedidoLista = idxLista >= 0 ? pedidos.splice(idxLista, 1)[0] : undefined;
    if (pedidoLista) {
      const clientes = await readSheet<ClienteVenta>('Clientes').catch(() => [] as ClienteVenta[]);
      const rep = repartirLista(pedidoLista.precios || {}, filaLista(filasLista), clientes, precios, { forzar: forzarLista });
      respetadas = rep.respetadas;
      pisadas = rep.pisadas;
      const nombreDe = new Map(clientes.map((c) => [String(c.id_control), String((c as any).nombre_xubio || '')]));
      const clave = (id: string, suc: string) => `${id}||${suc}`;
      const yaPedido = new Map(pedidos.map((p) => [clave(String(p.id_control || '').trim(), String(p.sucursal_obs || '').trim()), p]));
      for (const d of rep.destinos) {
        const sucs = precios.filter((x) => String(x.id_control) === d.id_control).map((x) => String(x.sucursal_obs || '').trim()).filter(Boolean);
        for (const suc of sucs) {
          const existente = yaPedido.get(clave(d.id_control, suc));
          if (existente) {
            // Alguien toco a mano una celda de este cliente en el mismo guardado. Esa mano
            // gana: es una excepcion que se esta creando justo ahora, y la lista no la pisa.
            existente.precios = { ...d.precios, ...(existente.precios || {}) };
            continue;
          }
          const nuevo: CambioPedido = {
            id_control: d.id_control,
            nombre_cliente: nombreDe.get(d.id_control) || '',
            sucursal_obs: suc,
            precios: d.precios,
          };
          pedidos.push(nuevo);
          yaPedido.set(clave(d.id_control, suc), nuevo);
          repartidos++;
        }
      }
    }

    // Y recién ahora se escribe la fila de la lista, en su hoja. Después de repartir y
    // antes del bucle: si se escribiera primero, `filaLista` ya devolvería los valores
    // nuevos y nadie quedaría como "venía siguiendo la lista".
    if (pedidoLista) {
      const anterior = filaLista(filasLista);
      const camposLista: Record<string, any> = {
        id_control: ID_LISTA,
        nombre_cliente: 'Lista comun',
        sucursal_obs: String(pedidoLista.sucursal_obs || 'COMUN'),
        ...Object.fromEntries(clavesTodas.map((k) => {
          const pedido = pedidoLista.precios?.[k];
          const usa = pedido !== undefined && validas.has(k) && Number.isFinite(Number(pedido));
          return [k, usa ? Math.max(0, Number(pedido)) : (Number((anterior as any)?.[k]) || 0)];
        })),
      };
      try {
        await asegurarHoja(HOJA_LISTA, ['id_control', 'nombre_cliente', 'sucursal_obs', ...clavesTodas]);
        const rawLista = await readRaw(HOJA_LISTA);
        const headersLista = rawLista[0] || [];
        if (anterior && rawLista.length > 1) {
          await setRowByHeader(HOJA_LISTA, 2, headersLista, camposLista);
        } else {
          await appendRowObj(HOJA_LISTA, camposLista);
        }
      } catch (e: any) {
        // Si la lista no se pudo escribir, lo repartido ya no tiene de dónde salir la
        // próxima vez: se avisa en vez de dejarlo pasar.
        return NextResponse.json({ error: `No se pudo guardar la lista común: ${e?.message || 'error'}. No se cambió ningún precio.` }, { status: 500 });
      }
    }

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
      // Cuantas filas se escribieron por la lista y cuantas celdas quedaron intactas por
      // ser excepcion. La pantalla lo dice: un guardado que toca clientes que nadie
      // nombro tiene que decir a cuantos toco.
      repartidos,
      respetadas,
      pisadas,
      // Con nombre y no solo un número: si quedó a medias, hay que poder decir cuáles.
      fallados,
    }, { status: fallados.length && !guardados.length ? 500 : 200 });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'server_error' }, { status: 500 });
  }
}
