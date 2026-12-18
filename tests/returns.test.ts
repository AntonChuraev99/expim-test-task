// Возвраты на засеянной БД в памяти: нетто-показатели, FIFO возвратных слоёв, валидация, импорт.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getDashboard, getMeta, listReceipts, listReturns, listSales } from '../src/services/reports.ts';
import { createReceipt, createReturn, createSale, deleteReturn } from '../src/services/operations.ts';
import { createDefaultAdapters, DEFAULT_MOCK_DIR, syncMarketplaces } from '../src/integrations/sync.ts';
import { HttpError } from '../src/errors.ts';
import { NO_FILTERS, count, filters, seededDb } from './helpers.ts';

const TODAY = '2026-12-18';
const A = 1;
const B = 2;

const httpStatus = (status: number, message?: RegExp) => (err: unknown) =>
  err instanceof HttpError && err.status === status && (message === undefined || message.test(err.message));

/** Ручная продажа Товара Б 08.12: 2 шт × 1 200 ₽ из партии 04.12 (600 ₽). */
const sellB = (db: Parameters<typeof createSale>[0], qty = 2) =>
  createSale(db, { date: '2026-12-08', marketplace: 'wb', productId: B, qty, unitPrice: 120000 }).id;

test('частичный годный возврат: нетто-выручка, нетто-себестоимость и остаток', async () => {
  const db = await seededDb();
  const saleId = sellB(db);
  const { id } = createReturn(db, { saleId, date: '2026-12-09', qty: 1, expenses: { logistics: 5000 } });

  const { totals, stock } = getDashboard(db, NO_FILTERS, TODAY);
  assert.equal(totals.grossRevenue, 690000 + 240000);
  assert.equal(totals.refunds, 120000);                 // по умолчанию — пропорция выручки продажи
  assert.equal(totals.revenue, 690000 + 240000 - 120000);
  assert.equal(totals.cogsReturned, 60000);
  assert.equal(totals.cogs, 400000 + 120000 - 60000);
  assert.equal(totals.expenses.logistics, 27000 + 5000);
  assert.equal(totals.profit, totals.revenue - totals.cogs - totals.expenses.total);
  assert.equal(totals.unitsSold, 5 + 2);                // брутто
  assert.equal(totals.returnedUnits, 1);
  assert.equal(totals.returnsCount, 1);

  // Б: 5 − 2 (seed) − 2 (ручная) + 1 (возврат) = 2 шт по 600 ₽; возвратный слой — отдельной строкой.
  const itemB = stock.items.find((i) => i.productId === B)!;
  assert.equal(itemB.qty, 2);
  assert.equal(itemB.value, 120000);
  assert.deepEqual(itemB.batches.map((b) => [b.receiptDate, b.returnId, b.returnDate, b.qtyLeft]), [
    ['2026-12-04', null, null, 1],
    ['2026-12-04', id, '2026-12-09', 1],
  ]);

  const sale = listSales(db, NO_FILTERS).find((s) => s.id === saleId)!;
  assert.equal(sale.returnedQty, 1);
  assert.equal(sale.refunds, 120000);
  assert.equal(sale.cogsReturned, 60000);
  assert.equal(sale.profit, 240000 - 120000 - (120000 - 60000) - 5000);
  assert.deepEqual(sale.returns.map((r) => [r.id, r.qty, r.refund, r.restock]), [[id, 1, 120000, true]]);

  const [ret] = listReturns(db, NO_FILTERS);
  assert.deepEqual([ret.saleId, ret.cogsReturned, ret.layers.length, ret.expenseItems.length], [saleId, 60000, 1, 1]);
  assert.equal(getMeta(db).dataRange.max, '2026-12-09');
});

test('период: возврат учитывается по дате возврата, продажа — по дате продажи', async () => {
  const db = await seededDb();
  const saleId = sellB(db);
  createReturn(db, { saleId, date: '2026-12-09', qty: 1 });

  const onSaleDay = getDashboard(db, filters({ from: '2026-12-08', to: '2026-12-08' }), TODAY).totals;
  assert.deepEqual([onSaleDay.revenue, onSaleDay.refunds, onSaleDay.cogs], [240000, 0, 120000]);
  const onReturnDay = getDashboard(db, filters({ from: '2026-12-09', to: '2026-12-09' }), TODAY).totals;
  assert.deepEqual([onReturnDay.revenue, onReturnDay.refunds, onReturnDay.cogs, onReturnDay.returnedUnits],
    [-120000, 120000, -60000, 1]);
  // Остаток на день продажи — без возвращённой единицы.
  assert.equal(getDashboard(db, filters({ to: '2026-12-08' }), TODAY).stock.items.find((i) => i.productId === B)!.qty, 1);
});

