'use client';
import { useState, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import type { Lote, Variedad } from '@/lib/types';
import NumberInput from '@/components/NumberInput';
import { equivalenciaDeCajones, kgPorCajonDe } from '@/lib/cosechaCajones';
import { pesoLechugaFueraDeRango, PESO_LECHUGA_MIN_GR, PESO_LECHUGA_MAX_GR } from '@/lib/pesoLechuga';
const HOY = new Date().toISOString().split('T')[0];

export default function CosechaForm({ lote, variedad, esPorPaquete, usuario }: { lote: Lote; variedad: Variedad; esPorPaquete: boolean; usuario: string }) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fecha, setFecha] = useState(HOY);
  const [plantas, setPlantas] = useState(0);
  const [pesoGr, setPesoGr] = useState(0);
  const [paquetes, setPaquetes] = useState(0);
  const [plantasPorPaqueteManual, setPlantasPorPaqueteManual] = useState(3); // editable, default 3 — solo para estimar CANTIDAD de paquetes, no interviene en el peso
  const [pesoPaqGr, setPesoPaqGr] = useState(0); // peso del paquete pesado DIRECTAMENTE en la balanza — nunca se multiplica
  // Cosecha en cajones, en la misma tanda que los paquetes. Los kilos por cajón salen del
  // cultivo y son fijos, pero quedan editables por si un día se arma distinto.
  const [cajones, setCajones] = useState(0);
  const [kgPorCajon, setKgPorCajon] = useState(() => kgPorCajonDe(lote.variedad));
  const [bandejas, setBandejas] = useState(0);
  const [tubosBandejas, setTubosBandejas] = useState(0);
  const [pesoBandGr, setPesoBandGr] = useState(0);
  const [parcial, setParcial] = useState(false);
  const [plantasQuedan, setPlantasQuedan] = useState(0);

  const plantasEst = Number(lote.plantas_estimadas_actual) || Number(lote.plantines_iniciales) || 0;
  const parcialValida = parcial && plantasQuedan > 0 && plantasQuedan < plantasEst;
  const plantasDeEstaTanda = parcialValida ? plantasEst - plantasQuedan : plantasEst;
  // En una cosecha parcial, el descarte NO se mide contra todo el lote: las plantas que
  // quedan en la mesada no se descartaron, se cosechan después. Lo que se bajó de la mesada
  // esta vez es `plantasEst − plantasQuedan`, y ESA es la base.
  //
  // Sin esto, cosechar la mitad de un lote mostraba "descarte 50%" y frenaba el registro
  // con una alerta roja — por una cosecha perfecta. (El servidor siempre calculó bien el
  // descarte de una parcial; el que estaba mal era este número en pantalla, así que no hay
  // ningún dato guardado mal.)
  // ── Lo que sale en cajones no es descarte ────────────────────────────────────────
  //
  // En lechuga el descarte se deduce: lo que había en la mesada menos lo cosechado. Esa
  // cuenta daba por descartada toda planta que no saliera en paquete, incluidas las que se
  // usaron para armar cajones a granel — que es mercadería vendida, no pérdida. Cargar 63
  // en paquete y el resto en cajones mostraba "descarte 93 plantas, 59,6%".
  //
  // Los cajones se convierten a paquetes-equivalente por peso, y en lechuga un paquete es
  // una planta: ese equivalente son plantas cosechadas y se restan del descarte.
  // (se define más abajo, después de eqCajones: necesita la equivalencia de los cajones)
  const esRucula = lote.variedad.toLowerCase().includes('rucula') || lote.variedad.toLowerCase().includes('rúcula');

  // Para rúcula: paquetes estimados = plantas / plantasPorPaqueteManual
  const paquetesEstimados = esRucula && plantasDeEstaTanda > 0 ? Math.round(plantasDeEstaTanda / plantasPorPaqueteManual) : 0;
  // Los cajones, convertidos a paquetes-equivalente por peso. Ver lib/cosechaCajones.ts.
  // En lechuga el paquete ES la planta, así que el pesaje testigo de la cosecha por
  // planta sirve igual para convertir los cajones. Sin esto, la conversión en lechuga
  // usaría el peso de referencia del cultivo teniendo el de hoy a mano.
  const pesoTestigoGr = esPorPaquete ? pesoPaqGr : pesoGr;
  // El mismo control que despues dispara el mail, mostrado aca mientras se carga: si el
  // numero esta mal tipeado se corrige ahora, y si es real el que cosecho se entera antes
  // que por un mail. Una sola fuente para los dos limites (lib/avisoPesoLechuga.ts).
  const pesoFuera = pesoLechugaFueraDeRango(lote.variedad, pesoTestigoGr);

  const eqCajones = useMemo(
    () => equivalenciaDeCajones({ variedad: lote.variedad, cajones, kgPorCajon, pesoPaqueteGr: pesoTestigoGr }),
    [lote.variedad, cajones, kgPorCajon, pesoTestigoGr],
  );
  // Lo que de verdad salió del lote, en una sola unidad.
  const unidadesTotales = paquetes + eqCajones.paquetesEquivalentes;

  // En lechuga un paquete es una planta, así que el equivalente de los cajones son
  // plantas cosechadas: se restan del descarte en vez de contarse como pérdida.
  const plantasEnCajones = !esPorPaquete ? eqCajones.paquetesEquivalentes : 0;
  const descarteAuto = useMemo(
    () => !esPorPaquete ? Math.max(0, plantasDeEstaTanda - plantas - plantasEnCajones) : 0,
    [esPorPaquete, plantasDeEstaTanda, plantas, plantasEnCajones],
  );

  // Plantas/paquete sobre el TOTAL, no solo sobre los paquetes armados.
  //
  // Si se dividieran todas las plantas del lote por los paquetes reales, una cosecha que salió
  // mitad en cajones mostraría el doble de plantas por paquete — y esa es justo la alerta que
  // frena la carga cuando pasa de 4. El cajón también lleva plantas: entra en el divisor.
  const plantasPorPaqReal = useMemo(
    () => esPorPaquete && unidadesTotales > 0 ? Math.round((plantasDeEstaTanda / unidadesTotales) * 10) / 10 : 0,
    [esPorPaquete, plantasDeEstaTanda, unidadesTotales],
  );

  // Alertas de calidad — mismo umbral que el Panel ("Desvíos y calidad de cosecha"):
  // lechuga con descarte > 5% de la cosecha del lote, o rúcula armada a más de 3
  // plantas por paquete.
  const descartePct = plantasDeEstaTanda > 0 ? Math.round((descarteAuto / plantasDeEstaTanda) * 1000) / 10 : 0;
  const descarteAlto = !esPorPaquete && plantasDeEstaTanda > 0 && descarteAuto / plantasDeEstaTanda > 0.05;
  const densidadAlta = esPorPaquete && esRucula && plantasPorPaqReal > 3;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault(); setLoading(true); setError(null);
    if (!esPorPaquete && plantas <= 0 && cajones <= 0) { setError('Ingresá las plantas cosechadas, los cajones, o las dos cosas'); setLoading(false); return; }
    if (!esPorPaquete && pesoGr <= 0) { setError('Ingresá el pesaje testigo (peso del paquete en gramos)'); setLoading(false); return; }
    if (esPorPaquete && paquetes <= 0 && cajones <= 0) { setError('Ingresá los paquetes armados, los cajones, o las dos cosas'); setLoading(false); return; }
    if (esPorPaquete && pesoPaqGr <= 0) { setError('Ingresá el pesaje testigo (peso del paquete en gramos)'); setLoading(false); return; }
    if (parcial && (plantasQuedan <= 0 || plantasQuedan >= plantasEst)) { setError(`En cosecha parcial, las plantas que quedan deben ser entre 1 y ${plantasEst - 1}`); setLoading(false); return; }
    if (descarteAlto && !window.confirm(`Descarte alto: ${descarteAuto} plantas, ${descartePct}% de la cosecha (más de 5%). ¿Confirmás registrar la cosecha igual?`)) { setLoading(false); return; }
    if (densidadAlta && !window.confirm(`Rúcula armada a ${plantasPorPaqReal} plantas/paquete (más de 3, paquetes más chicos de lo normal). ¿Confirmás registrar la cosecha igual?`)) { setLoading(false); return; }
    try {
      const res = await fetch('/api/lotes/cosecha', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id_lote: lote.id_lote, fecha, es_por_paquete: esPorPaquete,
          plantas_cosechadas: plantas, descarte: descarteAuto,
          peso_muestra_gr: pesoGr, paquetes_armados: paquetes,
          // El ratio MEDIDO (plantas de esta tanda ÷ paquetes armados), no el tipeado arriba.
          // Ese campo es una estimación para saber cuántos paquetes esperar y arranca en 3:
          // guardarlo como "plantas por unidad real" hacía que el dato real no existiera
          // nunca, y si el equipo arma a 2 ninguna estadística podía notarlo.
          plantas_por_paquete: esPorPaquete ? (plantasPorPaqReal > 0 ? plantasPorPaqReal : plantasPorPaqueteManual) : 1,
          peso_muestra_paquete_gr: pesoPaqGr, bandejas_armadas: bandejas,
          cajones_armados: cajones, kg_por_cajon: kgPorCajon,
          tubos_consumidos_bandejas: tubosBandejas, peso_muestra_bandeja_gr: pesoBandGr,
          plantas_estimadas_lote: plantasEst, usuario,
          parcial, plantas_quedan: parcial ? plantasQuedan : 0,
        }),
      });
      if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error || 'Error'); }
      router.push('/cultivos'); router.refresh();
    } catch (err: any) { setError(err.message || 'Error'); setLoading(false); }
  }

  return (
    <form onSubmit={handleSubmit} className="card">
      {error && <div className="alert-box error" style={{ marginBottom: '14px' }}>{error}</div>}
      <div style={{ marginBottom: '14px' }}>
        <label>Fecha de cosecha *</label>
        <input type="date" value={fecha} onChange={(e) => setFecha(e.target.value)} required disabled={loading} style={{ maxWidth: '220px' }} />
      </div>

      {/* Cosecha parcial */}
      <div style={{ background: parcial ? '#eff6ff' : '#f9fafb', border: `1px solid ${parcial ? '#93c5fd' : '#e5e7eb'}`, borderRadius: '8px', padding: '12px 14px', marginBottom: '14px' }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '13px', fontWeight: 600, color: parcial ? '#1e40af' : '#374151' }}>
          <input type="checkbox" checked={parcial} onChange={e => setParcial(e.target.checked)} disabled={loading} style={{ width: '17px', height: '17px' }} />
          Cosecha parcial — queda una parte en la mesada
        </label>
        {parcial && (
          <div style={{ marginTop: '10px' }}>
            <label style={{ fontSize: '12px' }}>Plantas que <strong>quedan</strong> en la mesada (de ~{plantasEst})</label>
            <NumberInput value={plantasQuedan} onChange={setPlantasQuedan} min={0} disabled={loading} placeholder="Ej: 300" />
            <p style={{ margin: '6px 0 0', fontSize: '11px', color: '#6b7280' }}>
              Se cosecha ~{Math.max(0, plantasEst - plantasQuedan)} plantas ahora. El lote sigue activo con {plantasQuedan || 0} plantas para cosechar después.
            </p>
          </div>
        )}
      </div>

      {!esPorPaquete && (
        <div style={{ borderTop: '1px dashed #e5e7eb', paddingTop: '14px' }}>
          <p style={{ margin: '0 0 10px', fontSize: '13px', fontWeight: 600, color: '#4d7c0f' }}>Cosecha por planta</p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '14px' }}>
            <div><label>Plantas cosechadas *</label><NumberInput value={plantas} onChange={setPlantas} min={0} required disabled={loading} /></div>
            <div><label style={{ color: '#dc2626' }}>Pesaje testigo — peso del paquete en gramos *</label><NumberInput value={pesoGr} onChange={setPesoGr} min={0} required disabled={loading} placeholder="Ej: 82" /></div>
          </div>
          <p style={{ margin: '6px 0 0', fontSize: '11px', color: '#6b7280' }}>En lechuga, el paquete es 1 planta — pesá el paquete directamente, no se multiplica por nada.</p>
          {pesoFuera && <AvisoPeso estado={pesoFuera} gramos={pesoTestigoGr} />}
          {(plantas > 0 || cajones > 0) && (
            <div style={{ marginTop: '12px', padding: '10px 12px', background: '#f9fafb', borderRadius: '6px', fontSize: '12px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}><span style={{ color: '#6b7280' }}>Plantas estimadas</span><span>{plantasEst}</span></div>
              {parcialValida && (
                <div style={{ display: 'flex', justifyContent: 'space-between', color: '#1e40af' }}>
                  <span>Se bajan de la mesada ahora</span><span>{plantasDeEstaTanda}</span>
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'space-between' }}><span style={{ color: '#6b7280' }}>Plantas cosechadas</span><span>{plantas}</span></div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 500, paddingTop: '6px', borderTop: '1px solid #e5e7eb', marginTop: '6px', color: descarteAuto > 0 ? '#dc2626' : '#059669' }}>
                <span>Descarte automático{parcialValida ? ' (sobre esta tanda)' : ''}</span><span>{descarteAuto}</span>
              </div>
              {/* Se dice por qué el descarte bajó. Sin esto, el número cambia al cargar
                  cajones y no hay forma de saber si eso estuvo bien. */}
              {plantasEnCajones > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', color: '#92400e', fontSize: '11.5px' }}>
                  <span>A cajones a granel (no es descarte)</span><span>{plantasEnCajones}</span>
                </div>
              )}
            </div>
          )}
          {/* ── Cajones a granel, también en lechuga ──────────────────────────────────
              Este bloque existía solo para rúcula. En lechuga, lo que se usaba para armar
              cajones había que cargarlo como plantas cosechadas —y entonces el peso y los
              paquetes quedaban mal— o no cargarlo, y entonces figuraba como descarte.
              Leo lo describió exacto: 63 en paquete, el resto a cajones, "descarte 93
              plantas, 59,6%". Cargándolos acá salen del descarte y entran al stock. */}
          <div style={{ marginTop: '14px', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '8px', padding: '12px 14px' }}>
            <p style={{ margin: '0 0 8px', fontSize: '12px', fontWeight: 700, color: '#92400e' }}>
              ¿Salió algo en cajones a granel?
              <span style={{ fontWeight: 400, color: '#b45309' }}> — dejalo en cero si todo fue a paquete</span>
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '12px' }}>
              <div><label>Cajones armados</label><NumberInput value={cajones} onChange={setCajones} min={0} disabled={loading} /></div>
              <div><label>Kg por cajón</label><NumberInput value={kgPorCajon} onChange={setKgPorCajon} min={0} disabled={loading} /></div>
            </div>
            {cajones > 0 && (
              <div style={{ marginTop: '10px', fontSize: '12px', color: '#92400e' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>{cajones} cajón(es) × {kgPorCajon} kg</span>
                  <strong>{eqCajones.kgTotales.toLocaleString('es-AR')} kg</strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', paddingTop: '5px', borderTop: '1px solid #fde68a', marginTop: '5px' }}>
                  <span>Equivalen a</span>
                  <strong>{eqCajones.paquetesEquivalentes.toLocaleString('es-AR')} plantas</strong>
                </div>
                <p style={{ margin: '6px 0 0', fontSize: '10.5px', lineHeight: 1.45 }}>
                  Calculado con {eqCajones.gramosPorPaquete} g por planta ({eqCajones.origenPeso}).
                  {eqCajones.origenPeso === 'referencia del cultivo'
                    ? ' Cargá el pesaje testigo de arriba y el número se ajusta al peso de hoy.'
                    : ''}
                  {' '}Esas plantas salen del descarte y entran al stock de cámara.
                </p>
              </div>
            )}
          </div>

          {descarteAlto && (
            <div style={{ marginTop: '10px', background: '#fef2f2', border: '1px solid #fecaca', borderRadius: '6px', padding: '10px 12px', fontSize: '12px', color: '#7f1d1d', fontWeight: 600 }}>
              ⚠️ Descarte alto: {descarteAuto} plantas, {descartePct}% de la cosecha (más de 5%) — va a quedar marcado en Alertas del panel.
            </div>
          )}
        </div>
      )}

      {esPorPaquete && (
        <div style={{ borderTop: '1px dashed #e5e7eb', paddingTop: '14px' }}>
          <p style={{ margin: '0 0 10px', fontSize: '13px', fontWeight: 600, color: '#166534' }}>Destino paquetes</p>

          {/* Plantas/paquete editable — default 3 */}
          <div style={{ background: '#f0fdf4', border: '1px solid #86efac', borderRadius: '8px', padding: '12px 14px', marginBottom: '14px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '16px', flexWrap: 'wrap' }}>
              <div>
                <p style={{ margin: '0 0 2px', fontSize: '12px', fontWeight: 600, color: '#166534' }}>Plantas por paquete</p>
                <p style={{ margin: 0, fontSize: '11px', color: '#6b7280' }}>
                  Lote: ~{plantasEst.toLocaleString('es-AR')} plantas
                  {paquetesEstimados > 0 && <span style={{ color: '#166534', fontWeight: 600 }}> → ~{paquetesEstimados.toLocaleString('es-AR')} paquetes estimados</span>}
                </p>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <label style={{ fontSize: '12px', color: '#6b7280', margin: 0 }}>plantas/paq:</label>
                <div style={{ width: '80px' }}>
                  <NumberInput value={plantasPorPaqueteManual} onChange={setPlantasPorPaqueteManual} min={1} disabled={loading} />
                </div>
              </div>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '14px' }}>
            <div><label>Paquetes armados (real) *</label><NumberInput value={paquetes} onChange={setPaquetes} min={0} required disabled={loading} /></div>
            <div>
              <label style={{ color: '#dc2626' }}>Pesaje testigo — peso del paquete en gramos *</label>
              <NumberInput value={pesoPaqGr} onChange={setPesoPaqGr} min={0} required disabled={loading} placeholder="Ej: 210" />
            </div>
          </div>
          <p style={{ margin: '6px 0 0', fontSize: '11px', color: '#6b7280' }}>Pesá el paquete armado directamente en la balanza — es el peso final, no se multiplica por la cantidad de plantas por paquete.</p>
          {pesoFuera && <AvisoPeso estado={pesoFuera} gramos={pesoTestigoGr} />}

          {/* ── Cajones ───────────────────────────────────────────────────────────────
              Van en la misma tanda que los paquetes, no en una carga aparte: es la misma
              cosecha del mismo lote saliendo de dos formas. Se convierten a paquetes-
              equivalente por peso para que el stock de cámara y las estadísticas sigan
              hablando en una sola unidad. */}
          <div style={{ marginTop: '14px', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '8px', padding: '12px 14px' }}>
            <p style={{ margin: '0 0 8px', fontSize: '12px', fontWeight: 700, color: '#92400e' }}>
              ¿Salió algo en cajones?
              <span style={{ fontWeight: 400, color: '#b45309' }}> — dejalo en cero si todo fue a paquete</span>
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '12px' }}>
              <div><label>Cajones armados</label><NumberInput value={cajones} onChange={setCajones} min={0} disabled={loading} /></div>
              <div><label>Kg por cajón</label><NumberInput value={kgPorCajon} onChange={setKgPorCajon} min={0} disabled={loading} /></div>
            </div>
            {cajones > 0 && (
              <div style={{ marginTop: '10px', fontSize: '12px', color: '#92400e' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>{cajones} cajón(es) × {kgPorCajon} kg</span>
                  <strong>{eqCajones.kgTotales.toLocaleString('es-AR')} kg</strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', paddingTop: '5px', borderTop: '1px solid #fde68a', marginTop: '5px' }}>
                  <span>Equivalen a</span>
                  <strong>{eqCajones.paquetesEquivalentes.toLocaleString('es-AR')} paquetes</strong>
                </div>
                {/* El total no dice si la cuenta tiene sentido; el por-cajón sí. "Un cajón ≈
                    24 paquetes" se chequea de memoria contra lo que se acaba de armar. */}
                {cajones > 0 && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 600 }}>
                    <span>O sea, 1 cajón ≈</span>
                    <strong>{Math.round(eqCajones.paquetesEquivalentes / cajones)} paquetes</strong>
                  </div>
                )}
                <p style={{ margin: '6px 0 0', fontSize: '10.5px', lineHeight: 1.45 }}>
                  Calculado con {eqCajones.gramosPorPaquete} g por paquete ({eqCajones.origenPeso}).
                  {eqCajones.origenPeso === 'referencia del cultivo'
                    ? ' Cargá el pesaje testigo de arriba y el número se ajusta al peso de hoy.'
                    : ''}
                  {' '}Se guardan como paquetes para que el stock de cámara y las estadísticas queden en una sola unidad; los
                  cajones quedan registrados igual.
                </p>
              </div>
            )}
          </div>

          {unidadesTotales > 0 && (
            <div style={{ marginTop: '12px', padding: '10px 12px', background: '#f0fdf4', borderRadius: '6px', fontSize: '12px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}><span style={{ color: '#6b7280' }}>Plantas del lote</span><span>{plantasEst.toLocaleString('es-AR')}</span></div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}><span style={{ color: '#6b7280' }}>Paquetes armados</span><span>{paquetes}</span></div>
              {eqCajones.paquetesEquivalentes > 0 && (
                <>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}><span style={{ color: '#6b7280' }}>En cajones (equivalente)</span><span>{eqCajones.paquetesEquivalentes}</span></div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 600 }}><span style={{ color: '#6b7280' }}>Total que entra a cámara</span><span>{unidadesTotales}</span></div>
                </>
              )}
              <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 500, paddingTop: '6px', borderTop: '1px solid #e5e7eb', marginTop: '6px', color: '#166534' }}>
                <span>Plantas/paquete configurado</span>
                <span>{plantasPorPaqueteManual} {plantasPorPaqReal !== plantasPorPaqueteManual && <span style={{ color: '#9ca3af' }}>(real: {plantasPorPaqReal})</span>}</span>
              </div>
            </div>
          )}
          {densidadAlta && (
            <div style={{ marginTop: '10px', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '6px', padding: '10px 12px', fontSize: '12px', color: '#78350f', fontWeight: 600 }}>
              ⚠️ {plantasPorPaqReal} plantas por paquete{parcialValida ? ` (${plantasDeEstaTanda} plantas de esta tanda ÷ ${paquetes} paquetes)` : ''} (más de 3) — paquetes más chicos de lo normal, va a quedar marcado en Alertas del panel.
            </div>
          )}

          {esRucula && (
            <div style={{ borderTop: '1px dashed #e5e7eb', paddingTop: '14px', marginTop: '14px' }}>
              <p style={{ margin: '0 0 4px', fontSize: '13px', fontWeight: 600, color: '#166534' }}>Destino bandejas — opcional</p>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '14px' }}>
                <div><label>Bandejas armadas</label><NumberInput value={bandejas} onChange={setBandejas} min={0} disabled={loading} /></div>
                <div><label>Tubos consumidos</label><NumberInput value={tubosBandejas} onChange={setTubosBandejas} min={0} disabled={loading} /></div>
                <div><label>Peso muestra bandeja (gramos) — opcional</label><NumberInput value={pesoBandGr} onChange={setPesoBandGr} min={0} disabled={loading} placeholder="Ej: 120" /></div>
              </div>
            </div>
          )}
        </div>
      )}

      <div style={{ display: 'flex', gap: '8px', marginTop: '20px' }}>
        <button type="submit" className="btn" disabled={loading}>{loading ? 'Guardando…' : 'Registrar cosecha'}</button>
        <button type="button" className="btn secondary" onClick={() => router.push('/cultivos')} disabled={loading}>Cancelar</button>
      </div>
    </form>
  );
}

