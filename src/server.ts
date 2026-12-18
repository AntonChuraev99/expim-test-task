// HTTP-сервер: JSON API + статика из public/.
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { DEFAULT_DB_PATH, PROJECT_ROOT, openDatabase } from './db.ts';
import type { Db } from './db.ts';
import { HttpError, badRequest } from './errors.ts';
import { parseFilters } from './validation.ts';
import { getDashboard, getMeta, listExpenses, listReceipts, listReturns, listSales } from './services/reports.ts';
import {
  createReceipt, createReturn, createSale, deleteReceipt, deleteReturn, deleteSale,
} from './services/operations.ts';
import { resetDatabase, seedIfEmpty } from './services/seed.ts';
import { SCENARIOS, createDefaultAdapters, syncMarketplaces } from './integrations/sync.ts';
import type { Scenario } from './integrations/sync.ts';

/** ?scenario=returns → демо-сценарий, который sync догрузит поверх основных моков. */
function parseScenarios(query: URLSearchParams): Scenario[] {
  const value = query.get('scenario');
  if (value === null || value === '') return [];
  if (!(SCENARIOS as readonly string[]).includes(value)) {
    throw badRequest(`Параметр «scenario»: допустимы значения ${SCENARIOS.join(', ')}`);
  }
  return [value as Scenario];
}

const PUBLIC_DIR = join(PROJECT_ROOT, 'public');
const MAX_BODY_BYTES = 1024 * 1024;

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

type Ctx = { req: IncomingMessage; url: URL; params: Record<string, string>; db: Db };
type Reply = { status: number; body?: unknown };
type Handler = (ctx: Ctx) => Promise<Reply> | Reply;
type Route = { method: string; pattern: RegExp; keys: string[]; handler: Handler };

/** '/api/sales/:id' → RegExp с именованными сегментами. */
function route(method: string, path: string, handler: Handler): Route {
  const keys: string[] = [];
  const pattern = new RegExp('^' + path.replace(/:(\w+)/g, (_, k: string) => { keys.push(k); return '([^/]+)'; }) + '$');
  return { method, pattern, keys, handler };
}

/** Битая %-последовательность в пути (например, %E0) — ошибка клиента, а не 500. */
function decodePathSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw badRequest(`Некорректный параметр в адресе: «${segment}»`);
  }
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'Слишком большое тело запроса');
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (text.trim() === '') throw badRequest('Пустое тело запроса: ожидается JSON');
  try {
    return JSON.parse(text);
  } catch {
    throw badRequest('Тело запроса — некорректный JSON');
  }
}

const routes: Route[] = [
  route('GET', '/api/meta', ({ db }) => ({ status: 200, body: getMeta(db) })),
  route('GET', '/api/dashboard', ({ db, url }) => ({ status: 200, body: getDashboard(db, parseFilters(url.searchParams)) })),
  route('GET', '/api/sales', ({ db, url }) => ({ status: 200, body: listSales(db, parseFilters(url.searchParams)) })),
  route('GET', '/api/receipts', ({ db, url }) => ({ status: 200, body: listReceipts(db, parseFilters(url.searchParams)) })),
  route('GET', '/api/expenses', ({ db, url }) => ({ status: 200, body: listExpenses(db, parseFilters(url.searchParams)) })),
  route('POST', '/api/receipts', async ({ db, req }) => ({ status: 201, body: createReceipt(db, await readJsonBody(req)) })),
  route('POST', '/api/sales', async ({ db, req }) => ({ status: 201, body: createSale(db, await readJsonBody(req)) })),
  route('DELETE', '/api/receipts/:id', ({ db, params }) => { deleteReceipt(db, params.id); return { status: 204 }; }),
  route('DELETE', '/api/sales/:id', ({ db, params }) => { deleteSale(db, params.id); return { status: 204 }; }),
  route('GET', '/api/returns', ({ db, url }) => ({ status: 200, body: listReturns(db, parseFilters(url.searchParams)) })),
  route('POST', '/api/returns', async ({ db, req }) => ({ status: 201, body: createReturn(db, await readJsonBody(req)) })),
  route('DELETE', '/api/returns/:id', ({ db, params }) => { deleteReturn(db, params.id); return { status: 204 }; }),
  route('POST', '/api/sync', async ({ db, url }) => ({
    status: 200,
    body: await syncMarketplaces(db, createDefaultAdapters(undefined, parseScenarios(url.searchParams))),
  })),
  route('POST', '/api/reset', async ({ db }) => { await resetDatabase(db); return { status: 200, body: { ok: true } }; }),
];

function sendJson(res: ServerResponse, status: number, body?: unknown): void {
  if (body === undefined) {
    res.writeHead(status).end();
    return;
  }
  const json = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(json);
}

async function serveStatic(url: URL, res: ServerResponse): Promise<void> {
  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    res.writeHead(400).end('Bad request');
    return;
  }
  if (pathname.endsWith('/')) pathname += 'index.html';
  // Защита от выхода за пределы public/ через '..'.
  const filePath = resolve(PUBLIC_DIR, '.' + pathname);
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + sep)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  try {
    const info = await stat(filePath);
    if (!info.isFile()) throw new Error('not a file');
    const data = await readFile(filePath);
    res.writeHead(200, { 'Content-Type': CONTENT_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream' }).end(data);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Не найдено');
  }
}

export function createApp(db: Db): Server {
  return createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const method = req.method ?? 'GET';
    try {
      if (!url.pathname.startsWith('/api/')) {
        if (method !== 'GET' && method !== 'HEAD') {
          res.writeHead(405).end();
          return;
        }
        await serveStatic(url, res);
        return;
      }
      const matching = routes.filter((r) => r.pattern.test(url.pathname));
      if (matching.length === 0) throw new HttpError(404, `Нет такого метода API: ${url.pathname}`);
      const r = matching.find((m) => m.method === method);
      if (!r) throw new HttpError(405, `Метод ${method} не поддерживается для ${url.pathname}`);
      const values = r.pattern.exec(url.pathname)!.slice(1);
      const params = Object.fromEntries(r.keys.map((k, i) => [k, decodePathSegment(values[i])]));
      const reply = await r.handler({ req, url, params, db });
      sendJson(res, reply.status, reply.body);
    } catch (err) {
      if (err instanceof HttpError) {
        sendJson(res, err.status, { error: err.message, ...err.extra });
      } else {
        console.error(`[${method} ${url.pathname}]`, err);
        sendJson(res, 500, { error: 'Внутренняя ошибка сервера' });
      }
    }
  });
}

async function main(): Promise<void> {
  const dbPath = process.env.DB_PATH ?? DEFAULT_DB_PATH;
  const port = Number(process.env.PORT ?? 3000);
  const db = openDatabase(dbPath);
  if (await seedIfEmpty(db)) console.log(`БД создана и заполнена из data/seed и data/mock: ${dbPath}`);
  createApp(db).listen(port, () => {
    console.log(`Сервер запущен: http://localhost:${port}`);
  });
}

if (import.meta.main) {
  await main();
}
