'use client';
import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { parsearResumen, type LineaResumen } from '@/lib/parseResumen';
import { CATEGORIAS_GASTO, MEDIOS_PAGO } from '@/lib/types';

// ── Pegar un resumen y cargar todos los gastos juntos ───────────────────────────────────────────────────
//
// Sirve para la tarjeta Y para el banco: treinta movimientos con el mismo medio de pago,
// cada uno con su categoría. Cargarlos de a uno son treinta formularios por mes; la carga rápida por grilla
// tampoco sirve, porque agrupa por categoría y acá hace falta el detalle de cada consumo.
//
// El parser saca lo que puede y deja el resto para corregir a mano. Lo que no hace es
// adivinar de más, y por eso vienen DESTILDADAS dos clases de línea:
//
// · las que parecen un TOTAL — cargarlas duplicaría todo el resumen;
// · las que parecen un INGRESO — en un extracto bancario la mitad de los renglones son
//   cobranzas, y cargarlas como gastos duplicaría el mes al revés.
//
// En los dos casos la línea se muestra igual, con su motivo al lado: esconderla sería
// decidir por el otro, y a veces una de esas sí es un gasto.

const fmt$ = (n: number) => '$' + Math.round(n).toLocaleString('es-AR');

export interface CategoriaPrevia { descripcion: string; categoria: string }
// Lo ya cargado, para avisar si una línea del pegado ya existe.
export interface GastoYaCargado { fecha: string; descripcion: string; monto: number }

