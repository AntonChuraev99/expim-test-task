// Ручные операции: создание и удаление поступлений, продаж и возвратов.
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
  // Выручка строки — источник истины для отчётов; при ручном вводе она ровно qty × unitPrice.
  const revenue = qty * unitPrice;
  if (!Number.isSafeInteger(revenue)) throw badRequest('Сумма продажи (qty × unitPrice) слишком велика');
  requireProduct(db, productId);

  return withFifoGuard(db, () => {
    const saleId = Number(db.prepare(
      `INSERT INTO sales (product_id, marketplace, sale_date, qty, unit_price, revenue, source)
       VALUES (?, ?, ?, ?, ?, ?, 'manual')`,
    ).run(productId, marketplace, date, qty, unitPrice, revenue).lastInsertRowid);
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

const SOURCE_NAMES: Record<string, string> = {
  ozon_api: 'API Ozon',
  wb_api: 'API Wildberries',
  seed: 'начальных данных (seed)',
};

/**
 * Удалять вручную можно только ручные операции. Загруженную из площадки или seed операцию
 * следующий sync не восстановит (её сырое событие не изменилось), поэтому удаление
 * разошлось бы с источником навсегда — 409.
 */
function requireManual(source: string, what: string): void {
  if (source !== 'manual') {
    throw new HttpError(409, `${what} загружена из ${SOURCE_NAMES[source] ?? `источника «${source}»`} — `
      + 'удалить её можно только в источнике');
  }
}

export function deleteReceipt(db: Db, rawId: string): void {
  const id = parseId(rawId);
  withFifoGuard(db, () => {
    const row = db.prepare('SELECT source FROM receipts WHERE id = ?').get(id) as { source: string } | undefined;
    if (!row) throw notFound(`Поступление #${id} не найдено`);
    requireManual(row.source, `Операция (поступление #${id})`);
    // Списания из этой партии удаляются каскадом и тут же пересчитываются заново.
    db.prepare('DELETE FROM receipts WHERE id = ?').run(id);
  });
}

export function deleteSale(db: Db, rawId: string): void {
  const id = parseId(rawId);
  withFifoGuard(db, () => {
    const row = db.prepare('SELECT source FROM sales WHERE id = ?').get(id) as { source: string } | undefined;
    if (!row) throw notFound(`Продажа #${id} не найдена`);
    requireManual(row.source, `Операция (продажа #${id})`);
    // Расходы, возвраты и списания продажи удаляются каскадом (ON DELETE CASCADE).
    db.prepare('DELETE FROM sales WHERE id = ?').run(id);
  });
}

// ─── Возвраты ───────────────────────────────────────────────────────────────

const RETURN_EXPENSE_FIELDS = ['logistics', 'other'] as const;

/**
 * POST /api/returns. Возврат ручной только по ручной продаже: возврат по продаже площадки придёт
 * из её API, и ручная копия задвоила бы его при синхронизации — 409.
 */
export function createReturn(db: Db, body: unknown): { id: number } {
  const b = requireObject(body, 'Тело запроса');
  const saleId = requirePositiveInt(b.saleId, 'saleId');
  const date = requireDate(b.date, 'date');
  const qty = requirePositiveInt(b.qty, 'qty');
  const refundInput = b.refund === undefined || b.refund === null ? null : requireMoney(b.refund, 'refund');
  if (b.restock !== undefined && b.restock !== null && typeof b.restock !== 'boolean') {
    throw badRequest('Поле «restock»: нужно true (годный, вернулся на склад) или false (брак)');
  }
  const restock = b.restock !== false;
  const expenses: [string, number][] = [];
  if (b.expenses !== undefined && b.expenses !== null) {
    const e = requireObject(b.expenses, 'Поле «expenses»');
    for (const key of Object.keys(e)) {
      if (!(RETURN_EXPENSE_FIELDS as readonly string[]).includes(key)) {
        throw badRequest(`Поле «expenses.${key}»: у возврата допустимы ${RETURN_EXPENSE_FIELDS.join(', ')}`);
      }
    }
    for (const category of RETURN_EXPENSE_FIELDS) {
      if (e[category] === undefined || e[category] === null) continue;
      const amount = requireMoney(e[category], `expenses.${category}`);
      if (amount > 0) expenses.push([category, amount]);
    }
  }

  return withFifoGuard(db, () => {
    const sale = db.prepare(
      `SELECT s.sale_date AS saleDate, s.qty, s.revenue, s.source, s.marketplace, s.product_id AS productId,
              COALESCE((SELECT SUM(qty) FROM returns WHERE sale_id = s.id), 0)    AS returnedQty,
              COALESCE((SELECT SUM(refund) FROM returns WHERE sale_id = s.id), 0) AS refunded
       FROM sales s WHERE s.id = ?`,
    ).get(saleId) as {
      saleDate: string; qty: number; revenue: number; source: string; marketplace: string; productId: number;
      returnedQty: number; refunded: number;
    } | undefined;
    if (!sale) throw notFound(`Продажа #${saleId} не найдена`);
    if (sale.source !== 'manual') {
      throw new HttpError(409, `Продажа #${saleId} загружена из ${SOURCE_NAMES[sale.source] ?? `источника «${sale.source}»`} — `
        + 'возврат по ней придёт из источника при синхронизации');
    }
    if (date < sale.saleDate) {
      throw badRequest(`Дата возврата ${date} раньше даты продажи ${sale.saleDate}`);
    }
    if (sale.returnedQty + qty > sale.qty) {
      throw badRequest(`Нельзя вернуть ${qty} шт.: по продаже #${saleId} продано ${sale.qty} шт., `
        + `уже возвращено ${sale.returnedQty} шт.`);
    }
    const refundLeft = sale.revenue - sale.refunded;
    if (refundInput !== null && refundInput > refundLeft) {
      throw badRequest(`Сумма возврата ${refundInput} коп. больше невозвращённой выручки продажи (${refundLeft} коп.)`);
    }
    // По умолчанию — пропорция выручки; последний возврат забирает точный остаток, чтобы Σ refund = revenue.
    const isLast = sale.returnedQty + qty === sale.qty;
    const refund = refundInput ?? (isLast ? refundLeft : Math.min(refundLeft, Math.round((sale.revenue * qty) / sale.qty)));

    const returnId = Number(db.prepare(
      `INSERT INTO returns (sale_id, return_date, qty, refund, restock, source) VALUES (?, ?, ?, ?, ?, 'manual')`,
    ).run(saleId, date, qty, refund, restock ? 1 : 0).lastInsertRowid);
    const insExpense = db.prepare(
      `INSERT INTO expenses (expense_date, category, amount, marketplace, product_id, sale_id, return_id, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'manual')`,
    );
    for (const [category, amount] of expenses) {
      insExpense.run(date, category, amount, sale.marketplace, sale.productId, saleId, returnId);
    }
    return { id: returnId };
  });
}

export function deleteReturn(db: Db, rawId: string): void {
  const id = parseId(rawId);
  withFifoGuard(db, () => {
    const row = db.prepare('SELECT source FROM returns WHERE id = ?').get(id) as { source: string } | undefined;
    if (!row) throw notFound(`Возврат #${id} не найден`);
    requireManual(row.source, `Операция (возврат #${id})`);
    // Расходы возврата и его возвратный слой удаляются каскадом. Если вернувшиеся единицы
    // уже проданы снова, пересчёт даст недостачу — и withFifoGuard откатит удаление (422).
    db.prepare('DELETE FROM returns WHERE id = ?').run(id);
  });
}
