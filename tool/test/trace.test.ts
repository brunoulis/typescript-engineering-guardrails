import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import ts from 'typescript';
import { formatTraceAgent, traceProject } from '../src/core/trace.js';

const cli = path.resolve(__dirname, '../../../scripts/ts-rails-audit.cjs');

function makeTemp(t: TestContext, files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rails-trace-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [rel, text] of Object.entries(files)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  }
  return root;
}

test('trace maps examples/backend routes cleanly with <=1 hop and zero pinball flags', () => {
  const backendRoot = path.resolve('examples/backend');
  const result = traceProject(backendRoot, ts);
  assert.ok(result.routes.length >= 3, JSON.stringify(result.routes));
  assert.equal(result.pinballCount, 0, JSON.stringify(result.routes));
  const post = result.routes.find(r => r.method === 'POST' && r.path === '/');
  assert.ok(post, 'Expected POST / route');
  assert.equal(post.maxHops, 1);
  assert.equal(post.validated, true);
  assert.ok(post.authSignals.length > 0);
  assert.ok(post.dbOps.includes('sql'));
});

test('trace detects multi-hop pinball indirection across files and ignores non-HTTP map/context get()', t => {
  const root = makeTemp(t, {
    'src/routes.ts': [
      'import { Hono } from "hono";',
      'import { createOrder } from "./controller.js";',
      'export const app = new Hono();',
      'const cache = new Map<string, string>();',
      'app.post("/orders", async (c) => {',
      '  const v = cache.get("k");',
      '  return c.json(await createOrder(c.get("actor"), v));',
      '});',
    ].join('\n'),
    'src/controller.ts': 'import { runOrder } from "./service.js"; export async function createOrder(a: unknown, v: unknown) { return runOrder(a, v); }',
    'src/service.ts': 'import { saveOrder } from "./repo.js"; export async function runOrder(a: unknown, v: unknown) { return saveOrder(a, v); }',
    'src/repo.ts': 'import { mapDto } from "./mapper.js"; export async function saveOrder(a: unknown, v: unknown) { return mapDto(await db.insert(orders).values({ a, v })); }',
    'src/mapper.ts': 'export function mapDto(row: unknown) { return row; }',
  });
  const result = traceProject(root, ts, { maxHops: 2 });
  assert.equal(result.routes.length, 1);
  const route = result.routes[0];
  assert.ok(route);
  assert.equal(route.method, 'POST');
  assert.equal(route.path, '/orders');
  assert.equal(route.maxHops, 4);
  assert.equal(route.filesTouched.length, 5);
  assert.ok(route.flags.includes('PINBALL_INDIRECTION'));
  assert.match(formatTraceAgent(result), /PINBALL_INDIRECTION/);
});

test('trace flags UNVALIDATED_WRITE and MUTATION_NO_SCOPE', t => {
  const root = makeTemp(t, {
    'src/routes.ts': [
      'app.post("/items", async (c) => { const body = await c.req.json(); return c.json(body); });',
      'app.delete("/items/:id", async (c) => { await db.delete(items); return c.json({ ok: true }); });',
    ].join('\n'),
  });
  const result = traceProject(root, ts);
  const post = result.routes.find(r => r.method === 'POST');
  const del = result.routes.find(r => r.method === 'DELETE');
  assert.ok(post?.flags.includes('UNVALIDATED_WRITE'));
  assert.ok(del?.flags.includes('MUTATION_NO_SCOPE'));
});

test('trace CLI supports agent, pr, and json formats', () => {
  const backendRoot = path.resolve('examples/backend');
  for (const format of ['agent', 'pr', 'json']) {
    const res = spawnSync(process.execPath, [cli, 'trace', '--root', backendRoot, '--format', format], {
      encoding: 'utf8',
      env: { ...process.env, TS_RAILS_TYPESCRIPT_PATH: require.resolve('typescript') },
    });
    assert.equal(res.status, 0, res.stderr);
    if (format === 'json') assert.ok(JSON.parse(res.stdout).routes.length >= 3);
    if (format === 'pr') assert.match(res.stdout, /\| Method \| Path \| Location \|/);
    if (format === 'agent') assert.match(res.stdout, /ts-rails-audit trace/);
  }
});
