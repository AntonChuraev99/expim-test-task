// Общее состояние страницы и реестр действий (заполняется в app.js — так модули секций не импортируют друг друга по кругу).
import { DEFAULT_PRESET, PRESETS, isIsoDate, presetRange, todayIso } from './period.js';
import { mpLabel, periodTitle } from '../format.js';

export const state = {
  meta: null,
  dash: null,
  sales: null,
  receipts: null,
  returns: null,
  error: null,
  loading: false,
  /** preset: ключ пресета или 'custom' (тогда from/to заданы явно). */
  filters: { preset: DEFAULT_PRESET, from: null, to: null, marketplace: null, productId: null },
  /** Вкладка разбивки итога: products | marketplaces | expenses. */
  breakdown: 'products',
  /** Вкладка операций: sales | receipts | returns. */
  tab: 'sales',
  opsLimit: 20,
  products: { sort: 'profit', dir: 'desc', expanded: new Set(), showAll: false, query: '', lossOnly: false },
};

/** Действия, которые вызывают секции, детализация и формы. Реализации — в app.js. */
export const actions = {
  openDetail: () => {},
  openForm: () => {},
  reload: async () => {},
  afterMutation: async () => {},
  setFilters: () => {},
  deleteOperation: () => {},
  sync: () => {},
};

export const EXPENSE_KEYS = ['commission', 'logistics', 'advertising', 'other'];
export const EXPENSE_NAMES = { commission: 'Комиссия', logistics: 'Логистика', advertising: 'Реклама', other: 'Прочее' };
export const NO_PRODUCT = 'none';

// ─── Фильтры ↔ URL ─────────────────────────────────────────────────────────

export function readFiltersFromUrl() {
  const q = new URLSearchParams(location.search);
  const f = { preset: DEFAULT_PRESET, from: null, to: null, marketplace: null, productId: null };
  const from = q.get('from');
  const to = q.get('to');
  const period = q.get('period');
  if (isIsoDate(from) && isIsoDate(to) && from <= to) {
    Object.assign(f, { preset: 'custom', from, to });
  } else if (PRESETS.some((p) => p.key === period)) {
    f.preset = period;
  }
  const mp = q.get('mp');
  if (mp === 'ozon' || mp === 'wb') f.marketplace = mp;
  const product = q.get('product');
  if (product && /^\d+$/.test(product)) f.productId = Number(product);
  state.filters = f;
}

export function filtersToUrl(f) {
  const q = new URLSearchParams();
  if (f.preset === 'custom') {
    q.set('from', f.from);
    q.set('to', f.to);
  } else if (f.preset !== DEFAULT_PRESET) {
    q.set('period', f.preset);
  }
  if (f.marketplace) q.set('mp', f.marketplace);
  if (f.productId) q.set('product', String(f.productId));
  const s = q.toString();
  return `${location.pathname}${s ? `?${s}` : ''}`;
}

/** Фильтр в параметры API. «Всё время» — без дат: сервер возьмёт границы данных. */
export function filterParams(f = state.filters) {
  const range = f.preset === 'custom' ? { from: f.from, to: f.to } : presetRange(f.preset, todayIso());
  return { from: range.from, to: range.to, marketplace: f.marketplace, productId: f.productId };
}

// ─── Справочники ───────────────────────────────────────────────────────────

export function product(id) {
  return state.meta?.products.find((p) => p.id === id) ?? null;
}

export function productName(id, fallback) {
  if (id === null || id === NO_PRODUCT) return 'Без товара';
  return product(id)?.name ?? fallback ?? `Товар #${id}`;
}

export function marketplaces() {
  return state.meta?.marketplaces ?? [{ code: 'ozon', name: 'Ozon' }, { code: 'wb', name: 'Wildberries' }];
}

// ─── Срезы для детализации ─────────────────────────────────────────────────

/** Срез = текущий фильтр + уточнения (товар, площадка). */
export function makeSlice(extra = {}) {
  const p = state.dash?.period ?? {};
  const base = filterParams();
  return {
    from: p.from ?? base.from,
    to: p.to ?? base.to,
    marketplace: base.marketplace,
    productId: base.productId,
    ...extra,
  };
}

/** Параметры запроса для среза (товар «без товара» фильтруется на клиенте). */
export function sliceParams(slice) {
  return {
    from: slice.from,
    to: slice.to,
    marketplace: slice.marketplace,
    productId: slice.productId === NO_PRODUCT ? null : slice.productId,
  };
}

const ZERO = {
  revenue: 0, cogs: 0, grossProfit: 0, profit: 0, margin: null, unitsSold: 0, salesCount: 0,
  grossRevenue: 0, refunds: 0, cogsReturned: 0, returnedUnits: 0, returnsCount: 0,
  expenses: { commission: 0, logistics: 0, advertising: 0, other: 0, total: 0 },
};

/** Были ли возвраты в метриках среза (totals, byProduct, …). */
export function hasReturns(m) {
  return (m?.refunds ?? 0) !== 0 || (m?.returnsCount ?? 0) > 0;
}

/** Метрики среза из уже загруженного дашборда. */
export function metricsFor(slice) {
  const d = state.dash;
  if (!d) return ZERO;
  const g = filterParams();
  const pid = slice.productId === NO_PRODUCT ? null : slice.productId;
  const extraP = slice.productId != null && g.productId == null;
  const extraM = slice.marketplace != null && g.marketplace == null;
  let found;
  if (extraP && extraM) found = d.byProductMarketplace.find((r) => r.productId === pid && r.marketplace === slice.marketplace);
  else if (extraP) found = d.byProduct.find((r) => r.productId === pid);
  else if (extraM) found = d.byMarketplace.find((r) => r.marketplace === slice.marketplace);
  else found = d.totals;
  return found ?? ZERO;
}

/** «1–31 дек · Ozon и WB · все товары» */
export function sliceContext(slice) {
  const period = slice.from && slice.to ? periodTitle(slice.from, slice.to, { short: true }) : 'всё время';
  const mp = slice.marketplace ? mpLabel(slice.marketplace) : 'Ozon и WB';
  const prod = slice.productId == null ? 'все товары' : productName(slice.productId);
  return `${period} · ${mp} · ${prod}`;
}
