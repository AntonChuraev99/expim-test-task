# HTTP API прототипа

Базовый адрес: `http://localhost:3000`. Формат — JSON. **Все суммы — целые копейки** (`150000` = 1 500 ₽). Даты — `YYYY-MM-DD`. Маржа — доля (`0.2333`), `null`, если нетто-выручка ≤ 0.

Общие query-параметры фильтра (все необязательные):

| Параметр | Смысл |
|---|---|
| `from`, `to` | Период по дате операции, включительно |
| `marketplace` | `ozon` \| `wb` |
| `productId` | id товара |

Ошибки: `400 {error}` — невалидный ввод; `404` — нет записи; `405` — неверный метод; `409 {error}` — удаление операции, загруженной не ручным вводом, или ручной возврат по продаже площадки; `413` — тело больше 1 МБ; `422 {error, shortages}` — операция создаёт недостачу по FIFO; `500 {error}` — непредвиденная ошибка.

Элемент `shortages` и предупреждение `shortage`: `{type, saleId, saleDate, marketplace, productId, productName, qty, message}`. Предупреждение `unmatched` (нераспознанное событие площадки): `{type, marketplace, externalId, externalSku, reason, message}`. `reason` — причина: `"unknown_sku"` — SKU площадки не привязан к товару (`externalSku` пуст или его нет в `marketplace_listings` этой площадки); `"orphan_return"` — SKU известен, но для возврата в выгрузке нет исходной продажи. `message` — текст для человека, разбирать его не нужно.

## GET /api/meta

```json
{
  "products": [{ "id": 1, "sku": "A-001", "name": "Товар А",
                 "listings": [{ "marketplace": "ozon", "externalSku": "1001001" }] }],
  "marketplaces": [{ "code": "ozon", "name": "Ozon" }, { "code": "wb", "name": "Wildberries" }],
  "dataRange": { "min": "2026-12-01", "max": "2026-12-07" }
}
```

`dataRange` — min/max дат поступлений, продаж, возвратов и расходов.

## GET /api/dashboard?from&to&marketplace&productId

```json
{
  "period": { "from": "2026-12-01", "to": "2026-12-31" },
  "totals": {
    "revenue": 690000, "grossRevenue": 690000, "refunds": 0,
    "cogs": 400000, "cogsReturned": 0, "grossProfit": 290000,
    "expenses": { "commission": 69000, "logistics": 27000, "advertising": 33000, "other": 0, "total": 129000 },
    "profit": 161000, "margin": 0.2333, "unitsSold": 5, "salesCount": 3, "returnedUnits": 0, "returnsCount": 0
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
                "batches": [{ "receiptId": 2, "receiptDate": "2026-12-03", "returnId": null, "returnDate": null,
                              "unitCost": 100000, "qtyLeft": 1, "value": 100000 }] }]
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
- **Возвраты** (по `return_date` в периоде; товар и площадка — из продажи):
  - `grossRevenue` — Σ выручки продаж периода; `refunds` — Σ сторно выручки возвратов периода; **`revenue = grossRevenue − refunds`** (нетто);
  - `cogsReturned` — себестоимость годных возвратов периода (вернулась на склад); **`cogs` — себестоимость проданного − `cogsReturned`** (нетто). Брак себестоимость не сторнирует;
  - `unitsSold` — проданные штуки (брутто), `returnedUnits` — возвращённые штуки, `returnsCount` — число возвратов;
  - расходы возврата (обратная логистика и т. п.) входят в `expenses` по своей категории и дате возврата;
  - в периоде, где есть только возврат, `revenue` и `cogs` могут быть отрицательными; `margin` тогда `null` (как и при `revenue = 0`).
  Поля есть в `totals`, `byProduct`, `byMarketplace`, `byProductMarketplace`.
- В `stock.items[].batches` слой — партия (`returnId: null`, `returnDate: null`) или возвратный слой: `returnId`, `returnDate` — возврат, `receiptId`, `receiptDate`, `unitCost` — исходная партия.

## GET /api/sales?from&to&marketplace&productId

Продажи с полной детализацией расчёта, сортировка по дате.

```json
[{ "id": 1, "date": "2026-12-05", "marketplace": "ozon", "productId": 1, "productName": "Товар А",
   "qty": 2, "unitPrice": 150000, "revenue": 300000, "cogs": 180000,
   "expenses": { "commission": 30000, "logistics": 10000, "advertising": 15000, "other": 0, "total": 55000 },
   "profit": 65000, "margin": 0.2167, "source": "ozon_api", "externalId": "...",
   "allocations": [{ "receiptId": 1, "receiptDate": "2026-12-01", "returnId": null, "qty": 1, "unitCost": 80000, "cost": 80000 },
                   { "receiptId": 2, "receiptDate": "2026-12-03", "returnId": null, "qty": 1, "unitCost": 100000, "cost": 100000 }],
   "shortageQty": 0,
   "expenseItems": [{ "id": 1, "date": "2026-12-05", "category": "commission", "amount": 30000, "source": "ozon_api", "returnId": null }],
   "returns": [{ "id": 1, "date": "2026-12-09", "qty": 1, "refund": 150000, "restock": true, "cogsReturned": 100000 }],
   "returnedQty": 1, "refunds": 150000, "cogsReturned": 100000 }]