export default function ResumenTarjeta({ categoriasPrevias = [], yaCargados = [] }: {
  categoriasPrevias?: CategoriaPrevia[];
  yaCargados?: GastoYaCargado[];
}) {
  const router = useRouter();
  const [abierto, setAbierto] = useState(false);
  const [texto, setTexto] = useState('');
  const [medio, setMedio] = useState<string>('VISA');
  const [fechaDefecto, setFechaDefecto] = useState(() => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }));
  // ── Una fecha para toda la tanda ───────────────────────────────────────────────────
  //
  // Es lo normal en un resumen de tarjeta: los consumos son de meses distintos —"13 Mayo",
  // "14 Octubre"— pero lo que se está cargando es UN resumen, de una fecha. Respetando la
  // fecha de cada consumo, una sola tanda desparrama gastos por todo el año y el resultado
  // de meses ya cerrados se mueve solo.
  //
  // Queda destildable porque el resumen del banco es otra cosa: ahí cada movimiento sí pasó
  // el día que dice, y la fecha propia es el dato bueno.
  const [fechaParaTodos, setFechaParaTodos] = useState(true);
  // `razonIA` queda en la fila y se muestra debajo del desplegable: "igual que PAMPERO
  // ROSARIO de octubre" se aprueba de un vistazo, y "no encontre nada parecido" avisa cual
  // hay que mirar. Una categoria propuesta sin el porque se aprueba sin leerla.
  const [filas, setFilas] = useState<(LineaResumen & { usar: boolean; repetido?: GastoYaCargado | null; razonIA?: string })[]>([]);
  const [leyendo, setLeyendo] = useState(false);
  const [clasificando, setClasificando] = useState(false);
  const [notaOcr, setNotaOcr] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null);

  // Con qué categoría se cargó antes cada descripción. Si "SHELL" fue combustible el mes
  // pasado, lo más probable es que lo sea otra vez — y son treinta desplegables menos.
  const previas = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of categoriasPrevias) {
      const k = String(c.descripcion || '').trim().toUpperCase();
      if (k && !m.has(k)) m.set(k, c.categoria);
    }
    return m;
  }, [categoriasPrevias]);

  // Un gasto que ya está cargado.
  //
  // Pegar el resumen dos veces, o pegar uno que se superpone con gastos cargados a mano
  // durante el mes, duplica todo sin que nada avise: los montos son plausibles y el error
  // recién aparece en el resultado del mes.
  //
  // Se busca por MONTO, que es lo único que no cambia de un lado al otro — la descripción
  // del resumen casi nunca es igual a la que se escribió a mano. Se pide que la fecha esté
  // cerca (tres días) porque la del resumen y la del consumo suelen diferir por el cierre.
  const yaEstaba = useMemo(() => {
    const porMonto = new Map<number, GastoYaCargado[]>();
    for (const g of yaCargados) {
      const k = Math.round(g.monto);
      if (!porMonto.has(k)) porMonto.set(k, []);
      porMonto.get(k)!.push(g);
    }
    return (fecha: string, monto: number): GastoYaCargado | null => {
      const candidatos = porMonto.get(Math.round(monto));
      if (!candidatos?.length) return null;
      if (!fecha) return candidatos[0];
      const dias = (a: string, b: string) =>
        Math.abs(new Date(a + 'T12:00:00').getTime() - new Date(b + 'T12:00:00').getTime()) / 86400000;
      return candidatos.find((c) => c.fecha && dias(c.fecha, fecha) <= 3) || null;
    };
  }, [yaCargados]);

  // Un renglón vacío al final, listo para escribirle encima. Va tildado: se agrega a
  // propósito, así que el valor por defecto es que se cargue.
  function agregarRenglon() {
    setFilas((p) => [...p, {
      fecha: fechaDefecto, descripcion: '', monto: 0, categoria: 'gastos_generales',
      esTotal: false, esIngreso: false, usar: true, repetido: null,
    } as any]);
  }

  // ── De la captura al cuadro de texto ──────────────────────────────────────────────
  //
  // Devuelve TEXTO, no gastos: el texto entra al mismo `analizar` que el pegado a mano, y de
  // ahi a la misma tabla, con la misma deteccion de totales, de ingresos y de repetidos. Dos
  // caminos distintos para cargar un resumen serian dos lugares donde el aviso de duplicados
  // puede quedar desactualizado. Y queda editable: lo que el modelo leyo mal se corrige
  // tipeando, al lado de la imagen.
  async function leerCaptura(archivos: FileList | null) {
    if (!archivos?.length) return;
    if (filas.length && !window.confirm('Se reemplaza el texto de arriba y la tabla de abajo. ¿Seguimos?')) return;
    setLeyendo(true); setMsg(null); setNotaOcr(null);
    try {
      const imagenes = await Promise.all(Array.from(archivos).slice(0, 6).map((f) => new Promise<any>((ok, mal) => {
        const fr = new FileReader();
        fr.onerror = () => mal(new Error(`No se pudo leer ${f.name}`));
        fr.onload = () => ok({
          nombre: f.name, tipo: f.type || 'image/png',
          // El dataURL viene como "data:image/png;base64,AAAA": solo va la parte de atras.
          base64: String(fr.result || '').split(',')[1] || '',
        });
        fr.readAsDataURL(f);
      })));
      const r = await fetch('/api/gastos/resumen-imagen', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imagenes }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j?.error || 'No se pudo leer la captura.');
      if (!String(j.texto || '').trim()) throw new Error('No se encontró ningún movimiento en la imagen.');
      setTexto(j.texto);
      setFilas([]);
      setNotaOcr(String(j.comentario || '').trim() || null);
    } catch (e: any) {
      setMsg({ ok: false, texto: e?.message || 'No se pudo leer la captura.' });
    } finally { setLeyendo(false); }
  }

  // ── Clasificar lo que quedó en la categoría por defecto ───────────────────────────
  //
  // El match por texto exacto ya resolvio lo que se repite igual. Lo que queda son los
  // renglones cuyo comercio el resumen escribio distinto esta vez --"VIUMI *PAMPERO ROSA
  // C.06/06" contra "VIUMI*PAMPERO ROSARIO"-- y esos son casi todos. Se mandan solo esos: no
  // tiene sentido volver a preguntar por los que ya tienen antecedente exacto, y pisar una
  // categoria corregida a mano seria perder trabajo.
  async function clasificar() {
    const pendientes = filas
      .map((f, i) => ({ f, i }))
      .filter(({ f }) => f.usar && f.categoria === 'gastos_generales' && String(f.descripcion || '').trim());
    if (!pendientes.length) {
      setMsg({ ok: true, texto: 'Todos los renglones tildados ya tienen una categoría propuesta.' });
      return;
    }
    setClasificando(true); setMsg(null);
    try {
      const r = await fetch('/api/gastos/categorizar', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ descripciones: pendientes.map(({ f }) => f.descripcion.trim()) }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j?.error || 'No se pudo clasificar.');
      const porDesc = new Map<string, { categoria: string; razon: string }>();
      for (const c of (j.categorias || [])) {
        const k = String(c?.descripcion || '').trim().toUpperCase();
        if (k && !porDesc.has(k)) porDesc.set(k, { categoria: String(c.categoria), razon: String(c.razon || '') });
      }
      let cambiados = 0;
      setFilas((p) => p.map((x, i) => {
        if (!pendientes.some((q) => q.i === i)) return x;
        const prop = porDesc.get(String(x.descripcion || '').trim().toUpperCase());
        if (!prop?.categoria) return x;
        cambiados++;
        return { ...x, categoria: prop.categoria, razonIA: prop.razon };
      }));
      setMsg({ ok: true, texto: `Se propuso categoría para ${cambiados} de ${pendientes.length} renglones. Revisalas antes de cargar.` });
    } catch (e: any) {
      setMsg({ ok: false, texto: e?.message || 'No se pudo clasificar.' });
    } finally { setClasificando(false); }
  }

  function analizar() {
    const anio = Number(fechaDefecto.slice(0, 4)) || new Date().getFullYear();
    const lineas = parsearResumen(texto, anio, (d) => previas.get(d.trim().toUpperCase()) || null);
    setFilas(lineas.map((l0) => {
      // La fecha elegida pisa a la del renglón cuando corresponde. Se hace ACÁ, antes de
      // buscar repetidos, para que la detección de duplicados compare contra la fecha con
      // la que el gasto va a quedar guardado y no contra la que traía el texto.
      const l = fechaParaTodos ? { ...l0, fecha: fechaDefecto } : l0;
      const repetido = yaEstaba(l.fecha, l.monto);
      return { ...l, usar: !l.esTotal && !l.esIngreso && !repetido, repetido };
    }));
    setMsg(lineas.length ? null : { ok: false, texto: 'No se encontró ningún consumo en ese texto.' });
  }

  const aCargar = filas.filter((f) => f.usar);
  const total = aCargar.reduce((a, f) => a + f.monto, 0);

  async function cargar() {
    if (!aCargar.length) return;
    // Un renglón agregado a mano arranca vacío, así que puede llegar hasta acá sin monto o
    // sin descripción. Se frena nombrando CUÁL está mal: "faltan datos" obliga a buscarlo
    // en una tabla de treinta renglones. Y se frena en vez de descartarlo solo, porque el
    // renglón lo agregó alguien a propósito.
    const incompleto = aCargar.findIndex((f) => !(Number(f.monto) > 0) || !String(f.descripcion || '').trim());
    if (incompleto >= 0) {
      const f = aCargar[incompleto];
      setMsg({ ok: false, texto: `Hay un renglón tildado sin ${!String(f.descripcion || '').trim() ? 'descripción' : 'importe'}`
        + `${String(f.descripcion || '').trim() ? ` ("${f.descripcion}")` : ''}. Completalo o destildalo.` });
      return;
    }
    setGuardando(true); setMsg(null);
    try {
      const r = await fetch('/api/gastos/masivo', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          medio_pago: medio,
          items: aCargar.map((f) => ({
            // Sin fecha propia va la del cierre: es mejor que rechazar el renglón, y queda
            // visible en la tabla para corregirlo antes de cargar.
            fecha: f.fecha || fechaDefecto,
            descripcion: f.descripcion,
            categoria: f.categoria,
            monto: f.monto,
          })),
        }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j?.error === 'nada_valido' ? 'Ningún renglón quedó válido.' : (j?.error || 'No se pudo cargar.'));
      setMsg({ ok: true, texto: `✓ ${j.cargados} gastos cargados por ${fmt$(j.total)}.` });
      setFilas([]); setTexto('');
      router.refresh();
    } catch (e: any) {
      setMsg({ ok: false, texto: e?.message || 'No se pudo cargar.' });
    } finally {
      setGuardando(false);
    }
  }

  if (!abierto) {
    return (
      <div className="card" style={{ marginBottom: '14px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
        <div>
          <p className="card-title" style={{ margin: 0 }}>Cargar varios gastos de una</p>
          <p className="card-sub" style={{ margin: '2px 0 0' }}>Subís una captura o el PDF del resumen —o lo pegás— y salen todos los movimientos juntos, cada uno con su categoría.</p>
        </div>
        <button type="button" className="btn secondary" style={{ fontSize: '13px' }} onClick={() => setAbierto(true)}>Abrir →</button>
      </div>
    );
  }

  return (
    <div className="card" style={{ marginBottom: '14px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: '8px' }}>
        <p className="card-title" style={{ margin: 0 }}>Cargar varios gastos de una</p>
        <button type="button" onClick={() => setAbierto(false)} style={{ background: 'none', border: 'none', fontSize: '12px', color: '#2563eb', cursor: 'pointer' }}>Cerrar</button>
      </div>

      <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', margin: '10px 0' }}>
        <div>
          <label style={{ fontSize: '11px' }}>Medio de pago</label>
          <select value={medio} onChange={(e) => setMedio(e.target.value)} disabled={guardando}>
            {MEDIOS_PAGO.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        </div>
        <div>
          <label style={{ fontSize: '11px' }}>{fechaParaTodos ? 'Fecha para todos' : 'Fecha para los que no la traigan'}</label>
          <input type="date" value={fechaDefecto} onChange={(e) => setFechaDefecto(e.target.value)} disabled={guardando} />
          <label style={{ display: 'block', fontSize: '10.5px', color: '#6b7280', marginTop: '3px', cursor: 'pointer', fontWeight: 400 }}>
            <input type="checkbox" checked={fechaParaTodos} disabled={guardando}
              onChange={(e) => setFechaParaTodos(e.target.checked)} style={{ marginRight: '4px' }} />
            usarla para todos los renglones
          </label>
        </div>
      </div>

      {/* ── Subir la captura o el PDF ───────────────────────────────────────────────
          Marcos lo pidio asi: cargar una captura del resumen y pasarla a texto. Copiar
          treinta renglones a mano es media hora y es donde se tipean mal los importes, que
          es el peor lugar para equivocarse: un consumo con un digito de mas descuadra la
          tarjeta y la diferencia aparece en otra cuenta. */}
      <div style={{ marginBottom: '8px', padding: '8px 10px', border: '1px dashed #d1d5db', borderRadius: '6px', background: '#fcfcfb' }}>
        <label style={{ fontSize: '11.5px', fontWeight: 700, color: '#374151', display: 'block', marginBottom: '3px' }}>
          ¿Tenés una captura o el PDF del resumen?
        </label>
        <input type="file" accept="image/*,application/pdf" multiple disabled={leyendo || guardando}
          onChange={(e) => { leerCaptura(e.target.files); e.target.value = ''; }}
          style={{ fontSize: '11.5px' }} />
        <p style={{ margin: '3px 0 0', fontSize: '10.5px', color: '#9ca3af', lineHeight: 1.45 }}>
          {leyendo
            ? 'Leyendo el resumen… puede tardar medio minuto.'
            : 'Se transcribe al cuadro de abajo para que lo revises antes de cargar nada. Hasta 6 archivos.'}
        </p>
        {notaOcr && (
          <p style={{ margin: '4px 0 0', fontSize: '11px', color: '#92400e', lineHeight: 1.45 }}>{notaOcr}</p>
        )}
      </div>

      <textarea
        value={texto}
        onChange={(e) => setTexto(e.target.value)}
        placeholder={'Pegá acá el resumen, un consumo por línea. Por ejemplo:\n12/09  SHELL ESTACION  12.450,00\n15/09  FERRETERIA SUR  8.900,50'}
        rows={6}
        disabled={guardando}
        style={{ width: '100%', fontSize: '12.5px', fontFamily: 'ui-monospace, monospace', padding: '8px', border: '1px solid #d1d5db', borderRadius: '6px' }}
      />
      <div style={{ display: 'flex', gap: '8px', marginTop: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
        {/* Volver a analizar PISA la tabla de abajo, incluidas las correcciones hechas a
            mano. Mientras no haya nada abajo eso no importa; una vez que hay renglones
            tocados, perderlos sin avisar es perder trabajo que no se ve que se perdió. */}
        <button type="button" className="btn secondary" style={{ fontSize: '12.5px' }}
          onClick={() => {
            if (filas.length && !window.confirm('Se vuelve a leer el texto de arriba y se pierden las correcciones hechas en la tabla. ¿Seguimos?')) return;
            analizar();
          }}
          disabled={!texto.trim() || guardando}>
          {filas.length ? 'Volver a analizar' : 'Analizar'}
        </button>
        {/* Empezar de nuevo sin tener que cargar lo que ya está en pantalla. Antes la
            única forma de salir de una tanda equivocada era cargarla o cerrar la tarjeta. */}
        {(filas.length > 0 || texto.trim()) && (
          <button type="button" style={{ fontSize: '12.5px', padding: '5px 12px', background: 'none', border: '1px solid #e5e7eb', borderRadius: '5px', cursor: 'pointer', color: '#6b7280' }}
            onClick={() => {
              if (filas.length && !window.confirm('Se borra el texto y la tabla, sin cargar nada. ¿Seguimos?')) return;
              setTexto(''); setFilas([]); setMsg(null);
            }}
            disabled={guardando}>
            Limpiar
          </button>
        )}
        {/* Clasificar con IA, despues de analizar. El match por texto exacto ya resolvio
            lo que se repite igual; esto es para los comercios que el resumen escribe
            distinto cada vez, que son casi todos. Aprende del historial de Xavia, no del
            criterio del modelo: ver lib/categorizarGastosIA.ts. */}
        {filas.length > 0 && (
          <button type="button" className="btn secondary" style={{ fontSize: '12.5px' }}
            onClick={clasificar} disabled={clasificando || guardando}>
            {clasificando ? 'Clasificando…' : 'Clasificar con IA los que faltan'}
          </button>
        )}
        {filas.length > 0 && (
          <span style={{ fontSize: '12px', color: '#6b7280' }}>
            {filas.length} renglones · {aCargar.length} para cargar · {fmt$(total)}
          </span>
        )}
      </div>

      {filas.length > 0 && (
        <>
          <div style={{ overflowX: 'auto', marginTop: '10px' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12.5px', minWidth: '600px' }}>
              <thead>
                <tr style={{ background: '#f9fafb', color: '#6b7280', fontSize: '11px' }}>
                  <th style={{ padding: '5px 6px', width: '28px' }}></th>
                  <th style={{ padding: '5px 6px', textAlign: 'left' }}>Fecha</th>
                  <th style={{ padding: '5px 6px', textAlign: 'left' }}>Descripción</th>
                  <th style={{ padding: '5px 6px', textAlign: 'left' }}>Categoría</th>
                  <th style={{ padding: '5px 6px', textAlign: 'right' }}>Importe</th>
                </tr>
              </thead>
              <tbody>
                {filas.map((f, i) => (
                  <tr key={i} style={{ borderTop: '1px solid #f3f4f6', opacity: f.usar ? 1 : 0.5, background: f.esTotal || f.esIngreso || f.repetido ? '#fffbeb' : undefined }}>
                    <td style={{ padding: '3px 6px' }}>
                      <input type="checkbox" checked={f.usar} disabled={guardando}
                        onChange={() => setFilas((p) => p.map((x, j) => j === i ? { ...x, usar: !x.usar } : x))} />
                    </td>
                    <td style={{ padding: '3px 6px' }}>
                      <input type="date" value={f.fecha || fechaDefecto} disabled={guardando}
                        onChange={(e) => setFilas((p) => p.map((x, j) => j === i ? { ...x, fecha: e.target.value } : x))}
                        style={{ fontSize: '11px' }} />
                    </td>
                    <td style={{ padding: '3px 6px' }}>
                      <input value={f.descripcion} disabled={guardando}
                        onChange={(e) => setFilas((p) => p.map((x, j) => j === i ? { ...x, descripcion: e.target.value } : x))}
                        style={{ width: '100%', fontSize: '12px' }} />
                      {f.esTotal && <span style={{ display: 'block', fontSize: '10px', color: '#b45309' }}>parece el total del resumen — cargarlo duplicaría todo</span>}
                      {f.esIngreso && !f.esTotal && <span style={{ display: 'block', fontSize: '10px', color: '#b45309' }}>parece plata que ENTRÓ, no un gasto — si igual es un gasto, tildalo</span>}
                      {f.repetido && (
                        <span style={{ display: 'block', fontSize: '10px', color: '#b45309' }}>
                          ya hay un gasto de ese importe el {f.repetido.fecha.slice(8, 10)}/{f.repetido.fecha.slice(5, 7)}
                          {f.repetido.descripcion ? ` ("${f.repetido.descripcion}")` : ''} — si no es el mismo, tildalo
                        </span>
                      )}
                    </td>
                    <td style={{ padding: '3px 6px' }}>
                      <select value={f.categoria} disabled={guardando}
                        onChange={(e) => setFilas((p) => p.map((x, j) => j === i ? { ...x, categoria: e.target.value } : x))}
                        style={{ fontSize: '11.5px', maxWidth: '190px' }}>
                        {CATEGORIAS_GASTO.filter((c) => c.value !== 'movimiento_interno').map((c) => (
                          <option key={c.value} value={c.value}>{c.label}</option>
                        ))}
                      </select>
                      {f.razonIA && (
                        <span style={{ display: 'block', fontSize: '10px', color: '#6b7280', maxWidth: '190px', lineHeight: 1.35 }}>
                          {f.razonIA}
                        </span>
                      )}
                    </td>
                    <td style={{ padding: '3px 6px', textAlign: 'right' }}>
                      <input type="number" step="any" value={f.monto} disabled={guardando}
                        onChange={(e) => setFilas((p) => p.map((x, j) => j === i ? { ...x, monto: Number(e.target.value) || 0 } : x))}
                        style={{ width: '110px', textAlign: 'right', fontSize: '12px' }} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Un renglón a mano. El resumen del banco casi nunca trae TODO: falta el gasto
              que se pagó en efectivo ese mismo día, o uno que el parser no supo leer y se
              borró. Sin esto hay que cargar la tanda y después ir al formulario de arriba
              a agregar el que faltaba, que es el camino por el que se olvida. */}
          <button type="button" onClick={agregarRenglon} disabled={guardando}
            style={{ fontSize: '12px', marginTop: '8px', padding: '4px 11px', background: 'none', border: '1px dashed #d1d5db', borderRadius: '5px', cursor: 'pointer', color: '#6b7280' }}>
            + Agregar un renglón
          </button>

          <br />
          <button type="button" className="btn" style={{ fontSize: '13px', marginTop: '10px' }}
            onClick={cargar} disabled={guardando || !aCargar.length}>
            {guardando ? 'Cargando…' : `Cargar ${aCargar.length} gastos por ${fmt$(total)}`}
          </button>
        </>
      )}

      {msg && <p style={{ margin: '8px 0 0', fontSize: '12.5px', fontWeight: 600, color: msg.ok ? '#059669' : '#dc2626' }}>{msg.texto}</p>}
    </div>
  );
}
