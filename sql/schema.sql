-- Схема БД прототипа управленческой аналитики.
-- Деньги — целые копейки (INTEGER), даты — ISO 'YYYY-MM-DD' (TEXT).
-- Скрипт идемпотентен: применяется при каждом открытии БД.

-- ─── Справочники ────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS products (
  id    INTEGER PRIMARY KEY,
  sku   TEXT NOT NULL UNIQUE,            -- внутренний артикул компании
  name  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS marketplaces (
  code  TEXT PRIMARY KEY,                -- 'ozon' | 'wb'
  name  TEXT NOT NULL
);

-- Идентификатор товара на площадке: Ozon SKU, WB nmID → один product_id.
CREATE TABLE IF NOT EXISTS marketplace_listings (
  id            INTEGER PRIMARY KEY,
  product_id    INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  marketplace   TEXT    NOT NULL REFERENCES marketplaces(code),
  external_sku  TEXT    NOT NULL,
  UNIQUE (marketplace, external_sku)
);
CREATE INDEX IF NOT EXISTS ix_listings_product ON marketplace_listings(product_id);

-- ─── Импорт из API площадок ─────────────────────────────────────────────────

-- Сеанс синхронизации: период, статус, счётчики.
CREATE TABLE IF NOT EXISTS import_batches (
  id           INTEGER PRIMARY KEY,
  marketplace  TEXT    NOT NULL REFERENCES marketplaces(code),
  started_at   TEXT    NOT NULL,
  finished_at  TEXT,
  status       TEXT    NOT NULL CHECK (status IN ('running', 'done', 'failed')),
  period_from  TEXT,
  period_to    TEXT,
  received     INTEGER NOT NULL DEFAULT 0,
  inserted     INTEGER NOT NULL DEFAULT 0,
  updated      INTEGER NOT NULL DEFAULT 0,
  unchanged    INTEGER NOT NULL DEFAULT 0,
  unmatched    INTEGER NOT NULL DEFAULT 0,
  error        TEXT
);

-- Сырой ответ API по одной операции. Изменение ловится по payload_hash.
-- status: normalized — разложено в sales/expenses; unmatched — неизвестный SKU, ждёт маппинга.
CREATE TABLE IF NOT EXISTS raw_marketplace_events (
  id               INTEGER PRIMARY KEY,
  marketplace      TEXT    NOT NULL REFERENCES marketplaces(code),
  kind             TEXT    NOT NULL,     -- 'transaction', 'report_row', 'ad_spend'
  external_id      TEXT    NOT NULL,
  payload_json     TEXT    NOT NULL,
  payload_hash     TEXT    NOT NULL,
  import_batch_id  INTEGER REFERENCES import_batches(id),
  status           TEXT    NOT NULL CHECK (status IN ('normalized', 'unmatched')),
  status_message   TEXT,
  external_sku     TEXT,
  first_seen_at    TEXT    NOT NULL,
  last_seen_at     TEXT    NOT NULL,
  UNIQUE (marketplace, kind, external_id)
);

-- ─── Операции ───────────────────────────────────────────────────────────────

-- Поступление = партия с ценой закупки.
CREATE TABLE IF NOT EXISTS receipts (
  id            INTEGER PRIMARY KEY,
  product_id    INTEGER NOT NULL REFERENCES products(id),
  receipt_date  TEXT    NOT NULL,
  qty           INTEGER NOT NULL CHECK (qty > 0),
  unit_cost     INTEGER NOT NULL CHECK (unit_cost >= 0),
  source        TEXT    NOT NULL,        -- 'seed' | 'manual' | ...
  external_id   TEXT,                    -- NULL для ручного ввода (NULL не конфликтует в UNIQUE)
  created_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (source, external_id)
);
CREATE INDEX IF NOT EXISTS ix_receipts_product_date ON receipts(product_id, receipt_date);

CREATE TABLE IF NOT EXISTS sales (
  id            INTEGER PRIMARY KEY,
  product_id    INTEGER NOT NULL REFERENCES products(id),
  marketplace   TEXT    NOT NULL REFERENCES marketplaces(code),
  sale_date     TEXT    NOT NULL,
  qty           INTEGER NOT NULL CHECK (qty > 0),
  unit_price    INTEGER NOT NULL CHECK (unit_price >= 0), -- для отображения: round(revenue / qty)
  -- Выручка строки в копейках — источник истины для отчётов. Площадка присылает сумму начисления,
  -- которая не обязана делиться на qty нацело, поэтому qty × unit_price её не восстанавливает.
  -- В старой БД без колонки её добавляет migrate() в src/db.ts.
  revenue       INTEGER NOT NULL CHECK (revenue >= 0),
  source        TEXT    NOT NULL,        -- 'ozon_api' | 'wb_api' | 'manual'
  external_id   TEXT,
  raw_event_id  INTEGER REFERENCES raw_marketplace_events(id) ON DELETE SET NULL,
  created_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (source, external_id)
);
CREATE INDEX IF NOT EXISTS ix_sales_date ON sales(sale_date);
CREATE INDEX IF NOT EXISTS ix_sales_product_date ON sales(product_id, sale_date);

-- Возврат по продаже. Товар и площадка — из продажи.
-- refund — сторно выручки (копейки). restock: 1 — годный, вернулся на склад (возвратный слой FIFO);
-- 0 — брак/утиль: на склад не возвращается, себестоимость остаётся убытком.
-- Ограничения Σ qty <= sales.qty и return_date >= sale_date проверяет API ручного ввода;
-- данные площадки принимаются как есть (FIFO лишние единицы просто не находит в стеке продажи).
CREATE TABLE IF NOT EXISTS returns (
  id            INTEGER PRIMARY KEY,
  sale_id       INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  return_date   TEXT    NOT NULL,
  qty           INTEGER NOT NULL CHECK (qty > 0),
  refund        INTEGER NOT NULL CHECK (refund >= 0),
  restock       INTEGER NOT NULL CHECK (restock IN (0, 1)),
  source        TEXT    NOT NULL,        -- 'ozon_api' | 'wb_api' | 'manual'
  external_id   TEXT,
  raw_event_id  INTEGER REFERENCES raw_marketplace_events(id) ON DELETE SET NULL,
  created_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (source, external_id)
);
CREATE INDEX IF NOT EXISTS ix_returns_sale ON returns(sale_id);
CREATE INDEX IF NOT EXISTS ix_returns_date ON returns(return_date);

-- Расход. Привязан к продаже (sale_id) или только к товару/площадке.
-- product_id и marketplace хранятся всегда, когда известны: по ним считаются расходы без продажи.
-- amount без CHECK >= 0: площадки присылают корректировки с обратным знаком. Ручной ввод валидирует API.
CREATE TABLE IF NOT EXISTS expenses (
  id            INTEGER PRIMARY KEY,
  expense_date  TEXT    NOT NULL,
  category      TEXT    NOT NULL CHECK (category IN ('commission', 'logistics', 'advertising', 'other')),
  amount        INTEGER NOT NULL,
  marketplace   TEXT    REFERENCES marketplaces(code),
  product_id    INTEGER REFERENCES products(id),
  sale_id       INTEGER REFERENCES sales(id) ON DELETE CASCADE,
  -- Расход возврата (обратная логистика и т. п.): sale_id = продажа, expense_date = дата возврата.
  return_id     INTEGER REFERENCES returns(id) ON DELETE CASCADE,
  source        TEXT    NOT NULL,
  external_id   TEXT,
  raw_event_id  INTEGER REFERENCES raw_marketplace_events(id) ON DELETE SET NULL,
  created_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (source, external_id)
);
CREATE INDEX IF NOT EXISTS ix_expenses_date ON expenses(expense_date);
CREATE INDEX IF NOT EXISTS ix_expenses_sale ON expenses(sale_id);
CREATE INDEX IF NOT EXISTS ix_expenses_return ON expenses(return_id);

-- ─── Результат FIFO (материализован, полностью выводится из receipts + sales + returns) ─

-- Какая партия и сколько штук списана в продажу. unit_cost — копия цены партии на момент расчёта.
-- return_id не NULL — единицы взяты из возвратного слоя этого возврата; receipt_id — их исходная партия.
CREATE TABLE IF NOT EXISTS fifo_allocations (
  id          INTEGER PRIMARY KEY,
  sale_id     INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  receipt_id  INTEGER NOT NULL REFERENCES receipts(id) ON DELETE CASCADE,
  qty         INTEGER NOT NULL CHECK (qty > 0),
  unit_cost   INTEGER NOT NULL,
  return_id   INTEGER REFERENCES returns(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS ix_alloc_sale ON fifo_allocations(sale_id);
CREATE INDEX IF NOT EXISTS ix_alloc_receipt ON fifo_allocations(receipt_id);
CREATE INDEX IF NOT EXISTS ix_alloc_return ON fifo_allocations(return_id);

-- Возвратный слой: годные единицы возврата, вернувшиеся на склад, по исходным партиям.
-- Одна строка на (возврат, исходная партия); unit_cost — себестоимость исходной партии.
CREATE TABLE IF NOT EXISTS fifo_return_layers (
  id          INTEGER PRIMARY KEY,
  return_id   INTEGER NOT NULL REFERENCES returns(id) ON DELETE CASCADE,
  receipt_id  INTEGER NOT NULL REFERENCES receipts(id) ON DELETE CASCADE,
  qty         INTEGER NOT NULL CHECK (qty > 0),
  unit_cost   INTEGER NOT NULL,
  UNIQUE (return_id, receipt_id)
);

-- Недостача: сколько штук продажи не покрыто партиями с receipt_date <= sale_date.
CREATE TABLE IF NOT EXISTS fifo_shortages (
  sale_id  INTEGER PRIMARY KEY REFERENCES sales(id) ON DELETE CASCADE,
  qty      INTEGER NOT NULL CHECK (qty > 0)
);
