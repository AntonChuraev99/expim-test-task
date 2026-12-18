// Точка входа: шапка и фильтры (состояние в query-строке), загрузка данных, синхронизация, сброс, удаление.
import { h, icon, mount } from './js/dom.js';
import { api, ApiError } from './js/api.js';
import * as drawer from './js/drawer.js';
import { PRESETS, isIsoDate, presetLabel } from './js/period.js';
import {
  actions, state, filterParams, filtersToUrl, readFiltersFromUrl, productName,
} from './js/store.js';
import { toast, popover, menu, confirmDialog, snapshotFlash, applyFlash, flashEl, closePopover } from './js/ui.js';
import { renderWarnings, renderTiles, renderEmpty, isEmptyDash } from './js/render/summary.js';
import { renderBreakdown } from './js/render/tables.js';
import { renderF } from './js/render/operations.js';
import { buildDetail } from './js/details.js';
import { buildForm } from './js/forms.js';
import { dateFull, dateShort, mpLabel, num, periodTitle, units } from './format.js';

for (const el of document.querySelectorAll('.ico-slot')) el.replaceWith(icon(el.dataset.icon));

const $ = (id) => document.getElementById(id);
const els = {
  main: $('main'),
  progress: $('progress'),
  loadError: $('loadError'),
  periodBtn: $('periodBtn'),
  periodLabel: $('periodLabel'),
  mpSeg: $('mpSeg'),
  productSelect: $('productSelect'),
  syncBtn: $('syncBtn'),
  addBtn: $('addBtn'),
  moreBtn: $('moreBtn'),
  fab: $('fab'),
  sheet: $('periodSheet'),
  secWarn: $('secWarn'),
  secEmpty: $('secEmpty'),
  secTiles: $('secTiles'),
  secBreakdown: $('secBreakdown'),
  secF: $('secF'),
};
const sections = () => [els.secTiles, els.secBreakdown, els.secF];

const narrowMq = window.matchMedia('(max-width: 44.99em)');
const isNarrow = () => narrowMq.matches;

// ─── Фильтры ───────────────────────────────────────────────────────────────

/** Диапазон дат пресета для подписи: «Всё время» — границы данных. */
function presetDates(key) {
  if (key === 'all') {
    const r = state.meta?.dataRange;
    return r?.min ? { from: r.min, to: r.max } : { from: null, to: null };
  }
  return filterParams({ ...state.filters, preset: key, from: null, to: null });
}

function shortRange(from, to) {
  return from && to ? periodTitle(from, to, { short: true }) : '';
}

function renderFilterControls() {
  const f = state.filters;
  const dates = f.preset === 'custom' ? { from: f.from, to: f.to } : presetDates(f.preset);
  const range = shortRange(dates.from, dates.to);
  // На телефоне select товара скрыт — выбранный товар виден в подписи кнопки периода.
  const prod = isNarrow() && f.productId ? productName(f.productId) : '';
  const main = f.preset === 'custom' ? range : presetLabel(f.preset);
  const rest = [f.preset === 'custom' ? '' : range, prod].filter(Boolean).join(' · ');
  mount(els.periodLabel,
    h('span', { class: 'pb-main' }, main || 'Период'),
    rest && h('span', { class: 'pb-range' }, rest));
  els.periodBtn.setAttribute('aria-label', `Период: ${[main, rest].filter(Boolean).join(', ')}. Изменить`);

  for (const b of els.mpSeg.querySelectorAll('button')) {
    b.setAttribute('aria-pressed', String((b.dataset.mp || null) === f.marketplace));
  }

  const products = state.meta?.products ?? [];
  mount(els.productSelect,
    h('option', { value: '' }, 'Все товары'),
    products.map((p) => h('option', { value: String(p.id), selected: p.id === f.productId }, `${p.name} · ${p.sku}`)));
  els.productSelect.value = f.productId ? String(f.productId) : '';
}
narrowMq.addEventListener('change', () => renderFilterControls());

function setFilters(patch) {
  const next = { ...state.filters, ...patch };
  if (next.preset !== 'custom') {
    next.from = null;
    next.to = null;
  }
  state.filters = next;
  state.opsLimit = 20;
  state.products.showAll = false;
  history.pushState({}, '', filtersToUrl(next));
  renderFilterControls();
  load();
}
actions.setFilters = setFilters;