test('вернувшаяся единица продаётся снова по исходной себестоимости', async () => {
  const db = await seededDb();
  // А: на складе 1 шт из партии 03.12 (1 000 ₽). Продаём её и получаем обратно годной.
  const first = createSale(db, { date: '2026-12-08', marketplace: 'wb', productId: A, qty: 1, unitPrice: 150000 }).id;
  const returnId = createReturn(db, { saleId: first, date: '2026-12-09', qty: 1 }).id;
  createReceipt(db, { date: '2026-12-08', productId: A, qty: 5, unitCost: 70000 });
  // 6 шт 10.12: партия 08.12 (5 × 700) раньше возвратного слоя 09.12 (1 × 1 000, исходная партия 03.12).
  const second = createSale(db, { date: '2026-12-10', marketplace: 'wb', productId: A, qty: 6, unitPrice: 150000 }).id;

  const sale = listSales(db, NO_FILTERS).find((s) => s.id === second)!;
  assert.equal(sale.cogs, 5 * 70000 + 100000);
  const fromReturn = sale.allocations.find((a) => a.returnId === returnId)!;
  assert.deepEqual([fromReturn.receiptDate, fromReturn.qty, fromReturn.unitCost], ['2026-12-03', 1, 100000]);
  // Партия 03.12 в списке поступлений не «продана дважды»: повторная продажа идёт из возвратного слоя.
  const receipt = listReceipts(db, NO_FILTERS).find((r) => r.date === '2026-12-03')!;
  assert.deepEqual([receipt.qtySold, receipt.qtyLeft], [3, 0]);
  assert.equal(getDashboard(db, NO_FILTERS, TODAY).stock.items.find((i) => i.productId === A)!.qty, 0);

  // Удалить возврат нельзя: его единица уже продана — недостача у продажи 10.12.
  assert.throws(() => deleteReturn(db, String(returnId)), (err: unknown) =>
    httpStatus(422)(err) && ((err as HttpError).extra.shortages as { saleId: number }[]).some((s) => s.saleId === second));
  assert.equal(count(db, 'returns'), 1);
});

test('остатки: куски одного возврата идут в порядке FIFO — первым спишется последний списанный кусок', async () => {
  const db = await seededDb();
  sellB(db);                                            // у партии 04.12 (600 ₽) остаётся 1 шт
  createReceipt(db, { date: '2026-12-06', productId: B, qty: 5, unitCost: 100000 });
  // 2 шт 10.12: 1 шт из партии 04.12 (600 ₽) и 1 шт из партии 06.12 (1 000 ₽).
  const saleId = createSale(db, { date: '2026-12-10', marketplace: 'wb', productId: B, qty: 2, unitPrice: 150000 }).id;
  const returnId = createReturn(db, { saleId, date: '2026-12-11', qty: 2 }).id;

  const itemB = getDashboard(db, NO_FILTERS, TODAY).stock.items.find((i) => i.productId === B)!;
  const returnLayers = itemB.batches.filter((b) => b.returnId === returnId).map((b) => [b.receiptDate, b.unitCost, b.qtyLeft]);
  // Возврат забирает куски в обратном порядке списания: сначала 1 000 ₽, затем 600 ₽ — так их и спишет FIFO.
  assert.deepEqual(returnLayers, [['2026-12-06', 100000, 1], ['2026-12-04', 60000, 1]]);

  // Сверка с FIFO: продажа 5 шт 12.12 берёт 4 шт партии 06.12 и 1 шт — первый слой возврата.
  const next = createSale(db, { date: '2026-12-12', marketplace: 'wb', productId: B, qty: 5, unitPrice: 150000 }).id;
  const fromReturn = listSales(db, NO_FILTERS).find((s) => s.id === next)!.allocations.filter((a) => a.returnId === returnId);
  assert.deepEqual(fromReturn.map((a) => a.unitCost), [100000]);
});

test('брак: выручка сторнируется, себестоимость — нет, на склад ничего не возвращается', async () => {
  const db = await seededDb();
  const saleId = sellB(db);
  const before = getDashboard(db, NO_FILTERS, TODAY);
  createReturn(db, { saleId, date: '2026-12-09', qty: 1, restock: false });
  const after = getDashboard(db, NO_FILTERS, TODAY);

  assert.equal(after.totals.refunds, 120000);
  assert.equal(after.totals.revenue, before.totals.revenue - 120000);
  assert.equal(after.totals.cogsReturned, 0);
  assert.equal(after.totals.cogs, before.totals.cogs);
  assert.equal(after.stock.totalQty, before.stock.totalQty);
  assert.equal(listReturns(db, NO_FILTERS)[0].layers.length, 0);
});

