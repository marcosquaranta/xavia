'use client';
import { Fragment, useState } from 'react';
import { useRouter } from 'next/navigation';

const MESES_TXT = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
import type { Empleado } from '@/lib/types';
import { horasSabadoDelMes, horasTeoricasAuto, rangoQuincena, reciboWhatsApp, resumenSueldosWhatsApp, type ResumenEmpleado, type PeriodoPago, horasDeJornada, motivosSinPresentismo } from '@/lib/personal';
import { CATEGORIA_SUELDO, type LiquidacionDetalle } from '@/lib/adelantos';
import { periodoLiquidable } from '@/lib/liquidacionPeriodo';
import AdelantosEmpleado from '@/components/AdelantosEmpleado';
import type { AdelantoDetalle } from '@/lib/adelantos';

interface Props {
  resumen: ResumenEmpleado[]; empleados: Empleado[]; anio: number; mes: number; quincena: PeriodoPago;
  // El detalle de los adelantos por empleado, para poder verlos y corregirlos acá mismo.
  // Son los gastos reales: lo que se edita se edita sobre el gasto (ver AdelantosEmpleado).
  adelantosDetalle?: Record<string, AdelantoDetalle[]>;
  // Lo ya pagado de sueldo en este período, por empleado. Puede haber más de una fila: un
  // mes se puede pagar en dos tandas.
  liquidaciones?: Record<string, LiquidacionDetalle[]>;
  medios?: string[];
  // Último día del período: es la fecha con la que se propone un adelanto nuevo, porque
  // cargarlo fuera del período no lo descuenta de este sueldo.
  hastaISO?: string;
}

