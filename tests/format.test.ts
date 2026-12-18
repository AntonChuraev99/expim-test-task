// Форматирование фронтенда: копейки → рубли, проценты, минус U+2212, даты, разбор ввода.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rub, pct, dateShort, dayMonth, periodTitle, parseRubInput, parseIntInput } from '../public/format.js';

const NBSP = ' ';

test('рубли из копеек: разделитель тысяч и знак ₽ через неразрывный пробел, агрегат округляется до рубля', () => {
  assert.equal(rub(161000), `1${NBSP}610${NBSP}₽`);
  assert.equal(rub(278190049), `2${NBSP}781${NBSP}900${NBSP}₽`);
  assert.equal(rub(0), `0${NBSP}₽`);
});

test('отрицательная сумма — с минусом U+2212; копейки в детализации — только если не 0', () => {
  assert.equal(rub(-161000), `−1${NBSP}610${NBSP}₽`);
  assert.equal(rub(-40), `0${NBSP}₽`, 'округлённый ноль без знака');
  assert.equal(rub(123450, { exact: true }), `1${NBSP}234,50${NBSP}₽`);
  assert.equal(rub(150000, { exact: true }), `1${NBSP}500${NBSP}₽`);
});

test('маржа: доля → «23,3 %», отрицательная — с U+2212, null → «—»', () => {
  assert.equal(pct(0.2333), `23,3${NBSP}%`);
  assert.equal(pct(-0.125), `−12,5${NBSP}%`);
  assert.equal(pct(0), `0,0${NBSP}%`);
  assert.equal(pct(null), '—');
});

test('даты: «05.12», «31 дек», период «1–31 декабря», год — только при переходе через год', () => {
  assert.equal(dateShort('2026-12-05'), '05.12');
  assert.equal(dayMonth('2026-12-31'), `31${NBSP}дек`);
  assert.equal(periodTitle('2026-12-01', '2026-12-31'), `1–31${NBSP}декабря`);
  assert.equal(periodTitle('2026-11-25', '2026-12-05'), `25${NBSP}ноября – 5${NBSP}декабря`);
  assert.equal(periodTitle('2026-12-25', '2027-01-05', { short: true }), `25${NBSP}дек 2026 – 5${NBSP}янв 2027`);
});

test('ввод: рубли с запятой и пробелами → копейки, мусор → NaN, пустое → null', () => {
  assert.equal(parseRubInput('1 500,5'), 150050);
  assert.equal(parseRubInput('0.07'), 7);
  assert.equal(parseRubInput(''), null);
  assert.ok(Number.isNaN(parseRubInput('12,345')));
  assert.ok(Number.isNaN(parseRubInput('-5')));
  assert.equal(parseIntInput('10'), 10);
  assert.ok(Number.isNaN(parseIntInput('1.5')));
});
