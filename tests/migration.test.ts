// Миграция БД, созданной до появления sales.revenue: старт не ломается, выручка заполняется.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PROJECT_ROOT, openDatabase } from '../src/db.ts';
import { syncMarketplaces } from '../src/integrations/sync.ts';
import { listSales } from '../src/services/reports.ts';
import { createReturn } from '../src/services/operations.ts';
import { NO_FILTERS } from './helpers.ts';

/** Текущая схема без колонки revenue — так выглядела БД предыдущей версии. */
function oldSchemaSql(): string {
  // CRLF → LF: при checkout с autocrlf `^` в режиме m срабатывает и после \r,
  // и `\s*` съел бы перевод строки предыдущей строки (склейка с `--` комментарием).
  const sql = readFileSync(join(PROJECT_ROOT, 'sql', 'schema.sql'), 'utf8').replace(/\r\n/g, '\n');
  const withoutRevenue = sql.replace(/^[ \t]*revenue\s+INTEGER NOT NULL CHECK \(revenue >= 0\),\n/m, '');
  assert.notEqual(withoutRevenue, sql, 'строка revenue в schema.sql не найдена — обновите тест');
  return withoutRevenue;
}

test('старая БД без sales.revenue: колонка добавляется, выручка заполняется, sync уточняет её из payload', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pnl-migrate-'));
  const path = join(dir, 'old.db');
  const opened: DatabaseSync[] = [];
  try {
    const old = new DatabaseSync(path);
    opened.push(old);
    old.exec(oldSchemaSql());
    old.exec(`
      INSERT INTO marketplaces (code, name) VALUES ('ozon', 'Ozon'), ('wb', 'Wildberries');
      INSERT INTO products (id, sku, name) VALUES (1, 'A-001', 'Товар А');
      INSERT INTO marketplace_listings (product_id, marketplace, external_sku) VALUES (1, 'ozon', '1001001');
      INSERT INTO receipts (product_id, receipt_date, qty, unit_cost, source) VALUES (1, '2026-12-01', 10, 80000, 'manual');
      INSERT INTO raw_marketplace_events (id, marketplace, kind, external_id, payload_json, payload_hash, status, first_seen_at, last_seen_at)
        VALUES (1, 'ozon', 'transaction', '30000000001', '{}', 'old-hash', 'normalized', '2026-12-01', '2026-12-01');
      INSERT INTO sales (id, product_id, marketplace, sale_date, qty, unit_price, source, external_id, raw_event_id)
        VALUES (1, 1, 'ozon', '2026-12-05', 2, 150000, 'ozon_api', '30000000001', 1);
      INSERT INTO sales (id, product_id, marketplace, sale_date, qty, unit_price, source)
        VALUES (2, 1, 'wb', '2026-12-06', 3, 33333, 'manual');
    `);
    old.close();

    const db = openDatabase(path);
    opened.push(db);
    const cols = (db.prepare(`SELECT name FROM pragma_table_info('sales')`).all() as { name: string }[]).map((c) => c.name);
    assert.ok(cols.includes('revenue'));
    const revenue = db.prepare('SELECT id, revenue FROM sales ORDER BY id').all().map((r) => ({ ...r }));
    assert.deepEqual(revenue, [{ id: 1, revenue: 300000 }, { id: 2, revenue: 99999 }]);
    // Событие продажи из API помечено к повторному разбору.
    assert.equal((db.prepare('SELECT payload_hash AS h FROM raw_marketplace_events WHERE id = 1').get() as { h: string }).h, '');

    // Повторное открытие идемпотентно.
    db.close();
    const again = openDatabase(path);
    opened.push(again);
    assert.equal(listSales(again, NO_FILTERS).length, 2);

    // sync перезаписывает выручку API-продажи из payload и не плодит дублей.
    const { batches } = await syncMarketplaces(again);
    assert.equal(batches.find((b) => b.marketplace === 'ozon')!.updated, 1);
    const sale = listSales(again, NO_FILTERS).find((s) => s.externalId === '30000000001')!;
    assert.equal(sale.revenue, 300000);
    assert.equal((again.prepare(`SELECT COUNT(*) AS n FROM sales WHERE source = 'ozon_api' AND external_id = '30000000001'`)
      .get() as { n: number }).n, 1);
    again.close();
  } finally {
    // Закрыть всё до удаления: на Windows открытый файл БД даёт EPERM и маскирует исходную ошибку теста.
    for (const conn of opened) if (conn.isOpen) conn.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('БД версии до возвратов: return_id добавляется, таблицы возвратов создаются, данные целы', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pnl-migrate-returns-'));
  const path = join(dir, 'old.db');
  const opened: DatabaseSync[] = [];
  try {
    // Снимок schema.sql из коммита до возвратов (3e04414) — именно такую БД видит новая версия.
    const old = new DatabaseSync(path);
    opened.push(old);
    old.exec(readFileSync(join(import.meta.dirname, 'fixtures', 'schema-before-returns.sql'), 'utf8'));
    old.exec(`
      INSERT INTO marketplaces (code, name) VALUES ('ozon', 'Ozon'), ('wb', 'Wildberries');
      INSERT INTO products (id, sku, name) VALUES (1, 'A-001', 'Товар А');
      INSERT INTO receipts (id, product_id, receipt_date, qty, unit_cost, source) VALUES (1, 1, '2026-12-01', 3, 80000, 'manual');
      INSERT INTO sales (id, product_id, marketplace, sale_date, qty, unit_price, revenue, source)
        VALUES (1, 1, 'wb', '2026-12-05', 2, 150000, 300000, 'manual');
      INSERT INTO expenses (expense_date, category, amount, marketplace, product_id, sale_id, source)
        VALUES ('2026-12-05', 'commission', 30000, 'wb', 1, 1, 'manual');
      INSERT INTO fifo_allocations (sale_id, receipt_id, qty, unit_cost) VALUES (1, 1, 2, 80000);
    `);
    old.close();

    const db = openDatabase(path);
    opened.push(db);
    const columns = (table: string) =>
      (db.prepare('SELECT name FROM pragma_table_info(?)').all(table) as { name: string }[]).map((c) => c.name);
    assert.ok(columns('expenses').includes('return_id'));
    assert.ok(columns('fifo_allocations').includes('return_id'));
    assert.ok(columns('returns').includes('restock'));
    assert.ok(columns('fifo_return_layers').includes('receipt_id'));

    // Старые данные на месте, а возврат по ним работает до конца: запись, пересчёт FIFO, отчёт.
    createReturn(db, { saleId: 1, date: '2026-12-06', qty: 1, expenses: { logistics: 5000 } });
    const [sale] = listSales(db, NO_FILTERS);
    assert.deepEqual([sale.revenue, sale.refunds, sale.cogs, sale.cogsReturned, sale.expenses.total],
      [300000, 150000, 160000, 80000, 35000]);

    // Повторное открытие идемпотентно.
    db.close();
    const again = openDatabase(path);
    opened.push(again);
    assert.equal(listSales(again, NO_FILTERS)[0].returnedQty, 1);
  } finally {
    for (const conn of opened) if (conn.isOpen) conn.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
