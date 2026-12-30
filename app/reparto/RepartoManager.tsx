'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { MOTIVOS_ENTREGA, type MotivoEntrega } from '@/lib/entregas';

// ══ Reparto: confirmar qué se entregó ═════════════════════════════════════════════════
//
// Reglas de esta pantalla, que valen para todo lo que se escriba acá:
//
//  · Nunca decir "listo" por algo que no se guardó. Es el único error acá que haría perder
//    un dato que no se puede volver a averiguar: lo que el repartidor vio en la puerta del
//    cliente y ya no está.
//  · Nada de jerga nuestra. Ni "sincronizar", ni "subir", ni "error de red". Qué pasó y qué
//    tiene que hacer.
//  · Todo lo que se toca es grande. Esto se usa con una mano, de pie, con el camión al lado.

interface Linea { id_venta: string; key: string; pedido: number; entregado: number }
interface Entrega {
  clave: string; fecha: string; id_control: string; cliente: string; sucursal: string; puntoEntrega: string; avisoEntrega: string;
  lineas: Linea[]; yaFacturada: boolean; comprobante: string;
  estado: 'sin_confirmar' | 'validada' | 'auto';
  validado_por: string; validado_en: string; cajones_dejados: number; cajones_devueltos: number; cajonesAfuera: number;
  motivo: MotivoEntrega | ''; nota: string;
}

const LS_PENDIENTES = 'reparto_pendientes_v1';

type Envio = 'guardada' | 'enviando' | 'sin_enviar';

const leerCola = (): Record<string, any> => {
  try { return JSON.parse(localStorage.getItem(LS_PENDIENTES) || '{}') || {}; } catch { return {}; }
};
const escribirCola = (c: Record<string, any>) => {
  try { localStorage.setItem(LS_PENDIENTES, JSON.stringify(c)); } catch { /* modo privado: se pierde al cerrar, pero la pantalla sigue andando */ }
};

const fmtDia = (iso: string) => { const [, m, d] = String(iso || '').split('-'); return d ? `${d}/${m}` : iso; };

// La fecha de hoy +/- n días, en hora de Argentina. El celular puede estar en cualquier
// zona —y de hecho lo está, si alguien viaja— y el día del reparto es el de acá. Argentina
// no tiene horario de verano, así que el offset es siempre -3.
function fechaDe(dias: number): string {
  const ms = Date.now() - 3 * 3600000 + dias * 86400000;
  return new Date(ms).toISOString().split('T')[0];
}
const hora = (iso: string) => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
};

// ── Un color por cliente, un tono por sucursal ───────────────────────────────────────
//
// Mamina son ocho tarjetas seguidas que dicen todas "Mamina" y abajo, en gris chico, cuál
// de las ocho. En el celular, de pie, eso se lee mal: el nombre grande es el mismo en
// todas y lo único que las distingue es justo lo que está escrito más chico.
//
// El color sale del NOMBRE DEL CLIENTE, no de la sucursal: así Mamina es siempre la misma
// familia de color, hoy y la semana que viene, aunque cambie la lista de sucursales del
// día. Adentro de esa familia, cada sucursal corre el tono un poco. El color acompaña; el
// que identifica es el cartel con el nombre de la sucursal, porque un color no se puede
// leer en voz alta ni sirve si alguien no los distingue.
const PASOS_TONO = [0, 18, -18, 36, -36, 54, -54, 72, -72, 90, -90, 108];

function hashTexto(t: string): number {
  let h = 0;
  for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) >>> 0;
  return h;
}

interface ColorSucursal { barra: string; chipFondo: string; chipTexto: string; chipBorde: string }

function colorDe(cliente: string, indiceSucursal: number): ColorSucursal {
  const base = hashTexto(cliente) % 360;
  const h = (base + 360 + PASOS_TONO[indiceSucursal % PASOS_TONO.length]) % 360;
  // La luminosidad también cambia: dos sucursales seguidas no se diferencian sólo por un
  // tono corrido, que es lo primero que se pierde con el sol de frente en la pantalla.
  const l = 36 - (indiceSucursal % 3) * 6;
  return {
    barra: `hsl(${h} 60% ${l}%)`,
    chipTexto: `hsl(${h} 72% ${Math.max(20, l - 6)}%)`,
    chipFondo: `hsl(${h} 72% 95%)`,
    chipBorde: `hsl(${h} 50% 78%)`,
  };
}

const COLOR_NEUTRO: ColorSucursal = { barra: '#9ca3af', chipFondo: '#f3f4f6', chipTexto: '#4b5563', chipBorde: '#e5e7eb' };