// El cartel de peso fuera de rango. Avisa, no frena: la planta ya está cosechada, y una
// pantalla que no deja cargar lo que de verdad pasó termina en datos inventados para poder
// seguir. El mail sale igual al guardar (lib/avisoPesoLechuga.ts).
function AvisoPeso({ estado, gramos }: { estado: 'chica' | 'pasada'; gramos: number }) {
  const chica = estado === 'chica';
  return (
    <div style={{
      marginTop: '8px', padding: '9px 11px', borderRadius: '7px',
      background: chica ? '#fffbeb' : '#fef2f2',
      border: `1px solid ${chica ? '#fde68a' : '#fecaca'}`,
    }}>
      <p style={{ margin: 0, fontSize: '12.5px', fontWeight: 700, color: chica ? '#b45309' : '#991b1b' }}>
        {chica ? `Lechuga chica: ${gramos} g` : `Lechuga pasada: ${gramos} g`}
      </p>
      <p style={{ margin: '2px 0 0', fontSize: '11.5px', color: '#6b7280', lineHeight: 1.5 }}>
        El rango es {PESO_LECHUGA_MIN_GR} a {PESO_LECHUGA_MAX_GR} g por planta. Se puede guardar igual,
        pero al confirmar les llega un mail a todos.
      </p>
    </div>
  );
}
