// Чистая функция FIFO: без БД.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeFifo } from '../src/domain/fifo.ts';
import type { FifoReceipt, FifoSale } from '../src/domain/fifo.ts';

const A = 1;
const B = 2;

const cogsOf = (result: ReturnType<typeof computeFifo>, saleId: number): number =>
  result.allocations.filter((a) => a.saleId === saleId).reduce((s, a) => s + a.qty * a.unitCost, 0);

test('списание через две партии: 2 шт Товара А = 800 + 1000 ₽', () => {
  const receipts: FifoReceipt[] = [
    { id: 2, productId: A, date: '2026-12-03', qty: 3, unitCost: 100000 },
    { id: 1, productId: A, date: '2026-12-01', qty: 1, unitCost: 80000 },
  ];
  const sales: FifoSale[] = [{ id: 1, productId: A, date: '2026-12-05', qty: 2 }];

  const result = computeFifo(receipts, sales);

  assert.deepEqual(result.allocations, [
    { saleId: 1, receiptId: 1, returnId: null, qty: 1, unitCost: 80000 },
    { saleId: 1, receiptId: 2, returnId: null, qty: 1, unitCost: 100000 },
  ]);
  assert.equal(cogsOf(result, 1), 180000);
  assert.deepEqual(result.shortages, []);
});

test('эталон задания: Ozon/А 1800, WB/А 1000, Ozon/Б 1200; товары считаются раздельно', () => {
  const receipts: FifoReceipt[] = [
    { id: 1, productId: A, date: '2026-12-01', qty: 1, unitCost: 80000 },
    { id: 2, productId: A, date: '2026-12-03', qty: 3, unitCost: 100000 },
    { id: 3, productId: B, date: '2026-12-04', qty: 5, unitCost: 60000 },
  ];
  const sales: FifoSale[] = [
    { id: 3, productId: B, date: '2026-12-07', qty: 2 },
    { id: 2, productId: A, date: '2026-12-06', qty: 1 },
    { id: 1, productId: A, date: '2026-12-05', qty: 2 },
  ];
  const result = computeFifo(receipts, sales);
  assert.equal(cogsOf(result, 1), 180000);
  assert.equal(cogsOf(result, 2), 100000);
  assert.equal(cogsOf(result, 3), 120000);
  assert.deepEqual(result.shortages, []);
});

test('поступление задним числом меняет себестоимость более поздней продажи', () => {
  const sales: FifoSale[] = [
    { id: 1, productId: A, date: '2026-12-05', qty: 2 },
    { id: 2, productId: A, date: '2026-12-06', qty: 1 },
  ];
  const before = computeFifo([{ id: 2, productId: A, date: '2026-12-03', qty: 3, unitCost: 100000 }], sales);
  assert.equal(cogsOf(before, 1), 200000);
  assert.equal(cogsOf(before, 2), 100000);

  // Партию от 01.12 внесли позже (id больше), но датой раньше — она должна уйти первой.
  const after = computeFifo(
    [
      { id: 2, productId: A, date: '2026-12-03', qty: 3, unitCost: 100000 },
      { id: 9, productId: A, date: '2026-12-01', qty: 1, unitCost: 80000 },
    ],
    sales,
  );
  assert.equal(cogsOf(after, 1), 180000);
  assert.equal(cogsOf(after, 2), 100000);
  assert.deepEqual(after.allocations.filter((a) => a.saleId === 1).map((a) => a.receiptId), [9, 2]);
});

test('продажа раньше поступления — недостача, будущая партия не берётся', () => {
  const result = computeFifo(
    [{ id: 1, productId: B, date: '2026-12-04', qty: 5, unitCost: 60000 }],
    [{ id: 1, productId: B, date: '2026-12-03', qty: 1 }],
  );
  assert.deepEqual(result.allocations, []);
  assert.deepEqual(result.shortages, [{ saleId: 1, productId: B, qty: 1 }]);
});

test('частичная недостача: списывается доступное, на остаток — shortage', () => {
  const result = computeFifo(
    [
      { id: 1, productId: A, date: '2026-12-01', qty: 1, unitCost: 80000 },
      { id: 2, productId: A, date: '2026-12-10', qty: 5, unitCost: 100000 },
    ],
    [{ id: 1, productId: A, date: '2026-12-05', qty: 3 }],
  );
  assert.deepEqual(result.allocations, [{ saleId: 1, receiptId: 1, returnId: null, qty: 1, unitCost: 80000 }]);
  assert.deepEqual(result.shortages, [{ saleId: 1, productId: A, qty: 2 }]);
});

