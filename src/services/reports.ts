// Отчёты: дашборд (P&L + остатки + предупреждения), списки продаж, поступлений, расходов.
// Себестоимость берётся из fifo_allocations, которые всегда пересчитаны в транзакции записи.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PROJECT_ROOT } from '../db.ts';
import type { Db } from '../db.ts';
import { describeShortage } from './operations.ts';
import type { ShortageInfo } from './operations.ts';
import type { Filters } from '../validation.ts';

// Отчётные запросы лежат отдельными файлами и читаются при загрузке модуля.
const PNL_SQL = readFileSync(join(PROJECT_ROOT, 'sql', 'reports', 'pnl.sql'), 'utf8');
const STOCK_SQL = readFileSync(join(PROJECT_ROOT, 'sql', 'reports', 'stock.sql'), 'utf8');

export type ExpenseBreakdown = { commission: number; logistics: number; advertising: number; other: number; total: number };

export type Metrics = {
  revenue: number;
  cogs: number;
  grossProfit: number;
  expenses: ExpenseBreakdown;
  profit: number;
  margin: number | null;
  unitsSold: number;
  salesCount: number;
};

type PnlRow = {
  product_id: number | null;
  product_name: string | null;
  marketplace: string | null;
  marketplace_name: string | null;
  sales_count: number;
  units_sold: number;
  revenue: number;
  cogs: number;
  commission: number;
  logistics: number;
  advertising: number;
  other: number;
};

/** Маржа — доля с 4 знаками; null, если выручки нет. */
export function margin(profit: number, revenue: number): number | null {
  return revenue === 0 ? null : Math.round((profit / revenue) * 10000) / 10000;
}

function emptyAcc() {
  return { revenue: 0, cogs: 0, commission: 0, logistics: 0, advertising: 0, other: 0, unitsSold: 0, salesCount: 0 };
}
type Acc = ReturnType<typeof emptyAcc>;

function addRow(acc: Acc, r: PnlRow): void {
  acc.revenue += r.revenue;
  acc.cogs += r.cogs;
  acc.commission += r.commission;
  acc.logistics += r.logistics;
  acc.advertising += r.advertising;
  acc.other += r.other;
  acc.unitsSold += r.units_sold;
  acc.salesCount += r.sales_count;
}

function toMetrics(a: Acc): Metrics {
  const total = a.commission + a.logistics + a.advertising + a.other;
  const profit = a.revenue - a.cogs - total;
  return {
    revenue: a.revenue,
    cogs: a.cogs,
    grossProfit: a.revenue - a.cogs,
    expenses: { commission: a.commission, logistics: a.logistics, advertising: a.advertising, other: a.other, total },
    profit,
    margin: margin(profit, a.revenue),
    unitsSold: a.unitsSold,
    salesCount: a.salesCount,
  };
}

