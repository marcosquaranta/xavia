import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { readSheet, batchUpdateRows, filaDe } from '@/lib/sheets';
import { leerVentasConIdsUnicos } from '@/lib/ventasIds';
import { emitirPendientes, esperaLaManana } from '@/lib/facturacionEmitir';
import type { ClienteVenta } from '@/lib/types';
import { clavesDeVenta, tieneCantidad } from '@/lib/clavesVenta';
import { getClientesXubio } from '@/lib/xubio';
import { mailDelCliente } from '@/lib/remitos';
import { destinatariosDe } from '@/lib/avisosConfig';
import { fechaArgentinaHoy } from '@/lib/ocupacion';

// Cierra la carga de una fecha: verifica que lo guardado sea lo que se revisó. No factura
// (Marcos, 29-dic-2026): las ventas quedan en Facturación esperando el OK. La excepción son
// los clientes que se facturan solos, que pasan a su cola.
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'no_auth' }, { status: 401 });
    // Plata = solo admin, igual que la pantalla. Cerrar la pantalla y dejar la API abierta
    // no cierra nada: la pantalla es una cortina, la API es la puerta.
  if (user.rol !== 'admin') return NextResponse.json({ error: 'Solo un administrador puede ver o cambiar esto.' }, { status: 403 });
  try {
    // `soloCliente` factura las ventas de UN cliente de esa fecha, no las del día entero.
    // Es lo que permite confirmar cliente por cliente desde la pantalla de carga, en vez de
    // dejar todo cargado y facturar al final — que es donde quedaban ventas sin facturar.
    // `permitirDuplicados`: claves que la pantalla ya advirtió y el que carga autorizó a
    // mano. Solo llega con un click en "Emitir igual" (ver lib/facturaDuplicada.ts).
    // `ensayo`: dice qué se facturaría al cargar y no emite nada.
    const { fecha, esperado, soloCliente, permitirDuplicados, ensayo } = await req.json();
    if (!fecha) return NextResponse.json({ error: 'fecha requerida' }, { status: 400 });

    // ── Una venta que todavía no se entregó no se factura, la pida quien la pida ──────
    //
    // El 13-dic-2026 salieron en AFIP tres facturas de ventas con fecha 14/12 —Poly, La
    // Esperanza y Dar— porque la pantalla mandó `soloCargar: false` para una fecha futura.
    // Y salieron fechadas 13/12, porque `fechaDeFactura` no deja poner fechas futuras: una
    // entrega que no ocurrió, facturada, y con la fecha equivocada.
    //
    // El freno va acá y no solo en la pantalla. Una pantalla se puede equivocar —se
    // equivocó— y cuando el error es "emitir en AFIP" no alcanza con que un solo lugar lo
    // piense bien. Acá el pedido se ignora, no se rechaza: la venta igual se guarda y sale
    // sola cuando le toque, que es lo que correspondía desde el principio.
    const esFutura = String(fecha) > fechaArgentinaHoy();

    const ventas = await leerVentasConIdsUnicos();
    const soloDia = (v: any) => String(v || '').split(/[T ]/)[0];
    // ── Las claves salen de la hoja, no del código ──────────────────────────────────
    //
    // Esto miraba solo PROD_KEYS. Una venta de un artículo dado de alta en Admin —el berro
    // hidropónico fue el primero— tenía todas esas columnas en cero, así que el filtro no
    // la encontraba y la app contestaba "no hay ventas para cargar en esa fecha" con la
    // venta cargada y a la vista. Las ventas por kilo caían en lo mismo.
    const claves = await clavesDeVenta();
    const idSolo = String(soloCliente || '').trim();
    const aCargar = ventas.filter(v =>
      soloDia(v.fecha) === fecha &&
      (!v.exportado || v.exportado === '') &&
      (!idSolo || String(v.id_control) === idSolo) &&
      tieneCantidad(v, claves)
    );
    if (!aCargar.length) {
      // El motivo, no solo el hecho. Son tres situaciones distintas —no hay nada cargado,
      // ya se facturó todo, o hay filas pero vacías— y las tres se leían igual.
      const delDia = ventas.filter(v => soloDia(v.fecha) === fecha && (!idSolo || String(v.id_control) === idSolo));
      const yaExportadas = delDia.filter(v => v.exportado && v.exportado !== '').length;
      const motivo = !delDia.length
        ? 'No hay ninguna venta cargada en esa fecha.'
        : yaExportadas === delDia.length
          ? `Las ${delDia.length} venta(s) de esa fecha ya se facturaron.`
          : 'Hay ventas cargadas en esa fecha pero todas están en cero: no hay mercadería que facturar.';
      // El ensayo sigue igual: lo que revisa es la FICHA de los clientes marcados —que
      // existan en Xubio y tengan mail—, y eso no depende de que haya una venta cargada.
      // Cortar acá obligaba a cargar una venta de verdad para poder probar la
      // configuración, que es justo lo que el ensayo viene a evitar.
      if (!ensayo) return NextResponse.json({ error: motivo }, { status: 400 });
    }

    // ── Lo que se va a facturar tiene que ser lo que se revisó ──────────────────────
    //
    // La pantalla muestra una lista —cliente por cliente, con cantidades— y pide confirmar.
    // Pero lo que se factura no sale de esa lista: sale de la planilla. Si las dos cosas no
    // coinciden (una fila de otro cliente que quedó de antes, una cantidad que no llegó a
    // guardarse), se emitía en AFIP algo que nadie había visto.
    //
    // Por eso la pantalla manda lo que mostró y acá se compara contra la planilla ANTES de
    // marcar nada. Si difieren, no se factura nada y se dice exactamente qué difiere.
    if (Array.isArray(esperado)) {
      const nombreDe = new Map(
        (await readSheet<ClienteVenta>('Clientes')).map((c) => [String(c.id_control), c.nombre_display || c.nombre_xubio || String(c.id_control)]),
      );
      const sumar = (filas: any[]) => {
        const m = new Map<string, Record<string, number>>();
        for (const f of filas) {
          const k = `${String(f.id_control)}||${String(f.sucursal || '')}`;
          const acc = m.get(k) || {};
          for (const c of claves) { const n = Number(f?.[c]) || 0; if (n) acc[c] = (acc[c] || 0) + n; }
          m.set(k, acc);
        }
        return m;
      };
      const enPlanilla = sumar(aCargar);
      const revisado = sumar(esperado);
      const diferencias: string[] = [];
      const etiqueta = (k: string) => {
        const [id, suc] = k.split('||');
        const n = nombreDe.get(id) || id;
        return suc && suc !== n ? `${n} (${suc})` : n;
      };
      for (const k of new Set([...enPlanilla.keys(), ...revisado.keys()])) {
        const a = enPlanilla.get(k) || {}, b = revisado.get(k) || {};
        const tieneA = Object.values(a).some((n) => n > 0), tieneB = Object.values(b).some((n) => n > 0);
        if (tieneA && !tieneB) { diferencias.push(`${etiqueta(k)}: está en la planilla sin facturar pero NO estaba en lo que revisaste`); continue; }
        if (!tieneA && tieneB) { diferencias.push(`${etiqueta(k)}: lo revisaste pero no quedó guardado en la planilla`); continue; }
        for (const c of new Set([...Object.keys(a), ...Object.keys(b)])) {
          if (Math.abs((a[c] || 0) - (b[c] || 0)) > 0.001) {
            diferencias.push(`${etiqueta(k)}: ${c.replace(/_/g, ' ')} — revisaste ${b[c] || 0} y en la planilla hay ${a[c] || 0}`);
          }
        }
      }
      if (diferencias.length) {
        return NextResponse.json({
          error: 'No se facturó nada: lo guardado en la planilla no coincide con lo que revisaste.\n'
            + diferencias.map((d) => `• ${d}`).join('\n')
            + '\nRecargá la página y revisá de nuevo. Si sobra una venta vieja, borrala desde Historial → No facturado.',
          diferencias,
        }, { status: 409 });
      }
    }

    // Cargar y listo: la venta queda esperando el remito. No se marca PENDIENTE ni se
    // toca nada — 'PENDIENTE' es la cola de emisión, y una venta que espera el remito no
    // está en ninguna cola: está esperando que alguien la entregue.
    // ── Los que se facturan al cargar, sin esperar el remito ─────────────────
    //
    // La Gallega necesita la factura en la mano cuando le bajan la mercadería, a las 7 de
    // la mañana. Esperar a que el reparto confirme el remito no sirve ahí: para cuando
    // alguien confirma, el camión ya descargó.
    //
    // Decisión de Marcos (30-nov-2026): para estos clientes se factura primero y, si
    // después se entregó otra cosa, va una nota de crédito. Es al revés que el resto, y
    // es a propósito.
    //
    // Se marca por cliente en Admin → Clientes de venta, columna `factura_al_cargar`.
    // Sin la marca, nadie se factura acá: el botón dice "Cargar" y eso hace.
    const fichas = await readSheet<ClienteVenta>('Clientes').catch(() => [] as ClienteVenta[]);
    //
    // `comprobante_diferido` le gana a esto, y tiene que ganarle acá y no más abajo: si
    // el cliente entrara a esta lista, la pantalla prometería una factura inmediata que
    // `emitirPendientes` no va a emitir, y el acuse quedaría en blanco sin decir por qué.
    // Las dos marcas juntas son contradictorias —facturar antes de la entrega y facturar
    // a la mañana siguiente— y la que manda es la última que pidió Marcos (3-dic-2026).
    const marcadosAlCargar = fichas
      .filter((c) => String((c as any).factura_al_cargar || '').trim().toUpperCase() === 'SI');
    const alCargar = new Set(
      marcadosAlCargar.filter((c) => !esperaLaManana(c) && !esFutura).map((c) => String(c.id_control)),
    );
    // Los que tienen las dos marcas: no se facturan ahora, pero su venta tiene que quedar
    // en la cola para que el pase de las 8 la encuentre.
    const difierenAlCargar = new Set(
      marcadosAlCargar.filter((c) => esperaLaManana(c)).map((c) => String(c.id_control)),
    );
    const paraFacturar = aCargar.filter((v) => alCargar.has(String(v.id_control)));

    // ── Los diferidos: a la cola, sin emitir ──────────────────────────────────────
    //
    // Esto faltaba, y era el bug entero: al cliente diferido se lo saca de `alCargar`
    // (bien, no hay que facturarlo ahora) pero su venta se guarda con `exportado` en
    // blanco, y el cron de las 8 busca ventas en 'PENDIENTE'. Resultado: la venta no la
    // facturaba nadie —ni al cargar ni a la mañana— y no fallaba nada, que es lo peor:
    // La Gallega se quedaba sin factura y la app no tenía nada que avisar.
    //
    // 'PENDIENTE' es justamente "está en la cola de facturación". Marcarla acá no la
    // factura: el cierre de las 14 también mira esa cola pero saltea a los diferidos
    // (ver el filtro de `emitirPendientes`), así que la levanta solo el pase de las 8.
    const aLaManana = aCargar.filter((v) => difierenAlCargar.has(String(v.id_control)));
    if (aLaManana.length) {
      await batchUpdateRows('Ventas', 'id_venta', aLaManana.map((v) => ({
        keyValue: v.id_venta, fila: filaDe(v), updates: { exportado: 'PENDIENTE' },
      })));
    }

    // ── Ensayo: qué pasaría, sin emitir nada ─────────────────────────────
    //
    // Facturarle a La Gallega para ver si anda no es una prueba: es una factura en AFIP
    // que después hay que anular. Esto revisa, sin tocar nada, las tres cosas que pueden
    // fallar y que no se ven hasta el momento de emitir: que la marca esté puesta, que
    // el cliente exista en Xubio con ese nombre, y que tenga una dirección de mail.
    //
    // Lo que ya está probado y no hace falta repetir es emitir + CAE + mail: se probó el
    // 30-nov-2026 con A-00002-00001056.
    if (ensayo) {
      const enXubio = await getClientesXubio().catch(() => [] as any[]);
      const norm = (x: string) => String(x || '').trim().toUpperCase()
        .normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ');
      const nombresXubio = new Set(enXubio.map((c: any) => norm(c?.nombre)));
      // Los clientes de la venta MÁS todos los marcados, aunque hoy no tengan nada
      // cargado: la pregunta que contesta el ensayo es si la ficha está bien, y esa se
      // puede contestar un domingo a la tarde sin una venta de por medio.
      const ids = Array.from(new Set([...aCargar.map((v) => String(v.id_control)), ...alCargar]));
      const detalle = ids.map((id) => {
        const c = fichas.find((x) => String(x.id_control) === id);
        const m = mailDelCliente(c);
        const marcado = alCargar.has(id);
        const nombreXubio = String(c?.nombre_xubio || c?.nombre_display || '');
        return {
          cliente: c ? (c.nombre_display || c.nombre_xubio || id) : id,
          seFacturaAlCargar: marcado,
          // Lo que importa solo si está marcado: al resto se le factura por otro camino.
          estaEnXubio: marcado ? nombresXubio.has(norm(nombreXubio)) : null,
          mailDestino: marcado ? (m.emails.join(', ') || null) : null,
          mailDe: marcado ? m.de : null,
          lineas: aCargar.filter((v) => String(v.id_control) === id).length,
        };
      });
      const marcados = detalle.filter((d) => d.seFacturaAlCargar);
      return NextResponse.json({
        ok: true, ensayo: true, fecha,
        seFacturarianAhora: marcados.length,
        problemas: [
          ...marcados.filter((d) => !d.estaEnXubio).map((d) => `${d.cliente}: no se encontró en Xubio con ese nombre, la factura fallaría.`),
          ...marcados.filter((d) => !d.mailDestino).map((d) => `${d.cliente}: no tiene mail cargado, se facturaría pero no se le enviaría.`),
        ],
        detalle,
      });
    }
    let emitidasYa: any[] = [];
    let erroresYa: any[] = [];
    if (paraFacturar.length) {
      await batchUpdateRows('Ventas', 'id_venta', paraFacturar.map((v) => ({
        keyValue: v.id_venta, fila: filaDe(v), updates: { exportado: 'PENDIENTE' },
      })));
      const ids = Array.from(new Set(paraFacturar.map((v) => String(v.id_control))));
      try {
        // emitirPendientes saca el CAE y le manda la factura al cliente (ver
        // lib/facturacionEmitir.ts): no hay un paso posterior que haya que esperar.
        const r = await emitirPendientes(ids, {
          pares: ids.map((id) => ({ id_control: id, fecha })),
          permitirDuplicados: Array.isArray(permitirDuplicados) ? permitirDuplicados.map(String) : [],
        });
        emitidasYa = r.emitidas; erroresYa = r.errores;
      } catch (e: any) {
        console.error('[ventas/cargar] al facturar los de factura_al_cargar:', e);
        erroresYa = [{ cliente: ids.join(', '), error: e?.message || 'excepción al emitir' }];
      }
    }

    // ── El aviso ─────────────────────────────────────────────────────────────────
    //
    // Esta es la única factura que sale sin que nadie la mire: se carga la venta de noche
    // y el comprobante se va solo, con CAE y mail al cliente. Si algo sale mal —el
    // importe, el cliente, la dirección— no hay ningún momento en el que alguien se
    // entere, salvo que el cliente llame.
    //
    // Por eso el aviso sale SIEMPRE que se facture acá, y también cuando falla: es el
    // único punto de control que tiene este camino.
    if ((emitidasYa.length || erroresYa.length) && process.env.RESEND_API_KEY) {
      try {
        const config = await readSheet<any>('Configuracion').catch(() => []);
        const para = destinatariosDe('email_factura_al_cargar', config);
        const plata = (n: any) => '$' + Math.round(Number(n) || 0).toLocaleString('es-AR');
        const filas = emitidasYa.map((e: any) => '<tr>'
          + `<td style="padding:7px 10px;border-bottom:1px solid #f0f0f0"><strong>${e.cliente}</strong></td>`
          + `<td style="padding:7px 10px;border-bottom:1px solid #f0f0f0;font-family:monospace">${e.numero || '—'}</td>`
          + `<td style="padding:7px 10px;border-bottom:1px solid #f0f0f0;text-align:right;font-weight:700">${plata(e.total)}</td>`
          + `<td style="padding:7px 10px;border-bottom:1px solid #f0f0f0;color:${e.mailEnviado ? '#166534' : '#b45309'}">${e.mailEnviado || 'no se envió'}</td>`
          + `<td style="padding:7px 10px;border-bottom:1px solid #f0f0f0;color:#6b7280">${e.remitoEnviado || '—'}</td>`
          + '</tr>').join('');
        const tabla = emitidasYa.length
          ? '<table style="border-collapse:collapse;width:100%;font-size:13px;margin-bottom:14px">'
            + '<thead><tr style="background:#f5f5f5">'
            + '<th style="padding:6px 10px;text-align:left">Cliente</th>'
            + '<th style="padding:6px 10px;text-align:left">Comprobante</th>'
            + '<th style="padding:6px 10px;text-align:right">Importe</th>'
            + '<th style="padding:6px 10px;text-align:left">Enviada a</th>'
            + '<th style="padding:6px 10px;text-align:left">Remito a</th>'
            + `</tr></thead><tbody>${filas}</tbody></table>`
          : '';
        const fallas = erroresYa.length
          ? '<div style="background:#fef2f2;border:1px solid #fecaca;border-radius:8px;padding:12px 14px">'
            + '<div style="font-size:14px;font-weight:800;color:#b91c1c;margin-bottom:6px">No se pudo facturar</div>'
            + '<ul style="margin:0;padding-left:18px;font-size:12.5px;color:#7f1d1d;line-height:1.6">'
            + erroresYa.map((e: any) => `<li>${e.cliente}: ${e.error}</li>`).join('')
            + '</ul><div style="font-size:12px;color:#7f1d1d;margin-top:8px">'
            + 'La venta quedó cargada. Se puede facturar a mano desde Ventas cargadas.</div></div>'
          : '';
        await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            from: 'Xavia App <ventas@xavia.com.ar>',
            to: para,
            subject: erroresYa.length
              ? `⚠ No se pudo facturar al cargar — ${fecha}`
              : `Factura enviada al cargar: ${emitidasYa.map((e: any) => e.cliente).join(', ')} — ${fecha}`,
            html: '<div style="font-family:system-ui,Arial,sans-serif;color:#111;max-width:620px">'
              + `<h2 style="margin:0 0 4px;font-size:18px">Facturado al cargar la venta — ${fecha}</h2>`
              + '<p style="margin:0 0 14px;color:#6b7280;font-size:13px">'
              + 'Estos clientes se facturan sin esperar el remito, con el CAE y el mail al cliente en el momento.</p>'
              + tabla + fallas + '</div>',
          }),
        });
      } catch (e) {
        // El aviso no puede tumbar la carga: la factura ya salió.
        console.error('[ventas/cargar] no se pudo avisar de la factura al cargar:', e);
      }
    }

    const clientes = new Set(aCargar.map((v) => String(v.id_control))).size;
    return NextResponse.json({
      ok: true, cargadas: true, clientes, lineas: aCargar.length,
      emitidas: emitidasYa, errores: erroresYa,
      facturadosAlCargar: emitidasYa.map((e: any) => `${e.cliente}: ${e.numero}`),
    });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'Error' }, { status: 500 });
  }
}
