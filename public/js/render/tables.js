// C «Прибыль по товарам», D «Расходы площадок», E «По площадкам».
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
const SORT_NAMES = { name: 'названию', unitsSold: 'продажам, шт', revenue: 'выручке', cogs: 'себестоимости', expenses: 'расходам', profit: 'прибыли', margin: 'марже' };

const metricValue = (r, key) => {
  if (key === 'expenses') return r.expenses.total;
  if (key === 'margin') return r.margin ?? -Infinity;
  if (key === 'name') return r.displayName;
  return r[key];
};

const fmtMetric = (r, key) => (key === 'unitsSold' ? num(r.unitsSold) : key === 'expenses' ? rub(r.expenses.total) : rub(r[key]));

// ─── C. Прибыль по товарам ─────────────────────────────────────────────────

export function renderC(sec, dash) {
  const rows = dash.byProduct.map((r) => {
    const p = r.productId == null ? null : product(r.productId);
    return { ...r, key: r.productId ?? NO_PRODUCT, displayName: r.productId == null ? 'Без товара' : (p?.name ?? r.name), sku: p?.sku ?? '' };
  });
  const ps = state.products;
  const lossCount = rows.filter((r) => r.profit < 0).length;
  if (lossCount === 0) ps.lossOnly = false;

  const head = h('div', { class: 'sec-head' }, h('h2', { id: 'hC' }, 'Прибыль по товарам'));
  if (rows.length === 0) {
    mount(sec, head, h('p', { class: 'empty' }, 'За период нет продаж'));
    return;
  }

  const tools = h('div', { class: 'tools' });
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
    );
    if (ps.query) tools.classList.add('search-open');
  }
  tools.append(h('button', {
    type: 'button',
    class: `chip${ps.lossOnly ? ' on' : ''}`,
    'aria-pressed': String(ps.lossOnly),
    disabled: lossCount === 0,
    onClick: (e) => {
      ps.lossOnly = !ps.lossOnly;
      e.currentTarget.setAttribute('aria-pressed', String(ps.lossOnly));
      e.currentTarget.classList.toggle('on', ps.lossOnly);
      drawRows();
    },
  }, lossCount === 0 ? 'Убыточных нет' : `Убыточные: ${lossCount}`));

  const tableBox = h('div', { class: 'tw ptable' });
  const listBox = h('div', { class: 'plist' });
  const footBox = h('div', { class: 'table-foot' });
  mount(sec, h('div', { class: 'sec-head' }, head.firstChild, tools), tableBox, listBox, footBox);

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
    const maxM = Math.max(0.0001, ...rows.map((r) => Math.abs(r.margin ?? 0)));
    const totalLabel = !filtered && rows.length <= LIMIT ? 'Итого' : `Итого по ${rows.length} ${plural(rows.length, ['товару', 'товарам', 'товарам'])}`;

    mount(tableBox, productTable(shown, dash, maxM, totalLabel, drawRows));
    mount(listBox, productList(shown, dash, maxM, totalLabel, drawRows));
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
      }, ps.showAll ? `Свернуть до ${LIMIT}` : `Показать все ${list.length}`),
      h('span', { class: 'muted sort-note' }, `Сортировка по ${SORT_NAMES[ps.sort]}, ${ps.dir === 'desc' ? 'от большей' : 'от меньшей'}`),
    );
  }
  drawRows();
}

function openCell(productId, marketplace, focus) {
  return (e) => actions.openDetail('slice', { productId, marketplace, focus }, e.currentTarget);
}

