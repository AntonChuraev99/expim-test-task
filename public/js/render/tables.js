// Карточка «Разбивка»: вкладки «Товары» / «Площадки» / «Расходы» — один и тот же итог в трёх разрезах.
// Для узких экранов рядом с таблицей рендерится списочная версия; какая видна — решает CSS.
import { h, icon, mount, mpTag } from '../dom.js';
import { actions, state, EXPENSE_KEYS, EXPENSE_NAMES, marketplaces, product, NO_PRODUCT } from '../store.js';
import { mpLabel, num, pct, pctOf, rub, units, plural } from '../../format.js';

const LIMIT = 10;

const COLS = [
  { key: 'name', label: 'Товар', cls: 'col-name' },
  { key: 'unitsSold', label: 'Продано, шт', cls: 'num col-units' },
  { key: 'revenue', label: 'Выручка', cls: 'num' },
  { key: 'cogs', label: 'Себестоимость', cls: 'num' },
  { key: 'expenses', label: 'Расходы', cls: 'num' },
  { key: 'profit', label: 'Прибыль', cls: 'num' },
  { key: 'margin', label: 'Маржа', cls: 'num col-margin' },
];

const TABS = [
  { key: 'products', name: 'Товары' },
  { key: 'marketplaces', name: 'Площадки' },
  { key: 'expenses', name: 'Расходы' },
];

const metricValue = (r, key) => {
  if (key === 'expenses') return r.expenses.total;
  if (key === 'margin') return r.margin ?? -Infinity;
  if (key === 'name') return r.displayName;
  return r[key];
};

const fmtMetric = (r, key) => {
  if (key === 'unitsSold') {
    // Выручка в строке нетто, поэтому рядом с проданными штуками видно, сколько вернулось.
    return r.returnedUnits
      ? h('span', { class: 'net' }, num(r.unitsSold), h('small', { class: 'net-note' }, `возврат ${num(r.returnedUnits)}`))
      : num(r.unitsSold);
  }
  if (key === 'margin') return h('span', { class: r.margin != null && r.margin < 0 ? 'is-loss' : '' }, pct(r.margin));
  return key === 'expenses' ? rub(r.expenses.total) : rub(r[key]);
};

const cellCls = (r, key) => {
  if (key === 'profit') return `cellbtn strong${r.profit < 0 ? ' is-loss' : ''}`;
  return 'cellbtn';
};

/** Подсказка прокрутки: маска справа, пока ряд вкладок не прокручен до конца. */
export function scrollHint(el) {
  const update = () => {
    const scrollable = el.scrollWidth > el.clientWidth + 1;
    el.classList.toggle('is-scrollable', scrollable);
    el.classList.toggle('at-end', !scrollable || el.scrollLeft + el.clientWidth >= el.scrollWidth - 1);
  };
  el.addEventListener('scroll', update, { passive: true });
  requestAnimationFrame(update);
  if (typeof ResizeObserver === 'function') new ResizeObserver(update).observe(el);
}

// ─── Разбивка ──────────────────────────────────────────────────────────────

export function renderBreakdown(sec, dash) {
  const tabEls = TABS.map((t) => h('button', {
    type: 'button',
    role: 'tab',
    id: `utab-${t.key}`,
    class: 'utab',
    'aria-selected': String(state.breakdown === t.key),
    'aria-controls': 'bdPanel',
    tabindex: state.breakdown === t.key ? '0' : '-1',
    onClick: () => switchTab(t.key),
  }, t.name));
  const tablist = h('div', { role: 'tablist', class: 'utabs', 'aria-label': 'Разбивка итога' }, tabEls);
  tablist.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const i = TABS.findIndex((t) => t.key === state.breakdown);
    const next = TABS[(i + (e.key === 'ArrowLeft' ? -1 : 1) + TABS.length) % TABS.length].key;
    switchTab(next);
    sec.querySelector(`#utab-${next}`)?.focus();
  });
  const panel = h('div', { id: 'bdPanel', role: 'tabpanel', 'aria-labelledby': `utab-${state.breakdown}` });

  function switchTab(key) {
    if (state.breakdown === key) return;
    state.breakdown = key;
    renderBreakdown(sec, dash);
    // Панель перерисована целиком — фокус переносим на новую активную вкладку, иначе он падает на body.
    sec.querySelector(`#utab-${key}`)?.focus();
  }

  mount(sec, h('h2', { id: 'hBreakdown', class: 'sr-only' }, 'Разбивка итога'), tablist, panel);
  scrollHint(tablist);
  if (state.breakdown === 'marketplaces') marketplacesPanel(panel, dash);
  else if (state.breakdown === 'expenses') mount(panel, expenseMatrix(dash) ?? h('p', { class: 'empty' }, 'За период расходов площадок нет'));
  else productsPanel(panel, dash);
}

