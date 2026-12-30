'use client';
import { Fragment, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { sugerirCombinaciones, toleranciaDe, estaImpaga } from '@/lib/conciliacionCobro';
import { cuentasElegibles, cuentaSugerida, cantidadPreferidas, cuentasDeRetencion } from '@/lib/cuentasCobro';
import AjustarFactura from '@/components/AjustarFactura';
import { retencionDesdeImporte, cuentaParaRetencion } from '@/lib/retenciones';
import { diferenciaDeCobro, importeQueCancela, advertenciaDeCobro } from '@/lib/controlCobro';
import CobroEnPartes, { chequearPartes, type ParteUI } from '@/components/CobroEnPartes';

interface ClienteOpt {
  id_control: string;
  nombre: string;
  // % que este cliente retiene al pagar (Admin → Clientes de venta). Sirve para proponer
  // la retención sola, igual que en la bandeja.
  retencionPct?: number;
}
interface CobroFila {
  id_cobro: string; cliente: string; fecha: string; importe: number;
  numero_recibo: string; transaccionid: string; estado: string; observacion: string;
  // Cuándo se cargó desde la app, que no es lo mismo que la fecha del cobro: un cobro de
  // ayer se puede registrar hoy, y lo que se quiere ver al terminar es lo cargado HOY.
  fecha_registro?: string;
}

const inputStyle: React.CSSProperties = {
  fontSize: '12.5px', padding: '5px 7px', border: '1px solid #d1d5db', borderRadius: '5px', width: '100%',
};
const labelStyle: React.CSSProperties = { fontSize: '10.5px', color: '#6b7280', fontWeight: 600, display: 'block', marginBottom: '2px' };
const fmtDia = (f: string) => { const [y, m, d] = String(f || '').split('-'); return d ? `${d}/${m}/${y}` : '—'; };
const fmt$ = (n: number) => '$' + Math.round(n).toLocaleString('es-AR');
const diasDesde = (f: string) => Math.round((Date.now() - new Date(f + 'T12:00:00').getTime()) / 86400000);

// ── Las CUATRO marcas, no una ───────────────────────────────────────────────────────
//
// Este tipo declaraba solo `yaCobrada`, y el endpoint devuelve cuatro: también `cubierta`
// (los cobros que el cliente tiene en Xubio alcanzan a taparla), `saldadaManual` (se dio por
// saldada a mano) e `imputadaManual`.
//
// Como el tipo no las nombraba, la lista de acá arriba mostraba como ABIERTA una factura
// que el panel de abajo —que sí mira las cuatro— contaba como cobrada. La misma pantalla
// decía dos cosas distintas del mismo cliente.
//
// Los datos siempre llegaron: lo que faltaba era mirarlos. Ahora se usa `estaImpaga`, la
// misma función con la que se decide qué reclamar y qué ofrecer al imputar.
interface FacturaCliente {
  numero: string; fecha: string; importe: number;
  yaCobrada: boolean;
  cubierta?: boolean;
  // Por qué figura cerrada, con fecha, importe, recibo y quién lo cargó. Lo arma el
  // endpoint de facturas (ver cierresDeCobrosApp).
  cerradaPor?: { via: string; fecha: string; detalle: string; idCobro?: string; transaccionid?: string };
  // El aviso de pago que respalda ese cobro: el mail del cliente con su comprobante.
  avisoDePago?: { idItem: string; adjuntos: string[]; fecha: string; remitente: string } | null;
  // El cobro de Xubio al que está imputada, cuando lo está. Permite decir a cuál, que es
  // lo que sigue a "imputada".
  imputadaA?: string;
  saldadaManual?: boolean;
  imputadaManual?: boolean;
}


// Diagnóstico + carga de cobros. El diagnóstico va primero a propósito: hasta no verlo en
// verde no se sabe si las credenciales y las cuentas están bien, y el primer cobro no es
// el momento de descubrirlo.
export default function RegistrarCobro({ clientes, cobros, cuentasIniciales = [], errorCuentas = null, ultimaCuentaPorCliente = {}, actualizadoXubio = '' }: {
  clientes: ClienteOpt[]; cobros: CobroFila[];
  cuentasIniciales?: { id: number; nombre: string }[];
  errorCuentas?: string | null;
  // Dónde entró la plata de cada cliente la última vez, sacado de las cobranzas que ya
  // están en Xubio. La bandeja ya lo usaba; acá había que elegir la cuenta a mano en cada
  // cobro, que es una decisión ya tomada y es justo el campo donde equivocarse manda la
  // plata a la cuenta que no es.
  ultimaCuentaPorCliente?: Record<string, string>;
  // Hasta cuándo llegan los datos de Xubio que mira esta pantalla. La lista de facturas no
  // sale de Xubio en vivo: sale de la foto que trae el cron todas las mañanas (ver
  // lib/xubioCache.ts). Una factura emitida hoy no está en esa foto, y sin esta fecha a la
  // vista la lista dice "últimos 365 días" y parece que la factura se perdió.
  actualizadoXubio?: string;
}) {
  const [diag, setDiag] = useState<any>(null);
  const [diagLoading, setDiagLoading] = useState(false);
  const [cuentas, setCuentas] = useState<{ id: number; nombre: string }[]>(cuentasIniciales);
  // Solo las cuentas por las que entra plata de verdad (Brubank, Macro, Caja MQ). El
  // resto de las que devuelve Xubio son cuentas viejas o de otro circuito, y tenerlas en
  // la lista solo agrega chances de imputar a la cuenta equivocada.
  const cuentasOrdenadas = useMemo(() => cuentasElegibles(cuentas), [cuentas]);
  const [avisoCuentas, setAvisoCuentas] = useState<string | null>(null);

  const [cliente, setCliente] = useState('');
  // Si la tocaste a mano, no se pisa. Elegir otro cliente después de haber corregido la
  // cuenta volvería a ponerle la de costumbre y te haría corregirla de nuevo.
  const [cuentaTocada, setCuentaTocada] = useState(false);
  const [fecha, setFecha] = useState(new Date().toISOString().slice(0, 10));
  const [importe, setImporte] = useState('');
  const [cuentaId, setCuentaId] = useState('');
  const [observacion, setObservacion] = useState('');
  // Retención sufrida. Sin esto, un cobro con retención se registraba por el neto y la
  // factura quedaba figurando impaga para siempre por el monto retenido — la deuda se
  // llenaba de saldos de monedas que nadie va a cobrar nunca.
  const [retencion, setRetencion] = useState('');
  const [cuentaRet, setCuentaRet] = useState('');
  // Cobro que entra en varias fechas: un cheque a 30 días, o media entrega ahora y la otra
  // mitad después. `fecha` sigue siendo la del cobro cuando entra de una sola vez.
  const [enPartes, setEnPartes] = useState(false);
  const [partes, setPartes] = useState<ParteUI[]>([]);
  const [verTodasCuentasRet, setVerTodasCuentasRet] = useState(false);
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState<{ t: 'ok' | 'err'; s: string } | null>(null);
  const [filas, setFilas] = useState(cobros);
  // Lo que se mira después de registrar un cobro es si ESE cobro salió. Los de la semana
  // pasada ya se miraron el día que se cargaron: quedan atrás de un click.
  const [verViejos, setVerViejos] = useState(false);

  // Facturas del cliente elegido, para tildar cuáles cubre el cobro.
  const [facturas, setFacturas] = useState<FacturaCliente[]>([]);
  const [diasVentana, setDiasVentana] = useState(365);
  const [facturasLoading, setFacturasLoading] = useState(false);
  const [facturasError, setFacturasError] = useState<string | null>(null);
  const [elegidas, setElegidas] = useState<string[]>([]);
  const [importeTocado, setImporteTocado] = useState(false);
  // Qué factura se está corrigiendo, si alguna.
  const [ajustando, setAjustando] = useState<string | null>(null);

  // La cuenta a la que ese cliente pagó la última vez, resuelta contra las cuentas reales
  // de Xubio. Mismo criterio que la bandeja: el nombre guardado no es un id, así que hay
  // que mapearlo.
  function cuentaDeCostumbre(id: string): string {
    if (!id) return '';
    // Un cliente nuevo paga a Brubank: sin nombre, cuentaSugerida devuelve la primera de
    // CUENTAS_COBRO.
    const c = cuentaSugerida(cuentas, ultimaCuentaPorCliente[id] || '');
    return c ? String(c.id) : '';
  }

  async function cambiarCliente(idControl: string) {
    setCliente(idControl);
    // Se preselecciona la de siempre, pero queda editable y el cartelito de abajo dice de
    // dónde salió: una cuenta que aparece sola y sin explicación se confirma sin mirarla.
    if (!cuentaTocada) {
      const costumbre = cuentaDeCostumbre(idControl);
      if (costumbre) setCuentaId(costumbre);
    }
    setFacturas([]); setElegidas([]); setFacturasError(null);
    setImporte(''); setImporteTocado(false);
    // Cada cliente retiene un porcentaje distinto (o ninguno): dejar el número del cliente
    // anterior es peor que dejarlo vacío.
    setRetencion('');
    if (!idControl) return;
    await cargarFacturas(idControl);
  }

  // Separada de cambiarCliente porque también se llama después de refrescar la caché de
  // Xubio: ahí el cliente es el mismo y lo único que cambió es lo que hay para mostrar.
  async function cargarFacturas(idControl: string) {
    setFacturasError(null);
    setFacturasLoading(true);
    try {
      const r = await fetch(`/api/cobranzas/facturas?id_control=${encodeURIComponent(idControl)}`);
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'No se pudieron traer las facturas');
      setFacturas(j.facturas || []);
      setDiasVentana(Number(j.dias) || 365);
      // La ventana la decide la API (365 días). La pantalla decía 120 y era mentira: hacía
      // creer que faltaban facturas por estar fuera de rango cuando el rango era otro.
      // Si no hay ninguna, decir también de cuándo son los datos: sin eso, el que acaba de
      // facturarle a ese cliente concluye que la factura no se emitió.
      if (!(j.facturas || []).length) {
        setFacturasError(`Este cliente no tiene facturas en los últimos ${Number(j.dias) || 365} días`
          + `${actualizadoXubio ? `, según los datos de Xubio al ${actualizadoXubio}` : ''}.`
          + ' Si facturaste hoy, traé lo último de Xubio con el botón de arriba de Cobranzas.');
      }
    } catch (e: any) {
      setFacturasError(e.message || 'No se pudieron traer las facturas');
    }
    setFacturasLoading(false);
  }

  // Traer lo último de Xubio sin salir de acá y volver a cargar las facturas del cliente.
  //
  // El botón ya existía, pero arriba de todo en Cobranzas, a varias pantallas de scroll de
  // donde aparece el problema. El que acaba de facturar y no ve la factura está mirando
  // ESTA lista: la salida tiene que estar acá.
  const [refrescando, setRefrescando] = useState(false);
  const router = useRouter();

  // ── Traer lo de hoy tiene que refrescar TODA la página, no esta lista sola ────────
  //
  // El botón vuelve a pedirle a Xubio y reescribe la caché (XubioComprobantes y
  // XubioCobranzas), pero después solo recargaba las facturas de este cliente. Todo el
  // resto de Cobranzas —y en particular «Cobranzas del mes»— se dibuja en el servidor al
  // cargar la página, leyendo esas mismas hojas. O sea que el dato ya estaba actualizado y
  // la pantalla seguía mostrando la foto vieja.
  //
  // Pasó el 14-dic-2026: se mandaron a Xubio dos cobros trabados, quedaron bien guardados,
  // y en Cobranzas del mes no aparecían. Apretar «traer lo de hoy» tampoco los mostraba.
  // `router.refresh()` vuelve a correr los componentes de servidor sin perder lo que haya
  // escrito en el formulario.
  async function refrescarXubio() {
    setRefrescando(true);
    try {
      const r = await fetch('/api/cron/xubio-diario');
      if (!r.ok) throw new Error((await r.json().catch(() => ({})))?.error || 'No se pudo traer de Xubio.');
      if (cliente) await cargarFacturas(cliente);
      router.refresh();
    } catch (e: any) {
      setFacturasError(e?.message || 'No se pudo traer de Xubio.');
    }
    setRefrescando(false);
  }

  // Tildar facturas completa el importe solo (las elegidas menos la retención), salvo que ya lo
  // hayan escrito a mano: un cobro puede ser parcial o incluir algo que no está en la lista.
  function toggleFactura(numero: string) {
    const nuevas = elegidas.includes(numero) ? elegidas.filter((n) => n !== numero) : [...elegidas, numero];
    setElegidas(nuevas);
    if (!importeTocado) {
      const total = facturas.filter((f) => nuevas.includes(f.numero)).reduce((a, f) => a + f.importe, 0);
      setImporte(total > 0 ? String(importeQueCancela(total, retencion)) : '');
    }
  }

  // El importe es lo que entró al banco. Si lo completó la app, al poner la retención tiene
  // que bajar: dejarlo en el total sumaba la retención arriba (La Reina, CO-00048).
  function cambiarRetencion(v: string) {
    setRetencion(v);
    if (!importeTocado && totalElegido > 0) setImporte(String(importeQueCancela(totalElegido, v)));
  }

  // Con el importe completado por la app, el % va sobre lo que va a entrar, no sobre el total.
  function proponerRetencion() {
    const neto = !importeTocado && totalElegido > 0 ? totalElegido / (1 + pctCliente / 100) : Number(importe) || 0;
    cambiarRetencion(String(retencionDesdeImporte(neto, pctCliente)));
  }

  // La cuenta más usada queda elegida de entrada; se puede cambiar, pero el caso normal
  // (entró por Brubank) no obliga a tocar nada.
  useEffect(() => {
    if (!cuentaId && cuentasOrdenadas.length) setCuentaId(String(cuentasOrdenadas[0].id));
  }, [cuentasOrdenadas, cuentaId]);

  // Siempre ganancias, que es la única retención que aplica hoy. El desplegable queda por
  // si alguna vez hay otra, pero en el caso normal no hay que elegir nada.
  const cuentasRet = useMemo(() => cuentasDeRetencion(cuentas), [cuentas]);
  useEffect(() => {
    if (!cuentaRet) {
      const c = cuentaParaRetencion(cuentas);
      if (c) setCuentaRet(String(c.id));
    }
  }, [cuentas, cuentaRet]);

  // Combinaciones de facturas que dan ese importe. Se calculan cuando el importe se escribió
  // a mano — que es el caso real: entró una transferencia y hay que averiguar qué cancela.
  const sugerencias = useMemo(() => {
    const monto = Math.round(Number(importe) || 0);
    if (!importeTocado || !(monto > 0) || !facturas.length) return [];
    // Las facturas se cancelan por lo que entró más lo retenido.
    return sugerirCombinaciones(facturas, monto + Math.round(Number(retencion) || 0));
  }, [importe, retencion, importeTocado, facturas]);

  function aplicarSugerencia(numeros: string[]) {
    setElegidas(numeros);
  }

  const pctCliente = Number(clientes.find((c) => c.id_control === cliente)?.retencionPct) || 0;
  const totalElegido = facturas.filter((f) => elegidas.includes(f.numero)).reduce((a, f) => a + f.importe, 0);
  const difImporte = diferenciaDeCobro(importe, retencion, totalElegido);

  async function correrDiagnostico() {
    setDiagLoading(true); setDiag(null);
    try {
      const r = await fetch('/api/cobranzas/diagnostico');
      const j = await r.json();
      setDiag(j);
      if (Array.isArray(j.cuentas)) setCuentas(j.cuentas);
      setAvisoCuentas(j.avisoCuentas || null);
    } catch (e: any) {
      setDiag({ ok: false, pasos: [{ paso: 'Conexión', ok: false, detalle: e.message || 'error' }] });
    }
    setDiagLoading(false);
  }

  async function registrar() {
    if (!cliente || !(Number(importe) > 0) || !cuentaId) {
      setMsg({ t: 'err', s: 'Completá cliente, importe y cuenta.' }); return;
    }
    if (Number(retencion) > 0 && !Number(cuentaRet)) {
      setMsg({ t: 'err', s: 'Elegí a qué cuenta va la retención.' }); return;
    }
    const nombre = clientes.find((c) => c.id_control === cliente)?.nombre || '';
    const cuentaNom = cuentas.find((c) => String(c.id) === cuentaId)?.nombre || '';
    const retTxt = Number(retencion) > 0
      ? `\nRetención: $${Number(retencion).toLocaleString('es-AR')} — cancela $${(Math.round(Number(importe)) + Math.round(Number(retencion))).toLocaleString('es-AR')} de facturas.`
      : '';
    const chk = enPartes ? chequearPartes(Number(importe), partes) : null;
    if (chk?.error) { setMsg({ t: 'err', s: chk.error }); return; }
    const cuandoTxt = chk
      ? `que entra en ${chk.lista.length} veces: ${chk.lista.map((x) => `${fmtDia(x.fecha)} $${x.importe.toLocaleString('es-AR')}`).join(' · ')}`
      : `con fecha ${fmtDia(fecha)}`;
    // Dice lo que de verdad pasa: el cobro queda registrado ya y el comprobante en Xubio
    // sale en la tanda de la noche. Decía "se va a registrar en Xubio" cuando el camino
    // diferido ya era el normal, y eso hacía buscar en Xubio un recibo que no estaba.
    const ojo = advertenciaDeCobro({ importe, retencion, facturas: totalElegido, pctRetencion: pctCliente });
    if (!confirm(`${ojo ? `${ojo}\n\n` : ''}Se va a registrar un cobro de $${Number(importe).toLocaleString('es-AR')} de ${nombre}, en ${cuentaNom}, ${cuandoTxt}.${retTxt}\n\nLa factura queda cobrada ya. El comprobante en Xubio sale en la tanda de esta noche.\n\nEsto impacta en la contabilidad. ¿Confirmás?`)) return;

    setLoading(true); setMsg(null);
    try {
      const r = await fetch('/api/cobranzas/cobro', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id_control: cliente, fecha, importe: Number(importe), cuentaId: Number(cuentaId),
          observacion, comprobantes: elegidas,
          ...(enPartes ? { partes: chequearPartes(Number(importe), partes).lista } : {}),
          retencion: Number(retencion) || 0,
        }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'Error al registrar');
      setMsg({
        t: 'ok',
        s: j.pendienteXubio
          ? `✓ Cobro registrado${j.partes > 1 ? ` en ${j.partes} partes` : ''}. La factura ya figura cobrada; el comprobante sale a Xubio esta noche. Recargando…`
          : `✓ Registrado en Xubio${j.partes > 1 ? ` en ${j.partes} partes` : ''}${j.numeroRecibo ? ` — recibo ${j.numeroRecibo}` : ''}. Recargando…`,
      });
      setFilas((p) => [{
        id_cobro: j.id_cobro, cliente: nombre, fecha, importe: Number(importe),
        numero_recibo: j.numeroRecibo || '', transaccionid: String(j.transaccionid || ''),
        // El estado que devolvió el servidor, no uno fijo: marcar 'registrado' un cobro que
        // todavía no llegó a Xubio es justo la confusión que el estado existe para evitar.
        estado: j.pendienteXubio ? 'pendiente_xubio' : 'registrado', observacion,
      }, ...p]);
      setTimeout(() => window.location.reload(), 1800);
    } catch (e: any) {
      setMsg({ t: 'err', s: e.message || 'Error al registrar' });
      setLoading(false);
    }
  }

  async function anular(c: CobroFila) {
    if (!confirm(`Se va a BORRAR de Xubio el cobro de ${c.cliente} por $${Number(c.importe).toLocaleString('es-AR')}. ¿Confirmás?`)) return;
    setLoading(true); setMsg(null);
    try {
      const r = await fetch('/api/cobranzas/cobro', {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id_cobro: c.id_cobro }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'Error al anular');
      setMsg({ t: 'ok', s: '✓ Anulado en Xubio. Recargando…' });
      setTimeout(() => window.location.reload(), 1500);
    } catch (e: any) {
      setMsg({ t: 'err', s: e.message || 'Error al anular' });
      setLoading(false);
    }
  }

  return (
    <div>
      <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', marginBottom: '10px' }}>
        <button onClick={correrDiagnostico} disabled={diagLoading}
          style={{ fontSize: '11.5px', padding: '5px 13px', background: '#f3f4f6', color: '#374151', border: '1px solid #e5e7eb', borderRadius: '5px', cursor: 'pointer', fontWeight: 600 }}>
          {diagLoading ? 'Probando…' : '🔌 Probar conexión con Xubio'}
        </button>
        <span style={{ fontSize: '10.5px', color: '#9ca3af' }}>No escribe nada — solo lee. Sirve para ver dónde falla si algo no anda.</span>
      </div>

      {diag && (
        <div style={{ marginBottom: '12px', fontSize: '12px', background: '#f9fafb', border: '1px solid #e5e7eb', borderRadius: '8px', padding: '10px 12px' }}>
          {(diag.pasos || []).map((p: any, i: number) => (
            <p key={i} style={{ margin: '0 0 3px', color: p.ok ? '#166534' : '#dc2626' }}>
              {p.ok ? '✓' : '✕'} <strong>{p.paso}</strong> — {p.detalle}
            </p>
          ))}
          {avisoCuentas && (
            <p style={{ margin: '6px 0 0', color: '#92400e', background: '#fffbeb', padding: '6px 8px', borderRadius: '5px', lineHeight: 1.45 }}>
              ⚠ {avisoCuentas}
            </p>
          )}
        </div>
      )}

      {cuentas.length === 0 && (
        <p style={{ margin: '0 0 10px', fontSize: '12px', color: '#dc2626', background: '#fef2f2', padding: '8px 10px', borderRadius: '6px' }}>
          No se pudieron traer las cuentas de Xubio{errorCuentas ? `: ${errorCuentas}` : ''}. Sin cuentas no se puede imputar un cobro — probá el diagnóstico de arriba para ver dónde falla.
        </p>
      )}

      {cuentas.length > 0 && (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: '8px' }}>
            <div>
              <label style={labelStyle}>Cliente *</label>
              <select value={cliente} onChange={(e) => cambiarCliente(e.target.value)} disabled={loading} style={inputStyle}>
                <option value="">— Elegir —</option>
                {clientes.map((c) => <option key={c.id_control} value={c.id_control}>{c.nombre}</option>)}
              </select>
            </div>
            <div>
              <label style={labelStyle}>Fecha del cobro *</label>
              <input type="date" value={fecha} onChange={(e) => setFecha(e.target.value)} disabled={loading || enPartes} style={inputStyle} />
              {enPartes && <span style={{ fontSize: '10px', color: '#64748b' }}>La define cada parte</span>}
            </div>
            <div>
              <label style={labelStyle}>Importe *</label>
              <input type="number" min={1} value={importe} onChange={(e) => { setImporte(e.target.value); setImporteTocado(true); }} disabled={loading} style={inputStyle} placeholder="0" />
            </div>
            <div>
              <label style={labelStyle}>¿Dónde entró? *</label>
              <select value={cuentaId} onChange={(e) => { setCuentaId(e.target.value); setCuentaTocada(true); }} disabled={loading} style={inputStyle}>
                <option value="">— Elegir cuenta —</option>
                {(() => {
                  // Las de cobro arriba, el resto detrás de un separador: el plan de cuentas
                  // de Xubio trae 78 cuentas y casi todas son de gastos.
                  const nPref = cantidadPreferidas(cuentasOrdenadas);
                  return cuentasOrdenadas.map((c, i) => (
                    <Fragment key={c.id}>
                      {i === nPref && nPref > 0 && <option disabled>──────────</option>}
                      <option value={c.id}>{c.nombre}</option>
                    </Fragment>
                  ));
                })()}
              </select>
              {/* De dónde salió la cuenta que aparece elegida. Una preselección sin
                  explicación se confirma sin mirarla, y acá confirmar la cuenta equivocada
                  manda la plata a otro lado en Xubio. */}
              {cliente && !cuentaTocada && cuentaDeCostumbre(cliente) === cuentaId && cuentaId && (
                <span style={{ fontSize: '10px', color: '#059669', display: 'block', marginTop: '2px' }}>
                  Es la cuenta donde paga este cliente
                </span>
              )}
            </div>
            <div>
              <label style={labelStyle}>Retención sufrida (opcional)</label>
              <div style={{ display: 'flex', gap: '5px' }}>
                <input type="number" value={retencion} onChange={(e) => cambiarRetencion(e.target.value)} disabled={loading}
                  style={{ ...inputStyle, flex: 1 }} placeholder="0" min="0" />
                {pctCliente > 0 && (
                  <button type="button" disabled={loading || !(Number(importe) > 0)}
                    onClick={proponerRetencion}
                    title={`${pctCliente}% del importe, según lo configurado para este cliente`}
                    style={{ fontSize: '11px', fontWeight: 700, padding: '0 8px', background: '#f3f4f6', border: '1px solid #e5e7eb', borderRadius: '5px', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                    {pctCliente}%
                  </button>
                )}
              </div>
              {Number(retencion) > 0 && (
                <p style={{ margin: '3px 0 0', fontSize: '10px', color: '#6b7280' }}>
                  Cancela {fmt$(Math.round(Number(importe) || 0) + Math.round(Number(retencion)))} de facturas.
                </p>
              )}
            </div>
            {Number(retencion) > 0 && (
              <div>
                <label style={labelStyle}>
                  Cuenta de la retención{' '}
                  <button type="button" onClick={() => setVerTodasCuentasRet((v) => !v)}
                    style={{ background: 'none', border: 'none', padding: 0, fontSize: '9.5px', color: '#2563eb', cursor: 'pointer', fontWeight: 700 }}>
                    {verTodasCuentasRet ? '(solo las de retención)' : '(ver todas)'}
                  </button>
                </label>
                <select value={cuentaRet} onChange={(e) => setCuentaRet(e.target.value)} disabled={loading} style={inputStyle}>
                  <option value="">— elegí la cuenta —</option>
                  {(verTodasCuentasRet ? cuentas : cuentasRet).map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
                </select>
              </div>
            )}
            <div style={{ gridColumn: '1 / -1' }}>
              <label style={labelStyle}>Observación (opcional)</label>
              <input value={observacion} onChange={(e) => setObservacion(e.target.value)} disabled={loading} style={inputStyle}
                placeholder="ej: transferencia del 12/09" />
            </div>
          </div>

          {/* Cobro que entra en varias fechas (cheques, pago en partes). Va plegado: es la
              excepción, y una fila de fechas siempre abierta haría dudar de si hay que
              completarla en un cobro normal. */}
          <label style={{ display: 'flex', alignItems: 'center', gap: '6px', margin: '9px 0 0', fontSize: '11.5px', color: '#334155', cursor: 'pointer', fontWeight: 600 }}>
            <input type="checkbox" checked={enPartes} disabled={loading}
              onChange={(e) => {
                setEnPartes(e.target.checked);
                setPartes(e.target.checked ? [{ fecha, importe: '' }, { fecha: '', importe: '' }] : []);
              }} />
            La plata entra en varias fechas (cheques, pago en partes)
          </label>
          {enPartes && (
            <div style={{ marginTop: '7px' }}>
              <CobroEnPartes total={Number(importe) || 0} partes={partes} onChange={setPartes} disabled={loading}
                nota={Number(retencion) > 0 ? 'La retención va entera en la primera.' : ''} />
            </div>
          )}

          {/* Facturas del cliente: de la más reciente a la más vieja. Tildarlas completa el
              importe y además deja asentado en el recibo de Xubio qué cubre el cobro —
              imputar de verdad no se puede por API, esto es lo más cerca que llega. */}
          {cliente && (
            <div style={{ marginTop: '12px' }}>
              {facturasLoading && <p style={{ margin: 0, fontSize: '11.5px', color: '#6b7280' }}>Buscando facturas…</p>}
              {facturasError && <p style={{ margin: 0, fontSize: '11.5px', color: '#b45309' }}>{facturasError}</p>}
              {facturas.length > 0 && (
                <>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap', marginBottom: '5px' }}>
                    <span style={{ fontSize: '11px', fontWeight: 700, color: '#374151' }}>Facturas del cliente</span>
                    <span style={{ fontSize: '10.5px', color: '#9ca3af' }}>últimos {diasVentana} días · tildá las que cubre este cobro</span>
                    {/* De cuándo son los datos, y cómo traer los de hoy. Esta lista sale de
                        la foto que el cron trae a la mañana, no de Xubio en vivo: una
                        factura emitida hoy no está acá hasta mañana, y eso hay que decirlo
                        donde se la busca y no en otra parte de la pantalla. */}
                    <span style={{ fontSize: '10.5px', color: '#9ca3af' }}>
                      · {actualizadoXubio ? `datos de Xubio al ${actualizadoXubio}` : 'datos de Xubio de la última actualización'}
                      {' '}
                      <button type="button" onClick={refrescarXubio} disabled={refrescando || facturasLoading}
                        style={{ fontSize: '10.5px', background: 'none', border: 'none', padding: 0, color: '#2563eb', cursor: 'pointer', fontWeight: 700, textDecoration: 'underline' }}>
                        {refrescando ? 'trayendo…' : '↻ traer lo de hoy'}
                      </button>
                      {refrescando && ' (puede tardar un minuto)'}
                    </span>
                    {elegidas.length > 0 && (
                      <span style={{ marginLeft: 'auto', fontSize: '11.5px', fontWeight: 700, color: '#166534' }}>
                        {elegidas.length} tildada{elegidas.length > 1 ? 's' : ''} · {fmt$(totalElegido)}
                      </span>
                    )}
                  </div>
                  {sugerencias.length > 0 && (
                    <div style={{ marginBottom: '8px', background: '#f5f8ff', border: '1px solid #dbe4fb', borderRadius: '6px', padding: '7px 9px' }}>
                      <p style={{ margin: '0 0 5px', fontSize: '11px', fontWeight: 700, color: '#1e3a8a' }}>
                        Con {fmt$(Math.round(Number(importe) || 0) + Math.round(Number(retencion) || 0))} podrían estar pagando:
                      </p>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                        {sugerencias.map((sg, i) => (
                          <button key={i} type="button" onClick={() => aplicarSugerencia(sg.numeros)} disabled={loading}
                            style={{
                              display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', width: '100%',
                              textAlign: 'left', cursor: 'pointer', fontSize: '11.5px', padding: '4px 7px',
                              background: 'white', border: '1px solid #dbe4fb', borderRadius: '5px', color: '#1f2937',
                            }}>
                            <span style={{ fontWeight: 700 }}>{sg.numeros.length === 1 ? '1 factura' : `${sg.numeros.length} facturas`}</span>
                            {sg.masViejas && (
                              <span title="Las facturas más viejas sin cobrar, sumadas hasta acercarse al importe"
                                style={{ fontSize: '9.5px', fontWeight: 700, padding: '1px 5px', borderRadius: '8px', background: '#fef3c7', color: '#92400e' }}>
                                las más viejas
                              </span>
                            )}
                            {sg.consecutivas && (
                              <span title="Comprobantes seguidos del cliente" style={{ fontSize: '9.5px', fontWeight: 700, padding: '1px 5px', borderRadius: '8px', background: '#ede9fe', color: '#5b21b6' }}>
                                seguidas
                              </span>
                            )}
                            <span style={{ fontFamily: 'monospace', fontSize: '10.5px', color: '#1d4ed8' }}>{sg.numeros.join(' + ')}</span>
                            <span style={{ marginLeft: 'auto', fontWeight: 600 }}>{fmt$(sg.total)}</span>
                            <span style={{ fontSize: '10px', fontWeight: 700, padding: '1px 6px', borderRadius: '8px',
                              background: sg.exacta ? '#dcfce7' : '#fef3c7', color: sg.exacta ? '#166534' : '#92400e' }}>
                              {sg.exacta ? 'exacto' : `${sg.diferencia > 0 ? '+' : '−'}${fmt$(Math.abs(sg.diferencia))}`}
                            </span>
                          </button>
                        ))}
                      </div>
                      <p style={{ margin: '5px 0 0', fontSize: '10px', color: '#6b7280', lineHeight: 1.45 }}>
                        Es una sugerencia: tocá una y quedan tildadas. Se admite hasta {fmt$(toleranciaDe(Math.round(Number(importe) || 0)))} de
                        diferencia, por retenciones o redondeos. Las que ya entraron en un cobro no se proponen, y entre
                        dos opciones iguales se propone primero la más nueva.
                      </p>
                    </div>
                  )}
                  <div style={{ maxHeight: '210px', overflowY: 'auto', border: '1px solid #e5e7eb', borderRadius: '6px' }}>
                    {facturas.map((f) => {
                      const tildada = elegidas.includes(f.numero);
                      // Cerrada por cualquiera de las cuatro vías. Una factura cerrada no se
                      // puede tildar: imputarle un cobro a algo que ya está cobrado lo cuenta
                      // dos veces y deja otra factura abierta tapada.
                      const cerrada = !estaImpaga(f as any);
                      // ── Una "cubierta" se puede tildar igual ──────────────────────────
                      //
                      // Las otras tres marcas son hechos: alguien registró el cobro, lo
                      // imputó o la dio por saldada. "Cubierta" no: es una deducción de la
                      // app repartiendo los cobros de Xubio de la más vieja a la más nueva.
                      //
                      // Bloquear por una deducción es lo peor de los dos mundos: si la app
                      // se equivocó, el que sabe la verdad no puede corregirla desde acá y
                      // tiene que ir a buscar otro camino. Se muestra el cartel y se deja
                      // tildar — el aviso alcanza, el candado sobra.
                      const soloDeducida = cerrada && !f.yaCobrada && !f.imputadaManual && !f.saldadaManual;
                      return (
                        <div key={f.numero}>
                        <label
                          style={{
                            display: 'flex', alignItems: 'center', gap: '8px', padding: '5px 9px',
                            borderBottom: '1px solid #f3f4f6', cursor: 'pointer', fontSize: '12px',
                            background: tildada ? '#f0fdf4' : cerrada ? '#fafafa' : 'white',
                            // La deducida se ve apenas atenuada, no apagada: sigue siendo
                            // una factura con la que se puede operar.
                            opacity: cerrada ? (soloDeducida ? 0.85 : 0.6) : 1,
                          }}>
                          <input type="checkbox" checked={tildada} disabled={loading || (cerrada && !soloDeducida)} onChange={() => toggleFactura(f.numero)} />
                          {/* El número lleva a corregir la factura de verdad —cantidades, y
                              de ahí sale la nota de crédito o la factura extra—. El ✎ de al
                              lado sigue siendo el ajuste a mano, que es otra cosa y se dice
                              en su propio cartel. */}
                          <a href={`/ventas/historial?factura=${encodeURIComponent(f.numero)}`}
                            target="_blank" rel="noreferrer"
                            title="Abrir esta factura en el historial para corregir las cantidades"
                            onClick={(e) => e.stopPropagation()}
                            style={{ fontFamily: 'monospace', fontSize: '11px', color: '#1d4ed8', minWidth: '132px', textDecoration: 'underline' }}>
                            {f.numero}
                          </a>
                          <span style={{ color: '#6b7280', minWidth: '78px' }}>{fmtDia(f.fecha)}</span>
                          <span style={{ color: '#9ca3af', fontSize: '10.5px', minWidth: '52px' }}>{diasDesde(f.fecha)}d</span>
                          {/* ── El importe, y de dónde salió ────────────────────────────
                              Una factura corregida vale menos que lo que dice el comprobante.
                              Mostrar solo el número nuevo hace dudar de si la pantalla se
                              equivocó; mostrar solo el viejo es reclamar plata que ya se
                              acreditó. Van los dos, y el motivo en el título. */}
                          <span style={{ marginLeft: 'auto', fontWeight: 600, textAlign: 'right' }} title={(f as any).correccion || ''}>
                            {(f as any).ajustada && (f as any).importeFactura !== undefined && (
                              <span style={{ color: '#9ca3af', fontWeight: 400, textDecoration: 'line-through', marginRight: '5px' }}>
                                {fmt$((f as any).importeFactura)}
                              </span>
                            )}
                            {fmt$(f.importe)}
                          </span>
                          {/* La NC que la bajó, con su número: cuando alguien discute un
                              importe, lo que necesita es el comprobante, no un adjetivo. */}
                          {((f as any).notasCredito || []).length > 0 && (
                            <span title={(f as any).correccion || ''}
                              style={{ fontSize: '9.5px', background: '#eff6ff', color: '#1e40af', padding: '1px 6px', borderRadius: '8px', fontWeight: 700, whiteSpace: 'nowrap' }}>
                              {((f as any).notasCredito || []).map((n: any) => (n.pago ? 'pago a cuenta' : `NC ${n.numero || 'emitida'}`)).join(', ')}
                            </span>
                          )}
                          {(f as any).ajustada && !((f as any).notasCredito || []).length && (
                            <span title={(f as any).correccion || ''}
                              style={{ fontSize: '9.5px', background: '#fffbeb', color: '#92400e', padding: '1px 6px', borderRadius: '8px', fontWeight: 700, whiteSpace: 'nowrap' }}>
                              corregida en la app
                            </span>
                          )}
                          {/* Corregir el importe sin salir de acá. Es el caso de la factura
                              mal cargada que el cliente pagó bien: mientras el importe esté
                              mal, lo tildado nunca va a coincidir con lo que entró. */}
                          <span
                            role="button"
                            tabIndex={0}
                            title="Corregir el importe de esta factura"
                            onClick={(e) => { e.preventDefault(); e.stopPropagation(); setAjustando(ajustando === f.numero ? null : f.numero); }}
                            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); setAjustando(ajustando === f.numero ? null : f.numero); } }}
                            style={{ color: '#9ca3af', fontSize: '11px', cursor: 'pointer', padding: '0 2px' }}
                          >✎</span>
                          {/* Por qué está cerrada, no solo que lo está. “Cubierta” no es lo
                              mismo que “cobrada”: la primera la dedujo la app repartiendo los
                              cobros de Xubio, y es la que conviene poder discutir. */}
                          {cerrada && (
                            <span
                              title={f.yaCobrada ? 'Ya entró en un cobro registrado desde la app'
                                : f.imputadaManual ? 'Se imputó a mano a un cobro'
                                : f.saldadaManual ? 'Se dio por saldada a mano, sin registrar cobro en Xubio'
                                : 'Los cobros que el cliente tiene en Xubio alcanzan a cubrirla. No es un hecho: lo dedujo la app repartiendo de la más vieja a la más nueva. Abrí "Cobros de este cliente en Xubio" para decir a cuál va de verdad.'}
                              style={{ fontSize: '9.5px', background: '#f3f4f6', color: '#6b7280', padding: '1px 6px', borderRadius: '8px', fontWeight: 700, whiteSpace: 'nowrap' }}>
                              {f.yaCobrada ? 'ya cobrada'
                                : f.imputadaManual ? 'imputada'
                                : f.saldadaManual ? 'saldada a mano'
                                : 'cubierta'}
                            </span>
                          )}
                          {/* ── Cómo se cobró, a la vista ─────────────────────────────
                              Marcos, 10-dic-2026: "dejame ver en los comprobantes pagos a
                              la hora de seleccionar a qué factura se pagó, cómo se cobraron,
                              qué día, etc".

                              Estaba todo en el `title` del cartelito gris: un tooltip que
                              hay que descubrir pasando el mouse por encima de dos palabras.
                              Al que está imputando un cobro le hace falta justamente eso
                              para decidir, así que va escrito. */}
                        </label>
                        {cerrada && (f.cerradaPor?.detalle || f.avisoDePago) && (
                          <div style={{
                            padding: '0 9px 6px 31px', fontSize: '10.5px', color: '#6b7280',
                            background: '#fafafa', borderBottom: '1px solid #f3f4f6', lineHeight: 1.5,
                          }}>
                            {f.cerradaPor?.detalle}
                            {f.avisoDePago && (
                              <>
                                {' '}
                                {/* El respaldo: el mail con el que el cliente avisó el pago.
                                    El adjunto no está guardado —se vuelve a pedir a Resend
                                    por el id del mail— así que el link puede fallar si ya no
                                    lo tiene; el endpoint lo dice con todas las letras. */}
                                <a href={`/api/cobranzas/adjunto?item=${encodeURIComponent(f.avisoDePago.idItem)}&n=0`}
                                  target="_blank" rel="noreferrer"
                                  onClick={(e) => e.stopPropagation()}
                                  style={{ color: '#1d4ed8', fontWeight: 700, textDecoration: 'underline' }}>
                                  ver el comprobante de pago
                                </a>
                                {f.avisoDePago.adjuntos.length > 0 && (
                                  <span style={{ color: '#9ca3af' }}> ({f.avisoDePago.adjuntos[0]})</span>
                                )}
                                {f.avisoDePago.remitente && (
                                  <span style={{ color: '#9ca3af' }}> · lo avisó {f.avisoDePago.remitente}</span>
                                )}
                              </>
                            )}
                          </div>
                        )}
                      </div>
                      );
                    })}
                  </div>
                  {ajustando && (() => {
                    const f = facturas.find((x) => x.numero === ajustando);
                    if (!f) return null;
                    return (
                      <AjustarFactura
                        numero={f.numero}
                        importeActual={f.importe}
                        idControl={cliente}
                        cliente={clientes.find((c) => c.id_control === cliente)?.nombre || ''}
                        deshabilitado={loading}
                        onCancelar={() => setAjustando(null)}
                        onListo={async () => { setAjustando(null); await cambiarCliente(cliente); }}
                      />
                    );
                  })()}
                  {elegidas.length > 0 && difImporte !== 0 && (
                    <p style={{ margin: '5px 0 0', fontSize: '11px', color: '#b45309' }}>
                      ⚠ El importe{Number(retencion) > 0 ? ' más la retención' : ''} no coincide con lo tildado ({fmt$(totalElegido)}): {difImporte > 0 ? `hay ${fmt$(difImporte)} de más` : `faltan ${fmt$(-difImporte)}`}.
                      Si es un pago parcial o a cuenta está bien, es solo un aviso.
                    </p>
                  )}
                </>
              )}
            </div>
          )}
          <div style={{ display: 'flex', gap: '8px', marginTop: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
            <button onClick={registrar} disabled={loading}
              style={{ fontSize: '11.5px', padding: '6px 14px', background: '#166534', color: 'white', border: 'none', borderRadius: '5px', cursor: 'pointer', fontWeight: 700, opacity: loading ? 0.6 : 1 }}>
              {loading ? 'Registrando…' : 'Registrar cobro'}
            </button>
            {msg && <span style={{ fontSize: '11.5px', fontWeight: 600, color: msg.t === 'ok' ? '#059669' : '#dc2626' }}>{msg.s}</span>}
          </div>
        </>
      )}

      {filas.length > 0 && (() => {
        const hoyStr = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
        const deHoy = filas.filter((c) => String(c.fecha_registro || c.fecha || '').slice(0, 10) === hoyStr);
        const viejos = filas.filter((c) => !deHoy.includes(c));
        const visibles = verViejos ? filas : deHoy;
        return (
        <div style={{ marginTop: '14px', overflowX: 'auto' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: '8px', marginBottom: '6px' }}>
            <p style={{ margin: 0, fontSize: '11px', fontWeight: 700, color: '#6b7280', textTransform: 'uppercase' }}>
              Cobros registrados desde la app {deHoy.length > 0 && !verViejos ? '— hoy' : ''}
            </p>
            {viejos.length > 0 && (
              <button type="button" onClick={() => setVerViejos((v) => !v)}
                style={{ background: 'none', border: 'none', padding: 0, fontSize: '11px', color: '#2563eb', cursor: 'pointer', fontWeight: 700 }}>
                {verViejos ? 'Ver solo los de hoy' : `Ver los ${viejos.length} anteriores`}
              </button>
            )}
          </div>
          {visibles.length === 0 && (
            <p style={{ margin: '0 0 6px', fontSize: '12px', color: '#9ca3af' }}>Hoy no se registró ningún cobro.</p>
          )}
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px', minWidth: '520px' }}>
            <thead>
              <tr style={{ background: '#f9fafb', color: '#6b7280' }}>
                <th style={{ textAlign: 'left', padding: '6px 8px', fontWeight: 600 }}>Fecha</th>
                <th style={{ textAlign: 'left', padding: '6px 8px', fontWeight: 600 }}>Cliente</th>
                <th style={{ textAlign: 'right', padding: '6px 8px', fontWeight: 600 }}>Importe</th>
                <th style={{ textAlign: 'left', padding: '6px 8px', fontWeight: 600 }}>Recibo</th>
                <th style={{ textAlign: 'right', padding: '6px 8px', fontWeight: 600 }}></th>
              </tr>
            </thead>
            <tbody>
              {visibles.map((c) => (
                <tr key={c.id_cobro} style={{ borderTop: '1px solid #f3f4f6', opacity: c.estado === 'anulado' ? 0.45 : 1 }}>
                  <td style={{ padding: '6px 8px', color: '#6b7280' }}>{fmtDia(c.fecha)}</td>
                  <td style={{ padding: '6px 8px', fontWeight: 600, textDecoration: c.estado === 'anulado' ? 'line-through' : 'none' }}>{c.cliente}</td>
                  <td style={{ padding: '6px 8px', textAlign: 'right' }}>${Number(c.importe).toLocaleString('es-AR')}</td>
                  <td style={{ padding: '6px 8px', fontFamily: 'monospace', fontSize: '11px' }}>
                    {c.numero_recibo || '—'}
                    {/* La observación se escribía y no se veía nunca: iba a la planilla y
                        al recibo de Xubio, pero no a la pantalla donde se la busca. */}
                    {c.observacion && (
                      <span style={{ display: 'block', fontFamily: 'inherit', fontSize: '10.5px', color: '#6b7280', fontStyle: 'italic' }}>
                        {c.observacion}
                      </span>
                    )}
                  </td>
                  <td style={{ padding: '6px 8px', textAlign: 'right' }}>
                    {c.estado === 'anulado'
                      ? <span style={{ fontSize: '10.5px', color: '#9ca3af' }}>anulado</span>
                      : <button onClick={() => anular(c)} disabled={loading}
                          style={{ fontSize: '10.5px', padding: '3px 9px', background: '#fef2f2', color: '#dc2626', border: '1px solid #fecaca', borderRadius: '5px', cursor: 'pointer', fontWeight: 600 }}>
                          Anular
                        </button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        );
      })()}
    </div>
  );
}
