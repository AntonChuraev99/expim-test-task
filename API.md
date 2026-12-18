# HTTP API прототипа

Базовый адрес: `http://localhost:3000`. Формат — JSON. **Все суммы — целые копейки** (`150000` = 1 500 ₽). Даты — `YYYY-MM-DD`. Маржа — доля (`0.2333`), `null`, если выручка 0.

Общие query-параметры фильтра (все необязательные):

| Параметр | Смысл |
|---|---|
| `from`, `to` | Период по дате операции, включительно |
| `marketplace` | `ozon` \| `wb` |
| `productId` | id товара |

Ошибки: `400 {error}` — невалидный ввод; `404` — нет записи; `405` — неверный метод; `413` — тело больше 1 МБ; `422 {error, shortages}` — операция создаёт недостачу по FIFO; `500 {error}` — непредвиденная ошибка.

Элемент `shortages` и предупреждение `shortage`: `{type, saleId, saleDate, marketplace, productId, productName, qty, message}`. Предупреждение `unmatched` (неизвестный SKU площадки): `{type, marketplace, externalId, externalSku, message}`.

## GET /api/meta

```json
{
  "products": [{ "id": 1, "sku": "A-001", "name": "Товар А",
                 "listings": [{ "marketplace": "ozon", "externalSku": "1001001" }] }],
  "marketplaces": [{ "code": "ozon", "name": "Ozon" }, { "code": "wb", "name": "Wildberries" }],
  "dataRange": { "min": "2026-12-01", "max": "2026-12-07" }
}
```

## GET /api/dashboard?from&to&marketplace&productId

```json
{
  "period": { "from": "2026-12-01", "to": "2026-12-31" },
  "totals": {
    "revenue": 690000, "cogs": 400000, "grossProfit": 290000,
    "expenses": { "commission": 69000, "logistics": 27000, "advertising": 33000, "other": 0, "total": 129000 },
    "profit": 161000, "margin": 0.2333, "unitsSold": 5, "salesCount": 3
  },
  "byProduct": [{ "productId": 1, "name": "Товар А", "unitsSold": 3, "revenue": 450000, "cogs": 280000,
                  "expenses": { "commission": 0, "logistics": 0, "advertising": 0, "other": 0, "total": 85000 },
                  "profit": 85000, "margin": 0.1889 }],
  "byMarketplace": [{ "marketplace": "ozon", "name": "Ozon", "unitsSold": 4, "revenue": 0, "cogs": 0,
                      "expenses": { "...": "как выше" }, "profit": 0, "margin": 0 }],
  "byProductMarketplace": [{ "productId": 1, "name": "Товар А", "marketplace": "ozon", "...": "те же метрики" }],
  "stock": {
    "asOf": "2026-12-31", "totalQty": 4, "totalValue": 280000,
    "items": [{ "productId": 1, "name": "Товар А", "qty": 1, "value": 100000,
                "batches": [{ "receiptId": 2, "receiptDate": "2026-12-03", "unitCost": 100000, "qtyLeft": 1, "value": 100000 }] }]
  },
  "warnings": [{ "type": "shortage", "saleId": 9, "productName": "Товар Б", "qty": 1, "message": "..." }]
}
```

- В `byProduct`, `byMarketplace`, `byProductMarketplace` — полный набор метрик, как в `totals` (включая `grossProfit`, `salesCount`). Расход без товара даёт строку `byProduct` с `productId: null`.
- Если `from`/`to` не заданы, `period` содержит границы данных.
- `stock.items` включает товары с нулевым остатком (`qty: 0`, `batches: []`).
- Недостачи в `warnings` учитывают фильтры товара и площадки, но не периода: они искажают остатки за любой период.
- Метрики продаж — по продажам с `sale_date` в периоде. Расходы — по `expense_date` в периоде.
- `stock` — остаток **на дату `to`** (или на сегодня, если `to` не задан) с учётом фильтра `productId`. Фильтр `marketplace` на остаток не действует: склад общий.
- `profit = revenue − cogs − expenses.total`, `grossProfit = revenue − cogs`.

## GET /api/sales?from&to&marketplace&productId

Продажи с полной детализацией расчёта, сортировка по дате.

```json
[{ "id": 1, "date": "2026-12-05", "marketplace": "ozon", "productId": 1, "productName": "Товар А",
   "qty": 2, "unitPrice": 150000, "revenue": 300000, "cogs": 180000,
   "expenses": { "commission": 30000, "logistics": 10000, "advertising": 15000, "other": 0, "total": 55000 },
   "profit": 65000, "margin": 0.2167, "source": "ozon_api", "externalId": "...",
   "allocations": [{ "receiptId": 1, "receiptDate": "2026-12-01", "qty": 1, "unitCost": 80000, "cost": 80000 },
                   { "receiptId": 2, "receiptDate": "2026-12-03", "qty": 1, "unitCost": 100000, "cost": 100000 }],
   "shortageQty": 0,
   "expenseItems": [{ "id": 1, "date": "2026-12-05", "category": "commission", "amount": 30000, "source": "ozon_api" }] }]
```

## GET /api/receipts?from&to&productId

```json
[{ "id": 1, "date": "2026-12-01", "productId": 1, "productName": "Товар А", "qty": 1, "unitCost": 80000,
   "total": 80000, "qtySold": 1, "qtyLeft": 0, "valueLeft": 0, "source": "seed",
   "allocations": [{ "saleId": 1, "saleDate": "2026-12-05", "marketplace": "ozon", "qty": 1, "cost": 80000 }] }]
```

`qtySold` / `qtyLeft` — по всей истории, не зависят от периода.

## GET /api/expenses?from&to&marketplace&productId

```json
[{ "id": 1, "date": "2026-12-05", "marketplace": "ozon", "productId": 1, "productName": "Товар А",
   "saleId": 1, "category": "commission", "amount": 30000, "source": "ozon_api" }]
```

## POST /api/receipts

Тело: `{ "date": "2026-12-08", "productId": 1, "qty": 10, "unitCost": 90000 }` → `201 { "id": 4 }`. FIFO пересчитывается в той же транзакции.

## POST /api/sales

Тело:

```json
{ "date": "2026-12-08", "marketplace": "wb", "productId": 2, "qty": 1, "unitPrice": 120000,
  "expenses": { "commission": 12000, "logistics": 6000, "advertising": 0 } }
```

→ `201 { "id": 4 }`. Расходы создаются строками `expenses` с `sale_id` и датой продажи. Если продажа (или её дата) даёт недостачу по FIFO — `422`, транзакция откатывается.

## DELETE /api/receipts/:id, DELETE /api/sales/:id

→ `204`. Удаление продажи удаляет её расходы. Удаление поступления, после которого возникает недостача, — `422`.

## POST /api/sync

Имитация загрузки из API Ozon и WB: читает `data/mock/*`, прогоняет через адаптеры, делает upsert по `(source, external_id)`, пересчитывает FIFO.

```json
{ "batches": [{ "marketplace": "ozon", "batchId": 3, "received": 4, "inserted": 0, "updated": 0, "unchanged": 4, "unmatched": 0 },
              { "marketplace": "wb", "received": 3, "inserted": 0, "updated": 0, "unchanged": 3, "unmatched": 0 }] }
```

## POST /api/reset

Пересоздаёт БД из `data/seed` и `data/mock` → `200 { "ok": true }`.
