// Ручные операции: создание и удаление поступлений и продаж.
// Каждая операция и пересчёт FIFO идут одной транзакцией. Если после пересчёта появилась
// недостача там, где её не было (или она выросла), — ROLLBACK и 422 { error, shortages }.
import { transaction } from '../db.ts';
import type { Db } from '../db.ts';
import { HttpError, notFound, badRequest } from '../errors.ts';
import { readShortages, recalcFifo } from './recalc.ts';
import {
  requireDate, requireMarketplace, requireMoney, requireObject, requirePositiveInt,
} from '../validation.ts';

export type ShortageInfo = {
  saleId: number;
  saleDate: string;
  marketplace: string;
  productId: number;
  productName: string;
  qty: number;
  message: string;
};

export function describeShortage(db: Db, saleId: number, qty: number): ShortageInfo {
  const s = db.prepare(
    `SELECT s.sale_date AS saleDate, s.marketplace, s.product_id AS productId, p.name AS productName
     FROM sales s JOIN products p ON p.id = s.product_id WHERE s.id = ?`,
  ).get(saleId) as { saleDate: string; marketplace: string; productId: number; productName: string };
  return {
    saleId, saleDate: s.saleDate, marketplace: s.marketplace, productId: s.productId, productName: s.productName, qty,
    message: `Недостача ${qty} шт. «${s.productName}» в продаже #${saleId} от ${s.saleDate}: `
      + 'на дату продажи нет столько поступлений',
  };
}

/** Выполняет изменение, пересчитывает FIFO и откатывает всё, если появились новые недостачи. */
function withFifoGuard<T>(db: Db, change: () => T): T {
  return transaction(db, () => {
    const before = readShortages(db);
    const result = change();
    const after = recalcFifo(db);
    const fresh = after.filter((s) => s.qty > (before.get(s.saleId) ?? 0));
    if (fresh.length > 0) {
      const shortages = fresh.map((s) => describeShortage(db, s.saleId, s.qty));
      throw new HttpError(422, 'Операция создаёт недостачу товара по FIFO: '
        + shortages.map((s) => s.message).join('; '), { shortages });
    }
    return result;
  });
}

function requireProduct(db: Db, productId: number): void {
  if (!db.prepare('SELECT 1 FROM products WHERE id = ?').get(productId)) {
    throw badRequest(`Товар с id ${productId} не найден`);
  }
}

export function createReceipt(db: Db, body: unknown): { id: number } {
  const b = requireObject(body, 'Тело запроса');
  const date = requireDate(b.date, 'date');
  const productId = requirePositiveInt(b.productId, 'productId');
  const qty = requirePositiveInt(b.qty, 'qty');
  const unitCost = requireMoney(b.unitCost, 'unitCost');
  requireProduct(db, productId);

  return withFifoGuard(db, () => {
    const res = db.prepare(
      `INSERT INTO receipts (product_id, receipt_date, qty, unit_cost, source) VALUES (?, ?, ?, ?, 'manual')`,
    ).run(productId, date, qty, unitCost);
    return { id: Number(res.lastInsertRowid) };
  });
}

const SALE_EXPENSE_FIELDS = ['commission', 'logistics', 'advertising', 'other'] as const;

export function createSale(db: Db, body: unknown): { id: number } {
  const b = requireObject(body, 'Тело запроса');
  const date = requireDate(b.date, 'date');
  const marketplace = requireMarketplace(b.marketplace);
  const productId = requirePositiveInt(b.productId, 'productId');
  const qty = requirePositiveInt(b.qty, 'qty');
  const unitPrice = requireMoney(b.unitPrice, 'unitPrice');
  const expenses: [string, number][] = [];
  if (b.expenses !== undefined && b.expenses !== null) {
    const e = requireObject(b.expenses, 'Поле «expenses»');
    for (const key of Object.keys(e)) {
      if (!(SALE_EXPENSE_FIELDS as readonly string[]).includes(key)) {
        throw badRequest(`Поле «expenses.${key}»: допустимы ${SALE_EXPENSE_FIELDS.join(', ')}`);
      }
    }
    for (const category of SALE_EXPENSE_FIELDS) {
      if (e[category] === undefined || e[category] === null) continue;
      const amount = requireMoney(e[category], `expenses.${category}`);
      if (amount > 0) expenses.push([category, amount]);
    }
  }
  requireProduct(db, productId);

  return withFifoGuard(db, () => {
    const saleId = Number(db.prepare(
      `INSERT INTO sales (product_id, marketplace, sale_date, qty, unit_price, source) VALUES (?, ?, ?, ?, ?, 'manual')`,
    ).run(productId, marketplace, date, qty, unitPrice).lastInsertRowid);
    const insExpense = db.prepare(
      `INSERT INTO expenses (expense_date, category, amount, marketplace, product_id, sale_id, source)
       VALUES (?, ?, ?, ?, ?, ?, 'manual')`,
    );
    for (const [category, amount] of expenses) insExpense.run(date, category, amount, marketplace, productId, saleId);
    return { id: saleId };
  });
}

function parseId(raw: string): number {
  if (!/^\d+$/.test(raw)) throw badRequest('id должен быть целым числом больше 0');
  return requirePositiveInt(Number(raw), 'id');
}

export function deleteReceipt(db: Db, rawId: string): void {
  const id = parseId(rawId);
  withFifoGuard(db, () => {
    // Списания из этой партии удаляются каскадом и тут же пересчитываются заново.
    const res = db.prepare('DELETE FROM receipts WHERE id = ?').run(id);
    if (res.changes === 0) throw notFound(`Поступление #${id} не найдено`);
  });
}

export function deleteSale(db: Db, rawId: string): void {
  const id = parseId(rawId);
  withFifoGuard(db, () => {
    // Расходы продажи и её списания удаляются каскадом (ON DELETE CASCADE).
    const res = db.prepare('DELETE FROM sales WHERE id = ?').run(id);
    if (res.changes === 0) throw notFound(`Продажа #${id} не найдена`);
  });
}