```

- `revenue` и `cogs` — валовые, самой продажи. Возвраты продажи — все, независимо от периода (строка показывает полную судьбу продажи): `refunds`, `cogsReturned`, `returnedQty`.
- `profit = revenue − refunds − (cogs − cogsReturned) − expenses.total`, `margin = profit / (revenue − refunds)`. `expenses` и `expenseItems` включают расходы возвратов продажи (`returnId` не `null`).
- `allocations[].returnId` не `null` — единицы взяты из возвратного слоя этого возврата; `receiptId`/`receiptDate`/`unitCost` — их исходная партия.

## GET /api/receipts?from&to&productId

```json
[{ "id": 1, "date": "2026-12-01", "productId": 1, "productName": "Товар А", "qty": 1, "unitCost": 80000,
   "total": 80000, "qtySold": 1, "qtyLeft": 0, "valueLeft": 0, "source": "seed",
   "allocations": [{ "saleId": 1, "saleDate": "2026-12-05", "marketplace": "ozon", "qty": 1, "cost": 80000 }] }]
```

`qtySold` / `qtyLeft` — по всей истории, не зависят от периода. Считаются по самой партии: единица, проданная, возвращённая годной и проданная снова, второй раз списывается из возвратного слоя (`stock`, `/api/returns`) и в `allocations` партии не попадает.

## GET /api/returns?from&to&marketplace&productId

Возвраты с `return_date` в периоде; фильтры товара и площадки — по продаже. Сортировка по дате.

```json
[{ "id": 1, "date": "2026-12-09", "saleId": 1, "saleDate": "2026-12-05", "marketplace": "ozon",
   "productId": 1, "productName": "Товар А", "qty": 1, "refund": 150000, "restock": true, "cogsReturned": 100000,
   "layers": [{ "receiptId": 2, "receiptDate": "2026-12-03", "qty": 1, "unitCost": 100000 }],
   "expenseItems": [{ "id": 12, "date": "2026-12-09", "category": "logistics", "amount": 8000, "source": "ozon_api" }],
   "expenses": { "commission": 0, "logistics": 8000, "advertising": 0, "other": 0, "total": 8000 },
   "source": "ozon_api", "externalId": "30000000101" }]
```

- `restock: true` — годный, вернулся на склад; `layers` — из каких исходных партий и по какой себестоимости (`cogsReturned = Σ qty × unitCost`). У брака (`restock: false`) `layers: []`, `cogsReturned: 0`.
- Возвратная единица уходит со склада по FIFO: слой стоит в общей очереди по дате возврата.

## POST /api/returns

Тело:

```json
{ "saleId": 4, "date": "2026-12-09", "qty": 1, "refund": 120000, "restock": true,
  "expenses": { "logistics": 8000, "other": 0 } }
