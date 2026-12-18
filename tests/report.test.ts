// Отчёты на засеянной БД в памяти: эталонные цифры задания и защита от недостачи.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getDashboard, listReceipts, listSales } from '../src/services/reports.ts';
import { createReceipt, createSale, deleteReceipt, deleteSale } from '../src/services/operations.ts';
import { HttpError } from '../src/errors.ts';
import { NO_FILTERS, count, filters, seededDb } from './helpers.ts';

const TODAY = '2026-12-18';

test('эталонные итоги дашборда', async () => {
  const db = await seededDb();
  const { totals } = getDashboard(db, NO_FILTERS, TODAY);

  assert.equal(totals.revenue, 690000);
  assert.equal(totals.cogs, 400000);
  assert.equal(totals.grossProfit, 290000);
  assert.deepEqual(totals.expenses, { commission: 69000, logistics: 27000, advertising: 33000, other: 0, total: 129000 });
  assert.equal(totals.profit, 161000);
  assert.equal(totals.margin, 0.2333);
  assert.equal(totals.unitsSold, 5);
  assert.equal(totals.salesCount, 3);
});

test('эталон по товар × маркетплейс: себестоимость и прибыль', async () => {
  const db = await seededDb();
  const rows = getDashboard(db, NO_FILTERS, TODAY).byProductMarketplace
    .map((r) => ({ name: r.name, marketplace: r.marketplace, cogs: r.cogs, profit: r.profit }));

  assert.deepEqual(rows, [
    { name: 'Товар А', marketplace: 'ozon', cogs: 180000, profit: 65000 },
    { name: 'Товар А', marketplace: 'wb', cogs: 100000, profit: 20000 },
    { name: 'Товар Б', marketplace: 'ozon', cogs: 120000, profit: 76000 },
  ]);
});

test('эталон по продажам: детализация списаний из партий', async () => {
  const db = await seededDb();
  const sales = listSales(db, NO_FILTERS);
  assert.deepEqual(sales.map((s) => [s.date, s.marketplace, s.productName, s.cogs, s.expenses.total, s.profit]), [
    ['2026-12-05', 'ozon', 'Товар А', 180000, 55000, 65000],
    ['2026-12-06', 'wb', 'Товар А', 100000, 30000, 20000],
    ['2026-12-07', 'ozon', 'Товар Б', 120000, 44000, 76000],
  ]);
  assert.deepEqual(sales[0].allocations.map((a) => [a.receiptDate, a.qty, a.cost]), [
    ['2026-12-01', 1, 80000],
    ['2026-12-03', 1, 100000],
  ]);
});

test('остатки на конец: А 1 × 1000 ₽, Б 3 × 600 ₽, итого 2800 ₽', async () => {
  const db = await seededDb();
  const { stock } = getDashboard(db, NO_FILTERS, TODAY);

  assert.equal(stock.asOf, TODAY);
  assert.equal(stock.totalQty, 4);
  assert.equal(stock.totalValue, 280000);
  assert.deepEqual(stock.items.map((i) => [i.name, i.qty, i.value, i.batches.map((b) => b.receiptDate)]), [
    ['Товар А', 1, 100000, ['2026-12-03']],
    ['Товар Б', 3, 180000, ['2026-12-04']],
  ]);
});

test('остаток на дату внутри периода учитывает только продажи до неё', async () => {
  const db = await seededDb();
  // На 05.12: А — 4 − 2 = 2 шт (обе из партии 03.12), Б — 5 шт.
  const { stock } = getDashboard(db, filters({ to: '2026-12-05' }), TODAY);
  assert.equal(stock.asOf, '2026-12-05');
  assert.deepEqual(stock.items.map((i) => [i.name, i.qty, i.value]), [
    ['Товар А', 2, 200000],
    ['Товар Б', 5, 300000],
  ]);
});

