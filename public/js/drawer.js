// Правая панель: общая для детализации и форм. Внутри — стек экранов (← возвращает на шаг),
// Esc / ✕ / скрим закрывают целиком, фокус возвращается на элемент, с которого открыли.
// При открытии делается history.pushState, поэтому «Назад» браузера закрывает панель.
import { h, icon, mount, focusables, reducedMotion } from './dom.js';
import { closePopover } from './ui.js';

const drawer = document.getElementById('drawer');
const scrim = document.getElementById('scrim');
const titleEl = document.getElementById('drawerTitle');
const backBtn = document.getElementById('drawerBack');
const closeBtn = document.getElementById('drawerClose');
const stackEl = document.getElementById('drawerStack');

/** @type {{ title: string, node: HTMLElement, onShow?: () => void }[]} */
let stack = [];
let opener = null;
let pushedHistory = false;
let closeTimer = null;

export function isOpen() {
  return stack.length > 0;
}

/**
 * Экран панели. body — содержимое (скроллится), footer — подвал (прилипает к низу, у форм).
 */
export function screen({ title, body, footer = null, onShow }) {
  const node = h('div', { class: 'dscreen' },
    h('div', { class: 'dbody' }, body),
    footer && h('div', { class: 'dfoot' }, footer),
  );
  return { title, node, onShow };
}

/** Открыть панель с экраном (стек сбрасывается). */
export function open(scr, from = document.activeElement) {
  closePopover();
  clearTimeout(closeTimer);
  if (!isOpen()) {
    opener = from instanceof HTMLElement ? from : null;
    history.pushState({ drawer: true }, '', location.href);
    pushedHistory = true;
    document.body.classList.add('drawer-open');
    for (const id of ['top', 'main', 'fab']) document.getElementById(id)?.setAttribute('inert', '');
    drawer.hidden = false;
    scrim.hidden = false;
    void drawer.offsetWidth;
    drawer.classList.add('open');
    scrim.classList.add('open');
  }
  stack = [];
  mount(stackEl);
  pushScreen(scr);
}

/** Положить экран поверх текущего. */
export function push(scr) {
  if (!isOpen()) {
    open(scr);
    return;
  }
  pushScreen(scr);
}

function pushScreen(scr) {
  const prev = stack.at(-1);
  if (prev) prev.node.hidden = true;
  stack.push(scr);
  stackEl.append(scr.node);
  sync();
  scr.onShow?.();
  focusFirst(scr);
}

/** Заменить верхний экран (без роста стека). */
export function replace(scr) {
  const top = stack.pop();
  top?.node.remove();
  pushScreen(scr);
}

/** Шаг назад по стеку. */
export function back() {
  if (stack.length < 2) return;
  stack.pop().node.remove();
  const top = stack.at(-1);
  top.node.hidden = false;
  sync();
  top.onShow?.();
  focusFirst(top);
}

export function depth() {
  return stack.length;
}

export function top() {
  return stack.at(-1) ?? null;
}

/** Экран под верхним (куда вернёт «←»). */
export function below() {
  return stack.at(-2) ?? null;
}

/** Закрыть панель целиком: через history.back(), чтобы не оставлять лишнюю запись истории. */
export function close() {
  if (!isOpen()) return;
  if (pushedHistory && history.state?.drawer) {
    history.back();
  } else {
    closeNow();
  }
}

/** Фактическое закрытие (вызывается и из popstate). */
export function closeNow() {
  if (!isOpen()) return;
  pushedHistory = false;
  stack = [];
  drawer.classList.remove('open');
  scrim.classList.remove('open');
  document.body.classList.remove('drawer-open');
  for (const id of ['top', 'main', 'fab']) document.getElementById(id)?.removeAttribute('inert');
  const done = () => {
    drawer.hidden = true;
    scrim.hidden = true;
    mount(stackEl);
  };
  if (reducedMotion()) done();
  else closeTimer = setTimeout(done, 170);
  const el = opener;
  opener = null;
  if (el && el.isConnected) el.focus();
  else if (el?.dataset?.focusKey) {
    // Узкая и широкая версии блока несут одинаковые ключи; фокус — на ту, что видна.
    const same = document.querySelectorAll(`[data-focus-key="${CSS.escape(el.dataset.focusKey)}"]`);
    [...same].find((n) => n.offsetParent !== null)?.focus();
  }
}

function sync() {
  const cur = stack.at(-1);
  titleEl.textContent = cur?.title ?? '';
  const prev = stack.at(-2);
  backBtn.hidden = !prev;
  if (prev) backBtn.setAttribute('aria-label', `Назад: ${prev.title}`);
}

function focusFirst(scr) {
  // Фокус — на заголовок экрана: читалка объявит, куда попали; Tab идёт дальше по экрану.
  requestAnimationFrame(() => {
    const auto = scr.node.querySelector('[data-autofocus]');
    (auto ?? titleEl).focus({ preventScroll: true });
  });
}

// ─── Обработчики ───────────────────────────────────────────────────────────

titleEl.tabIndex = -1;
backBtn.replaceChildren(icon('back'));
closeBtn.replaceChildren(icon('close'));
backBtn.addEventListener('click', back);
closeBtn.addEventListener('click', close);
scrim.addEventListener('click', close);

drawer.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    close();
    return;
  }
  if (e.key !== 'Tab') return;
  const items = focusables(drawer);
  if (items.length === 0) return;
  const first = items[0];
  const last = items.at(-1);
  if (e.shiftKey && (document.activeElement === first || document.activeElement === titleEl)) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
});