// ─── Товары ────────────────────────────────────────────────────────────────

function productsPanel(panel, dash) {
  const rows = dash.byProduct.map((r) => {
    const p = r.productId == null ? null : product(r.productId);
    return { ...r, key: r.productId ?? NO_PRODUCT, displayName: r.productId == null ? 'Без товара' : (p?.name ?? r.name), sku: p?.sku ?? '' };
  });
  const ps = state.products;
  const lossCount = rows.filter((r) => r.profit < 0).length;
  if (lossCount === 0) ps.lossOnly = false;

  if (rows.length === 0) {
    mount(panel, h('p', { class: 'empty' }, 'За период нет продаж'));
    return;
  }

  // Поиск и фильтр убыточных нужны, только когда товаров больше, чем помещается в список.
  const tools = h('div', { class: 'tools bd-tools' });
  if (rows.length > LIMIT) {
    const input = h('input', {
      type: 'search',
      class: 'input search',
      placeholder: 'Найти товар или артикул',
      'aria-label': 'Найти товар или артикул',
      value: ps.query,
      onInput: (e) => {
        ps.query = e.target.value;
        drawRows();
      },
    });
    tools.append(
      h('button', {
        type: 'button',
        class: 'btn btn-icon search-toggle',
        'aria-label': 'Поиск товара',
        onClick: () => {
          tools.classList.toggle('search-open');
          if (tools.classList.contains('search-open')) input.focus();
        },
      }, icon('search')),
      input,
      lossCount > 0 && h('button', {
        type: 'button',
        class: `chip${ps.lossOnly ? ' on' : ''}`,
        'aria-pressed': String(ps.lossOnly),
        onClick: (e) => {
          ps.lossOnly = !ps.lossOnly;
          e.currentTarget.setAttribute('aria-pressed', String(ps.lossOnly));
          e.currentTarget.classList.toggle('on', ps.lossOnly);
          drawRows();
        },
      }, `Убыточные: ${lossCount}`),
    );
    if (ps.query) tools.classList.add('search-open');
  } else {
    ps.query = '';
    ps.lossOnly = false;
  }

  const tableBox = h('div', { class: 'tw ptable' });
  const listBox = h('div', { class: 'plist' });
  const footBox = h('div', { class: 'table-foot' });
  mount(panel, tools, tableBox, listBox, footBox);

  function drawRows() {
    const q = ps.query.trim().toLowerCase();
    let list = rows.filter((r) => (!ps.lossOnly || r.profit < 0)
      && (!q || r.displayName.toLowerCase().includes(q) || r.sku.toLowerCase().includes(q)));
    const dir = ps.dir === 'asc' ? 1 : -1;
    list = list.sort((a, b) => {
      const va = metricValue(a, ps.sort);
      const vb = metricValue(b, ps.sort);
      const c = typeof va === 'string' ? va.localeCompare(vb, 'ru') : va - vb;
      return c * dir || a.displayName.localeCompare(b.displayName, 'ru');
    });
    const filtered = list.length !== rows.length;
    const shown = ps.showAll ? list : list.slice(0, LIMIT);
    const totalLabel = !filtered && rows.length <= LIMIT ? 'Итого' : `Итого по ${rows.length} ${plural(rows.length, ['товару', 'товарам', 'товарам'])}`;

    mount(tableBox, productTable(shown, dash, totalLabel, drawRows));
    mount(listBox, productList(shown, dash, totalLabel, drawRows));
    if (shown.length === 0) {
      tableBox.querySelector('tbody').append(h('tr', null, h('td', { colspan: COLS.length, class: 'empty' }, 'Ничего не найдено')));
      listBox.prepend(h('p', { class: 'empty' }, 'Ничего не найдено'));
    }
    mount(footBox,
      list.length > LIMIT && h('button', {
        type: 'button',
        class: 'btn',
        onClick: () => {
          ps.showAll = !ps.showAll;
          drawRows();
        },
      }, ps.showAll ? `Свернуть до ${LIMIT}` : `Показать все ${list.length}`));
  }
  drawRows();
}

function openCell(productId, marketplace, focus) {
  return (e) => actions.openDetail('slice', { productId, marketplace, focus }, e.currentTarget);
}

