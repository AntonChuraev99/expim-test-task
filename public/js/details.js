// Экраны детализации: «из каких операций сложилась цифра». Шапка и формула — сразу из загруженного
// дашборда, список операций — после ответа API (скелетон, пусто, ошибка с «Повторить»).
import { h, icon, mount, mpTag } from './dom.js';
import { api } from './api.js';
import * as drawer from './drawer.js';
import {
  actions, state, EXPENSE_KEYS, EXPENSE_NAMES, NO_PRODUCT,
  makeSlice, metricsFor, productName, sliceContext, sliceParams, filterParams, hasReturns,
} from './store.js';
import { dateFull, dateShort, dayMonth, mpLabel, num, pct, pctOf, plural, rub, sourceLabel, units } from '../format.js';
import { revenueBar, legend, batchStack } from './render/summary.js';
import { expenseMatrix } from './render/tables.js';

const ex = (k) => rub(k, { exact: true });

// ─── Строительные блоки ────────────────────────────────────────────────────

/**
 * Блок формулы. rows: [{ label, value, onClick, total, focus, cls }]. Строка total — крупнее, над ней двойная черта.
 * Строка с переходом — кнопка во всю ширину с шевроном; без перехода — обычный текст.
 */
function formula(rows) {
  return h('div', { class: 'formula' }, rows.map((r) => {
    const cls = `f-row${r.total ? ' f-total' : ''}${r.focus ? ' f-focus' : ''} ${r.cls ?? ''}`.trim();
    const inner = [h('span', null, r.label), h('span', { class: 'f-val' }, r.value)];
    return r.onClick
      ? h('button', { type: 'button', class: cls, onClick: r.onClick }, inner, icon('chevronRight'))
      : h('div', { class: cls }, inner, h('span'));
  }));
}

const LINES_LIMIT = 6;

/** Карточка операции: «Товар Б, 2 шт» и сумма; под ними — дата и площадка; ниже — строки расчёта. */
function opCard({ date, marketplace, title, qty, amount, amountCls, lines = [], onOpen, lead, foot }) {
  const meta = (date || marketplace) && h('span', { class: 'op-meta-line' },
    date && dateShort(date),
    date && marketplace && ' · ',
    marketplace && mpTag(marketplace, mpLabel(marketplace)));
  const headInner = [
    h('span', { class: 'op-title' }, title, qty != null && `, ${units(qty)}`),
    h('span', { class: `op-sum ${amountCls ?? ''}`.trim() }, amount),
    meta,
  ];
  const head = onOpen
    ? h('button', { type: 'button', class: 'op-head op-head-btn', onClick: onOpen }, headInner)
    : h('div', { class: 'op-head' }, headInner);
  const line = (l) => h('div', { class: `op-line ${l.cls ?? ''}`.trim() },
    l.onClick ? h('button', { type: 'button', class: 'link', onClick: l.onClick }, l.text) : h('span', null, l.text),
    h('span', null, l.value ?? ''));
  let linesBox = null;
  if (lines.length > 0) {
    // Итоговая строка карточки (op-line-total) видна всегда; длинный список сворачивается.
    const totalIdx = lines.findIndex((l) => String(l.cls ?? '').includes('op-line-total'));
    const body = totalIdx >= 0 ? lines.filter((_, i) => i !== totalIdx) : lines;
    const tail = totalIdx >= 0 ? [lines[totalIdx]] : [];
    linesBox = h('div', { class: 'op-lines' });
    const draw = (all) => {
      const shown = all ? body : body.slice(0, LINES_LIMIT);
      const hidden = body.length - shown.length;
      mount(linesBox, shown.map(line),
        hidden > 0 && h('button', { type: 'button', class: 'link op-more', onClick: () => draw(true) },
          `Ещё ${hidden} ${plural(hidden, ['строка', 'строки', 'строк'])}`),
        tail.map(line));
    };
    draw(body.length <= LINES_LIMIT + 1);
  }
  return h('article', { class: 'opc' }, head, lead, linesBox, foot);
}

const skeleton = () => [1, 2, 3].map(() => h('div', { class: 'opc op-sk', 'aria-hidden': 'true' },
  h('span', { class: 'sk', style: 'width:60%' }), h('span', { class: 'sk', style: 'width:85%' }), h('span', { class: 'sk', style: 'width:40%' })));

/**
 * Каркас экрана детализации: контекст → формула → список операций (асинхронно).
 * load() → данные; cards(data) → массив узлов.
 */
