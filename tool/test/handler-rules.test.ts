import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import type { Finding } from '../src/types/report.js';
import { inspectHandlers } from '../src/rules/handlers.js';
import { inspectSource } from '../src/rules/syntax.js';

type Hit = Pick<Finding, 'code' | 'severity' | 'line' | 'detail'>;
function inspect(text: string, run = inspectHandlers): Hit[] {
  const hits: Hit[] = [];
  run(ts.createSourceFile('a.controller.ts', text, ts.ScriptTarget.Latest, true), ts,
    (code, severity, line, detail) => { hits.push({ code, severity, line, detail }); });
  return hits;
}
const codes = (text: string) => inspect(text).map(hit => hit.code);
const handler = (body: string, name = 'h') => `export const ${name} = factory.createHandlers(async (c) => {\n${body}\n});\n`;
const ladder = `try { return c.json(await run()); } catch (error) {
  if (error instanceof ActorError) return c.json({ error: error.message }, 401);
  if (isNotFound(error)) return c.json({ error: 'missing' }, 404);
  return c.json({ error: 'internal' }, 500);
}`;

test('HANDLER_ERROR_LADDER reports the ladder copied across handlers once, with every line', () => {
  const hits = inspect(handler(ladder, 'a') + handler(ladder, 'b') + handler(ladder, 'd'));
  assert.deepEqual(hits.map(hit => hit.code), ['HANDLER_ERROR_LADDER']);
  assert.equal(hits[0]?.line, 1);
  assert.match(hits[0]?.detail ?? '', /3 handlers \(lines 1, 8, 15\)/);
});

test('HANDLER_ERROR_LADDER also sees instanceof ladders after an attempt helper', () => {
  const body = `const { data, error } = await attempt(async () => c.json(await run()));
if (!data) { if (error instanceof A) return c.json({}, 401); if (error instanceof B) return c.json({}, 404); }
return data;`;
  assert.deepEqual(codes(handler(body, 'a') + handler(body, 'b')), ['HANDLER_ERROR_LADDER']);
});

test('HANDLER_ERROR_LADDER accepts one ladder, or one shared failure function', () => {
  assert.deepEqual(codes(handler(ladder)), []);
  const shared = `function failure(c, operation, error) {
  if (error instanceof A) return c.json({}, 401);
  if (error instanceof B) return c.json({}, 404);
  return c.json({ error: 'internal' }, 500);
}
`;
  const body = `const { data, error } = await attempt(async () => c.json(await run()));
if (!data) return failure(c, 'run', error);
return data;`;
  assert.deepEqual(codes(shared + handler(body, 'a') + handler(body, 'b')), []);
});

test('HANDLER_MULTIPLE_TRY flags a second try in one handler, not one try per handler', () => {
  const json = `let body; try { body = await c.req.json(); } catch { return c.json({}, 400); }`;
  const service = `try { return c.json(await run(body)); } catch (error) { return c.json({}, 500); }`;
  const hits = inspect(handler(json + '\n' + service));
  assert.deepEqual(hits.map(hit => hit.code), ['HANDLER_MULTIPLE_TRY']);
  assert.equal(hits[0]?.line, 3);
  assert.deepEqual(codes(handler(service, 'a') + handler(service, 'b')), []);
});

test('HANDLER_COMPOUND_GUARD flags five or more joined checks that return one response', () => {
  const guard = (checks: string[]) => handler(`const body = await c.req.json();\nif (${checks.join(' || ')}) {\n  return c.json({ error: 'invalid' }, 400);\n}\nreturn c.json({});`);
  const hits = inspect(guard(['!a(body)', '(!b(body) || !d(body))', '(x && y)', '!e(body)']));
  assert.deepEqual(hits.map(hit => hit.code), ['HANDLER_COMPOUND_GUARD']);
  assert.match(hits[0]?.detail ?? '', /5 checks/);
  assert.equal(hits[0]?.line, 3);
  assert.deepEqual(codes(guard(['!a(body)', '!b(body)', '!d(body)', '!e(body)'])), []);
  assert.deepEqual(codes(handler(`const q = c.req.query('q'); if (a || b || d || e || f) audit(q); return c.json({});`)), []);
});

