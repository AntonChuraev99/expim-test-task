// Карточка «Операции»: вкладки «Продажи» / «Поступления» / «Возвраты». Строка — минимум колонок,
// детали (себестоимость, расходы, источник) — в карточке операции по клику.
import { h, icon, mount, mpTag } from '../dom.js';
import { actions, state } from '../store.js';
import { menu } from '../ui.js';
import { dateShort, mpLabel, num, rub, units } from '../../format.js';
import { scrollHint } from './tables.js';

const STEP = 20;

export function renderF(sec) {
  const sales = [...(state.sales ?? [])].sort((a, b) => (b.date.localeCompare(a.date)) || b.id - a.id);
  const receipts = [...(state.receipts ?? [])].sort((a, b) => (b.date.localeCompare(a.date)) || b.id - a.id);
  const returns = [...(state.returns ?? [])].sort((a, b) => (b.date.localeCompare(a.date)) || b.id - a.id);
  const isSales = state.tab === 'sales';
  const isReturns = state.tab === 'returns';

  const tabs = [
    { key: 'sales', name: 'Продажи', n: sales.length },
    { key: 'receipts', name: 'Поступления', n: receipts.length },
    { key: 'returns', name: 'Возвраты', n: returns.length },
  ];
  const tabEls = tabs.map((t) => h('button', {
    type: 'button',
    role: 'tab',
    id: `tab-${t.key}`,
    class: 'pill',
    'aria-label': `${t.name}: ${t.n}`,
    'aria-selected': String(state.tab === t.key),
    'aria-controls': 'opsPanel',
    tabindex: state.tab === t.key ? '0' : '-1',
    onClick: () => switchTab(sec, t.key),
  }, t.name, h('span', { class: 'pill-n' }, String(t.n))));
  const tablist = h('div', { role: 'tablist', class: 'pills', 'aria-label': 'Операции' }, tabEls);
  tablist.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const i = tabs.findIndex((t) => t.key === state.tab);
    const next = tabs[(i + (e.key === 'ArrowLeft' ? -1 : 1) + tabs.length) % tabs.length].key;
    switchTab(sec, next);
    sec.querySelector(`#tab-${next}`)?.focus();
  });

  const list = isSales ? sales : isReturns ? returns : receipts;
  const shown = list.slice(0, state.opsLimit);
  let content;
  if (list.length === 0 && isReturns) {
    content = h('div', { class: 'empty' },
      h('p', null, 'За период возвратов нет'),
      h('p', { class: 'note' }, 'Возвраты Ozon и WB приходят при загрузке с площадок. Ручной возврат оформляется в карточке ручной продажи.'));
  } else if (list.length === 0) {
    content = h('div', { class: 'empty ops-empty' },
      h('p', null, isSales ? 'За период продаж нет' : 'За период поступлений нет'),
      h('button', { type: 'button', class: 'btn', onClick: (e) => actions.openForm(isSales ? 'sale' : 'receipt', {}, e.currentTarget) },
        icon('plus'), isSales ? 'Продажа' : 'Поступление'));
  } else {
    content = [
      h('div', { class: 'tw ops-table' }, isSales ? salesTable(shown) : isReturns ? returnsTable(shown) : receiptsTable(shown)),
      h('ul', { class: 'mlist ops-list' }, shown.map(isSales ? saleItem : isReturns ? returnItem : receiptItem)),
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
    h('div', { class: 'card-head' }, h('h2', { id: 'hF' }, 'Операции'), tablist),
    h('div', { id: 'opsPanel', role: 'tabpanel', 'aria-labelledby': `tab-${state.tab}` }, content),
  );
  scrollHint(tablist);
}

function switchTab(sec, key) {
  if (state.tab === key) return;
  state.tab = key;
  state.opsLimit = STEP;
  renderF(sec);
  sec.querySelector(`#tab-${key}`)?.focus();
}

const KIND_WORD = { sale: 'продажа', receipt: 'поступление', return: 'возврат' };

