'use client';
import { PCT_RETENCION_GANANCIAS } from '@/lib/retenciones';

import { useEffect, useRef, useState } from 'react';
import { clientesDuplicados } from '@/lib/clientesDuplicados';
import { useRouter } from 'next/navigation';
import type { ClienteVenta, PrecioVenta } from '@/lib/types';

import { ARTICULOS_UNIDAD } from '@/lib/articulos';
// Último cambio de cada precio, por "id_control||sucursal||producto". Viene de la hoja
// PreciosHistorico, que se empezó a llenar en septiembre de 2026: un producto sin entrada
// no quiere decir que nunca se le haya tocado el precio, sino que el cambio es anterior a
// que esto existiera. La pantalla lo dice en vez de mostrar un guion sin explicación.
interface CambioPrecioUI {
  fecha: string; anterior: number; nuevo: number; diferencia: number; variacionPct: number; diasDesde: number;
}
interface Props {
  clientes: ClienteVenta[];
  precios: PrecioVenta[];
  cambios: Record<string, CambioPrecioUI>;
  // Los dados de alta desde Admin → Artículos de venta, ya separados por unidad.
  extrasUnidad?: { key: string; label: string }[];
  extrasKg?: { key: string; label: string }[];
}

// Solo los artículos que se venden hoy. Los dados de baja no se editan —no tiene sentido
// ponerle precio nuevo a algo que no se hace más— pero su precio viejo sigue en la planilla
// y se sigue usando para valorizar las ventas de cuando sí se vendía.
const PROD_LABELS = ARTICULOS_UNIDAD.map((a) => ({ key: a.key, label: a.labelLargo }));
// Los artículos dados de alta desde Admin → Artículos de venta se suman a estas listas. Sin
// esto no se les puede poner precio, y sin precio un artículo no aparece nunca en la
// pantalla de carga: quedaría creado y invisible.
export interface EtiquetaArticulo { key: string; label: string }
// lechuga_kg (precio único, legacy) ya no se edita acá — reemplazado por precio propio
// por variedad. El valor viejo se preserva en la planilla pero no se toca desde este form.
const KG_LABELS = [
  { key: 'rucula_kg',         label: 'Rúcula KG' },
  { key: 'lechuga_kg_crespa', label: 'Lechuga Crespa KG' },
  { key: 'lechuga_kg_roble',  label: 'Lechuga Roble KG' },
];

const fmtDia = (f: string) => { const [y, m, d] = String(f || '').split('-'); return d ? `${d}/${m}/${y.slice(2)}` : f; };
const fmtPesos = (n: number) => '$' + Math.round(Math.abs(n)).toLocaleString('es-AR');

