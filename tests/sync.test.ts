// Синхронизация: идемпотентность, изменение данных задним числом, нераспознанные SKU.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDefaultAdapters, DEFAULT_MOCK_DIR, syncMarketplaces } from '../src/integrations/sync.ts';
import { getDashboard, listSales } from '../src/services/reports.ts';
import { NO_FILTERS, count, filters, seededDb } from './helpers.ts';

const TODAY = '2026-12-18';

/** Копия data/mock во временный каталог, чтобы менять «ответ API» в тесте. */
function withMockCopy(fn: (dir: string) => Promise<void>): () => Promise<void> {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pnl-mock-'));
    try {
      cpSync(DEFAULT_MOCK_DIR, dir, { recursive: true });
      await fn(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

const editJson = (path: string, edit: (data: any) => void): void => {
  const data = JSON.parse(readFileSync(path, 'utf8'));
  edit(data);
  writeFileSync(path, JSON.stringify(data, null, 2));
};

test('повторный sync: ничего нового, дублей нет', async () => {
  const db = await seededDb();
  const before = { sales: count(db, 'sales'), expenses: count(db, 'expenses'), raw: count(db, 'raw_marketplace_events') };

  const { batches } = await syncMarketplaces(db);
  const summary = batches.map(({ marketplace, received, inserted, updated, unchanged, unmatched }) =>
    ({ marketplace, received, inserted, updated, unchanged, unmatched }));

  assert.deepEqual(summary, [
    { marketplace: 'ozon', received: 4, inserted: 0, updated: 0, unchanged: 4, unmatched: 0 },
    { marketplace: 'wb', received: 3, inserted: 0, updated: 0, unchanged: 3, unmatched: 0 },
  ]);
  assert.deepEqual(
    { sales: count(db, 'sales'), expenses: count(db, 'expenses'), raw: count(db, 'raw_marketplace_events') },
    before,
  );
  assert.equal(getDashboard(db, NO_FILTERS, TODAY).totals.profit, 161000);
});

test('изменённый payload (комиссия Ozon 300 → 400 ₽): updated 1, прибыль пересчитана', withMockCopy(async (dir) => {
  const db = await seededDb();
  editJson(join(dir, 'ozon_transactions.json'), (data) => {
    const op = data.result.operations.find((o: any) => o.operation_id === 30000000001);
    op.sale_commission = -400;
    op.amount = 2500;
  });

  const { batches } = await syncMarketplaces(db, createDefaultAdapters(dir));
  const ozon = batches.find((b) => b.marketplace === 'ozon')!;
  assert.equal(ozon.updated, 1);
  assert.equal(ozon.inserted, 0);
  assert.equal(ozon.unchanged, 3);

  const d = getDashboard(db, NO_FILTERS, TODAY);
  const ozonA = d.byProductMarketplace.find((r) => r.name === 'Товар А' && r.marketplace === 'ozon')!;
  assert.equal(ozonA.expenses.commission, 40000);
  assert.equal(ozonA.profit, 55000);
  assert.equal(d.totals.profit, 151000);
  // Ozon: по 4 строки на продажу (комиссия, 2 услуги логистики, реклама), WB: 3 — итого 11, дублей нет.
  assert.equal(count(db, 'sales'), 3);
  assert.equal(count(db, 'expenses'), 11);
}));

test('из изменённой операции исчезла услуга — устаревший расход удаляется', withMockCopy(async (dir) => {
  const db = await seededDb();
  editJson(join(dir, 'ozon_transactions.json'), (data) => {
    const op = data.result.operations.find((o: any) => o.operation_id === 30000000001);
    op.services = op.services.filter((s: any) => s.name !== 'MarketplaceServiceItemDelivToCustomer');
  });
  await syncMarketplaces(db, createDefaultAdapters(dir));

  const ozonA = getDashboard(db, NO_FILTERS, TODAY).byProductMarketplace
    .find((r) => r.name === 'Товар А' && r.marketplace === 'ozon')!;
  assert.equal(ozonA.expenses.logistics, 7000);
  assert.equal(count(db, 'expenses'), 10);
}));

test('Ozon: начисление 1000 ₽ за 3 шт → выручка ровно 100000 коп., без потерь округления', withMockCopy(async (dir) => {
  const db = await seededDb();
  editJson(join(dir, 'ozon_transactions.json'), (data) => {
    const base = data.result.operations.find((o: any) => o.operation_id === 30000000002);
    data.result.operations.push({
      ...base,
      operation_id: 30000000003,
      operation_date: '2026-12-08 10:00:00',
      accruals_for_sale: 1000,
      sale_commission: 0,
      services: [],
      posting: { ...base.posting, posting_number: '0123456789-0003-1' },
      items: [base.items[0], base.items[0], base.items[0]],
    });
  });

  const { batches } = await syncMarketplaces(db, createDefaultAdapters(dir));
  assert.equal(batches.find((b) => b.marketplace === 'ozon')!.inserted, 1);

  const sale = listSales(db, NO_FILTERS).find((s) => s.externalId === '30000000003')!;
  assert.equal(sale.qty, 3);
  assert.equal(sale.revenue, 100000);
  assert.equal(sale.unitPrice, 33333); // цена за штуку — только для отображения
  const d = getDashboard(db, filters({ from: '2026-12-08', to: '2026-12-08' }), TODAY);
  assert.equal(d.totals.revenue, 100000);
  assert.equal(getDashboard(db, NO_FILTERS, TODAY).totals.revenue, 790000);
}));

test('неизвестный SKU: импорт не падает, событие unmatched и предупреждение', withMockCopy(async (dir) => {
  const db = await seededDb();
  editJson(join(dir, 'wb_report.json'), (rows) => {
    rows.push({ ...rows[0], rrd_id: 5000000099, srid: 'wb-srid-unknown', nm_id: 9999999 });
  });

  const { batches } = await syncMarketplaces(db, createDefaultAdapters(dir));
  const wb = batches.find((b) => b.marketplace === 'wb')!;
  assert.equal(wb.received, 4);
  assert.equal(wb.inserted, 1);
  assert.equal(wb.unmatched, 1);
  assert.equal(count(db, 'sales'), 3);

  const warnings = getDashboard(db, NO_FILTERS, TODAY).warnings;
  assert.ok(warnings.some((w) => w.type === 'unmatched' && w.externalSku === '9999999'));
}));

test('неизвестный SKU: причина предупреждения — unknown_sku', withMockCopy(async (dir) => {
  const db = await seededDb();
  editJson(join(dir, 'wb_report.json'), (rows) => {
    rows.push({ ...rows[0], rrd_id: 5000000099, srid: 'wb-srid-unknown', nm_id: 9999999 });
  });
  await syncMarketplaces(db, createDefaultAdapters(dir));

  const unmatched = getDashboard(db, NO_FILTERS, TODAY).warnings.filter((w) => w.type === 'unmatched');
  assert.deepEqual(unmatched.map((w) => [w.marketplace, w.externalSku, w.reason]), [['wb', '9999999', 'unknown_sku']]);
}));
