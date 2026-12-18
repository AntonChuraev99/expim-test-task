// Наполнение БД: справочники и поступления из data/seed, продажи и расходы — через mock-адаптеры площадок.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PROJECT_ROOT, transaction } from '../db.ts';
import type { Db } from '../db.ts';
import { applyBatches, createDefaultAdapters, fetchAll } from '../integrations/sync.ts';
import type { MarketplaceAdapter } from '../integrations/types.ts';
import { recalcFifo } from './recalc.ts';

export const DEFAULT_SEED_DIR = join(PROJECT_ROOT, 'data', 'seed');

export type SeedOptions = { seedDir?: string; adapters?: MarketplaceAdapter[] };

type SeedProduct = { sku: string; name: string; listings: { marketplace: string; externalSku: string }[] };
type SeedReceipt = { externalId: string; date: string; sku: string; qty: number; unitCost: number };

const MARKETPLACE_NAMES: [string, string][] = [['ozon', 'Ozon'], ['wb', 'Wildberries']];

// Порядок важен из-за внешних ключей: сначала зависимые таблицы.
const CLEAR_SQL = `
  DELETE FROM fifo_shortages;
  DELETE FROM fifo_allocations;
  DELETE FROM fifo_return_layers;
  DELETE FROM expenses;
  DELETE FROM returns;
  DELETE FROM sales;
  DELETE FROM receipts;
  DELETE FROM raw_marketplace_events;
  DELETE FROM import_batches;
  DELETE FROM marketplace_listings;
  DELETE FROM products;
  DELETE FROM marketplaces;
`;

/** POST /api/reset: пересоздаёт данные из seed и mock одной транзакцией. */
export async function resetDatabase(db: Db, opts: SeedOptions = {}): Promise<void> {
  const seedDir = opts.seedDir ?? DEFAULT_SEED_DIR;
  const products: SeedProduct[] = JSON.parse(readFileSync(join(seedDir, 'products.json'), 'utf8'));
  const receipts: SeedReceipt[] = JSON.parse(readFileSync(join(seedDir, 'receipts.json'), 'utf8'));
  const fetched = await fetchAll(opts.adapters ?? createDefaultAdapters());
  const failed = fetched.filter((f) => f.error !== null);
  if (failed.length > 0) {
    // Без данных площадки сброс дал бы пустой отчёт — лучше не трогать текущие данные.
    throw new Error(`Не удалось прочитать данные площадок: ${failed.map((f) => `${f.adapter.marketplace}: ${f.error}`).join('; ')}`);
  }

  transaction(db, () => {
    db.exec(CLEAR_SQL);
    const insMp = db.prepare('INSERT INTO marketplaces (code, name) VALUES (?, ?)');
    for (const [code, name] of MARKETPLACE_NAMES) insMp.run(code, name);

    const insProduct = db.prepare('INSERT INTO products (sku, name) VALUES (?, ?)');
    const insListing = db.prepare('INSERT INTO marketplace_listings (product_id, marketplace, external_sku) VALUES (?, ?, ?)');
    const productIdBySku = new Map<string, number>();
    for (const p of products) {
      const id = Number(insProduct.run(p.sku, p.name).lastInsertRowid);
      productIdBySku.set(p.sku, id);
      for (const l of p.listings) insListing.run(id, l.marketplace, l.externalSku);
    }

    const insReceipt = db.prepare(
      `INSERT INTO receipts (product_id, receipt_date, qty, unit_cost, source, external_id) VALUES (?, ?, ?, ?, 'seed', ?)`,
    );
    for (const r of receipts) {
      const productId = productIdBySku.get(r.sku);
      if (productId === undefined) throw new Error(`seed/receipts.json: неизвестный sku ${r.sku}`);
      insReceipt.run(productId, r.date, r.qty, r.unitCost, r.externalId);
    }

    applyBatches(db, fetched);
    recalcFifo(db);
  });
}

/** При первом старте (пустая БД) — засеять. */
export async function seedIfEmpty(db: Db, opts: SeedOptions = {}): Promise<boolean> {
  const row = db.prepare('SELECT COUNT(*) AS n FROM products').get() as { n: number };
  if (row.n > 0) return false;
  await resetDatabase(db, opts);
  return true;
}
