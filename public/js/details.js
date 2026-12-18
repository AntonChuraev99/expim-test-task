// Экраны детализации: «из каких операций сложилась цифра». Шапка и формула — сразу из загруженного
// дашборда, список операций — после ответа API (скелетон, пусто, ошибка с «Повторить»).
import { h, mount, mpTag } from './dom.js';
import { api } from './api.js';
import * as drawer from './drawer.js';
import {
  actions, state, EXPENSE_KEYS, EXPENSE_NAMES, NO_PRODUCT,
  makeSlice, metricsFor, productName, sliceContext, sliceParams, filterParams,
} from './store.js';
import { dateFull, dateShort, dayMonth, mpLabel, num, pct, pctOf, plural, rub, sourceLabel, units } from '../format.js';

const ex = (k) => rub(k, { exact: true });

// ─── Строительные блоки ────────────────────────────────────────────────────

/**
 * Блок формулы. rows: [{ label, value, onClick, total, focus, cls }]. Строка total — жирная, над ней разделитель.
 */
function formula(rows) {
  return h('div', { class: 'formula' }, rows.map((r) => {
    const label = r.onClick
      ? h('button', { type: 'button', class: 'link', onClick: r.onClick }, r.label)
      : h('span', null, r.label);
    return h('div', { class: `f-row${r.total ? ' f-total' : ''}${r.focus ? ' f-focus' : ''} ${r.cls ?? ''}`.trim() },
      label, h('span', { class: 'f-val' }, r.value));
  }));
}

/** Карточка операции. */
function opCard({ date, marketplace, title, qty, amount, amountCls, lines = [], onOpen, foot }) {
  const titleParts = [
    date && h('span', null, dateShort(date)),
    marketplace && [' · ', mpTag(marketplace, mpLabel(marketplace))],
    title && [date || marketplace ? ' · ' : '', h('b', null, title)],
    qty != null && `, ${units(qty)}`,
  ];
  const headInner = [h('span', { class: 'op-title' }, titleParts), h('span', { class: `op-sum ${amountCls ?? ''}` }, amount)];
  const head = onOpen
    ? h('button', { type: 'button', class: 'op-head op-head-btn', onClick: onOpen }, headInner)
    : h('div', { class: 'op-head' }, headInner);
  return h('article', { class: 'op' },
    head,
    lines.length > 0 && h('div', { class: 'op-lines' }, lines.map((l) => h('div', { class: `op-line ${l.cls ?? ''}`.trim() },
      l.onClick ? h('button', { type: 'button', class: 'link', onClick: l.onClick }, l.text) : h('span', null, l.text),
      h('span', null, l.value ?? '')))),
    foot);
}

const skeleton = () => [1, 2, 3].map(() => h('div', { class: 'op op-sk', 'aria-hidden': 'true' },
  h('span', { class: 'sk', style: 'width:60%' }), h('span', { class: 'sk', style: 'width:85%' }), h('span', { class: 'sk', style: 'width:40%' })));

/**
 * Каркас экрана детализации: контекст → формула → список операций (асинхронно).
 * load() → данные; cards(data) → массив узлов.
 */
