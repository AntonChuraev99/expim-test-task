// Точка входа: шапка и фильтры (состояние в query-строке), загрузка данных, синхронизация, сброс, удаление.
import { h, icon, mount } from './js/dom.js';
import { api, ApiError } from './js/api.js';
import * as drawer from './js/drawer.js';
import { PRESETS, isIsoDate, presetLabel } from './js/period.js';
import {
  actions, state, filterParams, filtersToUrl, readFiltersFromUrl,
} from './js/store.js';
import { toast, popover, menu, confirmDialog, snapshotFlash, applyFlash, flashEl, closePopover } from './js/ui.js';
import { renderWarnings, renderA, renderB } from './js/render/summary.js';
import { renderC, renderD, renderE } from './js/render/tables.js';
import { renderF } from './js/render/operations.js';
import { buildDetail } from './js/details.js';
import { buildForm } from './js/forms.js';
import { dateFull, dateShort, mpLabel, num, units } from './format.js';

for (const el of document.querySelectorAll('.ico-slot')) el.replaceWith(icon(el.dataset.icon));

const $ = (id) => document.getElementById(id);
const els = {
  main: $('main'),
  progress: $('progress'),
  loadError: $('loadError'),
  periodSeg: $('periodSeg'),
  periodMobileBtn: $('periodMobileBtn'),
  periodMobileLabel: $('periodMobileLabel'),
  mpSeg: $('mpSeg'),
  productSelect: $('productSelect'),
  dataRange: $('dataRange'),
  syncBtn: $('syncBtn'),
  addBtn: $('addBtn'),
  moreBtn: $('moreBtn'),
  fab: $('fab'),
  sheet: $('periodSheet'),
  secWarn: $('secWarn'),
  secA: $('secA'),
  secB: $('secB'),
  secC: $('secC'),
  secD: $('secD'),
  secE: $('secE'),
  secF: $('secF'),
};

const isNarrow = () => window.matchMedia('(max-width: 44.99em)').matches;

// ─── Фильтры ───────────────────────────────────────────────────────────────

function customLabel(f) {
  return f.preset === 'custom' ? `${dateShort(f.from)}–${dateShort(f.to)}` : 'Даты';
}

function renderFilterControls() {
  const f = state.filters;
  mount(els.periodSeg,
    PRESETS.map((p) => h('button', {
      type: 'button',
      'aria-pressed': String(f.preset === p.key),
      onClick: () => setFilters({ preset: p.key }),
    }, p.label)),
    h('button', {
      type: 'button',
      id: 'datesBtn',
      'aria-pressed': String(f.preset === 'custom'),
      'aria-haspopup': 'dialog',
      'aria-expanded': 'false',
      onClick: (e) => openDatesPopover(e.currentTarget),
    }, icon('calendar'), customLabel(f)));

  els.periodMobileLabel.textContent = f.preset === 'custom' ? customLabel(f) : presetLabel(f.preset);

  for (const b of els.mpSeg.querySelectorAll('button')) {
    b.setAttribute('aria-pressed', String((b.dataset.mp || null) === f.marketplace));
  }

  const products = state.meta?.products ?? [];
  mount(els.productSelect,
    h('option', { value: '' }, 'Все товары'),
    products.map((p) => h('option', { value: String(p.id), selected: p.id === f.productId }, `${p.name} · ${p.sku}`)));
  els.productSelect.value = f.productId ? String(f.productId) : '';

  const range = state.meta?.dataRange;
  if (!range?.min) {
    mount(els.dataRange, state.meta ? 'Данных пока нет' : '');
    return;
  }
  const p = filterParams();
  const outside = f.preset !== 'all' && p.from && p.to && (p.to < range.min || p.from > range.max);
  mount(els.dataRange,
    `Данные есть с ${dateShort(range.min)} по ${dateFull(range.max)}`,
    outside && [' · ', h('button', { type: 'button', class: 'link', onClick: () => setFilters({ preset: 'all' }) }, 'Показать всё время')]);
}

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

function openDatesPopover(anchor) {
  const pop = popover(anchor, datesFields((from, to) => {
    pop.close();
    setFilters({ preset: 'custom', from, to });
  }), { label: 'Период: свои даты', width: 320 });
}

function openPeriodSheet() {
  const dlg = els.sheet;
  const f = state.filters;
  const close = () => dlg.close();
  const range = state.meta?.dataRange;
  mount(dlg,
    h('div', { class: 'sheet-head' },
      h('h2', { id: 'sheetTitle' }, 'Период и товар'),
      h('button', { type: 'button', class: 'btn-icon', 'aria-label': 'Закрыть', onClick: close }, icon('close'))),
    h('div', { class: 'sheet-list', role: 'group', 'aria-label': 'Период' }, PRESETS.map((p) => h('button', {
      type: 'button',
      class: 'sheet-item',
      'aria-pressed': String(f.preset === p.key),
      onClick: () => {
        close();
        setFilters({ preset: p.key });
      },
    }, p.label))),
    h('h3', { class: 'sheet-sub' }, 'Свои даты'),
    datesFields((from, to) => {
      close();
      setFilters({ preset: 'custom', from, to });
    }),
    h('label', { class: 'field' }, h('span', { class: 'flabel' }, 'Товар'),
      h('select', {
        class: 'select',
        onChange: (e) => {
          close();
          setFilters({ productId: e.target.value ? Number(e.target.value) : null });
        },
      }, h('option', { value: '' }, 'Все товары'),
      (state.meta?.products ?? []).map((p) => h('option', { value: String(p.id), selected: p.id === f.productId }, `${p.name} · ${p.sku}`)))),
    range?.min && h('p', { class: 'muted' }, `Данные есть с ${dateShort(range.min)} по ${dateFull(range.max)}`),
  );
  dlg.showModal();
}

