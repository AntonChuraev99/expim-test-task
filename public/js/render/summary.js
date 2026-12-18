// Предупреждения, блок A «Прибыль за период» и блок B «Деньги в остатках».
import { h, icon, mount } from '../dom.js';
import { actions, EXPENSE_KEYS, EXPENSE_NAMES, filterParams, productName } from '../store.js';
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
  const byMp = new Map();
  for (const w of warnings.filter((x) => x.type === 'unmatched')) {
    if (!byMp.has(w.marketplace)) byMp.set(w.marketplace, []);
    byMp.get(w.marketplace).push(w);
  }
  for (const [mp, list] of byMp) {
    const n = list.length;
    const skus = [...new Set(list.map((w) => w.externalSku).filter(Boolean))];
    const lead = n % 10 === 1 && n % 100 !== 11 ? 'Не распознана' : 'Не распознано';
    const skuText = skus.length === 0
      ? 'артикул не указан.'
      : skus.length === 1
        ? `артикул ${skus[0]} не привязан к товару.`
        : `артикулы ${skus.join(', ')} не привязаны к товарам.`;
    items.push(warnItem(
      [h('b', null, `${lead} ${n} ${plural(n, ['операция', 'операции', 'операций'])} ${mpLabel(mp)}:`), ` ${skuText}`],
      [h('button', { type: 'button', class: 'link', onClick: (e) => actions.openDetail('unmatched', { marketplace: mp }, e.currentTarget) }, 'Подробнее')],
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
    h('div', { class: 'warn' }, items[0], restBox, more),
  );
}

function warnItem(text, acts) {
  return h('div', { class: 'warn-item' },
    icon('warn', 'warn-ico'),
    h('p', { class: 'warn-text' }, text),
    h('div', { class: 'warn-acts' }, acts),
  );
}

// ─── A. Прибыль за период ──────────────────────────────────────────────────

export function contextText() {
  const f = filterParams();
  const mp = f.marketplace ? mpLabel(f.marketplace) : 'Ozon и WB';
  const prod = f.productId ? productName(f.productId) : 'все товары';
  return `${mp}, ${prod}`;
}

function periodPhrase(period) {
  return period?.from && period?.to ? periodTitle(period.from, period.to) : 'всё время';
}

export function renderA(sec, dash) {
  const t = dash.totals;
  const exp = t.expenses;
  const isEmpty = t.salesCount === 0 && exp.total === 0 && t.revenue === 0;
  const loss = t.profit < 0;
  const open = (kind, opts = {}) => (e) => actions.openDetail(kind, opts, e.currentTarget);

  const head = h('div', { class: 'sec-head' },
    h('h2', { id: 'hA' }, `Прибыль за ${periodPhrase(dash.period)}`),
    h('span', { class: 'sec-note' }, contextText()),
  );

  const hero = h('div', { class: 'hero-row' },
    h('button', {
      type: 'button',
      class: `hero cellbtn${loss ? ' is-loss' : ''}`,
      'data-flash': 'profit',
      'data-focus-key': 'a:profit',
      'aria-label': `Прибыль ${rub(t.profit)}, открыть расчёт`,
      onClick: open('profit'),
    }, rub(t.profit)),
    h('span', { class: `pill ${t.margin == null ? '' : t.margin < 0 ? 'neg' : 'pos'}`, 'data-flash': 'margin' },
      loss ? `убыток · маржа ${pct(t.margin)}` : `маржа ${pct(t.margin)}`),
    h('span', { class: 'muted' }, `${units(t.unitsSold)} · ${num(t.salesCount)} ${plural(t.salesCount, ['продажа', 'продажи', 'продаж'])}`),
  );

  if (isEmpty) {
    mount(sec, head, hero, h('div', { class: 'empty-a' },
      h('p', null, `За ${periodPhrase(dash.period)} продаж нет.`),
      h('div', { class: 'empty-acts' },
        h('button', { type: 'button', class: 'btn', onClick: () => actions.setFilters({ preset: 'all' }) }, 'Показать всё время'),
        h('button', { type: 'button', class: 'btn btn-ghost', onClick: (e) => actions.openForm('sale', {}, e.currentTarget) }, icon('plus'), 'Добавить продажу'),
      ),
    ));
    return;
  }

  const revLine = h('div', { class: 'rev-line' },
    h('span', null, 'Выручка ',
      h('button', { type: 'button', class: 'cellbtn strong', 'data-flash': 'revenue', 'data-focus-key': 'a:revenue', onClick: open('revenue') }, rub(t.revenue)),
      ' распределилась так'),
    h('button', { type: 'button', class: 'link', onClick: open('revenue') }, 'Все продажи'),
  );

  mount(sec, head, hero, revLine, revenueBar(t), legend(t));
}

const SEG = [
  { key: 'cogs', name: 'Себестоимость', cls: 'seg-cogs' },
  { key: 'commission', name: 'Комиссия', cls: 'seg-commission' },
  { key: 'logistics', name: 'Логистика', cls: 'seg-logistics' },
  { key: 'advertising', name: 'Реклама', cls: 'seg-advertising' },
  { key: 'other', name: 'Прочее', cls: 'seg-other' },
  { key: 'profit', name: 'Прибыль', cls: 'seg-profit' },
];

/** Полоса «куда ушла выручка»: себестоимость, статьи расходов, прибыль. При убытке — отметка выручки и штриховка. */
function revenueBar(t) {
  const exp = t.expenses;
  const values = {
    cogs: t.cogs,
    commission: exp.commission,
    logistics: exp.logistics,
    advertising: exp.advertising,
    other: exp.other,
    profit: Math.max(0, t.profit),
  };
  const costs = Math.max(0, t.cogs) + Math.max(0, exp.commission) + Math.max(0, exp.logistics)
    + Math.max(0, exp.advertising) + Math.max(0, exp.other);
  const scale = Math.max(t.revenue, costs) || 1;
  const segs = SEG.filter((s) => values[s.key] > 0).map((s) => {
    const kind = s.key === 'cogs' ? ['cogs', {}] : s.key === 'profit' ? ['profit', {}] : ['expenses', { category: s.key }];
    return h('button', {
      type: 'button',
      class: `bseg ${s.cls}`,
      style: `flex-grow:${(values[s.key] / scale).toFixed(5)}`,
      'aria-label': `${s.name} ${rub(values[s.key])}`,
      title: `${s.name} ${rub(values[s.key])}`,
      'data-focus-key': `bar:${s.key}`,
      onClick: (e) => actions.openDetail(kind[0], kind[1], e.currentTarget),
    });
  });
  const wrap = h('div', { class: `bar-wrap${t.profit < 0 ? ' is-loss' : ''}` }, h('div', { class: 'bar' }, segs));
  if (t.profit < 0) {
    const at = (Math.max(0, t.revenue) / scale) * 100;
    wrap.append(
      h('div', { class: 'bar-hatch', style: `left:${at}%`, 'aria-hidden': 'true' }),
      h('div', { class: `bar-mark${at < 15 ? ' mark-start' : ''}`, style: `left:${at}%`, 'aria-hidden': 'true' }, h('span', null, 'выручка')),
      h('div', { class: 'bar-loss-label' }, `Убыток ${rub(t.profit)}`),
    );
  }
  return wrap;
}

function legend(t) {
  const exp = t.expenses;
  const open = (kind, opts = {}) => (e) => actions.openDetail(kind, opts, e.currentTarget);
  const loss = t.profit < 0;

  const cogs = h('div', { class: 'lg-col' },
    h('button', { type: 'button', class: 'lg-item', 'aria-describedby': 'fifoTip', 'data-focus-key': 'lg:cogs', onClick: open('cogs') },
      h('span', { class: 'lg-name' }, h('i', { class: 'sw seg-cogs' }), 'Себестоимость FIFO',
        h('span', { class: 'tip', title: FIFO_TIP }, icon('info'), h('span', { class: 'tip-bubble', role: 'tooltip', id: 'fifoTip' }, FIFO_TIP))),
      h('span', { class: 'lg-val' }, h('b', { 'data-flash': 'cogs' }, rub(t.cogs)), h('small', null, pctOf(t.cogs, t.revenue)))),
  );

  const subs = EXPENSE_KEYS.filter((k) => k !== 'other' || exp.other !== 0).map((k) => h('button', {
    type: 'button',
    class: 'lg-sub',
    'data-focus-key': `lg:${k}`,
    onClick: open('expenses', { category: k }),
  }, h('span', { class: 'lg-name' }, h('i', { class: `sw seg-${k}` }), EXPENSE_NAMES[k]), h('span', { class: 'lg-subval' }, rub(exp[k]))));

  const expenses = h('div', { class: 'lg-col' },
    h('button', { type: 'button', class: 'lg-item', 'data-focus-key': 'lg:expenses', onClick: open('expenses') },
      h('span', { class: 'lg-name' }, h('i', { class: 'sw sw-exp' }), 'Расходы площадок'),
      h('span', { class: 'lg-val' }, h('b', { 'data-flash': 'expenses' }, rub(exp.total)), h('small', null, pctOf(exp.total, t.revenue)))),
    h('div', { class: 'lg-subs' }, subs),
  );

  const profit = h('div', { class: 'lg-col' },
    h('button', { type: 'button', class: `lg-item ${loss ? 'is-loss' : 'is-profit'}`, 'data-focus-key': 'lg:profit', onClick: open('profit') },
      h('span', { class: 'lg-name' }, h('i', { class: `sw ${loss ? 'sw-loss' : 'seg-profit'}` }), loss ? 'Убыток' : 'Прибыль'),
      h('span', { class: 'lg-val' }, h('b', null, rub(t.profit)), h('small', null, pct(t.margin)))),
  );

  return h('div', { class: 'legend' }, cogs, expenses, profit);
}

// ─── B. Деньги в остатках ──────────────────────────────────────────────────

export function renderB(sec, dash) {
  const st = dash.stock;
  const items = st.items.filter((i) => i.qty > 0).sort((a, b) => b.value - a.value);
  const maxV = items[0]?.value || 1;
  const mpSelected = Boolean(filterParams().marketplace);

  const head = h('div', { class: 'sec-head' },
    h('h2', { id: 'hB' }, 'Деньги в остатках'),
    h('span', { class: 'sec-note' }, `на ${dayMonth(st.asOf)}`),
  );
  const big = h('div', { class: 'big-row' },
    h('button', {
      type: 'button',
      class: 'big cellbtn',
      'data-flash': 'stockValue',
      'data-focus-key': 'b:value',
      'aria-label': `Деньги в остатках ${rub(st.totalValue)}, открыть по партиям`,
      onClick: (e) => actions.openDetail('stock', {}, e.currentTarget),
    }, rub(st.totalValue)),
    h('span', { class: 'muted', 'data-flash': 'stockQty' }, units(st.totalQty)),
  );

  if (items.length === 0) {
    mount(sec, head, big, h('p', { class: 'muted stock-empty' }, 'Все партии проданы. ',
      h('button', { type: 'button', class: 'link', onClick: (e) => actions.openForm('receipt', {}, e.currentTarget) }, '+ Добавить поступление')),
    stockNote(mpSelected));
    return;
  }

  const rows = items.slice(0, 5).map((i) => h('li', null, h('button', {
    type: 'button',
    class: 'stock-row',
    'data-focus-key': `b:${i.productId}`,
    onClick: (e) => actions.openDetail('stock', { productId: i.productId }, e.currentTarget),
  },
  h('span', { class: 'stock-name', title: i.name }, i.name),
  h('span', { class: 'stock-val' }, rub(i.value)),
  h('span', { class: 'stock-bar', 'aria-hidden': 'true' }, h('i', { style: `width:${Math.max(2, (i.value / maxV) * 100).toFixed(1)}%` })),
  h('span', { class: 'stock-qty' }, units(i.qty)))));

  mount(sec, head, big,
    h('ol', { class: 'stock-list' }, rows),
    items.length > 3 && h('button', {
      type: 'button',
      class: 'link stock-all',
      onClick: (e) => actions.openDetail('stock', {}, e.currentTarget),
    }, `Все остатки: ${items.length} ${plural(items.length, ['товар', 'товара', 'товаров'])}`),
    stockNote(mpSelected),
  );
}

function stockNote(mpSelected) {
  return h('p', { class: 'note' }, mpSelected ? 'Фильтр площадки к остаткам не применяется: склад общий.' : 'Склад общий для Ozon и WB.');
}