function PreciosSucursal({ idControl, nombreCliente, sucursalObs, precioActual, esKg, onSaved, cambios, extrasUnidad = [], extrasKg = [], fuentes = [], tambienPara = [] }: {
  idControl: string; nombreCliente: string; sucursalObs: string;
  // ── Un precio por cliente, no por sucursal ──────────────────────────────────────
  //
  // La hoja de Precios guarda una fila por cliente Y sucursal, y la pantalla mostraba un
  // bloque por cada una. Pero el precio es el MISMO para todas: en la práctica eran tres
  // copias del mismo número, con tres chances de que una quedara desactualizada o vacía —
  // y una sucursal sin precio factura en $0 sin avisar.
  //
  // Ahora se edita una sola lista y se guarda en todas. La forma de la hoja no cambia:
  // cambiar su estructura obligaría a tocar todo lo que la lee.
  tambienPara?: string[];
  precioActual: PrecioVenta | undefined; esKg: boolean; onSaved: () => void;
  cambios: Record<string, CambioPrecioUI>;
  extrasUnidad?: EtiquetaArticulo[]; extrasKg?: EtiquetaArticulo[];
  fuentes?: { key: string; label: string; row: PrecioVenta }[];
}) {
  // ── Los dos grupos, siempre ──────────────────────────────────────────────────────────
  //
  // Antes el cliente marcado como "kg" veía SOLO las casillas por cajón y el resto solo las
  // de unidad. Pero hay clientes que llevan rúcula por cajón y además ensaladas, albahaca,
  // berro o microgreens por unidad, y a esos no había forma de cargarles el precio de la
  // otra mitad. Sin precio, el artículo no aparece nunca en la pantalla de carga: la venta
  // quedaba sin poder cargarse y no había nada que indicara por qué.
  //
  // Ahora están los dos grupos y `esKg` solo decide cuál va primero. Las casillas que no
  // se usan quedan vacías, que es exactamente lo que significan.
  const camposUnidad = [...PROD_LABELS, ...extrasUnidad];
  const camposKg = [...KG_LABELS, ...extrasKg];
  const grupos = esKg
    ? [{ titulo: 'Por cajón', campos: camposKg }, { titulo: 'Por unidad', campos: camposUnidad }]
    : [{ titulo: 'Por unidad', campos: camposUnidad }, { titulo: 'Por cajón', campos: camposKg }];
  const campos = [...camposUnidad, ...camposKg];
  const [vals, setVals] = useState<Record<string,string>>(() =>
    Object.fromEntries(campos.map(p => [p.key, precioActual ? String((precioActual as any)[p.key] || '') : '']))
  );
  const [saving, setSaving] = useState(false);
  const [ok, setOk] = useState(false);
  const [err, setErr] = useState<string|null>(null);

  // ── De cuánto sería el aumento que estás escribiendo ──────────────────────────────
  //
  // Lo pidió Marcos el 8-dic-2026. Debajo de cada casilla estaba el ÚLTIMO cambio
  // registrado, que es otra cosa: dice de dónde venís, no a dónde vas. Para saber si 2.150
  // sobre 2.000 es mucho o poco había que hacer la cuenta de cabeza en cada casilla, y con
  // ocho productos eso son ocho cuentas antes de apretar Guardar.
  //
  // Es el mismo porcentaje que después va a salir en el reporte quincenal, así que verlo
  // antes de guardar es poder decidir el aumento en vez de enterarse de cuánto fue.
  //
  // Se compara contra el precio GUARDADO, no contra el último cambio del historial: si
  // alguien corrigió la planilla a mano, lo que el cliente paga hoy es lo que está guardado.
  function cambioEscrito(key: string) {
    const base = Number((precioActual as any)?.[key]) || 0;
    const txt = String(vals[key] ?? '').trim();
    if (txt === '') return null;
    const nuevo = Number(txt);
    if (!Number.isFinite(nuevo) || nuevo < 0) return null;
    if (Math.round(nuevo) === Math.round(base)) return null;
    // Sin precio anterior no hay porcentaje posible, pero igual hay algo que decir: que esa
    // casilla estaba vacía. Un precio que aparece de la nada no es un aumento del infinito.
    if (base <= 0) return { base: 0, nuevo, dif: nuevo, pct: null as number | null };
    return { base, nuevo, dif: nuevo - base, pct: Math.round(((nuevo - base) / base) * 1000) / 10 };
  }

  // El resumen de la tanda, al lado del botón. Un aumento se decide de a lista, no de a
  // casilla: lo que se quiere saber antes de guardar es "cuántos toqué y de cuánto fue".
  //
  // Se dice el rango y no un promedio: promediar sin saber cuánto lleva el cliente de cada
  // producto daría un número distinto del que después muestra el reporte quincenal --que sí
  // pondera por volumen-- y dos porcentajes distintos para el mismo aumento es peor que uno
  // solo bien acotado.
  const escritos = campos.map((p2) => cambioEscrito(p2.key)).filter(Boolean) as { base: number; nuevo: number; dif: number; pct: number | null }[];
  const pcts = escritos.map((x) => x.pct).filter((x): x is number => x !== null);

  async function guardar() {
    setSaving(true); setOk(false); setErr(null);
    try {
      // El mismo precio a todas las sucursales del cliente. Se guardan de a una porque la
      // hoja tiene una fila por sucursal; lo que no puede pasar es que queden distintas.
      const destinos = [sucursalObs, ...tambienPara];
      for (const suc of destinos) {
        const res = await fetch('/api/admin/precios', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id_control: idControl, nombre_cliente: nombreCliente, sucursal_obs: suc,
            ...Object.fromEntries(campos.map(p => [p.key, Number(vals[p.key]) || 0])) }),
        });
        if (!res.ok) { const j = await res.json(); throw new Error(`${suc}: ${j.error}`); }
      }
      setOk(true); setTimeout(() => setOk(false), 2000);
      onSaved();
    } catch (e: any) { setErr(e.message); }
    finally { setSaving(false); }
  }

  return (
    <div style={{ background: esKg ? '#fffbeb' : '#f9fafb', border: `1px solid ${esKg ? '#fde68a' : '#f3f4f6'}`, borderRadius: '6px', padding: '10px 12px', marginBottom: '8px' }}>
      <p style={{ margin: '0 0 8px', fontSize: '11px', fontWeight: 700, color: esKg ? '#92400e' : '#374151' }}>
        {tambienPara.length > 0 ? 'Precios del cliente' : sucursalObs}
        {esKg && <span style={{ marginLeft: '6px', fontWeight: 400, fontSize: '10px' }}>· compra por cajón</span>}
        {tambienPara.length > 0 && (
          <span style={{ marginLeft: '6px', fontWeight: 400, fontSize: '10px', color: '#6b7280' }}>
            · se guardan igual para {[sucursalObs, ...tambienPara].join(', ')}
          </span>
        )}
      </p>
      {grupos.filter((g) => g.campos.length > 0).map((g) => (
      <div key={g.titulo} style={{ marginBottom: '10px' }}>
      <p style={{ margin: '0 0 4px', fontSize: '10px', fontWeight: 700, color: '#9ca3af', textTransform: 'uppercase', letterSpacing: '0.4px' }}>
        {g.titulo}
      </p>
      <div style={{ display: 'grid', gridTemplateColumns: `repeat(${Math.min(g.campos.length, 5)}, 1fr)`, gap: '6px' }}>
        {g.campos.map(p => {
          const ult = cambios[`${idControl}||${sucursalObs}||${p.key}`];
          const subio = ult ? ult.diferencia > 0 : false;
          const yendo = cambioEscrito(p.key);
          return (
          <div key={p.key}>
            <label style={{ fontSize: '10px' }}>{p.label}</label>
            <input type="number" value={vals[p.key]} onChange={e => setVals(v => ({ ...v, [p.key]: e.target.value }))}
              min="0" style={{
                padding: '4px 6px', fontSize: '12px',
                // La casilla tocada se marca: con ocho productos en pantalla, saber cuáles
                // cambiaste es la mitad de la pregunta.
                border: yendo ? `1px solid ${yendo.dif > 0 ? '#16a34a' : '#b45309'}` : undefined,
                background: yendo ? (yendo.dif > 0 ? '#f0fdf4' : '#fffbeb') : undefined,
              }} disabled={saving} />
            {/* ── Lo que estás por hacer, mientras escribís ────────────────────────────
                Pisa al último cambio a propósito: son dos cosas distintas --de dónde venís
                y a dónde vas-- y la que importa mientras tipeás es la segunda. El último
                cambio vuelve solo cuando la casilla queda como estaba. */}
            {yendo ? (
              <p style={{ margin: '2px 0 0', fontSize: '9.5px', lineHeight: 1.35, fontWeight: 700, color: yendo.dif > 0 ? '#166534' : '#b45309' }}
                title={yendo.base > 0 ? `De ${fmtPesos(yendo.base)} a ${fmtPesos(yendo.nuevo)} — sin guardar` : 'No había precio cargado'}>
                {yendo.base > 0 ? (
                  <>
                    {yendo.dif > 0 ? '▲' : '▼'} {fmtPesos(Math.abs(yendo.dif))}
                    {yendo.pct !== null ? ` (${yendo.pct > 0 ? '+' : ''}${yendo.pct}%)` : ''}
                    <br />
                    <span style={{ fontWeight: 400, color: '#6b7280' }}>desde {fmtPesos(yendo.base)} · sin guardar</span>
                  </>
                ) : (
                  <>
                    precio nuevo
                    <br />
                    <span style={{ fontWeight: 400, color: '#6b7280' }}>no había uno cargado · sin guardar</span>
                  </>
                )}
              </p>
            ) : ult ? (
              <p style={{ margin: '2px 0 0', fontSize: '9.5px', lineHeight: 1.35, color: subio ? '#166534' : '#b45309' }}
                title={`De ${fmtPesos(ult.anterior)} a ${fmtPesos(ult.nuevo)} el ${fmtDia(ult.fecha)}`}>
                {subio ? '▲' : '▼'} {fmtPesos(ult.diferencia)}
                {ult.variacionPct ? ` (${ult.variacionPct > 0 ? '+' : ''}${ult.variacionPct}%)` : ''}
                <br />
                <span style={{ color: '#9ca3af' }}>{fmtDia(ult.fecha)} · hace {ult.diasDesde}d</span>
              </p>
            ) : (
              <p style={{ margin: '2px 0 0', fontSize: '9.5px', color: '#c7c6c2' }}>sin cambios registrados</p>
            )}
          </div>
          );
        })}
      </div>
      </div>
      ))}
      {/* ── El resumen de la tanda ───────────────────────────────────────────────────
          Un aumento se decide de a lista y no de a casilla: antes de guardar lo que se
          quiere saber es cuántos tocaste y de cuánto fue. Va el RANGO y no un promedio
          porque acá no se sabe cuánto lleva el cliente de cada producto, y un promedio
          simple daría un número distinto del que después muestra el reporte quincenal
          —que sí pondera por volumen—. Dos porcentajes distintos para el mismo aumento
          es peor que uno solo bien acotado. */}
      {escritos.length > 0 && (
        <p style={{ margin: '0 0 8px', fontSize: '11px', color: '#166534', background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '5px', padding: '5px 9px' }}>
          <strong>{escritos.length} {escritos.length === 1 ? 'precio tocado' : 'precios tocados'}</strong>
          {pcts.length > 0 && (() => {
            const min = Math.min(...pcts), max = Math.max(...pcts);
            const txt = (x: number) => `${x > 0 ? '+' : ''}${x}%`;
            return ` · ${min === max ? txt(min) : `de ${txt(min)} a ${txt(max)}`}`;
          })()}
          {escritos.length > pcts.length && (
            <span style={{ color: '#6b7280' }}> · {escritos.length - pcts.length} sin precio anterior</span>
          )}
          <span style={{ color: '#6b7280' }}> — todavía sin guardar</span>
        </p>
      )}
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
        <button className="btn" style={{ fontSize: '11px', padding: '4px 10px' }} onClick={guardar} disabled={saving}>
          {saving ? 'Guardando…' : escritos.length ? `Guardar ${escritos.length} ${escritos.length === 1 ? 'precio' : 'precios'}` : 'Guardar precios'}
        </button>
        {/* ── Copiar la lista de otro cliente ────────────────────────────────────────
            Dos clientes del mismo grupo suelen tener la misma lista, y cargarla a mano
            son veinte casillas con veinte chances de equivocarse. También es la forma
            de recuperar una lista que se perdió: se copia de la ficha hermana.

            Llena las casillas y NO guarda. El precio es plata: se mira antes de
            confirmar, y queda el botón de guardar como único punto de escritura. */}
        {fuentes.length > 0 && (
          <select
            value=""
            disabled={saving}
            onChange={(e) => {
              const f = fuentes.find((x) => x.key === e.target.value);
              if (!f) return;
              setVals(Object.fromEntries(campos.map((p) => {
                const v = Number((f.row as any)[p.key]) || 0;
                return [p.key, v ? String(v) : ''];
              })));
              setOk(false); setErr(null);
            }}
            style={{ fontSize: '11px', padding: '4px 8px', borderRadius: '6px', border: '1px solid #e5e7eb', color: '#6b7280', maxWidth: '230px' }}>
            <option value="">Copiar precios de…</option>
            {fuentes.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
          </select>
        )}
        {ok && <span style={{ fontSize: '11px', color: '#059669' }}>✓ Guardado</span>}
        {err && <span style={{ fontSize: '11px', color: '#dc2626' }}>{err}</span>}
      </div>
    </div>
  );
}

