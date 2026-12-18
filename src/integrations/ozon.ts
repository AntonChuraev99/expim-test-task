// Адаптер Ozon.
// Прототип вместо HTTP читает файлы, имитирующие ответы:
//   ozon_transactions.json — упрощённый ответ POST /v3/finance/transaction/list (суммы в рублях);
//   ozon_ads.json          — расход рекламы в духе отчётов Performance API со ссылкой на posting_number.
// Дополнительные каталоги (сценарии, например data/mock/scenarios/returns) догружаются поверх основного:
// файлы в них необязательны.
import { join } from 'node:path';
import { isRestock, readMockJson, rublesToKopecks, toIsoDate } from './types.ts';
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
  return_condition?: string; // упрощение прототипа: 'good' | 'defect' (в API — /v1/returns/list)
};

type OzonAdRow = {
  campaign_id: string;
  date: string;
  sku: string | number;
  posting_number?: string;
  moneySpent: string | number;
};

// Доставка покупателю — продажа; возврат от покупателя — возврат по той же отправке (posting_number).
const SALE_OPERATION = 'OperationAgentDeliveredToCustomer';
const RETURN_OPERATION = 'ClientReturnAgentOperation';

/** Услуги Ozon → категория расхода. Логистические услуги узнаются по имени. */
function serviceCategory(name: string): ExpenseCategory {
  return /Logistic|Deliv|Delivery|DropoffPVZ|Pickup/i.test(name) ? 'logistics' : 'other';
}

/** SKU и количество операции. В items Ozon каждая единица товара — отдельный элемент. */
function skuAndQty(op: OzonOperation): { sku: string; qty: number } {
  const items = op.items ?? [];
  if (items.length === 0) throw new Error(`Ozon: операция ${op.operation_id} без items`);
  const sku = String(items[0].sku);
  if (items.some((it) => String(it.sku) !== sku)) {
    throw new Error(`Ozon: операция ${op.operation_id} содержит разные SKU — не поддерживается прототипом`);
  }
  return { sku, qty: items.length };
}

/** Комиссия и услуги операции → расходы. Положительная комиссия (возврат комиссии) даёт отрицательный расход. */
function operationExpenses(
  op: OzonOperation, opId: string, date: string, sku: string, saleExternalId: string | null, returnExternalId: string | null,
): NormalizedOperation[] {
  const result: NormalizedOperation[] = [];
  const commission = -rublesToKopecks(op.sale_commission ?? 0);
  if (commission !== 0) {
    result.push({
      type: 'expense', externalId: `${opId}:commission`, date, externalSku: sku,
      category: 'commission', amount: commission, saleExternalId, returnExternalId,
    });
  }
  // Услуги с одинаковым именем суммируются: externalId строится из имени услуги.
  const services = new Map<string, number>();
  for (const s of op.services ?? []) services.set(s.name, (services.get(s.name) ?? 0) - rublesToKopecks(s.price));
  for (const [name, amount] of services) {
    if (amount === 0) continue;
    result.push({
      type: 'expense', externalId: `${opId}:service:${name}`, date, externalSku: sku,
      category: serviceCategory(name), amount, saleExternalId, returnExternalId,
    });
  }
  return result;
}

export function createOzonAdapter(mockDir: string, extraDirs: string[] = []): MarketplaceAdapter {
  return {
    marketplace: 'ozon',
    source: 'ozon_api',

    async fetch(_period: Period): Promise<RawEvent[]> {
      // В рабочей системе: запросы с пагинацией по page/page_size, retry и rate limit.
      const operations: OzonOperation[] = [];
      const adRows: OzonAdRow[] = [];
      for (const [i, dir] of [mockDir, ...extraDirs].entries()) {
        const required = i === 0;
        const tx = await readMockJson(join(dir, 'ozon_transactions.json'), required);
        const ads = await readMockJson(join(dir, 'ozon_ads.json'), required);
        operations.push(...((tx as any)?.result?.operations ?? []));
        adRows.push(...((ads as any)?.rows ?? []));
      }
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
      // posting_number → externalId операции продажи: по нему к продаже привязываются реклама и возвраты.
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
          const opId = event.externalId;
          if (op.operation_type === SALE_OPERATION) {
            const { sku, qty } = skuAndQty(op);
            const date = toIsoDate(op.operation_date);
            // Выручка — точная сумма начисления; цена за штуку только для отображения
            // (1000 ₽ / 3 шт не делится нацело, а выручка должна остаться ровно 1000 ₽).
            const revenue = rublesToKopecks(op.accruals_for_sale);
            operations.push({
              type: 'sale', externalId: opId, date, externalSku: sku, qty,
              revenue, unitPrice: Math.round(revenue / qty),
            });
            operations.push(...operationExpenses(op, opId, date, sku, opId, null));
          } else if (op.operation_type === RETURN_OPERATION) {
            const { sku, qty } = skuAndQty(op);
            const date = toIsoDate(op.operation_date);
            const saleId = op.posting?.posting_number ? saleByPosting.get(op.posting.posting_number) ?? null : null;
            // В возврате начисление отрицательное: сторно выручки — его модуль.
            operations.push({
              type: 'return', externalId: opId, date, externalSku: sku, saleExternalId: saleId, qty,
              refund: Math.abs(rublesToKopecks(op.accruals_for_sale)), restock: isRestock(op.return_condition),
            });
            operations.push(...operationExpenses(op, opId, date, sku, saleId, opId));
          }
          // Остальные типы операций (эквайринг, компенсации и т. п.) прототип не разбирает.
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
