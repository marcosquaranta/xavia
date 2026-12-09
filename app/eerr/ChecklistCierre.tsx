'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { PasoCierre, SubPaso } from '@/lib/cierreChecklist';

// Los pasos del cierre, numerados, con el estado que la app puede verificar sola.
//
// Los que no puede verificar —bajar el resumen del banco, comparar contra el Excel, dar el
// mes por cerrado— se marcan a mano y quedan guardados. Antes iban en gris sin forma de
// tildarlos, así que cada vez que se volvía a la pantalla había que acordarse de cuáles ya
// estaban hechos. Lo que NO se hace es tildarlos solos: un tilde puesto por adivinanza es
// peor que ninguno, porque das por hecho algo que no pasó.

// ── Por que algunos links son <a> y no <Link> ──────────────────────────────────────
//
// Los que apuntan a un ancla de ESTA misma pantalla (#cuentas, #previsiones) tienen que ser
// un <a> de toda la vida. Con <Link> a la misma ruta, Next hace una navegacion suave y el
// hash no se aplica: el boton no hace nada. Era literalmente el reclamo -- "estoy apretando
// el boton y no me lleva a ningun lado".
function Ir({ href }: { href: string }) {
  const estilo = { marginLeft: '8px', fontSize: '11.5px', fontWeight: 600, color: '#2563eb', textDecoration: 'none' } as const;
  if (href.startsWith('#')) {
    return <a href={href} style={estilo}>ir &rarr;</a>;
  }
  return <Link href={href} style={estilo}>ir &rarr;</Link>;
}

// El texto listo para mandar, con su boton de copiar. Un aviso que dice "validalo con
// Franco" y te deja redactando es un aviso a medias.
function MensajeParaCopiar({ titulo, texto }: { titulo: string; texto: string }) {
  const [copiado, setCopiado] = useState(false);
  return (
    <details style={{ marginTop: '4px' }}>
      <summary style={{ cursor: 'pointer', fontSize: '11px', color: '#b45309', fontWeight: 700, listStyle: 'revert' }}>
        {titulo}
      </summary>
      <div style={{ marginTop: '4px', background: 'white', border: '1px solid #fde68a', borderRadius: '6px', padding: '8px 10px' }}>
        <pre style={{ margin: 0, fontSize: '11.5px', color: '#374151', lineHeight: 1.5, whiteSpace: 'pre-wrap', fontFamily: 'inherit' }}>{texto}</pre>
        <button
          type="button"
          onClick={() => { navigator.clipboard.writeText(texto).then(() => { setCopiado(true); setTimeout(() => setCopiado(false), 2000); }).catch(() => undefined); }}
          style={{ marginTop: '7px', fontSize: '11px', fontWeight: 700, padding: '4px 11px', borderRadius: '6px', border: '1px solid #fcd34d', background: copiado ? '#dcfce7' : 'white', color: copiado ? '#166534' : '#92400e', cursor: 'pointer' }}>
          {copiado ? 'copiado' : 'copiar el mensaje'}
        </button>
      </div>
    </details>
  );
}

const ESTILO = {
  listo: { icono: '✓', color: '#059669', fondo: '#f0fdf4' },
  pendiente: { icono: '!', color: '#b45309', fondo: '#fffbeb' },
  recordatorio: { icono: '·', color: '#9ca3af', fondo: 'transparent' },
} as const;

