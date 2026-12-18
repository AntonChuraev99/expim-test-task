// Пресеты периода. Чистые функции над датами 'YYYY-MM-DD' (локальное время, без часовых поясов в строке).

export const PRESETS = [
  { key: '7d', label: '7 дней' },
  { key: '30d', label: '30 дней' },
  { key: 'month', label: 'Этот месяц' },
  { key: 'prev', label: 'Прошлый месяц' },
  { key: 'all', label: 'Всё время' },
];
export const DEFAULT_PRESET = 'month';

const pad = (n) => String(n).padStart(2, '0');

export function isoOf(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function todayIso() {
  return isoOf(new Date());
}

function fromIso(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function addDays(iso, n) {
  const d = fromIso(iso);
  d.setDate(d.getDate() + n);
  return isoOf(d);
}

export function isIsoDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  return isoOf(fromIso(s)) === s;
}

/** Диапазон пресета от сегодняшней даты. «Всё время» → null/null: сервер подставит границы данных. */
export function presetRange(key, today) {
  const t = fromIso(today);
  switch (key) {
    case '7d': return { from: addDays(today, -6), to: today };
    case '30d': return { from: addDays(today, -29), to: today };
    case 'prev': return {
      from: isoOf(new Date(t.getFullYear(), t.getMonth() - 1, 1)),
      to: isoOf(new Date(t.getFullYear(), t.getMonth(), 0)),
    };
    case 'all': return { from: null, to: null };
    case 'month':
    default: return {
      from: isoOf(new Date(t.getFullYear(), t.getMonth(), 1)),
      to: isoOf(new Date(t.getFullYear(), t.getMonth() + 1, 0)),
    };
  }
}

export function presetLabel(key) {
  return PRESETS.find((p) => p.key === key)?.label ?? 'Даты';
}
