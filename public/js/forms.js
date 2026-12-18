// Формы «Поступление», «Продажа» и «Возврат» в правой панели. Рубли → копейки на клиенте, ошибки поля — при blur и submit,
// 400 и 422 — плашкой над полями; данные формы при ошибке не сбрасываются.
import { h, mount, mpBadge, nextId } from './dom.js';
import { api, ApiError } from './api.js';
import * as drawer from './drawer.js';
import { actions, state, marketplaces } from './store.js';
import { todayIso } from './period.js';
import { dateFull, dateShort, defaultRefund, mpLabel, num, parseIntInput, parseRubInput, rub, units } from '../format.js';

const MSG = {
  date: 'Укажите дату',
  marketplace: 'Выберите площадку',
  product: 'Выберите товар',
  qty: 'Целое число от 1',
  price: 'Цена больше 0',
  money: 'Не меньше 0',
};

// ─── Поля ──────────────────────────────────────────────────────────────────

/** Поле с подписью, ошибкой и подсказкой. control — input/select или группа. */
function field({ label, control, hint, cls = '' }) {
  const errId = nextId('err');
  const err = h('p', { class: 'f-error', id: errId, hidden: true });
  const hintEl = hint ? h('p', { class: 'f-hint', id: nextId('hint') }, hint) : null;
  const target = control.matches?.('input, select') ? control : control.querySelector('[role="radio"]') ?? control;
  if (control.matches?.('input, select')) {
    if (!control.id) control.id = nextId('f');
  }
  const describedBy = [hintEl?.id].filter(Boolean).join(' ');
  if (describedBy) control.setAttribute('aria-describedby', describedBy);
  const wrap = h('div', { class: `field ${cls}`.trim() },
    control.matches?.('input, select') ? h('label', { for: control.id }, label) : h('span', { class: 'flabel', id: nextId('lbl') }, label),
    control, hintEl, err);
  if (!control.matches?.('input, select')) control.setAttribute('aria-labelledby', wrap.firstChild.id);
  return {
    wrap,
    control,
    hintEl,
    setError(msg) {
      err.textContent = msg || '';
      err.hidden = !msg;
      wrap.classList.toggle('invalid', Boolean(msg));
      control.setAttribute('aria-invalid', msg ? 'true' : 'false');
      const ids = [hintEl?.id, msg ? errId : null].filter(Boolean).join(' ');
      if (ids) control.setAttribute('aria-describedby', ids);
      else control.removeAttribute('aria-describedby');
    },
    focus() {
      (target.focus ? target : control).focus();
    },
  };
}

function productSelect(selected) {
  return h('select', { class: 'input', required: true },
    h('option', { value: '' }, 'Выберите товар'),
    (state.meta?.products ?? []).map((p) => h('option', { value: String(p.id), selected: p.id === selected }, `${p.name} · ${p.sku}`)));
}

const textInput = (props = {}) => h('input', { class: 'input', type: 'text', autocomplete: 'off', ...props });

/** Сегмент площадки: role=radiogroup, без значения по умолчанию, стрелки переключают. */
function mpRadio(initial, onChange) {
  let value = initial ?? null;
  const group = h('div', { role: 'radiogroup', class: 'seg seg-form' });
  const btns = marketplaces().map((m) => h('button', {
    type: 'button',
    role: 'radio',
    'data-value': m.code,
    'aria-checked': String(value === m.code),
    tabindex: value === m.code || (!value && m === marketplaces()[0]) ? '0' : '-1',
    onClick: () => set(m.code, true),
  }, mpBadge(m.code), mpLabel(m.code)));
  group.append(...btns);
  function set(v, focus) {
    value = v;
    for (const b of btns) {
      const on = b.dataset.value === v;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
      if (on && focus) b.focus();
    }
    onChange(v);
  }
  group.addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    const i = btns.findIndex((b) => b.dataset.value === value);
    const step = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1;
    set(btns[(i + step + btns.length) % btns.length].dataset.value, true);
  });
  return { group, get: () => value };
}

// ─── Общая механика отправки ───────────────────────────────────────────────