function datesFields(onApply) {
  const p = filterParams();
  const range = state.meta?.dataRange ?? {};
  const from = h('input', { type: 'date', class: 'input', id: 'dFrom', value: state.filters.from ?? p.from ?? range.min ?? '' });
  const to = h('input', { type: 'date', class: 'input', id: 'dTo', value: state.filters.to ?? p.to ?? range.max ?? '' });
  const err = h('p', { class: 'f-error', id: 'dErr', hidden: true });
  const apply = h('button', { type: 'submit', class: 'btn btn-primary' }, 'Применить');
  const form = h('form', { class: 'dates', novalidate: true },
    h('div', { class: 'dates-row' },
      h('div', { class: 'field' }, h('label', { for: 'dFrom' }, 'с'), from),
      h('div', { class: 'field' }, h('label', { for: 'dTo' }, 'по'), to)),
    err, apply);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    let msg = '';
    if (!isIsoDate(from.value) || !isIsoDate(to.value)) msg = 'Укажите обе даты';
    else if (to.value < from.value) msg = 'Дата окончания раньше начала';
    err.textContent = msg;
    err.hidden = !msg;
    to.setAttribute('aria-invalid', String(Boolean(msg)));
    if (msg) to.setAttribute('aria-describedby', 'dErr');
    else to.removeAttribute('aria-describedby');
    if (msg) {
      to.focus();
      return;
    }
    onApply(from.value, to.value);
  });
  return form;
}

/** «с 1 по 10 декабря 2026» */
function dataRangeText(r) {
  const a = periodTitle(r.min, r.min);
  const b = periodTitle(r.max, r.max);
  const sameMonth = r.min.slice(0, 7) === r.max.slice(0, 7);
  return `Данные есть с ${sameMonth ? Number(r.min.slice(8)) : a} по ${b} ${r.max.slice(0, 4)}`;
}

/** Содержимое выбора периода: пресеты (один клик), свои даты, строка о границах данных. */
function periodChooser(close) {
  const f = state.filters;
  const range = state.meta?.dataRange;
  return [
    h('div', { class: 'plist-menu', role: 'group', 'aria-label': 'Период' }, PRESETS.map((p) => {
      const d = presetDates(p.key);
      const on = f.preset === p.key;
      return h('button', {
        type: 'button',
        class: 'pitem',
        'aria-pressed': String(on),
        onClick: () => {
          close();
          if (!on) setFilters({ preset: p.key });
        },
      }, on ? icon('check') : h('span', { class: 'ico' }), h('span', null, p.label), h('span', { class: 'pitem-range' }, shortRange(d.from, d.to)));
    })),
    h('h3', { class: 'pop-sub' }, 'Свои даты'),
    datesFields((from, to) => {
      close();
      setFilters({ preset: 'custom', from, to });
    }),
    range?.min
      ? h('p', { class: 'pop-foot' }, dataRangeText(range))
      : state.meta && h('p', { class: 'pop-foot' }, 'Данных пока нет'),
  ];
}

function openPeriodPopover(anchor) {
  let pop = null;
  const box = h('div', null, periodChooser(() => pop?.close(true)));
  pop = popover(anchor, box, { label: 'Период', width: 320, cls: 'popover-period', toggle: true });
}

function openPeriodSheet() {
  const dlg = els.sheet;
  const f = state.filters;
  const close = () => dlg.close();
  mount(dlg,
    h('div', { class: 'sheet-head' },
      h('h2', { id: 'sheetTitle' }, 'Период и товар'),
      h('button', { type: 'button', class: 'btn-icon', 'aria-label': 'Закрыть', onClick: close }, icon('close'))),
    periodChooser(close),
    h('label', { class: 'field' }, h('span', { class: 'flabel' }, 'Товар'),
      h('select', {
        class: 'select',
        onChange: (e) => {
          close();
          setFilters({ productId: e.target.value ? Number(e.target.value) : null });
        },
      }, h('option', { value: '' }, 'Все товары'),
      (state.meta?.products ?? []).map((p) => h('option', { value: String(p.id), selected: p.id === f.productId }, `${p.name} · ${p.sku}`)))),
  );
  dlg.showModal();
}

els.sheet.addEventListener('click', (e) => {
  if (e.target === els.sheet) els.sheet.close();
});
els.sheet.addEventListener('close', () => els.periodBtn.focus());
els.periodBtn.addEventListener('click', () => (isNarrow() ? openPeriodSheet() : openPeriodPopover(els.periodBtn)));
els.mpSeg.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b) setFilters({ marketplace: b.dataset.mp || null });
});
els.productSelect.addEventListener('change', (e) => setFilters({ productId: e.target.value ? Number(e.target.value) : null }));

