// Пересчёт FIFO: читает receipts/sales, считает чистой функцией, перезаписывает результат.
// Вызывается внутри транзакции той операции, которая изменила данные.
import type { Db } from '../db.ts';
import { computeFifo } from '../domain/fifo.ts';
import type { FifoReceipt, FifoSale, FifoShortage } from '../domain/fifo.ts';

/** Полный пересчёт (допустимо для прототипа). Возвращает недостачи после пересчёта. */
export function recalcFifo(db: Db): FifoShortage[] {
  const receipts = db
    .prepare('SELECT id, product_id AS productId, receipt_date AS date, qty, unit_cost AS unitCost FROM receipts')
    .all() as FifoReceipt[];
  const sales = db
    .prepare('SELECT id, product_id AS productId, sale_date AS date, qty FROM sales')
    .all() as FifoSale[];

  const { allocations, shortages } = computeFifo(receipts, sales);

  db.exec('DELETE FROM fifo_allocations; DELETE FROM fifo_shortages;');
  const insAlloc = db.prepare('INSERT INTO fifo_allocations (sale_id, receipt_id, qty, unit_cost) VALUES (?, ?, ?, ?)');
  for (const a of allocations) insAlloc.run(a.saleId, a.receiptId, a.qty, a.unitCost);
  const insShort = db.prepare('INSERT INTO fifo_shortages (sale_id, qty) VALUES (?, ?)');
  for (const s of shortages) insShort.run(s.saleId, s.qty);

  return shortages;
}

/** Текущие недостачи из БД: sale_id → qty. */
export function readShortages(db: Db): Map<number, number> {
  const rows = db.prepare('SELECT sale_id AS saleId, qty FROM fifo_shortages').all() as { saleId: number; qty: number }[];
  return new Map(rows.map((r) => [r.saleId, r.qty]));
}