test('фильтр периода from = to = 2026-12-06: выручка 1500 ₽, прибыль 200 ₽', async () => {
  const db = await seededDb();
  const { totals, byProductMarketplace } = getDashboard(db, filters({ from: '2026-12-06', to: '2026-12-06' }), TODAY);

  assert.equal(totals.revenue, 150000);
  assert.equal(totals.cogs, 100000);
  assert.equal(totals.expenses.total, 30000);
  assert.equal(totals.profit, 20000);
  assert.equal(byProductMarketplace.length, 1);
  assert.equal(byProductMarketplace[0].marketplace, 'wb');
});

test('фильтры маркетплейса и товара', async () => {
  const db = await seededDb();
  const ozon = getDashboard(db, filters({ marketplace: 'ozon' }), TODAY).totals;
  assert.equal(ozon.revenue, 540000);
  assert.equal(ozon.profit, 141000);

  const productB = getDashboard(db, filters({ productId: 2 }), TODAY);
  assert.equal(productB.totals.profit, 76000);
  assert.equal(productB.stock.totalValue, 180000);
});

test('расход без продажи входит в итоги и в разрезы по своим полям', async () => {
  const db = await seededDb();
  db.prepare(
    `INSERT INTO expenses (expense_date, category, amount, marketplace, product_id, source)
     VALUES ('2026-12-06', 'other', 5000, 'wb', 1, 'manual')`,
  ).run();
  const d = getDashboard(db, NO_FILTERS, TODAY);
  assert.equal(d.totals.expenses.other, 5000);
  assert.equal(d.totals.profit, 156000);
  assert.equal(d.byProductMarketplace.find((r) => r.marketplace === 'wb')!.profit, 15000);
  assert.equal(d.byMarketplace.find((r) => r.marketplace === 'wb')!.expenses.total, 35000);
});

test('POST продажи с недостачей → 422, данные не меняются', async () => {
  const db = await seededDb();
  const before = { sales: count(db, 'sales'), expenses: count(db, 'expenses'), totals: getDashboard(db, NO_FILTERS, TODAY).totals };

  // Товар Б поступил 04.12 — продажа 03.12 не покрыта.
  assert.throws(
    () => createSale(db, {
      date: '2026-12-03', marketplace: 'wb', productId: 2, qty: 1, unitPrice: 120000,
      expenses: { commission: 12000, logistics: 6000, advertising: 0 },
    }),
    (err: unknown) => {
      assert.ok(err instanceof HttpError);
      assert.equal(err.status, 422);
      const shortages = err.extra.shortages as { qty: number; productName: string }[];
      assert.equal(shortages.length, 1);
      assert.equal(shortages[0].qty, 1);
      assert.equal(shortages[0].productName, 'Товар Б');
      return true;
    },
  );

  assert.equal(count(db, 'sales'), before.sales);
  assert.equal(count(db, 'expenses'), before.expenses);
  assert.deepEqual(getDashboard(db, NO_FILTERS, TODAY).totals, before.totals);
});

test('продажа задним числом, отнимающая товар у существующей продажи → 422 с её id', async () => {
  const db = await seededDb();
  const wbSale = listSales(db, filters({ marketplace: 'wb' }))[0];
  // 2 шт А на 04.12 забирают партию 01.12 и 1 шт из 03.12 — WB-продаже 06.12 не хватит.
  assert.throws(
    () => createSale(db, { date: '2026-12-04', marketplace: 'ozon', productId: 1, qty: 2, unitPrice: 150000 }),
    (err: unknown) => err instanceof HttpError && err.status === 422
      && (err.extra.shortages as { saleId: number }[]).some((s) => s.saleId === wbSale.id),
  );
  assert.equal(listSales(db, NO_FILTERS).length, 3);
});

test('удаление поступления, после которого возникает недостача → 422', async () => {
  const db = await seededDb();
  // Удалять можно только ручные операции, поэтому партия и продажа из неё — ручные.
  // Б: остаток 3 шт из seed + 10 шт 08.12; продажа 5 шт 09.12 берёт 3 + 2 из ручной партии.
  const { id: receiptId } = createReceipt(db, { date: '2026-12-08', productId: 2, qty: 10, unitCost: 50000 });
  createSale(db, { date: '2026-12-09', marketplace: 'wb', productId: 2, qty: 5, unitPrice: 120000 });

  assert.throws(() => deleteReceipt(db, String(receiptId)), (err: unknown) => err instanceof HttpError && err.status === 422);
  assert.equal(count(db, 'receipts'), 4);
});

