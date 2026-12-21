import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { formatDepsAgent, inspectDeps } from '../src/core/deps.js';

const cli = path.resolve(__dirname, '../../../scripts/ts-rails-audit.cjs');

function makeTemp(t: TestContext, files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rails-deps-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [rel, text] of Object.entries(files)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  }
  return root;
}

test('deps detects OK, LOCK_DRIFT, NOT_INSTALLED, UNLOCKED, and duplicate nested versions', t => {
  const root = makeTemp(t, {
    'package.json': JSON.stringify({
      name: 'demo',
      engines: { node: '>=22' },
      dependencies: { hono: '^4.0.0', zod: '^3.0.0', ghost: '^1.0.0' },
      devDependencies: { extra: '^2.0.0' },
    }),
    'package-lock.json': JSON.stringify({
      lockfileVersion: 3,
      packages: {
        'node_modules/hono': { version: '4.5.0' },
        'node_modules/zod': { version: '3.23.0' },
        'node_modules/ghost': { version: '1.0.0' },
        'node_modules/a/node_modules/zod': { version: '3.20.0' },
      },
    }),
    'node_modules/hono/package.json': JSON.stringify({ name: 'hono', version: '4.5.0' }),
    'node_modules/zod/package.json': JSON.stringify({ name: 'zod', version: '3.24.0' }),
    'node_modules/extra/package.json': JSON.stringify({ name: 'extra', version: '2.0.0' }),
  });

  const report = inspectDeps(root);
  const byName = new Map(report.entries.map(e => [e.name, e]));
  assert.equal(byName.get('hono')?.status, 'OK');
  assert.equal(byName.get('zod')?.status, 'LOCK_DRIFT');
  assert.equal(byName.get('ghost')?.status, 'NOT_INSTALLED');
  assert.equal(byName.get('extra')?.status, 'UNLOCKED');
  assert.equal(report.duplicates.length, 1);
  assert.equal(report.duplicates[0]?.name, 'zod');
  assert.deepEqual(report.duplicates[0]?.nestedVersions, ['3.20.0']);
  assert.match(formatDepsAgent(report), /LOCK_DRIFT\s+zod/);
  assert.match(formatDepsAgent(report), /DUPLICATE\s+zod/);
});

test('deps reads deno.jsonc imports and deno.lock', t => {
  const root = makeTemp(t, {
    'deno.jsonc': '{\n  // comment\n  "imports": { "@std/assert": "jsr:@std/assert@1.0.0" }\n}\n',
    'deno.lock': JSON.stringify({
      version: '5',
      specifiers: { 'jsr:@std/assert@1.0.0': '1.0.0' },
    }),
  });
  const report = inspectDeps(root);
  assert.equal(report.hasDenoConfig, true);
  assert.equal(report.entries.length, 1);
  assert.equal(report.entries[0]?.section, 'deno-imports');
  assert.equal(report.entries[0]?.locked, '1.0.0');
  assert.equal(report.entries[0]?.status, 'OK');
});

test('deps CLI supports agent, pr, and json formats', () => {
  for (const format of ['agent', 'pr', 'json']) {
    const res = spawnSync(process.execPath, [cli, 'deps', '--root', '.', '--format', format], { encoding: 'utf8' });
    assert.equal(res.status, 0, res.stderr);
    if (format === 'json') assert.ok(JSON.parse(res.stdout).hasPackageJson);
    if (format === 'pr') assert.match(res.stdout, /### R0a Dependency Inventory/);
    if (format === 'agent') assert.match(res.stdout, /ts-rails-audit deps/);
  }
});
