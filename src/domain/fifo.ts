// FIFO-движок: чистая функция без БД.
//
// Правила:
//  1. Слои остатка товара: партии поступлений и возвратные слои (годные возвраты).
//     Очередь слоёв — по (дата, вид, id): при равной дате партия идёт раньше возвратного слоя.
//     Продажи обрабатываются по (date, id). Товары считаются раздельно.
//  2. Продажа списывает только слои с датой <= sale.date, начиная с самого старого непустого.
//  3. Если остатка не хватает — недостача (shortage) на недостающее количество.
//     Будущий слой не берём: иначе поступление задним числом не меняло бы прошлую себестоимость.
//  4. Возврат забирает единицы своей продажи в ОБРАТНОМ порядке списания: сначала непокрытые
//     (недостача — у них нет себестоимости), затем последний списанный слой.
//     Годный возврат (restock) превращает их в возвратный слой с датой возврата и себестоимостью
//     исходных партий (ссылка на receipt_id сохраняется). Брак (restock = false) на склад
//     ничего не возвращает: себестоимость остаётся в расходах, но единицы всё равно «изымаются»
//     из стека продажи, чтобы следующий возврат по той же продаже взял правильные единицы.

export type FifoReceipt = { id: number; productId: number; date: string; qty: number; unitCost: number };
export type FifoSale = { id: number; productId: number; date: string; qty: number };
export type FifoReturn = { id: number; saleId: number; productId: number; date: string; qty: number; restock: boolean };
/** returnId — не null, если единицы взяты из возвратного слоя (receiptId — исходная партия). */
export type FifoAllocation = { saleId: number; receiptId: number; returnId: number | null; qty: number; unitCost: number };
export type FifoReturnLayer = { returnId: number; receiptId: number; qty: number; unitCost: number };
export type FifoShortage = { saleId: number; productId: number; qty: number };
export type FifoResult = { allocations: FifoAllocation[]; returnLayers: FifoReturnLayer[]; shortages: FifoShortage[] };

type Dated = { date: string; id: number };
const byDateThenId = (a: Dated, b: Dated): number => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id);

type Layer = {
  date: string;
  kind: 0 | 1;             // 0 — партия, 1 — возвратный слой
  id: number;              // id партии или возврата
  seq: number;             // порядок кусков внутри одного возвратного слоя
  receiptId: number;
  returnId: number | null;
  unitCost: number;
  left: number;
};
const layerOrder = (a: Layer, b: Layer): number =>
  (a.date < b.date ? -1 : a.date > b.date ? 1 : a.kind - b.kind || a.id - b.id || a.seq - b.seq);

type Chunk = { receiptId: number; returnId: number | null; qty: number; unitCost: number };
/** Что ещё можно вернуть по продаже: непокрытые единицы и стек списаний. */
type SaleStack = { shortage: number; chunks: Chunk[] };

function groupByProduct<T extends { productId: number }>(rows: readonly T[]): Map<number, T[]> {
  const map = new Map<number, T[]>();
  for (const row of rows) {
    const list = map.get(row.productId);
    if (list) list.push(row);
    else map.set(row.productId, [row]);
  }
  return map;
}

export function computeFifo(
  receipts: readonly FifoReceipt[],
  sales: readonly FifoSale[],
  returns: readonly FifoReturn[] = [],
): FifoResult {
  const allocations: FifoAllocation[] = [];
  const returnLayers: FifoReturnLayer[] = [];
  const shortages: FifoShortage[] = [];
  const receiptsByProduct = groupByProduct(receipts);
  const returnsByProduct = groupByProduct(returns);

  for (const [productId, productSales] of groupByProduct(sales)) {
    const layers: Layer[] = (receiptsByProduct.get(productId) ?? []).map((r) => ({
      date: r.date, kind: 0, id: r.id, seq: 0, receiptId: r.id, returnId: null, unitCost: r.unitCost, left: r.qty,
    }));
    layers.sort(layerOrder);

    const stacks = new Map<number, SaleStack>();
    let pending = [...(returnsByProduct.get(productId) ?? [])].sort(byDateThenId);

    /** Разбирает возвраты с датой <= upTo (null — все), чья продажа уже списана. */
    const applyReturns = (upTo: string | null): void => {
      const rest: FifoReturn[] = [];
      for (const ret of pending) {
        const stack = stacks.get(ret.saleId);
        if (!stack || (upTo !== null && ret.date > upTo)) {
          rest.push(ret);
          continue;
        }
        let need = ret.qty;
        need -= Math.min(stack.shortage, need);
        stack.shortage = Math.max(0, stack.shortage - ret.qty);
        // Последний списанный кусок возвращается первым. Куски одной партии сливаются.
        const pieces = new Map<number, Chunk>();
        while (need > 0 && stack.chunks.length > 0) {
          const top = stack.chunks[stack.chunks.length - 1];
          const take = Math.min(top.qty, need);
          top.qty -= take;
          need -= take;
          if (top.qty === 0) stack.chunks.pop();
          const piece = pieces.get(top.receiptId);
          if (piece) piece.qty += take;
          else pieces.set(top.receiptId, { receiptId: top.receiptId, returnId: ret.id, qty: take, unitCost: top.unitCost });
        }
        // need > 0 здесь значит, что вернули больше, чем продали (данные площадки) — лишнее без себестоимости.
        if (!ret.restock) continue;
        let seq = 0;
        for (const p of pieces.values()) {
          returnLayers.push({ returnId: ret.id, receiptId: p.receiptId, qty: p.qty, unitCost: p.unitCost });
          layers.push({
            date: ret.date, kind: 1, id: ret.id, seq: seq++, receiptId: p.receiptId, returnId: ret.id,
            unitCost: p.unitCost, left: p.qty,
          });
        }
        layers.sort(layerOrder);
      }
      pending = rest;
    };

    for (const sale of [...productSales].sort(byDateThenId)) {
      applyReturns(sale.date);
      const chunks: Chunk[] = [];
      let need = sale.qty;
      for (const layer of layers) {
        if (need === 0 || layer.date > sale.date) break; // слои отсортированы: дальше только будущие
        if (layer.left === 0) continue;
        const take = Math.min(layer.left, need);
        layer.left -= take;
        need -= take;
        chunks.push({ receiptId: layer.receiptId, returnId: layer.returnId, qty: take, unitCost: layer.unitCost });
        allocations.push({ saleId: sale.id, receiptId: layer.receiptId, returnId: layer.returnId, qty: take, unitCost: layer.unitCost });
      }
      if (need > 0) shortages.push({ saleId: sale.id, productId, qty: need });
      stacks.set(sale.id, { shortage: need, chunks: chunks.map((c) => ({ ...c })) });
    }
    // Возвраты после последней продажи тоже дают слои — они нужны остатку.
    applyReturns(null);
  }
  return { allocations, returnLayers, shortages };
}
