// F. Операции: вкладки «Продажи» / «Поступления».
import { h, icon, mount, mpTag } from '../dom.js';
import { actions, state } from '../store.js';
import { menu } from '../ui.js';
import { dateShort, mpLabel, num, rub, sourceLabel, units } from '../../format.js';

const STEP = 20;

export function renderF(sec) {
  const sales = [...(state.sales ?? [])].sort((a, b) => (b.date.localeCompare(a.date)) || b.id - a.id);
  const receipts = [...(state.receipts ?? [])].sort((a, b) => (b.date.localeCompare(a.date)) || b.id - a.id);
  const isSales = state.tab === 'sales';

  const tabs = [
    { key: 'sales', label: `Продажи · ${sales.length}` },
    { key: 'receipts', label: `Поступления · ${receipts.length}` },
  ];
  const tabEls = tabs.map((t) => h('button', {
    type: 'button',
    role: 'tab',
    id: `tab-${t.key}`,
    class: 'tab',
    'aria-selected': String(state.tab === t.key),
    'aria-controls': 'opsPanel',
    tabindex: state.tab === t.key ? '0' : '-1',
    onClick: () => switchTab(sec, t.key),
  }, t.label));
  const tablist = h('div', { role: 'tablist', class: 'tabs', 'aria-label': 'Операции' }, tabEls);
  tablist.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const next = state.tab === 'sales' ? 'receipts' : 'sales';
    switchTab(sec, next);
    sec.querySelector(`#tab-${next}`)?.focus();
  });

  const addBtn = h('button', {
    type: 'button',
    class: 'btn btn-ghost',
    onClick: (e) => actions.openForm(isSales ? 'sale' : 'receipt', {}, e.currentTarget),
  }, icon('plus'), isSales ? 'Продажа' : 'Поступление');

  const list = isSales ? sales : receipts;
  const shown = list.slice(0, state.opsLimit);
  let content;
  if (list.length === 0) {
    content = h('div', { class: 'empty ops-empty' },
      h('p', null, isSales ? 'За период продаж нет' : 'За период поступлений нет'),
      h('button', { type: 'button', class: 'btn btn-ghost', onClick: (e) => actions.openForm(isSales ? 'sale' : 'receipt', {}, e.currentTarget) },
        icon('plus'), isSales ? 'Продажа' : 'Поступление'));
  } else {
    content = [
      h('div', { class: 'tw ops-table' }, isSales ? salesTable(shown) : receiptsTable(shown)),
      h('ul', { class: 'mlist ops-list' }, isSales ? shown.map(saleItem) : shown.map(receiptItem)),
      list.length > shown.length && h('div', { class: 'table-foot' }, h('button', {
        type: 'button',
        class: 'btn',
        onClick: () => {
          state.opsLimit += STEP;
          renderF(sec);
        },
      }, `Показать ещё ${Math.min(STEP, list.length - shown.length)}`), h('span', { class: 'muted' }, `Показано ${shown.length} из ${list.length}`)),
    ];
  }

  mount(sec,
    h('h2', { id: 'hF', class: 'sr-only' }, 'Операции'),
    h('div', { class: 'ops-head' }, tablist, addBtn),
    h('div', { id: 'opsPanel', role: 'tabpanel', 'aria-labelledby': `tab-${state.tab}` }, content),
  );
}

function switchTab(sec, key) {
  if (state.tab === key) return;
  state.tab = key;
  state.opsLimit = STEP;
  renderF(sec);
}

function rowMenuBtn(kind, op) {
  return h('button', {
    type: 'button',
    class: 'btn-icon row-more',
    'aria-label': `Действия: ${kind === 'sale' ? 'продажа' : 'поступление'} от ${dateShort(op.date)}`,
    'aria-haspopup': 'menu',
    onClick: (e) => {
      e.stopPropagation();
      const items = [{ label: 'Подробнее', onSelect: () => actions.openDetail(kind, { op }, e.currentTarget) }];
      if (op.source === 'manual') items.push({ label: 'Удалить', danger: true, onSelect: () => actions.deleteOperation(kind, op) });
      else items.push({ label: 'Удалить можно только внесённые вручную', disabled: true, onSelect: () => {} });
      menu(e.currentTarget, items);
    },
  }, icon('more'));
}

function rowAttrs(kind, op) {
  return {
    class: 'oprow',
    'data-op': `${kind}:${op.id}`,
    onClick: (e) => {
      if (e.target.closest('button')) return;
      actions.openDetail(kind, { op }, e.currentTarget.querySelector('.rowbtn'));
    },
  };
}

function rowBtn(kind, op, text) {
  return h('button', {
    type: 'button',
    class: 'rowbtn',
    'data-focus-key': `op:${kind}:${op.id}`,
    onClick: (e) => actions.openDetail(kind, { op }, e.currentTarget),
  }, text);
}

