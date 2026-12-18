# Задание 1. Архитектура и структура данных

## 1. Схема архитектуры

```mermaid
flowchart LR
  subgraph EXT[Внешние источники]
    OZ[Ozon Seller API]
    WB[Wildberries API]
    MAN[Ручной ввод / 1С / Excel]
  end

  subgraph ING[Слой интеграций]
    AOZ[Ozon adapter]
    AWB[WB adapter]
    RAW[(raw_marketplace_events<br/>сырой JSON + hash)]
    NORM[Нормализация →<br/>единые операции]
  end

  subgraph CORE[Ядро учёта — единые данные]
    REF[(Справочники:<br/>products, marketplaces,<br/>marketplace_listings)]
    OPS[(Операции:<br/>receipts, sales,<br/>returns, expenses)]
    FIFO[FIFO-движок<br/>пересчёт от даты изменения]
    ALLOC[(fifo_allocations<br/>sale ↔ партия)]
  end

  subgraph APP[Приложения / модули]
    REP[Отчёты P&L, остатки<br/>SQL-витрины]
    API[HTTP API]
    UI[Веб-дашборд]
    NEXT[Будущие модули:<br/>закупки, склад, ИИ-агенты]
  end

  OZ --> AOZ --> RAW
  WB --> AWB --> RAW
  RAW --> NORM --> OPS
  MAN --> API --> OPS
  REF --- OPS
  OPS --> FIFO --> ALLOC
  OPS --> REP
  ALLOC --> REP
  REP --> API --> UI
  OPS -. события .-> NEXT
  API --> NEXT
```

Принцип: **все модули пишут и читают один набор операций**. Отчёт ничего не хранит сам — это вычисление над операциями и результатом FIFO.

## 2. Сущности и связи

| Сущность | Смысл | Ключевые связи |
|---|---|---|
| `products` | Товар компании (внутренний SKU) | 1 → N listings, receipts, sales |
| `marketplaces` | Площадка: `ozon`, `wb` | 1 → N listings, sales, expenses |
| `marketplace_listings` | Идентификатор товара на площадке (Ozon SKU, WB nmID) | product × marketplace; уникален `(marketplace, external_sku)` |
| `receipts` | Поступление = партия с ценой закупки | 1 → N fifo_allocations |
| `sales` | Продажа на площадке | 1 → N fifo_allocations, 1 → N expenses |
| `returns` | Возврат по продаже (целевая схема) | N → 1 sales |
| `expenses` | Расход: комиссия, логистика, реклама, прочее | → sale (если привязан), → product, → marketplace |
| `fifo_allocations` | Какая партия и сколько штук списана в продажу | sale × receipt; хранит `unit_cost` |
| `fifo_shortages` | Непокрытое остатком количество по продаже (ошибка данных) | 1 → 1 sales |
| `import_batches` | Сеанс загрузки из API: период, счётчики, статус | 1 → N raw events |
| `raw_marketplace_events` | Сырой ответ API по операции | уникален `(marketplace, kind, external_id)` |

```mermaid
erDiagram
  products ||--o{ marketplace_listings : "имеет ID на площадках"
  marketplaces ||--o{ marketplace_listings : ""
  products ||--o{ receipts : "закупается партиями"
  products ||--o{ sales : "продаётся"
  marketplaces ||--o{ sales : "площадка"
  sales ||--o{ expenses : "комиссия, логистика, реклама"
  marketplaces ||--o{ expenses : ""
  products ||--o{ expenses : ""
  sales ||--o{ fifo_allocations : "себестоимость"
  receipts ||--o{ fifo_allocations : "списание партии"
  sales ||--o{ returns : "возвраты"
  import_batches ||--o{ raw_marketplace_events : ""
```

Связь «поступление → товар → продажа → финансы»:

```
receipts (партия: 3 шт × 1000 ₽)
   └─ fifo_allocations (2 шт списаны в sale #1 по 1000 ₽)
          └─ sales #1 (выручка 3000 ₽)
                 └─ expenses (комиссия 300, логистика 100, реклама 150)
Прибыль продажи = выручка − Σ allocations.cost − Σ expenses
```

## 3. Структура БД

Полный DDL прототипа — [`sql/schema.sql`](sql/schema.sql). Основные решения:

- **Деньги — целые копейки** (`INTEGER`). Нет ошибок округления float.
- **Даты — ISO `YYYY-MM-DD`** (`TEXT`). Сортировка и фильтр по периоду работают строковым сравнением и индексом.
- **Идемпотентность импорта:** у каждой операции `source` + `external_id` с `UNIQUE`. Повторная загрузка делает upsert, а не дубль.
- **FIFO материализуется** в `fifo_allocations`. Отчёт берёт себестоимость из этой таблицы, а детализация показывает, из каких партий она сложилась.

