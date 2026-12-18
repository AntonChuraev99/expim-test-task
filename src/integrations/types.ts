// Общий контракт адаптеров площадок.
//
// Адаптер скрывает различия API площадок:
//   fetch(period)  → сырые события в нативном формате площадки (как пришли из API);
//   normalize(evs) → для каждого события — единые операции ядра (продажи и расходы).
// normalize получает весь набор событий, потому что связи между ними (реклама → отправление,
// логистика → строка продажи) разрешаются внутри данных площадки.
import type { ExpenseCategory, Marketplace } from '../validation.ts';

export type Period = { from: string; to: string };

export type RawEvent = {
  kind: string;          // 'transaction' | 'report_row' | 'ad_spend'
  externalId: string;    // уникален в паре (marketplace, kind)
  payload: unknown;      // нативный JSON площадки, хранится как есть
};

export type NormalizedSale = {
  type: 'sale';
  externalId: string;
  date: string;          // YYYY-MM-DD
  externalSku: string;   // SKU площадки → marketplace_listings
  qty: number;
  unitPrice: number;     // копейки
};

export type NormalizedExpense = {
  type: 'expense';
  externalId: string;
  date: string;
  externalSku: string | null;
  category: ExpenseCategory;
  amount: number;        // копейки, расход — положительное число
  saleExternalId: string | null; // externalId продажи того же источника, если расход к ней привязан
};

export type NormalizedOperation = NormalizedSale | NormalizedExpense;

export type NormalizedEvent = {
  event: RawEvent;
  operations: NormalizedOperation[];
};

export interface MarketplaceAdapter {
  marketplace: Marketplace;
  source: string;        // значение sales.source / expenses.source, например 'ozon_api'
  fetch(period: Period): Promise<RawEvent[]>;
  normalize(events: RawEvent[]): NormalizedEvent[];
}

/** Рубли из API (число или строка "150,00") → целые копейки. */
export function rublesToKopecks(value: unknown): number {
  const n = typeof value === 'string' ? Number(value.replace(/\s/g, '').replace(',', '.')) : Number(value);
  if (!Number.isFinite(n)) throw new Error(`Некорректная сумма в ответе API: ${JSON.stringify(value)}`);
  return Math.round(n * 100);
}

/** Дата из datetime площадки ('2026-12-05 14:20:00', '2026-12-06T11:30:00+03:00') → 'YYYY-MM-DD'. */
export function toIsoDate(value: unknown): string {
  const s = String(value ?? '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error(`Некорректная дата в ответе API: ${JSON.stringify(value)}`);
  return s;
}
