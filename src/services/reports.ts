// Отчёты: дашборд (P&L + остатки + предупреждения), списки продаж, возвратов, поступлений, расходов.
// Себестоимость берётся из fifo_allocations и fifo_return_layers, которые всегда пересчитаны
// в транзакции записи.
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
  revenue: number;          // нетто: grossRevenue − refunds
  grossRevenue: number;     // Σ выручки продаж периода
  refunds: number;          // Σ сторно выручки по возвратам периода
  cogs: number;             // нетто: себестоимость проданного − cogsReturned
  cogsReturned: number;     // сторно себестоимости годных возвратов периода
  grossProfit: number;
  expenses: ExpenseBreakdown;
  profit: number;
  margin: number | null;
  unitsSold: number;        // проданные штуки (брутто)
  salesCount: number;
  returnedUnits: number;
  returnsCount: number;
};

type PnlRow = {
  product_id: number | null;
  product_name: string | null;
  marketplace: string | null;
  marketplace_name: string | null;
  sales_count: number;
  units_sold: number;
  gross_revenue: number;
  refunds: number;
  cogs_sold: number;
  cogs_returned: number;
  returns_count: number;
  returned_units: number;
  commission: number;
  logistics: number;
  advertising: number;
  other: number;
};

/**
 * Маржа — доля с 4 знаками; null, если нетто-выручка не положительна: при 0 делить не на что,
 * а при отрицательной (в периоде только возвраты) доля теряет смысл и меняет знак.
 */
export function margin(profit: number, revenue: number): number | null {
  return revenue <= 0 ? null : Math.round((profit / revenue) * 10000) / 10000;
}

function emptyAcc() {
  return {
    grossRevenue: 0, refunds: 0, cogsSold: 0, cogsReturned: 0,
    commission: 0, logistics: 0, advertising: 0, other: 0,
    unitsSold: 0, salesCount: 0, returnedUnits: 0, returnsCount: 0,
  };
}
type Acc = ReturnType<typeof emptyAcc>;

function addRow(acc: Acc, r: PnlRow): void {
  acc.grossRevenue += r.gross_revenue;
  acc.refunds += r.refunds;
  acc.cogsSold += r.cogs_sold;
  acc.cogsReturned += r.cogs_returned;
  acc.commission += r.commission;
  acc.logistics += r.logistics;
  acc.advertising += r.advertising;
  acc.other += r.other;
  acc.unitsSold += r.units_sold;
  acc.salesCount += r.sales_count;
  acc.returnedUnits += r.returned_units;
  acc.returnsCount += r.returns_count;
}