els.sheet.addEventListener('click', (e) => {
  if (e.target === els.sheet) els.sheet.close();
});
els.periodMobileBtn.addEventListener('click', openPeriodSheet);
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
    const [meta, dash, sales, receipts] = await Promise.all([
      api('/api/meta', { signal }),
      api('/api/dashboard', { params: p, signal }),
      api('/api/sales', { params: p, signal }),
      api('/api/receipts', { params: { from: p.from, to: p.to, productId: p.productId }, signal }),
    ]);
    Object.assign(state, { meta, dash, sales, receipts, error: null });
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
  for (const s of [els.secA, els.secB, els.secC, els.secD, els.secE, els.secF]) s.hidden = false;
  renderFilterControls();
  renderWarnings(els.secWarn, d.warnings ?? []);
  renderA(els.secA, d);
  renderB(els.secB, d);
  renderC(els.secC, d);
  renderD(els.secD, d);
  renderE(els.secE, d);
  renderF(els.secF);
}

function renderError() {
  const e = state.error;
  const serverDown = !(e instanceof ApiError) || e.status === 0 || e.status >= 500;
  const text = serverDown
    ? 'Не удалось загрузить сводку. Сервер не ответил — проверьте, что он запущен, и повторите.'
    : `Не удалось загрузить сводку: ${e.message}`;
  mount(els.loadError, h('div', { class: `alert alert-loss${state.dash ? '' : ' alert-big'}`, role: 'alert' },
    h('p', null, text),
    h('button', { type: 'button', class: 'btn', onClick: () => load() }, 'Повторить')));
  els.loadError.hidden = false;
  if (!state.dash) {
    for (const s of [els.secA, els.secB, els.secC, els.secD, els.secE, els.secF]) s.hidden = true;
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
  state.tab = kind === 'sale' ? 'sales' : 'receipts';
  await load({ flash: true, created: { kind, id } });
  const p = state.dash?.period;
  const inPeriod = !p?.from || (date >= p.from && date <= p.to);
  const what = kind === 'sale' ? 'Продажа добавлена' : 'Поступление добавлено';
  if (inPeriod) toast(`${what}, отчёт пересчитан`);
  else toast(`${what}. ${kind === 'sale' ? 'Она' : 'Оно'} вне выбранного периода —`, { action: { label: 'Показать', onClick: () => setFilters({ preset: 'all' }) } });
};

actions.deleteOperation = (kind, op) => {
  const isSale = kind === 'sale';
  confirmDialog({
    title: isSale ? `Удалить продажу №${op.id}?` : `Удалить партию №${op.id}?`,
    text: `${dateFull(op.date)} · ${op.productName}, ${units(op.qty)}${isSale ? ` · ${mpLabel(op.marketplace)}` : ''}. `
      + (isSale ? 'Расходы по продаже удалятся вместе с ней. ' : '')
      + 'Себестоимость и остатки пересчитаются по FIFO.',
    confirmLabel: 'Удалить',
    onConfirm: async () => {
      try {
        await api(`/api/${isSale ? 'sales' : 'receipts'}/${op.id}`, { method: 'DELETE' });
      } catch (e) {
        if (e instanceof ApiError && e.status === 422 && e.body?.shortages?.length) {
          const s = e.body.shortages;
          throw new Error(`Нельзя удалить: без ${isSale ? 'этой продажи' : 'этой партии'} не хватит товара — `
            + s.map((x) => `продажа от ${dateShort(x.saleDate)} (${x.productName}, ${mpLabel(x.marketplace)}): ${units(x.qty)}`).join('; ')
            + '. Сначала добавьте поступление или удалите эти продажи.');
        }
        if (e instanceof ApiError && e.status === 404) throw new Error('Операция уже удалена. Обновите страницу.');
        throw new Error(e instanceof ApiError && e.status === 0 ? 'Сервер не ответил — проверьте, что он запущен.' : e.message);
      }
      drawer.close();
      await load({ flash: true });
      toast(isSale ? 'Продажа удалена, отчёт пересчитан' : 'Поступление удалено, отчёт пересчитан');
    },
  });
};

// ─── Действия шапки ────────────────────────────────────────────────────────

function addMenu(anchor) {
  menu(anchor, [
    { label: 'Поступление', onSelect: () => actions.openForm('receipt', {}, anchor) },
    { label: 'Продажа', onSelect: () => actions.openForm('sale', {}, anchor) },
  ], { label: 'Добавить' });
}
els.addBtn.addEventListener('click', () => addMenu(els.addBtn));
els.fab.addEventListener('click', () => addMenu(els.fab));

els.moreBtn.addEventListener('click', () => {
  const items = [];
  if (isNarrow()) items.push({ label: 'Синхронизировать с МП', onSelect: () => runSync(els.moreBtn) });
  items.push({ label: 'Сбросить демо-данные', danger: true, onSelect: resetDemo });
  menu(els.moreBtn, items, { label: 'Ещё действия' });
});
els.syncBtn.addEventListener('click', () => runSync(els.syncBtn));

let syncing = false;
async function runSync(anchor) {
  if (syncing) return;
  syncing = true;
  closePopover();
  const label = els.syncBtn.querySelector('.sync-label');
  els.syncBtn.disabled = true;
  els.syncBtn.classList.add('is-spinning');
  label.textContent = 'Синхронизируем…';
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
    label.textContent = 'Синхронизировать с МП';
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
    unmatched > 0 && h('p', { class: 'warn-ink' }, `Не распознано: ${num(unmatched)} — привяжите артикулы`),
    h('div', { class: 'sync-foot' }, h('button', { type: 'button', class: 'btn', 'data-close': '' }, 'Закрыть')),
  );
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
