import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readConfig } from '../src/core/config.js';
import { matchesGlob } from '../src/core/git-scope.js';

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

test('matchesGlob handles exact paths, *, **, and ?', () => {
  assert.equal(matchesGlob('src/routes/**', 'src/routes/orders.ts'), true);
  assert.equal(matchesGlob('src/routes/**', 'src/routes/v1/orders.ts'), true);
  assert.equal(matchesGlob('src/routes/**', 'src/db/schema.ts'), false);
  assert.equal(matchesGlob('src/**/*.ts', 'src/app.ts'), true);
  assert.equal(matchesGlob('src/**/*.ts', 'src/a/b/app.ts'), true);
  assert.equal(matchesGlob('test/*.test.ts', 'test/orders.test.ts'), true);
  assert.equal(matchesGlob('test/*.test.ts', 'test/sub/orders.test.ts'), false);
  assert.equal(matchesGlob('src/?.ts', 'src/a.ts'), true);
  assert.equal(matchesGlob('src/?.ts', 'src/ab.ts'), false);
  // Non-segment-bounded **/ must not make the slash optional.
  assert.equal(matchesGlob('src/auth**/index.ts', 'src/authindex.ts'), false);
  assert.equal(matchesGlob('src/auth**/index.ts', 'src/auth_v2/index.ts'), true);
  // Windows separators, leading ./, and regex metacharacters.
  assert.equal(matchesGlob('.\\src\\a+b(1).ts', 'src/a+b(1).ts'), true);
  assert.equal(matchesGlob('src/a+b(1).ts', 'src/aab1.ts'), false);
});