function rowMenuBtn(kind, op) {
  return h('button', {
    type: 'button',
    class: 'btn-icon row-more',
    'aria-label': `Действия: ${KIND_WORD[kind]} от ${dateShort(op.date)}`,
    'aria-haspopup': 'menu',
    onClick: (e) => {
      e.stopPropagation();
      const items = [{ label: 'Подробнее', onSelect: () => actions.openDetail(kind, { op }, e.currentTarget) }];
      if (kind === 'return') items.push({ label: `Открыть продажу №${op.saleId}`, onSelect: () => actions.openDetail('saleById', { id: op.saleId }, e.currentTarget) });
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

function shortageMark(s) {
  if (!s.shortageQty) return null;
  const text = `Недостача ${units(s.shortageQty)}`;
  return h('span', { class: 'short-mark', title: text }, icon('warn'), h('span', { class: 'sr-only' }, `${text}. `));
}

const saleMeta = (s) => `${num(s.qty)} × ${rub(s.unitPrice)}${s.returnedQty ? `, возврат ${num(s.returnedQty)}` : ''}`;
const netRevenue = (s) => s.revenue - (s.refunds ?? 0);
const head = (cols) => h('thead', null, h('tr', null,
  cols.map(([t, cls]) => h('th', { scope: 'col', class: cls }, t)),
  h('th', { scope: 'col', class: 'act' }, h('span', { class: 'sr-only' }, 'Действия'))));

function salesTable(rows) {
  return h('table', { class: 'tbl tbl-ops' },
    h('caption', { class: 'sr-only' }, 'Продажи за период'),
    head([['Дата', 'col-date'], ['Площадка'], ['Товар'], ['Выручка', 'num'], ['Прибыль', 'num']]),
    h('tbody', null, rows.map((s) => h('tr', rowAttrs('sale', s),
      h('td', { class: 'col-date' }, dateShort(s.date)),
      h('td', null, mpTag(s.marketplace, mpLabel(s.marketplace))),
      h('td', { class: 'col-prod' }, rowBtn('sale', s, s.productName), h('span', { class: 'op-meta' }, saleMeta(s))),
      h('td', { class: 'num', title: s.refunds ? `Без возвратов: ${rub(s.revenue)}` : null }, rub(netRevenue(s))),
      h('td', { class: `num nowrap strong-cell${s.profit < 0 ? ' is-loss' : ''}` }, shortageMark(s), rub(s.profit)),
      h('td', { class: 'act' }, rowMenuBtn('sale', s))))),
  );
}

function receiptsTable(rows) {
  return h('table', { class: 'tbl tbl-ops' },
    h('caption', { class: 'sr-only' }, 'Поступления за период'),
    head([['Дата', 'col-date'], ['Товар'], ['Сумма', 'num'], ['Остаток, шт', 'num'], ['Остаток, ₽', 'num']]),
    h('tbody', null, rows.map((r) => h('tr', rowAttrs('receipt', r),
      h('td', { class: 'col-date' }, dateShort(r.date)),
      h('td', { class: 'col-prod' }, rowBtn('receipt', r, r.productName), h('span', { class: 'op-meta' }, `${num(r.qty)} × ${rub(r.unitCost, { exact: true })}`)),
      h('td', { class: 'num strong-cell' }, rub(r.total)),
      h('td', { class: 'num' }, num(r.qtyLeft)),
      h('td', { class: 'num' }, rub(r.valueLeft)),
      h('td', { class: 'act' }, rowMenuBtn('receipt', r))))),
  );
}

/** Состояние возврата: годный вернулся на склад по себестоимости партии, брак списан. */
function restockText(r) {
  return r.restock ? `на склад ${rub(r.cogsReturned)}` : 'брак, списан';
}

function returnsTable(rows) {
  return h('table', { class: 'tbl tbl-ops' },
    h('caption', { class: 'sr-only' }, 'Возвраты за период'),
    head([['Дата', 'col-date'], ['Площадка'], ['Товар'], ['Возврат выручки', 'num'], ['Товар на складе', 'num']]),
    h('tbody', null, rows.map((r) => h('tr', rowAttrs('return', r),
      h('td', { class: 'col-date' }, dateShort(r.date)),
      h('td', null, mpTag(r.marketplace, mpLabel(r.marketplace))),
      h('td', { class: 'col-prod' }, rowBtn('return', r, r.productName), h('span', { class: 'op-meta' }, `${units(r.qty)} · продажа от ${dateShort(r.saleDate)}`)),
      h('td', { class: 'num strong-cell' }, rub(-r.refund)),
      h('td', { class: `num nowrap${r.restock ? '' : ' muted'}` }, restockText(r)),
      h('td', { class: 'act' }, rowMenuBtn('return', r))))),
  );
}

/** Строка узкого списка: товар и сумма; под ними — дата, площадка, детали и вторая сумма. */
function item(kind, op, { title, value, valueCls = '', meta, value2 }) {
  return h('li', { class: 'mitem oprow', 'data-op': `${kind}:${op.id}` },
    h('div', null,
      h('div', { class: 'mrow1' },
        h('span', { class: 'mname' }, rowBtn(kind, op, title)),
        h('span', { class: `mval ${valueCls}`.trim() }, value)),
      h('div', { class: 'mrow2' }, h('span', null, meta), value2 && h('span', { class: 'nowrap' }, value2))),
    rowMenuBtn(kind, op));
}

function saleItem(s) {
  return item('sale', s, {
    title: s.productName,
    value: [shortageMark(s), rub(s.profit)],
    valueCls: s.profit < 0 ? 'is-loss' : '',
    meta: `${dateShort(s.date)} · ${mpLabel(s.marketplace)} · ${saleMeta(s)}`,
    value2: rub(netRevenue(s)),
  });
}

function returnItem(r) {
  return item('return', r, {
    title: r.productName,
    value: rub(-r.refund),
    meta: `${dateShort(r.date)} · ${mpLabel(r.marketplace)} · ${units(r.qty)} · ${restockText(r)}`,
  });
}

function receiptItem(r) {
  return item('receipt', r, {
    title: r.productName,
    value: rub(r.total),
    meta: `${dateShort(r.date)} · ${num(r.qty)} × ${rub(r.unitCost, { exact: true })}`,
    value2: `осталось ${units(r.qtyLeft)}`,
  });
}