function formShell({ title, submitLabel, fields, summary, onSubmit }) {
  const formId = nextId('form');
  const banner = h('div', { class: 'form-banner', tabindex: '-1', hidden: true });
  const submit = h('button', { type: 'submit', class: 'btn btn-primary', form: formId }, submitLabel);
  const cancel = h('button', { type: 'button', class: 'btn', onClick: () => (drawer.depth() > 1 ? drawer.back() : drawer.close()) }, 'Отмена');
  const form = h('form', { id: formId, class: 'form', novalidate: true }, banner, fields, summary);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    submit.textContent = 'Сохраняем…';
    try {
      await onSubmit({ banner, showBanner });
    } finally {
      submit.disabled = false;
      submit.textContent = submitLabel;
    }
  });
  function showBanner(content, { alert = false } = {}) {
    if (!content) {
      banner.hidden = true;
      mount(banner);
      return;
    }
    banner.className = `form-banner alert${alert ? ' alert-loss' : ''}`;
    banner.setAttribute('role', 'alert');
    mount(banner, content);
    banner.hidden = false;
    banner.focus();
  }
  const scr = drawer.screen({ title, body: form, footer: h('div', { class: 'foot-actions' }, cancel, submit) });
  scr.isForm = true;
  return { scr, form, showBanner };
}

function apiErrorText(e) {
  if (e instanceof ApiError) {
    if (e.status === 0) return 'Сервер не ответил — проверьте, что он запущен, и повторите.';
    if (e.status >= 500) return `Ошибка сервера: ${e.message}. Повторите позже.`;
    return e.message;
  }
  return e?.message ?? 'Не получилось сохранить';
}

// ─── Поступление ───────────────────────────────────────────────────────────

export function receiptForm(prefill = {}) {
  const fDate = field({ label: 'Дата', control: h('input', { class: 'input', type: 'date', required: true, value: prefill.date ?? todayIso() }) });
  const fProduct = field({ label: 'Товар', control: productSelect(prefill.productId) });
  const fQty = field({ label: 'Количество, шт', control: textInput({ inputmode: 'numeric', value: prefill.qty ?? '' }) });
  const fCost = field({ label: 'Цена закупки за шт, ₽', control: textInput({ inputmode: 'decimal', value: prefill.unitCost ?? '' }) });
  const summary = h('p', { class: 'form-summary', 'aria-live': 'polite' });

  const checks = [
    [fDate, () => (fDate.control.value ? '' : MSG.date)],
    [fProduct, () => (fProduct.control.value ? '' : MSG.product)],
    [fQty, () => { const v = parseIntInput(fQty.control.value); return Number.isInteger(v) && v >= 1 ? '' : MSG.qty; }],
    [fCost, () => { const v = parseRubInput(fCost.control.value); return Number.isFinite(v) && v > 0 ? '' : MSG.price; }],
  ];
  bindBlur(checks);

  const updateSummary = () => {
    const q = parseIntInput(fQty.control.value);
    const c = parseRubInput(fCost.control.value);
    summary.textContent = Number.isInteger(q) && q > 0 && Number.isFinite(c) && c > 0
      ? `Сумма партии: ${num(q)} × ${rub(c, { exact: true })} = ${rub(q * c, { exact: true })}`
      : 'Сумма партии посчитается после ввода количества и цены';
  };
  for (const f of [fQty, fCost]) f.control.addEventListener('input', updateSummary);
  updateSummary();

  const { scr } = formShell({
    title: 'Новое поступление',
    submitLabel: 'Добавить поступление',
    fields: h('div', { class: 'fgrid' }, fDate.wrap, fProduct.wrap, fQty.wrap, fCost.wrap),
    summary,
    onSubmit: async ({ showBanner }) => {
      showBanner(null);
      if (!validateAll(checks)) return;
      const body = {
        date: fDate.control.value,
        productId: Number(fProduct.control.value),
        qty: parseIntInput(fQty.control.value),
        unitCost: parseRubInput(fCost.control.value),
      };
      try {
        const res = await api('/api/receipts', { method: 'POST', body });
        await actions.afterMutation({ kind: 'receipt', id: res.id, date: body.date });
      } catch (e) {
        showBanner(h('p', null, apiErrorText(e)), { alert: true });
      }
    },
  });
  (prefill.productId ? fQty : fDate).control.dataset.autofocus = '';
  return scr;
}

// ─── Продажа ───────────────────────────────────────────────────────────────

