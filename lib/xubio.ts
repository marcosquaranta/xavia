import { PRODUCTO_XUBIO } from './articulos';
import { claveComprobante } from './comprobantes';
import { reservarNC, cerrarNC } from './ncDuplicada';
// Cliente de la API de Xubio (https://xubio.com/API/1.1/)
// OAuth2 client-credentials. Token válido 1h, cacheado a nivel de módulo.

const TOKEN_URL = 'https://xubio.com/API/1.1/TokenEndpoint';
const BASE = 'https://xubio.com/API/1.1';

// Punto de venta → letra de comprobante (según config del usuario)
export const PV_FISCAL = '00002';   // Factura A, electrónica con CAE
export const PV_NO_FISCAL = '00001'; // Factura B, sin CAE (no se informa)

let cachedToken: { token: string; exp: number } | null = null;

// ══ Un caché cortito para las LECTURAS ════════════════════════════════════════════════
//
// Imputar un cobro en Xubio no es una escritura: antes hay que leerle el plan de cuentas,
// los clientes, los circuitos contables y las cobranzas anteriores (de ahí se deduce la
// moneda y el instrumento). Eso son cuatro o cinco pedidos, y el de cobranzas trae 180
// días de recibos, que es el más lento de todos. Registrar 10 cobros seguidos repetía todo
// eso 10 veces, y un cobro pagado en 3 partes lo repetía 3 veces para el mismo cobro.
//
// Con 90 segundos de caché una tanda entera lee una sola vez. Es seguro porque nada de
// esto se usa para decidir si una cobranza YA existe —eso se mira contra la planilla, no
// contra Xubio—: se usa para COPIAR la forma de los cobros anteriores (qué circuito, qué
// moneda, qué cuenta). Una cobranza creada hace 10 segundos no cambia esa forma.
//
// Se guarda la PROMESA, no el resultado: si dos pedidos piden lo mismo a la vez, hacen una
// sola consulta. Y si falla, se borra en el acto — un error no se cachea.
const TTL_LECTURA_MS = 90_000;
const memoLectura = new Map<string, { exp: number; valor: Promise<any> }>();
function conMemo<T>(clave: string, f: () => Promise<T>): Promise<T> {
  const ya = memoLectura.get(clave);
  if (ya && ya.exp > Date.now()) return ya.valor as Promise<T>;
  const valor = f().catch((e) => { memoLectura.delete(clave); throw e; });
  memoLectura.set(clave, { exp: Date.now() + TTL_LECTURA_MS, valor });
  return valor;
}

// Por si alguna vez hace falta forzar la relectura después de escribir en Xubio.
export function olvidarLecturasXubio() { memoLectura.clear(); }

async function getToken(): Promise<string> {
  if (cachedToken && cachedToken.exp > Date.now() + 60_000) return cachedToken.token;
  // `.trim()`: ni el client_id ni el secret llevan espacios ni saltos de línea propios, así
  // que recortarlos no puede romper una credencial válida y sí salva a la que se pegó con un
  // enter de más al final. Es invisible en la pantalla de Vercel y da `invalid_client`, que
  // es el mismo error que una credencial revocada: mirando el mensaje no se distinguen.
  const id = process.env.XUBIO_CLIENT_ID?.trim();
  const secret = process.env.XUBIO_SECRET?.trim();
  if (!id || !secret) throw new Error('Faltan credenciales XUBIO_CLIENT_ID / XUBIO_SECRET en el entorno');
  const basic = Buffer.from(`${id}:${secret}`).toString('base64');
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Authorization': `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials',
    cache: 'no-store',
  });
  if (!res.ok) {
    // ── Lo que Xubio contesta, no solo que falló ──────────────────────────────────────
    //
    // Un 400 pelado no dice nada: puede ser la credencial revocada, el grant no habilitado,
    // o la cuenta sin acceso a la API. OAuth devuelve eso en el cuerpo
    // (`{"error":"invalid_client", ...}`) y acá se descartaba, así que el diagnóstico de la
    // pantalla mostraba "HTTP 400" y para saber algo más había que mirar logs.
    //
    // Es el cuerpo de la RESPUESTA de Xubio, no el de nuestro pedido: no lleva el secret.
    // Se recorta por las dudas, y porque un HTML de error de 40 KB no aporta nada.
    const detalle = await res.text().catch(() => '');
    throw new Error(
      `Xubio: error obteniendo token (HTTP ${res.status})`
      + (detalle ? ` — contestó: ${detalle.replace(/\s+/g, ' ').slice(0, 300)}` : ' — sin cuerpo en la respuesta'),
    );
  }
  const j: any = await res.json();
  const expiresIn = Number(j.expires_in) || 3600;
  cachedToken = { token: j.access_token, exp: Date.now() + expiresIn * 1000 };
  return cachedToken.token;
}