function detail({ title, context, rows, extra, load, cards, emptyText = 'За этот период операций нет', after }) {
  const list = h('div', { class: 'ops', 'aria-live': 'polite', 'aria-busy': 'true' });
  const body = [
    context && h('p', { class: 'ctx' }, context),
    rows && formula(rows),
    extra,
    list,
    after,
  ];
  async function run() {
    list.setAttribute('aria-busy', 'true');
    mount(list, skeleton());
    try {
      const data = await load();
      const nodes = cards(data).filter(Boolean);
      mount(list, nodes.length ? nodes : h('p', { class: 'empty' }, emptyText));
    } catch (e) {
      mount(list, h('div', { class: 'alert', role: 'alert' },
        h('span', null, 'Не удалось загрузить операции. '),
        h('button', { type: 'button', class: 'link', onClick: run }, 'Повторить'),
        e?.message ? h('small', { class: 'muted block' }, e.message) : null));
    } finally {
      list.setAttribute('aria-busy', 'false');
    }
  }
  if (load) run();
  else list.removeAttribute('aria-busy');
  return drawer.screen({ title, body });
}

async function fetchSales(slice) {
  if (slice.productId === NO_PRODUCT) return [];
  return api('/api/sales', { params: sliceParams(slice) });
}

async function fetchExpenses(slice) {
  const rows = await api('/api/expenses', { params: sliceParams(slice) });
  return slice.productId === NO_PRODUCT ? rows.filter((r) => r.productId == null) : rows;
}

const byDateDesc = (a, b) => b.date.localeCompare(a.date) || b.id - a.id;

function allocationLines(s) {
  const lines = s.allocations.map((a) => ({
    text: `Партия №${a.receiptId} от ${dateShort(a.receiptDate)}: ${units(a.qty)} × ${ex(a.unitCost)}`,
    value: ex(a.cost),
  }));
  if (s.shortageQty > 0) lines.push({ text: `Недостача: ${units(s.shortageQty)} без партии`, value: ex(0), cls: 'is-loss' });
  return lines;
}

/**
 * Расходы, свёрнутые по статье: одна строка на статью с суммой. Дата — только если отличается от даты операции.
 */
function expenseLines(items, opDate) {
  const groups = new Map();
  for (const e of items) {
    const key = `${e.category}\u0000${e.returnId ?? ''}`;
    if (!groups.has(key)) groups.set(key, { category: e.category, returnId: e.returnId, amount: 0, dates: new Set() });
    const g = groups.get(key);
    g.amount += e.amount;
    g.dates.add(e.date);
  }
  return [...groups.values()].map((g) => {
    const dates = [...g.dates].filter((d) => d !== opDate).sort();
    return {
      text: `${EXPENSE_NAMES[g.category] ?? g.category}${dates.length ? ` · ${dates.map(dateShort).join(', ')}` : ''}${g.returnId ? ` · возврат №${g.returnId}` : ''}`,
      value: ex(g.amount),
    };
  });
}

/** Строки возвратов продажи для карточки среза: сторно выручки и себестоимость, вернувшаяся на склад. */
function saleReturnLines(s) {
  if (!s.returnedQty) return [];
  return [
    { text: `− Возвраты: ${units(s.returnedQty)}`, value: ex(-s.refunds) },
    s.cogsReturned ? { text: '+ Себестоимость возвращена на склад', value: ex(s.cogsReturned) } : null,
  ].filter(Boolean);
}

const restockWord = (r) => (r.restock ? 'годный, на склад' : 'брак, списан');

function plSalesWord(n) {
  return `${num(n)} ${plural(n, ['продажа', 'продажи', 'продаж'])}`;
}

function sliceTitle(slice, base) {
  const parts = [base];
  if (slice.productId != null && slice.productId !== filterParams().productId) parts.push(productName(slice.productId));
  if (slice.marketplace && slice.marketplace !== filterParams().marketplace) parts.push(mpLabel(slice.marketplace));
  return parts.join(' · ');
}

// ─── Метрики ───────────────────────────────────────────────────────────────

