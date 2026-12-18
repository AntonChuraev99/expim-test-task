// Адаптер Wildberries.
// Прототип вместо HTTP читает файлы, имитирующие ответы:
//   wb_report.json — упрощённый ответ GET /api/v5/supplier/reportDetailByPeriod (строки отчёта реализации, рубли);
//                    продажа и логистика — разные строки, связаны через srid;
//   wb_ads.json    — история затрат рекламы в духе Advert API (/adv/v1/upd) с nm_id и srid.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { rublesToKopecks, toIsoDate } from './types.ts';
import type { MarketplaceAdapter, NormalizedEvent, NormalizedOperation, Period, RawEvent } from './types.ts';

type WbReportRow = {
  rrd_id: number | string;
  srid?: string;
  sale_dt: string;
  nm_id: number | string;
  quantity: number;
  retail_price_withdisc_rub: number;
  ppvz_sales_commission: number;
  delivery_rub: number;
  doc_type_name: string;
  supplier_oper_name?: string;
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
const isLogisticsRow = (r: WbReportRow): boolean => r.supplier_oper_name === 'Логистика';

export function createWbAdapter(mockDir: string): MarketplaceAdapter {
  return {
    marketplace: 'wb',
    source: 'wb_api',

    async fetch(_period: Period): Promise<RawEvent[]> {
      // В рабочей системе: пагинация по rrdid, лимит запросов в минуту, retry.
      const report: WbReportRow[] = JSON.parse(await readFile(join(mockDir, 'wb_report.json'), 'utf8'));
      const ads = JSON.parse(await readFile(join(mockDir, 'wb_ads.json'), 'utf8'));
      const adRows: WbAdRow[] = ads?.rows ?? [];
      return [
        ...report.map((row) => ({ kind: 'report_row', externalId: String(row.rrd_id), payload: row })),
        ...adRows.map((row) => ({ kind: 'ad_spend', externalId: `${row.advertId}:${row.updNum}`, payload: row })),
      ];
    },

    normalize(events: RawEvent[]): NormalizedEvent[] {
      // srid (идентификатор заказа WB) → externalId строки продажи.
      const saleBySrid = new Map<string, string>();
      for (const e of events) {
        const row = e.payload as WbReportRow;
        if (e.kind === 'report_row' && isSaleRow(row) && row.srid) saleBySrid.set(row.srid, `rrd:${e.externalId}`);
      }

      return events.map((event) => {
        const operations: NormalizedOperation[] = [];
        if (event.kind === 'report_row') {
          const row = event.payload as WbReportRow;
          const sku = String(row.nm_id);
          const date = toIsoDate(row.sale_dt);
          if (isSaleRow(row)) {
            const saleId = `rrd:${event.externalId}`;
            operations.push({
              type: 'sale', externalId: saleId, date, externalSku: sku, qty: row.quantity,
              unitPrice: rublesToKopecks(row.retail_price_withdisc_rub),
            });
            const commission = rublesToKopecks(row.ppvz_sales_commission);
            if (commission !== 0) {
              operations.push({
                type: 'expense', externalId: `${saleId}:commission`, date, externalSku: sku,
                category: 'commission', amount: commission, saleExternalId: saleId,
              });
            }
          } else if (isLogisticsRow(row)) {
            const amount = rublesToKopecks(row.delivery_rub);
            if (amount !== 0) {
              operations.push({
                type: 'expense', externalId: `rrd:${event.externalId}:logistics`, date, externalSku: sku,
                category: 'logistics', amount, saleExternalId: row.srid ? saleBySrid.get(row.srid) ?? null : null,
              });
            }
          }
          // Возвраты, штрафы, хранение — вне прототипа.
        } else if (event.kind === 'ad_spend') {
          const row = event.payload as WbAdRow;
          operations.push({
            type: 'expense', externalId: event.externalId, date: toIsoDate(row.updTime),
            externalSku: row.nm_id === undefined ? null : String(row.nm_id),
            category: 'advertising', amount: rublesToKopecks(row.updSum),
            saleExternalId: row.srid ? saleBySrid.get(row.srid) ?? null : null,
          });
        }
        return { event, operations };
      });
    },
  };
}