export default function ChecklistCierre({ pasos, listos, pendientes, total, anio, mes, marcados = [] }: {
  pasos: PasoCierre[]; listos: number; pendientes: number; total: number;
  anio: number; mes: number; marcados?: string[];
}) {
  const router = useRouter();
  const [hechos, setHechos] = useState<Set<string>>(() => new Set(marcados));
  const [guardando, setGuardando] = useState<string | null>(null);
  const [envio, setEnvio] = useState<{ ok: boolean; texto: string } | null>(null);

  // ── Dar el mes por cerrado manda los informes ────────────────────────────────────
  //
  // Marcos, 9-dic-2026: "cuando marque el mes por cerrado, que se envien todos los
  // reportes de fin de mes". Tiene sentido: cerrar el mes y mandar el informe son el mismo
  // acto, y separarlos en dos botones hacia que el informe saliera tarde o no saliera.
  //
  // Dos decisiones que no son obvias:
  //
  // · Pregunta antes. Esto manda un mail que sale de Xavia a la casilla de administracion,
  //   y un mail no se puede desenviar: destildar el paso despues no lo levanta de la
  //   bandeja de nadie. Un tilde se pone sin pensar; una confirmacion que dice que se va a
  //   mandar el informe, no.
  //
  // · Solo al TILDAR. Destildar el paso no manda nada ni avisa a nadie: es volver atras.
  //
  // El envio va despues de guardar el paso y no antes. Si el guardado falla, el mes no
  // quedo cerrado y mandar el informe de un cierre que no se guardo seria peor que no
  // mandar nada.
  // Los tres informes: EERR, ventas y operaciones. Tres y no uno porque los lee gente
  // distinta — ver lib/informesDelMes.ts. Cada uno sale por su lado y se reporta por su
  // lado: si uno falla, los otros dos salieron igual, y hay que poder decir cuál faltó
  // para volver a mandar ese y no los tres.
  async function mandarInformes() {
    setEnvio({ ok: true, texto: 'Mandando los informes del mes…' });
    try {
      const r = await fetch('/api/eerr/informes', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ anio, mes }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok && !j?.resultados) throw new Error(j?.error || `HTTP ${r.status}`);
      const res: { nombre: string; ok: boolean; error?: string }[] = j?.resultados || [];
      const fallados = res.filter((x) => !x.ok);
      if (fallados.length === 0) {
        setEnvio({ ok: true, texto: `✓ Enviados los ${res.length} informes del mes: ${res.map((x) => x.nombre).join(', ')}.` });
      } else {
        const salieron = res.filter((x) => x.ok).map((x) => x.nombre);
        setEnvio({
          ok: false,
          texto: `${salieron.length ? `Salieron: ${salieron.join(', ')}. ` : ''}`
            + `No salió ${fallados.map((x) => `${x.nombre} (${x.error || 'error'})`).join(' ni ')}. `
            + 'El mes quedó cerrado igual.',
        });
      }
    } catch (e: any) {
      // El mes queda cerrado igual: el cierre es el dato, el mail es el aviso. Perder el
      // cierre porque fallo un mail seria confundir las dos cosas.
      setEnvio({ ok: false, texto: `El mes quedó cerrado, pero los informes no salieron: ${e?.message || 'error'}. El del cierre lo podés mandar con el botón de abajo.` });
    }
  }

  async function alternar(paso: string) {
    const nuevo = !hechos.has(paso);
    // Confirmar antes de cerrar el mes, porque cerrar el mes manda el informe por mail.
    if (paso === 'cierre_validado' && nuevo) {
      const ok = window.confirm(
        'Dar el mes por cerrado y mandar los informes del mes por mail:\n\n'
        + '  · EERR (el cierre)\n'
        + '  · Ventas\n'
        + '  · Operaciones\n'
        + '  · Stocks y usos\n\n'
        + 'Cada uno va a quien esté cargado en Admin → Avisos por mail.\n'
        + 'Los mails no se pueden dar de baja después. ¿Los mando?',
      );
      if (!ok) return;
    }
    setGuardando(paso);
    // Se marca en pantalla al instante: el guardado va por detrás y, si falla, se revierte.
    setHechos((p) => { const n = new Set(p); if (nuevo) n.add(paso); else n.delete(paso); return n; });
    try {
      const r = await fetch('/api/eerr/paso', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ anio, mes, paso, hecho: nuevo }),
      });
      if (!r.ok) throw new Error();
      if (paso === 'cierre_validado' && nuevo) await mandarInformes();
      router.refresh();
    } catch {
      setHechos((p) => { const n = new Set(p); if (nuevo) n.delete(paso); else n.add(paso); return n; });
    } finally {
      setGuardando(null);
    }
  }

  // Los marcados a mano cuentan como hechos: si no, el contador diría "faltan 3" cuando los
  // tres están hechos y lo único que pasa es que la app no los puede ver.
  const manualesHechos = pasos.filter((p) => p.manual && hechos.has(p.id)).length;
  const listosTotal = listos + manualesHechos;
  const faltan = total - listosTotal;

  return (
    <details open={faltan > 0} style={{ marginBottom: '12px' }}>
      <summary style={{ cursor: 'pointer', listStyle: 'none', display: 'flex', alignItems: 'center', gap: '10px', padding: '10px 12px', background: faltan > 0 ? '#fffbeb' : '#f0fdf4', border: `1px solid ${faltan > 0 ? '#fde68a' : '#bbf7d0'}`, borderRadius: '8px' }}>
        <span style={{ fontSize: '13px', fontWeight: 700, color: faltan > 0 ? '#92400e' : '#166534' }}>
          Checklist del cierre
        </span>
        <span style={{ fontSize: '12px', color: faltan > 0 ? '#92400e' : '#166534' }}>
          {faltan > 0 ? `${listosTotal} de ${total} · faltan ${faltan}` : `${total} de ${total} — el mes está cerrado`}
        </span>
        <span style={{ marginLeft: 'auto', fontSize: '11px', color: '#9ca3af' }}>abrir / cerrar</span>
      </summary>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', marginTop: '8px' }}>
        {pasos.map((p, i) => {
          const marcado = p.manual && hechos.has(p.id);
          const estado = marcado ? 'listo' : p.estado;
          const e = ESTILO[estado];
          return (
            <div key={p.id} style={{ display: 'flex', gap: '9px', alignItems: 'flex-start', padding: '7px 10px', background: e.fondo, borderRadius: '6px' }}>
              {/* El número va afuera del tilde: el tilde dice si está hecho y el número dice
                  en qué orden va, y mezclarlos obliga a leer dos cosas en el mismo lugar. */}
              <span style={{ flexShrink: 0, width: '18px', fontSize: '11.5px', color: '#9ca3af', fontWeight: 700, marginTop: '1px', textAlign: 'right' }}>
                {i + 1}.
              </span>
              {p.manual ? (
                <input
                  type="checkbox"
                  checked={!!marcado}
                  onChange={() => alternar(p.id)}
                  disabled={guardando === p.id}
                  title="Marcalo cuando lo hayas hecho"
                  style={{ flexShrink: 0, marginTop: '2px', width: '15px', height: '15px', cursor: 'pointer' }}
                />
              ) : (
                <span style={{
                  flexShrink: 0, width: '17px', height: '17px', borderRadius: '50%', marginTop: '1px',
                  background: estado === 'recordatorio' ? 'transparent' : e.color,
                  color: estado === 'recordatorio' ? e.color : 'white',
                  border: estado === 'recordatorio' ? '1px solid #e5e7eb' : 'none',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  fontSize: '11px', fontWeight: 700,
                }}>{e.icono}</span>
              )}
              <div style={{ minWidth: 0 }}>
                <p style={{ margin: 0, fontSize: '13px', fontWeight: estado === 'pendiente' ? 700 : 500, color: marcado ? '#6b7280' : '#111827', textDecoration: marcado ? 'line-through' : 'none' }}>
                  {p.titulo}
                  {p.href && <Ir href={p.href} />}
                </p>
                <p style={{ margin: '1px 0 0', fontSize: '11.5px', color: '#6b7280', lineHeight: 1.45 }}>{p.detalle}</p>
                {/* Las tareas de adentro. Cada una con su propio estado y su propio
                    link: un paso que son seis cosas no puede tener un solo boton. */}
                {p.subpasos && p.subpasos.length > 0 && (
                  <div style={{ marginTop: '5px', display: 'flex', flexDirection: 'column', gap: '1px', borderLeft: '2px solid #e5e7eb', paddingLeft: '9px' }}>
                    {p.subpasos.map((sp: SubPaso) => {
                      const spMarcado = sp.manual && hechos.has(sp.id);
                      const spEstado = spMarcado ? 'listo' : sp.estado;
                      const se = ESTILO[spEstado];
                      return (
                        <div key={sp.id} style={{ display: 'flex', gap: '7px', alignItems: 'flex-start', padding: '3px 0' }}>
                          {sp.manual ? (
                            <input
                              type="checkbox"
                              checked={!!spMarcado}
                              onChange={() => alternar(sp.id)}
                              disabled={guardando === sp.id}
                              title="Marcalo cuando lo hayas revisado"
                              style={{ flexShrink: 0, marginTop: '2px', width: '13px', height: '13px', cursor: 'pointer' }}
                            />
                          ) : (
                            <span style={{
                              flexShrink: 0, width: '14px', height: '14px', borderRadius: '50%', marginTop: '1px',
                              background: spEstado === 'recordatorio' ? 'transparent' : se.color,
                              color: spEstado === 'recordatorio' ? se.color : 'white',
                              border: spEstado === 'recordatorio' ? '1px solid #e5e7eb' : 'none',
                              display: 'flex', alignItems: 'center', justifyContent: 'center',
                              fontSize: '9px', fontWeight: 700,
                            }}>{se.icono}</span>
                          )}
                          <div style={{ minWidth: 0 }}>
                            <p style={{ margin: 0, fontSize: '12px', fontWeight: spEstado === 'pendiente' ? 700 : 500, color: spMarcado ? '#6b7280' : '#374151', textDecoration: spMarcado ? 'line-through' : 'none' }}>
                              {sp.titulo}
                              {sp.href && <Ir href={sp.href} />}
                            </p>
                            <p style={{ margin: '1px 0 0', fontSize: '11px', color: '#6b7280', lineHeight: 1.45 }}>{sp.detalle}</p>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
                {p.mensaje && <MensajeParaCopiar titulo={p.mensaje.titulo} texto={p.mensaje.texto} />}
                {p.ayuda && (
                  <details style={{ marginTop: '2px' }}>
                    <summary style={{ cursor: 'pointer', fontSize: '11px', color: '#2563eb', fontWeight: 600, listStyle: 'revert' }}>
                      cómo se hace
                    </summary>
                    <p style={{ margin: '3px 0 0', fontSize: '11.5px', color: '#4b5563', lineHeight: 1.5, background: 'white', border: '1px solid #f3f4f6', borderRadius: '6px', padding: '6px 9px' }}>
                      {p.ayuda}
                    </p>
                  </details>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {envio && (
        <p style={{ margin: '8px 0 0', fontSize: '12px', padding: '7px 10px', borderRadius: '6px', lineHeight: 1.5,
          background: envio.ok ? '#f0fdf4' : '#fef2f2', color: envio.ok ? '#166534' : '#b91c1c',
          border: `1px solid ${envio.ok ? '#bbf7d0' : '#fecaca'}` }}>{envio.texto}</p>
      )}

      <p style={{ margin: '8px 0 0', fontSize: '10.5px', color: '#9ca3af', lineHeight: 1.5 }}>
        Los pasos con tilde los marcás vos: son los que la app no puede verificar sola. Los demás se ponen en ✓
        cuando el dato está cargado — no se tildan por adivinanza. Cada paso tiene su “cómo se hace” al lado, y la regla
        de qué va en la app y qué queda en Xubio está al pie de esta misma pantalla.
      </p>
    </details>
  );
}