test('HANDLER_COMPOUND_GUARD counts fields: narrowing one value is a single rule', () => {
  const guard = (condition: string) => codes(handler(`if (${condition}) return c.json({ error: 'invalid' }, 400); return c.json({});`));
  const shape = `!body || typeof body !== 'object' || Array.isArray(body)`;
  assert.deepEqual(guard(`${shape} || !('count' in body) || typeof body.count !== 'number' || body.count < 0 || body.count > 10`), []);
  assert.deepEqual(guard(`${shape} || !Array.isArray(body.ids) || body.ids.length === 0 || !body.ids.every((id) => id > 0)`), []);
  assert.deepEqual(guard(`${shape} || typeof body.name !== 'string' || typeof body.email !== 'string'`), ['HANDLER_COMPOUND_GUARD']);
  assert.deepEqual(guard(`!Number.isSafeInteger(code) || code <= 0 || typeof tag !== 'string' || tag.trim().length < 1 || tag.trim().length > 6`), ['HANDLER_COMPOUND_GUARD']);
});

test('HANDLER_DB_ERROR_CODE applies to controllers with a service or repository, not colocated SQL', () => {
  const source = `const isUnique = (error) => error.code === "23505";\n` + handler('return c.json(await run());');
  assert.deepEqual(codes(`import { run } from '../services/run.service.ts';\n` + source), ['HANDLER_DB_ERROR_CODE']);
  assert.deepEqual(codes(`import { db } from '../db.ts';\n` + source), []);
  const imported = `import { run } from '../services/run.service.ts';\n`;
  assert.deepEqual(codes(imported + handler('if (e.errorNum === 1) return c.json({}, 409); return c.json({});')), ['HANDLER_DB_ERROR_CODE']);
  assert.deepEqual(codes(imported + handler('if (body.code === "ABCDE" || body.code === "12345") return c.json({}, 409); return c.json({});')), []);
  assert.deepEqual(codes(imported + `const isUnique = (error) => error.code === "23505";`), []);
});

test('HANDLER_ERROR_LEAK follows error.message into a 5xx response', () => {
  const direct = `try { return c.json(await run()); } catch (error) { return c.json({ error: error.message }, 500); }`;
  const local = `const { data, error } = await attempt(run);
if (!data) {
  const message = error instanceof Error ? error.message : 'Error interno';
  logger.error(message);
  return c.json({ ok: false, errorMessage: message }, 500);
}
return data;`;
  assert.deepEqual(codes(handler(direct)), ['HANDLER_ERROR_LEAK']);
  const hits = inspect(handler(local));
  assert.deepEqual(hits.map(hit => hit.code), ['HANDLER_ERROR_LEAK']);
  assert.equal(hits[0]?.line, 6);
});

test('HANDLER_ERROR_LEAK ignores 4xx domain messages, generic text and logged-only messages', () => {
  assert.deepEqual(codes(handler(`try { return c.json(await run()); } catch (error) { return c.json({ error: error.message }, 409); }`)), []);
  assert.deepEqual(codes(handler(`const { data, error } = await attempt(run);
if (!data) { const message = error.message; logger.error(message); return c.json({ error: 'Error interno', message: 'fijo' }, 500); }
return data;`)), []);
});

test('fetch callbacks and plain functions are not HTTP handlers', () => {
  assert.deepEqual(codes(`const load = (r) => { try { a(); } catch {} try { b(); } catch {} return r.json(); };`), []);
  assert.deepEqual(codes(`function work(job) { try { a(); } catch {} try { b(); } catch {} return job.id; }`), []);
});

test('a typed req.json<T>() is reported as an unvalidated cast', () => {
  const cast = (text: string) => inspect(text, inspectSource).filter(hit => hit.code === 'UNVALIDATED_JSON_CAST').length;
  assert.equal(cast(handler('const body = await c.req.json<Order>(); return c.json(body);')), 1);
  assert.equal(cast(handler('const body = await c.req.json<unknown>(); return c.json({});')), 0);
  assert.equal(cast(handler('const body = await c.req.json(); return c.json({});')), 0);
  assert.equal(cast('const x = client.json<Order>("/orders");'), 0);
});
