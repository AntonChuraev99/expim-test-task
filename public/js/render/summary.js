// Полоса «Требует внимания», ряд итогов, плашка пустого периода и общие для шторок полоса структуры и стопка партий.
import { h, icon, mount } from '../dom.js';
import { actions, filterParams, hasReturns, productName, state } from '../store.js';
import { dateShort, dayMonth, mpLabel, pct, pctOf, periodTitle, plural, rub, units, num } from '../../format.js';

const FIFO_TIP = 'Себестоимость по ценам самых ранних партий, которые были на складе на дату продажи';

// ─── Предупреждения ────────────────────────────────────────────────────────

export function renderWarnings(sec, warnings) {
  const items = [];
  const shortages = warnings.filter((w) => w.type === 'shortage');
  if (shortages.length) {
    const s = shortages[0];
    const n = shortages.length;
    items.push(warnItem(
      [
        h('b', null, `Недостача по FIFO в ${n} ${n % 10 === 1 && n % 100 !== 11 ? 'продаже' : 'продажах'}.`),
        ` «${s.productName}»: не хватило ${units(s.qty)} для продажи от ${dateShort(s.saleDate)}. `,
        n === 1 ? 'Себестоимость этой продажи занижена, прибыль завышена.' : 'Себестоимость этих продаж занижена, прибыль завышена.',
      ],
      [
        h('button', { type: 'button', class: 'link', onClick: (e) => actions.openDetail('shortages', {}, e.currentTarget) }, 'Показать продажи'),
        h('button', {
          type: 'button',
          class: 'link',
          onClick: (e) => actions.openForm('receipt', { productId: s.productId, date: s.saleDate }, e.currentTarget),
        }, 'Добавить поступление'),
      ],
    ));
  }
  // Группы по (площадка, причина): непривязанный артикул и возврат без исходной продажи чинятся по-разному.
  const groups = new Map();
  for (const w of warnings.filter((x) => x.type === 'unmatched')) {
    const key = `${w.marketplace}\u0000${w.reason}`;
    if (!groups.has(key)) groups.set(key, { mp: w.marketplace, reason: w.reason, list: [] });
    groups.get(key).list.push(w);
  }
  for (const { mp, reason, list } of groups.values()) {
    const n = list.length;
    const more = [h('button', { type: 'button', class: 'link', onClick: (e) => actions.openDetail('unmatched', { marketplace: mp }, e.currentTarget) }, 'Подробнее')];
    if (reason === 'orphan_return') {
      const lead = plural(n, ['Не учтён', 'Не учтены', 'Не учтено']);
      items.push(warnItem(
        [h('b', null, `${lead} ${n} ${plural(n, ['возврат', 'возврата', 'возвратов'])} ${mpLabel(mp)}:`),
          n === 1 ? ' исходная продажа не пришла в выгрузке.' : ' исходные продажи не пришли в выгрузке.'],
        more,
      ));
      continue;
    }
    const skus = [...new Set(list.map((w) => w.externalSku).filter(Boolean))];
    const lead = n % 10 === 1 && n % 100 !== 11 ? 'Не распознана' : 'Не распознано';
    const skuText = skus.length === 0
      ? 'артикул не указан.'
      : skus.length === 1
        ? `артикул ${skus[0]} не привязан к товару.`
        : `артикулы ${skus.join(', ')} не привязаны к товарам.`;
    items.push(warnItem(
      [h('b', null, `${lead} ${n} ${plural(n, ['операция', 'операции', 'операций'])} ${mpLabel(mp)}:`), ` ${skuText}`],
      more,
    ));
  }

  sec.hidden = items.length === 0;
  if (!items.length) {
    mount(sec);
    return;
  }
  const rest = items.slice(1);
  const restBox = h('div', { class: 'warn-rest', hidden: true }, rest);
  const more = rest.length
    ? h('button', {
      type: 'button',
      class: 'link warn-more',
      'aria-expanded': 'false',
      onClick: (e) => {
        restBox.hidden = !restBox.hidden;
        e.currentTarget.setAttribute('aria-expanded', String(!restBox.hidden));
        e.currentTarget.textContent = restBox.hidden ? `Ещё ${rest.length}` : 'Скрыть';
      },
    }, `Ещё ${rest.length}`)
    : null;
  mount(sec,
    h('h2', { id: 'hWarn', class: 'sr-only' }, 'Предупреждения'),
    h('div', { class: 'attn' }, items[0], restBox, more),
  );
}