function salesTable(rows) {
  return h('table', { class: 'tbl tbl-ops' },
    h('caption', { class: 'sr-only' }, 'Продажи за период'),
    h('thead', null, h('tr', null,
      ['Дата', 'Площадка', 'Товар'].map((t) => h('th', { scope: 'col' }, t)),
      ['Кол-во × цена', 'Выручка', 'Себестоимость', 'Расходы', 'Прибыль'].map((t) => h('th', { scope: 'col', class: 'num' }, t)),
      h('th', { scope: 'col' }, 'Источник'),
      h('th', { scope: 'col' }, h('span', { class: 'sr-only' }, 'Действия')))),
    h('tbody', null, rows.map((s) => h('tr', rowAttrs('sale', s),
      h('td', null, dateShort(s.date)),
      h('td', null, mpTag(s.marketplace, mpLabel(s.marketplace))),
      h('td', { class: 'col-prod' }, rowBtn('sale', s, s.productName)),
      h('td', { class: 'num nowrap' }, `${num(s.qty)} × ${rub(s.unitPrice)}`),
      h('td', { class: 'num' }, rub(s.revenue)),
      h('td', { class: 'num' }, rub(s.cogs)),
      h('td', { class: 'num' }, rub(s.expenses.total)),
      h('td', { class: `num nowrap${s.profit < 0 ? ' is-loss' : ''}` }, shortageMark(s), rub(s.profit)),
      h('td', { class: 'src' }, sourceLabel(s.source)),
      h('td', { class: 'act' }, rowMenuBtn('sale', s))))),
  );
}

function shortageMark(s) {
  if (!s.shortageQty) return null;
  const text = `Недостача ${units(s.shortageQty)}`;
  return h('span', { class: 'short-mark', title: text }, icon('warn'), h('span', { class: 'sr-only' }, `${text}. `));
}

function receiptsTable(rows) {
  return h('table', { class: 'tbl tbl-ops' },
    h('caption', { class: 'sr-only' }, 'Поступления за период'),
    h('thead', null, h('tr', null,
      ['Дата', 'Товар'].map((t) => h('th', { scope: 'col' }, t)),
      ['Кол-во', 'Цена закупки', 'Сумма', 'Продано', 'Остаток, шт', 'Остаток, ₽'].map((t) => h('th', { scope: 'col', class: 'num' }, t)),
      h('th', { scope: 'col' }, 'Источник'),
      h('th', { scope: 'col' }, h('span', { class: 'sr-only' }, 'Действия')))),
    h('tbody', null, rows.map((r) => h('tr', rowAttrs('receipt', r),
      h('td', null, dateShort(r.date)),
      h('td', { class: 'col-prod' }, rowBtn('receipt', r, r.productName)),
      h('td', { class: 'num' }, num(r.qty)),
      h('td', { class: 'num' }, rub(r.unitCost, { exact: true })),
      h('td', { class: 'num' }, rub(r.total)),
      h('td', { class: 'num' }, num(r.qtySold)),
      h('td', { class: 'num' }, num(r.qtyLeft)),
      h('td', { class: 'num' }, rub(r.valueLeft)),
      h('td', { class: 'src' }, sourceLabel(r.source)),
      h('td', { class: 'act' }, rowMenuBtn('receipt', r))))),
  );
}

function saleItem(s) {
  return h('li', { class: 'mitem oprow', 'data-op': `sale:${s.id}` },
    h('div', { class: 'mrow1' },
      h('span', { class: 'mdate' }, dateShort(s.date)),
      h('span', { class: 'mname' }, rowBtn('sale', s, s.productName)),
      h('span', { class: `mval${s.profit < 0 ? ' is-loss' : ''}` }, shortageMark(s), rub(s.profit), h('small', null, s.profit < 0 ? 'убыток' : 'прибыль'))),
    h('div', { class: 'mrow2 muted' },
      mpTag(s.marketplace, mpLabel(s.marketplace)),
      h('span', null, `${num(s.qty)} × ${rub(s.unitPrice)}`),
      rowMenuBtn('sale', s)));
}

function receiptItem(r) {
  return h('li', { class: 'mitem oprow', 'data-op': `receipt:${r.id}` },
    h('div', { class: 'mrow1' },
      h('span', { class: 'mdate' }, dateShort(r.date)),
      h('span', { class: 'mname' }, rowBtn('receipt', r, r.productName)),
      h('span', { class: 'mval' }, rub(r.total))),
    h('div', { class: 'mrow2 muted' },
      h('span', null, `${num(r.qty)} × ${rub(r.unitCost, { exact: true })}`),
      h('span', null, `осталось ${units(r.qtyLeft)}`),
      rowMenuBtn('receipt', r)));
}