test('полный возврат частями: Σ refund = выручке продажи, нетто-выручка продажи = 0', async () => {
  const db = await seededDb();
  const saleId = createSale(db, { date: '2026-12-08', marketplace: 'wb', productId: B, qty: 3, unitPrice: 33333 }).id;
  createReturn(db, { saleId, date: '2026-12-09', qty: 1, refund: 30000 });     // своя сумма
  createReturn(db, { saleId, date: '2026-12-10', qty: 2 });                    // последний — точный остаток

  const sale = listSales(db, NO_FILTERS).find((s) => s.id === saleId)!;
  assert.deepEqual(sale.returns.map((r) => r.refund), [30000, 69999]);
  assert.equal(sale.refunds, sale.revenue);
  assert.equal(sale.returnedQty, 3);
  assert.equal(sale.cogsReturned, sale.cogs);
  const row = getDashboard(db, filters({ marketplace: 'wb', productId: B }), TODAY).totals;
  assert.equal(row.revenue, 0);
  assert.equal(row.cogs, 0);
});

test('валидация возврата: 400, 404, 409', async () => {
  const db = await seededDb();
  const saleId = sellB(db);
  createReturn(db, { saleId, date: '2026-12-09', qty: 1 });

  assert.throws(() => createReturn(db, { saleId, date: '2026-12-09', qty: 2 }), httpStatus(400, /уже возвращено 1/));
  assert.throws(() => createReturn(db, { saleId, date: '2026-12-07', qty: 1 }), httpStatus(400, /раньше даты продажи/));
  assert.throws(() => createReturn(db, { saleId, date: '2026-12-09', qty: 1, refund: 999999 }), httpStatus(400));
  assert.throws(() => createReturn(db, { saleId, date: '2026-12-09', qty: 1, restock: 'yes' }), httpStatus(400));
  assert.throws(() => createReturn(db, { saleId, date: '2026-12-09', qty: 1, expenses: { commission: 1 } }), httpStatus(400));
  assert.throws(() => createReturn(db, { saleId: 999, date: '2026-12-09', qty: 1 }), httpStatus(404));
  // Продажа площадки: возврат придёт из её API, ручная копия задвоила бы его.
  const ozonSale = listSales(db, filters({ marketplace: 'ozon' }))[0];
  assert.throws(() => createReturn(db, { saleId: ozonSale.id, date: '2026-12-09', qty: 1 }), httpStatus(409, /API Ozon/));
  assert.equal(count(db, 'returns'), 1);
  assert.throws(() => deleteReturn(db, '999'), httpStatus(404));
});

test('сценарий sync returns: эталон сценария и идемпотентность', async () => {
  const db = await seededDb();
  const adapters = createDefaultAdapters(undefined, ['returns']);

  const first = await syncMarketplaces(db, adapters);
  const ozon = first.batches.find((b) => b.marketplace === 'ozon')!;
  assert.deepEqual([ozon.received, ozon.inserted, ozon.unchanged, ozon.unmatched], [6, 2, 4, 0]);

  const d = getDashboard(db, NO_FILTERS, TODAY);
  assert.equal(d.totals.grossRevenue, 690000);
  assert.equal(d.totals.refunds, 150000 + 120000);
  assert.equal(d.totals.revenue, 420000);
  assert.equal(d.totals.cogsReturned, 100000);         // годный А — партия 03.12; брак Б — 0
  assert.equal(d.totals.cogs, 300000);
  assert.equal(d.totals.expenses.logistics, 27000 + 8000);
  assert.equal(d.totals.profit, 420000 - 300000 - 137000);
  assert.equal(d.totals.returnsCount, 2);
  // А: 1 шт партии 03.12 + 1 шт возвратного слоя (1 000 ₽); Б: 3 шт — брак на склад не вернулся.
  assert.equal(d.stock.totalValue, 200000 + 180000);
  const ozonA = d.byProductMarketplace.find((r) => r.productId === A && r.marketplace === 'ozon')!;
  assert.deepEqual([ozonA.refunds, ozonA.cogsReturned, ozonA.expenses.logistics], [150000, 100000, 18000]);
  assert.deepEqual(listReturns(db, NO_FILTERS).map((r) => [r.date, r.restock, r.source]),
    [['2026-12-09', true, 'ozon_api'], ['2026-12-10', false, 'ozon_api']]);

  const again = await syncMarketplaces(db, adapters);
  assert.deepEqual(again.batches.map((b) => b.inserted + b.updated), [0, 0]);
  assert.equal(count(db, 'returns'), 2);
  assert.equal(getDashboard(db, NO_FILTERS, TODAY).totals.profit, d.totals.profit);
  // Обычный sync без сценария загруженные возвраты не удаляет.
  await syncMarketplaces(db);
  assert.equal(count(db, 'returns'), 2);

  // Возврат из API удаляется только в источнике.
  assert.throws(() => deleteReturn(db, String(listReturns(db, NO_FILTERS)[0].id)), httpStatus(409));
});