function warnItem(text, acts) {
  return h('div', { class: 'warn-item' },
    icon('warn', 'warn-ico'),
    h('p', { class: 'warn-text' }, text),
    h('div', { class: 'warn-acts' }, acts),
  );
}

// ─── Ряд итогов ────────────────────────────────────────────────────────────

/** Нет ни продаж, ни расходов, ни возвратов за период. */
export function isEmptyDash(dash) {
  const t = dash.totals;
  return t.salesCount === 0 && t.expenses.total === 0 && t.revenue === 0 && !hasReturns(t);
}

/**
 * Четыре плитки: выручка − себестоимость − расходы = результат; «Деньги в товаре» — полосой ниже.
 * У каждого члена формулы свой цвет и знак (цвет — тот же, что в полосе «куда ушла выручка» в шторке),
 * чтобы плитки не сливались. Полоски доли убраны: без подписи их не читали.
 * Клик по плитке открывает расчёт в шторке.
 */
export function renderTiles(sec, dash) {
  const t = dash.totals;
  const exp = t.expenses;
  const st = dash.stock;
  const empty = isEmptyDash(dash);
  const loss = t.profit < 0;
  const p = dash.period;
  const forPeriod = p?.from && p?.to ? `за ${periodTitle(p.from, p.to, { short: true })}` : 'за всё время';
  const open = (kind) => (e) => actions.openDetail(kind, {}, e.currentTarget);

  const tile = ({ key, cls, kind, label, labelExtra, glyph, value, valueFlash, sub }) => h('button', {
    type: 'button',
    class: `tile ${cls}`,
    'data-focus-key': key,
    'aria-label': `${label} ${rub(value)}, открыть расчёт`,
    onClick: open(kind),
  },
  h('span', { class: 't-label' },
    h('span', { class: 't-label-text' }, glyph && h('span', { class: 't-glyph' }, icon(glyph)), label, labelExtra),
    icon('chevronRight')),
  h('span', { class: 't-val', 'data-flash': valueFlash }, rub(value)),
  h('span', { class: 't-sub' }, sub));
  const op = (sign) => h('span', { class: 'op', 'aria-hidden': 'true' }, sign);

  const revenueSub = empty ? forPeriod
    : hasReturns(t) ? h('span', { class: 'ret' }, `возвраты ${rub(-t.refunds)}`)
      : `${units(t.unitsSold)}, ${num(t.salesCount)} ${plural(t.salesCount, ['продажа', 'продажи', 'продаж'])}`;
  const resultCls = empty || t.profit === 0 ? 'is-zero' : loss ? 'is-loss' : 'is-profit';

  mount(sec,
    h('h2', { id: 'hTiles', class: 'sr-only' }, 'Итог за период'),
    h('div', { class: `tiles${empty ? ' is-empty' : ''}` },
      tile({ key: 'a:revenue', cls: `t-revenue${empty ? ' is-zero' : ''}`, kind: 'revenue', label: 'Выручка', glyph: 'income', value: t.revenue, valueFlash: 'revenue', sub: revenueSub }),
      op('−'),
      tile({
        key: 'a:cogs',
        cls: `t-cogs${empty ? ' is-zero' : ''}`,
        kind: 'cogs',
        label: 'Себестоимость',
        glyph: 'box',
        labelExtra: h('span', { class: 'tip' }, icon('info'), h('span', { class: 'tip-bubble', role: 'tooltip' }, FIFO_TIP)),
        value: t.cogs,
        valueFlash: 'cogs',
        sub: empty ? forPeriod : `по FIFO · ${pctOf(t.cogs, t.revenue)} выручки`,
      }),
      op('−'),
      tile({
        key: 'a:expenses', cls: `t-expenses${empty ? ' is-zero' : ''}`, kind: 'expenses', label: 'Расходы площадок', glyph: 'receipt', value: exp.total, valueFlash: 'expenses',
        sub: empty ? forPeriod : `${pctOf(exp.total, t.revenue)} выручки`,
      }),
      op('='),
      tile({
        key: 'a:profit',
        cls: `result ${resultCls}`,
        kind: 'profit',
        label: loss ? 'Убыток' : 'Прибыль',
        value: t.profit,
        valueFlash: 'profit',
        sub: empty ? forPeriod : h('span', { 'data-flash': 'margin' }, `маржа ${pct(t.margin)}`),
      }),
    ),
    stockStrip(st, open('stock')));
}

const STRIP_TOP = 3;

