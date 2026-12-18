// Синхронизация с площадками: адаптер → raw_marketplace_events → sales/returns/expenses → FIFO.
//
// Идемпотентность:
//   * сырое событие уникально по (marketplace, kind, external_id), изменение ловится по payload_hash;
//   * нормализованные операции — upsert по (source, external_id), дублей нет;
//   * разбираются только новые, изменённые и ранее нераспознанные события.
// Неизвестный SKU или возврат без исходной продажи не валит импорт: событие сохраняется
// со статусом unmatched и попадает в warnings.
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { PROJECT_ROOT, transaction } from '../db.ts';
import type { Db } from '../db.ts';
import { recalcFifo } from '../services/recalc.ts';
import { createOzonAdapter } from './ozon.ts';
import { createWbAdapter } from './wb.ts';
import type {
  MarketplaceAdapter, NormalizedEvent, NormalizedExpense, NormalizedReturn, NormalizedSale, Period,
} from './types.ts';

export const DEFAULT_MOCK_DIR = join(PROJECT_ROOT, 'data', 'mock');

/**
 * Демо-сценарии: дополнительные «ответы API» в data/mock/scenarios/<имя>/, которые по умолчанию
 * не грузятся. POST /api/sync?scenario=<имя> догружает их поверх основных моков.
 */
export const SCENARIOS = ['returns'] as const;
export type Scenario = (typeof SCENARIOS)[number];

export const scenarioDir = (scenario: Scenario, mockDir: string = DEFAULT_MOCK_DIR): string =>
  join(mockDir, 'scenarios', scenario);

export type SyncBatchResult = {
  marketplace: string;
  batchId: number;
  received: number;
  inserted: number;
  updated: number;
  unchanged: number;
  unmatched: number;
  error?: string;
};

/** Результат сетевой части: забирается до транзакции, чтобы не держать БД во время I/O. */
export type FetchedBatch = {
  adapter: MarketplaceAdapter;
  period: Period;
  normalized: NormalizedEvent[];
  error: string | null;
};

/** Адаптеры площадок над mock-каталогом; scenarios — какие демо-сценарии догрузить поверх. */
export function createDefaultAdapters(mockDir: string = DEFAULT_MOCK_DIR, scenarios: readonly Scenario[] = []): MarketplaceAdapter[] {
  const extra = scenarios.map((s) => scenarioDir(s, mockDir));
  return [createOzonAdapter(mockDir, extra), createWbAdapter(mockDir, extra)];
}

/** Скользящее окно синхронизации: площадки меняют данные задним числом. */
export function defaultPeriod(days = 60, today = new Date()): Period {
  const from = new Date(today.getTime() - days * 86_400_000);
  return { from: from.toISOString().slice(0, 10), to: today.toISOString().slice(0, 10) };
}

export async function fetchAll(adapters: MarketplaceAdapter[], period: Period = defaultPeriod()): Promise<FetchedBatch[]> {
  return Promise.all(
    adapters.map(async (adapter) => {
      try {
        const events = await adapter.fetch(period);
        return { adapter, period, normalized: adapter.normalize(events), error: null };
      } catch (err) {
        return { adapter, period, normalized: [], error: err instanceof Error ? err.message : String(err) };
      }
    }),
  );
}

/** JSON с отсортированными ключами: хэш не зависит от порядка полей в ответе API. */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

/**
 * Применяет забранные батчи к БД. Без транзакции и без пересчёта FIFO —
 * их делает вызывающий (syncMarketplaces или reset), чтобы всё прошло одной транзакцией.
 */
export function applyBatches(db: Db, batches: FetchedBatch[]): SyncBatchResult[] {
  return batches.map((b) => applyBatch(db, b));
}

