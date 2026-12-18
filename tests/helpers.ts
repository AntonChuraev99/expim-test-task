// Общие хелперы тестов: БД в памяти, засеянная из data/seed и data/mock.
import { openDatabase } from '../src/db.ts';
import type { Db } from '../src/db.ts';
import { resetDatabase } from '../src/services/seed.ts';
import type { SeedOptions } from '../src/services/seed.ts';
import type { Filters } from '../src/validation.ts';

export async function seededDb(opts: SeedOptions = {}): Promise<Db> {
  const db = openDatabase(':memory:');
  await resetDatabase(db, opts);
  return db;
}

export const NO_FILTERS: Filters = { from: null, to: null, marketplace: null, productId: null };

export const filters = (f: Partial<Filters>): Filters => ({ ...NO_FILTERS, ...f });

export const count = (db: Db, table: string): number =>
  (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