export async function xubioGet<T = any>(path: string): Promise<T> {
  const token = await getToken();
  const res = await fetch(`${BASE}/${path}`, {
    headers: { 'Authorization': `Bearer ${token}` },
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`Xubio GET ${path} → HTTP ${res.status}`);
  return res.json();
}

const fmtDia = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// Trae comprobantes en un rango de fechas. Si la respuesta llega al tope de 100
// (posible truncamiento), parte el rango a la mitad y junta — así no se pierde nada.
async function comprobantesEnRango(desde: string, hasta: string): Promise<any[]> {
  const comps = await xubioGet<any[]>(`comprobanteVentaBean?fechaDesde=${desde}&fechaHasta=${hasta}`);
  if (!Array.isArray(comps) || comps.length < 100) return comps || [];
  const d1 = new Date(desde + 'T12:00:00');
  const d2 = new Date(hasta + 'T12:00:00');
  if (d1 >= d2) return comps; // no se puede subdividir más
  const mid = new Date((d1.getTime() + d2.getTime()) / 2);
  const midStr = fmtDia(mid);
  const nextStr = fmtDia(new Date(mid.getTime() + 86_400_000));
  const [a, b] = await Promise.all([comprobantesEnRango(desde, midStr), comprobantesEnRango(nextStr, hasta)]);
  const map = new Map<number, any>();
  for (const c of [...a, ...b]) map.set(c.transaccionid, c);
  return [...map.values()];
}

// Comprobantes de venta de un rango (con importe y cliente) — para los recordatorios de
// cobro. Se expone el wrapper y no comprobantesEnRango directo para no perder el manejo de
// truncamiento a 100 resultados que hace esa función.
export async function getComprobantes(desde: string, hasta: string): Promise<any[]> {
  return comprobantesEnRango(desde, hasta);
}

// Cobranzas (recibos) de un rango. Xubio NO permite saber si una factura puntual está
// paga: comprobanteVentaBean no tiene saldo/estado/pagado, y las cobranzas no traen a qué
// comprobante se imputan (verificado contra la especificación OpenAPI, sept-2026). Lo que
// sí se puede es sumar lo cobrado por cliente y compararlo con lo facturado: alcanza para
// NO mandarle un recordatorio a alguien que está al día, que es el error caro acá.
export async function getCobranzas(desde: string, hasta: string): Promise<any[]> {
  return conMemo(`cobranzas:${desde}:${hasta}`, async () => {
    const cobs = await xubioGet<any[]>(`cobranzaBean?fechaDesde=${desde}&fechaHasta=${hasta}`);
    return Array.isArray(cobs) ? cobs : [];
  });
}

// Importe de una cobranza = suma de sus instrumentos de cobro (efectivo, cheque, banco).
export function importeCobranza(cob: any): number {
  const items = cob?.transaccionInstrumentoDeCobro;
  if (!Array.isArray(items)) return 0;
  return items.reduce((a: number, i: any) => a + (Number(i?.importe) || 0), 0);
}

// ── Cobranzas: registrar un cobro en Xubio desde la app ──────────────────────────────
//
// Xubio SÍ deja crear cobranzas por API (POST /cobranzaBean) y borrarlas
// (DELETE /cobranzaBean/{id}) — o sea que un error es reversible, que es lo que hace
// razonable operar esto desde acá.
//
// LO QUE NO SE PUEDE, y hay que tener claro: la cobranza NO se imputa a facturas
// puntuales. El bean no tiene dónde decir "esto cancela la factura A-00002-00000101";
// entra a la cuenta corriente del cliente como un cobro a cuenta. Para el objetivo de
// Marcos (dejar de deberle plata en la cuenta corriente y que impacte en Xubio) alcanza;
// si alguna vez hace falta imputar comprobante por comprobante, eso sigue siendo a mano.

export interface CuentaXubio { id: number; nombre: string; codigo: string }

// El id de una cuenta viene con un nombre distinto segun el endpoint: `cuenta` lo manda
// como cuentaId/ID/id y `banco` puede mandarlo como bancoId. Con una lista fija de nombres,
// un endpoint que use otro devolvía cuentas con id 0 que después se filtraban por inválidas:
// la cuenta existía en Xubio y simplemente no aparecía, sin ningún error que lo explicara.
// Por eso, si ninguno de los nombres conocidos sirve, se busca cualquier campo numérico
// cuyo nombre termine en "id".
//
// Y vale CUALQUIER id distinto de cero, incluidos los NEGATIVOS. Xubio usa ids negativos
// para sus cuentas de sistema (Ajuste de Capital es la -40), y pedir `id > 0` descartaba 47
// de las 78 cuentas del plan en silencio. Era una suposición, no un dato: el cero sí hay
// que descartarlo porque es lo que devuelve Number() cuando no encontró ningún id.
function idDeCuenta(c: any): number {
  const directo = Number(c?.cuentaId ?? c?.ID ?? c?.id ?? 0);
  if (Number.isFinite(directo) && directo !== 0) return directo;
  for (const [k, v] of Object.entries(c || {})) {
    if (!/id$/i.test(k)) continue;
    const n = Number(v);
    if (Number.isFinite(n) && n !== 0) return n;
  }
  return 0;
}

function mapCuenta(c: any): CuentaXubio {
  return {
    id: idDeCuenta(c),
    // Las cuentas bancarias a veces traen el nombre en otro campo: sin esto, una cuenta con
    // id válido se descartaba igual por quedarse sin nombre.
    nombre: String(c?.nombre || c?.descripcion || c?.nombreBanco || c?.banco || '').trim(),
    codigo: String(c?.codigo || ''),
  };
}

// Cuentas que ya se usaron para cobrar, sacadas de las cobranzas existentes. Es el camino
// que de verdad funciona en esta cuenta de Xubio (ver getCuentas) y además devuelve algo
// mejor que el plan de cuentas entero: solo las cuentas donde realmente entra la plata,
// ordenadas por uso.
export function cuentasDeCobranzas(cobranzas: any[]): CuentaXubio[] {
  const uso = new Map<number, { cuenta: CuentaXubio; n: number }>();
  for (const cob of cobranzas) {
    for (const inst of (cob?.transaccionInstrumentoDeCobro || [])) {
      const c = mapCuenta(inst?.cuenta);
      if (!(c.id > 0) || !c.nombre) continue;
      const prev = uso.get(c.id);
      if (prev) prev.n++;
      else uso.set(c.id, { cuenta: c, n: 1 });
    }
  }
  return [...uso.values()].sort((a, b) => b.n - a.n).map((u) => u.cuenta);
}

// Cuentas donde puede entrar la plata.
//
// OJO: /cuenta está documentado en la especificación de Xubio pero devuelve 404 en esta
// cuenta (verificado en producción, sept-2026) — probablemente no esté habilitado en este
// plan. Por eso se intenta y, si no está, se caen las cuentas desde las cobranzas ya
// cargadas. Se devuelve `origen` para poder decir en pantalla de dónde salieron, en vez de
// mostrar una lista sin explicar por qué es corta.
// Las formas de pedir el plan de cuentas, en orden. `activo=1` está primero porque el
// parámetro es un ENTERO y no un booleano: con `activo=true` Xubio contesta 404, que es
// exactamente el mismo error que tenía el listado de circuitos contables y que hizo creer
// durante semanas que el endpoint no estaba habilitado en este plan.
//
// `banco` NO va en esta lista. Devuelve el catálogo de bancos de la Argentina —los 68 que
// existen, "Brubank SAU" incluido— y no las cuentas de Xavia. Sumarlo llenó el desplegable
// de bancos con los que la empresa no tiene nada, y peor: esos ids son de un catálogo, no
// de cuentas contables, así que elegir uno habría mandado el cobro a cualquier lado.
const PATHS_CUENTAS = ['cuenta?activo=1', 'cuenta', 'cuenta?activo=0'];

// Se consultan TODAS las fuentes y se unen, no la primera que conteste.
//
// Antes se cortaba en la primera que devolvía filas, y eso escondía cuentas reales: el plan
// de cuentas (`cuenta`) trae las cuentas contables y `banco` trae las bancarias, y no son
// el mismo conjunto. Una cuenta que existía solo en `banco` simplemente no aparecía en el
// desplegable, sin ningún error: parecía que Xubio no la tenía. Unir las listas cuesta una
// consulta más y hace imposible ese modo de fallar.
export async function getCuentas(cobranzasFallback: any[] = []): Promise<{ cuentas: CuentaXubio[]; origen: string; aviso?: string }> {
  // El plan de cuentas es lo más estable que tiene Xubio: se lee una vez y se reusa.
  const { delPlan, origenesPlan } = await conMemo('planDeCuentas', async () => {
    const vistas = new Map<number, CuentaXubio>();
    const origenesPlan: string[] = [];
    for (const path of PATHS_CUENTAS) {
      try {
        const raw = await xubioGet<any[]>(path);
        const cuentas = (Array.isArray(raw) ? raw : []).map(mapCuenta).filter((c) => c.id !== 0 && c.nombre);
        if (!cuentas.length) continue;
        let nuevas = 0;
        for (const c of cuentas) if (!vistas.has(c.id)) { vistas.set(c.id, c); nuevas++; }
        if (nuevas) origenesPlan.push(`${path}: ${nuevas}`);
      } catch (e: any) {
        console.error(`[xubio] ${path} falló:`, e?.message || e);
      }
    }
    return { delPlan: [...vistas.values()], origenesPlan };
  });

  const porId = new Map<number, CuentaXubio>(delPlan.map((c) => [c.id, c] as const));
  const origenes: string[] = [...origenesPlan];
  // Las cuentas donde YA entró plata se suman siempre, no solo como respaldo. El plan de
  // cuentas que devuelve la API no trae todas las que existen en Xubio —hay cuentas que se
  // ven en la pantalla de Xubio y no aparecen acá— y una cuenta que recibió una cobranza
  // real es, por definición, una cuenta válida para recibir otra. No es el catálogo de
  // bancos del país: son movimientos de esta empresa.
  const deCobranzas = cuentasDeCobranzas(cobranzasFallback);
  let sumadas = 0;
  for (const c of deCobranzas) if (!porId.has(c.id)) { porId.set(c.id, c); sumadas++; }
  if (sumadas) origenes.push(`cobranzas anteriores: ${sumadas}`);

  if (porId.size) {
    return {
      cuentas: [...porId.values()].sort((a, b) => a.nombre.localeCompare(b.nombre)),
      origen: `plan de cuentas de Xubio (${origenes.join(' · ')})`,
    };
  }
  const cuentas = cuentasDeCobranzas(cobranzasFallback);
  return {
    cuentas,
    origen: 'cuentas usadas en cobranzas anteriores',
    aviso: 'Xubio no devolvió el plan de cuentas, así que se listan solo las cuentas donde YA entró algún cobro. Por eso puede faltar alguna: hacé un cobro en esa cuenta desde Xubio una vez y a partir de ahí aparece acá.',
  };
}

// Qué contesta Xubio a cada forma de pedir el plan de cuentas. Sin esto, "solo aparece
// Brubank" no se puede distinguir de "el endpoint no responde": son problemas distintos.
export async function diagnosticoCuentas(): Promise<string> {
  const partes: string[] = [];
  // Acá sí se mira `banco`, aunque no se use para elegir: saber qué contesta es justamente
  // lo que permitió descubrir que era el catálogo de bancos del país y no las cuentas.
  for (const path of [...PATHS_CUENTAS, 'banco']) {
    try {
      const raw = await xubioGet<any>(path);
      if (Array.isArray(raw)) {
        // Cuántas sobreviven al mapeo y cuáles se parecen a una cuenta de cobro. Sin esto,
        // "no me aparece Banco Macro" no se puede distinguir entre tres cosas distintas:
        // que Xubio no la tenga, que la devuelva con otro nombre de campo, o que esté
        // escrita de una forma que la app no reconoce.
        const mapeadas = raw.map(mapCuenta);
        const usables = mapeadas.filter((c) => c.id !== 0 && c.nombre);
        const pega = usables
          .filter((c) => /macro|caja|brubank|banco|efectivo/i.test(c.nombre))
          .map((c) => c.nombre).slice(0, 25);
        // Sobre el CRUDO, sin filtrar por usable: es la única forma de contestar "¿esta
        // cuenta existe en Xubio o no existe?" sin que la respuesta dependa de si la app
        // supo mapearla.
        const buscadas = raw
          .map((x: any) => String(x?.nombre || x?.descripcion || ''))
          .filter((n: string) => /macro|caja ?mq|cajamq/i.test(n));
        // Un ejemplo de fila DESCARTADA, no solo de una buena. Con 47 de 78 filas cayéndose
        // por "sin id o sin nombre", el ejemplo de una que sí funciona no sirve para nada:
        // lo que hay que ver es la forma de las que no, que son las que podrían estar
        // escondiendo la cuenta que falta.
        const descartadas = raw.filter((x: any) => {
          const c = mapCuenta(x);
          return !(c.id !== 0 && c.nombre);
        });
        partes.push([
          `${path}: ${raw.length} filas`,
          `${usables.length} usables${raw.length - usables.length ? ` (${raw.length - usables.length} sin id o sin nombre)` : ''}`,
          pega.length ? `cuentas de plata: ${pega.join(', ')}` : 'ninguna cuenta de plata reconocible',
          `buscando Macro/Caja MQ en el crudo: ${buscadas.length ? buscadas.join(', ') : 'NO ESTÁN'}`,
          descartadas.length ? `DESCARTADAS, ej: ${descartadas.slice(0, 2).map((x: any) => JSON.stringify(x).slice(0, 200)).join(' || ')}` : '',
          raw.length ? `ok, ej: ${JSON.stringify(raw[0]).slice(0, 160)}` : '',
        ].filter(Boolean).join(' · '));
      } else {
        partes.push(`${path}: respondió ${typeof raw} (no una lista)`);
      }
    } catch (e: any) {
      partes.push(`${path}: ${e?.message || 'error'}`);
    }
  }
  return partes.join(' · ');
}

// Circuitos contables. Xubio rechaza la cobranza sin este campo ("El campo
// CircuitoContable esta vacío o es nulo"), y no tiene un default implícito: hay que
// mandarle uno de los que tiene configurados la empresa.
// El id se guarda COMO VIENE, sin convertirlo a número.
//
// Xubio devolvía los dos circuitos de la empresa con la clave correcta y la app los
// descartaba igual, porque el filtro exigía `Number(id) > 0` y ese identificador no es
// numérico. Un id es una etiqueta que hay que devolver idéntica a como llegó: interpretarlo
// solo agrega formas de perderlo.
export interface CircuitoXubio { id: string | number; nombre: string; origen?: string }

function mapCircuito(c: any): CircuitoXubio {
  // El bean lo llama `circuitoContable_id`, con guión bajo (especificación de Xubio,
  // /API/1.1/swagger.json). Las otras formas están por si cambia.
  const crudo = c?.circuitoContable_id ?? c?.circuitoContableId ?? c?.ID ?? c?.id;
  const id = crudo === null || crudo === undefined ? '' : (typeof crudo === 'object' ? '' : crudo);
  return { id, nombre: String(c?.nombre || c?.codigo || '') };
}

// Un id sirve si tiene contenido. El cero explícito no: es lo que devuelve Xubio cuando el
// campo está vacío.
function idUsable(id: string | number): boolean {
  if (typeof id === 'number') return Number.isFinite(id) && id !== 0;
  return String(id ?? '').trim() !== '' && String(id).trim() !== '0';
}

// El circuito que usan las cobranzas YA CARGADAS. Es el camino que no puede fallar: si la
// empresa cargó cobranzas alguna vez, el circuito que usó está ahí adentro. El listado
// dedicado depende de que ese endpoint esté habilitado en el plan —lo mismo que pasó con
// el plan de cuentas, que devuelve 404— y sin este respaldo un endpoint que no responde
// deja la app sin poder registrar un solo cobro.
export function circuitosDeCobranzas(cobranzas: any[]): CircuitoXubio[] {
  const uso = new Map<string | number, { c: CircuitoXubio; n: number }>();
  for (const cob of cobranzas || []) {
    const c = mapCircuito(cob?.circuitoContable);
    if (!idUsable(c.id)) continue;
    const prev = uso.get(c.id);
    if (prev) prev.n++;
    else uso.set(c.id, { c: { ...c, nombre: c.nombre || `Circuito ${c.id}`, origen: 'cobranzas anteriores' }, n: 1 });
  }
  return [...uso.values()].sort((a, b) => b.n - a.n).map(u => u.c);
}

// Con `cobranzasFallback` se puede resolver el circuito aunque el listado no responda.
export async function getCircuitosContables(cobranzasFallback: any[] = []): Promise<CircuitoXubio[]> {
  // El parámetro `activo` es un ENTERO (1 / 0), no un booleano: con activo=true no filtra
  // como uno espera. Se prueban las dos variantes.
  const delListado = await conMemo('circuitos', async () => {
    for (const path of ['circuitoContableBean?activo=1', 'circuitoContableBean']) {
      try {
        const raw = await xubioGet<any[]>(path);
        const out = (Array.isArray(raw) ? raw : []).map(mapCircuito).filter((c) => idUsable(c.id));
        if (out.length) return out.map((c) => ({ ...c, origen: 'listado de Xubio' }));
      } catch (e: any) {
        console.error(`[xubio] ${path} falló:`, e?.message || e);
      }
    }
    return [] as CircuitoXubio[];
  });
  if (delListado.length) return delListado;
  return circuitosDeCobranzas(cobranzasFallback);
}

// Qué contestó Xubio cuando se le pidieron los circuitos. Sirve para que el mensaje de
// error diga algo accionable en vez de "no devolvió ninguno": la diferencia entre que el
// endpoint no exista, que conteste vacío o que conteste objetos con otra forma cambia por
// completo qué hay que hacer.
export async function diagnosticoCircuitos(): Promise<string> {
  const partes: string[] = [];
  for (const path of ['circuitoContableBean?activo=1', 'circuitoContableBean']) {
    try {
      const raw = await xubioGet<any>(path);
      if (Array.isArray(raw)) {
        // Con las claves solas no alcanzó para entender por qué se descartaban: hacen falta
        // los valores. Son el id y el nombre de un circuito contable, nada sensible.
        const muestra = raw.length ? ` · primera fila: ${JSON.stringify(raw[0]).slice(0, 200)}` : '';
        partes.push(`${path}: ${raw.length} filas${muestra}`);
      } else {
        partes.push(`${path}: respondió ${typeof raw} (no una lista)`);
      }
    } catch (e: any) {
      partes.push(`${path}: ${e?.message || 'error'}`);
    }
  }
  return partes.join(' · ');
}

// Cuál de los circuitos usar. Xubio llama "default" al circuito por defecto de la empresa;
// si está, es el que corresponde. Si no, el primero — pero es una elección arbitraria, así
// que la app devuelve el nombre usado para que se vea en pantalla qué se imputó.
export function circuitoPorDefecto(circuitos: CircuitoXubio[]): CircuitoXubio | undefined {
  return circuitos.find((c) => c.nombre.trim().toLowerCase() === 'default') || circuitos[0];
}

// ── Moneda de la cuenta corriente ───────────────────────────────────────────────────
//
// Xubio también exige este campo ("El campo MonedaCtaCte esta vacío o es nulo") y tampoco
// asume uno por defecto, aunque la empresa opere solo en pesos.
//
// Igual que con el circuito y con las cuentas: en vez de inventar el id de "Pesos
// Argentinos" —que varía entre cuentas de Xubio— se copia el que usan las cobranzas ya
// cargadas. Es el dato correcto por definición: es el que la empresa viene usando.
// El objeto entero como vino de Xubio. Reconstruirlo con solo el ID fue lo que rompió:
// la lección del circuito contable vale igual acá — lo que Xubio devolvió, se le devuelve
// idéntico, porque no hay forma de saber qué campos necesita de vuelta.
export type MonedaXubio = Record<string, any>;

export interface DatosMoneda {
  moneda: MonedaXubio | null;
  cotizacion: number;
  utilizaMonedaExtranjera: number;
}

// Los tres campos de moneda salen juntos de las cobranzas ya cargadas, y de la MISMA
// cobranza. Xubio los pide de a uno —primero MonedaCtaCte, después UtilizaMonedaExtranjera—
// y no tienen sentido por separado: una cotización sin su moneda, o una bandera de moneda
// extranjera que no corresponde a la moneda que se manda, es una combinación que la empresa
// nunca usó. Copiando la terna completa de un recibo real no hay forma de inventar una
// combinación inválida.
export function datosMonedaDeCobranzas(cobranzas: any[]): DatosMoneda {
  const conMoneda = (cobranzas || []).filter((c) => {
    const m = c?.monedaCtaCte;
    if (!m || typeof m !== 'object') return false;
    const id = m.ID ?? m.id ?? m.moneda_id;
    return id !== null && id !== undefined && String(id).trim() !== '';
  });

  // La combinación más usada, no la primera: una cobranza suelta en dólares no puede
  // definir cómo se carga el resto.
  const uso = new Map<string, { d: DatosMoneda; n: number }>();
  for (const c of conMoneda) {
    const m = c.monedaCtaCte;
    const id = String(m.ID ?? m.id ?? m.moneda_id);
    const prev = uso.get(id);
    if (prev) { prev.n++; continue; }
    const cot = Number(c?.cotizacion);
    const ume = Number(c?.utilizaMonedaExtranjera);
    uso.set(id, {
      n: 1,
      d: {
        moneda: { ...m },
        cotizacion: Number.isFinite(cot) && cot > 0 ? cot : 1,
        // 0 = moneda local. Es el valor de una empresa que factura en pesos, y es el que
        // corresponde cuando la cobranza anterior no lo trae.
        utilizaMonedaExtranjera: Number.isFinite(ume) ? ume : 0,
      },
    });
  }

  const orden = [...uso.values()].sort((a, b) => b.n - a.n);
  if (orden.length) return orden[0].d;
  return { moneda: null, cotizacion: 1, utilizaMonedaExtranjera: 0 };
}

// El renglón de "dónde entró la plata", copiado de una cobranza real.
//
// Armarlo a mano con cuenta + importe + descripción hacía que Xubio contestara un 500 con
// una página de error de Tomcat: su servidor se rompe, no valida. Un 500 sin mensaje no se
// puede diagnosticar desde afuera, así que en vez de adivinar qué campo falta se copia la
// estructura de un recibo que Xubio aceptó —con cuentaTipo, moneda, cotización y lo que
// sea que lleve— y se reemplaza solo lo que cambia.
//
// Los identificadores del recibo viejo se borran a propósito: dejarlos pegaría el cobro
// nuevo a una transacción que ya existe.
const CLAVES_A_BORRAR = ['transaccionICId', 'transaccionId', 'transaccionid', 'itemId'];

export function plantillaInstrumento(cobranzas: any[], cuentaId: number): Record<string, any> | null {
  const instrumentos: any[] = [];
  for (const cob of cobranzas || []) {
    for (const inst of (cob?.transaccionInstrumentoDeCobro || [])) {
      if (inst && typeof inst === 'object') instrumentos.push(inst);
    }
  }
  if (!instrumentos.length) return null;

  // Se prefiere un renglón de la MISMA cuenta: cada cuenta puede tener su tipo, y el de la
  // cuenta correcta es el que seguro funciona para esa cuenta.
  const mismaCuenta = instrumentos.find((i) => {
    const id = i?.cuenta?.ID ?? i?.cuenta?.id ?? i?.cuenta?.cuentaId;
    return String(id) === String(cuentaId);
  });

  const base = { ...(mismaCuenta || instrumentos[0]) };
  for (const k of CLAVES_A_BORRAR) delete base[k];
  return base;
}

export interface NuevaCobranza {
  clienteId: number;
  fecha: string;        // YYYY-MM-DD
  importe: number;
  cuentaId: number;     // dónde entró la plata
  numeroRecibo?: string;
  observacion?: string;
  circuitoId?: string | number;
  moneda?: MonedaXubio | null;
  cotizacion?: number;
  utilizaMonedaExtranjera?: number;
  // Renglón de una cobranza anterior del que copiar la estructura (ver plantillaInstrumento).
  plantilla?: Record<string, any> | null;
  // Retenciones que sufrió el cobro. Cada una va a su cuenta contable: el importe del cobro
  // más las retenciones tienen que dar lo que decía la factura.
  retenciones?: { cuentaId: number; importe: number; descripcion?: string }[];
}

export async function crearCobranza(args: NuevaCobranza):
  Promise<{ ok: boolean; transaccionid?: number; numeroRecibo?: string; error?: string }> {
  // ── Las retenciones son parte del cobro ──
  //
  // Cuando un cliente retiene, la factura se cancela ENTERA pero a la cuenta entra menos: si
  // la factura es 100 y retiene 5, deposita 95 y entrega un certificado por los otros 5. Si
  // la cobranza se carga solo por los 95, esa factura queda figurando impaga por 5 para
  // siempre, y el cliente aparece debiendo plata que ya pagó.
  //
  // En Xubio eso se resuelve con un instrumento más: la plata va a la cuenta bancaria y la
  // retención a su cuenta contable propia ("Retención Ingresos Brutos Sufrida" y compañía,
  // que están en el plan de cuentas). Los dos juntos suman el total de la factura.
  const instrumentos: any[] = [{
    // Sobre la plantilla del recibo real: así viajan los campos que Xubio necesita y que
    // no están documentados. Sin plantilla se manda lo mínimo, que es como estaba antes.
    ...(args.plantilla || {}),
    cuenta: { ID: args.cuentaId },
    importe: args.importe,
    descripcion: args.observacion || 'Cobro registrado desde XaviaApp',
  }];
  for (const r of args.retenciones || []) {
    if (!(Number(r?.importe) > 0) || !(Number(r?.cuentaId) !== 0)) continue;
    const base = { ...(args.plantilla || {}) };
    delete (base as any).cuentaTipo;
    instrumentos.push({
      ...base,
      cuenta: { ID: r.cuentaId },
      importe: Number(r.importe),
      descripcion: r.descripcion || 'Retención',
    });
  }

  const body: any = {
    cliente: { ID: args.clienteId },
    fecha: args.fecha,
    transaccionInstrumentoDeCobro: instrumentos,
  };
  if (args.numeroRecibo) body.numeroRecibo = args.numeroRecibo;
  if (args.observacion) body.observacion = args.observacion;
  if (args.circuitoId) body.circuitoContable = { ID: args.circuitoId };
  if (args.moneda) {
    body.monedaCtaCte = args.moneda;
    body.cotizacion = args.cotizacion && args.cotizacion > 0 ? args.cotizacion : 1;
    // Va SIEMPRE que haya moneda, incluso en cero: Xubio lo rechaza por vacío o nulo, y
    // cero es un valor, no una ausencia.
    body.utilizaMonedaExtranjera = Number.isFinite(args.utilizaMonedaExtranjera as number)
      ? args.utilizaMonedaExtranjera
      : 0;
  }

  const res = await xubioPost<any>('cobranzaBean', body);
  if (!res.ok) {
    const conocido = res.data?.description || res.data?.error || res.data?.message;
    // Cuando Xubio no manda un mensaje reconocible va el cuerpo crudo recortado: sin eso
    // un 500 no se puede diagnosticar desde acá, porque no hay acceso a sus logs.
    // De una página de error de Tomcat lo único que sirve son las líneas de "Message" y
    // "Description"; el resto es el CSS de la plantilla. Si no están, queda claro que el
    // servidor se rompió sin decir por qué, que también es información.
    const limpio = String(res.crudo || '')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\{[^}]*\}/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const err = conocido || `HTTP ${res.status}${limpio ? ` — contestó: ${limpio.slice(0, 400)}` : ''}`;
    console.error('[xubio] cobranzaBean rechazada:', res.status, res.crudo?.slice(0, 500));
    console.error('[xubio] cuerpo enviado:', JSON.stringify(body).slice(0, 800));
    return { ok: false, error: String(err) };
  }
  return { ok: true, transaccionid: res.data?.transaccionid, numeroRecibo: res.data?.numeroRecibo };
}

