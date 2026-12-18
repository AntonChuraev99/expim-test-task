// Пересчёт FIFO: читает receipts/sales/returns, считает чистой функцией, перезаписывает результат.
// Вызывается внутри транзакции той операции, которая изменила данные.
import type { Db } from '../db.ts';
import { computeFifo } from '../domain/fifo.ts';
import type { FifoReceipt, FifoReturn, FifoSale, FifoShortage } from '../domain/fifo.ts';

/** Полный пересчёт (допустимо для прототипа). Возвращает недостачи после пересчёта. */
export function recalcFifo(db: Db): FifoShortage[] {
  const receipts = db
    .prepare('SELECT id, product_id AS productId, receipt_date AS date, qty, unit_cost AS unitCost FROM receipts')
    .all() as FifoReceipt[];
  const sales = db
    .prepare('SELECT id, product_id AS productId, sale_date AS date, qty FROM sales')
    .all() as FifoSale[];
  const returns = (db.prepare(
    `SELECT r.id, r.sale_id AS saleId, s.product_id AS productId, r.return_date AS date, r.qty, r.restock
     FROM returns r JOIN sales s ON s.id = r.sale_id`,
  ).all() as (Omit<FifoReturn, 'restock'> & { restock: number })[]).map((r) => ({ ...r, restock: r.restock === 1 }));

  const { allocations, returnLayers, shortages } = computeFifo(receipts, sales, returns);

  db.exec('DELETE FROM fifo_allocations; DELETE FROM fifo_return_layers; DELETE FROM fifo_shortages;');
  const insAlloc = db.prepare(
    'INSERT INTO fifo_allocations (sale_id, receipt_id, return_id, qty, unit_cost) VALUES (?, ?, ?, ?, ?)',
  );
  for (const a of allocations) insAlloc.run(a.saleId, a.receiptId, a.returnId, a.qty, a.unitCost);
  // Порядок вставки важен: id возвратных слоёв повторяет seq кусков (очередь FIFO), на нём сортирует stock.sql.
  const insLayer = db.prepare('INSERT INTO fifo_return_layers (return_id, receipt_id, qty, unit_cost) VALUES (?, ?, ?, ?)');
  for (const l of returnLayers) insLayer.run(l.returnId, l.receiptId, l.qty, l.unitCost);
  const insShort = db.prepare('INSERT INTO fifo_shortages (sale_id, qty) VALUES (?, ?)');
  for (const s of shortages) insShort.run(s.saleId, s.qty);

  return shortages;
}

/** Текущие недостачи из БД: sale_id → qty. */
export function readShortages(db: Db): Map<number, number> {
  const rows = db.prepare('SELECT sale_id AS saleId, qty FROM fifo_shortages').all() as { saleId: number; qty: number }[];
  return new Map(rows.map((r) => [r.saleId, r.qty]));
}