// ─── Загрузка ──────────────────────────────────────────────────────────────

let ctrl = null;

async function load({ flash = false, created = null } = {}) {
  ctrl?.abort();
  const my = new AbortController();
  ctrl = my;
  const snap = flash ? snapshotFlash() : null;
  setBusy(true);
  try {
    const p = filterParams();
    const signal = my.signal;
    const [meta, dash, sales, receipts, returns] = await Promise.all([
      api('/api/meta', { signal }),
      api('/api/dashboard', { params: p, signal }),
      api('/api/sales', { params: p, signal }),
      api('/api/receipts', { params: { from: p.from, to: p.to, productId: p.productId }, signal }),
      api('/api/returns', { params: p, signal }),
    ]);
    Object.assign(state, { meta, dash, sales, receipts, returns, error: null });
    renderAll();
    if (snap) applyFlash(snap);
    if (created) for (const el of document.querySelectorAll(`[data-op="${created.kind}:${created.id}"]`)) flashEl(el);
  } catch (e) {
    if (e?.name === 'AbortError') return;
    console.error(e);
    state.error = e;
    renderError();
  } finally {
    if (ctrl === my) setBusy(false);
  }
}
actions.reload = load;

function setBusy(on) {
  state.loading = on;
  els.progress.hidden = !on;
  els.main.classList.toggle('is-busy', on && Boolean(state.dash));
  els.main.setAttribute('aria-busy', String(on));
}

function renderAll() {
  const d = state.dash;
  els.loadError.hidden = true;
  for (const s of sections()) s.hidden = false;
  renderFilterControls();
  renderWarnings(els.secWarn, d.warnings ?? []);
  renderEmpty(els.secEmpty, d, state.meta);
  renderTiles(els.secTiles, d);
  // Пустой период: разбивка пустая по определению — объяснение даёт плашка над плитками.
  els.secBreakdown.hidden = isEmptyDash(d);
  if (!els.secBreakdown.hidden) renderBreakdown(els.secBreakdown, d);
  renderF(els.secF);
}

function renderError() {
  const e = state.error;
  const serverDown = !(e instanceof ApiError) || e.status === 0 || e.status >= 500;
  const text = serverDown
    ? 'Не удалось загрузить данные. Сервер не ответил — проверьте, что он запущен, и повторите.'
    : `Не удалось загрузить данные: ${e.message}`;
  mount(els.loadError, h('div', { class: `alert alert-loss${state.dash ? '' : ' alert-big'}`, role: 'alert' },
    h('p', null, text),
    h('button', { type: 'button', class: 'btn', onClick: () => load() }, 'Повторить')));
  els.loadError.hidden = false;
  if (!state.dash) {
    for (const s of sections()) s.hidden = true;
    els.secEmpty.hidden = true;
  }
}

// ─── Детализация и формы ───────────────────────────────────────────────────

actions.openDetail = (kind, opts = {}, from) => {
  if (!state.dash) return;
  const scr = buildDetail(kind, opts);
  if (drawer.isOpen()) drawer.push(scr);
  else drawer.open(scr, from);
};

actions.openForm = (kind, prefill = {}, from, { push = false } = {}) => {
  if (!state.meta) {
    toast('Справочник товаров ещё не загружен — повторите через секунду');
    return;
  }
  const scr = buildForm(kind, prefill);
  if (push && drawer.isOpen()) drawer.push(scr);
  else drawer.open(scr, from);
};

/** После успешного добавления: закрыть форму (или вернуться к форме под ней), пересчитать, подсветить. */
actions.afterMutation = async ({ kind, id, date }) => {
  const backToForm = drawer.below()?.isForm;
  if (backToForm) drawer.back();
  else drawer.close();
  state.tab = { sale: 'sales', receipt: 'receipts', return: 'returns' }[kind] ?? 'sales';
  await load({ flash: true, created: { kind, id } });
  const p = state.dash?.period;
  const inPeriod = !p?.from || (date >= p.from && date <= p.to);
  const what = { sale: 'Продажа добавлена', receipt: 'Поступление добавлено', return: 'Возврат оформлен' }[kind];
  const pronoun = { sale: 'Она', receipt: 'Оно', return: 'Он' }[kind];
  if (inPeriod) toast(`${what}, отчёт пересчитан`);
  else toast(`${what}. ${pronoun} вне выбранного периода —`, { action: { label: 'Показать', onClick: () => setFilters({ preset: 'all' }) } });
};

