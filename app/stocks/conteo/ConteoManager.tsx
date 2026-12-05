'use client';
import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';

export interface ItemConteo {
  id_articulo: string;
  articulo: string;
  categoria: string;
  unidad: string;
  yaContado: boolean;
  contado: number | null;
  habia: number;       // stock inicial del mes
  compro: number;      // compras cargadas del mes
  cerroMesAnterior: number | null;
}

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const fmt = (n: number) => n.toLocaleString('es-AR', { maximumFractionDigits: 3 });

export default function ConteoManager({
  items, anio, mes, nombre, esAdmin,
}: { items: ItemConteo[]; anio: number; mes: number; nombre: string; esAdmin: boolean }) {
  const router = useRouter();

  // Lo contado en esta sesión vive acá y no se recarga la página en cada artículo: en el
  // galpón la señal es mala, y un router.refresh() por bolsa contada dejaría la pantalla
  // esperando. Se refresca una sola vez al terminar.
  const [hechos, setHechos] = useState<Record<string, number>>(
    Object.fromEntries(items.filter((i) => i.yaContado).map((i) => [i.id_articulo, i.contado as number])),
  );
  const [i, setI] = useState(() => {
    const prim = items.findIndex((x) => !x.yaContado);
    return prim === -1 ? 0 : prim;
  });
  const [valor, setValor] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [verLista, setVerLista] = useState(false);

  const total = items.length;
  const listos = Object.keys(hechos).length;
  const it = items[i];

  const faltan = useMemo(() => items.filter((x) => hechos[x.id_articulo] === undefined), [items, hechos]);

  function irA(idx: number) {
    setI(Math.max(0, Math.min(total - 1, idx)));
    setValor('');
    setErr(null);
    setVerLista(false);
  }

  function siguienteSinContar(desde: number) {
    for (let k = desde; k < total; k++) if (hechos[items[k].id_articulo] === undefined) return k;
    for (let k = 0; k < desde; k++) if (hechos[items[k].id_articulo] === undefined) return k;
    return -1;
  }

  async function guardar() {
    const crudo = valor.trim().replace(',', '.');
    if (crudo === '') { setErr('Escribí cuánto hay. Si no quedó nada, es 0.'); return; }
    const n = Number(crudo);
    if (isNaN(n) || n < 0) { setErr('Eso no es un número.'); return; }
    setGuardando(true); setErr(null);
    try {
      const res = await fetch('/api/stocks/conteo', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id_articulo: it.id_articulo, anio, mes, cantidad: crudo }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j?.error || 'No se pudo guardar.');
      const nuevos = { ...hechos, [it.id_articulo]: n };
      setHechos(nuevos);
      setValor('');
      // Al siguiente sin contar, no al siguiente de la lista: si se está retomando un
      // conteo a medias, saltar los que ya están es lo que uno espera.
      let prox = -1;
      for (let k = i + 1; k < total; k++) if (nuevos[items[k].id_articulo] === undefined) { prox = k; break; }
      if (prox === -1) for (let k = 0; k < i; k++) if (nuevos[items[k].id_articulo] === undefined) { prox = k; break; }
      if (prox === -1) { setVerLista(true); router.refresh(); } else setI(prox);
    } catch (e: any) { setErr(e?.message || 'No se pudo guardar.'); }
    finally { setGuardando(false); }
  }

  const titulo = `Stock de ${MESES[mes - 1]} ${anio}`;

  if (!total) {
    return (
      <Marco titulo={titulo} nombre={nombre} esAdmin={esAdmin}>
        <p style={{ fontSize: '14px', color: '#6b7280' }}>No hay artículos activos para contar.</p>
      </Marco>
    );
  }

  // ── La lista: para repasar, corregir y ver qué falta ──────────────────────────────
  if (verLista) {
    return (
      <Marco titulo={titulo} nombre={nombre} esAdmin={esAdmin}>
        <p style={{ margin: '0 0 14px', fontSize: '14px', color: listos === total ? '#166534' : '#b45309', fontWeight: 600 }}>
          {listos === total
            ? `✓ Están los ${total}. El recuento del mes quedó cargado.`
            : `${listos} de ${total} contados. Faltan ${total - listos}.`}
        </p>

        {faltan.length > 0 && (
          <button type="button" onClick={() => irA(siguienteSinContar(0))}
            style={botonVerde}>
            Seguir con los que faltan
          </button>
        )}

        <div style={{ margin: '18px 0 40px' }}>
          {items.map((x, idx) => {
            const v = hechos[x.id_articulo];
            const hecho = v !== undefined;
            return (
              <button key={x.id_articulo} type="button" onClick={() => irA(idx)}
                style={{
                  display: 'flex', width: '100%', alignItems: 'center', gap: '10px',
                  padding: '11px 12px', marginBottom: '6px', textAlign: 'left',
                  background: hecho ? '#f0fdf4' : '#fff',
                  border: `1px solid ${hecho ? '#bbf7d0' : '#fde68a'}`,
                  borderRadius: '8px', cursor: 'pointer', fontFamily: 'inherit',
                }}>
                <span style={{ fontSize: '15px' }}>{hecho ? '✓' : '○'}</span>
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ display: 'block', fontSize: '14px', fontWeight: 600, color: '#111827' }}>{x.articulo}</span>
                  <span style={{ display: 'block', fontSize: '11px', color: '#9ca3af' }}>{x.categoria}</span>
                </span>
                <span style={{ fontSize: '15px', fontWeight: 700, color: hecho ? '#166534' : '#b45309', whiteSpace: 'nowrap' }}>
                  {hecho ? `${fmt(v)} ${x.unidad}` : 'falta'}
                </span>
              </button>
            );
          })}
        </div>
      </Marco>
    );
  }

  // ── Un artículo por pantalla ──────────────────────────────────────────────────────
  const deberia = it.habia + it.compro;
  const yaEstaba = hechos[it.id_articulo];

  return (
    <Marco titulo={titulo} nombre={nombre} esAdmin={esAdmin}>
      {/* Avance: en un conteo de cuarenta artículos, saber cuántos quedan es lo que
          decide si uno lo termina de una o lo deja a medias. */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '16px' }}>
        <div style={{ flex: 1, height: '6px', background: '#e5e7eb', borderRadius: '99px', overflow: 'hidden' }}>
          <div style={{ width: `${Math.round((listos / total) * 100)}%`, height: '100%', background: '#059669' }} />
        </div>
        <button type="button" onClick={() => setVerLista(true)}
          style={{ fontSize: '12px', color: '#166534', background: 'none', border: 'none', fontWeight: 600, cursor: 'pointer', padding: '2px 0' }}>
          {listos}/{total} · ver lista
        </button>
      </div>

      <p style={{ margin: '0 0 2px', fontSize: '11px', color: '#9ca3af', textTransform: 'uppercase', letterSpacing: '0.5px', fontWeight: 700 }}>
        {it.categoria}
      </p>
      <h2 style={{ margin: '0 0 3px', fontSize: '24px', lineHeight: 1.2, color: '#111827' }}>{it.articulo}</h2>
      <p style={{ margin: '0 0 18px', fontSize: '13px', color: '#6b7280' }}>
        ¿Cuánto hay? En {it.unidad || 'unidades'}.
      </p>

      <input
        type="text" inputMode="decimal" autoFocus
        value={valor}
        onChange={(e) => setValor(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') guardar(); }}
        disabled={guardando}
        placeholder={yaEstaba !== undefined ? fmt(yaEstaba) : '0'}
        style={{
          width: '100%', fontSize: '40px', fontWeight: 700, textAlign: 'center',
          padding: '14px 10px', border: '2px solid #d1d5db', borderRadius: '12px',
          fontFamily: 'inherit', color: '#111827', boxSizing: 'border-box',
        }}
      />

      {/* Las referencias van DEBAJO del número y en chico, a propósito: si el "debería
          haber" se lee antes de contar, se termina anotando la cuenta en vez del estante. */}
      <div style={{ margin: '12px 0 0', fontSize: '12px', color: '#6b7280', lineHeight: 1.7 }}>
        {yaEstaba !== undefined && (
          <p style={{ margin: 0, color: '#166534', fontWeight: 600 }}>
            Ya habías contado {fmt(yaEstaba)} {it.unidad}. Si escribís otro número, se reemplaza.
          </p>
        )}
        {it.cerroMesAnterior !== null && (
          <p style={{ margin: 0 }}>El mes pasado cerró con {fmt(it.cerroMesAnterior)} {it.unidad}.</p>
        )}
        {deberia > 0 && (
          <p style={{ margin: 0 }}>
            Sin contar el uso: había {fmt(it.habia)}{it.compro > 0 ? ` y se compraron ${fmt(it.compro)}` : ''} {it.unidad}.
          </p>
        )}
      </div>

      {err && <p style={{ margin: '12px 0 0', fontSize: '13px', color: '#dc2626', fontWeight: 600 }}>{err}</p>}

      <button type="button" onClick={guardar} disabled={guardando}
        style={{ ...botonVerde, marginTop: '18px', opacity: guardando ? 0.6 : 1 }}>
        {guardando ? 'Guardando…' : 'Guardar y seguir'}
      </button>

      <div style={{ display: 'flex', gap: '8px', marginTop: '10px', marginBottom: '40px' }}>
        <button type="button" onClick={() => irA(i - 1)} disabled={i === 0 || guardando} style={botonGris}>
          ← Anterior
        </button>
        <button type="button" onClick={() => irA(i + 1)} disabled={i >= total - 1 || guardando} style={botonGris}>
          Saltear →
        </button>
      </div>
    </Marco>
  );
}