/** Локальная дата 'YYYY-MM-DD'. */
export function localToday(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

function dataRange(db: Db): { min: string | null; max: string | null } {
  return db.prepare(
    `SELECT MIN(d) AS min, MAX(d) AS max FROM (
       SELECT receipt_date AS d FROM receipts
       UNION ALL SELECT sale_date FROM sales
       UNION ALL SELECT expense_date FROM expenses
     )`,
  ).get() as { min: string | null; max: string | null };
}

// ─── GET /api/meta ──────────────────────────────────────────────────────────

export function getMeta(db: Db) {
  const products = db.prepare('SELECT id, sku, name FROM products ORDER BY id').all() as { id: number; sku: string; name: string }[];
  const listings = db.prepare(
    'SELECT product_id AS productId, marketplace, external_sku AS externalSku FROM marketplace_listings ORDER BY product_id, marketplace',
  ).all() as { productId: number; marketplace: string; externalSku: string }[];
  const marketplaces = db.prepare(
    `SELECT code, name FROM marketplaces ORDER BY CASE code WHEN 'ozon' THEN 0 WHEN 'wb' THEN 1 ELSE 2 END, code`,
  ).all() as { code: string; name: string }[];
  const range = dataRange(db);
  return {
    products: products.map((p) => ({
      id: p.id, sku: p.sku, name: p.name,
      listings: listings.filter((l) => l.productId === p.id).map((l) => ({ marketplace: l.marketplace, externalSku: l.externalSku })),
    })),
    marketplaces: marketplaces.map((m) => ({ code: m.code, name: m.name })),
    dataRange: { min: range.min, max: range.max },
  };
}

// ─── GET /api/dashboard ─────────────────────────────────────────────────────

export function getPnlRows(db: Db, f: Filters): PnlRow[] {
  return db.prepare(PNL_SQL).all({
    from: f.from, to: f.to, marketplace: f.marketplace, product_id: f.productId,
  }) as PnlRow[];
}

export function getStock(db: Db, asOf: string, productId: number | null) {
  const batches = db.prepare(STOCK_SQL).all({ as_of: asOf, product_id: productId }) as
    { receipt_id: number; product_id: number; receipt_date: string; unit_cost: number; qty_left: number }[];
  const products = db.prepare('SELECT id, name FROM products WHERE (? IS NULL OR id = ?) ORDER BY id')
    .all(productId, productId) as { id: number; name: string }[];

  const items = products.map((p) => {
    const own = batches.filter((b) => b.product_id === p.id).map((b) => ({
      receiptId: b.receipt_id, receiptDate: b.receipt_date, unitCost: b.unit_cost, qtyLeft: b.qty_left,
      value: b.qty_left * b.unit_cost,
    }));
    return {
      productId: p.id, name: p.name,
      qty: own.reduce((s, b) => s + b.qtyLeft, 0),
      value: own.reduce((s, b) => s + b.value, 0),
      batches: own,
    };
  });
  return {
    asOf,
    totalQty: items.reduce((s, i) => s + i.qty, 0),
    totalValue: items.reduce((s, i) => s + i.value, 0),
    items,
  };
}

type Warning =
  | ({ type: 'shortage' } & ShortageInfo)
  | { type: 'unmatched'; marketplace: string; externalId: string; externalSku: string | null; message: string };

function getWarnings(db: Db, f: Filters): Warning[] {
  // Недостачи — без фильтра по периоду: они искажают остатки и за пределами периода.
  const shortages = db.prepare(
    `SELECT fs.sale_id AS saleId, fs.qty FROM fifo_shortages fs JOIN sales s ON s.id = fs.sale_id
     WHERE (? IS NULL OR s.marketplace = ?) AND (? IS NULL OR s.product_id = ?)
     ORDER BY s.sale_date, s.id`,
  ).all(f.marketplace, f.marketplace, f.productId, f.productId) as { saleId: number; qty: number }[];
  const unmatched = db.prepare(
    `SELECT marketplace, external_id AS externalId, external_sku AS externalSku, status_message AS message
     FROM raw_marketplace_events WHERE status = 'unmatched' AND (? IS NULL OR marketplace = ?) ORDER BY id`,
  ).all(f.marketplace, f.marketplace) as { marketplace: string; externalId: string; externalSku: string | null; message: string }[];

  return [
    ...shortages.map((s) => ({ type: 'shortage' as const, ...describeShortage(db, s.saleId, s.qty) })),
    ...unmatched.map((u) => ({ type: 'unmatched' as const, ...u })),
  ];
}

export function getDashboard(db: Db, f: Filters, today: string = localToday()) {
  const rows = getPnlRows(db, f);
  const range = dataRange(db);

  const totals = emptyAcc();
  const byProduct = new Map<number | null, { name: string | null; acc: Acc }>();
  const byMarketplace = new Map<string, { name: string | null; acc: Acc }>();
  for (const r of rows) {
    addRow(totals, r);
    const p = byProduct.get(r.product_id) ?? { name: r.product_name, acc: emptyAcc() };
    addRow(p.acc, r);
    byProduct.set(r.product_id, p);
    // Расход без площадки входит в итоги, но не в разрез по площадкам.
    if (r.marketplace !== null) {
      const m = byMarketplace.get(r.marketplace) ?? { name: r.marketplace_name, acc: emptyAcc() };
      addRow(m.acc, r);
      byMarketplace.set(r.marketplace, m);
    }
  }

  return {
    // Если граница периода не задана, отдаём границу данных: результат тот же, за её пределами операций нет.
    period: { from: f.from ?? range.min, to: f.to ?? range.max },
    totals: toMetrics(totals),
    byProduct: [...byProduct].map(([productId, v]) => ({ productId, name: v.name, ...toMetrics(v.acc) })),
    byMarketplace: [...byMarketplace].map(([marketplace, v]) => ({ marketplace, name: v.name, ...toMetrics(v.acc) })),
    byProductMarketplace: rows.map((r) => {
      const acc = emptyAcc();
      addRow(acc, r);
      return { productId: r.product_id, name: r.product_name, marketplace: r.marketplace, ...toMetrics(acc) };
    }),
    stock: getStock(db, f.to ?? today, f.productId),
    warnings: getWarnings(db, f),
  };
}

// ─── GET /api/sales ─────────────────────────────────────────────────────────

// Фильтр продаж — константный фрагмент SQL с именованными параметрами (ввод только через параметры).
const SALES_FILTER = `
  (:from IS NULL OR s.sale_date >= :from) AND (:to IS NULL OR s.sale_date <= :to)
  AND (:marketplace IS NULL OR s.marketplace = :marketplace) AND (:product_id IS NULL OR s.product_id = :product_id)`;

const salesParams = (f: Filters) => ({ from: f.from, to: f.to, marketplace: f.marketplace, product_id: f.productId });

export function listSales(db: Db, f: Filters) {
  const params = salesParams(f);
  const sales = db.prepare(
    `SELECT s.id, s.sale_date AS date, s.marketplace, s.product_id AS productId, p.name AS productName,
            s.qty, s.unit_price AS unitPrice, s.source, s.external_id AS externalId,
            COALESCE(fs.qty, 0) AS shortageQty
     FROM sales s
     JOIN products p ON p.id = s.product_id
     LEFT JOIN fifo_shortages fs ON fs.sale_id = s.id
     WHERE ${SALES_FILTER}
     ORDER BY s.sale_date, s.id`,
  ).all(params) as {
    id: number; date: string; marketplace: string; productId: number; productName: string; qty: number;
    unitPrice: number; source: string; externalId: string | null; shortageQty: number;
  }[];

  const allocations = db.prepare(
    `SELECT a.sale_id AS saleId, a.receipt_id AS receiptId, r.receipt_date AS receiptDate, a.qty, a.unit_cost AS unitCost
     FROM fifo_allocations a JOIN receipts r ON r.id = a.receipt_id
     WHERE a.sale_id IN (SELECT s.id FROM sales s WHERE ${SALES_FILTER})
     ORDER BY a.sale_id, r.receipt_date, r.id`,
  ).all(params) as { saleId: number; receiptId: number; receiptDate: string; qty: number; unitCost: number }[];

  // Расходы продажи — все привязанные к ней, независимо от даты расхода.
  const expenseItems = db.prepare(
    `SELECT e.sale_id AS saleId, e.id, e.expense_date AS date, e.category, e.amount, e.source
     FROM expenses e
     WHERE e.sale_id IN (SELECT s.id FROM sales s WHERE ${SALES_FILTER})
     ORDER BY e.sale_id, e.expense_date, e.id`,
  ).all(params) as { saleId: number; id: number; date: string; category: keyof ExpenseBreakdown; amount: number; source: string }[];

  return sales.map((s) => {
    const allocs = allocations.filter((a) => a.saleId === s.id)
      .map((a) => ({ receiptId: a.receiptId, receiptDate: a.receiptDate, qty: a.qty, unitCost: a.unitCost, cost: a.qty * a.unitCost }));
    const items = expenseItems.filter((e) => e.saleId === s.id)
      .map((e) => ({ id: e.id, date: e.date, category: e.category, amount: e.amount, source: e.source }));
    const expenses: ExpenseBreakdown = { commission: 0, logistics: 0, advertising: 0, other: 0, total: 0 };
    for (const e of items) {
      expenses[e.category] += e.amount;
      expenses.total += e.amount;
    }
    const revenue = s.qty * s.unitPrice;
    const cogs = allocs.reduce((sum, a) => sum + a.cost, 0);
    const profit = revenue - cogs - expenses.total;
    return {
      id: s.id, date: s.date, marketplace: s.marketplace, productId: s.productId, productName: s.productName,
      qty: s.qty, unitPrice: s.unitPrice, revenue, cogs, expenses, profit, margin: margin(profit, revenue),
      source: s.source, externalId: s.externalId, allocations: allocs, shortageQty: s.shortageQty, expenseItems: items,
    };
  });
}

// ─── GET /api/receipts ──────────────────────────────────────────────────────

export function listReceipts(db: Db, f: Filters) {
  const params = { from: f.from, to: f.to, product_id: f.productId };
  const receipts = db.prepare(
    `SELECT r.id, r.receipt_date AS date, r.product_id AS productId, p.name AS productName,
            r.qty, r.unit_cost AS unitCost, r.source
     FROM receipts r JOIN products p ON p.id = r.product_id
     WHERE (:from IS NULL OR r.receipt_date >= :from) AND (:to IS NULL OR r.receipt_date <= :to)
       AND (:product_id IS NULL OR r.product_id = :product_id)
     ORDER BY r.receipt_date, r.id`,
  ).all(params) as { id: number; date: string; productId: number; productName: string; qty: number; unitCost: number; source: string }[];

  // Списания — по всей истории, независимо от периода.
  const allocations = db.prepare(
    `SELECT a.receipt_id AS receiptId, a.sale_id AS saleId, s.sale_date AS saleDate, s.marketplace, a.qty, a.unit_cost AS unitCost
     FROM fifo_allocations a JOIN sales s ON s.id = a.sale_id
     WHERE a.receipt_id IN (
       SELECT r.id FROM receipts r
       WHERE (:from IS NULL OR r.receipt_date >= :from) AND (:to IS NULL OR r.receipt_date <= :to)
         AND (:product_id IS NULL OR r.product_id = :product_id))
     ORDER BY s.sale_date, s.id`,
  ).all(params) as { receiptId: number; saleId: number; saleDate: string; marketplace: string; qty: number; unitCost: number }[];

  return receipts.map((r) => {
    const allocs = allocations.filter((a) => a.receiptId === r.id)
      .map((a) => ({ saleId: a.saleId, saleDate: a.saleDate, marketplace: a.marketplace, qty: a.qty, cost: a.qty * a.unitCost }));
    const qtySold = allocs.reduce((s, a) => s + a.qty, 0);
    const qtyLeft = r.qty - qtySold;
    return {
      id: r.id, date: r.date, productId: r.productId, productName: r.productName, qty: r.qty, unitCost: r.unitCost,
      total: r.qty * r.unitCost, qtySold, qtyLeft, valueLeft: qtyLeft * r.unitCost, source: r.source, allocations: allocs,
    };
  });
}

// ─── GET /api/expenses ──────────────────────────────────────────────────────

export function listExpenses(db: Db, f: Filters) {
  // Товар и площадку привязанного расхода берём из продажи — так же, как в pnl.sql.
  return (db.prepare(
    `SELECT e.id, e.expense_date AS date,
            COALESCE(s.marketplace, e.marketplace) AS marketplace,
            COALESCE(s.product_id, e.product_id)   AS productId,
            p.name AS productName, e.sale_id AS saleId, e.category, e.amount, e.source
     FROM expenses e
     LEFT JOIN sales s ON s.id = e.sale_id
     LEFT JOIN products p ON p.id = COALESCE(s.product_id, e.product_id)
     WHERE (:from IS NULL OR e.expense_date >= :from) AND (:to IS NULL OR e.expense_date <= :to)
       AND (:marketplace IS NULL OR COALESCE(s.marketplace, e.marketplace) = :marketplace)
       AND (:product_id IS NULL OR COALESCE(s.product_id, e.product_id) = :product_id)
     ORDER BY e.expense_date, e.id`,
  ).all(salesParams(f)) as Record<string, unknown>[]).map((r) => ({ ...r }));
}