function revenueScreen(slice) {
  const m = metricsFor(slice);
  const sold = { label: 'Продано', value: `${units(m.unitsSold)} в ${num(m.salesCount)} ${plural(m.salesCount, ['продаже', 'продажах', 'продажах'])}` };
  return detail({
    title: sliceTitle(slice, 'Выручка'),
    context: sliceContext(slice),
    rows: hasReturns(m)
      ? [
        sold,
        { label: 'Валовая выручка = Σ кол-во × цена', value: ex(m.grossRevenue) },
        { label: `− Возвраты: ${units(m.returnedUnits)}`, value: ex(-m.refunds), onClick: () => drawer.push(returnsScreen(slice)) },
        { label: 'Выручка за вычетом возвратов', value: ex(m.revenue), total: true },
      ]
      : [
        sold,
        { label: 'Выручка = Σ кол-во × цена', value: ex(m.revenue), total: true },
      ],
    extra: hasReturns(m) && h('p', { class: 'f-after' }, h('button', {
      type: 'button',
      class: 'link',
      onClick: () => drawer.push(returnsScreen(slice)),
    }, `Возвраты за период: ${units(m.returnedUnits)}, ${rub(-m.refunds)}`)),
    load: () => fetchSales(slice),
    cards: (sales) => sales.sort(byDateDesc).map((s) => opCard({
      date: s.date, marketplace: s.marketplace, title: s.productName, qty: s.qty, amount: ex(s.revenue),
      lines: [{ text: `${units(s.qty)} × ${ex(s.unitPrice)}`, value: ex(s.revenue) }],
      onOpen: () => drawer.push(saleScreen(s)),
    })),
  });
}

function cogsScreen(slice) {
  const m = metricsFor(slice);
  return detail({
    title: sliceTitle(slice, 'Себестоимость FIFO'),
    context: sliceContext(slice),
    rows: [
      { label: 'Списано из партий', value: `${units(m.unitsSold)} по ${num(m.salesCount)} ${plural(m.salesCount, ['продаже', 'продажам', 'продажам'])}` },
      ...(m.cogsReturned
        ? [
          { label: 'Себестоимость проданного', value: ex(m.cogs + m.cogsReturned) },
          { label: '− Возвращено на склад', value: ex(-m.cogsReturned), onClick: () => drawer.push(returnsScreen(slice)) },
        ]
        : []),
      { label: m.cogsReturned ? 'Себестоимость за вычетом возвратов' : 'Себестоимость FIFO', value: ex(m.cogs), total: true },
    ],
    load: () => fetchSales(slice),
    cards: (sales) => sales.sort(byDateDesc).map((s) => opCard({
      date: s.date, marketplace: s.marketplace, title: s.productName, qty: s.qty, amount: ex(s.cogs),
      lines: allocationLines(s),
      onOpen: () => drawer.push(saleScreen(s)),
    })),
  });
}

function expensesScreen(slice, category) {
  const m = metricsFor(slice);
  const rows = category
    ? [
      { label: 'Доля выручки', value: pctOf(m.expenses[category], m.revenue) },
      { label: `${EXPENSE_NAMES[category]} = Σ строк`, value: ex(m.expenses[category]), total: true },
    ]
    : [
      ...EXPENSE_KEYS.filter((k) => k !== 'other' || m.expenses.other !== 0).map((k) => ({
        label: EXPENSE_NAMES[k],
        value: ex(m.expenses[k]),
        onClick: () => drawer.push(expensesScreen(slice, k)),
      })),
      { label: 'Расходы площадок', value: ex(m.expenses.total), total: true },
    ];
  const g = filterParams();
  const sameAsPage = (slice.productId ?? null) === (g.productId ?? null) && (slice.marketplace ?? null) === (g.marketplace ?? null);
  const matrix = !category && sameAsPage ? expenseMatrix(state.dash, { focusPrefix: 'dx' }) : null;
  return detail({
    title: sliceTitle(slice, category ? EXPENSE_NAMES[category] : 'Расходы площадок'),
    context: sliceContext(slice),
    rows,
    extra: matrix && h('div', { class: 'xm-box' }, matrix),
    load: () => fetchExpenses(slice),
    cards: (list) => {
      const items = category ? list.filter((e) => e.category === category) : list;
      return EXPENSE_KEYS.map((k) => {
        const group = items.filter((e) => e.category === k).sort(byDateDesc);
        if (!group.length) return null;
        return opCard({
          title: EXPENSE_NAMES[k],
          amount: ex(group.reduce((s, e) => s + e.amount, 0)),
          lines: group.map((e) => ({
            text: [dateShort(e.date), mpLabel(e.marketplace), e.productName ?? 'без товара', e.saleId ? `продажа №${e.saleId}` : 'без продажи'].join(' · '),
            value: ex(e.amount),
            onClick: e.saleId ? () => drawer.push(saleByIdScreen(e.saleId)) : undefined,
          })),
        });
      });
    },
  });
}