test('без сценария возвратов нет, эталон задания не меняется', async () => {
  const db = await seededDb();
  await syncMarketplaces(db);
  const { totals, stock } = getDashboard(db, NO_FILTERS, TODAY);
  assert.equal(count(db, 'returns'), 0);
  assert.deepEqual(
    [totals.revenue, totals.grossRevenue, totals.refunds, totals.cogs, totals.cogsReturned, totals.expenses.total, totals.profit, stock.totalValue],
    [690000, 690000, 0, 400000, 0, 129000, 161000, 280000],
  );
});

test('WB: строка «Возврат» по srid, обратная логистика к возврату; возврат без продажи — unmatched', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pnl-wb-returns-'));
  try {
    cpSync(DEFAULT_MOCK_DIR, dir, { recursive: true });
    const path = join(dir, 'wb_report.json');
    const rows = JSON.parse(readFileSync(path, 'utf8'));
    const sale = rows[0];
    rows.push(
      { ...sale, rrd_id: 5000000010, sale_dt: '2026-12-11T10:00:00', doc_type_name: 'Возврат', supplier_oper_name: 'Возврат',
        quantity: 1, retail_amount: 1500, ppvz_sales_commission: 150, return_condition: 'good' },
      { ...rows[1], rrd_id: 5000000011, sale_dt: '2026-12-11T10:00:00', delivery_rub: 60, delivery_amount: 0, return_amount: 1 },
      { ...sale, rrd_id: 5000000012, srid: 'wb-srid-no-sale', sale_dt: '2026-12-12T10:00:00', doc_type_name: 'Возврат',
        quantity: 1, retail_amount: 900 },
    );
    writeFileSync(path, JSON.stringify(rows));

    const db = await seededDb();
    const { batches } = await syncMarketplaces(db, createDefaultAdapters(dir));
    const wb = batches.find((b) => b.marketplace === 'wb')!;
    assert.deepEqual([wb.inserted, wb.unmatched], [3, 1]);

    const [ret] = listReturns(db, NO_FILTERS);
    assert.deepEqual([ret.marketplace, ret.qty, ret.refund, ret.restock, ret.cogsReturned], ['wb', 1, 150000, true, 100000]);
    // Комиссия вернулась (−150 ₽), обратная логистика 60 ₽ привязана к возврату.
    assert.deepEqual(ret.expenseItems.map((e) => [e.category, e.amount]).sort(), [['commission', -15000], ['logistics', 6000]]);
    const warnings = getDashboard(db, NO_FILTERS, TODAY).warnings;
    assert.ok(warnings.some((w) => w.type === 'unmatched' && w.externalId === '5000000012' && /исходная продажа/.test(w.message)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('предупреждение о возврате без исходной продажи — причина orphan_return, а не непривязанный артикул', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pnl-wb-orphan-'));
  try {
    cpSync(DEFAULT_MOCK_DIR, dir, { recursive: true });
    const path = join(dir, 'wb_report.json');
    const rows = JSON.parse(readFileSync(path, 'utf8'));
    rows.push({ ...rows[0], rrd_id: 5000000012, srid: 'wb-srid-no-sale', sale_dt: '2026-12-12T10:00:00', doc_type_name: 'Возврат',
      quantity: 1, retail_amount: 900 });
    writeFileSync(path, JSON.stringify(rows));

    const db = await seededDb();
    await syncMarketplaces(db, createDefaultAdapters(dir));
    const unmatched = getDashboard(db, NO_FILTERS, TODAY).warnings.filter((w) => w.type === 'unmatched');
    assert.deepEqual(unmatched.map((w) => [w.marketplace, w.externalId, w.reason]), [['wb', '5000000012', 'orphan_return']]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
