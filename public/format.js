// Чистые функции форматирования и разбора ввода. Без DOM: модуль импортируется и браузером, и тестами Node.
// Деньги везде приходят и хранятся в целых копейках; в рубли переводим только при выводе.

export const NBSP = ' ';
export const MINUS = '−';

const MONTHS_GEN = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const MONTHS_SHORT = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];

/** Разделитель тысяч — неразрывный пробел, как у ru-RU, но детерминированно для любой версии ICU. */
function group(digits) {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, NBSP);
}

/** Целое число с разделителем тысяч. */
export function num(n) {
  if (n == null || !Number.isFinite(n)) return '—';
  const abs = Math.abs(Math.round(n));
  return `${n < 0 && abs !== 0 ? MINUS : ''}${group(String(abs))}`;
}

/**
 * Рубли из копеек: «1 610 ₽», «−1 610 ₽».
 * exact=false — округление до рубля (агрегаты); exact=true — копейки, только если они не 0 («1 234,50 ₽»).
 */
export function rub(kopecks, { exact = false } = {}) {
  if (kopecks == null || !Number.isFinite(kopecks)) return '—';
  const abs = Math.abs(Math.round(kopecks));
  if (!exact) {
    const rubles = Math.round(abs / 100);
    return `${kopecks < 0 && rubles !== 0 ? MINUS : ''}${group(String(rubles))}${NBSP}₽`;
  }
  const rubles = Math.floor(abs / 100);
  const kop = abs % 100;
  const frac = kop === 0 ? '' : `,${String(kop).padStart(2, '0')}`;
  return `${kopecks < 0 && abs !== 0 ? MINUS : ''}${group(String(rubles))}${frac}${NBSP}₽`;
}

/** Доля → «23,3 %»; null → «—». */
export function pct(share) {
  if (share == null || !Number.isFinite(share)) return '—';
  const tenths = Math.round(share * 1000);
  const text = (Math.abs(tenths) / 10).toFixed(1).replace('.', ',');
  return `${tenths < 0 ? MINUS : ''}${text}${NBSP}%`;
}

/** Доля части от целого; целое 0 → «—». */
export function pctOf(part, whole) {
  return pct(whole ? part / whole : null);
}

/** Штуки: «1 426 шт». */
export function units(n) {
  return `${num(n)}${NBSP}шт`;
}

/** Склонение: plural(3, ['продажа', 'продажи', 'продаж']) → «продажи». */
export function plural(n, [one, few, many]) {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b === 1) return one;
  if (b >= 2 && b <= 4) return few;
  return many;
}

function parts(iso) {
  const [y, m, d] = String(iso).split('-').map(Number);
  return { y, m, d };
}
const pad = (n) => String(n).padStart(2, '0');

/** «2026-12-05» → «05.12». */
export function dateShort(iso) {
  if (!iso) return '—';
  const { m, d } = parts(iso);
  return `${pad(d)}.${pad(m)}`;
}

/** «2026-12-05» → «05.12.2026». */
export function dateFull(iso) {
  if (!iso) return '—';
  const { y, m, d } = parts(iso);
  return `${pad(d)}.${pad(m)}.${y}`;
}

/** «2026-12-31» → «31 дек». */
export function dayMonth(iso) {
  if (!iso) return '—';
  const { m, d } = parts(iso);
  return `${d}${NBSP}${MONTHS_SHORT[m - 1]}`;
}

/**
 * Период для заголовков: «1–31 декабря», «25 ноября – 5 декабря»; год — только если период захватывает два года.
 * short=true — с короткими месяцами: «1–31 дек».
 */
export function periodTitle(from, to, { short = false } = {}) {
  if (!from || !to) return '';
  const names = short ? MONTHS_SHORT : MONTHS_GEN;
  const a = parts(from);
  const b = parts(to);
  if (a.y === b.y && a.m === b.m) {
    return a.d === b.d ? `${a.d}${NBSP}${names[a.m - 1]}` : `${a.d}–${b.d}${NBSP}${names[a.m - 1]}`;
  }
  if (a.y === b.y) return `${a.d}${NBSP}${names[a.m - 1]} – ${b.d}${NBSP}${names[b.m - 1]}`;
  return `${a.d}${NBSP}${names[a.m - 1]} ${a.y} – ${b.d}${NBSP}${names[b.m - 1]} ${b.y}`;
}

/** Код площадки → короткая метка. */
export function mpLabel(code) {
  return { ozon: 'Ozon', wb: 'WB' }[code] ?? (code || '—');
}

/** Источник операции без жаргона. */
export function sourceLabel(source) {
  return { ozon_api: 'Ozon API', wb_api: 'WB API', manual: 'Вручную', seed: 'Демо' }[source] ?? (source || '—');
}

/**
 * Сумма в рублях из поля ввода → копейки. Принимает запятую, точку и пробелы, до 2 знаков после запятой.
 * Пустое → null, мусор → NaN.
 */
export function parseRubInput(raw) {
  const s = String(raw ?? '').replace(/[\s  ]/g, '').replace(',', '.');
  if (s === '') return null;
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return NaN;
  return Math.round(Number(s) * 100);
}

/**
 * Сумма возврата по умолчанию, в копейках — как считает сервер (POST /api/returns без refund):
 * доля выручки продажи round(revenue × qty / saleQty), но не больше невозвращённой выручки revenue − refunds
 * (прошлый возврат мог быть с ручной суммой); возврат, который закрывает продажу целиком, — точный остаток
 * revenue − refunds, чтобы при полном возврате Σ возвратов совпала с выручкой.
 * sale: { revenue, qty, returnedQty, refunds }. Некорректное qty → null.
 */
export function defaultRefund(sale, qty) {
  const left = sale.qty - (sale.returnedQty ?? 0);
  if (!Number.isInteger(qty) || qty < 1 || qty > left || !(sale.qty > 0)) return null;
  const refundLeft = sale.revenue - (sale.refunds ?? 0);
  if (qty === left) return refundLeft;
  return Math.min(refundLeft, Math.round((sale.revenue * qty) / sale.qty));
}

/** Целое количество из поля ввода. Пустое → null, мусор → NaN. */
export function parseIntInput(raw) {
  const s = String(raw ?? '').replace(/[\s  ]/g, '');
  if (s === '') return null;
  if (!/^\d+$/.test(s)) return NaN;
  return Number(s);
}