```

→ `201 { "id": 3 }`. FIFO пересчитывается в той же транзакции.

- `refund` необязателен. По умолчанию — доля выручки продажи `round(revenue × qty / sales.qty)`; для возврата, который закрывает продажу целиком, — точный остаток `revenue − Σ прежних refund`, чтобы при полном возврате Σ refund = revenue.
- `restock` необязателен, по умолчанию `true`. `false` — брак: на склад не возвращается, себестоимость не сторнируется.
- `expenses` — только `logistics` и `other`; создаются строками расходов с `saleId`, `returnId` и датой возврата.
- `400` — дата раньше продажи; Σ возвращённых штук превышает проданные; `refund` больше невозвращённой выручки; неверные типы полей.
- `404` — продажа не найдена.
- `409` — продажа загружена из API площадки: возврат по ней придёт из источника при синхронизации, ручной задвоил бы его. Ручной возврат — только по ручной продаже.

## DELETE /api/returns/:id

→ `204`. Удаляет возврат и его расходы. `404` — нет возврата; `409` — возврат загружен из API площадки; `422 {error, shortages}` — вернувшиеся единицы уже проданы снова, без них возникает недостача.

## GET /api/expenses?from&to&marketplace&productId

```json
[{ "id": 1, "date": "2026-12-05", "marketplace": "ozon", "productId": 1, "productName": "Товар А",
   "saleId": 1, "returnId": null, "category": "commission", "amount": 30000, "source": "ozon_api" }]
```

`returnId` не `null` — расход возврата (дата — дата возврата). Возврат комиссии площадкой приходит отрицательной суммой.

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

→ `204`. Удаление продажи удаляет её расходы и возвраты. Удаление поступления, после которого возникает недостача, — `422`.

Удалить можно только операцию ручного ввода (`source = "manual"`). Операция из `ozon_api`, `wb_api` или `seed` → `409 { "error": "Операция (продажа #1) загружена из API Ozon — удалить её можно только в источнике" }`: следующая синхронизация не восстановит удалённую операцию, и учёт навсегда разойдётся с площадкой. Битый id в пути (например, `%E0`) → `400`.

## POST /api/sync?scenario

Имитация загрузки из API Ozon и WB: читает `data/mock/*`, прогоняет через адаптеры, делает upsert по `(source, external_id)`, пересчитывает FIFO.

`?scenario=returns` догружает поверх основных моков демо-возвраты из `data/mock/scenarios/returns/` (идемпотентно): 1 шт Товара А с продажи Ozon 05.12 вернулась 09.12 годной (refund 1 500 ₽, обратная логистика 80 ₽); 1 шт Товара Б с продажи Ozon 07.12 — 10.12 браком (refund 1 200 ₽). После него: выручка 4 200 ₽ (6 900 − 2 700), себестоимость 3 000 ₽ (4 000 − 1 000), расходы 1 370 ₽, прибыль −170 ₽, остаток 3 800 ₽. Без параметра возвратов нет, эталон задания не меняется. Загруженные возвраты обычный sync не удаляет — убрать их можно через `POST /api/reset`. Неизвестный сценарий → `400`.

Возврат, для которого в выгрузке не нашлась исходная продажа, не валит импорт: событие получает статус `unmatched` и показывается в `warnings` дашборда с `reason: "orphan_return"`.

```json
{ "batches": [{ "marketplace": "ozon", "batchId": 3, "received": 4, "inserted": 0, "updated": 0, "unchanged": 4, "unmatched": 0 },
              { "marketplace": "wb", "received": 3, "inserted": 0, "updated": 0, "unchanged": 3, "unmatched": 0 }] }
```

## POST /api/reset

Пересоздаёт БД из `data/seed` и `data/mock` → `200 { "ok": true }`.
