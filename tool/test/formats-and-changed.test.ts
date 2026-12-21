import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import Ajv from 'ajv';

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

function gitInit(root: string): void {
  assert.equal(spawnSync('git', ['init'], { cwd: root }).status, 0);
  assert.equal(spawnSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root }).status, 0);
  assert.equal(spawnSync('git', ['config', 'user.name', 'Test User'], { cwd: root }).status, 0);
}

test('--format agent groups leads, hides P3 unless --verbose, and prints rules reminder', t => {
  const root = makeTemp(t, 'rails-agent-');
  fs.mkdirSync(path.join(root, 'ts'));
  fs.writeFileSync(path.join(root, 'ts/RULES.md'), '- Avoid explicit any.\n');
  fs.writeFileSync(path.join(root, 'sample.ts'), 'const a: any = 1;\nconst b: any = 2;\nconst c = a!;\n');
  const compact = runCli(['--root', root, '--format', 'agent']);
  assert.equal(compact.status, 0, compact.stderr);
  assert.match(compact.stdout, /rules: 1 project rule\(s\)/);
  assert.match(compact.stdout, /P2  EXPLICIT_ANY sample\.ts:1,2 -> /);
  assert.match(compact.stdout, /1 P3 lead\(s\) hidden; pass --verbose/);
  assert.match(compact.stdout, /verdict: PASS/);

  const verbose = runCli(['--root', root, '--format', 'agent', '--verbose']);
  assert.equal(verbose.status, 0, verbose.stderr);
  assert.match(verbose.stdout, /P3  NON_NULL_ASSERTION sample\.ts:3 -> /);
});

test('--format pr renders a compact Markdown table', t => {
  const root = makeTemp(t, 'rails-pr-');
  fs.writeFileSync(path.join(root, 'a.ts'), 'export const x: any = 1;\n');
  const res = runCli(['--root', root, '--format', 'pr']);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /### TypeScript Engineering Guardrails — COMPLETE/);
  assert.match(res.stdout, /\| Severity \| Rule \| Location \| Minimal check \|/);
  assert.match(res.stdout, /`EXPLICIT_ANY`/);
});

test('--format guardrails matches canonical Draft-07 schema for complete and --changed incomplete exports', t => {
  const schemaPath = path.resolve('contracts/guardrails-report.schema.json');
  const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));
  const validate = new Ajv({ strict: false, validateFormats: false }).compile(schema);

  const root = makeTemp(t, 'rails-guardrails-');
  gitInit(root);
  fs.writeFileSync(path.join(root, 'a.ts'), 'export const x: any = 1;\n');
  assert.equal(spawnSync('git', ['add', '.'], { cwd: root }).status, 0);
  assert.equal(spawnSync('git', ['commit', '-m', 'init'], { cwd: root }).status, 0);

  const complete = runCli(['--root', root, '--format', 'guardrails']);
  assert.equal(complete.status, 0, complete.stderr);
  const completeDoc = JSON.parse(complete.stdout);
  assert.equal(validate(completeDoc), true, JSON.stringify(validate.errors));
  assert.equal(completeDoc.analysisStatus, 'COMPLETE');
  assert.equal(completeDoc.producer.skill, 'typescript-engineering-guardrails');
  assert.ok(completeDoc.checks.some((c: { id: string; status: string }) => c.id === 'runtime-tests' && c.status === 'UNVERIFIED'));

  fs.writeFileSync(path.join(root, 'b.ts'), 'export const y = 2;\n');
  const incomplete = runCli(['--root', root, '--changed', '--format', 'guardrails']);
  assert.equal(incomplete.status, 0, incomplete.stderr);
  const incompleteDoc = JSON.parse(incomplete.stdout);
  assert.equal(validate(incompleteDoc), true, JSON.stringify(validate.errors));
  assert.equal(incompleteDoc.analysisStatus, 'INCOMPLETE');
  assert.equal(incompleteDoc.scope.complete, false);
  assert.ok(incompleteDoc.scope.omissions.some((o: { reason: string }) => /--changed/.test(o.reason)));
});

test('--output writes report to file with empty stdout and rejects symlinks', t => {
  const root = makeTemp(t, 'rails-output-');
  fs.writeFileSync(path.join(root, 'a.ts'), 'export const x = 1;\n');
  const out = path.join(root, 'report.json');
  const res = runCli(['--root', root, '--format', 'json', '--output', out]);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, '');
  assert.equal(JSON.parse(fs.readFileSync(out, 'utf8')).status, 'COMPLETE');

  const link = path.join(root, 'link.json');
  try { fs.symlinkSync(out, link, 'file'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EPERM') { t.skip('File symlink privilege unavailable'); return; }
    throw error;
  }
  const blocked = runCli(['--root', root, '--format', 'json', '--output', link]);
  assert.equal(blocked.status, 1);
});

test('--changed handles clean, modified, untracked, unborn HEAD, rejects --write-baseline, and errors outside Git', t => {
  const nonGit = makeTemp(t, 'rails-nongit-');
  fs.writeFileSync(path.join(nonGit, 'a.ts'), 'export const a = 1;\n');
  assert.equal(runCli(['--root', nonGit, '--changed']).status, 1);

  const root = makeTemp(t, 'rails-changed-');
  gitInit(root);
  fs.writeFileSync(path.join(root, 'a.ts'), 'export const a = 1;\n');
  // Unborn HEAD: staged/untracked files appear
  const unborn = runCli(['--root', root, '--changed', '--format', 'json']);
  assert.equal(unborn.status, 0, unborn.stderr);
  assert.equal(JSON.parse(unborn.stdout).filesInspected, 1);

  assert.equal(spawnSync('git', ['add', '.'], { cwd: root }).status, 0);
  assert.equal(spawnSync('git', ['commit', '-m', 'init'], { cwd: root }).status, 0);
  // Clean tree
  const clean = runCli(['--root', root, '--changed', '--format', 'json']);
  assert.equal(clean.status, 0, clean.stderr);
  assert.equal(JSON.parse(clean.stdout).filesInspected, 0);

  // Modified + untracked
  fs.writeFileSync(path.join(root, 'a.ts'), 'export const a: any = 2;\n');
  fs.writeFileSync(path.join(root, 'b.ts'), 'export const b = 3;\n');
  const dirty = runCli(['--root', root, '--changed', '--format', 'json']);
  assert.equal(dirty.status, 0, dirty.stderr);
  const dirtyReport = JSON.parse(dirty.stdout);
  assert.equal(dirtyReport.filesInspected, 2);
  assert.equal(dirtyReport.changedScope.base, 'HEAD');

  // Cannot combine --changed with --write-baseline
  assert.equal(runCli(['--root', root, '--changed', '--write-baseline', path.join(root, 'b.json')]).status, 1);
});
