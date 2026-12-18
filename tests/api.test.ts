// HTTP-контракт: коды ответов и формат ошибок (сервер на случайном порту, БД в памяти).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createApp } from '../src/server.ts';
import { seededDb } from './helpers.ts';

let server: Server;
let base: string;

before(async () => {
  server = createApp(await seededDb());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => new Promise<void>((resolve) => server.close(() => resolve())));

const post = (path: string, body: string) =>
  fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });

test('GET /api/dashboard и /api/meta', async () => {
  const res = await fetch(`${base}/api/dashboard?from=2026-12-01&to=2026-12-31`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.totals.profit, 161000);
  assert.deepEqual(body.period, { from: '2026-12-01', to: '2026-12-31' });

  const meta = await (await fetch(`${base}/api/meta`)).json();
  assert.deepEqual(meta.dataRange, { min: '2026-12-01', max: '2026-12-07' });
  assert.deepEqual(meta.products[0].listings, [
    { marketplace: 'ozon', externalSku: '1001001' },
    { marketplace: 'wb', externalSku: '2002001' },
  ]);
});

test('ошибки: 400 на фильтр и JSON, 404, 422 с shortages', async () => {
  assert.equal((await fetch(`${base}/api/dashboard?from=2026-13-01`)).status, 400);
  assert.equal((await post('/api/sales', '{oops')).status, 400);
  assert.equal((await fetch(`${base}/api/sales/999`, { method: 'DELETE' })).status, 404);
  assert.equal((await fetch(`${base}/api/unknown`)).status, 404);
  assert.equal((await fetch(`${base}/api/sales/%E0`, { method: 'DELETE' })).status, 400);

  const conflict = await fetch(`${base}/api/sales/1`, { method: 'DELETE' });
  assert.equal(conflict.status, 409);
  assert.match((await conflict.json()).error, /удалить её можно только в источнике/);

  const res = await post('/api/sales', JSON.stringify({ date: '2026-12-03', marketplace: 'wb', productId: 2, qty: 1, unitPrice: 1 }));
  assert.equal(res.status, 422);
  const body = await res.json();
  assert.equal(typeof body.error, 'string');
  assert.equal(body.shortages.length, 1);
});

test('POST → 201 {id}, DELETE → 204, sync и reset', async () => {
  const created = await post('/api/receipts', JSON.stringify({ date: '2026-12-08', productId: 1, qty: 10, unitCost: 90000 }));
  assert.equal(created.status, 201);
  const { id } = await created.json();
  assert.equal(typeof id, 'number');
  assert.equal((await fetch(`${base}/api/receipts/${id}`, { method: 'DELETE' })).status, 204);

  const sync = await (await post('/api/sync', '{}')).json();
  assert.deepEqual(sync.batches.map((b: { inserted: number }) => b.inserted), [0, 0]);

  const reset = await post('/api/reset', '{}');
  assert.equal(reset.status, 200);
  assert.deepEqual(await reset.json(), { ok: true });
});

test('возвраты: POST/GET/DELETE /api/returns и sync?scenario=returns', async () => {
  const sale = await (await post('/api/sales',
    JSON.stringify({ date: '2026-12-08', marketplace: 'wb', productId: 2, qty: 2, unitPrice: 120000 }))).json();

  const created = await post('/api/returns', JSON.stringify({ saleId: sale.id, date: '2026-12-09', qty: 1, restock: true }));
  assert.equal(created.status, 201);
  const { id } = await created.json();
  const list = await (await fetch(`${base}/api/returns?from=2026-12-09&to=2026-12-09`)).json();
  assert.deepEqual(list.map((r: { id: number; refund: number }) => [r.id, r.refund]), [[id, 120000]]);
  assert.equal((await post('/api/returns', JSON.stringify({ saleId: sale.id, date: '2026-12-09', qty: 5 }))).status, 400);
  assert.equal((await post('/api/returns', JSON.stringify({ saleId: 999, date: '2026-12-09', qty: 1 }))).status, 404);
  assert.equal((await fetch(`${base}/api/returns/${id}`, { method: 'DELETE' })).status, 204);
  assert.equal((await fetch(`${base}/api/returns/${id}`, { method: 'DELETE' })).status, 404);

  assert.equal((await post('/api/sync?scenario=nope', '{}')).status, 400);
  const sync = await (await post('/api/sync?scenario=returns', '{}')).json();
  assert.equal(sync.batches.find((b: { marketplace: string }) => b.marketplace === 'ozon').inserted, 2);
  const dashboard = await (await fetch(`${base}/api/dashboard`)).json();
  assert.equal(dashboard.totals.refunds, 270000);

  assert.equal((await post('/api/reset', '{}')).status, 200);
});