/**
 * «Деньги в товаре» — отдельной строкой под формулой: это снимок склада на дату, а не член расчёта прибыли.
 * Своя форма (полоса, а не плитка) и гамма себестоимости: деньги в товаре — это закупочная стоимость остатков.
 */
function stockStrip(st, onClick) {
  const items = [...(st.items ?? [])].filter((i) => i.qty > 0).sort((a, b) => b.value - a.value);
  const top = items.slice(0, STRIP_TOP);
  const rest = items.slice(STRIP_TOP);
  const restValue = rest.reduce((s, i) => s + i.value, 0);
  const where = filterParams().marketplace ? `склад общий для Ozon и WB, на ${dayMonth(st.asOf)}` : `остаток на ${dayMonth(st.asOf)}`;
  const parts = items.length
    ? [
      h('span', { class: 'ss-bar', 'aria-hidden': 'true' },
        top.map((i, n) => h('i', { class: `ss-seg ss-c${n}`, style: `flex-grow:${i.value}` })),
        restValue > 0 && h('i', { class: 'ss-seg ss-rest', style: `flex-grow:${restValue}` })),
      h('span', { class: 'ss-items' },
        top.map((i, n) => h('span', { class: 'ss-item' },
          h('i', { class: `ss-sw ss-c${n}` }),
          h('span', { class: 'ss-name' }, i.name),
          h('b', null, rub(i.value)),
          h('span', { class: 'ss-qty' }, units(i.qty)))),
        rest.length > 0 && h('span', { class: 'ss-item' },
          h('i', { class: 'ss-sw ss-rest' }),
          h('span', { class: 'ss-name' }, `ещё ${num(rest.length)} ${plural(rest.length, ['товар', 'товара', 'товаров'])}`),
          h('b', null, rub(restValue)))),
    ]
    : h('span', { class: 'ss-items ss-none' }, 'Склад пуст');
  return h('button', {
    type: 'button',
    class: 'stock-strip',
    'data-focus-key': 'b:value',
    'aria-label': `Деньги в товаре ${rub(st.totalValue)}, ${units(st.totalQty)}, ${where}. Открыть по партиям`,
    onClick,
  },
  h('span', { class: 'ss-head' },
    h('span', { class: 'ss-label' }, 'Деньги в товаре'),
    h('span', { class: 'ss-asof' }, where)),
  h('span', { class: 'ss-val' },
    h('span', { class: 'ss-num', 'data-flash': 'stockValue' }, rub(st.totalValue)),
    h('span', { class: 'ss-units', 'data-flash': 'stockQty' }, units(st.totalQty))),
  h('span', { class: 'ss-parts' }, parts),
  h('span', { class: 'ss-go' }, 'По партиям', icon('chevronRight')));
}

/**
 * Плашка пустого периода — ответ на «почему пусто»: где последние данные и одно действие, чтобы их показать.
 * Данных нет вообще — предложение загрузить или добавить.
 */
export function renderEmpty(sec, dash, meta) {
  if (!isEmptyDash(dash)) {
    sec.hidden = true;
    mount(sec);
    return;
  }
  const range = meta?.dataRange;
  const p = dash.period;
  const f = filterParams();
  sec.hidden = false;
  if (!range?.min) {
    mount(sec, h('div', { class: 'empty-note' },
      h('p', null, 'Операций пока нет. Загрузите их с площадок или добавьте вручную.'),
      h('div', { class: 'empty-acts' },
        h('button', { type: 'button', class: 'btn', onClick: () => actions.sync() }, icon('sync'), 'Загрузить'),
        h('button', { type: 'button', class: 'btn btn-primary', onClick: (e) => actions.openForm('sale', {}, e.currentTarget) }, icon('plus'), 'Добавить продажу'))));
    return;
  }
  const periodText = p?.from && p?.to ? periodTitle(p.from, p.to) : 'всё время';
  const filtered = f.productId || f.marketplace;
  const who = [f.productId && `«${productName(f.productId)}»`, f.marketplace && mpLabel(f.marketplace)].filter(Boolean).join(' на ');
  const insideData = p?.from && p.from <= range.max && p.to >= range.min;
  let text;
  let act;
  if (filtered && (insideData || !p?.from)) {
    // Период с данными, но фильтр товара или площадки их отсекает.
    text = `У ${who} нет операций за ${periodText}.`;
    act = h('button', { type: 'button', class: 'link', onClick: () => actions.setFilters({ productId: null, marketplace: null }) }, 'Показать все товары и площадки');
  } else if (state.receipts?.length) {
    // Продаж нет, но журнал показывает поступления за период — «операций нет» противоречило бы ему.
    text = `За ${periodText} продаж и расходов нет, только поступления: ${num(state.receipts.length)}.`;
    act = h('button', {
      type: 'button',
      class: 'link',
      onClick: () => {
        const tab = document.getElementById('tab-receipts');
        tab?.click();
        tab?.scrollIntoView({ block: 'center' });
      },
    }, 'Показать поступления');
  } else {
    const last = periodTitle(range.max, range.max);
    text = `За ${periodText} операций нет. Последние данные — за ${last}.`;
    act = h('button', {
      type: 'button',
      class: 'link',
      onClick: () => actions.setFilters({ preset: 'custom', from: range.min, to: range.max }),
    }, `Показать ${periodTitle(range.min, range.max)}`);
  }
  mount(sec, h('div', { class: 'empty-note', role: 'status' }, h('p', null, text), h('div', { class: 'empty-acts' }, act)));
}

