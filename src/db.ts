// Открытие БД, применение схемы и транзакции.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export type Db = DatabaseSync;

export const PROJECT_ROOT = join(import.meta.dirname, '..');
export const DEFAULT_DB_PATH = join(PROJECT_ROOT, 'data', 'app.db');

const SCHEMA_SQL = readFileSync(join(PROJECT_ROOT, 'sql', 'schema.sql'), 'utf8');

/** Открывает БД по пути (или ':memory:') и применяет схему. Схема идемпотентна. */
export function openDatabase(path: string = DEFAULT_DB_PATH): Db {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA journal_mode = WAL;');
  // Сначала миграция существующих таблиц, затем schema.sql: он создаёт недостающие таблицы
  // и индексы, в том числе индексы по колонкам, которые только что добавила миграция.
  migrate(db);
  db.exec(SCHEMA_SQL);
  return db;
}

const tableExists = (db: Db, table: string): boolean =>
  db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(table) !== undefined;

const hasColumn = (db: Db, table: string, column: string): boolean =>
  (db.prepare('SELECT name FROM pragma_table_info(?)').all(table) as { name: string }[]).some((c) => c.name === column);

/** Таблица есть (БД создана старой версией), а колонки в ней нет. На новой БД — false. */
const lacksColumn = (db: Db, table: string, column: string): boolean => tableExists(db, table) && !hasColumn(db, table, column);

/**
 * Доводит БД, созданную старой версией schema.sql, до текущей. schema.sql пишет
 * CREATE TABLE IF NOT EXISTS и существующие таблицы не меняет, поэтому новые колонки добавляются здесь.
 * Каждый шаг проверяет фактическое состояние схемы — повторный запуск ничего не делает.
 * Новые таблицы (returns, fifo_return_layers) создаёт schema.sql, миграция их не трогает.
 */
function migrate(db: Db): void {
  const steps: (() => void)[] = [];

  if (lacksColumn(db, 'sales', 'revenue')) {
    steps.push(() => {
      // NOT NULL в ADD COLUMN требует DEFAULT; новые строки всегда пишут revenue явно.
      db.exec('ALTER TABLE sales ADD COLUMN revenue INTEGER NOT NULL DEFAULT 0 CHECK (revenue >= 0)');
      // Для ручных продаж это точное значение: выручка ручной продажи и есть qty × unit_price.
      db.exec('UPDATE sales SET revenue = qty * unit_price');
      // Для продаж из API точная сумма начисления есть только в сыром payload. Сбрасываем хэш их событий:
      // следующий sync увидит их изменёнными и перезапишет revenue из payload через адаптер.
      db.exec(`UPDATE raw_marketplace_events SET payload_hash = ''
               WHERE id IN (SELECT raw_event_id FROM sales WHERE raw_event_id IS NOT NULL)`);
    });
  }
  // Возвраты. ADD COLUMN с REFERENCES допустим при DEFAULT NULL; таблицу returns создаст schema.sql следом —
  // SQLite проверяет внешний ключ только при записи непустого значения.
  if (lacksColumn(db, 'expenses', 'return_id')) {
    steps.push(() => db.exec('ALTER TABLE expenses ADD COLUMN return_id INTEGER REFERENCES returns(id) ON DELETE CASCADE'));
  }
  if (lacksColumn(db, 'fifo_allocations', 'return_id')) {
    // fifo_allocations целиком выводится из операций и перезаписывается при следующей записи;
    // старые строки получают NULL — они и были списаниями из партий.
    steps.push(() => db.exec('ALTER TABLE fifo_allocations ADD COLUMN return_id INTEGER REFERENCES returns(id) ON DELETE CASCADE'));
  }

  if (steps.length > 0) transaction(db, () => steps.forEach((step) => step()));
}

/**
 * Выполняет fn в транзакции: COMMIT при успехе, ROLLBACK при любом исключении.
 * fn должна быть синхронной: DatabaseSync синхронный, и пока fn выполняется,
 * никакой другой запрос не вклинится в транзакцию. Вложенные вызовы не поддерживаются.
 */
export function transaction<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
