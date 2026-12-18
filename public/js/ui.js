// Общие элементы интерфейса: тост, поповер, меню, диалог подтверждения.
import { h, icon, mount, focusables } from './dom.js';

// ─── Тост ──────────────────────────────────────────────────────────────────

let toastTimer = null;

/** Тост внизу по центру, 4 с. action: { label, onClick } — кнопка внутри тоста. */
export function toast(message, { action } = {}) {
  const region = document.getElementById('toasts');
  clearTimeout(toastTimer);
  const close = () => mount(region);
  const node = h('div', { class: 'toast' },
    h('span', null, message),
    action && h('button', { class: 'link', type: 'button', onClick: () => { close(); action.onClick(); } }, action.label),
  );
  mount(region, node);
  toastTimer = setTimeout(close, action ? 8000 : 4000);
}

// ─── Поповер ───────────────────────────────────────────────────────────────

let activePopover = null;

/**
 * Поповер под якорем. Закрывается по Esc, клику вне и через возвращённую функцию.
 * opts: { role, label, width, align: 'start'|'end', onClose, focusFirst }
 */
export function popover(anchor, content, opts = {}) {
  // Повторный клик по кнопке, которая открыла меню, закрывает его (onDoc клики по якорю пропускает).
  if (opts.toggle && activePopover?.anchor === anchor) {
    activePopover.close(true);
    return null;
  }
  closePopover();
  const el = h('div', {
    class: `popover ${opts.cls ?? ''}`.trim(),
    role: opts.role ?? 'dialog',
    'aria-label': opts.label,
  });
  if (opts.width) el.style.width = `min(${opts.width}px, calc(100vw - 32px))`;
  el.append(content);
  document.body.append(el);
  place(el, anchor, opts.align ?? 'start');

  const onDoc = (e) => {
    if (!el.contains(e.target) && !anchor.contains(e.target)) close();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close(true);
    }
  };
  const onResize = () => place(el, anchor, opts.align ?? 'start');
  function close(returnFocus = false) {
    if (!el.isConnected) return;
    el.remove();
    document.removeEventListener('pointerdown', onDoc, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', onResize);
    anchor.setAttribute('aria-expanded', 'false');
    if (activePopover?.el === el) activePopover = null;
    opts.onClose?.();
    if (returnFocus) anchor.focus();
  }
  setTimeout(() => document.addEventListener('pointerdown', onDoc, true));
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', onResize);
  anchor.setAttribute('aria-expanded', 'true');
  activePopover = { el, close, anchor };
  if (opts.focusFirst !== false) focusables(el)[0]?.focus();
  return { el, close };
}

export function closePopover() {
  activePopover?.close();
}

function place(el, anchor, align) {
  const r = anchor.getBoundingClientRect();
  const w = el.offsetWidth;
  const hgt = el.offsetHeight;
  const vw = document.documentElement.clientWidth;
  const vh = window.innerHeight;
  let left = align === 'end' ? r.right - w : r.left;
  left = Math.max(16, Math.min(left, vw - w - 16));
  let top = r.bottom + 6;
  if (top + hgt > vh - 8 && r.top - hgt - 6 > 8) top = r.top - hgt - 6;
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
}

/** Меню действий. items: [{ label, onSelect, danger, disabled }] */
export function menu(anchor, items, { align = 'end', label = 'Действия' } = {}) {
  let pop;
  const buttons = items.map((it) => h('button', {
    type: 'button',
    role: 'menuitem',
    class: `menu-item${it.danger ? ' danger' : ''}`,
    disabled: it.disabled,
    onClick: () => {
      pop.close();
      it.onSelect();
    },
  }, it.label));
  const list = h('div', { class: 'menu', role: 'menu', 'aria-label': label }, buttons);
  list.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const enabled = buttons.filter((b) => !b.disabled);
    const i = enabled.indexOf(document.activeElement);
    const next = e.key === 'ArrowDown' ? (i + 1) % enabled.length : (i - 1 + enabled.length) % enabled.length;
    enabled[next]?.focus();
  });
  pop = popover(anchor, list, { role: 'presentation', align, cls: 'popover-menu', toggle: true });
  return pop;
}

// ─── Диалог подтверждения ──────────────────────────────────────────────────

/**
 * Подтверждение деструктивного действия в <dialog>.
 * onConfirm — async; если бросает, текст ошибки показывается в диалоге (role=alert), диалог остаётся открытым.
 */
export function confirmDialog({ title, text, confirmLabel, onConfirm }) {
  const dlg = document.getElementById('confirmDialog');
  const opener = document.activeElement;
  const err = h('p', { class: 'confirm-error', role: 'alert', hidden: true });
  const ok = h('button', { type: 'button', class: 'btn btn-danger' }, confirmLabel);
  const cancel = h('button', { type: 'button', class: 'btn' }, 'Отмена');
  const titleId = 'confirmTitle';
  mount(dlg,
    h('h2', { id: titleId }, title),
    h('p', { class: 'confirm-text' }, text),
    err,
    h('div', { class: 'confirm-actions' }, cancel, ok),
  );
  dlg.setAttribute('aria-labelledby', titleId);
  cancel.addEventListener('click', () => dlg.close());
  ok.addEventListener('click', async () => {
    ok.disabled = true;
    cancel.disabled = true;
    const label = ok.textContent;
    ok.textContent = 'Выполняем…';
    err.hidden = true;
    let failed = false;
    try {
      await onConfirm();
      dlg.close();
    } catch (e) {
      failed = true;
      err.textContent = e?.message ?? 'Не получилось';
      err.hidden = false;
    } finally {
      ok.disabled = false;
      cancel.disabled = false;
      ok.textContent = label;
    }
    // Кнопки были disabled на время запроса и потеряли фокус — возвращаем его в диалог.
    if (failed) cancel.focus();
  });
  dlg.addEventListener('close', () => {
    if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
  }, { once: true });
  dlg.showModal();
  cancel.focus();
}

// ─── Подсветка изменившихся чисел ──────────────────────────────────────────

/** Снимок текстов элементов с data-flash до перезагрузки. */
export function snapshotFlash() {
  const map = new Map();
  for (const el of document.querySelectorAll('[data-flash]')) map.set(el.dataset.flash, el.textContent);
  return map;
}

export function flashEl(el) {
  el.classList.remove('flash');
  void el.offsetWidth;
  el.classList.add('flash');
  setTimeout(() => el.classList.remove('flash'), 1300);
}

/** Подсветить те data-flash, у которых изменился текст. */
export function applyFlash(snapshot) {
  for (const el of document.querySelectorAll('[data-flash]')) {
    const prev = snapshot.get(el.dataset.flash);
    if (prev !== undefined && prev !== el.textContent) flashEl(el);
  }
}

export { icon };
