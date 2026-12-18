// Адаптер Wildberries.
// Прототип вместо HTTP читает файлы, имитирующие ответы:
//   wb_report.json — упрощённый ответ GET /api/v5/supplier/reportDetailByPeriod (строки отчёта реализации, рубли);
//                    продажа, возврат и логистика — разные строки, связаны через srid;
//   wb_ads.json    — история затрат рекламы в духе Advert API (/adv/v1/upd) с nm_id и srid.
// Дополнительные каталоги (сценарии) догружаются поверх основного; файлы в них необязательны.
import { join } from 'node:path';
import { isRestock, readMockJson, rublesToKopecks, toIsoDate } from './types.ts';
import type { MarketplaceAdapter, NormalizedEvent, NormalizedOperation, Period, RawEvent } from './types.ts';

type WbReportRow = {
  rrd_id: number | string;
  srid?: string;
  sale_dt: string;
  nm_id: number | string;
  quantity: number;
  retail_price_withdisc_rub: number;
  retail_amount?: number | null;
  ppvz_sales_commission: number;
  delivery_rub: number;
  return_amount?: number;    // в строке логистики: число единиц обратной доставки
  doc_type_name: string;
  supplier_oper_name?: string;
  return_condition?: string; // упрощение прототипа: 'good' | 'defect'
};

type WbAdRow = {
  advertId: number | string;
  updNum: number | string;
  updTime: string;
  updSum: number | string;
  nm_id?: number | string;
  srid?: string;
};

const isSaleRow = (r: WbReportRow): boolean => r.doc_type_name === 'Продажа' && r.quantity > 0;
const isReturnRow = (r: WbReportRow): boolean => r.doc_type_name === 'Возврат' && r.quantity > 0;
const isLogisticsRow = (r: WbReportRow): boolean => r.supplier_oper_name === 'Логистика';

/** Сумма строки: retail_amount, если есть, иначе цена со скидкой × количество. */
const rowAmount = (r: WbReportRow): number =>
  r.retail_amount !== undefined && r.retail_amount !== null
    ? rublesToKopecks(r.retail_amount)
    : rublesToKopecks(r.retail_price_withdisc_rub) * r.quantity;

export function createWbAdapter(mockDir: string, extraDirs: string[] = []): MarketplaceAdapter {
  return {
    marketplace: 'wb',
    source: 'wb_api',

    async fetch(_period: Period): Promise<RawEvent[]> {
      // В рабочей системе: пагинация по rrdid, лимит запросов в минуту, retry.
      const report: WbReportRow[] = [];
      const adRows: WbAdRow[] = [];
      for (const [i, dir] of [mockDir, ...extraDirs].entries()) {
        const required = i === 0;
        report.push(...(((await readMockJson(join(dir, 'wb_report.json'), required)) as WbReportRow[] | null) ?? []));
        adRows.push(...(((await readMockJson(join(dir, 'wb_ads.json'), required)) as any)?.rows ?? []));
      }
      return [
        ...report.map((row) => ({ kind: 'report_row', externalId: String(row.rrd_id), payload: row })),
        ...adRows.map((row) => ({ kind: 'ad_spend', externalId: `${row.advertId}:${row.updNum}`, payload: row })),
      ];
    },

    normalize(events: RawEvent[]): NormalizedEvent[] {
      // srid (идентификатор заказа WB) → externalId строки продажи и строки возврата.
      const saleBySrid = new Map<string, string>();
      const returnBySrid = new Map<string, string>();
      for (const e of events) {
        const row = e.payload as WbReportRow;
        if (e.kind !== 'report_row' || !row.srid) continue;
        if (isSaleRow(row)) saleBySrid.set(row.srid, `rrd:${e.externalId}`);
        if (isReturnRow(row)) returnBySrid.set(row.srid, `rrd:${e.externalId}`);
      }
      const saleOf = (srid?: string): string | null => (srid ? saleBySrid.get(srid) ?? null : null);

      return events.map((event) => {
        const operations: NormalizedOperation[] = [];
        if (event.kind === 'report_row') {
          const row = event.payload as WbReportRow;
          const sku = String(row.nm_id);
          const date = toIsoDate(row.sale_dt);
          const opId = `rrd:${event.externalId}`;
          if (isSaleRow(row)) {
            const revenue = rowAmount(row);
            operations.push({
              type: 'sale', externalId: opId, date, externalSku: sku, qty: row.quantity,
              revenue, unitPrice: Math.round(revenue / row.quantity),
            });
            const commission = rublesToKopecks(row.ppvz_sales_commission);
            if (commission !== 0) {
              operations.push({
                type: 'expense', externalId: `${opId}:commission`, date, externalSku: sku,
                category: 'commission', amount: commission, saleExternalId: opId,
              });
            }
          } else if (isReturnRow(row)) {
            const saleId = saleOf(row.srid);
            operations.push({
              type: 'return', externalId: opId, date, externalSku: sku, saleExternalId: saleId,
              qty: row.quantity, refund: rowAmount(row), restock: isRestock(row.return_condition),
            });
            // При возврате WB возвращает комиссию — это отрицательный расход.
            const commission = -rublesToKopecks(row.ppvz_sales_commission ?? 0);
            if (commission !== 0) {
              operations.push({
                type: 'expense', externalId: `${opId}:commission`, date, externalSku: sku,
                category: 'commission', amount: commission, saleExternalId: saleId, returnExternalId: opId,
              });
            }
          } else if (isLogisticsRow(row)) {
            const amount = rublesToKopecks(row.delivery_rub);
            if (amount !== 0) {
              // return_amount > 0 — обратная логистика: расход возврата с тем же srid.
              const returnId = (row.return_amount ?? 0) > 0 && row.srid ? returnBySrid.get(row.srid) ?? null : null;
              operations.push({
                type: 'expense', externalId: `${opId}:logistics`, date, externalSku: sku,
                category: 'logistics', amount, saleExternalId: saleOf(row.srid), returnExternalId: returnId,
              });
            }
          }
          // Штрафы, хранение и прочие строки — вне прототипа.
        } else if (event.kind === 'ad_spend') {
          const row = event.payload as WbAdRow;
          operations.push({
            type: 'expense', externalId: event.externalId, date: toIsoDate(row.updTime),
            externalSku: row.nm_id === undefined ? null : String(row.nm_id),
            category: 'advertising', amount: rublesToKopecks(row.updSum),
            saleExternalId: saleOf(row.srid),
          });
        }
        return { event, operations };
      });
    },
  };
}