const DELETE_TEXT = {
  sale: {
    title: (op) => `Удалить продажу №${op.id}?`,
    what: (op) => `Расходы ${op.returns?.length ? 'и возвраты ' : ''}по продаже удалятся вместе с ней. `,
    path: 'sales',
    without: 'этой продажи',
    done: 'Продажа удалена, отчёт пересчитан',
  },
  receipt: {
    title: (op) => `Удалить партию №${op.id}?`,
    what: () => '',
    path: 'receipts',
    without: 'этой партии',
    done: 'Поступление удалено, отчёт пересчитан',
  },
  return: {
    title: (op) => `Удалить возврат №${op.id}?`,
    what: (op) => `Продажа №${op.saleId} снова будет учтена без этого возврата, расходы возврата удалятся. `,
    path: 'returns',
    without: 'этого возврата',
    done: 'Возврат удалён, отчёт пересчитан',
  },
};

actions.deleteOperation = (kind, op) => {
  const t = DELETE_TEXT[kind];
  confirmDialog({
    title: t.title(op),
    text: `${dateFull(op.date)} · ${op.productName}, ${units(op.qty)}${op.marketplace ? ` · ${mpLabel(op.marketplace)}` : ''}. `
      + t.what(op)
      + 'Себестоимость и остатки пересчитаются по FIFO.',
    confirmLabel: 'Удалить',
    onConfirm: async () => {
      try {
        await api(`/api/${t.path}/${op.id}`, { method: 'DELETE' });
      } catch (e) {
        if (e instanceof ApiError && e.status === 422 && e.body?.shortages?.length) {
          const s = e.body.shortages;
          throw new Error(`Нельзя удалить: без ${t.without} не хватит товара — `
            + s.map((x) => `продажа от ${dateShort(x.saleDate)} (${x.productName}, ${mpLabel(x.marketplace)}): ${units(x.qty)}`).join('; ')
            + '. Сначала добавьте поступление или удалите эти продажи.');
        }
        if (e instanceof ApiError && e.status === 404) throw new Error('Операция уже удалена. Обновите страницу.');
        throw new Error(e instanceof ApiError && e.status === 0 ? 'Сервер не ответил — проверьте, что он запущен.' : e.message);
      }
      drawer.close();
      await load({ flash: true });
      toast(t.done);
    },
  });
};

// ─── Действия шапки ────────────────────────────────────────────────────────

function addMenu(anchor) {
  menu(anchor, [
    { label: 'Продажа', onSelect: () => actions.openForm('sale', {}, anchor) },
    { label: 'Поступление', onSelect: () => actions.openForm('receipt', {}, anchor) },
  ], { label: 'Добавить' });
}
els.addBtn.addEventListener('click', () => addMenu(els.addBtn));
els.fab.addEventListener('click', () => addMenu(els.fab));

els.moreBtn.addEventListener('click', () => {
  const items = [];
  items.push({ label: 'Загрузить демо-возвраты', onSelect: loadDemoReturns });
  items.push({ label: 'Сбросить демо-данные', danger: true, onSelect: resetDemo });
  menu(els.moreBtn, items, { label: 'Ещё действия' });
});
els.syncBtn.addEventListener('click', () => runSync(els.syncBtn));
actions.sync = () => runSync(els.syncBtn);

let syncing = false;
async function runSync(anchor) {
  if (syncing) return;
  syncing = true;
  closePopover();
  const label = els.syncBtn.querySelector('.sync-label');
  els.syncBtn.disabled = true;
  els.syncBtn.classList.add('is-spinning');
  label.textContent = 'Загружаем…';
  let content;
  try {
    const res = await api('/api/sync', { method: 'POST' });
    content = syncResult(res);
    load({ flash: true });
  } catch (e) {
    content = h('div', { class: 'sync-res' },
      h('p', { class: 'is-loss' }, `Синхронизация не удалась: ${e.message}. `),
      h('button', { type: 'button', class: 'btn', onClick: () => runSync(anchor) }, 'Повторить'));
  } finally {
    syncing = false;
    els.syncBtn.disabled = false;
    els.syncBtn.classList.remove('is-spinning');
    label.textContent = 'Загрузить';
  }
  const target = anchor.offsetParent ? anchor : els.moreBtn;
  const pop = popover(target, content, { role: 'status', label: 'Результат синхронизации', width: 340, align: 'end', focusFirst: false });
  content.querySelector('[data-close]')?.addEventListener('click', () => pop.close(true));
}