// Para deshacer una cobranza cargada por error. Solo se usa sobre las que registró la app
// (la app guarda el transaccionid), nunca sobre una cargada a mano en Xubio.
export async function borrarCobranza(transaccionid: number): Promise<{ ok: boolean; error?: string }> {
  const token = await getToken();
  const res = await fetch(`${BASE}/cobranzaBean/${transaccionid}`, {
    method: 'DELETE',
    headers: { 'Authorization': `Bearer ${token}` },
    cache: 'no-store',
  });
  if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
  return { ok: true };
}

// Borra un comprobante de venta. Quien llama tiene que haber comprobado que no tiene CAE
// (ver api/facturacion/borrar-sin-cae): acá no se mira nada.
export async function borrarComprobanteVenta(transaccionid: number): Promise<{ ok: boolean; error?: string }> {
  const token = await getToken();
  const res = await fetch(`${BASE}/comprobanteVentaBean/${transaccionid}`, {
    method: 'DELETE',
    headers: { 'Authorization': `Bearer ${token}` },
    cache: 'no-store',
  });
  if (!res.ok) return { ok: false, error: `Xubio no lo borró: HTTP ${res.status} ${(await res.text().catch(() => '')).slice(0, 300)}` };
  return { ok: true };
}

// Fecha del ÚLTIMO comprobante emitido en cada letra (A / B).
//
// Hace falta porque la numeración de un punto de venta es correlativa y AFIP no permite que
// un comprobante con número mayor tenga fecha anterior a uno ya emitido. Si quedaron ventas
// viejas sin facturar y en el medio se emitió algo con fecha de hoy, facturar esas ventas
// con su fecha original hace que Xubio rechace la factura entera:
//   "El documento número A-00002-00000849 tiene fecha mayor a la fecha del documento que
//    desea emitir".
export async function ultimaFechaPorLetra(dias = 30): Promise<Record<string, string>> {
  const hoy = new Date();
  const desde = fmtDia(new Date(hoy.getTime() - dias * 86_400_000));
  const comps = await comprobantesEnRango(desde, fmtDia(hoy));
  const out: Record<string, string> = {};
  for (const c of comps || []) {
    const letra = String(c?.numeroDocumento || '').match(/^([A-Z])-/)?.[1];
    if (!letra) continue;
    const f = String(c?.fecha || '').split(/[T ]/)[0];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f)) continue;
    if (!out[letra] || f > out[letra]) out[letra] = f;
  }
  return out;
}