function detail({ title, context, rows, load, cards, emptyText = 'За этот период операций нет', after }) {
  const list = h('div', { class: 'ops', 'aria-live': 'polite', 'aria-busy': 'true' });
  const body = [
    context && h('p', { class: 'ctx' }, context),
    rows && formula(rows),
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

function expenseLines(items) {
  return items.map((e) => ({ text: `${EXPENSE_NAMES[e.category] ?? e.category} · ${dateShort(e.date)}`, value: ex(e.amount) }));
}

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
  return detail({
    title: sliceTitle(slice, 'Выручка'),
    context: sliceContext(slice),
    rows: [
      { label: 'Продано', value: `${units(m.unitsSold)} в ${num(m.salesCount)} ${plural(m.salesCount, ['продаже', 'продажах', 'продажах'])}` },
      { label: 'Выручка = Σ кол-во × цена', value: ex(m.revenue), total: true },
    ],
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
      { label: 'Себестоимость FIFO', value: ex(m.cogs), total: true },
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
  return detail({
    title: sliceTitle(slice, category ? EXPENSE_NAMES[category] : 'Расходы площадок'),
    context: sliceContext(slice),
    rows,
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
    load: async () => {
      const [sales, expenses] = await Promise.all([fetchSales(slice), fetchExpenses(slice)]);
      return { sales, expenses };
    },
    cards: ({ sales, expenses }) => [
      ...sales.sort(byDateDesc).map((s) => opCard({
        date: s.date, marketplace: s.marketplace, title: s.productName, qty: s.qty,
        amount: ex(s.profit), amountCls: s.profit < 0 ? 'is-loss' : '',
        lines: [{
          text: `${ex(s.revenue)} − ${ex(s.cogs)} − ${ex(s.expenses.total)} · маржа ${pct(s.margin)}`,
          value: ex(s.profit),
          cls: s.profit < 0 ? 'is-loss' : '',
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
          ...allocationLines(s).map((l) => ({ ...l, text: `− ${l.text}` })),
          ...expenseLines(s.expenseItems).map((l) => ({ ...l, text: `− ${l.text}` })),
          { text: `Прибыль · маржа ${pct(s.margin)}`, value: ex(s.profit), cls: `op-line-total${s.profit < 0 ? ' is-loss' : ''}` },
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
      { label: 'Σ остатков партий', value: ex(value), total: true },
    ],
    load: async () => items,
    emptyText: 'Все партии проданы',
    cards: (list) => list.map((i) => opCard({
      title: i.name, qty: i.qty, amount: ex(i.value),
      lines: i.batches.map((b) => ({
        text: `Партия №${b.receiptId} от ${dateShort(b.receiptDate)}: осталось ${units(b.qtyLeft)} × ${ex(b.unitCost)}`,
        value: ex(b.value),
        onClick: () => drawer.push(receiptByIdScreen(b.receiptId)),
      })),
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
  }, kind === 'sale' ? 'Удалить продажу' : 'Удалить поступление'));
}

export function saleScreen(s) {
  return detail({
    title: `Продажа №${s.id}`,
    context: [dateFull(s.date), mpLabel(s.marketplace), s.productName, sourceLabel(s.source)].join(' · '),
    rows: [
      { label: `Выручка: ${units(s.qty)} × ${ex(s.unitPrice)}`, value: ex(s.revenue) },
      { label: '− Себестоимость FIFO', value: ex(-s.cogs) },
      { label: '− Расходы', value: ex(-s.expenses.total) },
      { label: `${s.profit < 0 ? 'Убыток' : 'Прибыль'} · маржа ${pct(s.margin)}`, value: ex(s.profit), total: true, cls: s.profit < 0 ? 'is-loss' : '' },
    ],
    load: async () => s,
    cards: (sale) => [
      opCard({
        title: 'Списание по FIFO', amount: ex(sale.cogs),
        lines: allocationLines(sale).map((l, i) => (sale.allocations[i]
          ? { ...l, onClick: () => drawer.push(receiptByIdScreen(sale.allocations[i].receiptId)) }
          : l)),
      }),
      sale.expenseItems.length
        ? opCard({ title: 'Расходы', amount: ex(sale.expenses.total), lines: expenseLines(sale.expenseItems) })
        : h('p', { class: 'muted note' }, 'Расходов по продаже нет.'),
    ],
    after: deleteButton('sale', s),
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
  return detail({
    title: `Нераспознанные операции${marketplace ? ` ${mpLabel(marketplace)}` : ''}`,
    context: 'Артикул площадки не привязан к товару, операция не попала в отчёт',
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
 * kind: revenue | cogs | expenses | profit | stock | slice | sale | receipt | shortages | unmatched
 * opts: { productId, marketplace, category, focus, op }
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
    case 'shortages': return shortagesScreen();
    case 'unmatched': return unmatchedScreen(opts.marketplace);
    default: throw new Error(`Неизвестная детализация: ${kind}`);
  }
}