export default function RepartoManager({ nombre, esAdmin }: { nombre: string; esAdmin: boolean }) {
  const [entregas, setEntregas] = useState<Entrega[]>([]);
  const [etiquetas, setEtiquetas] = useState<Record<string, string>>({});
  // Solo los artículos vigentes se ofrecen para agregar a mano. 'etiquetas' trae también
  // los dados de baja, porque tiene que poder nombrar una venta vieja.
  const [activos, setActivos] = useState<string[]>([]);
  const [fecha, setFecha] = useState('');
  // ── Volver un día atrás ───────────────────────────────────────────────────────────
  //
  // Pedido de Marcos: el reparto confirma al final del día, y lo que se confirmó apurado en
  // la puerta de un cliente a veces hay que arreglarlo al otro día. Antes eso había que
  // pedírselo a administración.
  //
  // Es un día, no una fecha libre: con un calendario abierto, lo que pasa en el celular es
  // que alguien termina editando una entrega de la semana pasada sin darse cuenta. El
  // servidor igual acepta hasta 7 días atrás (DIAS_ATRAS) para que administración pueda.
  const [diaAtras, setDiaAtras] = useState(false);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');
  const [abierta, setAbierta] = useState<string | null>(null);
  const [borrador, setBorrador] = useState<Record<string, number>>({});
  // Artículos que el repartidor SUMA a mano: estaban en el camión y en el remito del
  // cliente, pero no en lo que se cargó acá. El caso típico son las ensaladas, que se
  // olvidan de cargar y se entregan igual. Van con `id_venta` vacío, que es como el
  // servidor ya distingue "esto no estaba pedido" (ver api/reparto/confirmar).
  const [sumados, setSumados] = useState<string[]>([]);
  const [cajones, setCajones] = useState(0);
  const [dejados, setDejados] = useState(0);
  // Por que se entrego menos de lo cargado. Se pregunta solo cuando hay diferencia: si no
  // la hay, no hay nada que explicar y un campo mas es una traba.
  const [motivo, setMotivo] = useState<MotivoEntrega | ''>('');
  const [envios, setEnvios] = useState<Record<string, Envio>>({});
  const [exito, setExito] = useState<{ clave: string; cliente: string; comprobante: string; diferencias: number; rechazada?: boolean; diferido?: boolean; enCurso?: boolean; notaPendiente?: boolean; aviso?: string } | null>(null);

  const cargar = useCallback(async (atras?: boolean) => {
    setCargando(true); setError('');
    const ayer = atras === undefined ? diaAtras : atras;
    try {
      const qs = ayer ? `?fecha=${fechaDe(-1)}` : '';
      const r = await fetch(`/api/reparto/dia${qs}`, { cache: 'no-store' });
      const j = await r.json();
      if (!r.ok) throw new Error(j?.error || 'No se pudo abrir la lista.');
      setEntregas(j.entregas || []);
      setEtiquetas(j.etiquetas || {});
      setActivos(Array.isArray(j.activos) ? j.activos : []);
      setFecha(j.fecha || '');
    } catch (e: any) {
      setError(e?.message || 'No se pudo abrir la lista. Fijate que tengas señal y volvé a probar.');
    } finally {
      setCargando(false);
    }
  }, [diaAtras]);

  // ── La cola de lo que todavía no llegó a la app ────────────────────────────────────
  //
  // Se guarda primero en el celular y después se manda. Si falla, queda acá y se reintenta
  // al volver la señal y cada vez que se abre la pantalla. Nada se da por guardado hasta
  // que el servidor contesta que sí.
  const enviar = useCallback(async (clave: string, payload: any) => {
    setEnvios((p) => ({ ...p, [clave]: 'enviando' }));
    try {
      const r = await fetch('/api/reparto/confirmar', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      });
      const j = await r.json();
      // Justo se está haciendo esa factura: se vuelve a mandar solo en un rato.
      if (r.status === 409) setTimeout(() => { const p = leerCola()[clave]; if (p) enviar(clave, p); }, 90000);
      if (!r.ok) throw new Error(j?.error || 'No se pudo confirmar.');
      const cola = leerCola(); delete cola[clave]; escribirCola(cola);
      setEnvios((p) => { const n = { ...p }; delete n[clave]; return n; });
      return j;
    } catch {
      setEnvios((p) => ({ ...p, [clave]: 'sin_enviar' }));
      return null;
    }
  }, []);

  const reintentar = useCallback(async () => {
    const cola = leerCola();
    for (const [clave, payload] of Object.entries(cola)) await enviar(clave, payload);
    if (Object.keys(cola).length) cargar();
  }, [enviar, cargar]);

  useEffect(() => {
    cargar();
    const cola = leerCola();
    if (Object.keys(cola).length) {
      setEnvios(Object.fromEntries(Object.keys(cola).map((k) => [k, 'sin_enviar' as Envio])));
      reintentar();
    }
    window.addEventListener('online', reintentar);
    return () => window.removeEventListener('online', reintentar);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Las entregas agrupadas por punto. Las que no comparten punto quedan solas, en su
  // lugar de siempre: agrupar por algo que casi nadie tiene no puede reordenar la lista
  // de todos los demás.
  const paradas = useMemo(() => {
    const out: Entrega[][] = [];
    const porPunto = new Map<string, Entrega[]>();
    for (const e of entregas) {
      const p = String(e.puntoEntrega || '').trim();
      if (!p) { out.push([e]); continue; }
      const ya = porPunto.get(p);
      if (ya) { ya.push(e); continue; }
      const grupo = [e];
      porPunto.set(p, grupo);
      out.push(grupo);
    }
    return out;
  }, [entregas]);

  // El color de cada entrega. Las sucursales de un cliente se numeran por el orden en que
  // vienen —la lista llega ordenada por cliente y sucursal— así que Funes es siempre el
  // mismo tono mientras esté la misma lista de sucursales del día.
  const colores = useMemo(() => {
    const porCliente = new Map<string, string[]>();
    for (const e of entregas) {
      const lista = porCliente.get(e.cliente) || [];
      const suc = String(e.sucursal || '');
      if (!lista.includes(suc)) lista.push(suc);
      porCliente.set(e.cliente, lista);
    }
    const out = new Map<string, ColorSucursal>();
    for (const e of entregas) {
      const lista = porCliente.get(e.cliente) || [];
      // Un cliente de una sola sucursal no necesita que lo pintemos: el color está para
      // separar hermanas, y si está sola no hay de quién separarla.
      out.set(e.clave, lista.length > 1 ? colorDe(e.cliente, lista.indexOf(String(e.sucursal || ''))) : COLOR_NEUTRO);
    }
    return out;
  }, [entregas]);

  const sinEnviar = Object.values(envios).filter((e) => e === 'sin_enviar').length;
  const confirmadas = entregas.filter((e) => e.estado !== 'sin_confirmar').length;

  const abrir = (e: Entrega) => {
    setBorrador(Object.fromEntries(e.lineas.map((l) => [`${l.id_venta}||${l.key}`, l.entregado])));
    setSumados([]);
    setCajones(e.cajones_devueltos || 0);
    setDejados(e.cajones_dejados || 0);
    setMotivo(e.motivo || '');
    setAbierta(e.clave);
    setExito(null);
  };

  const confirmar = async (e: Entrega) => {
    const lineas = [
      ...e.lineas.map((l) => ({
        id_venta: l.id_venta, key: l.key,
        entregado: borrador[`${l.id_venta}||${l.key}`] ?? l.pedido,
      })),
      // Los sumados a mano van al final, con id_venta vacío y lo que se haya puesto. Los
      // que quedaron en cero no se mandan: abrir el renglón y no cargar nada es
      // arrepentirse, no entregar cero.
      ...sumados
        .map((k) => ({ id_venta: '', key: k, entregado: borrador[`||${k}`] ?? 0 }))
        .filter((l) => l.entregado > 0),
    ];
    const payload = {
      fecha: e.fecha, id_control: e.id_control, sucursal: e.sucursal,
      lineas, cajones_dejados: dejados, cajones_devueltos: cajones, motivo, nota: '',
    };
    // Primero al celular, después al servidor. Si el orden fuera al revés, una entrega
    // confirmada sin señal se perdería sin que nadie se entere.
    const cola = leerCola(); cola[e.clave] = payload; escribirCola(cola);
    setAbierta(null);
    // Solo las líneas que venían cargadas se comparan por índice contra `e.lineas`; las
    // sumadas a mano son diferencia por definición y se cuentan aparte. Cuando esto
    // recorría `lineas` entero, cada artículo agregado leía un `e.lineas[i]` que no
    // existía y rompía la pantalla justo al confirmar.
    const difs = e.lineas.filter((l, i) => lineas[i].entregado !== l.pedido).length
      + (lineas.length - e.lineas.length);
    const todoCero = lineas.every((l) => l.entregado <= 0);
    setExito({ clave: e.clave, cliente: e.cliente, comprobante: '', diferencias: difs, rechazada: todoCero });
    setEntregas((prev) => prev.map((x) => x.clave === e.clave
      ? {
          ...x, estado: 'validada', validado_por: nombre, validado_en: new Date().toISOString(),
          cajones_dejados: dejados, cajones_devueltos: cajones, motivo,
          lineas: [
            ...x.lineas.map((l, i) => ({ ...l, entregado: lineas[i].entregado })),
            ...lineas.slice(x.lineas.length).map((l) => ({ id_venta: '', key: l.key, pedido: 0, entregado: l.entregado })),
          ],
        }
      : x));
    const j = await enviar(e.clave, payload);
    if (j) setExito({
      clave: e.clave, cliente: e.cliente, comprobante: j.comprobante || '', diferencias: difs,
      rechazada: j.estado === 'rechazada', diferido: !!j.diferido, enCurso: j.estado === 'en_curso',
      notaPendiente: !!j.nota_pendiente,
      // Si la diferencia no se pudo cerrar con un comprobante hay que decirlo acá y no
      // sólo en un log: el que confirmó es el único que sabe qué pasó de verdad.
      aviso: j.estado === 'ya_facturada' ? (j.error || '') : '',
    });
  };

  const detalle = useMemo(() => entregas.find((e) => e.clave === abierta) || null, [entregas, abierta]);

  // ══ Una entrega ═══════════════════════════════════════════════════════════════════
  if (detalle) {
    const resumen = [
      ...detalle.lineas.map((l) => `${borrador[`${l.id_venta}||${l.key}`] ?? l.pedido} ${etiquetas[l.key] || l.key}`),
      // Lo agregado a mano entra en el resumen de arriba igual que lo demás: si no, el
      // repartidor confirma viendo un total que no es el que esta dejando.
      ...sumados.filter((k) => (borrador[`||${k}`] ?? 0) > 0)
        .map((k) => `${borrador[`||${k}`]} ${etiquetas[k] || k}`),
    ].join(' · ');
    return (
      <div style={{ minHeight: '100vh', background: '#f3f4f6' }}>
        <div style={{ background: '#111827', color: 'white', padding: '14px 16px' }}>
          <button type="button" onClick={() => setAbierta(null)}
            style={{ background: 'none', border: 'none', color: '#9ca3af', fontSize: '14px', padding: 0, marginBottom: '8px' }}>
            ‹ Entregas de hoy
          </button>
          <h1 style={{ margin: 0, fontSize: '20px', fontWeight: 800 }}>{detalle.cliente}</h1>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginTop: '5px' }}>
            {detalle.sucursal && (
              <span style={{
                fontSize: '13.5px', fontWeight: 800, borderRadius: '7px', padding: '3px 9px', lineHeight: 1.3,
                background: (colores.get(detalle.clave) || COLOR_NEUTRO).chipFondo,
                color: (colores.get(detalle.clave) || COLOR_NEUTRO).chipTexto,
              }}>{detalle.sucursal}</span>
            )}
            <span style={{ fontSize: '13px', color: '#9ca3af' }}>{fmtDia(detalle.fecha)}</span>
          </div>
          {(detalle.avisoEntrega || detalle.puntoEntrega) && (
            <div style={{ fontSize: '13px', color: '#93c5fd', marginTop: '5px', fontWeight: 800 }}>
              → {detalle.avisoEntrega || `Se entrega en ${detalle.puntoEntrega}`}
            </div>
          )}
        </div>

        <div style={{ padding: '14px', display: 'flex', flexDirection: 'column', gap: '9px' }}>
          <p style={{ margin: 0, fontSize: '13.5px', color: '#374151', lineHeight: 1.45 }}>
            Esto es lo que se cargó. <strong>Tocá solo lo que dejaste distinto.</strong>
          </p>

          {detalle.lineas.map((l) => {
            const k = `${l.id_venta}||${l.key}`;
            const val = borrador[k] ?? l.pedido;
            const cambiado = val !== l.pedido;
            return (
              <div key={k} style={{
                background: cambiado ? '#fffbeb' : 'white',
                border: cambiado ? '2px solid #fcd34d' : '1px solid #e5e7eb',
                borderRadius: '12px', padding: '11px 13px', display: 'flex', alignItems: 'center', gap: '10px',
              }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: '15.5px', fontWeight: 700, color: '#111827' }}>{etiquetas[l.key] || l.key}</div>
                  <div style={{ fontSize: '12px', color: cambiado ? '#b45309' : '#9ca3af', marginTop: '2px', fontWeight: cambiado ? 600 : 400 }}>
                    {cambiado ? `se habían cargado ${l.pedido}` : 'tal como se cargó'}
                  </div>
                  {/* Sacar el renglón entero de un toque: bajar 60 de a uno no se hace parado en un galpón. */}
                  {(val > 0 || l.pedido > 0) && (
                    <button type="button"
                      aria-label={val > 0 ? `Sacar ${etiquetas[l.key] || l.key}` : `Volver a poner ${etiquetas[l.key] || l.key}`}
                      onClick={() => setBorrador((b) => ({ ...b, [k]: val > 0 ? 0 : l.pedido }))}
                      style={{ ...botonSacar, color: val > 0 ? '#b91c1c' : '#1d4ed8' }}>
                      {val > 0 ? 'Sacar todo' : `Volver a ${l.pedido}`}
                    </button>
                  )}
                </div>
                <button type="button" aria-label={`Menos ${etiquetas[l.key] || l.key}`}
                  onClick={() => setBorrador((b) => ({ ...b, [k]: Math.max(0, (b[k] ?? l.pedido) - 1) }))}
                  style={botonPaso}>−</button>
                <span style={{ minWidth: '42px', textAlign: 'center', fontSize: '24px', fontWeight: 800, color: cambiado ? '#b45309' : '#111827' }}>{val}</span>
                <button type="button" aria-label={`Más ${etiquetas[l.key] || l.key}`}
                  onClick={() => setBorrador((b) => ({ ...b, [k]: (b[k] ?? l.pedido) + 1 }))}
                  style={botonPaso}>+</button>
              </div>
            );
          })}

          {/* ── Lo que entregaste y no estaba cargado ──────────────────────────────────
              El caso real: se olvidaron de cargar las ensaladas y se entregan igual. Hasta
              acá el repartidor solo podía corregir para abajo lo que ya figuraba, así que
              esa mercadería salía del galpón y no quedaba en ningún lado.
              (Marcos, 12-dic-2026: "si se olvidaron de cargar ensaladas y se están
              entregando".)

              El servidor ya sabía recibirlo —una línea con `id_venta` vacío es "esto no
              estaba pedido", y con eso emite la factura por la diferencia—; lo que faltaba
              era la forma de decirlo desde el celular.

              Va DESPUÉS de las cantidades y ANTES de los cajones, y arranca cerrado: el
              99% de las veces no hay nada que agregar, y un desplegable abierto en una
              pantalla que se usa de pie es un renglón más para pasar de largo. */}
          {(() => {
            const yaEstan = new Set(detalle.lineas.map((l) => l.key));
            const disponibles = activos
              .filter((k) => !yaEstan.has(k) && !sumados.includes(k))
              .sort((a, b) => (etiquetas[a] || a).localeCompare(etiquetas[b] || b, 'es'));
            return (
              <>
                {sumados.map((k) => {
                  const bk = `||${k}`;
                  const val = borrador[bk] ?? 0;
                  return (
                    <div key={bk} style={{
                      background: '#eff6ff', border: '2px solid #93c5fd',
                      borderRadius: '12px', padding: '11px 13px', display: 'flex', alignItems: 'center', gap: '10px',
                    }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontSize: '15.5px', fontWeight: 700, color: '#111827' }}>{etiquetas[k] || k}</div>
                        <div style={{ fontSize: '12px', color: '#1d4ed8', marginTop: '2px', fontWeight: 600 }}>
                          no estaba cargado · lo sumás vos
                        </div>
                        <button type="button" aria-label={`Sacar ${etiquetas[k] || k}`}
                          onClick={() => setSumados((xs) => xs.filter((x) => x !== k))}
                          style={{ ...botonSacar, color: '#b91c1c' }}>Sacar todo</button>
                      </div>
                      <button type="button" aria-label={`Menos ${etiquetas[k] || k}`}
                        onClick={() => {
                          // En cero se saca el renglón entero: dejarlo en cero y mandarlo
                          // sería decir "de esto entregué nada", que no es lo mismo que
                          // "me equivoqué al agregarlo".
                          if (val <= 1) { setSumados((xs) => xs.filter((x) => x !== k)); return; }
                          setBorrador((b) => ({ ...b, [bk]: val - 1 }));
                        }}
                        style={botonPaso}>−</button>
                      <span style={{ minWidth: '42px', textAlign: 'center', fontSize: '24px', fontWeight: 800, color: '#1d4ed8' }}>{val}</span>
                      <button type="button" aria-label={`Más ${etiquetas[k] || k}`}
                        onClick={() => setBorrador((b) => ({ ...b, [bk]: (b[bk] ?? 0) + 1 }))}
                        style={botonPaso}>+</button>
                    </div>
                  );
                })}

                {disponibles.length > 0 && (
                  <details style={{ background: 'white', border: '1px dashed #cbd5e1', borderRadius: '12px', padding: '10px 13px' }}>
                    <summary style={{ fontSize: '14.5px', fontWeight: 700, color: '#1d4ed8', cursor: 'pointer', listStyle: 'none' }}>
                      + Entregué algo que no está en la lista
                    </summary>
                    <p style={{ margin: '8px 0 10px', fontSize: '12px', color: '#6b7280', lineHeight: 1.45 }}>
                      Tocá el artículo y poné cuánto dejaste. Se factura aparte.
                    </p>
                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                      {disponibles.map((k) => (
                        <button key={k} type="button"
                          onClick={() => { setSumados((xs) => [...xs, k]); setBorrador((b) => ({ ...b, [`||${k}`]: 1 })); }}
                          style={{
                            fontSize: '14px', fontWeight: 700, padding: '10px 14px', background: '#eff6ff',
                            color: '#1d4ed8', border: '1px solid #93c5fd', borderRadius: '10px', cursor: 'pointer',
                          }}>
                          {etiquetas[k] || k}
                        </button>
                      ))}
                    </div>
                  </details>
                )}
              </>
            );
          })()}

          {/* Los dos lados del movimiento de cajones. Antes solo se preguntaba lo que volvía,
              así que el saldo del cliente solo podía bajar: los que se le dejaban se cargaban
              después a mano desde Cajones, o no se cargaban nunca. */}
          <div style={{ background: 'white', border: '1px solid #e5e7eb', borderRadius: '12px', padding: '11px 13px', display: 'flex', alignItems: 'center', gap: '10px' }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: '15.5px', fontWeight: 700, color: '#111827' }}>Cajones que les dejé</div>
              <div style={{ fontSize: '12px', color: '#9ca3af', marginTop: '2px' }}>los que quedaron con la mercadería</div>
            </div>
            <button type="button" aria-label="Menos cajones dejados" onClick={() => setDejados((c) => Math.max(0, c - 1))} style={botonPaso}>−</button>
            <span style={{ minWidth: '42px', textAlign: 'center', fontSize: '24px', fontWeight: 800, color: '#111827' }}>{dejados}</span>
            <button type="button" aria-label="Más cajones dejados" onClick={() => setDejados((c) => c + 1)} style={botonPaso}>+</button>
          </div>

          <div style={{ background: 'white', border: '1px solid #e5e7eb', borderRadius: '12px', padding: '11px 13px', display: 'flex', alignItems: 'center', gap: '10px' }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: '15.5px', fontWeight: 700, color: '#111827' }}>Cajones que me devolvieron</div>
              <div style={{ fontSize: '12px', color: detalle.cajonesAfuera > 0 ? '#92400e' : '#9ca3af', marginTop: '2px', fontWeight: detalle.cajonesAfuera > 0 ? 700 : 400 }}>
                {detalle.cajonesAfuera > 0 ? `pedile ${detalle.cajonesAfuera}: es lo que tienen afuera` : 'no figuran con cajones afuera'}
              </div>
            </div>
            <button type="button" aria-label="Menos cajones devueltos" onClick={() => setCajones((c) => Math.max(0, c - 1))} style={botonPaso}>−</button>
            <span style={{ minWidth: '42px', textAlign: 'center', fontSize: '24px', fontWeight: 800, color: '#111827' }}>{cajones}</span>
            <button type="button" aria-label="Más cajones devueltos" onClick={() => setCajones((c) => c + 1)} style={botonPaso}>+</button>
          </div>

          {/* El atajo del caso normal: devolvieron todos los que tenían. Es un botón y no
              un valor puesto de entrada —el campo arranca en cero a propósito— porque
              dejarlo cargado haría que "no toqué nada" signifique "devolvieron todo", y
              eso es justo lo que no se puede dar por sentado. */}
          {detalle.cajonesAfuera > 0 && cajones !== detalle.cajonesAfuera && (
            <button type="button" onClick={() => setCajones(detalle.cajonesAfuera)}
              style={{ background: 'white', border: '1px solid #e5e7eb', color: '#374151', borderRadius: '12px', padding: '12px', fontSize: '14.5px', fontWeight: 700 }}>
              Me devolvieron los {detalle.cajonesAfuera}
            </button>
          )}

          {/* ── Por qué se entregó menos ──────────────────────────────────────────────
              Aparece solo cuando hay diferencia: si está todo tal cual no hay nada que
              explicar, y un campo más es una traba en una pantalla que se usa de pie.
              Una entrega en cero sin motivo no sirve para nada después: no se sabe si el
              cliente rechazó la mercadería, si no había, o si fue un error de carga. */}
          {(() => {
            const falta = detalle.lineas.some((l) => (borrador[`${l.id_venta}||${l.key}`] ?? l.pedido) < l.pedido);
            const todoCero = detalle.lineas.every((l) => (borrador[`${l.id_venta}||${l.key}`] ?? l.pedido) <= 0);
            return (
              <>
                {!todoCero && (
                  <button type="button"
                    onClick={() => {
                      setBorrador(Object.fromEntries(detalle.lineas.map((l) => [`${l.id_venta}||${l.key}`, 0])));
                    }}
                    style={{ background: 'white', border: '2px solid #fca5a5', color: '#b91c1c', borderRadius: '12px', padding: '13px', fontSize: '15px', fontWeight: 800 }}>
                    No recibieron nada — rechazaron el pedido
                  </button>
                )}
                {falta && (
                  <div style={{ background: 'white', border: '1px solid #e5e7eb', borderRadius: '12px', padding: '11px 13px' }}>
                    <div style={{ fontSize: '15.5px', fontWeight: 700, color: '#111827', marginBottom: '2px' }}>
                      {todoCero ? '¿Por qué no recibieron nada?' : '¿Por qué se entregó menos?'}
                    </div>
                    <div style={{ fontSize: '12px', color: '#9ca3af', marginBottom: '9px' }}>Tocá el motivo</div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '7px' }}>
                      {MOTIVOS_ENTREGA.map((m) => (
                        <button key={m.key} type="button" onClick={() => setMotivo(motivo === m.key ? '' : m.key)}
                          style={{
                            textAlign: 'left', padding: '12px 14px', borderRadius: '10px', fontSize: '15px', fontWeight: 700,
                            border: motivo === m.key ? '2px solid #b45309' : '1px solid #e5e7eb',
                            background: motivo === m.key ? '#fffbeb' : 'white',
                            color: motivo === m.key ? '#92400e' : '#374151',
                          }}>
                          {motivo === m.key ? '✓ ' : ''}{m.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {todoCero && (
                  <div style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: '12px', padding: '11px 13px', fontSize: '12.5px', color: '#7f1d1d', lineHeight: 1.5 }}>
                    Queda anotado que no se entregó nada y no se le hace factura. Administración lo va a ver.
                  </div>
                )}
              </>
            );
          })()}

          {detalle.yaFacturada && (
            <div style={{ background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '12px', padding: '11px 13px', fontSize: '12.5px', color: '#1e3a8a', lineHeight: 1.5 }}>
              A este cliente ya se le hizo la factura {detalle.comprobante}. Corregí igual lo que dejaste:
              la factura no se toca, y la diferencia le queda a administración para aprobar.
            </div>
          )}
        </div>

        <div style={{ padding: '12px 14px 24px' }}>
          <button type="button" onClick={() => confirmar(detalle)}
            style={{ width: '100%', background: '#166534', color: 'white', border: 'none', fontSize: '16.5px', fontWeight: 800, padding: '16px', borderRadius: '12px' }}>
            Confirmar la entrega
          </button>
          <p style={{ margin: '9px 0 0', fontSize: '12px', color: '#6b7280', textAlign: 'center', lineHeight: 1.45 }}>
            Se va a facturar <strong style={{ color: '#374151' }}>{resumen}</strong>
          </p>
        </div>
      </div>
    );
  }

  // ══ La lista del día ══════════════════════════════════════════════════════════════
  return (
    <div style={{ minHeight: '100vh', background: '#f3f4f6' }}>
      <div style={{ background: '#111827', color: 'white', padding: '18px 18px 16px' }}>
        <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '12px' }}>
          <h1 style={{ margin: 0, fontSize: '21px', fontWeight: 800 }}>
            {diaAtras ? 'Entregas de ayer' : 'Entregas de hoy'}
          </h1>
          <span style={{ fontSize: '13px', color: '#d1d5db' }}>{fmtDia(fecha)}</span>
        </div>

        {/* Dos botones y no un calendario: en el celular, un calendario abierto termina en
            alguien editando una entrega de la semana pasada sin darse cuenta. */}
        <div style={{ display: 'flex', gap: '7px', marginTop: '11px' }}>
          {[{ k: false, t: 'Hoy' }, { k: true, t: 'Ayer' }].map(({ k, t }) => (
            <button key={t} type="button"
              onClick={() => { if (k === diaAtras) return; setDiaAtras(k); setAbierta(null); setExito(null); cargar(k); }}
              style={{
                flex: 1, border: 'none', borderRadius: '9px', padding: '9px',
                fontSize: '13.5px', fontWeight: 800,
                background: k === diaAtras ? '#22c55e' : '#374151',
                color: k === diaAtras ? '#06250f' : '#d1d5db',
              }}>
              {t}
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginTop: '10px' }}>
          <div style={{ flex: 1, height: '8px', borderRadius: '99px', background: '#374151', overflow: 'hidden' }}>
            <div style={{ width: `${entregas.length ? Math.round((confirmadas / entregas.length) * 100) : 0}%`, height: '8px', background: '#22c55e' }} />
          </div>
          <span style={{ fontSize: '13px', color: '#e5e7eb', whiteSpace: 'nowrap' }}>{confirmadas} de {entregas.length}</span>
        </div>
        <p style={{ margin: '10px 0 0', fontSize: '12.5px', color: '#9ca3af', lineHeight: 1.45 }}>
          {diaAtras
            ? 'Entregas de ayer. Tocá una para arreglar lo que dejaste: si ya estaba facturada, administración revisa la diferencia.'
            : `Hola ${nombre}. Confirmá lo que dejaste en cada cliente: eso es lo que se le factura.`}
        </p>
      </div>

      {sinEnviar > 0 && (
        <div style={{ background: '#fffbeb', borderBottom: '1px solid #fcd34d', padding: '11px 16px', display: 'flex', alignItems: 'center', gap: '10px' }}>
          <div style={{ flex: 1, fontSize: '13px', color: '#92400e', lineHeight: 1.4 }}>
            <strong>{sinEnviar} {sinEnviar === 1 ? 'entrega guardada' : 'entregas guardadas'} en el celular</strong> — todavía no {sinEnviar === 1 ? 'llegó' : 'llegaron'} a la app.
          </div>
          <button type="button" onClick={reintentar}
            style={{ background: 'white', border: '1px solid #fcd34d', color: '#92400e', fontWeight: 700, fontSize: '13px', padding: '9px 13px', borderRadius: '8px' }}>
            Probar de nuevo
          </button>
        </div>
      )}

      {exito && (
        <div style={{ background: '#f0fdf4', borderBottom: '1px solid #bbf7d0', padding: '12px 16px' }}>
          <div style={{ fontSize: '14px', fontWeight: 800, color: '#166534' }}>✓ {exito.cliente} {exito.rechazada ? 'anotada' : 'confirmada'}</div>
          <div style={{ fontSize: '12.5px', color: '#15803d', marginTop: '3px', lineHeight: 1.45 }}>
            {envios[exito.clave] === 'sin_enviar'
              ? 'Guardada en el celular — todavía no llegó a la app.'
              : exito.rechazada
                ? 'No se entregó nada y no se hizo factura.'
                : exito.notaPendiente
                  ? 'Ya estaba facturada. Quedó anotada la diferencia y administración la revisa. Está todo bien.'
                  : exito.comprobante
                  ? `Ya tiene la factura ${exito.comprobante}.`
                  : exito.diferido
                    ? 'A este cliente la factura le sale sola. Está todo bien.'
                    : exito.enCurso
                      ? 'La factura ya se está haciendo junto con la otra sucursal. Está todo bien.'
                    : 'Administración la revisa y hace la factura.'}
            {exito.diferencias > 0 && !exito.notaPendiente ? ' Avisamos de la diferencia.' : ''}
          </div>
          {exito.aviso && (
            <div style={{ marginTop: '8px', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '9px', padding: '10px 12px', fontSize: '12.5px', color: '#92400e', lineHeight: 1.5 }}>
              {exito.aviso}
            </div>
          )}
          {/* El error que esto evita: bajar la mercaderia de una de las dos razones
              sociales de Heroica y seguir viaje, porque la otra figura como un cliente
              distinto mas abajo en la lista. */}
          {(() => {
            const yo = entregas.find((x) => x.clave === exito.clave);
            const p = String(yo?.puntoEntrega || '').trim();
            if (!p) return null;
            const faltan = entregas.filter((x) => x.puntoEntrega === p && x.clave !== exito.clave && x.estado === 'sin_confirmar');
            if (!faltan.length) return null;
            return (
              <div style={{ marginTop: '8px', background: '#eff6ff', border: '2px solid #1d4ed8', borderRadius: '10px', padding: '11px 13px' }}>
                <div style={{ fontSize: '14px', fontWeight: 800, color: '#1e3a8a' }}>
                  En {p} falta {faltan.length === 1 ? 'una entrega mas' : `${faltan.length} entregas mas`}
                </div>
                <div style={{ fontSize: '12.5px', color: '#1d4ed8', marginTop: '2px' }}>
                  {faltan.map((x) => x.cliente).join(' · ')} — es el mismo lugar. No te vayas sin confirmarla.
                </div>
                <button type="button" onClick={() => abrir(faltan[0])}
                  style={{ marginTop: '9px', width: '100%', background: '#1d4ed8', color: 'white', border: 'none', borderRadius: '8px', padding: '12px', fontSize: '15px', fontWeight: 800 }}>
                  Confirmar {faltan[0].cliente}
                </button>
              </div>
            );
          })()}
        </div>
      )}

      <div style={{ padding: '14px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
        {cargando && <p style={{ margin: 0, fontSize: '13.5px', color: '#6b7280' }}>Buscando las entregas del día…</p>}

        {!cargando && error && (
          <div style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: '12px', padding: '13px 15px' }}>
            <div style={{ fontSize: '14px', fontWeight: 700, color: '#b91c1c', marginBottom: '4px' }}>No se pudo abrir la lista</div>
            <div style={{ fontSize: '13px', color: '#7f1d1d', lineHeight: 1.5, marginBottom: '10px' }}>{error}</div>
            <button type="button" onClick={() => cargar()} style={{ background: 'white', border: '1px solid #fecaca', color: '#b91c1c', fontWeight: 700, fontSize: '13.5px', padding: '10px 14px', borderRadius: '8px' }}>
              Probar de nuevo
            </button>
          </div>
        )}

        {!cargando && !error && entregas.length === 0 && (
          <p style={{ margin: 0, fontSize: '13.5px', color: '#6b7280', lineHeight: 1.5 }}>
            {diaAtras ? 'No hay entregas cargadas para ayer.' : 'Todavía no hay entregas cargadas para hoy. Volvé a entrar más tarde.'}
          </p>
        )}

        {/* ── Las paradas, no los clientes ───────────────────────────────────────
            Heroica son dos razones sociales que se facturan por separado y se entregan en
            un solo lugar. Para el que maneja eso es UNA parada: verlas como dos clientes
            sueltos, a veces ni siquiera seguidos en la lista, es una invitación a bajar la
            mercadería de uno y seguir viaje.
            Las facturas siguen siendo dos —eso no se toca— pero se confirman juntas. */}
        {paradas.map((grupo) => {
          const p = grupo[0].puntoEntrega;
          const varias = grupo.length > 1;
          const faltan = grupo.filter((e) => e.estado === 'sin_confirmar').length;
          return (
          <div key={p || grupo[0].clave} style={varias ? {
            border: '2px solid #1d4ed8', borderRadius: '14px', padding: '10px', background: '#eff6ff',
            display: 'flex', flexDirection: 'column', gap: '9px',
          } : undefined}>
          {varias && (
            <div style={{ padding: '2px 4px 0' }}>
              <div style={{ fontSize: '15px', fontWeight: 800, color: '#1e3a8a' }}>{p}</div>
              <div style={{ fontSize: '12.5px', color: '#1d4ed8', marginTop: '2px' }}>
                Un solo lugar, {grupo.length} entregas — bajalas todas acá y confirmá las {grupo.length}
                {faltan === 0 ? ' · ✓ listas' : faltan < grupo.length ? ` · falta ${faltan}` : ''}
              </div>
            </div>
          )}
          {grupo.map((e) => {
          const confirmada = e.estado !== 'sin_confirmar';
          const cambios = e.lineas.filter((l) => l.entregado !== l.pedido).length;
          const enCola = envios[e.clave];
          const col = colores.get(e.clave) || COLOR_NEUTRO;
          return (
            <button key={e.clave} type="button" onClick={() => abrir(e)} style={{
              textAlign: 'left', background: 'white', borderRadius: '12px', padding: '13px 15px 13px 12px', width: '100%',
              border: confirmada ? '1px solid #e5e7eb' : '2px solid #166534',
              // La barra del costado es del color de la sucursal. Es lo que se ve sin leer,
              // bajando del camión: ocho tarjetas iguales dejan de ser ocho tarjetas iguales.
              borderLeft: `8px solid ${col.barra}`,
              opacity: confirmada ? 0.8 : 1,
            }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', marginBottom: '5px' }}>
                <span style={{ fontSize: '16px', fontWeight: 800, color: '#111827' }}>{e.cliente}</span>
                <span style={{ fontSize: '12px', fontWeight: 700, whiteSpace: 'nowrap', color: enCola === 'sin_enviar' ? '#92400e' : confirmada ? (cambios ? '#b45309' : '#166534') : '#166534' }}>
                  {enCola === 'enviando' ? 'Guardando…'
                    : enCola === 'sin_enviar' ? '⏱ en el celular'
                    : confirmada ? (cambios ? '✓ con cambios' : '✓ tal cual')
                    : 'Confirmar'}
                </span>
              </div>
              {/* La sucursal, con cartel y no en gris chico: en Mamina es el único dato que
                  distingue una tarjeta de la de al lado, así que no puede ser el más
                  chico de los tres. */}
              {e.sucursal && (
                <div style={{ display: 'flex', alignItems: 'center', gap: '7px', flexWrap: 'wrap', marginBottom: '7px' }}>
                  <span style={{
                    fontSize: '13.5px', fontWeight: 800, color: col.chipTexto, background: col.chipFondo,
                    border: `1px solid ${col.chipBorde}`, borderRadius: '7px', padding: '3px 9px', lineHeight: 1.3,
                  }}>{e.sucursal}</span>
                  {confirmada && e.validado_en && <span style={{ fontSize: '12px', color: '#9ca3af' }}>{hora(e.validado_en)}</span>}
                </div>
              )}
              {/* Lo de una sucursal que se baja en otra. Va en la tarjeta y no solo adentro:
                  si se entera recién cuando la abre, ya manejó hasta la dirección que no era. */}
              {e.avisoEntrega && (
                <div style={{ fontSize: '12.5px', fontWeight: 800, color: '#1d4ed8', background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '7px', padding: '5px 8px', marginBottom: '7px' }}>
                  → {e.avisoEntrega}
                </div>
              )}
              <div style={{ fontSize: '13.5px', color: '#374151', lineHeight: 1.5 }}>
                {e.lineas.map((l) => `${l.entregado} ${etiquetas[l.key] || l.key}`).join(' · ')}
              </div>
              {/* ── Los cajones, en la tarjeta ──────────────────────────────────────
                  Pedido de Marcos (9-dic-2026). Antes esto solo estaba adentro, y adentro
                  se entra cuando ya se bajó la mercadería y se está por confirmar: el
                  momento de acordarse de pedir los cajones es ANTES de tocar el timbre, no
                  después. Por eso va en la lista y no en el detalle.
                  El número son los que ese cliente tiene afuera según Cajones: es un
                  recordatorio para pedirlos, no una cuenta cerrada. Lo que vale es lo que
                  el repartidor anota adentro. */}
              {!confirmada && e.cajonesAfuera > 0 && (
                <div style={{
                  marginTop: '8px', display: 'inline-block', fontSize: '13px', fontWeight: 800, color: '#92400e',
                  background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '8px', padding: '5px 10px',
                }}>
                  Pedile {e.cajonesAfuera} {e.cajonesAfuera === 1 ? 'cajón' : 'cajones'}
                </div>
              )}
              {confirmada && (e.cajones_dejados > 0 || e.cajones_devueltos > 0) && (
                <div style={{ marginTop: '7px', fontSize: '12.5px', color: '#6b7280' }}>
                  Cajones: dejaste {e.cajones_dejados} · te devolvieron {e.cajones_devueltos}
                </div>
              )}
              {confirmada && e.cajones_dejados === 0 && e.cajones_devueltos === 0 && (
                <div style={{ marginTop: '7px', fontSize: '12.5px', color: '#9ca3af' }}>
                  Cajones: no anotaste ninguno
                </div>
              )}
            </button>
          );
          })}
          </div>
          );
        })}

        {esAdmin && !cargando && (
          <p style={{ margin: '6px 0 0', fontSize: '11.5px', color: '#9ca3af', lineHeight: 1.5 }}>
            Estás viendo esto como administrador. Lo que confirmes acá vale igual que si lo hiciera el reparto.
          </p>
        )}
      </div>
    </div>
  );
}

const botonPaso: React.CSSProperties = {
  width: '46px', height: '46px', borderRadius: '10px', border: '1px solid #d1d5db',
  background: 'white', fontSize: '22px', color: '#374151', lineHeight: 1, flexShrink: 0,
};

const botonSacar: React.CSSProperties = {
  background: 'none', border: 'none', padding: '9px 14px 9px 0', marginBottom: '-6px',
  fontSize: '13.5px', fontWeight: 700, textDecoration: 'underline',
};