export function saleForm(prefill = {}) {
  const fDate = field({ label: 'Дата продажи', control: h('input', { class: 'input', type: 'date', required: true, value: prefill.date ?? todayIso() }) });
  const mp = mpRadio(prefill.marketplace, () => {
    fMp.setError('');
    updateSummary();
  });
  const fMp = field({ label: 'Площадка', control: mp.group });
  const fProduct = field({ label: 'Товар', control: productSelect(prefill.productId), hint: ' ' });
  const fQty = field({ label: 'Количество, шт', control: textInput({ inputmode: 'numeric' }) });
  const fPrice = field({ label: 'Цена за шт, ₽', control: textInput({ inputmode: 'decimal' }) });
  const fCom = field({ label: 'Комиссия', control: textInput({ inputmode: 'decimal', placeholder: '0' }) });
  const fLog = field({ label: 'Логистика', control: textInput({ inputmode: 'decimal', placeholder: '0' }) });
  const fAd = field({ label: 'Реклама', control: textInput({ inputmode: 'decimal', placeholder: '0' }) });
  const summary = h('p', { class: 'form-summary', 'aria-live': 'polite' });

  const moneyCheck = (f) => () => {
    const v = parseRubInput(f.control.value);
    return v === null || (Number.isFinite(v) && v >= 0) ? '' : MSG.money;
  };
  const checks = [
    [fDate, () => (fDate.control.value ? '' : MSG.date)],
    [fMp, () => (mp.get() ? '' : MSG.marketplace)],
    [fProduct, () => (fProduct.control.value ? '' : MSG.product)],
    [fQty, () => { const v = parseIntInput(fQty.control.value); return Number.isInteger(v) && v >= 1 ? '' : MSG.qty; }],
    [fPrice, () => { const v = parseRubInput(fPrice.control.value); return Number.isFinite(v) && v > 0 ? '' : MSG.price; }],
    [fCom, moneyCheck(fCom)],
    [fLog, moneyCheck(fLog)],
    [fAd, moneyCheck(fAd)],
  ];
  bindBlur(checks.filter(([f]) => f !== fMp));

  const money = (f) => {
    const v = parseRubInput(f.control.value);
    return Number.isFinite(v) ? v : 0;
  };
  function updateSummary() {
    const q = parseIntInput(fQty.control.value);
    const p = parseRubInput(fPrice.control.value);
    const revenue = Number.isInteger(q) && Number.isFinite(p) ? q * p : 0;
    const exp = money(fCom) + money(fLog) + money(fAd);
    summary.textContent = `Выручка ${rub(revenue, { exact: true })} · Расходы ${rub(exp, { exact: true })} · Себестоимость посчитается по FIFO после сохранения`;
  }
  for (const f of [fQty, fPrice, fCom, fLog, fAd]) f.control.addEventListener('input', updateSummary);
  updateSummary();

  // Подсказка об остатке на дату: dashboard?to=<дата>&productId → stock.totalQty, дебаунс 300 мс.
  let stockTimer = null;
  let stockCtrl = null;
  function updateStock() {
    clearTimeout(stockTimer);
    const date = fDate.control.value;
    const pid = fProduct.control.value;
    if (!date || !pid) {
      fProduct.hintEl.textContent = 'Выберите товар и дату — покажем остаток на складе';
      return;
    }
    stockTimer = setTimeout(async () => {
      stockCtrl?.abort();
      stockCtrl = new AbortController();
      try {
        const d = await api('/api/dashboard', { params: { to: date, productId: pid }, signal: stockCtrl.signal });
        fProduct.hintEl.textContent = `На складе на конец ${dateShort(date)}: ${units(d.stock.totalQty)}`;
      } catch (e) {
        if (e?.name !== 'AbortError') fProduct.hintEl.textContent = 'Остаток не удалось получить';
      }
    }, 300);
  }
  fDate.control.addEventListener('change', updateStock);
  fProduct.control.addEventListener('change', updateStock);
  updateStock();

  const { scr, showBanner: setBanner } = formShell({
    title: 'Новая продажа',
    submitLabel: 'Добавить продажу',
    fields: [
      h('div', { class: 'fgrid' }, fDate.wrap, fMp.wrap, h('div', { class: 'span-2' }, fProduct.wrap), fQty.wrap, fPrice.wrap),
      h('fieldset', { class: 'fset' }, h('legend', null, 'Расходы по продаже, ₽'), h('div', { class: 'fgrid fgrid-3' }, fCom.wrap, fLog.wrap, fAd.wrap)),
    ],
    summary,
    onSubmit: async ({ showBanner }) => {
      showBanner(null);
      if (!validateAll(checks)) return;
      const body = {
        date: fDate.control.value,
        marketplace: mp.get(),
        productId: Number(fProduct.control.value),
        qty: parseIntInput(fQty.control.value),
        unitPrice: parseRubInput(fPrice.control.value),
        expenses: { commission: money(fCom), logistics: money(fLog), advertising: money(fAd) },
      };
      try {
        const res = await api('/api/sales', { method: 'POST', body });
        await actions.afterMutation({ kind: 'sale', id: res.id, date: body.date });
      } catch (e) {
        if (e instanceof ApiError && e.status === 422 && Array.isArray(e.body?.shortages) && e.body.shortages.length) {
          showBanner(shortageContent(e.body.shortages, body, fQty), { alert: true });
        } else {
          showBanner(h('p', null, apiErrorText(e)), { alert: true });
        }
      }
    },
  });
  // Возврат к продаже из формы поступления: остаток мог измениться — плашка 422 устарела, остаток перечитываем.
  let shown = false;
  scr.onShow = () => {
    if (shown) {
      setBanner(null);
      fQty.setError('');
    }
    shown = true;
    updateStock();
  };
  if (!prefill.date) fDate.control.dataset.autofocus = '';
  return scr;
}

