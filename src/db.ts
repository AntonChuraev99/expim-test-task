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
  db.exec(SCHEMA_SQL);
  return db;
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
