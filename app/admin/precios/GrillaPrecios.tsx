'use client';
import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import type { ClienteVenta, PrecioVenta } from '@/lib/types';
import { ARTICULOS_UNIDAD } from '@/lib/articulos';
import type { CambioPrecio } from '@/lib/preciosHistorico';
import { historialDeCliente, textoParaCliente } from '@/lib/historialPrecios';
import { semaforoDe, diasEntre, type Semaforo } from '@/lib/reportePrecios';

// ── La grilla ────────────────────────────────────────────────────────────────────────
//
// Ver app/admin/precios/page.tsx para por qué existe. Acá van las decisiones de la pantalla.

// Los cortes del semáforo, los mismos que el reporte quincenal. Si acá fueran otros, el mail
// diría que un cliente está en rojo y la grilla lo mostraría en amarillo, y el que mira las
// dos cosas no sabe a cuál creerle.
const DIAS_AMARILLO = 30;
const DIAS_ROJO = 60;

// Qué productos mueven el reloj del semáforo: rúcula y lechuga, igual que en el reporte. La
// albahaca no cuenta — ver el comentario de PRODUCTOS_QUE_CUENTAN en el cron.
const PRODUCTOS_QUE_CUENTAN = [
  'rucula', 'bandeja_rucula', 'rucula_kg',
  'lechuga_crespa', 'hoja_roble', 'lechuga_kg', 'lechuga_kg_crespa', 'lechuga_kg_roble',
];

const KG_LABELS = [
  { key: 'rucula_kg', label: 'Rúcula KG' },
  { key: 'lechuga_kg_crespa', label: 'Crespa KG' },
  { key: 'lechuga_kg_roble', label: 'Roble KG' },
];

const COLOR: Record<Semaforo, string> = { verde: '#16a34a', amarillo: '#eab308', rojo: '#dc2626' };
const $ = (n: number) => '$' + Math.round(n).toLocaleString('es-AR');
const fmtDia = (f: string) => { const [y, m, d] = String(f || '').split('-'); return d ? `${d}/${m}/${y.slice(2)}` : f; };

// La mediana y no el promedio. Un cliente con un precio muy fuera de línea —o una casilla en
// cero— corre el promedio y arrastra la referencia justo cuando más se la necesita. La
// mediana no se mueve por un outlier, que es exactamente lo que se le pide a una referencia.
function mediana(xs: number[]): number {
  const v = xs.filter((x) => x > 0).sort((a, b) => a - b);
  if (!v.length) return 0;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : Math.round((v[m - 1] + v[m]) / 2);
}

interface Props {
  clientes: ClienteVenta[];
  precios: PrecioVenta[];
  historial: CambioPrecio[];
  hoy: string;
  diasVolumen: number;
  volumen: { id_control: string; monto: number }[];
  extras: { key: string; label: string; unidad: string }[];
}

