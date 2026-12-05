'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';

interface Fila {
  id_fila: string; tono: string; titulo: string; detalle: string;
  respuesta: string; respondido_por: string;
}

const COLOR: Record<string, string> = { malo: '#dc2626', aviso: '#b45309', bueno: '#059669', neutro: '#6b7280' };
const ICONO: Record<string, string> = { malo: '🔴', aviso: '🟠', bueno: '🟢', neutro: '•' };

// Un renglón por tema, con su caja para contestar. Nada más: el que abre esto desde el
// mail tiene dos minutos, y cualquier cosa que haya que decidir antes de escribir —a qué
// semana, qué área, qué alerta— es una razón para cerrarlo y no contestar nunca.
export default function ResponderManager({
  area, semana, filas,
}: { area: string; semana: string; filas: Fila[] }) {
  const router = useRouter();
  const [txt, setTxt] = useState<Record<string, string>>(
    Object.fromEntries(filas.map((f) => [f.id_fila, f.respuesta])),
  );
  const [guardando, setGuardando] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const escritas = filas.filter((f) => String(txt[f.id_fila] || '').trim()).length;

  async function enviar() {
    setGuardando(true); setErr(null); setMsg(null);
    try {
      const res = await fetch('/api/reporte/responder', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          area,
          respuestas: filas.map((f) => ({ id_fila: f.id_fila, respuesta: txt[f.id_fila] || '' })),
        }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j?.error || 'No se pudo enviar.');
      setMsg(j.mensaje || '✓ Enviado.');
      router.refresh();
    } catch (e: any) { setErr(e?.message || 'No se pudo enviar.'); }
    finally { setGuardando(false); }
  }

  if (!filas.length) {
    return (
      <div className="card">
        <p style={{ margin: 0, fontSize: '13px', color: '#6b7280' }}>
          {semana
            ? 'No quedó ningún tema de esta área para contestar — la semana salió limpia.'
            : 'Cuando salga el reporte del viernes, sus temas van a aparecer acá.'}
        </p>
      </div>
    );
  }

  return (
    <>
      {filas.map((f) => (
        <div key={f.id_fila} className="card" style={{ marginBottom: '10px' }}>
          <p style={{ margin: '0 0 2px', fontSize: '13.5px', fontWeight: 700, color: COLOR[f.tono] || '#111' }}>
            {ICONO[f.tono] || '•'} {f.titulo}
          </p>
          <p style={{ margin: '0 0 8px', fontSize: '12px', color: '#6b7280', lineHeight: 1.5 }}>{f.detalle}</p>
          <textarea
            value={txt[f.id_fila] || ''}
            onChange={(e) => setTxt((p) => ({ ...p, [f.id_fila]: e.target.value }))}
            disabled={guardando}
            placeholder="Qué pasó y qué vas a hacer"
            rows={2}
            style={{ width: '100%', fontSize: '13px', padding: '6px 8px', border: '1px solid #e5e7eb', borderRadius: '6px', fontFamily: 'inherit', resize: 'vertical' }}
          />
          {f.respondido_por && (
            <p style={{ margin: '3px 0 0', fontSize: '10.5px', color: '#9ca3af' }}>
              Ya contestado por {f.respondido_por}. Si lo cambiás, se pisa.
            </p>
          )}
        </div>
      ))}

      {err && <p style={{ margin: '0 0 8px', fontSize: '13px', color: '#dc2626' }}>{err}</p>}
      {msg && <p style={{ margin: '0 0 8px', fontSize: '13px', color: '#166534', fontWeight: 600 }}>{msg}</p>}

      <div style={{ display: 'flex', alignItems: 'center', gap: '12px', margin: '14px 0 30px' }}>
        <button type="button" onClick={enviar} disabled={guardando || escritas === 0}
          style={{
            fontSize: '13px', fontWeight: 700, padding: '9px 18px', borderRadius: '6px', border: 'none',
            background: escritas === 0 ? '#d1d5db' : '#166534', color: 'white',
            cursor: escritas === 0 ? 'default' : 'pointer',
          }}>
          {guardando ? 'Enviando…' : 'Enviar el resumen'}
        </button>
        <span style={{ fontSize: '12px', color: '#6b7280' }}>
          {escritas === 0
            ? 'Escribí al menos una respuesta.'
            : `${escritas} de ${filas.length} contestadas. Las vacías quedan pendientes.`}
        </span>
      </div>
    </>
  );
}