function subRowsOf(dash, productId) {
  const order = marketplaces().map((m) => m.code);
  return dash.byProductMarketplace
    .filter((x) => x.productId === productId && x.marketplace)
    .sort((a, b) => order.indexOf(a.marketplace) - order.indexOf(b.marketplace));
}

function toggleExpand(key, redraw) {
  const ex = state.products.expanded;
  if (ex.has(key)) ex.delete(key);
  else ex.add(key);
  redraw();
  document.querySelector(`[data-focus-key="chev:${key}"]`)?.focus();
}

function totalsFoot(dash, totalLabel) {
  const t = dash.totals;
  return h('tfoot', null, h('tr', null,
    h('th', { scope: 'row', class: 'col-name' }, totalLabel),
    h('td', { class: 'num col-units' }, num(t.unitsSold)),
    h('td', { class: 'num' }, rub(t.revenue)),
    h('td', { class: 'num' }, rub(t.cogs)),
    h('td', { class: 'num' }, rub(t.expenses.total)),
    h('td', { class: `num${t.profit < 0 ? ' is-loss' : ''}` }, rub(t.profit)),
    h('td', { class: `num col-margin${t.margin != null && t.margin < 0 ? ' is-loss' : ''}` }, pct(t.margin)),
  ));
}

function productTable(shown, dash, totalLabel, redraw) {
  const ps = state.products;
  const thead = h('thead', null, h('tr', null, COLS.map((c) => {
    const active = ps.sort === c.key;
    return h('th', { scope: 'col', class: c.cls, 'aria-sort': active ? (ps.dir === 'asc' ? 'ascending' : 'descending') : 'none' },
      h('button', {
        type: 'button',
        class: `sortbtn${active ? ' active' : ''}`,
        onClick: () => {
          if (ps.sort === c.key) ps.dir = ps.dir === 'asc' ? 'desc' : 'asc';
          else {
            ps.sort = c.key;
            ps.dir = c.key === 'name' ? 'asc' : 'desc';
          }
          redraw();
          document.querySelector(`.ptable th .sortbtn[data-k="${c.key}"]`)?.focus();
        },
        'data-k': c.key,
      }, c.label, active && icon('chevronDown', ps.dir === 'asc' ? 'flip' : '')));
  })));

  const tbody = h('tbody');
  for (const r of shown) {
    const subs = r.productId == null ? [] : subRowsOf(dash, r.productId);
    const expanded = ps.expanded.has(r.key);
    tbody.append(h('tr', { class: 'prow' },
      h('th', { scope: 'row', class: 'col-name' },
        h('div', { class: 'pcell' },
          subs.length
            ? h('button', {
              type: 'button',
              class: `chev${expanded ? ' open' : ''}`,
              'aria-expanded': String(expanded),
              'aria-label': `По площадкам: ${r.displayName}`,
              'data-focus-key': `chev:${r.key}`,
              onClick: () => toggleExpand(r.key, redraw),
            }, icon('chevronRight'))
            : h('span', { class: 'chev-space' }),
          h('div', { class: 'pname' },
            h('span', { class: 'clamp2', title: r.displayName }, r.displayName),
            h('span', { class: 'sub' },
              h('span', { class: 'units-inline' }, `${units(r.unitsSold)}${r.sku ? ' · ' : ''}`),
              r.sku)))),
      COLS.slice(1).map((c) => h('td', { class: c.cls },
        h('button', {
          type: 'button',
          class: cellCls(r, c.key),
          'data-focus-key': `c:${r.key}:${c.key}`,
          onClick: openCell(r.key, undefined, c.key),
        }, fmtMetric(r, c.key)))),
    ));
    if (expanded) {
      for (const s of subs) {
        tbody.append(h('tr', { class: 'subrow' },
          h('th', { scope: 'row', class: 'col-name' }, mpTag(s.marketplace, mpLabel(s.marketplace))),
          COLS.slice(1).map((c) => h('td', { class: c.cls },
            h('button', {
              type: 'button',
              class: cellCls(s, c.key),
              'data-focus-key': `c:${r.key}:${s.marketplace}:${c.key}`,
              onClick: openCell(r.key, s.marketplace, c.key),
            }, fmtMetric(s, c.key)))),
        ));
      }
    }
  }

  return h('table', { class: 'tbl tbl-products' },
    h('caption', { class: 'sr-only' }, 'Прибыль по товарам'),
    thead, tbody, totalsFoot(dash, totalLabel));
}

