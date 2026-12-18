// Валидация входа API. Сообщения — по-русски, для показа пользователю.
import { badRequest } from './errors.ts';

export const MARKETPLACES = ['ozon', 'wb'] as const;
export type Marketplace = (typeof MARKETPLACES)[number];

export const EXPENSE_CATEGORIES = ['commission', 'logistics', 'advertising', 'other'] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

export type Filters = {
  from: string | null;
  to: string | null;
  marketplace: Marketplace | null;
  productId: number | null;
};

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** true, если строка — реальная календарная дата YYYY-MM-DD (2026-02-30 — нет). */
export function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const m = ISO_DATE.exec(value);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

export function requireDate(value: unknown, field: string): string {
  if (!isIsoDate(value)) throw badRequest(`Поле «${field}»: нужна реальная дата в формате ГГГГ-ММ-ДД`);
  return value;
}

export function requirePositiveInt(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw badRequest(`Поле «${field}»: нужно целое число больше 0`);
  }
  return value;
}

/** Деньги в копейках: целое ≥ 0. */
export function requireMoney(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw badRequest(`Поле «${field}»: нужна сумма в копейках — целое число не меньше 0`);
  }
  return value;
}

export function requireMarketplace(value: unknown, field = 'marketplace'): Marketplace {
  if (typeof value !== 'string' || !(MARKETPLACES as readonly string[]).includes(value)) {
    throw badRequest(`Поле «${field}»: допустимы значения ${MARKETPLACES.join(', ')}`);
  }
  return value as Marketplace;
}

export function requireObject(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw badRequest(`${what}: ожидается JSON-объект`);
  }
  return value as Record<string, unknown>;
}

/** Фильтры отчётов из query-строки. Пустой параметр = не задан. */
export function parseFilters(query: URLSearchParams): Filters {
  const get = (name: string): string | null => {
    const v = query.get(name);
    return v === null || v === '' ? null : v;
  };
  const from = get('from');
  const to = get('to');
  const marketplace = get('marketplace');
  const productId = get('productId');

  const filters: Filters = {
    from: from === null ? null : requireDate(from, 'from'),
    to: to === null ? null : requireDate(to, 'to'),
    marketplace: marketplace === null ? null : requireMarketplace(marketplace),
    productId: null,
  };
  if (productId !== null) {
    if (!/^\d+$/.test(productId)) throw badRequest('Параметр «productId»: нужно целое число больше 0');
    filters.productId = requirePositiveInt(Number(productId), 'productId');
  }
  if (filters.from && filters.to && filters.from > filters.to) {
    throw badRequest('Начало периода («from») позже конца («to»)');
  }
  return filters;
}