function unlinkedCard(expenses) {
  const free = expenses.filter((e) => e.saleId == null);
  if (!free.length) return null;
  return opCard({
    title: 'Расходы без привязки к продаже',
    amount: ex(-free.reduce((s, e) => s + e.amount, 0)),
    amountCls: 'is-loss',
    lines: free.map((e) => ({
      text: `${dateShort(e.date)} · ${mpLabel(e.marketplace)} · ${EXPENSE_NAMES[e.category] ?? e.category}${e.productName ? ` · ${e.productName}` : ''}`,
      value: ex(e.amount),
    })),
  });
}

function profitScreen(slice) {
  const m = metricsFor(slice);
  return detail({
    title: sliceTitle(slice, 'Прибыль'),
    context: sliceContext(slice),
    rows: [
      { label: 'Выручка', value: ex(m.revenue), onClick: () => drawer.push(revenueScreen(slice)) },
      { label: '− Себестоимость FIFO', value: ex(-m.cogs), onClick: () => drawer.push(cogsScreen(slice)) },
      { label: '− Расходы площадок', value: ex(-m.expenses.total), onClick: () => drawer.push(expensesScreen(slice)) },
      { label: `${m.profit < 0 ? 'Убыток' : 'Прибыль'} · маржа ${pct(m.margin)}`, value: ex(m.profit), total: true, cls: m.profit < 0 ? 'is-loss' : '' },
    ],
    extra: m.revenue > 0 && h('div', { class: 'structure', role: 'img', 'aria-label': 'Структура выручки' }, revenueBar(m), legend(m)),
    load: async () => {
      const [sales, expenses] = await Promise.all([fetchSales(slice), fetchExpenses(slice)]);
      return { sales, expenses };
    },
    cards: ({ sales, expenses }) => [
      ...sales.sort(byDateDesc).map((s) => opCard({
        date: s.date, marketplace: s.marketplace, title: s.productName, qty: s.qty,
        amount: ex(s.profit), amountCls: s.profit < 0 ? 'is-loss' : '',
        lines: [{
          text: `выручка ${rub(s.revenue - (s.refunds ?? 0))} · себестоимость ${rub(s.cogs - (s.cogsReturned ?? 0))} · расходы ${rub(s.expenses.total)} · маржа ${pct(s.margin)}`,
        }],
        onOpen: () => drawer.push(saleScreen(s)),
      })),
      unlinkedCard(expenses),
    ],
  });
}

/** Товар × метрика, товар × площадка: мини-P&L среза и продажи с партиями и расходами. */
function sliceScreen(slice, focus) {
  const m = metricsFor(slice);
  return detail({
    title: sliceTitle(slice, '') .replace(/^ · /, '') || 'Срез',
    context: sliceContext(slice),
    rows: [
      { label: 'Продано', value: `${units(m.unitsSold)} · ${plSalesWord(m.salesCount)}`, focus: focus === 'unitsSold' },
      { label: 'Выручка', value: ex(m.revenue), focus: focus === 'revenue', onClick: () => drawer.push(revenueScreen(slice)) },
      { label: '− Себестоимость FIFO', value: ex(-m.cogs), focus: focus === 'cogs', onClick: () => drawer.push(cogsScreen(slice)) },
      { label: '− Расходы площадок', value: ex(-m.expenses.total), focus: focus === 'expenses', onClick: () => drawer.push(expensesScreen(slice)) },
      {
        label: `${m.profit < 0 ? 'Убыток' : 'Прибыль'} · маржа ${pct(m.margin)}`,
        value: ex(m.profit),
        total: true,
        focus: focus === 'profit' || focus === 'margin',
        cls: m.profit < 0 ? 'is-loss' : '',
      },
    ],
    load: async () => {
      const [sales, expenses] = await Promise.all([fetchSales(slice), fetchExpenses(slice)]);
      return { sales, expenses };
    },
    cards: ({ sales, expenses }) => [
      ...sales.sort(byDateDesc).map((s) => opCard({
        date: s.date, marketplace: s.marketplace, title: s.productName, qty: s.qty,
        amount: ex(s.profit), amountCls: s.profit < 0 ? 'is-loss' : '',
        lines: [
          { text: `Выручка: ${units(s.qty)} × ${ex(s.unitPrice)}`, value: ex(s.revenue) },
          ...saleReturnLines(s),
          ...allocationLines(s).map((l) => ({ ...l, text: `− ${l.text}` })),
          ...expenseLines(s.expenseItems, s.date).map((l) => ({ ...l, text: `− ${l.text}` })),
          { text: `${s.profit < 0 ? 'Убыток' : 'Прибыль'} · маржа ${pct(s.margin)}`, value: ex(s.profit), cls: `op-line-total${s.profit < 0 ? ' is-loss' : ''}` },
        ],
        onOpen: () => drawer.push(saleScreen(s)),
      })),
      unlinkedCard(expenses),
    ],
  });
}

