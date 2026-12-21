import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import type { AuditOptions, AuditReport } from '../src/types/report.js';
import { RULE_CODES, RULE_PLAYBOOKS } from '../src/constants/rules.js';
import { analyzeQuality } from '../src/core/quality.js';

function analyze(t: TestContext, files: Record<string, string>, options: AuditOptions = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rails-simplicity-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sources = new Map<string, ts.SourceFile>();
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    sources.set(file, ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
  }
  const report: AuditReport = {
    schemaVersion: 1, root, compilerVersion: ts.version, status: 'COMPLETE',
    filesDiscovered: sources.size, filesInspected: sources.size, configsInspected: 0,
    testsExcluded: 0, skipped: [], diagnostics: [], disclaimer: '', results: [],
  };
  analyzeQuality(root, ts, sources, { score: true, ...options }, report, []);
  return report;
}

test('every rule code in RULE_CODES has a matching playbook entry', () => {
  for (const code of RULE_CODES) {
    const playbook = RULE_PLAYBOOKS[code];
    assert.ok(playbook, `Missing RULE_PLAYBOOKS entry for ${code}`);
    assert.equal(playbook.id, code);
    assert.ok(playbook.minimal.length > 0, `Empty minimal fix for ${code}`);
    assert.ok(playbook.verify.length > 0, `Empty verify list for ${code}`);
  }
  assert.equal(Object.keys(RULE_PLAYBOOKS).length, RULE_CODES.size);
});

test('SINGLE_IMPL_INTERFACE flags single implementing class and feeds useless-layers score', t => {
  const report = analyze(t, {
    'src/user.ts': 'export interface IUserService { get(id: string): string; }\nexport class UserService implements IUserService { get(id: string) { return id; } }',
  });
  const hits = report.results.filter(f => f.code === 'SINGLE_IMPL_INTERFACE');
  assert.equal(hits.length, 1);
  assert.equal(hits[0]?.severity, 'P3');
  assert.match(hits[0]?.detail ?? '', /IUserService/);
  assert.match(hits[0]?.detail ?? '', /UserService/);
  assert.equal(report.score?.dimensions['useless-layers']?.grade, 2);
});

test('SINGLE_IMPL_INTERFACE ignores data interfaces, multi-impl ports, extended, ambient, merged, and external interfaces', t => {
  const report = analyze(t, {
    'src/models.ts': [
      'export interface UserDto { id: string; }',
      'export interface Mailer { send(): void; }',
      'export class SmtpMailer implements Mailer { send() {} }',
      'export class FakeMailer implements Mailer { send() {} }',
      'export interface BaseRepo { id(): string; }',
      'export interface ExtendedRepo extends BaseRepo { name(): string; }',
      'export class BaseImpl implements BaseRepo { id() { return "1"; } }',
      'export declare interface AmbientContract { run(): void; }',
      'export class AmbientImpl implements AmbientContract { run() {} }',
      'export interface Merged { a(): void; }',
      'export interface Merged { b(): void; }',
      'export class MergedImpl implements Merged { a() {} b() {} }',
      'export class ExternalImpl implements ExternalPort { ok() {} }',
    ].join('\n'),
  });
  assert.equal(report.results.filter(f => f.code === 'SINGLE_IMPL_INTERFACE').length, 0);
  assert.equal(report.score?.dimensions['useless-layers']?.grade, 3);
});

test('SINGLE_IMPL_INTERFACE respects disabling rule in options', t => {
  const report = analyze(
    t,
    { 'src/a.ts': 'export interface Only { x(): void; } export class Impl implements Only { x() {} }' },
    { rules: { SINGLE_IMPL_INTERFACE: false } },
  );
  assert.equal(report.results.filter(f => f.code === 'SINGLE_IMPL_INTERFACE').length, 0);
});

test('PASSTHROUGH_FUNCTION flags forwarding declarations and arrow functions', t => {
  const report = analyze(t, {
    'src/orders.ts': [
      'export function getUser(db: unknown, id: string) { return userRepo.getUser(db, id); }',
      'export const createOrder = async (db: unknown, input: unknown) => await insertOrder(db, input);',
    ].join('\n'),
  });
  const hits = report.results.filter(f => f.code === 'PASSTHROUGH_FUNCTION');
  assert.equal(hits.length, 2);
  assert.ok(hits.every(h => h.severity === 'P3'));
  assert.match(hits[0]?.detail ?? '', /getUser.*userRepo\.getUser/);
  assert.match(hits[1]?.detail ?? '', /createOrder.*insertOrder/);
  assert.equal(report.score?.dimensions['useless-layers']?.grade, 2);
});

test('PASSTHROUGH_FUNCTION ignores transformed args, extra logic, zero-arg thunks, recursive calls, and disabled rule', t => {
  const source = [
    'export function scoped(db: unknown, id: string) { return findTask(db, tenantId, id); }',
    'export function validated(db: unknown, input: unknown) { if (!input) throw Error("bad"); return save(db, input); }',
    'export const boot = () => init();',
    'export function recurse(n: number): number { return recurse(n); }',
    'export const renamed = (a: number, b: number) => fn(b, a);',
    'export const wrapped = (id: string) => ({ id });',
    'export function withDefault(id: string = "x") { return find(id); }',
    'export function isTest(s: string) { return /abc/.test(s); }',
    'export const hasTag = (x: string) => ["a", "b"].includes(x);',
  ].join('\n');
  const report = analyze(t, { 'src/safe.ts': source });
  assert.equal(report.results.filter(f => f.code === 'PASSTHROUGH_FUNCTION').length, 0);

  const disabled = analyze(
    t,
    { 'src/fwd.ts': 'export const fwd = (x: number) => real(x);' },
    { rules: { PASSTHROUGH_FUNCTION: false } },
  );
  assert.equal(disabled.results.filter(f => f.code === 'PASSTHROUGH_FUNCTION').length, 0);
});