export default function GrillaPrecios({ clientes, precios, historial, hoy, diasVolumen, volumen, extras }: Props) {
  const router = useRouter();
  // Lo escrito, por "id||producto". Solo lo TOCADO: una casilla sin entrada acá vale lo que
  // dice la planilla. Así "cuántos cambios hay para guardar" es el tamaño de este objeto y
  // no una comparación de toda la tabla contra sí misma.
  const [edit, setEdit] = useState<Record<string, string>>({});
  const [guardando, setGuardando] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null);
  const [verKg, setVerKg] = useState(false);
  const [soloActivos, setSoloActivos] = useState(true);
  const [busca, setBusca] = useState('');
  // De qué cliente se está mirando el historial de aumentos.
  const [historialDe, setHistorialDe] = useState<string | null>(null);
  const [copiado, setCopiado] = useState(false);
  // El aumento masivo que se está por aplicar.
  const [pctMasivo, setPctMasivo] = useState('');
  const [marcados, setMarcados] = useState<Set<string>>(new Set());

  const columnas = useMemo(() => {
    const unidad = [
      ...ARTICULOS_UNIDAD.map((a) => ({ key: a.key, label: a.label })),
      ...extras.filter((e) => e.unidad === 'unidad').map((e) => ({ key: e.key, label: e.label })),
    ];
    const kg = [...KG_LABELS, ...extras.filter((e) => e.unidad === 'kg').map((e) => ({ key: e.key, label: e.label }))];
    return verKg ? [...unidad, ...kg] : unidad;
  }, [extras, verKg]);

  // Una fila por CLIENTE y no por sucursal: el precio es uno solo para todas (decisión de
  // Marcos de hace tiempo), así que una fila por sucursal serían tres copias del mismo
  // número con tres chances de que una quede distinta.
  const filas = useMemo(() => {
    const porCliente = new Map<string, PrecioVenta>();
    for (const p of precios) {
      const id = String(p.id_control || '').trim();
      if (id && !porCliente.has(id)) porCliente.set(id, p);
    }
    const montoDe = new Map(volumen.map((v) => [String(v.id_control), v.monto]));
    const q = busca.trim().toLowerCase();

    return clientes
      .filter((c) => !soloActivos || String(c.activo) !== 'NO')
      .map((c) => {
        const id = String(c.id_control);
        const fila = porCliente.get(id);
        const h = historialDeCliente(historial, id, PRODUCTOS_QUE_CUENTAN);
        // Los días desde el último aumento de rúcula o lechuga, que es lo que pinta el
        // semáforo. La misma pregunta que contesta el mail quincenal.
        const dias = h.tandas.find((t) => t.subio) ? diasEntre(h.tandas.find((t) => t.subio)!.fecha, hoy) : null;
        return {
          id,
          nombre: String(c.alias || c.nombre_display || c.nombre_xubio || id),
          nombreCompleto: String(c.nombre_xubio || ''),
          sucursal: String(fila?.sucursal_obs || c.nombre_xubio || ''),
          // Todas las sucursales del cliente: el guardado escribe en todas.
          sucursales: precios.filter((p) => String(p.id_control) === id).map((p) => String(p.sucursal_obs)),
          fila,
          monto: montoDe.get(id) || 0,
          dias,
          semaforo: semaforoDe(dias, DIAS_AMARILLO, DIAS_ROJO),
          inactivo: String(c.activo) === 'NO',
        };
      })
      .filter((f) => !q || f.nombre.toLowerCase().includes(q) || f.nombreCompleto.toLowerCase().includes(q))
      // Del que más compra al que menos, igual que el reporte: la lista tiene que empezar
      // por donde más pesa cada punto de porcentaje.
      .sort((a, b) => b.monto - a.monto || a.nombre.localeCompare(b.nombre, 'es'));
  }, [clientes, precios, historial, volumen, hoy, soloActivos, busca]);

  const guardado = (f: typeof filas[number], key: string) => Number((f.fila as any)?.[key]) || 0;
  const escrito = (id: string, key: string) => edit[`${id}||${key}`];
  const valor = (f: typeof filas[number], key: string) => {
    const e = escrito(f.id, key);
    return e !== undefined ? e : (guardado(f, key) ? String(guardado(f, key)) : '');
  };

  // Las referencias de cada columna, sobre lo que hay EN PANTALLA. Si la mediana se calculara
  // sobre todos los clientes mientras mirás solo los activos, la referencia no sería la de la
  // lista que tenés delante.
  const medianas = useMemo(() => {
    const m: Record<string, number> = {};
    for (const col of columnas) m[col.key] = mediana(filas.map((f) => Number(valor(f, col.key)) || 0));
    return m;
  }, [columnas, filas, edit]);

  const cambios = useMemo(() => {
    const out: { id: string; nombre: string; sucursales: string[]; nombreCompleto: string; precios: Record<string, number> }[] = [];
    for (const f of filas) {
      const precs: Record<string, number> = {};
      for (const col of columnas) {
        const e = escrito(f.id, col.key);
        if (e === undefined) continue;
        const n = e.trim() === '' ? 0 : Number(e);
        if (!Number.isFinite(n) || n < 0) continue;
        if (Math.round(n) === Math.round(guardado(f, col.key))) continue;
        precs[col.key] = Math.round(n);
      }
      if (Object.keys(precs).length) {
        out.push({ id: f.id, nombre: f.nombre, nombreCompleto: f.nombreCompleto, sucursales: f.sucursales.length ? f.sucursales : [f.sucursal], precios: precs });
      }
    }
    return out;
  }, [filas, columnas, edit]);

  const totalCeldas = cambios.reduce((a, c) => a + Object.keys(c.precios).length, 0);

  // ── Aumentar a varios de una ──────────────────────────────────────────────────────
  //
  // LLENA las casillas, no guarda. El precio es plata: se mira antes de confirmar, y el
  // botón de guardar sigue siendo el único punto de escritura. Es la misma regla que ya
  // seguía "copiar precios de otro cliente" en la ficha.
  //
  // Redondea a múltiplos de 10: un precio de $2.147 no se le cobra a nadie, y el que lo ve
  // en la factura pregunta de dónde salió.
  function aplicarPct() {
    const pct = Number(pctMasivo);
    if (!Number.isFinite(pct) || pct === 0) { setMsg({ ok: false, texto: 'Poné un porcentaje distinto de cero.' }); return; }
    const alcance = marcados.size ? filas.filter((f) => marcados.has(f.id)) : filas;
    if (!alcance.length) return;
    const nuevo = { ...edit };
    let tocadas = 0;
    for (const f of alcance) {
      for (const col of columnas) {
        const base = Number(valor(f, col.key)) || 0;
        // Una casilla vacía queda vacía: aplicarle un porcentaje a un precio que no existe
        // inventaría un precio, y un precio inventado factura.
        if (base <= 0) continue;
        nuevo[`${f.id}||${col.key}`] = String(Math.round((base * (1 + pct / 100)) / 10) * 10);
        tocadas++;
      }
    }
    setEdit(nuevo);
    setMsg({ ok: true, texto: `${pct > 0 ? '+' : ''}${pct}% aplicado a ${tocadas} casillas de ${alcance.length} ${alcance.length === 1 ? 'cliente' : 'clientes'}. Revisalas y guardá.` });
  }

  async function guardar() {
    if (!cambios.length) return;
    setGuardando(true); setMsg(null);
    try {
      const r = await fetch('/api/admin/precios/grilla', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          // Una entrada por sucursal: la hoja tiene una fila por sucursal y el precio va
          // igual en todas.
          cambios: cambios.flatMap((c) => c.sucursales.map((suc) => ({
            id_control: c.id, nombre_cliente: c.nombreCompleto, sucursal_obs: suc, precios: c.precios,
          }))),
        }),
      });
      const j = await r.json();
      if (!r.ok && !j?.guardados) throw new Error(j?.error || 'No se pudo guardar.');
      if (j?.fallados?.length) {
        setMsg({ ok: false, texto: `Se guardaron ${j.guardados}, pero fallaron: ${j.fallados.map((x: any) => x.cliente).join(', ')}. Los que fallaron siguen con el precio viejo.` });
      } else {
        setMsg({ ok: true, texto: `✓ ${totalCeldas} ${totalCeldas === 1 ? 'precio guardado' : 'precios guardados'} en ${cambios.length} ${cambios.length === 1 ? 'cliente' : 'clientes'}.` });
        setEdit({});
        setMarcados(new Set());
      }
      router.refresh();
    } catch (e: any) {
      setMsg({ ok: false, texto: e?.message || 'No se pudo guardar.' });
    } finally { setGuardando(false); }
  }

  const etiqueta = (k: string) => columnas.find((c) => c.key === k)?.label
    || KG_LABELS.find((c) => c.key === k)?.label
    || ARTICULOS_UNIDAD.find((a) => a.key === k)?.label
    || k.replace(/_/g, ' ');

  const filaHistorial = historialDe ? filas.find((f) => f.id === historialDe) : null;
  const hist = filaHistorial ? historialDeCliente(historial, filaHistorial.id, null) : null;

  return (
    <div>
      {/* ── La barra de arriba ──────────────────────────────────────────────────────── */}
      <div className="card" style={{ marginBottom: '12px', display: 'flex', gap: '10px', alignItems: 'flex-end', flexWrap: 'wrap' }}>
        <div>
          <label style={{ fontSize: '10px' }}>Buscar cliente</label>
          <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="nombre…"
            style={{ fontSize: '12px', padding: '5px 8px', width: '160px' }} />
        </div>
        <label style={{ fontSize: '11.5px', color: '#6b7280', cursor: 'pointer', paddingBottom: '6px' }}>
          <input type="checkbox" checked={verKg} onChange={(e) => setVerKg(e.target.checked)} style={{ marginRight: '4px' }} />
          ver los precios por cajón
        </label>
        <label style={{ fontSize: '11.5px', color: '#6b7280', cursor: 'pointer', paddingBottom: '6px' }}>
          <input type="checkbox" checked={soloActivos} onChange={(e) => setSoloActivos(e.target.checked)} style={{ marginRight: '4px' }} />
          solo activos
        </label>

        <div style={{ marginLeft: 'auto', display: 'flex', gap: '6px', alignItems: 'flex-end' }}>
          <div>
            <label style={{ fontSize: '10px' }}>Aumentar {marcados.size ? `${marcados.size} marcados` : 'todos los de la lista'}</label>
            <div style={{ display: 'flex', gap: '4px' }}>
              <input type="number" step="0.5" value={pctMasivo} onChange={(e) => setPctMasivo(e.target.value)}
                placeholder="%" style={{ width: '70px', fontSize: '12px', padding: '5px 8px', textAlign: 'right' }} />
              <button type="button" className="btn secondary" style={{ fontSize: '11.5px' }} onClick={aplicarPct} disabled={guardando}>
                Aplicar
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* ── El semáforo, dicho ──────────────────────────────────────────────────────── */}
      <p style={{ margin: '0 0 8px', fontSize: '11.5px', color: '#6b7280' }}>
        {filas.length} clientes, del que más compra al que menos. La barra de color de cada fila son los días desde el
        último aumento <strong>de rúcula o lechuga</strong> —un ajuste de albahaca no corre el reloj—:{' '}
        <span style={{ color: COLOR.verde, fontWeight: 700 }}>■ al día</span>{' · '}
        <span style={{ color: COLOR.amarillo, fontWeight: 700 }}>■ {DIAS_AMARILLO}+ días</span>{' · '}
        <span style={{ color: COLOR.rojo, fontWeight: 700 }}>■ {DIAS_ROJO}+ o sin registro</span>.
        Debajo de cada producto, la <strong>mediana</strong> de lo que se le cobra al resto.
      </p>

      {msg && (
        <p style={{ margin: '0 0 8px', fontSize: '12px', padding: '6px 10px', borderRadius: '5px',
          background: msg.ok ? '#f0fdf4' : '#fef2f2', color: msg.ok ? '#166534' : '#b91c1c',
          border: `1px solid ${msg.ok ? '#bbf7d0' : '#fecaca'}` }}>{msg.texto}</p>
      )}

      {/* ── La tabla ────────────────────────────────────────────────────────────────── */}
      <div style={{ overflowX: 'auto', border: '1px solid #e5e7eb', borderRadius: '8px' }}>
        <table style={{ borderCollapse: 'collapse', fontSize: '12px', minWidth: '720px', width: '100%' }}>
          <thead>
            <tr style={{ background: '#f9fafb' }}>
              <th style={{ padding: '6px 8px', textAlign: 'left', position: 'sticky', left: 0, background: '#f9fafb', zIndex: 2, minWidth: '190px' }}>
                Cliente
              </th>
              {columnas.map((col) => (
                <th key={col.key} style={{ padding: '6px 8px', textAlign: 'right', whiteSpace: 'nowrap', fontSize: '11px' }}>
                  {col.label}
                  {/* La referencia. Es el motivo por el que esta pantalla existe. */}
                  <span style={{ display: 'block', fontWeight: 400, fontSize: '10px', color: '#9ca3af' }}>
                    mediana {medianas[col.key] ? $(medianas[col.key]) : '—'}
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {filas.map((f) => (
              <tr key={f.id} style={{ borderTop: '1px solid #f3f4f6', opacity: f.inactivo ? 0.55 : 1 }}>
                <td style={{ padding: '4px 8px', position: 'sticky', left: 0, background: 'white', zIndex: 1, borderLeft: `4px solid ${COLOR[f.semaforo]}` }}>
                  <label style={{ display: 'flex', gap: '6px', alignItems: 'baseline', cursor: 'pointer' }}>
                    <input type="checkbox" checked={marcados.has(f.id)}
                      onChange={(e) => setMarcados((p) => { const n = new Set(p); e.target.checked ? n.add(f.id) : n.delete(f.id); return n; })} />
                    <span>
                      <strong style={{ fontSize: '12px' }}>{f.nombre}</strong>
                      <span style={{ display: 'block', fontSize: '10px', color: '#9ca3af' }}>
                        {f.monto > 0 ? `${$(f.monto)} en ${diasVolumen} d` : 'sin ventas'}
                        {' · '}
                        <span style={{ color: COLOR[f.semaforo], fontWeight: 700 }}>
                          {f.dias === null ? 'sin registro' : `hace ${f.dias} d`}
                        </span>
                      </span>
                      <span style={{ display: 'block', fontSize: '10px' }}>
                        <button type="button" onClick={() => { setHistorialDe(f.id); setCopiado(false); }}
                          style={{ background: 'none', border: 'none', padding: 0, color: '#1d4ed8', cursor: 'pointer', fontSize: '10px' }}>
                          historial
                        </button>
                        {' · '}
                        <Link href={`/admin/clientes-venta?cliente=${encodeURIComponent(f.id)}`} style={{ color: '#6b7280', fontSize: '10px' }}>
                          ficha
                        </Link>
                      </span>
                    </span>
                  </label>
                </td>
                {columnas.map((col) => {
                  const v = valor(f, col.key);
                  const base = guardado(f, col.key);
                  const n = Number(v) || 0;
                  const tocada = escrito(f.id, col.key) !== undefined && Math.round(n) !== Math.round(base);
                  const med = medianas[col.key];
                  // Cuánto se despega de la referencia. Solo se marca lo que está claramente
                  // por debajo: ese es el que se está quedando atrás, y es la pregunta de
                  // esta pantalla. Por arriba no se marca — cobrar más no es un problema que
                  // haya que ir a resolver.
                  const abajo = med > 0 && n > 0 && n < med * 0.95;
                  return (
                    <td key={col.key} style={{ padding: '3px 6px', textAlign: 'right' }}>
                      <input type="number" min="0" value={v}
                        onChange={(e) => setEdit((p) => ({ ...p, [`${f.id}||${col.key}`]: e.target.value }))}
                        disabled={guardando}
                        style={{
                          width: '82px', textAlign: 'right', fontSize: '12px', padding: '3px 5px', borderRadius: '4px',
                          border: tocada ? `1px solid ${n > base ? '#16a34a' : '#b45309'}` : '1px solid #e5e7eb',
                          background: tocada ? (n > base ? '#f0fdf4' : '#fffbeb') : 'white',
                          fontWeight: tocada ? 700 : 400,
                        }} />
                      {tocada && base > 0 && (
                        <span style={{ display: 'block', fontSize: '9.5px', fontWeight: 700, color: n > base ? '#166534' : '#b45309' }}>
                          {n > base ? '▲' : '▼'} {Math.round(((n - base) / base) * 1000) / 10}%
                        </span>
                      )}
                      {!tocada && abajo && (
                        <span style={{ display: 'block', fontSize: '9.5px', color: '#b45309' }}
                          title={`La mediana es ${$(med)}`}>
                          {Math.round(((n - med) / med) * 100)}% vs mediana
                        </span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* ── Guardar ─────────────────────────────────────────────────────────────────── */}
      <div style={{ display: 'flex', gap: '10px', alignItems: 'center', marginTop: '12px', flexWrap: 'wrap' }}>
        <button className="btn" onClick={guardar} disabled={guardando || !cambios.length} style={{ fontSize: '13px', fontWeight: 700 }}>
          {guardando ? 'Guardando…' : cambios.length ? `Guardar ${totalCeldas} ${totalCeldas === 1 ? 'precio' : 'precios'} en ${cambios.length} ${cambios.length === 1 ? 'cliente' : 'clientes'}` : 'Guardar'}
        </button>
        {cambios.length > 0 && (
          <button type="button" onClick={() => { setEdit({}); setMsg(null); }} disabled={guardando}
            style={{ fontSize: '12px', padding: '5px 12px', background: 'none', border: '1px solid #e5e7eb', borderRadius: '5px', cursor: 'pointer', color: '#6b7280' }}>
            Descartar los cambios
          </button>
        )}
        {!cambios.length && <span style={{ fontSize: '11.5px', color: '#9ca3af' }}>Tocá una casilla para empezar.</span>}
      </div>

      {/* ── El historial de un cliente ──────────────────────────────────────────────────
          Marcos: «que los clientes tengan un historial de aumentos para ver, por si se
          quejan, poder decirles las subas que hicimos». El botón de copiar es el punto: la
          conversación es por WhatsApp o por mail, y lo que hace falta es el texto, no una
          tabla que haya que transcribir. */}
      {filaHistorial && hist && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.35)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px', zIndex: 50 }}
          onClick={() => setHistorialDe(null)}>
          <div className="card" style={{ maxWidth: '620px', width: '100%', maxHeight: '80vh', overflowY: 'auto', background: 'white' }}
            onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '8px' }}>
              <p className="card-title" style={{ margin: 0 }}>Aumentos de {filaHistorial.nombre}</p>
              <button type="button" onClick={() => setHistorialDe(null)}
                style={{ background: 'none', border: 'none', fontSize: '12px', color: '#2563eb', cursor: 'pointer' }}>Cerrar</button>
            </div>

            {hist.tandas.length === 0 ? (
              <p style={{ margin: '8px 0 0', fontSize: '12.5px', color: '#6b7280', lineHeight: 1.5 }}>
                No hay aumentos registrados. El historial se empezó a llenar en septiembre de 2026: antes de eso los
                precios se cambiaban sin dejar rastro, así que esto no quiere decir que nunca se le haya aumentado.
              </p>
            ) : (
              <>
                <p style={{ margin: '3px 0 10px', fontSize: '11.5px', color: '#6b7280', lineHeight: 1.5 }}>
                  {hist.subas} {hist.subas === 1 ? 'suba registrada' : 'subas registradas'} desde el {fmtDia(hist.desde)}
                  {hist.acumuladoRucula !== null && (
                    <> · la rúcula acumula <strong style={{ color: '#166534' }}>{hist.acumuladoRucula > 0 ? '+' : ''}{hist.acumuladoRucula}%</strong></>
                  )}
                  . El historial arranca en septiembre de 2026: lo anterior no quedó asentado.
                </p>

                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
                  <tbody>
                    {hist.tandas.map((t) => (
                      <tr key={t.fecha} style={{ borderTop: '1px solid #f3f4f6' }}>
                        <td style={{ padding: '5px 8px 5px 0', whiteSpace: 'nowrap', verticalAlign: 'top', fontWeight: 600 }}>
                          {fmtDia(t.fecha)}
                          <span style={{ display: 'block', fontSize: '10.5px', fontWeight: 700, color: t.subio ? '#166534' : '#b45309' }}>
                            {t.pctPromedio > 0 ? '+' : ''}{t.pctPromedio}%
                          </span>
                        </td>
                        <td style={{ padding: '5px 0', fontSize: '11.5px', color: '#4b5563', lineHeight: 1.5 }}>
                          {t.productos.map((p) => (
                            <span key={p.producto} style={{ display: 'block' }}>
                              {etiqueta(p.producto)} {$(p.anterior)} → {$(p.nuevo)}{' '}
                              <span style={{ color: p.variacionPct > 0 ? '#166534' : '#b45309' }}>
                                ({p.variacionPct > 0 ? '+' : ''}{p.variacionPct}%)
                              </span>
                            </span>
                          ))}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>

                <button type="button" className="btn secondary" style={{ fontSize: '12px', marginTop: '12px' }}
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(
                        textoParaCliente(hist, filaHistorial.nombreCompleto || filaHistorial.nombre, etiqueta),
                      );
                      setCopiado(true); setTimeout(() => setCopiado(false), 2500);
                    } catch { setCopiado(false); }
                  }}>
                  {copiado ? '✓ Copiado' : 'Copiar para mandarle al cliente'}
                </button>
                <p style={{ margin: '5px 0 0', fontSize: '10.5px', color: '#9ca3af', lineHeight: 1.45 }}>
                  Copia los hechos —fechas, precios de ida y vuelta, porcentajes— y nada más. El argumento lo ponés vos,
                  que sabés a quién le estás escribiendo.
                </p>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