function syncResult(res) {
  const batches = res?.batches ?? [];
  const sum = (k) => batches.reduce((s, b) => s + (b[k] ?? 0), 0);
  const changed = sum('inserted') + sum('updated');
  const unmatched = sum('unmatched');
  const failed = batches.filter((b) => b.error);
  return h('div', { class: 'sync-res' },
    h('table', { class: 'tbl tbl-sync' },
      h('caption', { class: 'sr-only' }, 'Результат синхронизации'),
      h('thead', null, h('tr', null,
        h('th', { scope: 'col' }, 'Площадка'),
        ['Получено', 'Новых', 'Изменено'].map((t) => h('th', { scope: 'col', class: 'num' }, t)))),
      h('tbody', null, batches.map((b) => h('tr', null,
        h('th', { scope: 'row' }, mpLabel(b.marketplace)),
        h('td', { class: 'num' }, num(b.received)),
        h('td', { class: 'num' }, num(b.inserted)),
        h('td', { class: 'num' }, num(b.updated))))),
      h('tfoot', null, h('tr', null,
        h('th', { scope: 'row' }, 'Итого'),
        h('td', { class: 'num' }, num(sum('received'))),
        h('td', { class: 'num' }, num(sum('inserted'))),
        h('td', { class: 'num' }, num(sum('updated')))))),
    failed.map((b) => h('p', { class: 'is-loss' }, `${mpLabel(b.marketplace)}: ошибка загрузки — ${b.error}`)),
    h('p', null, changed === 0 ? 'Новых операций нет, данные актуальны' : 'Отчёт пересчитан'),
    unmatched > 0 && h('p', { class: 'warn-ink' }, `Не распознано: ${num(unmatched)} — подробности в предупреждениях`),
    h('div', { class: 'sync-foot' }, h('button', { type: 'button', class: 'btn', 'data-close': '' }, 'Закрыть')),
  );
}

/** Сценарий демо-возвратов: sync с ?scenario=returns (идемпотентно), затем обычный пересчёт. */
async function loadDemoReturns() {
  if (syncing) {
    toast('Синхронизация уже идёт — подождите пару секунд');
    return;
  }
  syncing = true;
  els.syncBtn.disabled = true;
  try {
    await api('/api/sync', { method: 'POST', params: { scenario: 'returns' } });
  } catch (e) {
    toast(e instanceof ApiError && e.status === 0
      ? 'Сервер не ответил — проверьте, что он запущен.'
      : `Не удалось загрузить демо-возвраты: ${e.message}`);
    return;
  } finally {
    syncing = false;
    els.syncBtn.disabled = false;
  }
  state.tab = 'returns';
  await load({ flash: true });
  const n = state.dash?.totals?.returnsCount ?? 0;
  if (n > 0) toast('Демо-возвраты загружены, отчёт пересчитан');
  else toast('Демо-возвраты загружены, но в выбранный период не попали —', { action: { label: 'Показать', onClick: () => setFilters({ preset: 'all' }) } });
}

function resetDemo() {
  confirmDialog({
    title: 'Сбросить демо-данные?',
    text: 'Все добавленные вручную поступления и продажи удалятся, данные вернутся к исходным.',
    confirmLabel: 'Сбросить',
    onConfirm: async () => {
      try {
        await api('/api/reset', { method: 'POST' });
      } catch (e) {
        throw new Error(e instanceof ApiError && e.status === 0 ? 'Сервер не ответил — проверьте, что он запущен.' : `Не удалось сбросить: ${e.message}`);
      }
      await load({ flash: true });
      toast('Демо-данные восстановлены');
    },
  });
}

// ─── История ───────────────────────────────────────────────────────────────

window.addEventListener('popstate', () => {
  if (drawer.isOpen()) {
    drawer.closeNow();
    return;
  }
  readFiltersFromUrl();
  renderFilterControls();
  load();
});

// ─── Старт ─────────────────────────────────────────────────────────────────

readFiltersFromUrl();
renderFilterControls();
load();