test('удаление операции не из ручного ввода → 409, данные не меняются', async () => {
  const db = await seededDb();
  const before = { sales: count(db, 'sales'), expenses: count(db, 'expenses'), receipts: count(db, 'receipts') };
  const ozonSale = listSales(db, filters({ marketplace: 'ozon' }))[0];
  const seedReceipt = listReceipts(db, NO_FILTERS)[0];
  assert.equal(ozonSale.source, 'ozon_api');
  assert.equal(seedReceipt.source, 'seed');

  const is409 = (source: RegExp) => (err: unknown) =>
    err instanceof HttpError && err.status === 409 && source.test(err.message) && /удалить её можно только в источнике/.test(err.message);
  assert.throws(() => deleteSale(db, String(ozonSale.id)), is409(/API Ozon/));
  assert.throws(() => deleteReceipt(db, String(seedReceipt.id)), is409(/seed/));

  assert.deepEqual({ sales: count(db, 'sales'), expenses: count(db, 'expenses'), receipts: count(db, 'receipts') }, before);
});

test('ручная продажа: revenue = qty × unitPrice', async () => {
  const db = await seededDb();
  const { id } = createSale(db, { date: '2026-12-08', marketplace: 'wb', productId: 2, qty: 3, unitPrice: 33333 });
  assert.equal(listSales(db, NO_FILTERS).find((s) => s.id === id)!.revenue, 99999);
});

test('успешные POST/DELETE пересчитывают FIFO в той же операции', async () => {
  const db = await seededDb();
  const expensesBefore = count(db, 'expenses');
  const { id: receiptId } = createReceipt(db, { date: '2026-12-08', productId: 2, qty: 10, unitCost: 50000 });
  const { id: saleId } = createSale(db, {
    date: '2026-12-08', marketplace: 'wb', productId: 2, qty: 4, unitPrice: 120000,
    expenses: { commission: 12000, logistics: 6000, advertising: 0 },
  });
  // Б: 3 шт из партии 04.12 по 600 ₽ + 1 шт из партии 08.12 по 500 ₽.
  const sale = listSales(db, NO_FILTERS).find((s) => s.id === saleId)!;
  assert.equal(sale.cogs, 3 * 60000 + 50000);
  assert.equal(sale.expenseItems.length, 2);
  assert.equal(sale.expenses.total, 18000);

  deleteSale(db, String(saleId));
  assert.equal(count(db, 'expenses'), expensesBefore);
  deleteReceipt(db, String(receiptId));
  assert.equal(getDashboard(db, NO_FILTERS, TODAY).stock.totalValue, 280000);
});

test('валидация ввода → 400 с русским сообщением; несуществующая запись → 404', async () => {
  const db = await seededDb();
  const is400 = (err: unknown) => err instanceof HttpError && err.status === 400 && /[а-я]/i.test(err.message);
  assert.throws(() => createReceipt(db, { date: '2026-02-30', productId: 1, qty: 1, unitCost: 1 }), is400);
  assert.throws(() => createReceipt(db, { date: '2026-12-08', productId: 1, qty: 1.5, unitCost: 1 }), is400);
  assert.throws(() => createReceipt(db, { date: '2026-12-08', productId: 1, qty: 1, unitCost: -1 }), is400);
  assert.throws(() => createReceipt(db, { date: '2026-12-08', productId: 99, qty: 1, unitCost: 1 }), is400);
  assert.throws(() => createSale(db, { date: '2026-12-08', marketplace: 'ym', productId: 1, qty: 1, unitPrice: 1 }), is400);
  assert.throws(() => deleteSale(db, '999'), (err: unknown) => err instanceof HttpError && err.status === 404);
});