// ─── Возвраты ───────────────────────────────────────────────────────────────

const twoBatchesA: FifoReceipt[] = [
  { id: 1, productId: A, date: '2026-12-01', qty: 1, unitCost: 80000 },
  { id: 2, productId: A, date: '2026-12-03', qty: 3, unitCost: 100000 },
];

test('годный возврат: последняя списанная партия возвращается первой и становится слоем', () => {
  const result = computeFifo(
    twoBatchesA,
    [{ id: 1, productId: A, date: '2026-12-05', qty: 2 }],
    [{ id: 7, saleId: 1, productId: A, date: '2026-12-09', qty: 1, restock: true }],
  );
  // Продажа списала 800 + 1000; возвращается единица из партии 03.12 (списана последней).
  assert.deepEqual(result.returnLayers, [{ returnId: 7, receiptId: 2, qty: 1, unitCost: 100000 }]);
});

test('вернувшаяся единица продаётся снова по исходной себестоимости, но не раньше даты возврата', () => {
  const sales: FifoSale[] = [
    { id: 1, productId: A, date: '2026-12-05', qty: 1 },
    { id: 2, productId: A, date: '2026-12-08', qty: 1 },
    { id: 3, productId: A, date: '2026-12-10', qty: 1 },
  ];
  const returns = [{ id: 7, saleId: 1, productId: A, date: '2026-12-09', qty: 1, restock: true }];
  const result = computeFifo([{ id: 1, productId: A, date: '2026-12-01', qty: 1, unitCost: 80000 }], sales, returns);

  // 08.12 слоя ещё нет — недостача; 10.12 берёт возвратный слой по 800 ₽ с ссылкой на партию 1.
  assert.deepEqual(result.shortages, [{ saleId: 2, productId: A, qty: 1 }]);
  assert.deepEqual(result.allocations.filter((a) => a.saleId === 3),
    [{ saleId: 3, receiptId: 1, returnId: 7, qty: 1, unitCost: 80000 }]);
});

test('возвратный слой стоит в общей очереди FIFO по дате: старая партия уходит раньше него', () => {
  const result = computeFifo(
    [
      { id: 1, productId: A, date: '2026-12-01', qty: 1, unitCost: 80000 },
      { id: 2, productId: A, date: '2026-12-02', qty: 2, unitCost: 100000 },
    ],
    [
      { id: 1, productId: A, date: '2026-12-03', qty: 1 },  // берёт партию 1 (800)
      { id: 2, productId: A, date: '2026-12-10', qty: 2 },  // партия 2 (02.12) раньше возвратного слоя (05.12)
    ],
    [{ id: 7, saleId: 1, productId: A, date: '2026-12-05', qty: 1, restock: true }],
  );
  assert.deepEqual(result.allocations.filter((a) => a.saleId === 2).map((a) => [a.receiptId, a.returnId]), [[2, null]]);
  assert.deepEqual(result.returnLayers, [{ returnId: 7, receiptId: 1, qty: 1, unitCost: 80000 }]);
});

test('брак не возвращается на склад, но изымает единицы из стека продажи', () => {
  const result = computeFifo(
    twoBatchesA,
    [{ id: 1, productId: A, date: '2026-12-05', qty: 2 }],
    [
      { id: 7, saleId: 1, productId: A, date: '2026-12-06', qty: 1, restock: false }, // брак: «забрал» партию 2
      { id: 8, saleId: 1, productId: A, date: '2026-12-07', qty: 1, restock: true },  // годный: партия 1
    ],
  );
  assert.deepEqual(result.returnLayers, [{ returnId: 8, receiptId: 1, qty: 1, unitCost: 80000 }]);
});

test('продажа и поступление в один день: партия доступна', () => {
  const result = computeFifo(
    [{ id: 1, productId: A, date: '2026-12-05', qty: 1, unitCost: 80000 }],
    [{ id: 1, productId: A, date: '2026-12-05', qty: 1 }],
  );
  assert.equal(cogsOf(result, 1), 80000);
  assert.deepEqual(result.shortages, []);
});
