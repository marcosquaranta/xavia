import { appendRowObj, readSheet, updateRow } from './sheets';
import type { Articulo, StockMes } from './types';

// ── Guardar una fila de Stocks ───────────────────────────────────────────────────────
//
// Una sola función para escribir el stock de un artículo en un mes, porque hay más de una
// pantalla que lo hace: la tabla de Stocks (que carga todo junto desde la compu) y el conteo
// del celular (que carga sólo el stock final, caminando el galpón). Si cada una escribiera
// por su cuenta, la cuenta del uso y el arrastre al mes siguiente tendrían dos versiones, y
// la del celular sería la que nadie mira hasta que el EERR da raro.
//
// Los campos que no se pasan NO se pisan: `undefined` significa "no lo toques". Eso es lo que
// le permite al conteo mandar solamente stock_final sin borrar las compras del mes.

export interface GuardarStockMesInput {
  id_articulo: string;
  anio: number | string;
  mes: number | string;
  stock_inicial?: number | string | null;
  compras?: number | string | null;
  stock_final?: number | string | null;
  precio_unitario?: number | string | null;
  notas?: string | null;
  usuario: string;
}

function n(v: any): number { const x = Number(v); return isNaN(x) ? 0 : x; }

/** El stock inicial de un mes es el stock final contado del mes anterior. */
function inicialHeredado(stocks: StockMes[], id_articulo: string, anio: number, mes: number): number {
  let mPrev = mes - 1, aPrev = anio;
  if (mPrev === 0) { mPrev = 12; aPrev--; }
  const prev = stocks.find((s) =>
    String(s.id_articulo) === String(id_articulo) &&
    String(s.anio) === String(aPrev) && String(s.mes) === String(mPrev)
  );
  return n(prev?.stock_final);
}

export async function guardarStockMes(input: GuardarStockMesInput): Promise<{ accion: 'creado' | 'actualizado'; id_stock: string; uso: number }> {
  const { id_articulo, usuario } = input;
  const anio = Number(input.anio), mes = Number(input.mes);
  if (!id_articulo || !anio || !mes) throw new Error('datos_incompletos');

  const [articulos, stocks] = await Promise.all([
    readSheet<Articulo>('Articulos'),
    readSheet<StockMes>('Stocks'),
  ]);

  const art = articulos.find((a) => String(a.id_articulo) === String(id_articulo));
  if (!art) throw new Error('articulo_no_encontrado');

  const existente = stocks.find((s) =>
    String(s.id_articulo) === String(id_articulo) &&
    String(s.anio) === String(anio) && String(s.mes) === String(mes)
  );

  const dado = (v: any) => v !== undefined && v !== null && String(v).trim() !== '';

  // Lo que no viene en el pedido se mantiene: de la fila si ya existe, y si no existe, el
  // inicial se hereda del cierre del mes anterior y el resto arranca en cero.
  const ini = dado(input.stock_inicial) ? n(input.stock_inicial)
    : existente ? n(existente.stock_inicial)
    : inicialHeredado(stocks, id_articulo, anio, mes);
  const comp = dado(input.compras) ? n(input.compras) : n(existente?.compras);
  const fin = dado(input.stock_final) ? n(input.stock_final) : n(existente?.stock_final);
  const uso = ini + comp - fin;
  const precio = n(input.precio_unitario);
  const fechaCarga = new Date().toISOString().split('T')[0];

  // Si el mes siguiente ya tiene fila, su stock_inicial quedó fotografiado cuando se creó:
  // al corregir este stock_final después hay que repropagarlo, o el mes que viene arranca
  // con un número viejo aunque éste ya esté bien.
  async function propagarAlMesSiguiente() {
    let mesSig = mes + 1, anioSig = anio;
    if (mesSig === 13) { mesSig = 1; anioSig = anio + 1; }
    const sig = stocks.find((s) =>
      String(s.id_articulo) === String(id_articulo) &&
      String(s.anio) === String(anioSig) && String(s.mes) === String(mesSig)
    );
    if (sig && n(sig.stock_inicial) !== fin) {
      await updateRow('Stocks', 'id_stock', sig.id_stock, {
        stock_inicial: fin, uso_calculado: fin + n(sig.compras) - n(sig.stock_final),
      });
    }
  }

  if (existente) {
    const updates: Record<string, any> = {
      stock_inicial: ini, compras: comp, stock_final: fin,
      uso_calculado: uso, usuario, fecha_carga: fechaCarga,
    };
    if (input.notas !== undefined && input.notas !== null) updates.notas = input.notas;
    // El precio sólo se pisa si vino uno nuevo: vacío conserva el último conocido.
    if (precio > 0) updates.precio_unitario = precio;
    await updateRow('Stocks', 'id_stock', existente.id_stock, updates);
    await propagarAlMesSiguiente();
    return { accion: 'actualizado', id_stock: existente.id_stock, uso };
  }

  const maxId = stocks
    .map((s) => parseInt(String(s.id_stock || '').replace('STK-', '') || '0'))
    .filter((x) => !isNaN(x))
    .reduce((max, x) => Math.max(max, x), 0);
  const idNuevo = `STK-${String(maxId + 1).padStart(4, '0')}`;

  await appendRowObj('Stocks', {
    id_stock: idNuevo, id_articulo, categoria: art.categoria, articulo: art.articulo,
    unidad_medida: art.unidad_medida, anio, mes,
    stock_inicial: ini, compras: comp, stock_final: fin, uso_calculado: uso,
    precio_unitario: precio || '', notas: input.notas || '', usuario, fecha_carga: fechaCarga,
  });
  await propagarAlMesSiguiente();
  return { accion: 'creado', id_stock: idNuevo, uso };
}