function ClienteRow({ c, precios, cambios, onSaved, todos = [], extrasUnidad = [], extrasKg = [], destacada = false }: { c: ClienteVenta; precios: PrecioVenta[]; cambios: Record<string, CambioPrecioUI>; onSaved: () => void; todos?: ClienteVenta[]; extrasUnidad?: EtiquetaArticulo[]; extrasKg?: EtiquetaArticulo[]; destacada?: boolean }) {
  // Abierta de entrada cuando se llego por `?cliente=`. Ver el comentario de page.tsx.
  const [open, setOpen] = useState(destacada);
  // Y traida a la vista: con cuarenta fichas, abrir una que quedo fuera de pantalla se ve
  // igual que no haber hecho nada.
  const fila = useRef<HTMLTableRowElement | null>(null);
  useEffect(() => {
    if (!destacada || !fila.current) return;
    fila.current.scrollIntoView({ block: 'center' });
  }, [destacada]);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string|null>(null);
  const [fields, setFields] = useState({
    nombre_xubio: c.nombre_xubio,
    nombre_display: c.nombre_display || '',
    alias: c.alias || '',
    tipo_factura: c.tipo_factura,
    punto_venta: String(c.punto_venta || ''),
    sucursales: c.sucursales || '',
    unidad: String(c.unidad || 'paq'),
    orden: String(c.orden || ''),
    facturar_por_sucursal: c.facturar_por_sucursal === 'SI' ? 'SI' : 'NO',
    // Datos de cobranza. Estaban solo en la pantalla de Cobranzas y acá es donde alguien va
    // a buscarlos cuando quiere saber "qué sé de este cliente".
    cuit: String((c as any).cuit || ''),
    email: String((c as any).email || ''),
    email_cobranza: String((c as any).email_cobranza || ''),
    factura_al_cargar: String((c as any).factura_al_cargar || ''),
    remito_por_mail: (c as any).remito_por_mail === 'SI' ? 'SI' : 'NO',
    comprobante_diferido: (c as any).comprobante_diferido === 'SI' ? 'SI' : 'NO',
    email_copia_comprobante: String((c as any).email_copia_comprobante || ''),
    email_nc: String((c as any).email_nc || ''),
    punto_entrega: String((c as any).punto_entrega || ''),
    recordatorio_cobro: (c as any).recordatorio_cobro === 'SI' ? 'SI' : 'NO',
    retencion_ganancias_pct: String((c as any).retencion_ganancias_pct || ''),
    cuenta_cobro: String((c as any).cuenta_cobro || ''),
  });

  const sucursalesArr = fields.sucursales ? fields.sucursales.split('|').map(s => s.trim()).filter(Boolean) : [];
  const sucursalObs = sucursalesArr.length === 0 ? c.nombre_xubio : null;

  async function guardarCliente() {
    setSaving(true); setErr(null);
    try {
      const res = await fetch('/api/admin/clientes-venta', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id_control: c.id_control, ...fields }),
      });
      if (!res.ok) { const j = await res.json(); throw new Error(j.error); }
      onSaved();
    } catch (e: any) { setErr(e.message); }
    finally { setSaving(false); }
  }

  // ── Fusionar con otra ficha ───────────────────────────────────────────────────────
  //
  // Lo que de verdad hace falta cuando hay un duplicado: las ventas de esta ficha pasan a
  // la que queda y recién ahí ésta se puede borrar. Borrar sin mudar dejaría las ventas
  // apuntando a un cliente que no existe.
  //
  // Se muestra lo que se va a mover ANTES de hacerlo: una fusión no se deshace.
  async function fusionarCon(idHacia: string) {
    if (!idHacia) return;
    setSaving(true); setErr(null);
    try {
      const prev = await fetch('/api/admin/clientes-venta/fusionar', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ desde: c.id_control, hacia: idHacia, soloVer: true }),
      });
      const pj = await prev.json().catch(() => ({}));
      if (!prev.ok) throw new Error(pj?.error || 'No se pudo revisar la fusión');

      const texto = `Se van a pasar ${pj.ventas} venta(s)`
        + (pj.facturadas ? ` (${pj.facturadas} ya facturadas)` : '')
        + ` de "${pj.desde.nombre}" a "${pj.hacia.nombre}", y después se borra la ficha vieja.`
        // Se dice explícitamente qué se conserva. "Fusionar" puede entenderse como
        // "juntar todo de las dos", y no es eso: la ficha que queda no cambia en nada,
        // solo recibe las ventas de la otra.
        + `

"${pj.hacia.nombre}" NO cambia: conserva sus sucursales, precios, alias y mail. Lo único que recibe son las ventas.`
        + (pj.preciosDesde && !pj.preciosHacia
            ? `

"${pj.hacia.nombre}" no tiene precios cargados, así que se le copian los de "${pj.desde.nombre}" (${pj.preciosDesde} lista/s). Sin precios el cliente no se puede facturar, por eso no se descartan — revisalos después.`
            : '')
        + ((pj.desde.ultimaFactura || pj.hacia.ultimaFactura)
            ? `

Última factura — ${pj.desde.nombre}: ${pj.desde.ultimaFactura || 'nunca'} · ${pj.hacia.nombre}: ${pj.hacia.ultimaFactura || 'nunca'}.`
            : '')
        + (pj.desde.sucursales ? `

Ojo: la ficha vieja tiene cargadas estas sucursales: ${pj.desde.sucursales}. No se copian solas — si alguna sigue comprando, agregala a mano en la que queda.` : '')
        + `

Esto NO se puede deshacer. ¿Confirmás?`;
      if (!window.confirm(texto)) { setSaving(false); return; }

      const r = await fetch('/api/admin/clientes-venta/fusionar', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ desde: c.id_control, hacia: idHacia, borrarDespues: true }),
      });
      let j = await r.json().catch(() => ({}));

      // ── La dirección está al revés ──────────────────────────────────────────────
      //
      // El servidor frena porque esta ficha es la vigente y perdería su configuración.
      // Pero hay un caso en que mudar "hacia atrás" es exactamente lo correcto: devolver
      // ventas que ya se mudaron mal. Para eso se ofrece la versión sin daño —mudar las
      // ventas y no borrar nada— en lugar de dejarlo sin salida.
      if (!r.ok && j?.invertida) {
        if (!window.confirm(`${j.error}

¿Mudo solo las ventas, sin borrar ninguna ficha?`)) { setSaving(false); return; }
        const r2 = await fetch('/api/admin/clientes-venta/fusionar', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ desde: c.id_control, hacia: idHacia, forzar: true }),
        });
        j = await r2.json().catch(() => ({}));
        if (!r2.ok) throw new Error(j?.error || 'No se pudo mudar las ventas');
      } else if (!r.ok) throw new Error(j?.error || 'No se pudo fusionar');
      // ── Decir qué pasó ────────────────────────────────────────────────────────────
      //
      // La fusión mueve ventas y borra una ficha, y no informaba nada: la pantalla se
      // recargaba y había que deducir el resultado mirando la lista. Cuando el borrado no
      // se concreta —la ficha queda vacía pero sigue ahí— eso es indistinguible de que
      // todo salió bien, y es justo el caso en que falta hacer algo.
      setErr(j?.borrada
        ? null
        : `${j?.mensaje || 'Se mudaron las ventas.'} La ficha vieja NO se borró: quedó vacía pero sigue en la lista. Ahora que no tiene ventas, "Borrar ficha" la saca.`);
      if (j?.borrada) window.alert(j?.mensaje || 'Fusión hecha.');
      onSaved();
    } catch (e: any) { setErr(e?.message || 'No se pudo fusionar'); }
    finally { setSaving(false); }
  }

  // Las otras fichas con la MISMA razón social: son las únicas con las que se puede
  // fusionar, y ofrecer otras sería ofrecer el error fiscal que el servidor rechaza.
  const mismaRazon = (todos || []).filter((x: any) =>
    String(x.id_control) !== String(c.id_control)
    && String(x.nombre_xubio || '').toLowerCase().replace(/[^a-z0-9]/g, '')
       === String(c.nombre_xubio || '').toLowerCase().replace(/[^a-z0-9]/g, ''),
  );

  async function borrarCliente() {
    const nombre = String((c as any).alias || (c as any).nombre_display || c.nombre_xubio);
    if (!window.confirm(`Se va a BORRAR la ficha de "${nombre}". No se puede deshacer.\n\nSi el cliente dejó de comprar, lo correcto es Desactivar: eso conserva su historia.\nBorrar es para sacar una ficha duplicada.\n\n¿Confirmás?`)) return;
    setSaving(true); setErr(null);
    try {
      const r = await fetch('/api/admin/clientes-venta', {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id_control: c.id_control }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j?.error || 'No se pudo borrar');
      onSaved();
    } catch (e: any) { setErr(e?.message || 'No se pudo borrar'); }
    finally { setSaving(false); }
  }

  async function toggleActivo() {
    setSaving(true);
    try {
      await fetch('/api/admin/clientes-venta', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id_control: c.id_control, activo: c.activo === 'SI' ? 'NO' : 'SI' }),
      });
      onSaved();
    } catch {}
    finally { setSaving(false); }
  }

  const pFirst = precios.find(p => String(p.id_control) === String(c.id_control));

  // Las listas de precios de los OTROS clientes, para poder copiar una. Se ofrecen todas
  // —no solo las de la misma razón social— porque el caso real es justamente copiar de
  // otra empresa del mismo grupo, que factura aparte pero compra a la misma lista.
  const fuentesPrecios = (todos || [])
    .filter((x) => String(x.id_control) !== String(c.id_control))
    .flatMap((x) => precios
      .filter((pr) => String(pr.id_control) === String(x.id_control))
      .map((pr) => {
        const nom = String(x.alias || x.nombre_display || x.nombre_xubio);
        const suc = String(pr.sucursal_obs || '');
        return {
          key: `${x.id_control}||${suc}`,
          label: suc && suc !== x.nombre_xubio ? `${nom} · ${suc}` : nom,
          row: pr,
        };
      }))
    .sort((a, b) => a.label.localeCompare(b.label, 'es'));

  return (
    <>
      <tr ref={fila} onClick={() => setOpen(o => !o)}
        style={{
          opacity: c.activo === 'NO' ? 0.5 : 1, cursor: 'pointer',
          // El resaltado de la que se vino a ver. Sin esto, con la ficha abierta en medio de
          // la lista no se distingue de cualquier otra que alguien dejo abierta antes.
          background: destacada ? '#fffbeb' : undefined,
          boxShadow: destacada ? 'inset 3px 0 0 #eab308' : undefined,
        }}>
        <td style={{ textAlign: 'center', fontFamily: 'monospace', color: '#6b7280', fontSize: '11px' }}>{c.id_control}</td>
        <td style={{ fontWeight: 500 }}>{c.nombre_xubio}</td>
        <td style={{ color: '#6b7280', fontSize: '12px' }}>{c.alias || c.nombre_display}</td>
        <td style={{ fontSize: '11px', color: '#6b7280' }}>{c.sucursales || '—'}</td>
        <td style={{ textAlign: 'center', fontSize: '12px', color: c.orden ? '#111827' : '#d1d5db' }}>{c.orden || '—'}</td>
        <td style={{ textAlign: 'center' }}>
          <span style={{ background: c.tipo_factura === 'A' ? '#dbeafe' : '#f3f4f6', color: c.tipo_factura === 'A' ? '#1e40af' : '#374151', padding: '1px 7px', borderRadius: '4px', fontSize: '11px', fontWeight: 700 }}>
            {c.tipo_factura}
          </span>
        </td>
        <td style={{ textAlign: 'right', fontSize: '12px' }}>{pFirst ? `$${Number(pFirst.rucula).toLocaleString('es-AR')}` : '—'}</td>
        <td style={{ textAlign: 'center' }}>
          <span style={{ fontSize: '11px', color: '#6b7280' }}>{open ? '▲' : '▼'}</span>
        </td>
      </tr>

      {open && (
        <tr>
          <td colSpan={8} style={{ padding: '0 0 12px', background: '#fafafa' }}>
            <div style={{ padding: '14px', borderTop: '1px solid #f3f4f6' }}>

              {/* Datos del cliente */}
              <p style={{ margin: '0 0 10px', fontSize: '12px', fontWeight: 700, color: '#374151', textTransform: 'uppercase' }}>Datos del cliente</p>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px', marginBottom: '12px' }}>
                <div>
                  <label style={{ fontSize: '11px' }}>Nombre en Xubio</label>
                  <input type="text" value={fields.nombre_xubio} onChange={e => setFields(f => ({ ...f, nombre_xubio: e.target.value }))} disabled={saving} />
                </div>
                <div>
                  <label style={{ fontSize: '11px' }}>Nombre display</label>
                  <input type="text" value={fields.nombre_display} onChange={e => setFields(f => ({ ...f, nombre_display: e.target.value }))} disabled={saving} />
                </div>
                <div>
                  <label style={{ fontSize: '11px' }}>Alias</label>
                  <input type="text" value={fields.alias} onChange={e => setFields(f => ({ ...f, alias: e.target.value }))} disabled={saving} />
                </div>
                <div>
                  {/* El CUIT es lo único que identifica a un cliente sin depender de cómo
                      se le haya ocurrido escribir el nombre a quien cargó la ficha:
                      "Forno Viena" y "Heroica Alto" son la misma empresa y no se parecen
                      en nada. Con él cargado, la app no deja crear la ficha repetida. */}
                  <label style={{ fontSize: '11px' }}>CUIT</label>
                  <input type="text" inputMode="numeric" value={fields.cuit}
                    onChange={e => setFields(f => ({ ...f, cuit: e.target.value }))}
                    placeholder="30-71840929-9" disabled={saving} />
                  <p style={{ margin: '2px 0 0', fontSize: '10px', color: '#9ca3af' }}>
                    Con el CUIT cargado, la app no deja crear otro cliente igual.
                  </p>
                </div>
                <div>
                  <label style={{ fontSize: '11px' }}>Tipo factura</label>
                  <select value={fields.tipo_factura} onChange={e => setFields(f => ({ ...f, tipo_factura: e.target.value }))} disabled={saving}>
                    <option value="A">A</option>
                    <option value="B">B</option>
                  </select>
                </div>
                <div>
                  <label style={{ fontSize: '11px' }}>Punto de venta</label>
                  <input type="number" value={fields.punto_venta} onChange={e => setFields(f => ({ ...f, punto_venta: e.target.value }))} disabled={saving} />
                </div>
                <div>
                  <label style={{ fontSize: '11px' }}>Sucursales (separadas por |)</label>
                  <input type="text" value={fields.sucursales} onChange={e => setFields(f => ({ ...f, sucursales: e.target.value }))} disabled={saving} placeholder="Ej: Norte|Sur|Centro" />
                </div>
                {sucursalesArr.length > 0 && (
                  <div>
                    <label style={{ fontSize: '11px' }} title="Emite una factura A Xubio separada por cada sucursal en vez de una sola combinada — misma razón social, comprobantes distintos. Cada renglón de la factura también aclara la sucursal.">
                      Facturación por sucursal
                    </label>
                    <select value={fields.facturar_por_sucursal} onChange={e => setFields(f => ({ ...f, facturar_por_sucursal: e.target.value }))} disabled={saving}>
                      <option value="NO">Una factura combinada (todas las sucursales)</option>
                      <option value="SI">Una factura separada por sucursal</option>
                    </select>
                  </div>
                )}
                <div>
                  <label style={{ fontSize: '11px' }} title="Normalmente la factura espera tu OK en Facturación. Este cliente es la excepción: se le factura al cargar la venta, con CAE y mail en el momento, porque necesita la factura cuando le bajan la mercadería. Si después se entregó otra cosa, va una nota de crédito.">
                    ¿Cuándo se le factura?
                  </label>
                  <select value={fields.factura_al_cargar} onChange={e => setFields(f => ({ ...f, factura_al_cargar: e.target.value }))} disabled={saving}>
                    <option value="">Cuando le das el OK en Facturación (lo normal)</option>
                    <option value="SI">Al cargar la venta, sin esperar el remito</option>
                  </select>
                </div>
                <div>
                  {/* El remito no es un comprobante fiscal: documenta la entrega. Que salga
                      solo o a mano es una preferencia del cliente, y vive en su ficha. */}
                  <label style={{ fontSize: '11px' }} title="Marcado, al emitirse la factura se le manda el remito en PDF a la dirección de la ficha, sin que nadie tenga que apretar nada. Sin marcar, se le manda a mano desde el historial de facturación cuando lo pide.">
                    Remito por mail
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px' }}>
                    <input type="checkbox" checked={fields.remito_por_mail === 'SI'} disabled={saving}
                      onChange={e => setFields(f => ({ ...f, remito_por_mail: e.target.checked ? 'SI' : 'NO' }))} />
                    Mandarle siempre el remito al facturar
                  </label>
                  {/* ── Cuándo se le factura ───────────────────────────────────────
                      No se difiere el CAE de un comprobante ya creado: eso no se puede.
                      Xubio le da el número al crearlo y AFIP autoriza los números en
                      orden, así que cualquier factura emitida después lo deja sin poder
                      autorizarse. Lo que se difiere es la emisión entera. */}
                  <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', marginTop: '5px' }}
                    title="Sin marcar, la factura espera tu OK en Facturación. Marcado, sale sola a la mañana del día de la entrega, con el CAE y el mail juntos, y si se cargó más tarde, a las 14. Así tenés la tarde y la noche para corregir la venta en la app, sin notas de crédito y sin tocar nada en Xubio. Para que una salga en el momento, el botón Facturar así del historial de ventas.">
                    <input type="checkbox" checked={fields.comprobante_diferido === 'SI'} disabled={saving}
                      onChange={e => setFields(f => ({ ...f, comprobante_diferido: e.target.checked ? 'SI' : 'NO' }))} />
                    Facturarle a las 8 de la mañana siguiente
                  </label>
                  {fields.comprobante_diferido === 'SI' && (
                    <p style={{ margin: '4px 0 0', fontSize: '10.5px', color: '#6b7280', lineHeight: 1.45 }}>
                      Sus ventas no se facturan el día que se cargan: quedan pendientes en el historial y la
                      factura sale a las 8 de la mañana siguiente, con el CAE y el mail juntos. Hasta esa hora
                      la venta se corrige en la app como cualquier otra. El número se lo asigna Xubio a las 8,
                      así que no queda nada fuera de orden para AFIP.
                    </p>
                  )}
                  {/* Copia interna del comprobante. Va en el mismo envío de Xubio, así que
                      lo que llega es exactamente lo que recibió el cliente. */}
                  <label style={{ fontSize: '11px', display: 'block', marginTop: '7px' }}
                    title="Direcciones NUESTRAS que reciben copia de cada comprobante que se le manda a este cliente. Van en el mismo envío de Xubio, así que llega exactamente lo que recibió el cliente. Separadas por coma.">
                    Copiarnos en sus comprobantes
                  </label>
                  <input value={fields.email_copia_comprobante || ''} disabled={saving}
                    onChange={e => setFields(f => ({ ...f, email_copia_comprobante: e.target.value }))}
                    placeholder="administracion@xavia.com.ar"
                    style={{ width: '100%', fontSize: '12px', padding: '4px 6px' }} />

                  {/* Solo las NC. Hay clientes donde la factura y la nota de credito las
                      mira gente distinta: la factura la recibe quien la carga, y la NC la
                      tiene que ver Compras, que es quien reclamo la diferencia. */}
                  <label style={{ fontSize: '11px', display: 'block', marginTop: '7px' }}
                    title="Direccion DEL CLIENTE a la que van solo sus notas de credito. Vacio = van al mismo mail que las facturas. Separadas por coma.">
                    Mail solo para sus notas de credito
                  </label>
                  <input value={fields.email_nc || ''} disabled={saving}
                    onChange={e => setFields(f => ({ ...f, email_nc: e.target.value }))}
                    placeholder="(vacio: va al mismo mail que las facturas)"
                    style={{ width: '100%', fontSize: '12px', padding: '4px 6px' }} />
                </div>
                <div>
                  {/* Dos razones sociales que se entregan en el mismo lugar (Heroica) son
                      UNA parada para el repartidor. Escribiendo el mismo texto en las dos
                      fichas, la pantalla de reparto las muestra juntas. */}
                  <label style={{ fontSize: '11px' }} title="Para que el repartidor vea una sola parada. Un texto suelto (ej: Heroica Güemes) = todo este cliente se entrega ahí, y dos fichas con el mismo texto salen juntas. Con flecha (ej: San Lorenzo>Avellaneda) = lo de esa sucursal se baja en otra; varios pares separados por |.">
                    Dónde se entrega
                  </label>
                  <input type="text" value={fields.punto_entrega} onChange={e => setFields(f => ({ ...f, punto_entrega: e.target.value }))} disabled={saving}
                    placeholder="vacío = cada sucursal en su lugar" />
                  <p style={{ margin: '2px 0 0', fontSize: '10px', color: '#9ca3af', lineHeight: 1.45 }}>
                    Un texto suelto = todo acá (mismo texto en dos fichas = una parada).<br />
                    <code>San Lorenzo&gt;Avellaneda</code> = esa sucursal se baja en otra. Varios con <code>|</code>.
                  </p>
                </div>
                <div>
                  <label style={{ fontSize: '11px' }}>Unidad de venta</label>
                  <select value={fields.unidad} onChange={e => setFields(f => ({ ...f, unidad: e.target.value }))} disabled={saving}>
                    <option value="paq">Paquetes</option>
                    <option value="kg">KG (cajón) — ej. Select Food</option>
                  </select>
                </div>
                <div>
                  <label style={{ fontSize: '11px' }}>Orden en carga de Ventas</label>
                  <input type="number" value={fields.orden} onChange={e => setFields(f => ({ ...f, orden: e.target.value }))} disabled={saving} placeholder="sin fijar = por frecuencia" />
                </div>
              </div>

              {/* ── Cobranza ──
                  El mail al que se le reclama vive acá, con el resto de los datos del
                  cliente, y no en una pantalla aparte: cuando hay que actualizar un
                  contacto, el lugar donde se lo busca es la ficha del cliente. Se sigue
                  pudiendo editar desde Cobranzas — es la misma columna de la misma hoja. */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(170px,1fr))', gap: '8px', marginBottom: '10px' }}>
                <div>
                  <label style={{ fontSize: '11px' }}>Mail general</label>
                  {/* `multiple` porque se puede poner mas de una direccion separada por coma:
                      sin eso el navegador marca el campo como invalido. Ver direccionesDeMail. */}
                  <input type="email" multiple value={fields.email} onChange={e => setFields(f => ({ ...f, email: e.target.value }))} disabled={saving} placeholder="contacto@cliente.com, compras@cliente.com" />
                  <p style={{ margin: '2px 0 0', fontSize: '10px', color: '#9ca3af' }}>Acá va la factura y el remito. Más de uno, separados por coma.</p>
                </div>
                <div>
                  <label style={{ fontSize: '11px' }}>Mail de cobranzas</label>
                  <input type="email" multiple value={fields.email_cobranza} onChange={e => setFields(f => ({ ...f, email_cobranza: e.target.value }))} disabled={saving}
                    placeholder={fields.email ? `${fields.email} (el general)` : 'administracion@cliente.com'} />
                  <p style={{ margin: '2px 0 0', fontSize: '10px', color: '#9ca3af' }}>Acá van los recordatorios de pago. Si está vacío se usa el general.</p>
                </div>
                <div>
                  <label style={{ fontSize: '11px' }}>Retención de ganancias</label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '7px', cursor: saving ? 'default' : 'pointer', fontSize: '12.5px', padding: '6px 0' }}>
                    <input type="checkbox" disabled={saving}
                      checked={Number(fields.retencion_ganancias_pct) > 0}
                      onChange={e => setFields(f => ({ ...f, retencion_ganancias_pct: e.target.checked ? String(PCT_RETENCION_GANANCIAS) : '' }))}
                      style={{ width: '16px', height: '16px' }} />
                    Me retiene ganancias ({Number(fields.retencion_ganancias_pct) > 0 ? fields.retencion_ganancias_pct : PCT_RETENCION_GANANCIAS}%)
                  </label>
                  <p style={{ margin: 0, fontSize: '10px', color: '#9ca3af' }}>
                    {Number(fields.retencion_ganancias_pct) > 0 && Number(fields.retencion_ganancias_pct) !== PCT_RETENCION_GANANCIAS
                      ? `Tiene cargado ${fields.retencion_ganancias_pct}%, distinto del 2% general. Se respeta.`
                      : 'La alícuota la fija la ley (RG 830) y es 2% para todos. Acá solo se marca si este cliente es agente de retención. El monto siempre se puede editar al cargar el cobro.'}
                  </p>
                </div>
                <div>
                  <label style={{ fontSize: '11px' }}>¿En qué cuenta paga?</label>
                  <select value={fields.cuenta_cobro} onChange={e => setFields(f => ({ ...f, cuenta_cobro: e.target.value }))} disabled={saving}>
                    <option value="">Lo que diga el aviso</option>
                    {['Macro', 'Brubank', 'Caja MQ', 'Caja Marce', 'Caja FL', 'Caja JP'].map(x => <option key={x} value={x}>Siempre {x}</option>)}
                  </select>
                </div>
                <div>
                  <label style={{ fontSize: '11px' }}>Recordatorio de cobranza</label>
                  <select value={fields.recordatorio_cobro} onChange={e => setFields(f => ({ ...f, recordatorio_cobro: e.target.value }))} disabled={saving}>
                    <option value="NO">No le mandamos</option>
                    <option value="SI">Sí, todos los lunes</option>
                  </select>
                </div>
              </div>
              <div style={{ display: 'flex', gap: '8px', marginBottom: '16px', alignItems: 'center' }}>
                <button className="btn" style={{ fontSize: '11px', padding: '5px 12px' }} onClick={guardarCliente} disabled={saving}>
                  {saving ? 'Guardando…' : 'Guardar datos'}
                </button>
                {/* Borrar de verdad. Es para sacar una ficha duplicada de en medio, no
                    para dar de baja a un cliente que dejó de comprar —para eso está
                    Desactivar, que conserva su historia—. El servidor frena si tiene
                    ventas: borrarla dejaría esas ventas apuntando a un cliente que no
                    existe, sumando al resultado sin saber de quién son. */}
                {/* Fusionar aparece SOLO si existe otra ficha con la misma razón social.
                    Sin eso no hay fusión posible —el servidor la rechaza— y el botón sería
                    una promesa que no se puede cumplir. */}
                {mismaRazon.length > 0 && (
                  <select
                    value=""
                    onChange={(e) => fusionarCon(e.target.value)}
                    disabled={saving}
                    style={{ fontSize: '11px', padding: '5px 8px', borderRadius: '6px', border: '1px solid #ddd6fe', color: '#6d28d9', fontWeight: 600 }}>
                    <option value="">Fusionar con…</option>
                    {mismaRazon.map((x: any) => (
                      <option key={x.id_control} value={x.id_control}>
                        #{x.id_control} {x.alias || x.nombre_display || x.nombre_xubio}{String(x.activo) === 'NO' ? ' (de baja)' : ''}
                      </option>
                    ))}
                  </select>
                )}
                <button className="btn secondary" style={{ fontSize: '11px', padding: '5px 12px', borderColor: '#fecaca', color: '#b91c1c' }}
                  onClick={borrarCliente} disabled={saving}>
                  Borrar ficha
                </button>
                <button className="btn secondary" style={{ fontSize: '11px', padding: '5px 12px' }} onClick={toggleActivo} disabled={saving}>
                  {c.activo === 'SI' ? 'Desactivar' : 'Activar'}
                </button>
                {err && <span style={{ fontSize: '11px', color: '#dc2626' }}>{err}</span>}
              </div>

              {/* Precios por sucursal */}
              <p style={{ margin: '0 0 10px', fontSize: '12px', fontWeight: 700, color: '#374151', textTransform: 'uppercase' }}>Precios</p>
              {/* UNA lista de precios por cliente. Antes había un bloque por sucursal con
                  los mismos números repetidos: tres copias para mantener sincronizadas, y
                  una sucursal que quedaba sin precio factura en $0 sin avisar. */}
              <PreciosSucursal
                idControl={String(c.id_control)} nombreCliente={c.nombre_xubio}
                sucursalObs={sucursalesArr[0] || c.nombre_xubio}
                tambienPara={sucursalesArr.slice(1)}
                precioActual={
                  precios.find(p => String(p.id_control) === String(c.id_control) && p.sucursal_obs === (sucursalesArr[0] || c.nombre_xubio))
                  || precios.find(p => String(p.id_control) === String(c.id_control))
                }
                esKg={c.unidad === 'kg'} onSaved={onSaved} cambios={cambios} extrasUnidad={extrasUnidad} extrasKg={extrasKg}
                fuentes={fuentesPrecios} />
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

export default function ClientesVentaManager({ clientes, precios, cambios, extrasUnidad = [], extrasKg = [], abrirId = '' }: Props & { abrirId?: string }) {
  const router = useRouter();
  const [mostrarForm, setMostrarForm] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string|null>(null);
  const [ok, setOk] = useState(false);
  const [copiado, setCopiado] = useState(false);
  // ── Fichas que podrían ser el mismo cliente ───────────────────────────────────────
  //
  // Dos fichas del mismo cliente no dan error: las dos funcionan y las dos muestran deuda.
  // Lo que rompen es todo lo que agrupa por cliente —la deuda aparece partida, el
  // recordatorio sale dos veces o ninguna, el ranking miente—. Números que se leen bien y
  // están mal, que es la clase de problema que no se encuentra mirando.
  // Los pares ya descartados viven en el navegador: es una preferencia de quien mira, no
  // un dato de la empresa, y guardarla en la planilla sería una escritura por cada "ya sé".
  const [dupOcultos, setDupOcultos] = useState<string[]>([]);
  useEffect(() => {
    try { setDupOcultos(JSON.parse(localStorage.getItem('dupClientesOcultos') || '[]')); } catch { /* sin localStorage se muestran todos */ }
  }, []);
  function ocultarDup(clave: string) {
    setDupOcultos((prev) => {
      const next = [...prev, clave];
      try { localStorage.setItem('dupClientesOcultos', JSON.stringify(next)); } catch { /* idem */ }
      return next;
    });
  }

  const claveDup = (d: { a: { id_control: string }; b: { id_control: string } }) =>
    [d.a.id_control, d.b.id_control].sort().join('__');
  const duplicados = clientesDuplicados(clientes as any).filter((d) => !dupOcultos.includes(claveDup(d)));
  const [nombreXubio, setNombreXubio] = useState('');
  const [alias, setAlias] = useState('');
  const [tipoFactura, setTipoFactura] = useState('A');
  const [puntoVenta, setPuntoVenta] = useState('2');
  const [sucursales, setSucursales] = useState('');

  function reset() { setNombreXubio(''); setAlias(''); setTipoFactura('A'); setPuntoVenta('2'); setSucursales(''); setError(null); setOk(false); }

  async function crear(e: React.FormEvent) {
    e.preventDefault(); setLoading(true); setError(null); setOk(false);
    try {
      const res = await fetch('/api/admin/clientes-venta', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nombre_xubio: nombreXubio.trim(), alias: alias.trim(), tipo_factura: tipoFactura, punto_venta: puntoVenta, sucursales: sucursales.trim() }),
      });
      if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error || 'Error'); }
      setOk(true); setMostrarForm(false); reset(); router.refresh();
    } catch (err: any) { setError(err.message || 'Error al crear'); }
    finally { setLoading(false); }
  }

  const activos = clientes.filter(c => c.activo === 'SI');
  const inactivos = clientes.filter(c => c.activo === 'NO');

  // ── Los mails de los clientes activos ────────────────────────────────────────────
  //
  // Un cliente puede tener varias direcciones en el mismo campo (separadas por coma o
  // punto y coma), así que se parten y se juntan todas. Se deduplican ignorando
  // mayúsculas: el mismo contacto cargado en dos clientes es una sola persona, y Gmail
  // muestra el destinatario repetido a todos los demás.
  //
  // Primero el `email` general, que es el que corresponde para un aviso comercial —una
  // lista de precios, un cambio de horario—. Si no hay, va el de cobranzas: escribirle a
  // la administración del cliente es peor que al contacto comercial, pero muchísimo mejor
  // que dejarlo afuera del aviso. Es de a uno: el que tiene general NO recibe además el de
  // cobranzas, para no mandarle el mismo mail dos veces a la misma empresa.
  const mailDe = (c: any) => String(c?.email || '').includes('@')
    ? String(c.email)
    : String(c?.email_cobranza || '');

  const mailsActivos = (() => {
    const vistos = new Map<string, string>();
    for (const c of activos) {
      for (const m of mailDe(c).split(/[,;]+/)) {
        const dir = m.trim();
        if (!dir.includes('@')) continue;
        const k = dir.toLowerCase();
        if (!vistos.has(k)) vistos.set(k, dir);
      }
    }
    return [...vistos.values()];
  })();

  const sinMail = activos
    .filter((c) => !mailDe(c).includes('@'))
    .map((c) => String((c as any).alias || (c as any).nombre_xubio || c.id_control));

  async function copiarMails() {
    // Coma y espacio: es lo que Gmail corta en destinatarios al pegar. Con punto y coma
    // algunos clientes de correo pegan todo junto en una sola dirección inválida.
    const texto = mailsActivos.join(', ');
    try {
      await navigator.clipboard.writeText(texto);
      setCopiado(true);
      setTimeout(() => setCopiado(false), 2500);
    } catch {
      setError('No pude copiar solo. Copiá esto a mano:\n\n' + texto);
    }
  }

  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
        <p style={{ margin: 0, fontSize: '13px', color: '#6b7280' }}>{activos.length} activos · {inactivos.length} inactivos</p>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
          {/* Los mails de los activos, listos para pegar en el Para: de Gmail. */}
          <button type="button" onClick={copiarMails}
            title="Copiar los mails de los clientes activos, separados por coma"
            style={{ fontSize: '12.5px', padding: '6px 12px', background: 'white', border: '1px solid #e5e7eb', borderRadius: '6px', cursor: 'pointer', color: '#374151', fontWeight: 600 }}>
            {copiado ? `✓ ${mailsActivos.length} mails copiados` : '✉️ Copiar mails de activos'}
          </button>
          {!mostrarForm && <button type="button" className="btn" onClick={() => { reset(); setMostrarForm(true); }}>+ Nuevo cliente</button>}
        </div>
      </div>

      {duplicados.length > 0 && (
        <div style={{ margin: '0 0 12px', fontSize: '12px', color: '#92400e', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '7px', padding: '9px 11px', lineHeight: 1.6 }}>
          <strong>{duplicados.length} par(es) de clientes se parecen</strong> — puede que sean el mismo cargado dos veces.
          <ul style={{ margin: '5px 0 0', paddingLeft: '18px' }}>
            {duplicados.slice(0, 8).map((d, i) => (
              <li key={i} style={{ marginBottom: '3px' }}>
                <strong>{d.a.nombre}</strong>{!d.a.activo && <span style={{ color: '#991b1b' }}> (dado de baja)</span>}
                {' y '}
                <strong>{d.b.nombre}</strong>{!d.b.activo && <span style={{ color: '#991b1b' }}> (dado de baja)</span>}
                <span style={{ color: '#9ca3af' }}> — comparten “{d.comun}”</span>
                {/* Descartar el par. Un aviso que no se puede sacar deja de ser un aviso y
                    pasa a ser parte del fondo de la pantalla: cuando aparezca uno nuevo,
                    nadie lo va a ver entre los viejos. */}
                <button type="button" onClick={() => ocultarDup(claveDup(d))}
                  title="Ya lo revisé — no son el mismo"
                  style={{ marginLeft: '6px', background: 'none', border: 'none', color: '#2563eb', cursor: 'pointer', fontSize: '11px', fontWeight: 600, padding: 0 }}>
                  ya lo revisé
                </button>
              </li>
            ))}
          </ul>
          <p style={{ margin: '6px 0 0', fontSize: '11px' }}>
            No se unen solos: unir dos clientes no se puede deshacer del lado de las facturas ya emitidas.
            Si son el mismo, dejá una ficha con la razón social que usa Xubio y pasale el otro nombre como alias.
          </p>
        </div>
      )}

      {/* Quiénes quedaron afuera. Un cliente activo sin mail cargado desaparece de la lista
          sin decir nada, y el mail sale creyendo que fue a todos: el que falta no se entera
          de nada y nadie se entera de que no se enteró. */}
      {sinMail.length > 0 && (
        <p style={{ margin: '0 0 12px', fontSize: '11.5px', color: '#92400e', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '6px', padding: '7px 10px', lineHeight: 1.55 }}>
          <strong>{sinMail.length} cliente(s) activos no tienen mail cargado</strong> y no entran en la lista: {sinMail.join(' · ')}.
        </p>
      )}

      {ok && <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '8px', padding: '10px 14px', marginBottom: '12px', fontSize: '13px', color: '#166534' }}>✓ Cliente creado</div>}

      {mostrarForm && (
        <form onSubmit={crear} className="card" style={{ marginBottom: '14px' }}>
          <p className="card-title">Nuevo cliente</p>
          {error && <div style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: '6px', padding: '8px 12px', marginBottom: '12px', fontSize: '13px', color: '#dc2626' }}>{error}</div>}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '12px', marginBottom: '14px' }}>
            <div style={{ gridColumn: '1 / -1' }}>
              <label>Nombre en Xubio *</label>
              <input type="text" value={nombreXubio} onChange={e => setNombreXubio(e.target.value)} required disabled={loading} />
            </div>
            <div><label>Alias</label><input type="text" value={alias} onChange={e => setAlias(e.target.value)} disabled={loading} /></div>
            <div><label>Tipo factura</label>
              <select value={tipoFactura} onChange={e => setTipoFactura(e.target.value)} disabled={loading}>
                <option value="A">A</option><option value="B">B</option>
              </select>
            </div>
            <div><label>Punto de venta</label><input type="number" value={puntoVenta} onChange={e => setPuntoVenta(e.target.value)} required disabled={loading} /></div>
            <div style={{ gridColumn: '1 / -1' }}>
              <label>Sucursales (separadas por |) — dejar vacío si es un solo punto</label>
              <input type="text" value={sucursales} onChange={e => setSucursales(e.target.value)} disabled={loading} placeholder="Ej: Norte|Sur|Centro" />
            </div>
          </div>
          <p style={{ margin: '0 0 6px', fontSize: '11px', color: '#6b7280' }}>Los precios se cargan después desde el panel de edición del cliente.</p>
          <div style={{ display: 'flex', gap: '8px' }}>
            <button type="submit" className="btn" disabled={loading}>{loading ? 'Guardando…' : 'Crear cliente'}</button>
            <button type="button" className="btn secondary" onClick={() => { setMostrarForm(false); reset(); }} disabled={loading}>Cancelar</button>
          </div>
        </form>
      )}

      <div className="card">
        <p className="card-title">Clientes · click para editar</p>
        <table>
          <thead>
            <tr>
              <th style={{ textAlign: 'center', width: '40px' }}>ID</th>
              <th>Nombre Xubio</th>
              <th>Alias / Display</th>
              <th>Sucursales</th>
              <th style={{ textAlign: 'center', width: '55px' }} title="Orden en la carga de Ventas">Orden</th>
              <th style={{ textAlign: 'center' }}>Fact.</th>
              <th style={{ textAlign: 'right' }}>Rúcula</th>
              <th style={{ width: '30px' }}></th>
            </tr>
          </thead>
          <tbody>
            {activos.map(c => <ClienteRow key={c.id_control} c={c} precios={precios} cambios={cambios} onSaved={() => router.refresh()} todos={clientes} extrasUnidad={extrasUnidad} extrasKg={extrasKg} destacada={!!abrirId && String(c.id_control) === abrirId} />)}
            {inactivos.length > 0 && (
              <>
                <tr><td colSpan={8} style={{ padding: '8px 6px 4px', fontSize: '11px', color: '#9ca3af', fontWeight: 600, textTransform: 'uppercase' }}>Inactivos</td></tr>
                {inactivos.map(c => <ClienteRow key={c.id_control} c={c} precios={precios} cambios={cambios} onSaved={() => router.refresh()} todos={clientes} extrasUnidad={extrasUnidad} extrasKg={extrasKg} destacada={!!abrirId && String(c.id_control) === abrirId} />)}
              </>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