test('gate --no-update-baseline and --write-scope enforce worker isolation', t => {
  const root = makeTemp(t, 'rails-gate-worker-');
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src/app.ts'), 'export function add(a: number, b: number) { return a + b; }\n');
  fs.writeFileSync(path.join(root, 'src/app.test.ts'), 'test("adds", () => { assert.equal(1 + 1, 2); });\n');

  // Non-git repo fails --write-scope honestly.
  const noGit = runCli(['gate', '--root', root, '--skip', 'typecheck,test', '--write-scope', 'src/**']);
  assert.equal(noGit.status, 1);
  assert.match(noGit.stdout, /FAIL\s+write-scope/);

  // --no-update-baseline does not create baseline file and does not falsely claim initialization.
  const noCreate = runCli(['gate', '--root', root, '--skip', 'typecheck,test', '--no-update-baseline', '--format', 'json']);
  assert.equal(noCreate.status, 0, noCreate.stderr + noCreate.stdout);
  const noCreateDoc = JSON.parse(noCreate.stdout);
  assert.equal(noCreateDoc.baselineWritten, false);
  assert.equal(fs.existsSync(path.join(root, '.ts-guardrails/gate-baseline.json')), false);
  assert.match(noCreateDoc.checks.find((c: { name: string }) => c.name === 'test-count').detail, /no baseline; --no-update-baseline/);

  // PR format includes notes for --no-update-baseline.
  const prNoCreate = runCli(['gate', '--root', root, '--skip', 'typecheck,test', '--no-update-baseline', '--format', 'pr']);
  assert.equal(prNoCreate.status, 0, prNoCreate.stderr + prNoCreate.stdout);
  assert.match(prNoCreate.stdout, /#### Notes/);
  assert.match(prNoCreate.stdout, /--no-update-baseline/);

  // Empty --write-scope fails with usage error rather than silently disabling enforcement.
  const emptyScope = runCli(['gate', '--root', root, '--skip', 'typecheck,test', '--write-scope', ' , ']);
  assert.equal(emptyScope.status, 1);
  assert.match(emptyScope.stderr, /--write-scope requires at least one non-empty glob/);

  // Initialize git: unborn HEAD checks staged + untracked files before first commit.
  assert.equal(spawnSync('git', ['init'], { cwd: root }).status, 0);
  assert.equal(spawnSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root }).status, 0);
  assert.equal(spawnSync('git', ['config', 'user.name', 'Test User'], { cwd: root }).status, 0);
  assert.equal(spawnSync('git', ['add', 'src/app.ts'], { cwd: root }).status, 0);
  const unborn = runCli(['gate', '--root', root, '--skip', 'typecheck,test', '--write-scope', 'src/app.ts', '--no-update-baseline']);
  assert.equal(unborn.status, 1);
  assert.match(unborn.stdout, /src\/app\.test\.ts: outside --write-scope/);

  // Establish baseline and commit.
  assert.equal(runCli(['gate', '--root', root, '--skip', 'typecheck,test']).status, 0);
  const baselinePath = path.join(root, '.ts-guardrails/gate-baseline.json');
  const before = fs.readFileSync(baselinePath, 'utf8');
  fs.writeFileSync(path.join(root, 'README.md'), '# outside scope content for rename detection\n');
  assert.equal(spawnSync('git', ['add', '.'], { cwd: root }).status, 0);
  assert.equal(spawnSync('git', ['commit', '-m', 'init'], { cwd: root }).status, 0);

  // Edit in-scope + exempt ts/RULES.md + add test with --no-update-baseline => PASS & baseline untouched.
  fs.writeFileSync(path.join(root, 'src/app.ts'), 'export function add(a: number, b: number) { return a + b + 0; }\n');
  fs.writeFileSync(path.join(root, 'src/app.test.ts'), 'test("adds", () => { assert.equal(1 + 1, 2); assert.equal(2 + 2, 4); });\n');
  fs.mkdirSync(path.join(root, 'ts'), { recursive: true });
  fs.writeFileSync(path.join(root, 'ts/RULES.md'), '- keep endpoints linear\n');
  const inScope = runCli(['gate', '--root', root, '--skip', 'typecheck,test', '--write-scope', 'src/**', '--no-update-baseline']);
  assert.equal(inScope.status, 0, inScope.stderr + inScope.stdout);
  assert.match(inScope.stdout, /PASS\s+write-scope/);
  assert.match(inScope.stdout, /unchanged \(--no-update-baseline/);
  assert.equal(fs.readFileSync(baselinePath, 'utf8'), before);

  // Rename from outside scope into scope must STILL fail (--no-renames).
  assert.equal(spawnSync('git', ['mv', 'README.md', 'src/README.md'], { cwd: root }).status, 0);
  const renameOut = runCli(['gate', '--root', root, '--skip', 'typecheck,test', '--write-scope', 'src/**', '--no-update-baseline']);
  assert.equal(renameOut.status, 1, renameOut.stdout);
  assert.match(renameOut.stdout, /FAIL\s+write-scope/);
  assert.match(renameOut.stdout, /README\.md: outside --write-scope/);
  assert.equal(spawnSync('git', ['mv', 'src/README.md', 'README.md'], { cwd: root }).status, 0);

  // Invalid --base fails honestly.
  const badBase = runCli(['gate', '--root', root, '--skip', 'typecheck,test', '--write-scope', 'src/**', '--base', 'no-such-ref', '--no-update-baseline']);
  assert.equal(badBase.status, 1);
  assert.match(badBase.stdout, /FAIL\s+write-scope/);

  // Dropping a test still fails even with --no-update-baseline, and read-only .ts-guardrails never crashes recordStall.
  fs.writeFileSync(path.join(root, 'src/app.test.ts'), 'export const empty = 1;\n');
  const guardDir = path.join(root, '.ts-guardrails');
  if (process.platform !== 'win32') fs.chmodSync(guardDir, 0o555);
  try {
    const drop = runCli(['gate', '--root', root, '--skip', 'typecheck,test', '--no-update-baseline']);
    assert.equal(drop.status, 1);
    assert.match(drop.stdout, /FAIL\s+test-count/);
    assert.match(drop.stdout, /gate: FAIL/);
    assert.equal(fs.readFileSync(baselinePath, 'utf8'), before);
  } finally {
    if (process.platform !== 'win32') fs.chmodSync(guardDir, 0o755);
  }
});
