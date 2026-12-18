// Адаптер Ozon.
// Прототип вместо HTTP читает файлы, имитирующие ответы:
//   ozon_transactions.json — упрощённый ответ POST /v3/finance/transaction/list (суммы в рублях);
//   ozon_ads.json          — расход рекламы в духе отчётов Performance API со ссылкой на posting_number.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { rublesToKopecks, toIsoDate } from './types.ts';
import type { MarketplaceAdapter, NormalizedEvent, NormalizedOperation, Period, RawEvent } from './types.ts';
import type { ExpenseCategory } from '../validation.ts';

type OzonOperation = {
  operation_id: number | string;
  operation_type: string;
  operation_date: string;
  accruals_for_sale: number;
  sale_commission: number;
  posting?: { posting_number?: string };
  items?: { sku: number | string; name?: string }[];
  services?: { name: string; price: number }[];
};

type OzonAdRow = {
  campaign_id: string;
  date: string;
  sku: string | number;
  posting_number?: string;
  moneySpent: string | number;
};

// Доставка покупателю — единственный тип операции, который прототип превращает в продажу.
const SALE_OPERATION = 'OperationAgentDeliveredToCustomer';

/** Услуги Ozon → категория расхода. Логистические услуги узнаются по имени. */
function serviceCategory(name: string): ExpenseCategory {
  return /Logistic|Deliv|Delivery|DropoffPVZ|Pickup/i.test(name) ? 'logistics' : 'other';
}

export function createOzonAdapter(mockDir: string): MarketplaceAdapter {
  return {
    marketplace: 'ozon',
    source: 'ozon_api',

    async fetch(_period: Period): Promise<RawEvent[]> {
      // В рабочей системе: запросы с пагинацией по page/page_size, retry и rate limit.
      const tx = JSON.parse(await readFile(join(mockDir, 'ozon_transactions.json'), 'utf8'));
      const ads = JSON.parse(await readFile(join(mockDir, 'ozon_ads.json'), 'utf8'));
      const operations: OzonOperation[] = tx?.result?.operations ?? [];
      const adRows: OzonAdRow[] = ads?.rows ?? [];
      return [
        ...operations.map((op) => ({ kind: 'transaction', externalId: String(op.operation_id), payload: op })),
        ...adRows.map((row) => ({
          kind: 'ad_spend',
          externalId: `${row.campaign_id}:${row.date}:${row.posting_number ?? row.sku}`,
          payload: row,
        })),
      ];
    },

    normalize(events: RawEvent[]): NormalizedEvent[] {
      // posting_number → externalId операции продажи: по нему реклама привязывается к продаже.
      const saleByPosting = new Map<string, string>();
      for (const e of events) {
        const op = e.payload as OzonOperation;
        if (e.kind === 'transaction' && op.operation_type === SALE_OPERATION && op.posting?.posting_number) {
          saleByPosting.set(op.posting.posting_number, e.externalId);
        }
      }

      return events.map((event) => {
        const operations: NormalizedOperation[] = [];
        if (event.kind === 'transaction') {
          const op = event.payload as OzonOperation;
          if (op.operation_type === SALE_OPERATION) {
            const items = op.items ?? [];
            if (items.length === 0) throw new Error(`Ozon: операция ${op.operation_id} без items`);
            const sku = String(items[0].sku);
            if (items.some((it) => String(it.sku) !== sku)) {
              throw new Error(`Ozon: операция ${op.operation_id} содержит разные SKU — не поддерживается прототипом`);
            }
            // В items Ozon каждая единица товара — отдельный элемент.
            const qty = items.length;
            const date = toIsoDate(op.operation_date);
            const saleId = event.externalId;
            operations.push({
              type: 'sale', externalId: saleId, date, externalSku: sku, qty,
              unitPrice: Math.round(rublesToKopecks(op.accruals_for_sale) / qty),
            });
            const commission = -rublesToKopecks(op.sale_commission);
            if (commission !== 0) {
              operations.push({
                type: 'expense', externalId: `${saleId}:commission`, date, externalSku: sku,
                category: 'commission', amount: commission, saleExternalId: saleId,
              });
            }
            // Услуги с одинаковым именем суммируются: externalId строится из имени услуги.
            const services = new Map<string, number>();
            for (const s of op.services ?? []) services.set(s.name, (services.get(s.name) ?? 0) - rublesToKopecks(s.price));
            for (const [name, amount] of services) {
              if (amount === 0) continue;
              operations.push({
                type: 'expense', externalId: `${saleId}:service:${name}`, date, externalSku: sku,
                category: serviceCategory(name), amount, saleExternalId: saleId,
              });
            }
          }
          // Остальные типы операций (возвраты, эквайринг и т. п.) прототип не разбирает.
        } else if (event.kind === 'ad_spend') {
          const row = event.payload as OzonAdRow;
          operations.push({
            type: 'expense', externalId: event.externalId, date: toIsoDate(row.date), externalSku: String(row.sku),
            category: 'advertising', amount: rublesToKopecks(row.moneySpent),
            saleExternalId: row.posting_number ? saleByPosting.get(row.posting_number) ?? null : null,
          });
        }
        return { event, operations };
      });
    },
  };
}
