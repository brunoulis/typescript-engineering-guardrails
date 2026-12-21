import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readConfig } from '../src/core/config.js';

const cli = path.resolve(__dirname, '../../../scripts/ts-rails-audit.cjs');

function runCli(args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], {
    encoding: 'utf8',
    env: { ...process.env, TS_RAILS_TYPESCRIPT_PATH: require.resolve('typescript') },
  });
}

function makeTemp(t: TestContext, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('rules subcommand reads, adds, deduplicates, and preserves prose', t => {
  const root = makeTemp(t, 'rails-rules-');
  const empty = runCli(['rules', '--root', root, '--format', 'json']);
  assert.equal(empty.status, 0, empty.stderr);
  assert.deepEqual(JSON.parse(empty.stdout).rules, []);

  const first = runCli(['rules', '--root', root, '--add', 'Use   Zod at ingress.', '--add', 'Use Zod at ingress.', '--format', 'json']);
  assert.equal(first.status, 0, first.stderr);
  const parsed = JSON.parse(first.stdout);
  assert.deepEqual(parsed.rules, ['Use Zod at ingress.']);
  assert.deepEqual(parsed.added, ['Use Zod at ingress.']);
  assert.deepEqual(parsed.skipped, ['Use Zod at ingress.']);

  const rulesFile = path.join(root, 'ts/RULES.md');
  fs.appendFileSync(rulesFile, '\n## Notes\nKeep prose intact.\n');
  const second = runCli(['rules', '--root', root, '--add', 'Keep functions flat.']);
  assert.equal(second.status, 0, second.stderr);
  const content = fs.readFileSync(rulesFile, 'utf8');
  assert.match(content, /Keep prose intact\./);
  assert.match(content, /- Keep functions flat\./);
});

test('explain lists all rules and shows one playbook', () => {
  const list = runCli(['explain', '--format', 'json']);
  assert.equal(list.status, 0, list.stderr);
  const rules = JSON.parse(list.stdout).rules as { id: string }[];
  assert.ok(rules.some(r => r.id === 'SINGLE_IMPL_INTERFACE'));

  const one = runCli(['explain', 'single_impl_interface']);
  assert.equal(one.status, 0, one.stderr);
  assert.match(one.stdout, /SINGLE_IMPL_INTERFACE/);
  assert.match(one.stdout, /Minimal:/);

  assert.equal(runCli(['explain', 'NO_SUCH_RULE']).status, 1);
});

test('init previews and writes validated .ts-rails.json without silent overwrite', t => {
  const root = makeTemp(t, 'rails-init-');
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'tsconfig.json'), '{}');

  const preview = runCli(['init', '--root', root, '--dry-run']);
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(fs.existsSync(path.join(root, '.ts-rails.json')), false);
  const previewConfig = JSON.parse(preview.stdout);
  assert.equal(previewConfig.mode, 'typed');
  assert.deepEqual(previewConfig.paths, ['src']);

  assert.equal(runCli(['init', '--root', root]).status, 0);
  const configPath = path.join(root, '.ts-rails.json');
  assert.equal(readConfig(configPath).mode, 'typed');
  assert.equal(runCli(['init', '--root', root]).status, 1);
  assert.equal(runCli(['init', '--root', root, '--force']).status, 0);
});

test('watch runs --once and --max-cycles 2 cleanly', t => {
  const root = makeTemp(t, 'rails-watch-');
  fs.writeFileSync(path.join(root, 'a.ts'), 'export const x: any = 1;\n');
  const once = runCli(['watch', '--root', root, '--once']);
  assert.equal(once.status, 0, once.stderr);
  assert.match(once.stdout, /EXPLICIT_ANY/);

  const two = runCli(['watch', '--root', root, '--max-cycles', '2', '--interval-ms', '100']);
  assert.equal(two.status, 0, two.stderr);
  assert.match(two.stdout, /EXPLICIT_ANY/);
});

test('gate enforces unfinished stubs, test-count ratchet (including HEAD), skip semantics, and stall detection', t => {
  const root = makeTemp(t, 'rails-gate-');
  assert.equal(spawnSync('git', ['init'], { cwd: root }).status, 0);
  assert.equal(spawnSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root }).status, 0);
  assert.equal(spawnSync('git', ['config', 'user.name', 'Test User'], { cwd: root }).status, 0);

  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src/app.ts'), 'export function add(a: number, b: number) { return a + b; }\n');
  fs.writeFileSync(path.join(root, 'src/app.test.ts'), 'test("adds", () => { assert.equal(1 + 1, 2); assert.ok(true); });\n');

  const pass = runCli(['gate', '--root', root, '--skip', 'typecheck,test', '--format', 'json']);
  assert.equal(pass.status, 0, pass.stderr + pass.stdout);
  const passDoc = JSON.parse(pass.stdout);
  assert.equal(passDoc.passed, true);
  assert.equal(passDoc.tests, 1);
  assert.equal(passDoc.assertions, 2);
  assert.equal(passDoc.checks.find((c: { name: string }) => c.name === 'typecheck').status, 'skip');

  const pr = runCli(['gate', '--root', root, '--skip', 'typecheck,test', '--format', 'pr']);
  assert.equal(pr.status, 0, pr.stderr);
  assert.match(pr.stdout, /### TypeScript Guardrails Gate — PASS/);

  // Commit the baseline, then delete working copy AND drop a test — HEAD baseline must still enforce!
  assert.equal(spawnSync('git', ['add', '.'], { cwd: root }).status, 0);
  assert.equal(spawnSync('git', ['commit', '-m', 'baseline'], { cwd: root }).status, 0);
  fs.unlinkSync(path.join(root, '.ts-guardrails/gate-baseline.json'));
  fs.writeFileSync(path.join(root, 'src/app.test.ts'), 'test("adds", () => { assert.equal(1 + 1, 2); });\n');
  const drop = runCli(['gate', '--root', root, '--skip', 'typecheck,test']);
  assert.equal(drop.status, 1);
  assert.match(drop.stdout, /assertions 1 < baseline 2/);

  // Restore test and test unfinished stub + 3-change stall detection
  fs.writeFileSync(path.join(root, 'src/app.test.ts'), 'test("adds", () => { assert.equal(1 + 1, 2); assert.ok(true); });\n');
  for (let i = 1; i <= 4; i++) {
    fs.writeFileSync(path.join(root, 'src/app.ts'), `export function stub${i}() { throw new Error("TODO implement"); }\n`);
    const res = runCli(['gate', '--root', root, '--skip', 'typecheck,test']);
    assert.equal(res.status, 1);
    assert.match(res.stdout, /unfinished/);
    if (i === 4) assert.match(res.stdout, /stalled:/);
  }
});