const botonVerde: React.CSSProperties = {
  width: '100%', fontSize: '16px', fontWeight: 700, padding: '15px', borderRadius: '10px',
  border: 'none', background: '#166534', color: 'white', cursor: 'pointer', fontFamily: 'inherit',
};
const botonGris: React.CSSProperties = {
  flex: 1, fontSize: '13px', fontWeight: 600, padding: '11px', borderRadius: '8px',
  border: '1px solid #e5e7eb', background: '#fff', color: '#374151', cursor: 'pointer', fontFamily: 'inherit',
};

// Sin el menú de la app, como /reparto: se abre del celular para hacer una cosa, y ocho
// links que no hacen falta sólo tapan pantalla. El link a Stocks queda al pie para el que
// entró desde la compu.
function Marco({ titulo, nombre, esAdmin, children }: { titulo: string; nombre: string; esAdmin: boolean; children: React.ReactNode }) {
  return (
    <div style={{ fontFamily: 'system-ui, -apple-system, sans-serif', background: '#fff', minHeight: '100vh' }}>
      <div style={{ maxWidth: '520px', margin: '0 auto', padding: '18px 16px 0' }}>
        <p style={{ margin: '0 0 1px', fontSize: '11px', color: '#9ca3af', textTransform: 'uppercase', letterSpacing: '0.6px', fontWeight: 700 }}>
          Conteo de insumos
        </p>
        <h1 style={{ margin: '0 0 2px', fontSize: '17px', color: '#111827' }}>{titulo}</h1>
        <p style={{ margin: '0 0 16px', fontSize: '11.5px', color: '#9ca3af' }}>
          {nombre}
          {esAdmin && <> · <a href="/stocks" style={{ color: '#166534' }}>ir a la planilla</a></>}
        </p>
        {children}
      </div>
    </div>
  );
}