function stockScreen(productId) {
  const st = state.dash.stock;
  const items = st.items.filter((i) => i.qty > 0 && (productId == null || i.productId === productId)).sort((a, b) => b.value - a.value);
  const qty = items.reduce((s, i) => s + i.qty, 0);
  const value = items.reduce((s, i) => s + i.value, 0);
  const zero = productId == null ? st.items.filter((i) => i.qty === 0).length : 0;
  return detail({
    title: productId == null ? 'Деньги в остатках' : `Остаток · ${productName(productId)}`,
    context: `на ${dayMonth(st.asOf)} · склад общий для Ozon и WB · ${productId == null ? (filterParams().productId ? productName(filterParams().productId) : 'все товары') : productName(productId)}`,
    rows: [
      { label: 'Остаток на складе', value: units(qty) },
      { label: 'Итого в товаре', value: ex(value), total: true },
    ],
    // Возвратный слой знает только returnId — продажу берём из /api/returns (без фильтра периода: возврат мог быть раньше).
    load: async () => {
      const needSales = items.some((i) => i.batches.some((b) => b.returnId));
      const rets = needSales ? await api('/api/returns') : [];
      return { items, saleOf: new Map(rets.map((r) => [r.id, r.saleId])) };
    },
    emptyText: 'Все партии проданы',
    cards: ({ items: list, saleOf }) => list.map((i) => opCard({
      title: i.name, qty: i.qty, amount: ex(i.value),
      lead: batchStack(i),
      lines: i.batches.map((b) => {
        if (!b.returnId) {
          return {
            text: `Партия №${b.receiptId} от ${dateShort(b.receiptDate)}: осталось ${units(b.qtyLeft)} × ${ex(b.unitCost)}`,
            value: ex(b.value),
            onClick: () => drawer.push(receiptByIdScreen(b.receiptId)),
          };
        }
        const saleId = saleOf.get(b.returnId);
        return {
          text: `Возврат от ${dateShort(b.returnDate)}${saleId ? ` (продажа №${saleId})` : ''}: осталось ${units(b.qtyLeft)} × ${ex(b.unitCost)}, партия №${b.receiptId}`,
          value: ex(b.value),
          onClick: saleId ? () => drawer.push(saleByIdScreen(saleId)) : () => drawer.push(receiptByIdScreen(b.receiptId)),
        };
      }),
    })),
    after: zero > 0 ? h('p', { class: 'muted note' }, `Без остатка: ${zero} ${plural(zero, ['товар', 'товара', 'товаров'])}.`) : null,
  });
}

// ─── Операции ──────────────────────────────────────────────────────────────

function deleteButton(kind, op) {
  if (op.source !== 'manual') return h('p', { class: 'muted note' }, `Источник: ${sourceLabel(op.source)}. Удалить можно только операции, внесённые вручную.`);
  return h('div', { class: 'op-actions' }, h('button', {
    type: 'button',
    class: 'btn btn-danger-ghost',
    onClick: () => actions.deleteOperation(kind, op),
  }, { sale: 'Удалить продажу', receipt: 'Удалить поступление', return: 'Удалить возврат' }[kind]));
}