function marginCell(r, maxM) {
  const w = r.margin == null ? 0 : (Math.abs(r.margin) / maxM) * 100;
  return [
    h('span', { class: r.margin != null && r.margin < 0 ? 'is-loss' : '' }, pct(r.margin)),
    r.margin != null && h('span', { class: 'mbar', 'aria-hidden': 'true' },
      h('i', { class: r.margin < 0 ? 'neg' : '', style: `width:${Math.max(4, w).toFixed(0)}%` })),
  ];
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

function productTable(shown, dash, maxM, totalLabel, redraw) {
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
      }, c.label, active && icon(ps.dir === 'asc' ? 'chevronDown' : 'chevronDown', ps.dir === 'asc' ? 'flip' : '')));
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
          class: `cellbtn${c.key === 'profit' && r.profit < 0 ? ' is-loss' : ''}`,
          'data-focus-key': `c:${r.key}:${c.key}`,
          onClick: openCell(r.key, undefined, c.key),
        }, c.key === 'margin' ? marginCell(r, maxM) : fmtMetric(r, c.key)))),
    ));
    if (expanded) {
      for (const s of subs) {
        tbody.append(h('tr', { class: 'subrow' },
          h('th', { scope: 'row', class: 'col-name' }, mpTag(s.marketplace, mpLabel(s.marketplace))),
          COLS.slice(1).map((c) => h('td', { class: c.cls },
            h('button', {
              type: 'button',
              class: `cellbtn${c.key === 'profit' && s.profit < 0 ? ' is-loss' : ''}`,
              'data-focus-key': `c:${r.key}:${s.marketplace}:${c.key}`,
              onClick: openCell(r.key, s.marketplace, c.key),
            }, c.key === 'margin' ? marginCell(s, maxM) : fmtMetric(s, c.key)))),
        ));
      }
    }
  }

  const t = dash.totals;
  const tfoot = h('tfoot', null, h('tr', null,
    h('th', { scope: 'row', class: 'col-name' }, totalLabel),
    h('td', { class: 'num col-units' }, num(t.unitsSold)),
    h('td', { class: 'num' }, rub(t.revenue)),
    h('td', { class: 'num' }, rub(t.cogs)),
    h('td', { class: 'num' }, rub(t.expenses.total)),
    h('td', { class: `num${t.profit < 0 ? ' is-loss' : ''}` }, rub(t.profit)),
    h('td', { class: 'num col-margin' }, pct(t.margin)),
  ));

  return h('table', { class: 'tbl tbl-products' },
    h('caption', { class: 'sr-only' }, 'Прибыль по товарам'),
    thead, tbody, tfoot);
}

function productList(shown, dash, maxM, totalLabel, redraw) {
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
        h('button', { type: 'button', class: 'cellbtn muted', onClick: openCell(r.key, undefined, 'revenue') },
          `Выручка ${rub(r.revenue)} · ${units(r.unitsSold)}`),
        h('button', { type: 'button', class: 'cellbtn', onClick: openCell(r.key, undefined, 'margin') }, marginCell(r, maxM))),
      expanded && h('ul', { class: 'msub' }, subs.map((s) => h('li', null,
        mpTag(s.marketplace, mpLabel(s.marketplace)),
        h('button', { type: 'button', class: 'cellbtn muted', onClick: openCell(r.key, s.marketplace, 'revenue') }, rub(s.revenue)),
        h('button', { type: 'button', class: `cellbtn${s.profit < 0 ? ' is-loss' : ''}`, onClick: openCell(r.key, s.marketplace, 'profit') }, rub(s.profit))))),
    ));
  }
  ul.append(h('li', { class: 'mitem mtotal' },
    h('span', null, totalLabel),
    h('span', { class: dash.totals.profit < 0 ? 'is-loss' : '' }, rub(dash.totals.profit))));
  return ul;
}

// ─── D. Расходы площадок ───────────────────────────────────────────────────

function mpRows(dash) {
  const order = marketplaces().map((m) => m.code);
  return [...dash.byMarketplace].sort((a, b) => order.indexOf(a.marketplace) - order.indexOf(b.marketplace));
}

