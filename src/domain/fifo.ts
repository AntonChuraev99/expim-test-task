// FIFO-движок: чистая функция без БД.
//
// Правила:
//  1. Партии товара идут по (date, id), продажи — по (date, id). Товары считаются раздельно.
//  2. Продажа списывает только партии с date <= sale.date, начиная с самой старой непустой.
//  3. Если остатка не хватает — недостача (shortage) на недостающее количество.
//     Будущую партию не берём: иначе поступление задним числом не меняло бы прошлую себестоимость.

export type FifoReceipt = { id: number; productId: number; date: string; qty: number; unitCost: number };
export type FifoSale = { id: number; productId: number; date: string; qty: number };
export type FifoAllocation = { saleId: number; receiptId: number; qty: number; unitCost: number };
export type FifoShortage = { saleId: number; productId: number; qty: number };
export type FifoResult = { allocations: FifoAllocation[]; shortages: FifoShortage[] };

const byDateThenId = (a: { date: string; id: number }, b: { date: string; id: number }): number =>
  a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id;

function groupByProduct<T extends { productId: number }>(rows: readonly T[]): Map<number, T[]> {
  const map = new Map<number, T[]>();
  for (const row of rows) {
    const list = map.get(row.productId);
    if (list) list.push(row);
    else map.set(row.productId, [row]);
  }
  return map;
}

export function computeFifo(receipts: readonly FifoReceipt[], sales: readonly FifoSale[]): FifoResult {
  const allocations: FifoAllocation[] = [];
  const shortages: FifoShortage[] = [];
  const receiptsByProduct = groupByProduct(receipts);
  const salesByProduct = groupByProduct(sales);

  for (const [productId, productSales] of salesByProduct) {
    const batches = [...(receiptsByProduct.get(productId) ?? [])]
      .sort(byDateThenId)
      .map((r) => ({ ...r, left: r.qty }));
    // Индекс первой партии с ненулевым остатком: всё левее уже выбрано полностью.
    let head = 0;

    for (const sale of [...productSales].sort(byDateThenId)) {
      let need = sale.qty;
      for (let i = head; i < batches.length && need > 0; i++) {
        const batch = batches[i];
        if (batch.date > sale.date) break; // дальше только будущие партии
        if (batch.left === 0) continue;
        const take = Math.min(batch.left, need);
        batch.left -= take;
        need -= take;
        allocations.push({ saleId: sale.id, receiptId: batch.id, qty: take, unitCost: batch.unitCost });
      }
      while (head < batches.length && batches[head].left === 0) head++;
      if (need > 0) shortages.push({ saleId: sale.id, productId, qty: need });
    }
  }
  return { allocations, shortages };
}