// ─── Для шторок ────────────────────────────────────────────────────────────

const SEG = [
  { key: 'cogs', name: 'Себестоимость', cls: 'seg-cogs' },
  { key: 'commission', name: 'Комиссия', cls: 'seg-commission' },
  { key: 'logistics', name: 'Логистика', cls: 'seg-logistics' },
  { key: 'advertising', name: 'Реклама', cls: 'seg-advertising' },
  { key: 'other', name: 'Прочее', cls: 'seg-other' },
  { key: 'profit', name: 'Прибыль', cls: 'seg-profit' },
];

function structureValues(m) {
  const exp = m.expenses;
  return {
    cogs: m.cogs,
    commission: exp.commission,
    logistics: exp.logistics,
    advertising: exp.advertising,
    other: exp.other,
    profit: Math.max(0, m.profit),
  };
}

/** Полоса «куда ушла выручка»: себестоимость, статьи расходов, прибыль. Без подписей — их даёт легенда. */
export function revenueBar(m) {
  const values = structureValues(m);
  const costs = ['cogs', 'commission', 'logistics', 'advertising', 'other'].reduce((s, k) => s + Math.max(0, values[k]), 0);
  const scale = Math.max(m.revenue, costs) || 1;
  const segs = SEG.filter((s) => values[s.key] > 0).map((s) => h('i', {
    class: `bseg ${s.cls}`,
    style: `flex-grow:${(values[s.key] / scale).toFixed(5)}`,
    title: `${s.name} ${rub(values[s.key])}`,
  }));
  return h('div', { class: 'bar-wrap', 'aria-hidden': 'true' }, h('div', { class: 'bar' }, segs));
}

/** Легенда полосы одной строкой: только доли выручки (суммы — в формуле над ней). */
export function legend(m) {
  const values = structureValues(m);
  const loss = m.profit < 0;
  const items = SEG.filter((s) => s.key !== 'profit' && (values[s.key] !== 0 || s.key === 'cogs')).map((s) => h('span', { class: 'lg-item' },
    h('i', { class: `sw ${s.cls}` }), s.name, h('b', null, pctOf(Math.abs(values[s.key]), m.revenue))));
  items.push(h('span', { class: `lg-item${loss ? ' is-loss' : ''}` },
    h('i', { class: `sw ${loss ? 'sw-loss' : 'seg-profit'}` }), loss ? 'Убыток' : 'Прибыль', h('b', null, pctOf(Math.abs(m.profit), m.revenue))));
  return h('div', { class: 'legend' }, items);
}

/** Стопка партий товара в порядке списания FIFO: левая уйдёт первой и отмечена тёмным. */
export function batchStack(item) {
  const batches = (item.batches ?? []).filter((b) => b.qtyLeft > 0);
  if (!batches.length) return null;
  const next = batches[0];
  return [
    h('span', { class: 'stack', 'aria-hidden': 'true' },
      batches.map((b, n) => h('i', {
        class: `layer${n === 0 ? ' is-next' : ''}${b.returnId ? ' is-return' : ''}`,
        style: `flex-grow:${b.value}`,
        title: `${b.returnId ? 'Возврат' : 'Партия'} от ${dateShort(b.returnDate ?? b.receiptDate)}: ${units(b.qtyLeft)} × ${rub(b.unitCost)}`,
      }))),
    h('p', { class: 'stack-note' },
      `Первой спишется: ${next.returnId ? 'возврат' : 'партия'} от ${dateShort(next.returnDate ?? next.receiptDate)} по ${rub(next.unitCost, { exact: true })}`),
  ];
}