export function saleScreen(s) {
  const returned = s.returnedQty ?? 0;
  return detail({
    title: `Продажа №${s.id}`,
    context: [dateFull(s.date), mpLabel(s.marketplace), s.productName, sourceLabel(s.source)].join(' · '),
    rows: [
      { label: `Выручка: ${units(s.qty)} × ${ex(s.unitPrice)}`, value: ex(s.revenue) },
      returned > 0 && { label: `− Возвраты: ${units(returned)}`, value: ex(-s.refunds) },
      { label: '− Себестоимость FIFO', value: ex(-s.cogs) },
      s.cogsReturned > 0 && { label: '+ Себестоимость возвращена на склад', value: ex(s.cogsReturned) },
      { label: '− Расходы', value: ex(-s.expenses.total) },
      { label: `${s.profit < 0 ? 'Убыток' : 'Прибыль'} · маржа ${pct(s.margin)}`, value: ex(s.profit), total: true, cls: s.profit < 0 ? 'is-loss' : '' },
    ].filter(Boolean),
    load: async () => s,
    cards: (sale) => [
      opCard({
        title: 'Списание по FIFO', amount: ex(sale.cogs),
        lines: allocationLines(sale).map((l, i) => (sale.allocations[i]
          ? { ...l, onClick: () => drawer.push(receiptByIdScreen(sale.allocations[i].receiptId)) }
          : l)),
      }),
      sale.expenseItems.length
        ? opCard({ title: 'Расходы', amount: ex(sale.expenses.total), lines: expenseLines(sale.expenseItems, sale.date) })
        : h('p', { class: 'muted note' }, 'Расходов по продаже нет.'),
      saleReturnsCard(sale),
    ],
    after: deleteButton('sale', s),
  });
}

/** Блок «Возвраты» в карточке продажи: список и «Оформить возврат» (только для ручной продажи). */
function saleReturnsCard(sale) {
  const list = [...(sale.returns ?? [])].sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  const left = sale.qty - (sale.returnedQty ?? 0);
  let foot;
  if (sale.source !== 'manual') {
    foot = h('p', { class: 'muted ret-note' }, 'Возвраты по этой продаже приходят из API площадки.');
  } else if (left > 0) {
    foot = h('div', { class: 'op-foot' }, h('button', {
      type: 'button',
      class: 'btn',
      onClick: (e) => actions.openForm('return', { sale }, e.currentTarget, { push: true }),
    }, 'Оформить возврат'), list.length > 0 && h('span', { class: 'muted ret-left' }, `можно вернуть ещё ${units(left)}`));
  } else {
    foot = h('p', { class: 'muted ret-note' }, 'Продажа возвращена полностью.');
  }
  return opCard({
    title: 'Возвраты',
    amount: list.length ? ex(-(sale.refunds ?? 0)) : '',
    lines: list.length
      ? list.map((r) => ({
        text: `${dateShort(r.date)} · ${units(r.qty)} · ${restockWord(r)}${r.source ? ` · ${sourceLabel(r.source)}` : ''}`,
        value: ex(-r.refund),
      }))
      : [{ text: 'Возвратов не было' }],
    foot,
  });
}

/** Возврат: сторно выручки, себестоимость, вернувшаяся на склад, расходы возврата. */
export function returnScreen(r) {
  return detail({
    title: `Возврат №${r.id}`,
    context: [dateFull(r.date), mpLabel(r.marketplace), r.productName, sourceLabel(r.source)].join(' · '),
    rows: [
      { label: `Продажа №${r.saleId} от ${dateShort(r.saleDate)}`, value: units(r.qty), onClick: () => drawer.push(saleByIdScreen(r.saleId)) },
      { label: '− Возврат выручки', value: ex(-r.refund) },
      { label: r.restock ? '+ Себестоимость возвращена на склад' : 'Брак: себестоимость не возвращается', value: ex(r.cogsReturned) },
      { label: '− Расходы возврата', value: ex(-(r.expenses?.total ?? 0)) },
      { label: 'Влияние на прибыль', value: ex(-r.refund + r.cogsReturned - (r.expenses?.total ?? 0)), total: true },
    ],
    load: async () => r,
    cards: (ret) => [
      ret.restock && ret.layers.length > 0 && opCard({
        title: 'Вернулось на склад',
        amount: ex(ret.cogsReturned),
        lines: ret.layers.map((l) => ({
          text: `Партия №${l.receiptId} от ${dateShort(l.receiptDate)}: ${units(l.qty)} × ${ex(l.unitCost)}`,
          value: ex(l.qty * l.unitCost),
          onClick: () => drawer.push(receiptByIdScreen(l.receiptId)),
        })),
      }),
      !ret.restock && h('p', { class: 'muted note' }, 'Брак: товар списан, на склад не вернулся.'),
      ret.expenseItems?.length > 0 && opCard({ title: 'Расходы возврата', amount: ex(ret.expenses.total), lines: expenseLines(ret.expenseItems, ret.date) }),
    ],
    after: deleteButton('return', r),
  });
}