Целевые таблицы, которых нет в прототипе: `returns`, `warehouses`, `stock_movements` (перемещения между складами и FBO/FBS), `exchange_rates`, `audit_log`.

## 4. FIFO и изменения задним числом

1. Партии товара сортируются по `(receipt_date, id)`, продажи — по `(sale_date, id)`.
2. Продажа списывает только партии с `receipt_date <= sale_date`. Если остатка не хватает, движок пишет **недостачу** (warning), а не берёт будущую партию.
3. Любая запись операции (ручной ввод, импорт, удаление) запускает пересчёт FIFO **в той же транзакции**. Отчёт не может увидеть операции без себестоимости.
4. В прототипе пересчёт полный. В рабочей системе — по товару, от самой ранней изменённой даты: удаляются allocations продаж этого товара с `sale_date >= D`, остатки партий на дату `D` восстанавливаются, хвост пересчитывается.
5. Закрытый период (месяц сдан в отчётность) фиксируется: изменения задним числом в закрытом периоде не переписывают отчёт, а попадают корректировкой в текущий период.

## 5. Интеграция с Ozon и Wildberries

```mermaid
sequenceDiagram
  participant S as Scheduler
  participant A as Adapter (Ozon/WB)
  participant M as API площадки
  participant R as raw_marketplace_events
  participant N as Нормализация
  participant C as Ядро (operations + FIFO)
  S->>A: sync(period = последние N дней)
  A->>M: запросы с пагинацией, retry, rate limit
  M-->>A: операции
  A->>R: upsert по external_id, payload_hash
  R->>N: только новые и изменённые (hash ≠)
  N->>C: upsert sales / expenses / returns
  C->>C: пересчёт FIFO от min(изменённая дата)
  A->>S: import_batch: получено / новых / изменено / без изменений
```

- **Adapter на площадку** реализует общий интерфейс из двух шагов: `fetch(period) → RawEvent[]` и `normalize(events) → NormalizedEvent[]` (`src/integrations/`). Нормализация видит всю выгрузку и связывает рекламу и логистику с продажей: Ozon — по `posting_number`, WB — по `srid`. Различия API (Ozon: финансовые транзакции и отправления; WB: отчёт реализации `reportDetailByPeriod`, отдельный API рекламы) скрыты внутри адаптера.
- **Маппинг товаров** — через `marketplace_listings`: Ozon SKU и WB nmID ведут на один `product_id`. Неизвестный ID не теряется: операция попадает в очередь «нераспознанные» с warning.
- **Скользящее окно:** каждая синхронизация перечитывает последние 30–60 дней, потому что площадки меняют данные задним числом. Изменение ловится по `payload_hash`.
- **Сырые данные хранятся.** Ошибку нормализации можно исправить и перепрогнать без повторного запроса к API.
- В прототипе API площадок имитируют JSON-файлы `data/mock/*`. Кнопка «Синхронизировать» прогоняет их через адаптеры; повторный запуск дубли не создаёт.

## 6. Как подключать новые модули

- **Новый источник** (1С, Яндекс Маркет, склад) — новый адаптер к тому же формату нормализованных операций. Ядро не меняется.
- **Новый вид операции** (перемещение, списание брака, возврат) — новая таблица операций со ссылкой на `products` и правило в FIFO-движке.
- **Новый отчёт** — новый SQL-запрос или view поверх тех же таблиц, без своей копии данных.
- **Новый модуль** (закупки, ИИ-агент, алерты) читает данные через HTTP API и подписывается на доменные события (`sale.upserted`, `fifo.recalculated`). В прототипе событий нет; в рабочей системе — таблица outbox, затем очередь.
- **ИИ-агенты** получают доступ к данным через те же API или read-only SQL-витрины, а не напрямую к таблицам. Так права и аудит остаются в одном месте.

## 7. Обоснование стека прототипа

| Решение | Почему |
|---|---|
| Node.js 24 + TypeScript без сборки | Node 24 запускает `.ts` напрямую. Один язык на бэкенде, фронтенде и в тестах |
| SQLite (`node:sqlite`, встроен в Node) | Разрешён заданием, ноль установки. Схема переносится на PostgreSQL без изменений модели |
| Без npm-зависимостей | Запуск одной командой, нет проблем со сборкой нативных модулей на Windows |
| `node:test` | Встроенный тест-раннер |
| Ванильный JS + CSS на фронтенде | Один экран, сборка не нужна |

Для рабочей системы: PostgreSQL (партиционирование по дате, materialized views), очередь задач для синхронизаций (BullMQ / Temporal), отдельный read-слой для отчётов.