export function renderD(sec, dash) {
  const t = dash.totals;
  const rows = mpRows(dash);
  const head = h('div', { class: 'sec-head' },
    h('h2', { id: 'hD' }, 'Расходы площадок'),
    h('span', { class: 'sec-note' }, `${rub(t.expenses.total)} · ${pctOf(t.expenses.total, t.revenue)} выручки`));
  if (rows.length === 0 || rows.every((r) => r.expenses.total === 0)) {
    if (t.expenses.total === 0) head.lastChild.remove();
    mount(sec, head, h('p', { class: 'empty' }, t.salesCount === 0 ? 'За период нет продаж' : 'За период расходов площадок нет'));
    return;
  }
  const max = Math.max(1, ...rows.flatMap((r) => EXPENSE_KEYS.map((k) => r.expenses[k])));
  const cell = (r, k) => {
    const v = r.expenses[k];
    if (v === 0) return h('span', { class: 'heat-zero', 'aria-label': `${EXPENSE_NAMES[k]}: нет` }, '—');
    const a = 0.08 + 0.42 * (Math.max(0, v) / max);
    return h('button', {
      type: 'button',
      class: 'heat',
      style: `--a:${a.toFixed(3)}`,
      'aria-label': `${mpLabel(r.marketplace)}, ${EXPENSE_NAMES[k]} ${rub(v)}`,
      'data-focus-key': `d:${r.marketplace}:${k}`,
      onClick: (e) => actions.openDetail('expenses', { marketplace: r.marketplace, category: k }, e.currentTarget),
    }, rub(v));
  };
  const totalBtn = (r) => h('button', {
    type: 'button',
    class: 'cellbtn strong',
    'data-focus-key': `d:${r.marketplace}:total`,
    onClick: (e) => actions.openDetail('expenses', { marketplace: r.marketplace }, e.currentTarget),
  }, rub(r.expenses.total));

  const table = h('table', { class: 'tbl tbl-heat' },
    h('caption', { class: 'sr-only' }, 'Расходы площадок по статьям'),
    h('thead', null, h('tr', null,
      h('td'),
      EXPENSE_KEYS.map((k) => h('th', { scope: 'col', class: 'num' }, EXPENSE_NAMES[k])),
      h('th', { scope: 'col', class: 'num' }, 'Всего'),
      h('th', { scope: 'col', class: 'num' }, 'Доля выручки'))),
    h('tbody', null, rows.map((r) => h('tr', null,
      h('th', { scope: 'row' }, mpTag(r.marketplace, mpLabel(r.marketplace))),
      EXPENSE_KEYS.map((k) => h('td', { class: 'num' }, cell(r, k))),
      h('td', { class: 'num' }, totalBtn(r)),
      h('td', { class: 'num' }, pctOf(r.expenses.total, r.revenue))))),
  );

  // Транспонированная матрица для узких экранов: строки — статьи, колонки — площадки.
  const tableT = h('table', { class: 'tbl tbl-heat tbl-heat-t' },
    h('caption', { class: 'sr-only' }, 'Расходы площадок по статьям'),
    h('thead', null, h('tr', null, h('td'), rows.map((r) => h('th', { scope: 'col', class: 'num' }, mpTag(r.marketplace, mpLabel(r.marketplace)))))),
    h('tbody', null,
      EXPENSE_KEYS.map((k) => h('tr', null, h('th', { scope: 'row' }, EXPENSE_NAMES[k]), rows.map((r) => h('td', { class: 'num' }, cell(r, k))))),
      h('tr', { class: 'row-total' }, h('th', { scope: 'row' }, 'Всего'), rows.map((r) => h('td', { class: 'num' }, totalBtn(r)))),
      h('tr', null, h('th', { scope: 'row' }, 'Доля выручки'), rows.map((r) => h('td', { class: 'num muted' }, pctOf(r.expenses.total, r.revenue))))),
  );

  mount(sec, head, h('div', { class: 'tw heat-wide' }, table), h('div', { class: 'tw heat-narrow' }, tableT));
}

// ─── E. По площадкам ───────────────────────────────────────────────────────

export function renderE(sec, dash) {
  const rows = mpRows(dash);
  const head = h('div', { class: 'sec-head' }, h('h2', { id: 'hE' }, 'По площадкам'));
  if (rows.length === 0 || rows.every((r) => r.salesCount === 0 && r.revenue === 0)) {
    mount(sec, head, h('p', { class: 'empty' }, 'За период нет продаж'));
    return;
  }
  const btn = (r, kind, text, cls = '') => h('button', {
    type: 'button',
    class: `cellbtn ${cls}`.trim(),
    'data-focus-key': `e:${r.marketplace}:${kind}`,
    onClick: (e) => actions.openDetail(kind, { marketplace: r.marketplace }, e.currentTarget),
  }, text);
  mount(sec, head, h('div', { class: 'tw' }, h('table', { class: 'tbl tbl-mp' },
    h('caption', { class: 'sr-only' }, 'Выручка и прибыль по площадкам'),
    h('thead', null, h('tr', null,
      h('th', { scope: 'col' }, h('span', { class: 'sr-only' }, 'Площадка')),
      h('th', { scope: 'col', class: 'num' }, 'Выручка'),
      h('th', { scope: 'col', class: 'num' }, 'Прибыль'),
      h('th', { scope: 'col', class: 'num' }, 'Маржа'))),
    h('tbody', null, rows.map((r) => h('tr', null,
      h('th', { scope: 'row' }, mpTag(r.marketplace, mpLabel(r.marketplace))),
      h('td', { class: 'num' }, btn(r, 'revenue', rub(r.revenue))),
      h('td', { class: 'num' }, btn(r, 'profit', rub(r.profit), r.profit < 0 ? 'is-loss' : '')),
      h('td', { class: 'num' }, btn(r, 'profit', pct(r.margin), r.margin != null && r.margin < 0 ? 'is-loss' : ''))))),
  )));
}
