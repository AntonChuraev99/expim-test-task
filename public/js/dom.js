// Мини-хелперы DOM. Данные (имена товаров, тексты ошибок) попадают в DOM только как текст, без innerHTML.

/**
 * h('button', { class: 'btn', onClick }, 'Текст', child)
 * Атрибуты: class, style (строка), dataset (объект), on<Event> — обработчик, html — только для статичных иконок.
 * false/null/undefined пропускаются, true — пустой атрибут.
 */
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k === 'html') el.innerHTML = v;
      else if (k === 'value') el.value = v;
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  append(el, children);
  return el;
}

export function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

/** Заменить содержимое элемента. */
export function mount(el, ...children) {
  el.replaceChildren();
  return append(el, children);
}

/** Иконка из статичного набора ниже. */
export function icon(name, cls = '') {
  const span = document.createElement('span');
  span.className = `ico ${cls}`.trim();
  span.setAttribute('aria-hidden', 'true');
  span.innerHTML = ICONS[name] ?? '';
  return span;
}

const svg = (body, vb = '0 0 16 16') =>
  `<svg viewBox="${vb}" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

export const ICONS = {
  sync: svg('<path d="M13.5 6.5A5.5 5.5 0 0 0 3.2 4.6M2.5 9.5a5.5 5.5 0 0 0 10.3 1.9"/><path d="M3 2v3h3M13 14v-3h-3"/>'),
  plus: svg('<path d="M8 3v10M3 8h10"/>'),
  more: svg('<circle cx="3.5" cy="8" r="1" fill="currentColor" stroke="none"/><circle cx="8" cy="8" r="1" fill="currentColor" stroke="none"/><circle cx="12.5" cy="8" r="1" fill="currentColor" stroke="none"/>'),
  chevronDown: svg('<path d="M4.5 6.5 8 10l3.5-3.5"/>'),
  chevronRight: svg('<path d="M6.5 4.5 10 8l-3.5 3.5"/>'),
  close: svg('<path d="M4 4l8 8M12 4l-8 8"/>'),
  back: svg('<path d="M13 8H3M7 4 3 8l4 4"/>'),
  warn: svg('<path d="M8 2.2 14.5 13.5h-13L8 2.2Z"/><path d="M8 6.5v3.2"/><circle cx="8" cy="11.6" r=".5" fill="currentColor"/>'),
  calendar: svg('<rect x="2.5" y="3.5" width="11" height="10" rx="1.5"/><path d="M2.5 6.5h11M5.5 2v3M10.5 2v3"/>'),
  info: svg('<circle cx="8" cy="8" r="6"/><path d="M8 7.2v4"/><circle cx="8" cy="5" r=".5" fill="currentColor"/>'),
  check: svg('<path d="m3.5 8.5 3 3 6-7"/>'),
  search: svg('<circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/>'),
  // Знаки членов формулы: выручка — деньги приходят, себестоимость — коробка товара, расходы — чек площадки.
  income: svg('<path d="M8 2.5v6.5M5.2 6.3 8 9l2.8-2.7"/><path d="M2.5 9.5v2.5a1.5 1.5 0 0 0 1.5 1.5h8a1.5 1.5 0 0 0 1.5-1.5V9.5"/>'),
  box: svg('<path d="M2.5 5 8 2.5 13.5 5v6L8 13.5 2.5 11Z"/><path d="M2.5 5 8 7.5 13.5 5M8 7.5v6"/>'),
  receipt: svg('<path d="M4 2.5h8v11l-2-1.2-2 1.2-2-1.2-2 1.2Z"/><path d="M6 6h4M6 8.6h4"/>'),
};

const MP_MARK = { ozon: 'OZ', wb: 'WB' };

/** Знак площадки: цветная плашка с буквами (Ozon — синяя «OZ», WB — пурпурная «WB»). Подпись рядом несёт смысл для скринридера. */
export function mpBadge(code) {
  return h('span', { class: `mpb mpb-${code}`, 'aria-hidden': 'true' }, MP_MARK[code] ?? String(code).slice(0, 2).toUpperCase());
}

/** Знак площадки + подпись. */
export function mpTag(code, label) {
  return h('span', { class: `mp mp-${code}` }, mpBadge(code), label);
}

let uid = 0;
export function nextId(prefix = 'id') {
  uid += 1;
  return `${prefix}-${uid}`;
}

/** Фокусируемые элементы внутри контейнера (видимые). */
export function focusables(root) {
  return [...root.querySelectorAll(
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
  )].filter((el) => el.offsetParent !== null || el === document.activeElement);
}

export const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