function applyBatch(db: Db, { adapter, period, normalized, error }: FetchedBatch): SyncBatchResult {
  const now = new Date().toISOString();
  const batchId = Number(
    db.prepare(
      `INSERT INTO import_batches (marketplace, started_at, status, period_from, period_to)
       VALUES (?, ?, 'running', ?, ?)`,
    ).run(adapter.marketplace, now, period.from, period.to).lastInsertRowid,
  );
  const result: SyncBatchResult = {
    marketplace: adapter.marketplace, batchId, received: 0, inserted: 0, updated: 0, unchanged: 0, unmatched: 0,
  };

  if (error !== null) {
    db.prepare(`UPDATE import_batches SET status = 'failed', finished_at = ?, error = ? WHERE id = ?`)
      .run(new Date().toISOString(), error, batchId);
    return { ...result, error };
  }

  const listings = new Map(
    (db.prepare('SELECT external_sku AS sku, product_id AS productId FROM marketplace_listings WHERE marketplace = ?')
      .all(adapter.marketplace) as { sku: string; productId: number }[]).map((r) => [r.sku, r.productId]),
  );

  const findRaw = db.prepare(
    'SELECT id, payload_hash AS hash, status FROM raw_marketplace_events WHERE marketplace = ? AND kind = ? AND external_id = ?',
  );
  const upsertRaw = db.prepare(
    `INSERT INTO raw_marketplace_events
       (marketplace, kind, external_id, payload_json, payload_hash, import_batch_id, status, status_message, external_sku, first_seen_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (marketplace, kind, external_id) DO UPDATE SET
       payload_json = excluded.payload_json, payload_hash = excluded.payload_hash,
       import_batch_id = excluded.import_batch_id, status = excluded.status,
       status_message = excluded.status_message, external_sku = excluded.external_sku,
       last_seen_at = excluded.last_seen_at
     RETURNING id`,
  );

  const saleInDb = db.prepare('SELECT 1 FROM sales WHERE source = ? AND external_id = ?');

  // Проход 1: хэш, прежняя версия события и неизвестные SKU.
  const prepared = normalized.map(({ event, operations }) => {
    const payloadJson = stableStringify(event.payload);
    const unknownSkus = [...new Set(
      operations.map((op) => op.externalSku).filter((sku): sku is string => sku !== null && !listings.has(sku)),
    )];
    return {
      event, operations, payloadJson, hash: sha256(payloadJson), unknownSkus,
      existing: findRaw.get(adapter.marketplace, event.kind, event.externalId) as
        { id: number; hash: string; status: string } | undefined,
    };
  });
  // Продажи, которые после этого прохода точно будут в БД: из распознанных событий батча.
  const knownSales = new Set(prepared.filter((p) => p.unknownSkus.length === 0)
    .flatMap((p) => p.operations.filter((op) => op.type === 'sale').map((op) => op.externalId)));
  const saleWillExist = (externalId: string | null): boolean =>
    externalId !== null && (knownSales.has(externalId) || saleInDb.get(adapter.source, externalId) !== undefined);

  // Что разобрать: событие и его операции. Порядок применения — продажи, возвраты, расходы,
  // чтобы возврат нашёл свою продажу, а расход — продажу и возврат по external_id в том же проходе.
  const toApply: { rawId: number; sales: NormalizedSale[]; returns: NormalizedReturn[]; expenses: NormalizedExpense[] }[] = [];

  // Проход 2: статус, счётчики, сохранение сырого события.
  for (const { event, operations, payloadJson, hash, unknownSkus, existing } of prepared) {
    result.received++;
    if (!existing) result.inserted++;
    else if (existing.hash !== hash) result.updated++;
    else result.unchanged++;

    const orphanReturns = operations.filter((op): op is NormalizedReturn => op.type === 'return' && !saleWillExist(op.saleExternalId));
    let statusMessage: string | null = null;
    if (unknownSkus.length > 0) {
      statusMessage = `Неизвестный SKU ${adapter.marketplace}: ${unknownSkus.join(', ')} — добавьте его в marketplace_listings`;
    } else if (orphanReturns.length > 0) {
      statusMessage = `Возврат ${orphanReturns.map((r) => r.externalId).join(', ')} (${adapter.marketplace}): `
        + 'не найдена исходная продажа — возврат будет учтён, когда продажа придёт в выгрузке';
    }
    const status = statusMessage === null ? 'normalized' : 'unmatched';
    if (status === 'unmatched') result.unmatched++;

    const rawId = Number((upsertRaw.get(
      adapter.marketplace, event.kind, event.externalId, payloadJson, hash, batchId,
      status, statusMessage, unknownSkus[0] ?? operations.find((op) => op.externalSku)?.externalSku ?? null, now, now,
    ) as { id: number }).id);

    const needsApply = !existing || existing.hash !== hash || existing.status !== 'normalized';
    if (!needsApply) continue;
    // Нераспознанное событие не создаёт операций; если раньше создавало — они будут удалены как устаревшие.
    const ops = status === 'normalized' ? operations : [];
    toApply.push({
      rawId,
      sales: ops.filter((op): op is NormalizedSale => op.type === 'sale'),
      returns: ops.filter((op): op is NormalizedReturn => op.type === 'return'),
      expenses: ops.filter((op): op is NormalizedExpense => op.type === 'expense'),
    });
  }

  const upsertSale = db.prepare(
    `INSERT INTO sales (product_id, marketplace, sale_date, qty, unit_price, revenue, source, external_id, raw_event_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (source, external_id) DO UPDATE SET
       product_id = excluded.product_id, marketplace = excluded.marketplace, sale_date = excluded.sale_date,
       qty = excluded.qty, unit_price = excluded.unit_price, revenue = excluded.revenue,
       raw_event_id = excluded.raw_event_id`,
  );
  const upsertReturn = db.prepare(
    `INSERT INTO returns (sale_id, return_date, qty, refund, restock, source, external_id, raw_event_id)
     VALUES ((SELECT id FROM sales WHERE source = ? AND external_id = ?), ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (source, external_id) DO UPDATE SET
       sale_id = excluded.sale_id, return_date = excluded.return_date, qty = excluded.qty,
       refund = excluded.refund, restock = excluded.restock, raw_event_id = excluded.raw_event_id`,
  );
  const upsertExpense = db.prepare(
    `INSERT INTO expenses (expense_date, category, amount, marketplace, product_id, sale_id, return_id, source, external_id, raw_event_id)
     VALUES (?, ?, ?, ?, ?,
             (SELECT id FROM sales WHERE source = ? AND external_id = ?),
             (SELECT id FROM returns WHERE source = ? AND external_id = ?),
             ?, ?, ?)
     ON CONFLICT (source, external_id) DO UPDATE SET
       expense_date = excluded.expense_date, category = excluded.category, amount = excluded.amount,
       marketplace = excluded.marketplace, product_id = excluded.product_id, sale_id = excluded.sale_id,
       return_id = excluded.return_id, raw_event_id = excluded.raw_event_id`,
  );
  // Операции, которые событие порождало раньше, но не порождает теперь (например, исчезла услуга).
  const deleteStale = (table: 'expenses' | 'returns' | 'sales') => db.prepare(
    `DELETE FROM ${table} WHERE raw_event_id = ? AND external_id NOT IN (SELECT value FROM json_each(?))`,
  );
  const deleteStaleExpenses = deleteStale('expenses');
  const deleteStaleReturns = deleteStale('returns');
  const deleteStaleSales = deleteStale('sales');

  for (const item of toApply) {
    for (const s of item.sales) {
      upsertSale.run(listings.get(s.externalSku)!, adapter.marketplace, s.date, s.qty, s.unitPrice, s.revenue,
        adapter.source, s.externalId, item.rawId);
    }
  }
  for (const item of toApply) {
    for (const r of item.returns) {
      upsertReturn.run(adapter.source, r.saleExternalId, r.date, r.qty, r.refund, r.restock ? 1 : 0,
        adapter.source, r.externalId, item.rawId);
    }
  }
  for (const item of toApply) {
    for (const e of item.expenses) {
      upsertExpense.run(e.date, e.category, e.amount, adapter.marketplace,
        e.externalSku === null ? null : listings.get(e.externalSku)!,
        adapter.source, e.saleExternalId, adapter.source, e.returnExternalId ?? null,
        adapter.source, e.externalId, item.rawId);
    }
  }
  for (const item of toApply) {
    deleteStaleExpenses.run(item.rawId, JSON.stringify(item.expenses.map((e) => e.externalId)));
    deleteStaleReturns.run(item.rawId, JSON.stringify(item.returns.map((r) => r.externalId)));
    deleteStaleSales.run(item.rawId, JSON.stringify(item.sales.map((s) => s.externalId)));
  }

  db.prepare(
    `UPDATE import_batches SET status = 'done', finished_at = ?, received = ?, inserted = ?, updated = ?,
       unchanged = ?, unmatched = ? WHERE id = ?`,
  ).run(new Date().toISOString(), result.received, result.inserted, result.updated, result.unchanged, result.unmatched, batchId);

  return result;
}

/** POST /api/sync: забрать данные, затем upsert и пересчёт FIFO одной транзакцией. */
export async function syncMarketplaces(
  db: Db,
  adapters: MarketplaceAdapter[] = createDefaultAdapters(),
): Promise<{ batches: SyncBatchResult[] }> {
  const fetched = await fetchAll(adapters);
  return transaction(db, () => {
    const batches = applyBatches(db, fetched);
    // Недостача после импорта не откатывает его: данные площадки — факт. Она видна в warnings дашборда.
    recalcFifo(db);
    return { batches };
  });
}