function productList(shown, dash, totalLabel, redraw) {
  const ps = state.products;
  const ul = h('ul', { class: 'mlist' });
  for (const r of shown) {
    const subs = r.productId == null ? [] : subRowsOf(dash, r.productId);
    const expanded = ps.expanded.has(r.key);
    ul.append(h('li', { class: 'mitem' },
      h('div', { class: 'mrow1' },
        subs.length
          ? h('button', {
            type: 'button',
            class: `chev${expanded ? ' open' : ''}`,
            'aria-expanded': String(expanded),
            'aria-label': `По площадкам: ${r.displayName}`,
            onClick: () => toggleExpand(r.key, redraw),
          }, icon('chevronRight'))
          : h('span', { class: 'chev-space' }),
        h('span', { class: 'clamp2 mname' }, r.displayName),
        h('button', {
          type: 'button',
          class: `cellbtn strong${r.profit < 0 ? ' is-loss' : ''}`,
          onClick: openCell(r.key, undefined, 'profit'),
        }, rub(r.profit))),
      h('div', { class: 'mrow2' },
        h('button', { type: 'button', class: 'cellbtn', onClick: openCell(r.key, undefined, 'revenue') },
          `${units(r.unitsSold)} · выручка ${rub(r.revenue)}`),
        h('button', { type: 'button', class: 'cellbtn', onClick: openCell(r.key, undefined, 'margin') },
          h('span', { class: r.margin != null && r.margin < 0 ? 'is-loss' : '' }, `маржа ${pct(r.margin)}`))),
      expanded && h('ul', { class: 'msub' }, subs.map((s) => h('li', null,
        mpTag(s.marketplace, mpLabel(s.marketplace)),
        h('button', { type: 'button', class: 'cellbtn', onClick: openCell(r.key, s.marketplace, 'revenue') }, rub(s.revenue)),
        h('button', { type: 'button', class: `cellbtn strong${s.profit < 0 ? ' is-loss' : ''}`, onClick: openCell(r.key, s.marketplace, 'profit') }, rub(s.profit))))),
    ));
  }
  ul.append(h('li', { class: 'mitem mtotal' },
    h('span', null, totalLabel),
    h('span', { class: dash.totals.profit < 0 ? 'is-loss' : '' }, rub(dash.totals.profit))));
  return ul;
}

// ─── Площадки ──────────────────────────────────────────────────────────────

function mpRows(dash) {
  const order = marketplaces().map((m) => m.code);
  return [...dash.byMarketplace].sort((a, b) => order.indexOf(a.marketplace) - order.indexOf(b.marketplace));
}

/** Те же колонки, что у товаров; клик по ячейке — срез площадки. */
function marketplacesPanel(panel, dash) {
  const rows = mpRows(dash).filter((r) => r.salesCount !== 0 || r.revenue !== 0 || r.expenses.total !== 0);
  if (rows.length === 0) {
    mount(panel, h('p', { class: 'empty' }, 'За период нет продаж'));
    return;
  }
  const cell = (r, c) => h('td', { class: c.cls },
    h('button', {
      type: 'button',
      class: cellCls(r, c.key),
      'data-focus-key': `e:${r.marketplace}:${c.key}`,
      onClick: (e) => actions.openDetail('slice', { marketplace: r.marketplace, focus: c.key }, e.currentTarget),
    }, fmtMetric(r, c.key)));

  const table = h('table', { class: 'tbl tbl-products tbl-mp' },
    h('caption', { class: 'sr-only' }, 'Прибыль по площадкам'),
    h('thead', null, h('tr', null,
      h('th', { scope: 'col', class: 'col-name' }, 'Площадка'),
      COLS.slice(1).map((c) => h('th', { scope: 'col', class: c.cls }, c.label)))),
    h('tbody', null, rows.map((r) => h('tr', null,
      h('th', { scope: 'row', class: 'col-name' }, mpTag(r.marketplace, mpLabel(r.marketplace))),
      COLS.slice(1).map((c) => cell(r, c))))),
    totalsFoot(dash, 'Итого'));

  const list = h('ul', { class: 'mlist mp-narrow' },
    rows.map((r) => h('li', { class: 'mitem' },
      h('div', { class: 'mrow1' },
        h('span', { class: 'mname' }, mpTag(r.marketplace, mpLabel(r.marketplace))),
        h('button', {
          type: 'button',
          class: `cellbtn strong${r.profit < 0 ? ' is-loss' : ''}`,
          'data-focus-key': `e:${r.marketplace}:profit`,
          onClick: (e) => actions.openDetail('slice', { marketplace: r.marketplace, focus: 'profit' }, e.currentTarget),
        }, rub(r.profit))),
      h('div', { class: 'mrow2' },
        h('span', null, `${units(r.unitsSold)} · выручка ${rub(r.revenue)}`),
        h('span', { class: r.margin != null && r.margin < 0 ? 'is-loss' : '' }, `маржа ${pct(r.margin)}`)))),
    h('li', { class: 'mitem mtotal' },
      h('span', null, 'Итого'),
      h('span', { class: dash.totals.profit < 0 ? 'is-loss' : '' }, rub(dash.totals.profit))));

  mount(panel, h('div', { class: 'tw mp-wide' }, table), list);
}