function toMetrics(a: Acc): Metrics {
  const total = a.commission + a.logistics + a.advertising + a.other;
  const revenue = a.grossRevenue - a.refunds;
  const cogs = a.cogsSold - a.cogsReturned;
  const profit = revenue - cogs - total;
  return {
    revenue,
    grossRevenue: a.grossRevenue,
    refunds: a.refunds,
    cogs,
    cogsReturned: a.cogsReturned,
    grossProfit: revenue - cogs,
    expenses: { commission: a.commission, logistics: a.logistics, advertising: a.advertising, other: a.other, total },
    profit,
    margin: margin(profit, revenue),
    unitsSold: a.unitsSold,
    salesCount: a.salesCount,
    returnedUnits: a.returnedUnits,
    returnsCount: a.returnsCount,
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
       UNION ALL SELECT return_date FROM returns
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
  const layers = db.prepare(STOCK_SQL).all({ as_of: asOf, product_id: productId }) as {
    receipt_id: number; return_id: number | null; product_id: number; receipt_date: string;
    return_date: string | null; unit_cost: number; qty_left: number;
  }[];
  const products = db.prepare('SELECT id, name FROM products WHERE (? IS NULL OR id = ?) ORDER BY id')
    .all(productId, productId) as { id: number; name: string }[];

  const items = products.map((p) => {
    // Слой — партия (returnId: null) или возвратный слой (returnId, returnDate; receiptId — исходная партия).
    const own = layers.filter((b) => b.product_id === p.id).map((b) => ({
      receiptId: b.receipt_id, receiptDate: b.receipt_date, returnId: b.return_id, returnDate: b.return_date,
      unitCost: b.unit_cost, qtyLeft: b.qty_left, value: b.qty_left * b.unit_cost,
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

/**
 * Почему событие площадки не распознано: unknown_sku — SKU площадки не привязан к товару
 * (нет в marketplace_listings); orphan_return — SKU известен, но исходной продажи возврата нет в выгрузке.
 */
export type UnmatchedReason = 'unknown_sku' | 'orphan_return';

type Warning =
  | ({ type: 'shortage' } & ShortageInfo)
  | { type: 'unmatched'; marketplace: string; externalId: string; externalSku: string | null; reason: UnmatchedReason; message: string };

function getWarnings(db: Db, f: Filters): Warning[] {
  // Недостачи — без фильтра по периоду: они искажают остатки и за пределами периода.
  const shortages = db.prepare(
    `SELECT fs.sale_id AS saleId, fs.qty FROM fifo_shortages fs JOIN sales s ON s.id = fs.sale_id
     WHERE (? IS NULL OR s.marketplace = ?) AND (? IS NULL OR s.product_id = ?)
     ORDER BY s.sale_date, s.id`,
  ).all(f.marketplace, f.marketplace, f.productId, f.productId) as { saleId: number; qty: number }[];
  // Причина — по данным, а не по тексту status_message: sync пишет в external_sku неизвестный SKU,
  // если он есть, иначе SKU операции. Привязанный SKU у нераспознанного события значит возврат без продажи.
  const unmatched = db.prepare(
    `SELECT e.marketplace, e.external_id AS externalId, e.external_sku AS externalSku,
            CASE WHEN ml.id IS NULL THEN 'unknown_sku' ELSE 'orphan_return' END AS reason,
            e.status_message AS message
     FROM raw_marketplace_events e
     LEFT JOIN marketplace_listings ml ON ml.marketplace = e.marketplace AND ml.external_sku = e.external_sku
     WHERE e.status = 'unmatched' AND (? IS NULL OR e.marketplace = ?) ORDER BY e.id`,
  ).all(f.marketplace, f.marketplace) as {
    marketplace: string; externalId: string; externalSku: string | null; reason: UnmatchedReason; message: string;
  }[];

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

type ExpenseItem = { id: number; date: string; category: keyof ExpenseBreakdown; amount: number; source: string };

function breakdown(items: { category: keyof ExpenseBreakdown; amount: number }[]): ExpenseBreakdown {
  const result: ExpenseBreakdown = { commission: 0, logistics: 0, advertising: 0, other: 0, total: 0 };
  for (const e of items) {
    result[e.category] += e.amount;
    result.total += e.amount;
  }
  return result;
}

export function listSales(db: Db, f: Filters) {
  const params = salesParams(f);
  const sales = db.prepare(
    `SELECT s.id, s.sale_date AS date, s.marketplace, s.product_id AS productId, p.name AS productName,
            s.qty, s.unit_price AS unitPrice, s.revenue, s.source, s.external_id AS externalId,
            COALESCE(fs.qty, 0) AS shortageQty
     FROM sales s
     JOIN products p ON p.id = s.product_id
     LEFT JOIN fifo_shortages fs ON fs.sale_id = s.id
     WHERE ${SALES_FILTER}
     ORDER BY s.sale_date, s.id`,
  ).all(params) as {
    id: number; date: string; marketplace: string; productId: number; productName: string; qty: number;
    unitPrice: number; revenue: number; source: string; externalId: string | null; shortageQty: number;
  }[];

  const allocations = db.prepare(
    `SELECT a.sale_id AS saleId, a.receipt_id AS receiptId, r.receipt_date AS receiptDate, a.return_id AS returnId,
            a.qty, a.unit_cost AS unitCost
     FROM fifo_allocations a JOIN receipts r ON r.id = a.receipt_id
     WHERE a.sale_id IN (SELECT s.id FROM sales s WHERE ${SALES_FILTER})
     ORDER BY a.sale_id, a.id`,
  ).all(params) as { saleId: number; receiptId: number; receiptDate: string; returnId: number | null; qty: number; unitCost: number }[];

  // Возвраты продажи — все, независимо от даты возврата: строка продажи показывает её полную судьбу.
  const returns = db.prepare(
    `SELECT rt.sale_id AS saleId, rt.id, rt.return_date AS date, rt.qty, rt.refund, rt.restock,
            COALESCE((SELECT SUM(l.qty * l.unit_cost) FROM fifo_return_layers l WHERE l.return_id = rt.id), 0) AS cogsReturned
     FROM returns rt
     WHERE rt.sale_id IN (SELECT s.id FROM sales s WHERE ${SALES_FILTER})
     ORDER BY rt.sale_id, rt.return_date, rt.id`,
  ).all(params) as { saleId: number; id: number; date: string; qty: number; refund: number; restock: number; cogsReturned: number }[];

  // Расходы продажи — все привязанные к ней (включая расходы её возвратов), независимо от даты расхода.
  const expenseItems = db.prepare(
    `SELECT e.sale_id AS saleId, e.id, e.expense_date AS date, e.category, e.amount, e.source, e.return_id AS returnId
     FROM expenses e
     WHERE e.sale_id IN (SELECT s.id FROM sales s WHERE ${SALES_FILTER})
     ORDER BY e.sale_id, e.expense_date, e.id`,
  ).all(params) as (ExpenseItem & { saleId: number; returnId: number | null })[];

  return sales.map((s) => {
    const allocs = allocations.filter((a) => a.saleId === s.id).map((a) => ({
      receiptId: a.receiptId, receiptDate: a.receiptDate, returnId: a.returnId,
      qty: a.qty, unitCost: a.unitCost, cost: a.qty * a.unitCost,
    }));
    const items = expenseItems.filter((e) => e.saleId === s.id)
      .map((e) => ({ id: e.id, date: e.date, category: e.category, amount: e.amount, source: e.source, returnId: e.returnId }));
    const saleReturns = returns.filter((r) => r.saleId === s.id)
      .map((r) => ({ id: r.id, date: r.date, qty: r.qty, refund: r.refund, restock: r.restock === 1, cogsReturned: r.cogsReturned }));
    const expenses = breakdown(items);
    // Выручка — сумма строки из БД, не qty × unitPrice: цена за штуку может быть округлена.
    const revenue = s.revenue;
    const cogs = allocs.reduce((sum, a) => sum + a.cost, 0);
    const refunds = saleReturns.reduce((sum, r) => sum + r.refund, 0);
    const cogsReturned = saleReturns.reduce((sum, r) => sum + r.cogsReturned, 0);
    const netRevenue = revenue - refunds;
    const profit = netRevenue - (cogs - cogsReturned) - expenses.total;
    return {
      id: s.id, date: s.date, marketplace: s.marketplace, productId: s.productId, productName: s.productName,
      qty: s.qty, unitPrice: s.unitPrice, revenue, cogs, expenses, profit, margin: margin(profit, netRevenue),
      source: s.source, externalId: s.externalId, allocations: allocs, shortageQty: s.shortageQty, expenseItems: items,
      returns: saleReturns,
      returnedQty: saleReturns.reduce((sum, r) => sum + r.qty, 0),
      refunds,
      cogsReturned,
    };
  });
}

// ─── GET /api/returns ───────────────────────────────────────────────────────

export function listReturns(db: Db, f: Filters) {
  const params = salesParams(f);
  // Период — по дате возврата; товар и площадка — из продажи.
  const RETURNS_FILTER = `
    (:from IS NULL OR rt.return_date >= :from) AND (:to IS NULL OR rt.return_date <= :to)
    AND (:marketplace IS NULL OR s.marketplace = :marketplace) AND (:product_id IS NULL OR s.product_id = :product_id)`;
  const returns = db.prepare(
    `SELECT rt.id, rt.return_date AS date, rt.sale_id AS saleId, s.sale_date AS saleDate, s.marketplace,
            s.product_id AS productId, p.name AS productName, rt.qty, rt.refund, rt.restock,
            rt.source, rt.external_id AS externalId
     FROM returns rt
     JOIN sales s ON s.id = rt.sale_id
     JOIN products p ON p.id = s.product_id
     WHERE ${RETURNS_FILTER}
     ORDER BY rt.return_date, rt.id`,
  ).all(params) as {
    id: number; date: string; saleId: number; saleDate: string; marketplace: string; productId: number;
    productName: string; qty: number; refund: number; restock: number; source: string; externalId: string | null;
  }[];

  const layers = db.prepare(
    `SELECT l.return_id AS returnId, l.receipt_id AS receiptId, r.receipt_date AS receiptDate, l.qty, l.unit_cost AS unitCost
     FROM fifo_return_layers l JOIN receipts r ON r.id = l.receipt_id
     WHERE l.return_id IN (SELECT rt.id FROM returns rt JOIN sales s ON s.id = rt.sale_id WHERE ${RETURNS_FILTER})
     ORDER BY l.return_id, l.id`,
  ).all(params) as { returnId: number; receiptId: number; receiptDate: string; qty: number; unitCost: number }[];

  const expenseItems = db.prepare(
    `SELECT e.return_id AS returnId, e.id, e.expense_date AS date, e.category, e.amount, e.source
     FROM expenses e
     WHERE e.return_id IN (SELECT rt.id FROM returns rt JOIN sales s ON s.id = rt.sale_id WHERE ${RETURNS_FILTER})
     ORDER BY e.return_id, e.expense_date, e.id`,
  ).all(params) as (ExpenseItem & { returnId: number })[];

  return returns.map((r) => {
    const own = layers.filter((l) => l.returnId === r.id)
      .map((l) => ({ receiptId: l.receiptId, receiptDate: l.receiptDate, qty: l.qty, unitCost: l.unitCost }));
    const items = expenseItems.filter((e) => e.returnId === r.id)
      .map((e) => ({ id: e.id, date: e.date, category: e.category, amount: e.amount, source: e.source }));
    return {
      id: r.id, date: r.date, saleId: r.saleId, saleDate: r.saleDate, marketplace: r.marketplace,
      productId: r.productId, productName: r.productName, qty: r.qty, refund: r.refund, restock: r.restock === 1,
      cogsReturned: own.reduce((sum, l) => sum + l.qty * l.unitCost, 0),
      layers: own, expenseItems: items, expenses: breakdown(items), source: r.source, externalId: r.externalId,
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

  // Списания из самой партии — по всей истории, независимо от периода. Списания из возвратных слоёв
  // этой партии (return_id не NULL) сюда не входят: вернувшиеся единицы — отдельный слой остатка.
  const allocations = db.prepare(
    `SELECT a.receipt_id AS receiptId, a.sale_id AS saleId, s.sale_date AS saleDate, s.marketplace, a.qty, a.unit_cost AS unitCost
     FROM fifo_allocations a JOIN sales s ON s.id = a.sale_id
     WHERE a.return_id IS NULL AND a.receipt_id IN (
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
            p.name AS productName, e.sale_id AS saleId, e.return_id AS returnId, e.category, e.amount, e.source
     FROM expenses e
     LEFT JOIN sales s ON s.id = e.sale_id
     LEFT JOIN products p ON p.id = COALESCE(s.product_id, e.product_id)
     WHERE (:from IS NULL OR e.expense_date >= :from) AND (:to IS NULL OR e.expense_date <= :to)
       AND (:marketplace IS NULL OR COALESCE(s.marketplace, e.marketplace) = :marketplace)
       AND (:product_id IS NULL OR COALESCE(s.product_id, e.product_id) = :product_id)
     ORDER BY e.expense_date, e.id`,
  ).all(salesParams(f)) as Record<string, unknown>[]).map((r) => ({ ...r }));
}
