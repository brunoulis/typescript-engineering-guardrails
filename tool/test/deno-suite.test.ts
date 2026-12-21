import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import ts from 'typescript';
import { audit } from '../src/core/audit.js';
import { auditDenoPerms, formatDenoPermsAgent } from '../src/core/deno-perms.js';
import { inspectDeps } from '../src/core/deps.js';
import { traceProject } from '../src/core/trace.js';
import { runGate } from '../src/commands/gate.js';

const cli = path.resolve(__dirname, '../../../scripts/ts-rails-audit.cjs');
const mcp = path.resolve(__dirname, '../../../scripts/ts-rails-mcp.cjs');
const hasDeno = spawnSync('deno', ['--version'], { encoding: 'utf8' }).status === 0;

function makeTemp(t: TestContext, files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rails-deno-suite-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [rel, text] of Object.entries(files)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  }
  return root;
}

test('5 new Deno AST rules detect real issues and ignore legitimate code', t => {
  const root = makeTemp(t, {
    'deno.json': JSON.stringify({
      imports: {
        bad: 'npm:hono',
        good: 'npm:hono@^4.13.19',
        badJsr: 'jsr:@std/http/status',
        goodJsr: 'jsr:@std/assert@^1.0.0',
      },
    }),
    'src/bad.ts': [
      'import { Hono } from "npm:hono";',
      'export { assert } from "jsr:@std/assert";',
      'const m = await import("npm:zod");',
      'const cmd = new Deno.Command("sh", { args: ["-c", userInput] });',
      'Deno.serve((req) => new Response("ok"));',
      'const a = Deno.env.get("PORT")!;',
      'const b = Deno.env.get("HOST") as string;',
      'const s = Deno.env.get("JWT_SECRET") ?? "dev-secret";',
      'Deno.test({ name: "leak", sanitizeOps: false, fn() {} });',
      'void Hono; void m; void cmd; void a; void b; void s;',
    ].join('\n'),
    'src/good.ts': [
      'import { Hono } from "npm:hono@4.13.19";',
      'import { exists } from "node:fs";',
      'const cmd = new Deno.Command("./worker", { args: [userInput] });',
      'const ac = new AbortController();',
      'Deno.serve({ signal: ac.signal }, () => new Response("ok"));',
      'const port = Deno.env.get("PORT"); if (!port) throw Error("PORT required");',
      'const level = Deno.env.get("LOG_LEVEL") ?? "info";',
      'Deno.test({ name: "clean", fn() {} });',
      'void Hono; void exists; void cmd; void port; void level;',
    ].join('\n'),
  });

  const report = audit(root, ts);
  const byFile = (file: string, code: string) => report.results.filter(f => f.file === file && f.code === code).length;

  assert.equal(byFile('deno.json', 'DENO_UNPINNED_SPECIFIER'), 2);
  assert.equal(byFile('src/bad.ts', 'DENO_UNPINNED_SPECIFIER'), 3);
  assert.equal(byFile('src/bad.ts', 'DENO_COMMAND_SHELL'), 1);
  assert.equal(byFile('src/bad.ts', 'DENO_SERVE_NO_ERROR_OR_SIGNAL'), 1);
  assert.equal(byFile('src/bad.ts', 'DENO_UNVALIDATED_ENV_ASSERTION'), 3);
  assert.equal(byFile('src/bad.ts', 'DENO_TEST_SANITIZER_DISABLED'), 1);

  for (const code of [
    'DENO_UNPINNED_SPECIFIER', 'DENO_COMMAND_SHELL', 'DENO_SERVE_NO_ERROR_OR_SIGNAL',
    'DENO_UNVALIDATED_ENV_ASSERTION', 'DENO_TEST_SANITIZER_DISABLED',
  ]) {
    assert.equal(byFile('src/good.ts', code), 0, `Unexpected ${code} in src/good.ts`);
  }
});