/** Возвраты за период: как они уменьшили выручку и себестоимость. */
function returnsScreen(slice) {
  const m = metricsFor(slice);
  return detail({
    title: sliceTitle(slice, 'Возвраты'),
    context: sliceContext(slice),
    rows: [
      { label: 'Валовая выручка', value: ex(m.grossRevenue), onClick: () => drawer.push(revenueScreen(slice)) },
      { label: `− Возвраты: ${units(m.returnedUnits)} в ${num(m.returnsCount)} ${plural(m.returnsCount, ['возврате', 'возвратах', 'возвратах'])}`, value: ex(-m.refunds) },
      { label: 'Выручка за вычетом возвратов', value: ex(m.revenue), total: true },
      { label: 'Себестоимость проданного', value: ex(m.cogs + m.cogsReturned), onClick: () => drawer.push(cogsScreen(slice)), cls: 'f-gap' },
      { label: '− Возвращено на склад', value: ex(-m.cogsReturned) },
      { label: 'Себестоимость за вычетом возвратов', value: ex(m.cogs), total: true },
    ],
    load: async () => (slice.productId === NO_PRODUCT ? [] : api('/api/returns', { params: sliceParams(slice) })),
    emptyText: 'За этот период возвратов нет',
    cards: (list) => list.sort(byDateDesc).map((r) => opCard({
      date: r.date, marketplace: r.marketplace, title: r.productName, qty: r.qty, amount: ex(-r.refund),
      lines: [
        { text: `Продажа №${r.saleId} от ${dateShort(r.saleDate)}`, value: sourceLabel(r.source), onClick: () => drawer.push(saleByIdScreen(r.saleId)) },
        { text: r.restock ? 'Годный, вернулся на склад' : 'Брак, списан', value: ex(r.cogsReturned) },
        ...expenseLines(r.expenseItems ?? [], r.date).map((l) => ({ ...l, text: `− ${l.text}` })),
      ],
      onOpen: () => drawer.push(returnScreen(r)),
    })),
  });
}

export function receiptScreen(r) {
  return detail({
    title: `Партия №${r.id}`,
    context: [dateFull(r.date), r.productName, sourceLabel(r.source)].join(' · '),
    rows: [
      { label: `Закуплено: ${units(r.qty)} × ${ex(r.unitCost)}`, value: ex(r.total) },
      { label: 'Продано', value: units(r.qtySold) },
      { label: `Осталось ${units(r.qtyLeft)}`, value: ex(r.valueLeft), total: true },
    ],
    load: async () => r,
    emptyText: 'Из партии ещё ничего не продано',
    cards: (rec) => (rec.allocations.length ? [opCard({
      title: 'Куда ушла партия',
      amount: ex(rec.allocations.reduce((s, a) => s + a.cost, 0)),
      lines: rec.allocations.map((a) => ({
        text: `${dateShort(a.saleDate)} · ${mpLabel(a.marketplace)} · продажа №${a.saleId}: ${units(a.qty)}`,
        value: ex(a.cost),
        onClick: () => drawer.push(saleByIdScreen(a.saleId)),
      })),
    })] : []),
    after: deleteButton('receipt', r),
  });
}

/** Продажа по id (переход из партии или расхода): данные запрашиваются без фильтра периода. */
function saleByIdScreen(id) {
  return lazyScreen(`Продажа №${id}`, async () => {
    const sale = (await api('/api/sales')).find((s) => s.id === id);
    if (!sale) throw new Error(`Продажа №${id} не найдена`);
    return saleScreen(sale);
  });
}

function receiptByIdScreen(id) {
  return lazyScreen(`Партия №${id}`, async () => {
    const rec = (await api('/api/receipts')).find((r) => r.id === id);
    if (!rec) throw new Error(`Партия №${id} не найдена`);
    return receiptScreen(rec);
  });
}

/** Экран, содержимое которого строится после запроса. */
function lazyScreen(title, build) {
  const box = h('div', null, h('div', { class: 'ops' }, skeleton()));
  const scr = drawer.screen({ title, body: box });
  const run = async () => {
    mount(box, h('div', { class: 'ops' }, skeleton()));
    try {
      const real = await build();
      mount(box, ...real.node.querySelector('.dbody').childNodes);
    } catch (e) {
      mount(box, h('div', { class: 'alert', role: 'alert' }, `Не удалось загрузить операцию. ${e.message ?? ''} `,
        h('button', { type: 'button', class: 'link', onClick: run }, 'Повторить')));
    }
  };
  run();
  return scr;
}