// ─── Возврат ───────────────────────────────────────────────────────────────

/** Радиогруппа выбора из вариантов [{ value, label }] — по образцу mpRadio. */
function choiceRadio(options, initial, onChange) {
  let value = initial ?? null;
  const group = h('div', { role: 'radiogroup', class: 'seg seg-form seg-choice' });
  const btns = options.map((o, n) => h('button', {
    type: 'button',
    role: 'radio',
    'data-value': String(o.value),
    'aria-checked': String(value === o.value),
    tabindex: value === o.value || (value == null && n === 0) ? '0' : '-1',
    onClick: () => set(o.value, true),
  }, o.label));
  group.append(...btns);
  function set(v, focus) {
    value = v;
    for (const b of btns) {
      const on = b.dataset.value === String(v);
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
      if (on && focus) b.focus();
    }
    onChange(v);
  }
  group.addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    const i = options.findIndex((o) => o.value === value);
    const step = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1;
    set(options[(i + step + options.length) % options.length].value, true);
  });
  return { group, get: () => value };
}

/** Ручной возврат по ручной продаже. prefill.sale — строка /api/sales. */
export function returnForm(prefill = {}) {
  const sale = prefill.sale;
  const left = sale.qty - (sale.returnedQty ?? 0);
  const refundLeft = sale.revenue - (sale.refunds ?? 0);
  const today = todayIso();

  const fDate = field({
    label: 'Дата возврата',
    control: h('input', { class: 'input', type: 'date', required: true, min: sale.date, value: today < sale.date ? sale.date : today }),
  });
  const fQty = field({
    label: 'Количество, шт',
    control: textInput({ inputmode: 'numeric', value: '1' }),
    hint: `Можно вернуть до ${units(left)}`,
  });
  const fRefund = field({
    label: 'Сумма возврата, ₽',
    control: textInput({ inputmode: 'decimal' }),
    hint: 'Пропорционально цене продажи — можно изменить',
  });
  const cond = choiceRadio([
    { value: true, label: 'Годный, вернуть на склад' },
    { value: false, label: 'Брак, списать' },
  ], true, () => updateSummary());
  const fState = field({ label: 'Состояние товара', control: cond.group });
  const summary = h('p', { class: 'form-summary', 'aria-live': 'polite' });

  // Сумма по умолчанию следует за количеством, пока её не поправили руками.
  let refundTouched = false;
  const qtyValue = () => parseIntInput(fQty.control.value);
  function syncRefund() {
    if (refundTouched) return;
    const r = defaultRefund(sale, qtyValue());
    fRefund.control.value = r == null ? '' : rubInputValue(r);
  }
  fRefund.control.addEventListener('input', () => { refundTouched = fRefund.control.value.trim() !== ''; updateSummary(); });
  fQty.control.addEventListener('input', () => { syncRefund(); updateSummary(); });

  const checks = [
    [fDate, () => {
      const v = fDate.control.value;
      if (!v) return MSG.date;
      return v < sale.date ? `Не раньше даты продажи ${dateShort(sale.date)}` : '';
    }],
    [fQty, () => { const v = qtyValue(); return Number.isInteger(v) && v >= 1 && v <= left ? '' : `Целое число от 1 до ${num(left)}`; }],
    [fRefund, () => {
      const v = parseRubInput(fRefund.control.value);
      if (v === null) return '';
      if (!Number.isFinite(v) || v < 0) return MSG.money;
      return v > refundLeft ? `Не больше ${rub(refundLeft, { exact: true })} — столько выручки ещё не возвращено` : '';
    }],
  ];
  bindBlur(checks);

  function refundValue() {
    const v = parseRubInput(fRefund.control.value);
    return v === null ? defaultRefund(sale, qtyValue()) : v;
  }
  function updateSummary() {
    const r = refundValue();
    const money = Number.isFinite(r) ? `Выручка уменьшится на ${rub(r, { exact: true })}` : 'Сумма посчитается после ввода количества';
    const stock = cond.get()
      ? 'товар вернётся на склад по себестоимости своей партии'
      : 'товар спишется, себестоимость останется в расходах продажи';
    summary.textContent = `${money}; ${stock}.`;
  }
  syncRefund();
  updateSummary();

  const { scr } = formShell({
    title: `Возврат по продаже №${sale.id}`,
    submitLabel: 'Оформить возврат',
    fields: [
      h('p', { class: 'ctx' }, `${dateFull(sale.date)} · ${mpLabel(sale.marketplace)} · ${sale.productName}, ${units(sale.qty)} × ${rub(sale.unitPrice, { exact: true })}`
        + (sale.returnedQty ? ` · уже возвращено ${units(sale.returnedQty)}` : '')),
      h('div', { class: 'fgrid' }, fDate.wrap, fQty.wrap, h('div', { class: 'span-2' }, fRefund.wrap), h('div', { class: 'span-2' }, fState.wrap)),
    ],
    summary,
    onSubmit: async ({ showBanner }) => {
      showBanner(null);
      if (!validateAll(checks)) return;
      const body = {
        saleId: sale.id,
        date: fDate.control.value,
        qty: qtyValue(),
        restock: cond.get(),
      };
      const refund = parseRubInput(fRefund.control.value);
      if (refund !== null) body.refund = refund;
      try {
        const res = await api('/api/returns', { method: 'POST', body });
        await actions.afterMutation({ kind: 'return', id: res.id, date: body.date });
      } catch (e) {
        const shortages = e instanceof ApiError && e.status === 422 ? e.body?.shortages ?? [] : [];
        showBanner(shortages.length
          ? shortages.map((s) => h('p', null, s.message))
          : h('p', null, apiErrorText(e)), { alert: true });
      }
    },
  });
  fQty.control.dataset.autofocus = '';
  return scr;
}