// ─── Расходы: статья × площадка ────────────────────────────────────────────

/**
 * Матрица расходов без заливки: строки — площадки, колонки — статьи. Узкая версия транспонирована.
 * «Прочее» — только если не ноль хоть у одной площадки. Null — расходов нет.
 */
export function expenseMatrix(dash, { focusPrefix = 'd' } = {}) {
  const rows = mpRows(dash);
  if (rows.length === 0 || rows.every((r) => r.expenses.total === 0)) return null;
  const keys = EXPENSE_KEYS.filter((k) => k !== 'other' || rows.some((r) => r.expenses.other !== 0));
  const cell = (r, k) => {
    const v = r.expenses[k];
    if (v === 0) return h('span', { class: 'xm-zero', 'aria-label': `${EXPENSE_NAMES[k]}: нет` }, '—');
    return h('button', {
      type: 'button',
      class: 'cellbtn',
      'aria-label': `${mpLabel(r.marketplace)}, ${EXPENSE_NAMES[k]} ${rub(v)}`,
      'data-focus-key': `${focusPrefix}:${r.marketplace}:${k}`,
      onClick: (e) => actions.openDetail('expenses', { marketplace: r.marketplace, category: k }, e.currentTarget),
    }, rub(v));
  };
  const totalBtn = (r) => h('button', {
    type: 'button',
    class: 'cellbtn strong',
    'data-focus-key': `${focusPrefix}:${r.marketplace}:total`,
    onClick: (e) => actions.openDetail('expenses', { marketplace: r.marketplace }, e.currentTarget),
  }, rub(r.expenses.total));
  const t = dash.totals;

  const table = h('table', { class: 'tbl tbl-xm' },
    h('caption', { class: 'sr-only' }, 'Расходы площадок по статьям'),
    h('thead', null, h('tr', null,
      h('th', { scope: 'col' }, 'Площадка'),
      keys.map((k) => h('th', { scope: 'col', class: 'num' }, EXPENSE_NAMES[k])),
      h('th', { scope: 'col', class: 'num' }, 'Всего'),
      h('th', { scope: 'col', class: 'num' }, 'Доля выручки'))),
    h('tbody', null, rows.map((r) => h('tr', null,
      h('th', { scope: 'row' }, mpTag(r.marketplace, mpLabel(r.marketplace))),
      keys.map((k) => h('td', { class: 'num' }, cell(r, k))),
      h('td', { class: 'num' }, totalBtn(r)),
      h('td', { class: 'num' }, pctOf(r.expenses.total, r.revenue))))),
    h('tfoot', null, h('tr', null,
      h('th', { scope: 'row' }, 'Итого'),
      keys.map((k) => h('td', { class: 'num' }, rub(t.expenses[k]))),
      h('td', { class: 'num' }, rub(t.expenses.total)),
      h('td', { class: 'num' }, pctOf(t.expenses.total, t.revenue)))),
  );

  // Транспонированная матрица для узких экранов: строки — статьи, колонки — площадки.
  const tableT = h('table', { class: 'tbl tbl-xm tbl-xm-t' },
    h('caption', { class: 'sr-only' }, 'Расходы площадок по статьям'),
    h('thead', null, h('tr', null, h('td'), rows.map((r) => h('th', { scope: 'col', class: 'num' }, mpTag(r.marketplace, mpLabel(r.marketplace)))))),
    h('tbody', null,
      keys.map((k) => h('tr', null, h('th', { scope: 'row' }, EXPENSE_NAMES[k]), rows.map((r) => h('td', { class: 'num' }, cell(r, k))))),
      h('tr', { class: 'row-total' }, h('th', { scope: 'row' }, 'Всего'), rows.map((r) => h('td', { class: 'num' }, totalBtn(r)))),
      h('tr', null, h('th', { scope: 'row' }, 'Доля выручки'), rows.map((r) => h('td', { class: 'num muted' }, pctOf(r.expenses.total, r.revenue))))),
  );

  return [h('div', { class: 'tw xm-wide' }, table), h('div', { class: 'tw xm-narrow' }, tableT)];
}