test('deno-perms cross-checks task flags against detected source capabilities', t => {
  const root = makeTemp(t, {
    'deno.jsonc': JSON.stringify({
      tasks: {
        broad: 'deno run -A src/main.ts',
        sloppy: 'deno run --allow-env --allow-write src/main.ts',
        tight: 'deno run --allow-net --allow-env=PORT src/main.ts',
      },
    }),
    'src/main.ts': 'const p = Deno.env.get("PORT"); Deno.serve(() => new Response(p));\n',
  });

  const report = auditDenoPerms(root, ts);
  assert.deepEqual(report.usedKinds, ['env', 'net']);
  assert.deepEqual(report.suggestedFlags, ['--allow-env=PORT', '--allow-net']);
  const byName = new Map(report.tasks.map(task => [task.name, task]));
  assert.ok(byName.get('broad')?.issues.some(i => i.code === 'ALLOW_ALL'));
  assert.ok(byName.get('sloppy')?.issues.some(i => i.code === 'OVER_BROAD' && i.kind === 'env'));
  assert.ok(byName.get('sloppy')?.issues.some(i => i.code === 'UNUSED_GRANT' && i.kind === 'write'));
  assert.ok(byName.get('sloppy')?.issues.some(i => i.code === 'MISSING_GRANT' && i.kind === 'net'));
  assert.equal(byName.get('tight')?.issues.length, 0);
  assert.match(formatDenoPermsAgent(report), /ALLOW_ALL/);

  const res = spawnSync(process.execPath, [cli, 'deno-perms', '--root', root, '--format', 'pr'], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /### Deno Permissions Audit/);
});

test('trace resolves deno.json imports / importMap aliases and Deno.serve inline handlers', t => {
  const root = makeTemp(t, {
    'deno.json': JSON.stringify({ importMap: 'import_map.json' }),
    'import_map.json': JSON.stringify({ imports: { '@/': './src/' } }),
    'src/routes.ts': [
      'import { step1 } from "@/step1.ts";',
      'Deno.serve(async (req) => new Response(String(await step1(req))));',
    ].join('\n'),
    'src/step1.ts': 'import { step2 } from "@/step2.ts"; export function step1(x: unknown) { return step2(x); }',
    'src/step2.ts': 'import { step3 } from "@/step3.ts"; export function step2(x: unknown) { return step3(x); }',
    'src/step3.ts': 'export function step3(x: unknown) { return x; }',
  });
  const result = traceProject(root, ts, { maxHops: 2 });
  assert.equal(result.routes.length, 1);
  assert.equal(result.routes[0]?.method, 'SERVE');
  assert.equal(result.routes[0]?.maxHops, 3);
  assert.ok(result.routes[0]?.flags.includes('PINBALL_INDIRECTION'));
});

test('deps parses real Deno 2.x deno.lock specifiers, duplicates, unpinned imports, and workspaces', t => {
  const root = makeTemp(t, {
    'deno.json': JSON.stringify({
      workspace: ['./pkg-a', './pkg-b'],
      imports: {
        '@/': './src/',
        hono: 'npm:hono@^4.13.0',
        zod: 'npm:zod',
        assert: 'jsr:@std/assert@^1.0.0',
      },
    }),
    'deno.lock': JSON.stringify({
      version: '5',
      specifiers: {
        'npm:hono@^4.13.0': '4.13.19',
        'jsr:@std/assert@^1.0.0': '1.0.10',
      },
      jsr: {
        '@std/assert@1.0.10': {},
        '@std/assert@1.0.9': {},
      },
      npm: {
        'hono@4.13.19': {},
      },
    }),
  });
  const report = inspectDeps(root);
  assert.deepEqual(report.denoWorkspaceMembers, ['./pkg-a', './pkg-b']);
  const byName = new Map(report.entries.map(e => [e.name, e]));
  assert.equal(byName.get('hono')?.locked, '4.13.19');
  assert.equal(byName.get('hono')?.status, 'OK');
  assert.equal(byName.get('assert')?.locked, '1.0.10');
  assert.equal(byName.get('zod')?.status, 'UNPINNED');
  assert.equal(report.duplicates.length, 1);
  assert.equal(report.duplicates[0]?.name, 'jsr:@std/assert');
  assert.equal(report.duplicates[0]?.topVersion, '1.0.10');
  assert.deepEqual(report.duplicates[0]?.nestedVersions, ['1.0.9']);
});

test('gate runs native Deno fmt, lint, check, and test on a Deno project', { skip: !hasDeno }, t => {
  const root = makeTemp(t, {
    'deno.json': '{}\n',
    'mod.ts': 'export function add(a: number, b: number): number {\n  return a + b;\n}\n',
    'mod_test.ts': 'import { add } from "./mod.ts";\n\nDeno.test("adds", () => {\n  if (add(1, 2) !== 3) throw new Error("bad");\n});\n',
  });
  const result = runGate({ root, skip: new Set(['audit']) });
  assert.equal(result.passed, true, JSON.stringify(result.checks, null, 2));
  assert.equal(result.checks.find(c => c.name === 'fmt')?.status, 'pass');
  assert.equal(result.checks.find(c => c.name === 'lint')?.status, 'pass');
  assert.equal(result.checks.find(c => c.name === 'typecheck')?.status, 'pass');
  assert.equal(result.checks.find(c => c.name === 'test')?.status, 'pass');

  const skipped = runGate({ root, skip: new Set(['fmt', 'lint', 'typecheck', 'test', 'audit']) });
  assert.equal(skipped.checks.find(c => c.name === 'fmt')?.status, 'skip');
  assert.equal(skipped.checks.find(c => c.name === 'lint')?.status, 'skip');
});

test('auditor wrapper and MCP server run natively on Deno without Node', { skip: !hasDeno }, () => {
  const wrapper = spawnSync('sh', ['scripts/run-audit.sh', 'deno-perms', '--root', 'examples/data', '--format', 'agent'], {
    encoding: 'utf8',
    env: { ...process.env, TS_RAILS_RUNTIME: 'deno' },
  });
  assert.equal(wrapper.status, 0, wrapper.stderr);
  assert.match(wrapper.stderr, /runtime=deno/);
  assert.match(wrapper.stdout, /ts-rails-audit deno-perms/);

  const input = [
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }),
    JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'ts_rails_deno_perms', arguments: { root: 'examples/data' } } }),
  ].join('\n') + '\n';
  const mcpRes = spawnSync('deno', ['run', '--no-prompt', '--allow-read', '--allow-env', mcp], {
    input,
    encoding: 'utf8',
  });
  assert.equal(mcpRes.status, 0, mcpRes.stderr);
  const frames = mcpRes.stdout.trim().split('\n').map(l => JSON.parse(l) as { id: number; result?: { content: { text: string }[] } });
  assert.equal(frames.length, 2);
  assert.match(frames[1]?.result?.content[0]?.text ?? '', /ts-rails-audit deno-perms/);
});