// ─── Предупреждения ────────────────────────────────────────────────────────

function shortagesScreen() {
  const ws = (state.dash?.warnings ?? []).filter((w) => w.type === 'shortage');
  const total = ws.reduce((s, w) => s + w.qty, 0);
  const g = filterParams();
  return detail({
    title: 'Продажи с недостачей',
    context: `за всё время · ${g.marketplace ? mpLabel(g.marketplace) : 'Ozon и WB'} · ${g.productId ? productName(g.productId) : 'все товары'}`,
    rows: [
      { label: 'Продаж с недостачей', value: num(ws.length) },
      { label: 'Не хватило товара', value: units(total), total: true, cls: 'is-loss' },
    ],
    load: async () => (await api('/api/sales', { params: { marketplace: g.marketplace, productId: g.productId } })).filter((s) => s.shortageQty > 0),
    emptyText: 'Недостач нет',
    cards: (sales) => sales.sort(byDateDesc).map((s) => opCard({
      date: s.date, marketplace: s.marketplace, title: s.productName, qty: s.qty, amount: ex(s.cogs),
      lines: allocationLines(s),
      onOpen: () => drawer.push(saleScreen(s)),
      foot: h('div', { class: 'op-foot' }, h('button', {
        type: 'button',
        class: 'link',
        onClick: (e) => actions.openForm('receipt', { productId: s.productId, date: s.date }, e.currentTarget, { push: true }),
      }, 'Добавить поступление')),
    })),
    after: h('p', { class: 'muted note' }, 'Себестоимость таких продаж занижена: для части штук не нашлось партии на дату продажи. Добавьте поступление с датой не позже продажи — отчёт пересчитается.'),
  });
}

function unmatchedScreen(marketplace) {
  const ws = (state.dash?.warnings ?? []).filter((w) => w.type === 'unmatched' && (!marketplace || w.marketplace === marketplace));
  const REASON_TEXT = {
    unknown_sku: 'артикул площадки не привязан к товару',
    orphan_return: 'у возврата не пришла исходная продажа',
  };
  const reasons = [...new Set(ws.map((w) => REASON_TEXT[w.reason]).filter(Boolean))];
  const why = reasons.length ? reasons.join('; ') : 'операция не распознана';
  return detail({
    title: `Нераспознанные операции${marketplace ? ` ${mpLabel(marketplace)}` : ''}`,
    context: `${why[0].toUpperCase()}${why.slice(1)} — ${ws.length === 1 ? 'операция не попала' : 'операции не попали'} в отчёт`,
    rows: [{ label: 'Операций', value: num(ws.length), total: true }],
    load: async () => ws,
    cards: (list) => list.map((w) => opCard({
      marketplace: w.marketplace,
      title: w.externalSku ? `артикул ${w.externalSku}` : 'без артикула',
      amount: '',
      lines: [{ text: w.message }, { text: `Внешний id: ${w.externalId}` }],
    })),
  });
}

// ─── Точка входа ───────────────────────────────────────────────────────────

/**
 * kind: revenue | cogs | expenses | profit | stock | slice | sale | receipt | return | returns | saleById | shortages | unmatched
 * opts: { productId, marketplace, category, focus, op, id }
 */
export function buildDetail(kind, opts = {}) {
  const extra = {};
  if (opts.productId !== undefined) extra.productId = opts.productId;
  if (opts.marketplace !== undefined) extra.marketplace = opts.marketplace;
  const slice = makeSlice(extra);
  switch (kind) {
    case 'revenue': return revenueScreen(slice);
    case 'cogs': return cogsScreen(slice);
    case 'expenses': return expensesScreen(slice, opts.category);
    case 'profit': return profitScreen(slice);
    case 'slice': return sliceScreen(slice, opts.focus);
    case 'stock': return stockScreen(opts.productId);
    case 'sale': return saleScreen(opts.op);
    case 'receipt': return receiptScreen(opts.op);
    case 'return': return returnScreen(opts.op);
    case 'returns': return returnsScreen(slice);
    case 'saleById': return saleByIdScreen(opts.id);
    case 'shortages': return shortagesScreen();
    case 'unmatched': return unmatchedScreen(opts.marketplace);
    default: throw new Error(`Неизвестная детализация: ${kind}`);
  }
}