/** Копейки → значение поля ввода в рублях: «1500», «1234,5». */
function rubInputValue(kopecks) {
  const r = Math.floor(kopecks / 100);
  const k = kopecks % 100;
  return k === 0 ? String(r) : `${r},${String(k).padStart(2, '0')}`;
}

/** Текст плашки 422 из shortages[]: своя недостача или «заберёт товар у другой продажи». */
function shortageContent(shortages, body, fQty) {
  const own = shortages.find((s) => s.productId === body.productId && s.saleDate === body.date);
  const others = shortages.filter((s) => s !== own);
  const parts = [];
  const latest = own ? own.saleDate : body.date;
  if (own) {
    parts.push(h('p', null,
      h('b', null, `Не хватает ${units(own.qty)} «${own.productName}» на ${dateShort(own.saleDate)}.`),
      ` Уменьшите количество или сначала добавьте поступление с датой не позже ${dateShort(own.saleDate)}.`));
    fQty.setError(`На ${dateShort(own.saleDate)} не хватает ${units(own.qty)}`);
  }
  for (const s of others) {
    parts.push(h('p', null,
      h('b', null, `Эта продажа заберёт товар у продажи от ${dateShort(s.saleDate)}`),
      ` (${s.productName}, ${mpLabel(s.marketplace)}): там не хватит ${units(s.qty)}. Поставьте более позднюю дату или добавьте поступление.`));
  }
  if (!parts.length) parts.push(h('p', null, shortages[0]?.message ?? 'Операция создаёт недостачу товара по FIFO'));
  parts.push(h('button', {
    type: 'button',
    class: 'link',
    onClick: (e) => actions.openForm('receipt', { productId: body.productId, date: latest }, e.currentTarget, { push: true }),
  }, 'Добавить поступление'));
  return parts;
}

function bindBlur(checks) {
  for (const [f, check] of checks) {
    const run = () => f.setError(check());
    f.control.addEventListener('blur', run);
    f.control.addEventListener('change', run);
    // После первой ошибки поле перепроверяется на вводе — ошибка уходит, как только значение стало верным.
    f.control.addEventListener('input', () => {
      if (f.wrap.classList.contains('invalid')) run();
    });
  }
}

function validateAll(checks) {
  let first = null;
  for (const [f, check] of checks) {
    const msg = check();
    f.setError(msg);
    if (msg && !first) first = f;
  }
  first?.focus();
  return !first;
}

export function buildForm(kind, prefill) {
  if (kind === 'return') return returnForm(prefill);
  return kind === 'sale' ? saleForm(prefill) : receiptForm(prefill);
}