export interface UltimoNumeroPV { pv: string; letra: string; numeroCompleto: string; numero: number; }

// Último número emitido por punto de venta (a partir de los comprobantes recientes)
export async function getUltimosNumerosPorPV(): Promise<UltimoNumeroPV[]> {
  const comps = await xubioGet<any[]>('comprobanteVentaBean');
  const porPV = new Map<string, string>(); // "A-00002" → numeroDocumento máximo
  for (const c of comps || []) {
    const nd = String(c.numeroDocumento || '');
    const m = nd.match(/^([A-Z])-(\d{4,5})-(\d+)$/);
    if (!m) continue;
    const key = `${m[1]}-${m[2]}`;
    const prev = porPV.get(key);
    if (!prev || nd > prev) porPV.set(key, nd);
  }
  return [...porPV.values()].map(nd => {
    const m = nd.match(/^([A-Z])-(\d{4,5})-(\d+)$/)!;
    return { pv: m[2], letra: m[1], numeroCompleto: nd, numero: Number(m[3]) };
  }).sort((a, b) => a.pv.localeCompare(b.pv));
}

// ─────────────────────────────────────────────────────────────
// Emisión de facturas (recurso /facturar)
// ─────────────────────────────────────────────────────────────

export const PV_ID_A = 126160; // PV 00002 — Factura A, electrónica con CAE
export const PV_ID_B = 123457; // PV 00001 — Factura B, sin CAE