const fmtN = (n: number) => n.toLocaleString('es-AR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const fmt$ = (n: number) => '$' + Math.round(n).toLocaleString('es-AR');
// Horas de más/de menos van siempre en enteras (ya vienen redondeadas desde calcularResumenQuincena) — a diferencia de fmtN, sin decimales.
const fmtH = (n: number) => Math.round(n).toLocaleString('es-AR');

export default function PersonalManager({ resumen, empleados, anio, mes, quincena, adelantosDetalle = {}, liquidaciones = {}, medios = [], hastaISO = '' }: Props) {
  const router = useRouter();
  const [abierto, setAbierto] = useState<{ workno: string; modo: 'dias' | 'tardanzas' | 'adelantos' } | null>(null);
  // Los ya pagados se muestran en un renglón, y acá quedan los que se abrieron para mirar.
  const [verPagado, setVerPagado] = useState<Record<string, boolean>>({});
  // La confirmación de lo último que se guardó, arriba de la lista. Va acá y no adentro
  // del panel porque el panel se cierra: el mensaje tiene que sobrevivirlo.
  const [aviso, setAviso] = useState<string | null>(null);
  const [editando, setEditando] = useState<string | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [guardando, setGuardando] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Cuál se acaba de copiar, para confirmarlo en el propio botón. Sin esa confirmación no
  // hay forma de saber si el click hizo algo: el portapapeles no se ve.
  const [copiado, setCopiado] = useState<string | null>(null);
  // Qué empleado está en el panel de liquidar, con qué fecha y de qué cuenta sale.
  const [liquidando, setLiquidando] = useState<string | null>(null);
  // ── Dos fechas, dos preguntas distintas ───────────────────────────────────────────
  //
  // `liqFecha` es el COSTO: a qué mes pertenece el sueldo. Arranca en el último día del
  // período liquidado, porque ese sueldo es de ese mes se pague cuando se pague.
  //
  // `liqFechaPago` es la PLATA: cuándo sale de la caja. Arranca hoy.
  //
  // Son distintas y tienen que poder serlo: el sueldo de noviembre se paga los primeros
  // días de diciembre. Con una sola fecha había que elegir entre dejar el resultado de
  // noviembre corto o sacarle a la caja de noviembre plata que todavía tenía. Pedido de
  // Marcos (4-dic-2026): "quiero poder pagar un sueldo un 4/12, pero que el gasto se impute
  // al EERR de noviembre". El criterio —devengado para el resultado, caja para los saldos—
  // es el mismo de las compras a proveedores, ver lib/proveedores.ts.
  const hoyISO = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
  const [liqFecha, setLiqFecha] = useState(hastaISO || hoyISO);
  const [liqFechaPago, setLiqFechaPago] = useState(hoyISO);
  const [liqMedio, setLiqMedio] = useState(medios[0] || '');
  const [liqMonto, setLiqMonto] = useState('');

  // ── Este período, ¿se puede liquidar? ─────────────────────────────────────────────
  //
  // La pantalla abre en el mes corriente, y el 1-dic-2026 eso hizo que se liquidara
  // diciembre queriendo liquidar noviembre. Un mes que recién empieza ofrece el sueldo de
  // los días trabajados hasta hoy, que no es el sueldo de nadie. Ver lib/liquidacionPeriodo.
  const hoyAR = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
  const liquidable = periodoLiquidable(anio, mes, quincena, hoyAR);

  // ── Liquidar el sueldo ────────────────────────────────────────────────────────────
  //
  // Registra el pago como gasto de sueldos, con el empleado adentro. Va a Gastos y no a un
  // campo de esta pantalla porque la plata sale de una caja: si viviera solo acá, el saldo
  // de la caja no se enteraría de que se pagaron cinco sueldos.
  //
  // El monto se propone pero se edita: lo que se paga de verdad puede diferir del calculado
  // —un redondeo, algo acordado aparte— y forzar el número calculado obligaría a cargar la
  // diferencia por otro lado, que es como se terminan teniendo dos versiones del sueldo.
  async function liquidar(r: ResumenEmpleado) {
    const monto = Math.round(Number(liqMonto));
    if (!isFinite(monto) || monto <= 0) { setError('El monto tiene que ser mayor a 0.'); return; }
    if (!liqMedio) { setError('Elegí de qué cuenta sale la plata.'); return; }
    setGuardando(r.workno); setError(null);
    try {
      const res = await fetch('/api/gastos/nuevo', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fecha: liqFecha,
          fecha_pago: liqFechaPago,
          descripcion: `Sueldo ${r.nombre} — ${periodoTexto}`,
          categoria: CATEGORIA_SUELDO,
          monto, medio_pago: liqMedio, empleado: r.workno,
        }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j?.error || 'No se pudo registrar el pago.');
      setLiquidando(null); setLiqMonto('');
      setAviso(`✓ Sueldo de ${r.nombre} liquidado: ${fmt$(monto)} desde ${liqMedio}.`);
      router.refresh();
    } catch (e: any) { setError(e?.message || 'No se pudo registrar el pago.'); }
    finally { setGuardando(null); }
  }

  // Deshacer: borra el gasto. Existe porque liquidar escribe en Gastos y un pago cargado
  // por error, sin forma de sacarlo desde acá, obliga a ir a buscarlo entre cientos.
  async function deshacerLiquidacion(l: LiquidacionDetalle, nombre: string) {
    if (!window.confirm(`Se va a borrar el pago de ${fmt$(l.monto)} a ${nombre} del ${l.fecha}. ¿Confirmás?`)) return;
    setGuardando(nombre); setError(null);
    try {
      const res = await fetch('/api/gastos/borrar', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id_gasto: l.id_gasto }),
      });
      if (!res.ok) throw new Error('No se pudo borrar el pago.');
      setAviso(`Pago de ${nombre} borrado.`);
      router.refresh();
    } catch (e: any) { setError(e?.message || 'No se pudo borrar.'); }
    finally { setGuardando(null); }
  }


  // El período, dicho como lo diría una persona. Es lo que encabeza el recibo.
  const periodoTexto = quincena === 0
    ? `${MESES_TXT[mes - 1]} ${anio}`
    : `${quincena === 1 ? '1ra' : '2da'} quincena de ${MESES_TXT[mes - 1]} ${anio}`;

  async function copiarRecibo(r: ResumenEmpleado) {
    const texto = reciboWhatsApp(r, periodoTexto);
    try {
      await navigator.clipboard.writeText(texto);
      setCopiado(r.workno);
      setTimeout(() => setCopiado((v) => (v === r.workno ? null : v)), 2000);
    } catch {
      // Sin permiso de portapapeles (pasa en algunos navegadores sobre http): mostrarlo
      // igual es mejor que un botón que no hace nada — se copia a mano y listo.
      setError('No pude copiar solo. Copiá esto a mano:\n\n' + texto);
    }
  }

  async function copiarResumen() {
    const texto = resumenSueldosWhatsApp(resumen, periodoTexto);
    try {
      await navigator.clipboard.writeText(texto);
      setCopiado('__todos__');
      setTimeout(() => setCopiado((v) => (v === '__todos__' ? null : v)), 2000);
    } catch {
      setError('No pude copiar solo. Copiá esto a mano:\n\n' + texto);
    }
  }

  function toggle(workno: string, modo: 'dias' | 'tardanzas' | 'adelantos') {
    setAbierto((v) => (v && v.workno === workno && v.modo === modo ? null : { workno, modo }));
  }

  function empezarEdicion(r: ResumenEmpleado) {
    const emp = empleados.find((e) => String(e.workno) === r.workno);
    setForm({
      sueldo_hora: String(emp?.sueldo_hora || 0),
      horas_teoricas_quincena: String(emp?.horas_teoricas_quincena || 46),
      horas_lv: String(emp?.horas_lv || 0),
      horas_sabado: String(emp?.horas_sabado || 0),
      presentismo: String(emp?.presentismo ?? 50000),
      hora_entrada_esperada: emp?.hora_entrada_esperada || '08:00',
      hora_entrada_esperada_sabado: emp?.hora_entrada_esperada_sabado || '',
      hora_salida_esperada: emp?.hora_salida_esperada || '17:00',
      presentismo_manual: r.presentismoManual || '',
      extras: String(r.extras || 0),
      horas_extras: String(r.horasExtrasManual ? r.horasExtras : 0),
      pagar_extras: r.pagarExtras ? 'SI' : '',
    });
    setEditando(r.workno);
    setError(null);
  }

  // Eliminar un empleado borra su fila de la hoja Empleados. Los fichajes NO se tocan (son
  // el registro de lo que pasó), así que si la persona sigue marcando en el reloj va a
  // volver a aparecer como "sin configurar" — el aviso lo dice, para que no sorprenda.
  async function eliminar(r: ResumenEmpleado) {
    const tieneFichajes = r.dias.length > 0;
    const aviso = `Se va a eliminar a ${r.nombre} (#${r.workno}) de la lista de empleados.

`
      + (tieneFichajes
        ? `OJO: tiene ${r.dias.length} día(s) fichados en este período. Los fichajes no se borran, así que si sigue marcando en el reloj va a volver a aparecer acá como "sin configurar".

`
        : '')
      + '¿Confirmás?';
    if (!confirm(aviso)) return;
    setGuardando(r.workno); setError(null);
    try {
      const res = await fetch('/api/admin/empleados', {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workno: r.workno }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error === 'no_encontrado' ? 'Ese empleado ya no estaba en la lista.' : (j.error || 'Error al eliminar'));
      router.refresh();
    } catch (e: any) {
      setError(e.message || 'Error al eliminar');
    }
    setGuardando(null);
  }

  async function guardar(r: ResumenEmpleado) {
    setGuardando(r.workno); setError(null);
    const emp = empleados.find((e) => String(e.workno) === r.workno);
    const campos = {
      sueldo_hora: Number(form.sueldo_hora) || 0,
      horas_teoricas_quincena: Number(form.horas_teoricas_quincena) || 46,
      horas_lv: Number(form.horas_lv) || 0,
      horas_sabado: Number(form.horas_sabado) || 0,
      presentismo: Number(form.presentismo) || 0,
      hora_entrada_esperada: form.hora_entrada_esperada,
      hora_entrada_esperada_sabado: form.hora_entrada_esperada_sabado,
      hora_salida_esperada: form.hora_salida_esperada,
    };
    try {
      const res = emp
        ? await fetch('/api/admin/empleados', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workno: r.workno, ...campos }) })
        : await fetch('/api/admin/empleados', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workno: r.workno, nombre: r.nombre, ...campos }) });
      if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error || 'Error'); }
      const resAjuste = await fetch('/api/admin/personal-quincena', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workno: r.workno, anio, mes, quincena,
          presentismo_manual: form.presentismo_manual || '',
          extras: Number(form.extras) || 0,
          horas_extras: Number(form.horas_extras) || 0,
          pagar_extras: form.pagar_extras || '',
        }),
      });
      if (!resAjuste.ok) { const j = await resAjuste.json().catch(() => ({})); throw new Error(j.error || 'Error guardando los ajustes del período'); }
      setEditando(null);
      router.refresh();
    } catch (e: any) {
      setError(e.message || 'Error al guardar');
    } finally {
      setGuardando(null);
    }
  }

  // ── Guardar solo el ajuste del período ──────────────────────────────────────────────
  //
  // El botón “Editar” guarda la configuración del empleado Y el ajuste del período juntos, y
  // eso está bien para cambiar el sueldo por hora. Pero tildar el presentismo o escribir
  // cuántas horas extra pagar no debería obligar a abrir el formulario entero: son
  // decisiones de este mes, no cambios en la ficha del empleado.
  //
  // Lo que no viene en `cambios` se manda como está hoy. Un POST parcial pisaría con 0 lo
  // que no se mandó: el upsert escribe el registro completo.
  async function guardarAjusteRapido(r: ResumenEmpleado, cambios: Record<string, any>) {
    setGuardando(r.workno); setError(null);
    try {
      const res = await fetch('/api/admin/personal-quincena', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workno: r.workno, anio, mes, quincena,
          presentismo_manual: r.presentismoManual || '',
          extras: r.extras || 0,
          // El valor GUARDADO, no el efectivo: `horasExtras` trae el calculado cuando no hay
          // manual, y mandarlo lo congelaría como si alguien lo hubiera escrito.
          horas_extras: r.horasExtrasManual ? r.horasExtras : 0,
          pagar_extras: r.pagarExtras ? 'SI' : '',
          adelanto_manual: r.adelantoManual || 0,
          ...cambios,
        }),
      });
      if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error || 'No se pudo guardar.'); }
      router.refresh();
    } catch (e: any) {
      setError(e.message || 'No se pudo guardar.');
    } finally {
      setGuardando(null);
    }
  }

  if (!resumen.length) {
    return <div className="card" style={{ textAlign: 'center', padding: '30px', color: '#9ca3af' }}>No hay fichajes de CrossChex en este período.</div>;
  }

  return (
    <div className="card">
      {error && <div className="alert-box error" style={{ marginBottom: '12px' }}>{error}</div>}
      {/* La confirmación de lo último que se guardó, con la lista ya a la vista. Se cierra
          con la ✕: no se va sola, porque el número que cambió está en la fila de al lado y
          hay que poder mirarlo con el aviso todavía puesto. */}
      {aviso && (
        <div style={{ marginBottom: '12px', background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '8px', padding: '8px 12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
          <span style={{ fontSize: '12.5px', fontWeight: 600, color: '#166534' }}>{aviso}</span>
          <button type="button" onClick={() => setAviso(null)}
            style={{ background: 'none', border: 'none', color: '#166534', fontSize: '13px', cursor: 'pointer', padding: '0 2px' }}>✕</button>
        </div>
      )}
      {/* ── El período que estás mirando ──────────────────────────────────────────────
          Dicho con todas las letras y arriba de todo. La pantalla abre en el mes corriente
          y el 1-dic-2026 eso hizo que se liquidara diciembre queriendo liquidar noviembre:
          el período se leía solo en el selector, chico y lejos de los botones. */}
      {!liquidable.ok && (
        <div style={{ marginBottom: '12px', background: '#fffbeb', border: '1px solid #fde68a', borderLeft: '4px solid #d97706', borderRadius: '8px', padding: '9px 13px' }}>
          <p style={{ margin: 0, fontSize: '13px', fontWeight: 800, color: '#92400e' }}>
            Estás mirando {periodoTexto} — todavía no terminó.
          </p>
          <p style={{ margin: '3px 0 0', fontSize: '12px', color: '#92400e', lineHeight: 1.5 }}>
            {liquidable.motivo} Los números de abajo son de los días trabajados hasta hoy, no
            el sueldo del período. Si querés liquidar el mes anterior, cambialo arriba.
          </p>
        </div>
      )}
      {/* La lista completa de lo que hay que pagar, para el que paga. Es otra pregunta que
          la del recibo individual: no "por qué cobro esto" sino "cuánto sale el mes". */}
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: '8px' }}>
        <button type="button" onClick={copiarResumen}
          title="Copia la lista de sueldos a pagar de este período, para mandar por WhatsApp"
          style={{ fontSize: '12px', padding: '5px 13px', background: '#166534', color: 'white', border: 'none', borderRadius: '5px', cursor: 'pointer', fontWeight: 700 }}>
          {copiado === '__todos__' ? '✓ copiado' : 'Resumen de sueldos a pagar'}
        </button>
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ fontSize: '13px', width: '100%' }}>
          <thead>
            <tr>
              {/* 7 columnas en vez de 13: la tabla no entraba en la pantalla. Lo que se
                  sacó no se perdió — horas de más/de menos, sueldo/hora y el detalle del
                  presentismo están en el desplegable de cada empleado. */}
              <th>Empleado</th>
              <th style={{ textAlign: 'right' }}>$ / hora<br /><span style={{ fontWeight: 400, fontSize: '10px', color: '#9ca3af' }}>y por jornada</span></th>
              <th style={{ textAlign: 'right' }} title="Reales / teóricas">Horas</th>
              <th style={{ textAlign: 'right' }} title="Horas teóricas × $/hora, más el presentismo si corresponde">Sueldo</th>
              <th style={{ textAlign: 'right' }} title="Horas trabajadas por encima de las teóricas. Se pagan solo si marcás cuántas querés pagar.">Hs. extra</th>
              <th style={{ textAlign: 'right' }}>Adelantos</th>
              <th style={{ textAlign: 'right' }}>A pagar</th>
              <th style={{ textAlign: 'center' }}>Tardanzas</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {resumen.map((r) => {
              const emp = empleados.find((e) => String(e.workno) === r.workno);
              const esNuevo = !emp;
              const editandoEsta = editando === r.workno;
              const { diasDesde, diasHasta } = rangoQuincena(anio, mes, quincena);
              const horasTeoricasPreview = editandoEsta && (Number(form.horas_lv) || 0) > 0
                ? horasTeoricasAuto(anio, mes, diasDesde, diasHasta, Number(form.horas_lv) || 0, horasSabadoDelMes({ horas_sabado: form.horas_sabado, horas_sabado_desde: emp?.horas_sabado_desde }, anio, mes))
                // Por dos cuando el período es el mes entero, igual que el servidor: el número
                // guardado es por quincena (ver lib/personal.ts). Si la vista previa no lo
                // escalara, mostraría la mitad de lo que se va a pagar.
                : (Number(form.horas_teoricas_quincena) || 0) * (quincena === 0 ? 2 : 1);
              // El teórico de la vista previa: mismas cuentas que el servidor, para que lo que
              // se ve mientras se edita coincida con lo que va a quedar guardado.
              const teoricoPreview = editandoEsta
                ? (() => {
                    const cumplio = form.presentismo_manual === 'SI' ? true : form.presentismo_manual === 'NO' ? false : (r.tardanzas < 2 && r.faltas === 0);
                    return horasTeoricasPreview * (Number(form.sueldo_hora) || 0) + (cumplio ? (Number(form.presentismo) || 0) : 0);
                  })()
                : r.sueldoTeorico;
              const sueldoPreview = editandoEsta
                ? (() => {
                    const cumplioPreview = form.presentismo_manual === 'SI' ? true : form.presentismo_manual === 'NO' ? false : (r.tardanzas < 2 && r.faltas === 0);
                    const presentismoPreview = cumplioPreview ? (Number(form.presentismo) || 0) : 0;
                    // Las horas extra solo entran si se marcó pagarlas, igual que en el servidor.
                    const extrasHoras = form.pagar_extras === 'SI' ? (Number(form.horas_extras) || r.horasExtrasCalculadas) * (Number(form.sueldo_hora) || 0) : 0;
                    return horasTeoricasPreview * (Number(form.sueldo_hora) || 0) + presentismoPreview + (Number(form.extras) || 0) + extrasHoras;
                  })()
                : r.sueldoAPagar;
              const diasTarde = r.dias.filter((d) => d.esTardanza);
              // Los pagos ya registrados de este período. Se calculan acá, a nivel de fila,
              // porque un sueldo pagado tiene que verse en la fila entera y no solo en un
              // cartelito perdido entre los botones del final (Marcos, 1-dic-2026).
              const pagos = liquidaciones[r.workno] || [];
              const pagado = pagos.reduce((a, l) => a + l.monto, 0);
              // ── Ya cobró: un renglón ─────────────────────────────────────────────────
              //
              // Lo que queda por hacer es con los que faltan. Al pagado le alcanza con el
              // nombre y cuánto se le pagó; el detalle sigue estando, con "Ver".
              if (pagos.length > 0 && !verPagado[r.workno] && !editandoEsta) {
                return (
                  <tr key={r.workno} style={{ borderTop: '1px solid #f3f4f6', background: '#f0fdf4', boxShadow: 'inset 4px 0 0 #16a34a' }}>
                    <td style={{ padding: '6px 8px', whiteSpace: 'nowrap' }}>
                      <span style={{ fontWeight: 600 }}>{r.nombre}</span>
                      <span style={{ marginLeft: '6px', fontSize: '10px', color: '#9ca3af' }}>#{r.workno}</span>
                    </td>
                    <td colSpan={7} style={{ textAlign: 'right', fontSize: '12px', fontWeight: 700, color: '#15803d' }}>
                      ✓ Pagado {fmt$(pagado)} · {pagos.map((l) => String(l.fecha).slice(8, 10) + '/' + String(l.fecha).slice(5, 7)).join(' · ')}
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <button type="button" onClick={() => setVerPagado((v) => ({ ...v, [r.workno]: true }))}
                        style={{ fontSize: '11px', background: 'none', border: '1px solid #bbf7d0', color: '#166534', borderRadius: '4px', padding: '2px 9px', cursor: 'pointer' }}>
                        Ver
                      </button>
                    </td>
                  </tr>
                );
              }
              return (
                <Fragment key={r.workno}>
                  <tr style={{
                    borderTop: '1px solid #f3f4f6',
                    background: pagos.length ? '#f0fdf4' : esNuevo ? '#fffbeb' : 'transparent',
                    // Una banda verde a la izquierda: es lo que se ve de reojo al recorrer
                    // la lista para saber quién falta cobrar, sin leer una sola celda.
                    boxShadow: pagos.length ? 'inset 4px 0 0 #16a34a' : 'none',
                  }}>
                    <td style={{ padding: '6px 8px' }}>
                      <span style={{ fontWeight: 600 }}>{r.nombre}</span>
                      <span style={{ marginLeft: '6px', fontSize: '10px', color: '#9ca3af' }}>#{r.workno}</span>
                      {esNuevo && <span style={{ marginLeft: '6px', fontSize: '10px', background: '#fef3c7', color: '#92400e', padding: '1px 6px', borderRadius: '3px', fontWeight: 700 }}>sin configurar</span>}
                      {r.diasIncompletos > 0 && (
                        <span title={`${r.diasIncompletos} día(s) con un solo fichaje — no se pudo calcular la salida`} style={{ marginLeft: '6px', fontSize: '10px', background: '#fee2e2', color: '#dc2626', padding: '1px 6px', borderRadius: '3px', fontWeight: 700 }}>
                          ⚠ {r.diasIncompletos} incompleto(s)
                        </span>
                      )}
                      {r.faltas > 0 && (
                        <span title={`${r.faltas} día(s) programado(s) sin ningún fichaje — pierde el presentismo`} style={{ marginLeft: '6px', fontSize: '10px', background: '#fee2e2', color: '#dc2626', padding: '1px 6px', borderRadius: '3px', fontWeight: 700 }}>
                          ⚠ {r.faltas} falta(s)
                        </span>
                      )}
                      {emp && <p style={{ margin: '2px 0 0', fontSize: '10px', color: '#9ca3af' }}>Horario esperado: {emp.hora_entrada_esperada || '—'} a {emp.hora_salida_esperada || '—'}{emp.hora_entrada_esperada_sabado ? ' · sáb. desde ' + emp.hora_entrada_esperada_sabado : ''}{Number(emp.horas_sabado_desde) > anio * 100 + mes ? ` · sábados ${emp.horas_sabado} hs desde ${String(emp.horas_sabado_desde).slice(4)}/${String(emp.horas_sabado_desde).slice(0, 4)}` : ''}</p>}
                    </td>
                    {/* El valor hora, a la vista y no escondido en el desplegable: es el
                        número con el que se arma todo lo demás. */}
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      {editandoEsta ? (
                        <input type="number" min={0} value={form.sueldo_hora} onChange={(e) => setForm((f) => ({ ...f, sueldo_hora: e.target.value }))}
                          style={{ width: '90px', textAlign: 'right', fontSize: '12px' }} title="Sueldo por hora" />
                      ) : r.sueldoHora > 0 ? (
                        <>
                          <span style={{ fontWeight: 600 }}>{fmt$(r.sueldoHora)}</span>
                          {/* ── El valor de la jornada, al lado del valor hora ──────────────
                              Es lo que hay que pagarle por un día entero, y es la cuenta que
                              se hace a mano cada vez que alguien trabaja un feriado. El dato
                              para hacerla ya estaba (valor hora × horas del día), pero
                              estaba en dos lugares distintos de la pantalla. */}
                          {horasDeJornada(emp) > 0 && (
                            <span style={{ display: 'block', fontSize: '10px', color: '#6b7280', fontWeight: 500 }}
                              title={`Jornada completa: ${fmtN(horasDeJornada(emp))} hs × ${fmt$(r.sueldoHora)}. No incluye recargo por feriado.`}>
                              {fmt$(horasDeJornada(emp) * r.sueldoHora)} / jornada
                            </span>
                          )}
                        </>
                      ) : <span style={{ color: '#dc2626', fontSize: '11px' }}>sin cargar</span>}
                    </td>

                    {/* Horas: reales sobre teóricas, con la diferencia como delta chico */}
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <span style={{ fontWeight: 600 }}>{fmtN(r.horasReales)}</span>
                      <span style={{ color: '#9ca3af' }}> / {editandoEsta && !((Number(form.horas_lv) || 0) > 0) ? (
                        <input type="number" min={0} value={form.horas_teoricas_quincena} onChange={(e) => setForm((f) => ({ ...f, horas_teoricas_quincena: e.target.value }))}
                          title="Horas teóricas POR QUINCENA. Se guarda así desde que se pagaba cada quince días, y para un período mensual se usa el doble — por eso el número de al lado puede no coincidir con lo que escribís acá."
                          style={{ width: '58px', textAlign: 'right', fontSize: '12px' }} />
                      ) : fmtN(editandoEsta ? horasTeoricasPreview : r.horasTeoricas)} hs</span>
                      {r.diferenciaHoras !== 0 && (
                        <span style={{ display: 'block', fontSize: '10px', fontWeight: 600, color: r.diferenciaHoras < 0 ? '#dc2626' : '#059669' }}>
                          {r.diferenciaHoras > 0 ? '+' : ''}{fmtN(r.diferenciaHoras)} hs
                        </span>
                      )}
                      {r.diasSinDatos > 0 && (
                        <span title="Días del período que todavía no tienen fichajes cargados — se toma la teoría, no cuentan como falta" style={{ display: 'block', fontSize: '10px', color: '#2563eb' }}>
                          {r.diasSinDatos} día(s) sin datos aún
                        </span>
                      )}
                      {(r.diasCerrados || 0) > 0 && (
                        <span title="Días programados en los que no fichó NADIE: feriado, paro o campo cerrado. No son falta de él y no se le descuentan horas." style={{ display: 'block', fontSize: '10px', color: '#6b7280' }}>
                          {r.diasCerrados} día(s) sin actividad de nadie
                        </span>
                      )}
                    </td>

                    {/* Sueldo teórico: lo que cobra por su horario, con el presentismo adentro */}
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <span style={{ fontWeight: 600 }}>{fmt$(editandoEsta ? teoricoPreview : r.sueldoTeorico)}</span>
                      {/* El tilde decide si se paga el presentismo, sin abrir el formulario.
                          Tildarlo o destildarlo lo deja FORZADO a mano; el “auto” de al lado
                          vuelve a la regla (se pierde por falta o por 2+ tardanzas). Son tres
                          estados y no dos, y por eso el auto se puede recuperar: si no,
                          destildar una vez dejaría al empleado sin presentismo para siempre
                          sin forma de volver atrás. */}
                      <label style={{ display: 'flex', alignItems: 'center', gap: '4px', justifyContent: 'flex-end', fontSize: '10px', cursor: 'pointer',
                        color: r.presentismoAplicado > 0 ? '#059669' : '#dc2626' }}
                        title={r.presentismoManual
                          ? `Forzado a mano: ${r.presentismoManual}`
                          : `Automático: se pierde por falta (${r.faltas}) o por 2+ tardanzas (${r.tardanzas})`}>
                        <input type="checkbox" checked={r.presentismoAplicado > 0} disabled={guardando === r.workno || r.presentismoConfigurado <= 0}
                          onChange={(e) => guardarAjusteRapido(r, { presentismo_manual: e.target.checked ? 'SI' : 'NO' })} />
                        {r.presentismoConfigurado <= 0
                          ? <span style={{ color: '#9ca3af' }}>sin presentismo</span>
                          : r.presentismoAplicado > 0 ? `+ ${fmt$(r.presentismoAplicado)} present.` : 'presentismo perdido'}
                      </label>
                      {motivosSinPresentismo(r).map((m) => (
                        <span key={m} style={{ display: 'block', whiteSpace: 'normal', maxWidth: '230px', marginLeft: 'auto', fontSize: '10.5px', lineHeight: 1.4, color: '#7f1d1d' }}>{m}</span>
                      ))}
                      {r.presentismoManual && (
                        <button type="button" onClick={() => guardarAjusteRapido(r, { presentismo_manual: '' })}
                          disabled={guardando === r.workno}
                          title="Volver a la regla automática"
                          style={{ background: 'none', border: 'none', padding: 0, fontSize: '9.5px', color: '#2563eb', cursor: 'pointer', display: 'block', marginLeft: 'auto' }}>
                          a mano · volver a auto
                        </button>
                      )}
                      {editandoEsta && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', alignItems: 'flex-end', marginTop: '3px' }}>
                          <input type="number" min={0} value={form.presentismo} onChange={(e) => setForm((f) => ({ ...f, presentismo: e.target.value }))}
                            style={{ width: '80px', textAlign: 'right', fontSize: '11px' }} placeholder="presentismo" title="Presentismo" />
                          <select value={form.presentismo_manual} onChange={(e) => setForm((f) => ({ ...f, presentismo_manual: e.target.value }))} style={{ fontSize: '10px' }}>
                            <option value="">Present. auto</option>
                            <option value="SI">Cumplió (SI)</option>
                            <option value="NO">No cumplió (NO)</option>
                          </select>
                        </div>
                      )}
                    </td>

                    {/* Extras: las horas por encima de la teoría (calculadas solas) + los $ sueltos */}
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      {editandoEsta ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', alignItems: 'flex-end' }}>
                          <input type="number" min={0} value={form.horas_extras} onChange={(e) => setForm((f) => ({ ...f, horas_extras: e.target.value }))}
                            style={{ width: '70px', textAlign: 'right', fontSize: '11px' }} placeholder="hs extra" title={`Vacío = usa las calculadas (${fmtN(r.horasExtrasCalculadas)} hs)`} />
                          <input type="number" value={form.extras} onChange={(e) => setForm((f) => ({ ...f, extras: e.target.value }))}
                            style={{ width: '80px', textAlign: 'right', fontSize: '11px' }} placeholder="extras $" title="Extras en pesos" />
                          <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '10.5px', color: form.pagar_extras === 'SI' ? '#d97706' : '#6b7280', cursor: 'pointer', fontWeight: 600 }}>
                            <input type="checkbox" checked={form.pagar_extras === 'SI'}
                              onChange={(e) => setForm((f) => ({ ...f, pagar_extras: e.target.checked ? 'SI' : '' }))} />
                            pagar las hs. de más
                          </label>
                        </div>
                      ) : (r.horasExtras === 0 && r.extras === 0 && r.horasExtrasCalculadas === 0) ? <span style={{ color: '#9ca3af' }}>—</span> : (
                        <>
                          {(r.horasExtras > 0 || r.horasExtrasCalculadas > 0) && (
                            <>
                              {/* Tachado cuando no se pagan: la información sigue —hizo esas
                                  horas— pero se ve de un vistazo que no están en el sueldo. */}
                              <span style={{ fontWeight: 600, color: r.pagarExtras ? '#d97706' : '#9ca3af', textDecoration: r.pagarExtras ? 'none' : 'line-through' }}>
                                {fmt$(r.horasExtrasImporte)}
                              </span>
                              {/* Cuántas pagar, escrito acá mismo. Un solo campo en vez de un
                                  número más un sí/no: poner una cantidad ES decidir pagarlas, y
                                  dejarlo en 0 es no pagarlas. Tener los dos controles separados
                                  permitía el estado absurdo de “pagar 0 horas”. */}
                              <span style={{ display: 'flex', gap: '3px', alignItems: 'center', justifyContent: 'flex-end', marginTop: '2px' }}>
                                <input
                                  type="number" min={0} step={0.5}
                                  defaultValue={r.pagarExtras ? r.horasExtras : 0}
                                  key={`hp-${r.workno}-${r.pagarExtras ? r.horasExtras : 0}`}
                                  disabled={guardando === r.workno}
                                  onBlur={(e) => {
                                    const n = Number(e.target.value) || 0;
                                    const actual = r.pagarExtras ? r.horasExtras : 0;
                                    if (n === actual) return;
                                    guardarAjusteRapido(r, { horas_extras: n, pagar_extras: n > 0 ? 'SI' : '' });
                                  }}
                                  onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                                  title={`Cuántas horas de más pagar. El reloj marcó ${fmtN(r.horasExtrasCalculadas)} hs; en 0 no se paga ninguna.`}
                                  style={{ width: '54px', textAlign: 'right', fontSize: '10.5px', padding: '1px 3px' }}
                                />
                                <span style={{ fontSize: '9.5px', color: '#9ca3af' }}>de {fmtN(r.horasExtrasCalculadas)} hs</span>
                              </span>
                            </>
                          )}
                          {r.extras !== 0 && (
                            <span style={{ display: 'block', fontSize: '10px', color: '#d97706', fontWeight: 600 }}>
                              + {fmt$(r.extras)} sueltos
                            </span>
                          )}
                        </>
                      )}
                    </td>

                    {/* Adelantos ya entregados en el período: salen de Gastos. Se puede
                        abrir para ver de qué se compone el número, corregir uno o cargar
                        otro sin salir de acá — antes era ir a Gastos, buscar la fila entre
                        cientos y volver. */}
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <button type="button" onClick={() => toggle(r.workno, 'adelantos')}
                        title="Ver, corregir o cargar adelantos de este empleado"
                        style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0, fontSize: '13px',
                          fontWeight: r.adelantos > 0 ? 600 : 400, color: r.adelantos > 0 ? '#dc2626' : '#9ca3af',
                          textDecoration: 'underline', textDecorationStyle: 'dotted' }}>
                        {r.adelantos > 0 ? `− ${fmt$(r.adelantos)}` : '+ adelanto'}
                      </button>
                      {/* Cuánto de ese descuento NO tiene gasto detrás. Se dice en la celda y
                          no solo adentro del panel: el total es el número que se mira al
                          liquidar, y sin esto no habría cómo saber que una parte no se puede
                          rastrear hasta un movimiento de caja. */}
                      {(r.adelantoManual || 0) > 0 && (
                        <span style={{ display: 'block', fontSize: '9.5px', color: '#b45309' }}
                          title="Cargado a mano en esta pantalla: se descuenta del sueldo pero no figura como gasto ni salió de ninguna caja.">
                          {fmt$(r.adelantoManual || 0)} sin gasto
                        </span>
                      )}
                    </td>

                    <td style={{ textAlign: 'right', fontWeight: 700, whiteSpace: 'nowrap' }}>
                      {fmt$(sueldoPreview - (editandoEsta ? 0 : r.adelantos))}
                      {r.adelantos > 0 && !editandoEsta && (
                        <span style={{ display: 'block', fontSize: '10px', fontWeight: 400, color: '#9ca3af' }}>
                          {fmt$(r.sueldoAPagar)} − adelantos
                        </span>
                      )}
                      {/* Lo que la fila tiene que contestar de un vistazo: ¿este ya cobró?
                          Va en la columna del importe, que es donde se mira, y dice cuándo
                          se pagó — y si lo pagado no coincide con lo calculado, lo marca. */}
                      {pagos.length > 0 && (
                        <span style={{ display: 'block', fontSize: '10.5px', fontWeight: 700, color: '#15803d', marginTop: '2px' }}>
                          ✓ PAGADO {pagos.map((l) => String(l.fecha).slice(8, 10) + '/' + String(l.fecha).slice(5, 7)).join(' · ')}
                          {Math.abs(pagado - Math.round(r.sueldoFinal)) >= 1 && (
                            <span style={{ display: 'block', fontWeight: 600, color: '#b45309' }}>
                              se pagó {fmt$(pagado)}
                            </span>
                          )}
                        </span>
                      )}
                    </td>
                    <td style={{ textAlign: 'center' }}>
                      {r.tardanzas > 0 ? (
                        <button onClick={() => toggle(r.workno, 'tardanzas')} style={{ color: '#dc2626', fontWeight: 700, background: 'none', border: 'none', cursor: 'pointer', textDecoration: 'underline', fontSize: '13px' }}>
                          {r.tardanzas}
                        </button>
                      ) : <span style={{ color: '#059669' }}>0</span>}
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <div style={{ display: 'flex', gap: '3px', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                      {pagos.length > 0 && !editandoEsta && (
                        <button type="button" onClick={() => { setVerPagado((v) => ({ ...v, [r.workno]: false })); if (abierto?.workno === r.workno) setAbierto(null); }}
                          style={{ fontSize: '11px', background: 'none', border: '1px solid #bbf7d0', color: '#166534', borderRadius: '4px', padding: '2px 7px', cursor: 'pointer' }}>
                          Contraer
                        </button>
                      )}
                      <button onClick={() => toggle(r.workno, 'dias')} style={{ fontSize: '11px', background: 'none', border: '1px solid #e5e7eb', borderRadius: '4px', padding: '2px 7px', cursor: 'pointer' }}>
                        {abierto?.workno === r.workno && abierto.modo === 'dias' ? 'Ocultar' : 'Días'}
                      </button>
                      {/* El detalle del sueldo en texto, para mandárselo al empleado. Sale
                          del mismo resumen que la fila, así que no pueden discrepar. */}
                      {/* Liquidar: registra el pago como gasto de sueldos. Si ya se pagó,
                          el botón deja de ofrecerse y la fila lo dice. */}
                      {(() => {
                        const ls = pagos;
                        if (ls.length) {
                          return (
                            <span title={`Pagado el ${ls.map((l) => l.fecha).join(', ')}`}
                              style={{ fontSize: '11px', padding: '2px 7px', background: '#f0fdf4', border: '1px solid #bbf7d0', color: '#166534', borderRadius: '4px', fontWeight: 700 }}>
                              ✓ {fmt$(pagado)}
                              <button type="button" onClick={() => deshacerLiquidacion(ls[ls.length - 1], r.nombre)}
                                title="Borrar el último pago registrado"
                                style={{ marginLeft: '5px', background: 'none', border: 'none', color: '#991b1b', cursor: 'pointer', padding: 0, fontSize: '11px' }}>×</button>
                            </span>
                          );
                        }
                        // El mes que todavía no terminó no se liquida, y el botón no está:
                        // un cartel al lado del botón no habría evitado el error de
                        // diciembre, porque el problema fue no mirar qué mes estaba abierto.
                        if (!liquidable.ok) {
                          return (
                            <span title={liquidable.motivo}
                              style={{ fontSize: '11px', padding: '2px 7px', background: '#f9fafb', border: '1px dashed #d1d5db', color: '#9ca3af', borderRadius: '4px' }}>
                              Sin liquidar
                            </span>
                          );
                        }
                        return (
                          <button type="button" title="Registrar el pago del sueldo como gasto"
                            onClick={() => {
                              setLiquidando(liquidando === r.workno ? null : r.workno);
                              setLiqMonto(String(Math.round(r.sueldoFinal)));
                              setError(null);
                            }}
                            style={{ fontSize: '11px', background: 'none', border: '1px solid #bfdbfe', color: '#1d4ed8', borderRadius: '4px', padding: '2px 7px', cursor: 'pointer', fontWeight: 600 }}>
                            {liquidando === r.workno ? 'Cancelar' : 'Liquidar'}
                          </button>
                        );
                      })()}
                      <button type="button" onClick={() => copiarRecibo(r)} title="Copiar el detalle del sueldo para mandar por WhatsApp"
                        style={{ fontSize: '11px', background: 'none', border: '1px solid #bbf7d0', color: '#166534', borderRadius: '4px', padding: '2px 7px', cursor: 'pointer' }}>
                        {copiado === r.workno ? '✓ copiado' : 'Recibo'}
                      </button>
                      {editandoEsta ? (
                        <>
                          <button onClick={() => guardar(r)} disabled={guardando === r.workno} style={{ fontSize: '11px', background: '#166534', color: 'white', border: 'none', borderRadius: '4px', padding: '2px 7px', cursor: 'pointer' }}>
                            {guardando === r.workno ? '…' : 'Guardar'}
                          </button>
                          <button onClick={() => setEditando(null)} style={{ fontSize: '11px', background: 'none', border: '1px solid #e5e7eb', borderRadius: '4px', padding: '2px 8px', cursor: 'pointer' }}>Cancelar</button>
                        </>
                      ) : (
                        <>
                          <button onClick={() => empezarEdicion(r)} style={{ fontSize: '11px', background: 'none', border: '1px solid #e5e7eb', borderRadius: '4px', padding: '2px 7px', cursor: 'pointer' }}>
                            {esNuevo ? 'Configurar' : 'Editar'}
                          </button>
                          {!esNuevo && (
                            <button onClick={() => eliminar(r)} disabled={guardando === r.workno} title="Eliminar de la lista de empleados"
                              style={{ fontSize: '11px', background: 'none', border: '1px solid #fecaca', color: '#dc2626', borderRadius: '4px', padding: '2px 8px', cursor: 'pointer' }}>
                              Eliminar
                            </button>
                          )}
                        </>
                      )}
                      </div>
                    </td>
                  </tr>
                  {/* ── Liquidar el sueldo ──────────────────────────────────────────────
                      Se registra como gasto de sueldos porque la plata sale de una caja: si
                      viviera solo en esta pantalla, el saldo de esa caja no se enteraría de
                      que se pagaron cinco sueldos. El monto viene propuesto pero se edita —
                      lo que se paga puede diferir de lo calculado, y forzar el número
                      obligaría a cargar la diferencia por otro lado. */}
                  {liquidando === r.workno && (
                    <tr style={{ background: '#f5f8ff' }}>
                      <td colSpan={13} style={{ padding: '9px 12px' }}>
                        <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
                          <div>
                            <label style={{ display: 'block', fontSize: '10.5px', color: '#6b7280', fontWeight: 600 }}>Monto a pagar</label>
                            <input type="number" value={liqMonto} onChange={(e) => setLiqMonto(e.target.value)}
                              style={{ width: '120px', textAlign: 'right', fontSize: '13px', padding: '4px 7px', border: '1px solid #e5e7eb', borderRadius: '5px' }} />
                            {Math.abs(Number(liqMonto) - Math.round(r.sueldoFinal)) >= 1 && (
                              <p style={{ margin: '2px 0 0', fontSize: '10px', color: '#b45309' }}>
                                Calculado: {fmt$(r.sueldoFinal)}
                              </p>
                            )}
                          </div>
                          <div>
                            <label style={{ display: 'block', fontSize: '10.5px', color: '#6b7280', fontWeight: 600 }}>Mes del sueldo</label>
                            <input type="date" value={liqFecha} onChange={(e) => setLiqFecha(e.target.value)}
                              title="A qué mes pertenece el costo. Es la fecha que usa el EERR. El sueldo de noviembre es de noviembre aunque se pague en diciembre."
                              style={{ fontSize: '13px', padding: '4px 7px', border: '1px solid #e5e7eb', borderRadius: '5px' }} />
                            <p style={{ margin: '2px 0 0', fontSize: '10px', color: '#9ca3af' }}>va al EERR</p>
                          </div>
                          <div>
                            <label style={{ display: 'block', fontSize: '10.5px', color: '#6b7280', fontWeight: 600 }}>Cuándo sale la plata</label>
                            <input type="date" value={liqFechaPago} onChange={(e) => setLiqFechaPago(e.target.value)}
                              title="Cuándo sale de la cuenta. Es la fecha que usan los saldos de caja. Si es el mismo día que el del sueldo, no cambia nada."
                              style={{ fontSize: '13px', padding: '4px 7px', border: '1px solid #e5e7eb', borderRadius: '5px' }} />
                            <p style={{ margin: '2px 0 0', fontSize: '10px', color: '#9ca3af' }}>va a la caja</p>
                          </div>
                          <div>
                            <label style={{ display: 'block', fontSize: '10.5px', color: '#6b7280', fontWeight: 600 }}>De qué cuenta sale</label>
                            <select value={liqMedio} onChange={(e) => setLiqMedio(e.target.value)}
                              style={{ fontSize: '13px', padding: '4px 7px', border: '1px solid #e5e7eb', borderRadius: '5px' }}>
                              {medios.map((m) => <option key={m} value={m}>{m}</option>)}
                            </select>
                          </div>
                          <button type="button" onClick={() => liquidar(r)} disabled={guardando === r.workno}
                            style={{ fontSize: '12px', padding: '6px 14px', background: '#166534', color: 'white', border: 'none', borderRadius: '5px', cursor: 'pointer', fontWeight: 700 }}>
                            {guardando === r.workno ? 'Registrando…' : 'Registrar el pago'}
                          </button>
                          <span style={{ fontSize: '10.5px', color: '#6b7280', maxWidth: '280px', lineHeight: 1.45 }}>
                            Se carga en Gastos como sueldo de {r.nombre}. Los adelantos ya descontados no se vuelven a cargar.
                            {liqFechaPago !== liqFecha && (
                              <span style={{ display: 'block', marginTop: '3px', color: '#1d4ed8' }}>
                                El costo queda en {MESES_TXT[Number(liqFecha.slice(5, 7)) - 1] || '—'} y la plata sale de la
                                cuenta el {liqFechaPago.slice(8, 10)}/{liqFechaPago.slice(5, 7)}.
                              </span>
                            )}
                          </span>
                        </div>
                      </td>
                    </tr>
                  )}
                  {editandoEsta && (
                    <tr style={{ background: '#f9fafb' }}>
                      <td colSpan={13} style={{ padding: '8px 12px', fontSize: '12px', color: '#6b7280' }}>
                        <div style={{ marginBottom: '6px' }}>
                          Horario esperado (para calcular tardanzas):{' '}
                          <input type="time" value={form.hora_entrada_esperada} onChange={(e) => setForm((f) => ({ ...f, hora_entrada_esperada: e.target.value }))} style={{ fontSize: '12px', marginRight: '8px' }} />
                          a{' '}
                          <input type="time" value={form.hora_salida_esperada} onChange={(e) => setForm((f) => ({ ...f, hora_salida_esperada: e.target.value }))} style={{ fontSize: '12px' }} />
                        </div>
                        <div style={{ marginBottom: '6px' }}>
                          Entrada los sábados:{' '}
                          <input type="time" value={form.hora_entrada_esperada_sabado} onChange={(e) => setForm((f) => ({ ...f, hora_entrada_esperada_sabado: e.target.value }))} style={{ fontSize: '12px' }} />
                          <span style={{ marginLeft: '10px', color: '#9ca3af' }}>
                            Vacío = usa la de lunes a viernes ({form.hora_entrada_esperada || '—'}). Cargala si los sábados entran más tarde, si no marca tardanza a todos.
                          </span>
                        </div>
                        <div>
                          Horas por día — lunes a viernes:{' '}
                          <input type="number" min={0} step={0.5} value={form.horas_lv} onChange={(e) => setForm((f) => ({ ...f, horas_lv: e.target.value }))} style={{ width: '55px', fontSize: '12px', marginRight: '8px' }} />
                          sábado (horario diferenciado):{' '}
                          <input type="number" min={0} step={0.5} value={form.horas_sabado} onChange={(e) => setForm((f) => ({ ...f, horas_sabado: e.target.value }))} style={{ width: '55px', fontSize: '12px' }} />
                          <span style={{ marginLeft: '10px', color: '#9ca3af' }}>
                            {(Number(form.horas_lv) || 0) > 0
                              ? `→ Hs. teóricas del período: ${fmtN(horasTeoricasPreview)} hs (se calcula sola)`
                              : 'Dejalo en 0 para seguir usando el número manual de "Hs. teóricas"'}
                          </span>
                        </div>
                        <p style={{ margin: '6px 0 0', color: '#9ca3af' }}>Presentismo, Extras y Hs. extras de esta fila son para ESTE período únicamente.</p>
                      </td>
                    </tr>
                  )}
                  {abierto?.workno === r.workno && abierto.modo === 'adelantos' && (
                    <tr>
                      <td colSpan={20} style={{ padding: '4px 8px 10px' }}>
                        <AdelantosEmpleado
                          workno={r.workno}
                          nombre={r.nombre}
                          adelantos={adelantosDetalle[r.workno] || []}
                          medios={medios}
                          hasta={hastaISO}
                          adelantoManual={r.adelantoManual || 0}
                          onAdelantoManual={(monto) => {
                            // Se cierra y se confirma arriba, igual que los adelantos con
                            // gasto: desde acá el gesto es el mismo aunque lo guarde otra API.
                            guardarAjusteRapido(r, { adelanto_manual: monto });
                            setAbierto(null);
                            setAviso(monto > 0
                              ? `✓ ${r.nombre}: descuento a mano de ${fmt$(monto)} (no se registra como gasto).`
                              : `✓ ${r.nombre}: se sacó el descuento a mano.`);
                          }}
                          onListo={(m) => { setAbierto(null); setAviso(m); }}
                        />
                      </td>
                    </tr>
                  )}
                  {abierto?.workno === r.workno && abierto.modo === 'tardanzas' && (
                    <tr>
                      <td colSpan={13} style={{ padding: '8px 12px', background: '#fef2f2' }}>
                        {diasTarde.length === 0 ? <span style={{ fontSize: '12px', color: '#9ca3af' }}>Sin tardanzas.</span> : (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                            {diasTarde.map((d) => (
                              <span key={d.fecha} style={{ fontSize: '12px', color: '#7f1d1d' }}>
                                <strong>{d.fecha}</strong> — llegó a las <strong>{d.entrada}</strong> ({d.tardanzaMin} min tarde)
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                    </tr>
                  )}
                  {abierto?.workno === r.workno && abierto.modo === 'dias' && (
                    <tr>
                      <td colSpan={13} style={{ padding: '8px 12px', background: '#fafafa' }}>
                        {r.dias.length === 0 ? <span style={{ fontSize: '12px', color: '#9ca3af' }}>Sin fichajes en el período.</span> : (
                          <table style={{ fontSize: '12px', width: '100%' }}>
                            <thead><tr>
                              <th style={{ textAlign: 'left' }}>Fecha</th>
                              <th style={{ textAlign: 'right' }}>Entrada</th>
                              <th style={{ textAlign: 'right' }}>Salida</th>
                              <th style={{ textAlign: 'right' }}>Horas</th>
                              <th style={{ textAlign: 'right' }}>Correspondían</th>
                              <th style={{ textAlign: 'right' }}>Hs. de más</th>
                              <th style={{ textAlign: 'right' }}>Hs. de menos</th>
                              <th style={{ textAlign: 'right' }}>Tardanza</th>
                            </tr></thead>
                            <tbody>
                              {r.dias.map((d) => (
                                <tr key={d.fecha} style={{ background: d.esDomingo ? '#f5f3ff' : 'transparent' }}>
                                  <td>{d.fecha} <span style={{ color: d.esDomingo ? '#7c3aed' : '#9ca3af', fontWeight: d.esDomingo ? 700 : 400 }}>({d.diaSemana})</span></td>
                                  <td style={{ textAlign: 'right' }}>{d.entrada}</td>
                                  <td style={{ textAlign: 'right', color: d.incompleto ? '#dc2626' : undefined }}>{d.salida || '— (incompleto)'}</td>
                                  <td style={{ textAlign: 'right' }}>{d.incompleto ? '—' : `${fmtN(d.horas)} hs`}</td>
                                  <td style={{ textAlign: 'right', color: '#9ca3af' }}>{d.horasEsperadas !== null ? `${fmtN(d.horasEsperadas)} hs` : '—'}</td>
                                  <td style={{ textAlign: 'right', color: d.horasDeMas > 0 ? '#d97706' : '#9ca3af' }}>
                                    {d.horasDeMas > 0 ? `${fmtH(d.horasDeMas)} hs${d.esDomingo ? ' (domingo)' : ''}` : '—'}
                                  </td>
                                  <td style={{ textAlign: 'right', color: d.horasDeMenos > 0 ? '#dc2626' : '#9ca3af' }}>{d.horasDeMenos > 0 ? `${fmtH(d.horasDeMenos)} hs` : '—'}</td>
                                  <td style={{ textAlign: 'right', color: d.esTardanza ? '#dc2626' : '#9ca3af' }}>{d.tardanzaMin > 0 ? `${d.tardanzaMin} min${d.esTardanza ? '' : ' (dentro del margen)'}` : '—'}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        )}
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      <p style={{ margin: '10px 0 0', fontSize: '11px', color: '#9ca3af' }}>
        Entrada = primer fichaje del día · Salida = último fichaje del día. Tolerancia de 20 min para tardanzas (quedan siempre en minutos, sin redondear); un ingreso pasadas las 11 no cuenta (día raro/franco). "Hs. de más"/"Hs. de menos" comparan contra lo esperado ese día según horario configurado (o turno de 8hs si no hay horario cargado) — de más solo cuenta si supera 1 hora, y ambas se redondean a horas enteras. Los domingos no son día programado: cualquier hora trabajada un domingo cuenta directo como "de más" (marcada "domingo"). "A pagar" = horas teóricas × sueldo/hora + presentismo (si corresponde) + extras $ − adelantos. Las horas de más NO se pagan salvo que se tilde "pagar las hs. de más" en ese mes: se calculan y se muestran, pero liquidarlas es una decisión. Los adelantos salen de Gastos, con categoría "Adelanto de sueldo" y el empleado elegido. Presentismo se pierde por falta o por 2 o más tardanzas en el período, y se puede forzar con el tilde de la columna "Sueldo teórico" (el enlace de abajo vuelve a la regla automática). Un día INCOMPLETO —fichó la entrada y no la salida— se computa como día trabajado normal, con las horas esperadas: vino, lo que falta es el dato de la salida. Un día programado sin fichajes es falta solo si ese día fichó alguien más; si no fichó nadie (feriado, campo cerrado) no se le descuenta a nadie. Las horas de más se pagan escribiendo cuántas en la columna "Hs. de más": en 0 no se paga ninguna. "Hs. teóricas (auto)" se calcula sola del calendario si el empleado tiene "horas por día" configuradas; si no, es el número manual de siempre, que está cargado POR QUINCENA y para un período mensual se usa el doble. Los adelantos se pueden ver y corregir apretando el número de la columna "Adelantos": se cargan como gasto, con la fecha en que salió la plata.
      </p>
    </div>
  );
}