// Mapeo de nuestros productos al NOMBRE de producto en Xubio (no hay un código aparte
// cargado en el catálogo — la conexión con Xubio siempre fue por nombre de producto,
// igual que con el cliente en matchClienteXubio más abajo).
export const PRODUCTO_CODIGO = PRODUCTO_XUBIO;

async function xubioPost<T = any>(path: string, body: any): Promise<{ ok: boolean; status: number; data: T; crudo: string }> {
  const token = await getToken();
  const res = await fetch(`${BASE}/${path}`, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  // Se lee como TEXTO y después se intenta parsear. Con `res.json().catch(() => ({}))` un
  // error 500 —que Xubio contesta en HTML o en texto plano— se convertía en un objeto
  // vacío, y el mensaje que llegaba a la pantalla era "HTTP 500" a secas: sin una palabra
  // sobre qué campo estaba mal.
  const crudo = await res.text().catch(() => '');
  let data: any = {};
  try { data = crudo ? JSON.parse(crudo) : {}; } catch { /* no era JSON: queda el texto */ }
  return { ok: res.ok, status: res.status, data, crudo };
}

export interface ClienteXubio { cliente_id: number; nombre: string; }
export async function getClientesXubio(): Promise<ClienteXubio[]> {
  return conMemo('clientes', () => xubioGet<ClienteXubio[]>('clienteBean'));
}

const normNombre = (s: string) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();

// Busca el cliente en Xubio por nombre (normalizado, sin acentos/mayúsculas)
export function matchClienteXubio(nombreLocal: string, clientes: ClienteXubio[]): number | null {
  const target = normNombre(nombreLocal);
  const found = clientes.find(c => normNombre(c.nombre) === target);
  return found ? found.cliente_id : null;
}

export interface FacturaItem { codigo: string; cantidad: number; precio: number; descripcion?: string; }

// Emite una factura en Xubio. Para PV electrónico (A) Xubio saca el CAE en el momento.
export async function emitirFactura(args: { clienteId: number; esA: boolean; fecha: string; items: FacturaItem[] }):
  Promise<{ ok: boolean; numeroDocumento?: string; cae?: string; transaccionid?: number; error?: string }> {
  const fechaVto = (() => { const d = new Date(args.fecha + 'T12:00:00'); d.setDate(d.getDate() + 5); return fmtDia(d); })();
  const body = {
    tipo: 1,
    cliente: { ID: args.clienteId },
    fecha: args.fecha,
    fechaVto,
    puntoVenta: { ID: args.esA ? PV_ID_A : PV_ID_B },
    condicionDePago: 1,
    deposito: { codigo: 'DEPOSITO_UNIVERSAL' },
    transaccionProductoItems: args.items.map(it => ({
      // Conexión con el producto por NOMBRE, no por código (mismo criterio que el
      // cliente en matchClienteXubio) — Xubio no tiene un código propio cargado para
      // estos productos.
      producto: { nombre: it.codigo },
      descripcion: it.descripcion || '',
      cantidad: it.cantidad,
      precio: it.precio,
      precioconivaincluido: it.precio,
      montoExento: 0,
      porcentajeDescuento: 0,
    })),
  };
  const res = await xubioPost<any>('facturar', body);
  if (!res.ok) {
    const err = res.data?.description || res.data?.error || `HTTP ${res.status}`;
    return { ok: false, error: String(err) };
  }
  return { ok: true, numeroDocumento: res.data?.numeroDocumento, cae: res.data?.cae || res.data?.CAE, transaccionid: res.data?.transaccionid };
}

// ── Nota de crédito ───────────────────────────────────────────────────────────────────
//
// El mismo endpoint y el mismo cuerpo que la factura, con `tipo: 3`. No es una suposición:
// se leyeron las 41 notas ya emitidas en Xubio y traen EXACTAMENTE las mismas claves que las
// facturas —mismo punto de venta, mismo circuito, mismo depósito— con los importes en
// negativo y su CAE. O sea que Xubio arma la NC con lo mismo y se encarga de la parte fiscal.
//
// Las cantidades y los precios van en POSITIVO, igual que en una factura: lo que convierte la
// NC en un crédito es el tipo, no el signo. Los importes vuelven en negativo al leerla, que es
// como la app ya los interpreta en los saldos.
//
// ── EL COMPROBANTE ASOCIADO ─────────────────────────────────────────
//
// Esto antes decía que por API no se podía declarar, porque al LEER las notas ya emitidas
// no aparece ningún campo que referencie la factura. Era una conclusión sacada de la
// respuesta del GET, y estaba mal: el bean de escritura tiene más campos que los que la
// lectura devuelve.
//
// El campo es `comprobanteAsociado` de ComprobanteVentaBean, y es el `transaccionid` de la
// factura original — no su número. Está en la especificación de Xubio
// (https://xubio.com/API/1.1/swagger.json, nov-2026), junto con el endpoint
// /comprobantesAsociados, que devuelve justamente las facturas de un cliente con el id que
// hay que mandar acá.
//
// Sin esto ARCA no deja presentar la nota: exige el comprobante al que corrige. Por eso
// ahora se resuelve el id ANTES de emitir, y si no se encuentra la nota sale igual pero
// avisando (`sinAsociar`), porque una NC emitida sin asociar se arregla en Xubio y una
// venta que no se pudo acreditar, no.
//
// El número sigue yendo también en `descripcion`: la asociación formal es un id que no se
// ve, y el que mira el comprobante necesita leer de qué factura es.
// Las facturas de un cliente que Xubio ofrece para asociar, con el id que hay que mandar
// como `comprobanteAsociado`. tipoComprobante: 1 = factura, 3 = nota de crédito.
export interface ComprobanteAsociable { idComprobante: number; numeroComprobante: string; tipoComprobante: number }
export async function comprobantesAsociables(clienteId: number, tipoComprobante = 1): Promise<ComprobanteAsociable[]> {
  const r = await xubioGet<any>(`comprobantesAsociados?clienteId=${clienteId}&tipoComprobante=${tipoComprobante}`);
  // La especificación declara un objeto y el endpoint devuelve una lista. Se aceptan las
  // dos formas: si alguna vez cambia, no queremos que el campo deje de viajar en silencio.
  const arr = Array.isArray(r) ? r : r ? [r] : [];
  return arr
    .map((c: any) => ({
      idComprobante: Number(c?.idComprobante) || 0,
      numeroComprobante: String(c?.numeroComprobante || '').trim(),
      tipoComprobante: Number(c?.tipoComprobante) || 0,
    }))
    .filter((c: ComprobanteAsociable) => c.idComprobante > 0);
}

// ── El transaccionid de un comprobante recién emitido, buscado por su número ─────────
//
// Marcos, 17-dic-2026: una NC de Poly sobre B-00001-00000667 quedó con "El comprobante no
// tiene transaccionid: no se puede autorizar ni enviar", y en Xubio ya figuraba. Xubio
// devolvió el comprobante creado pero sin ese campo: la nota existía y la app no tenía con
// qué pedirle el CAE ni con qué mandarla.
//
// Sin esto el único camino era esperar al barrido de la noche, que la encuentra en Xubio y
// la vuelve a encolar. Un comprobante emitido que se queda sin CAE hasta mañana es
// exactamente lo que el pedido del 30-nov vino a terminar.
//
// Ventana corta: esto se usa sobre algo que se acaba de emitir. Mirar un año sería pedirle
// a Xubio la lista entera para encontrar una fila de hoy.
export async function transaccionidPorNumero(numero: string, diasAtras = 7): Promise<number> {
  const clave = claveComprobante(numero);
  if (!clave) return 0;
  const hoy = new Date();
  const desde = fmtDia(new Date(hoy.getTime() - diasAtras * 86_400_000));
  const lista = await getComprobantes(desde, fmtDia(hoy)).catch((e) => {
    console.error('[xubio] no se pudo buscar el transaccionid de', numero, e);
    return [] as any[];
  });
  const c = lista.find((x: any) => claveComprobante(x?.numeroDocumento) === clave);
  return Number(c?.transaccionid) || 0;
}

// El transaccionid de una factura, buscado por su número. La comparación es por clave y no
// literal: "A-00002-00000878" y "A 2-878" son el mismo comprobante (ver comprobantes.ts).
export async function idDeFacturaParaAsociar(clienteId: number, numeroFactura: string): Promise<number | null> {
  const clave = claveComprobante(numeroFactura);
  if (!clave) return null;

  // ── Primero por la lista de comprobantes, que sabemos que funciona ────────────
  //
  // `comprobantesAsociados` es el endpoint que Xubio documenta para esto, pero en nuestra
  // cuenta vino vacío y las notas salían sin vincular sin que nadie supiera por qué
  // (30-nov-2026). La lista de comprobantes trae `transaccionid` y `numeroDocumento`, que
  // es exactamente lo que hace falta — se confirmó leyendo A-00002-00001055, que devolvió
  // transaccionid 101090117.
  //
  // Se busca acá primero y el endpoint documentado queda de respaldo: el que anda manda.
  //
  // Sale de la copia de la noche, que ya la tiene casi siempre: pedirle a Xubio el año
  // entero en cada nota era buena parte de la demora que cortaba la emisión.
  const { buscarComprobante } = await import('./xubioCache');
  const enLista = await buscarComprobante(numeroFactura, claveComprobante, 365).catch((e) => {
    console.error('[xubio] no se pudo leer la lista de comprobantes para asociar:', e);
    return undefined;
  });
  const idEnLista = Number(enLista?.transaccionid) || 0;
  if (idEnLista > 0) return idEnLista;

  const lista = await comprobantesAsociables(clienteId, 1).catch((e) => {
    console.error('[xubio] no se pudieron leer los comprobantes asociables:', e);
    return [] as ComprobanteAsociable[];
  });
  const f = lista.find((c) => claveComprobante(c.numeroComprobante) === clave);
  return f ? f.idComprobante : null;
}

// Un comprobante entero por su transaccionid. La LISTA viene resumida y no trae el campo
// que vincula una NC con su factura: para verlo hay que pedir el documento solo.
export async function leerComprobante(transaccionid: number): Promise<any | null> {
  for (const path of [`comprobanteVentaBean/${transaccionid}`, `comprobanteVentaBean?transaccionid=${transaccionid}`]) {
    try {
      const r = await xubioGet<any>(path);
      const uno = Array.isArray(r) ? r[0] : r;
      if (uno && typeof uno === 'object') return uno;
    } catch { /* se prueba la otra forma */ }
  }
  return null;
}

export async function emitirNotaCredito(args: {
  clienteId: number; esA: boolean; fecha: string; items: FacturaItem[]; facturaOriginal: string;
  // El transaccionid de la factura original. Si no viene, se busca por número.
  facturaId?: number;
  usuario?: string;
  // Se llama apenas Xubio contesta que la nota salió, antes de releerla, pedir el CAE o
  // mandar el mail: es donde quien emite la anota. Ver registroDeNota en notaCredito.ts.
  alEmitir?: (nota: { numero: string; transaccionid: number; cae: string }) => Promise<void>;
}): Promise<{ ok: boolean; numeroDocumento?: string; cae?: string; transaccionid?: number; error?: string; sinAsociar?: boolean; importeTotal?: number; duplicada?: boolean }> {
  // ── La traba contra la nota repetida ──────────────────────────────────────────────
  //
  // Va acá adentro y no en cada pantalla porque los tres caminos que emiten una NC —por
  // cantidades, por importe y por precio— pasan todos por esta función. Puesta en las
  // pantallas habría que acordarse de ponerla tres veces, y la cuarta pantalla que se
  // escriba el año que viene no la tendría. Ver lib/ncDuplicada.ts.
  const reserva = await reservarNC(String(args.facturaOriginal || ''), String(args.usuario || ''));
  if (!reserva.ok) return { ok: false, error: reserva.error, duplicada: true };
  const token = reserva.token;

  const facturaId = args.facturaId && args.facturaId > 0
    ? args.facturaId
    : await idDeFacturaParaAsociar(args.clienteId, args.facturaOriginal);
  if (!facturaId) {
    console.error(`[xubio] NC de ${args.facturaOriginal}: no se encontró la factura en Xubio para asociarla`);
  }
  const body: Record<string, any> = {
    tipo: 3,
    cliente: { ID: args.clienteId },
    fecha: args.fecha,
    fechaVto: args.fecha,
    puntoVenta: { ID: args.esA ? PV_ID_A : PV_ID_B },
    condicionDePago: 1,
    deposito: { codigo: 'DEPOSITO_UNIVERSAL' },
    // ── La asociación formal, la que ARCA exige ───────────────────────────
    //
    // El transaccionid de la factura va en `comprobante`, NO en `comprobanteAsociado`.
    // Estábamos mandando el id en el campo equivocado y por eso las notas salían sueltas
    // sin que nada fallara: Xubio aceptaba el bean e ignoraba el campo.
    //
    // Se confirmó leyendo la NC A-00002-00000072, que Marcos había vinculado a mano
    // (30-nov-2026). Su bean dice, textual:
    //
    //     "comprobante": 100388147,     ← el transaccionid de la factura A-00002-00001040
    //     "comprobanteAsociado": 1      ← el TIPO del comprobante asociado, no su id
    //
    // Los dos campos se mandan juntos o ninguno: un id con 0 o null es peor que no
    // mandarlo, porque Xubio podría rechazar la nota entera.
    ...(facturaId ? { comprobante: facturaId, comprobanteAsociado: 1 } : {}),
    descripcion: `NC por la factura ${args.facturaOriginal}`,
    transaccionProductoItems: args.items.map((it) => ({
      producto: { nombre: it.codigo },
      descripcion: it.descripcion || '',
      cantidad: it.cantidad,
      precio: it.precio,
      precioconivaincluido: it.precio,
      montoExento: 0,
      porcentajeDescuento: 0,
    })),
  };
  const res = await xubioPost<any>('facturar', body);
  if (!res.ok) {
    const err = res.data?.description || res.data?.error || res.crudo?.slice(0, 300) || `HTTP ${res.status}`;
    // Un rechazo de Xubio SÍ se cierra como error: ahí no salió nada y el reintento es
    // legítimo y hasta deseable. Lo que no se puede cerrar es el corte por tiempo, que no
    // pasa por acá — y esa marca abierta es justamente la que frena el segundo intento.
    await cerrarNC(token, 'error', '', String(err));
    return { ok: false, error: String(err) };
  }
  // Primero anotarla, y recién después todo lo demás. No puede tirar: la nota ya existe.
  await args.alEmitir?.({
    numero: String(res.data?.numeroDocumento || ''),
    transaccionid: Number(res.data?.transaccionid) || 0,
    cae: String(res.data?.cae || res.data?.CAE || ''),
  }).catch((e) => console.error('[xubio] NC emitida pero falló el registro:', e));
  await cerrarNC(token, 'ok', String(res.data?.numeroDocumento || ''));
  // ── ¿Quedó vinculada de verdad? ─────────────────────────────────────
  //
  // Hasta ahora `sinAsociar` decía si habíamos ENCONTRADO la factura, no si Xubio guardó el
  // vínculo. Son dos cosas distintas, y la diferencia la pagaba ARCA: la app decía que
  // estaba bien y el comprobante salía suelto igual.
  //
  // Ahora se relee la nota recién emitida y se mira si alguna clave la ata a otro
  // comprobante. Si la lectura falla, no se afirma nada: se informa lo que se sabe.
  let verificado: boolean | null = null;
  // Si Xubio no lo devolvió, se busca por número: la nota ya existe allá y sin este dato
  // la app no puede pedirle el CAE ni mandársela al cliente. Ver transaccionidPorNumero.
  let idNC = Number(res.data?.transaccionid) || 0;
  if (!idNC && res.data?.numeroDocumento) {
    idNC = await transaccionidPorNumero(String(res.data.numeroDocumento));
    if (idNC) console.error(`[xubio] NC ${res.data.numeroDocumento}: Xubio no devolvió transaccionid, se encontró por número (${idNC}).`);
  }
  if (facturaId && idNC > 0) {
    const bean = await leerComprobante(idNC).catch(() => null);
    if (bean) {
      // Se mira EXACTAMENTE el campo que lleva el id, y que sea el de esta factura. Mirar
      // `comprobanteAsociado` daría por buena cualquier nota: ese campo vale 1 siempre.
      verificado = Number(bean?.comprobante) === facturaId;
      if (!verificado) {
        console.error(`[xubio] NC ${res.data?.numeroDocumento}: se mandó comprobante=${facturaId} `
          + `y la nota volvió con comprobante=${bean?.comprobante}. Claves: ${Object.keys(bean).join(', ')}`);
      }
    }
  }

  return {
    ok: true,
    numeroDocumento: res.data?.numeroDocumento,
    cae: res.data?.cae || res.data?.CAE,
    transaccionid: idNC || undefined,
    // Lo que la nota acredita DE VERDAD, con IVA. Los ítems se mandan al precio neto y el
    // IVA lo agrega Xubio, así que la suma de cantidad × precio que calculó la app es un
    // 10,5% menor en los clientes A. Esa suma era la que se guardaba, y después se restaba
    // de una factura que sí viene con IVA: toda factura corregida quedaba con un saldo
    // falso del 10,5% de la nota. Se devuelve el total de Xubio para guardar ese.
    // Viene en negativo en los comprobantes: acá importa cuánto se acreditó.
    importeTotal: Math.abs(Math.round(Number(res.data?.importetotal) || 0)) || undefined,
    // Se emitió pero sin la asociación formal: hay que vincularla a mano en Xubio antes de
    // presentarla. Decirlo es la diferencia entre arreglarlo hoy y descubrirlo en ARCA.
    //
    // `verificado === false` quiere decir que la mandamos y Xubio no la guardó: eso también
    // es una nota sin asociar, aunque de nuestro lado estuviera todo bien.
    sinAsociar: !facturaId || verificado === false,
  };
}

export interface VentaMes { mes: string; total: number; cantidad: number; }

// Ventas (facturadas en Xubio) por mes en $, últimos N meses
export async function getVentasMensuales(meses = 6): Promise<VentaMes[]> {
  const hoy = new Date();
  const out: VentaMes[] = [];
  const rangos = Array.from({ length: meses }, (_, i) => {
    const d = new Date(hoy.getFullYear(), hoy.getMonth() - i, 1);
    const y = d.getFullYear(), mo = d.getMonth();
    const ultimoDia = new Date(y, mo + 1, 0).getDate();
    return {
      mes: `${y}-${String(mo + 1).padStart(2, '0')}`,
      desde: `${y}-${String(mo + 1).padStart(2, '0')}-01`,
      hasta: `${y}-${String(mo + 1).padStart(2, '0')}-${String(ultimoDia).padStart(2, '0')}`,
    };
  });
  const resultados = await Promise.all(rangos.map(async r => {
    const comps = await comprobantesEnRango(r.desde, r.hasta);
    const total = comps.reduce((a, c) => a + (Number(c.importetotal) || 0), 0);
    return { mes: r.mes, total, cantidad: comps.length };
  }));
  out.push(...resultados);
  return out;
}

// ══ El CAE y el mail al cliente, por API ══════════════════════════════════════════════
//
// Acá decía —en lib/caePendientes.ts— que el plan de Xubio no permitía pedir el CAE ni
// mandar la factura por correo desde la API, y que esos dos pasos había que hacerlos a
// mano. Era falso, y costó caro: Marcos entraba a Xubio los lunes y los jueves a las 9 a
// apretar dos botones, factura por factura.
//
// El swagger público (https://xubio.com/API/1.1/swagger.json) tiene los dos endpoints:
//
//   POST /solicitarCAE               { transaccionId }  → SolicitarCAEBean
//   POST /enviarTransaccionPorMail   { transaccionId, destinatarios, asunto, cuerpo }
//
// Es la segunda vez que una conclusión sacada de lo que la API DEVUELVE resulta equivocada
// sobre lo que la API ACEPTA (la primera fue `comprobanteAsociado`). Cuando no se encuentra
// algo, la pregunta correcta no es "¿se podrá?" sino "¿qué dice la especificación?".

export interface ResultadoCae {
  ok: boolean;
  cae?: string;
  vencimiento?: string;
  error?: string;
}

// Pide el CAE de un comprobante ya creado. Es lo que en la pantalla de Xubio hace el botón
// "Obtener Comp. Electrónico": hasta que no se aprieta, el comprobante existe en Xubio pero
// no en AFIP.
export async function solicitarCae(transaccionid: number): Promise<ResultadoCae> {
  if (!(transaccionid > 0)) return { ok: false, error: 'Falta el transaccionid del comprobante.' };
  const res = await xubioPost<any>('solicitarCAE', { transaccionId: transaccionid });
  if (!res.ok) {
    const err = res.data?.description || res.data?.error || res.crudo?.slice(0, 300) || `HTTP ${res.status}`;
    return { ok: false, error: String(err) };
  }
  const cae = String(res.data?.CAE || res.data?.cae || '').trim();
  // Un 200 sin CAE no es un éxito: AFIP puede haber rechazado y Xubio contestar igual. Si
  // esto se diera por bueno, la factura quedaría marcada como autorizada sin estarlo.
  if (!cae) return { ok: false, error: `Xubio contestó OK pero sin CAE: ${res.crudo?.slice(0, 200) || 'respuesta vacía'}` };
  return { ok: true, cae, vencimiento: String(res.data?.CAEFechaVto || res.data?.caefechaVto || '') };
}

export interface ResultadoMailXubio {
  ok: boolean;
  error?: string;
  // A quiénes llegó de verdad. Con varias direcciones puede llegar a unas y a otras no.
  enviados?: string[];
}

// Manda el comprobante por mail desde Xubio, con el PDF adjunto como lo arma Xubio. Se
// manda desde allá y no desde la app a propósito: el PDF oficial es el de Xubio, y armar
// otro sería tener dos facturas distintas del mismo comprobante dando vueltas.
//
// ── Varias direcciones: una llamada por cada una ─────────────────────────────────
//
// Acá estaba escrito que Xubio separa varios destinatarios con coma. Era una suposición, y
// el 2-dic-2026 se cayó: la NC de NAF —que tiene dos mails en la ficha— volvió con "el
// formato de alguno de los correos del cliente es inválido" y no le llegó a NADIE. Es la
// tercera vez en esta app que una conclusión sobre lo que la API ACEPTA sale de mirar lo
// que la API DEVUELVE.
//
// Entonces: se prueba junto —por si de verdad lo acepta, y es un mail solo para el
// cliente— y si falla se manda de a una. Que el cliente reciba dos mails es infinitamente
// mejor que no reciba ninguno, que es lo que pasaba.
export async function enviarComprobantePorMail(args: {
  transaccionid: number;
  destinatarios: string[];
  asunto?: string;
  cuerpo?: string;
}): Promise<ResultadoMailXubio> {
  const destinos = (args.destinatarios || []).map((x) => String(x || '').trim()).filter((x) => x.includes('@'));
  if (!(args.transaccionid > 0)) return { ok: false, error: 'Falta el transaccionid del comprobante.' };
  if (!destinos.length) return { ok: false, error: 'El cliente no tiene ninguna dirección de mail válida.' };

  const mandarA = async (quienes: string[]): Promise<{ ok: boolean; error?: string }> => {
    const res = await xubioPost<any>('enviarTransaccionPorMail', {
      transaccionId: args.transaccionid,
      destinatarios: quienes.join(','),
      ...(args.asunto ? { asunto: args.asunto } : {}),
      ...(args.cuerpo ? { cuerpo: args.cuerpo } : {}),
    });
    if (res.ok) return { ok: true };
    const err = res.data?.description || res.data?.error || res.crudo?.slice(0, 300) || `HTTP ${res.status}`;
    return { ok: false, error: String(err) };
  };

  const junto = await mandarA(destinos);
  if (junto.ok) return { ok: true, enviados: destinos };
  if (destinos.length === 1) return { ok: false, error: `${junto.error} (${destinos[0]})`, enviados: [] };

  // De a una. Se informa a quién llegó y a quién no, con la dirección: "el formato de
  // alguno de los correos es inválido" sin decir cuál obliga a adivinar entre dos.
  const enviados: string[] = [];
  const fallaron: string[] = [];
  for (const uno of destinos) {
    const r = await mandarA([uno]);
    if (r.ok) enviados.push(uno);
    else fallaron.push(`${uno}: ${r.error}`);
  }
  if (!enviados.length) {
    return { ok: false, error: `no se pudo mandar a ninguna dirección — ${fallaron.join(' · ')}`, enviados: [] };
  }
  return {
    ok: true,
    enviados,
    error: fallaron.length ? `no llegó a ${fallaron.join(' · ')}` : undefined,
  };
}
