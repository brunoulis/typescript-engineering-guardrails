import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { getTS } from '../src/core/compiler.js';
import { formatDbCheckAgent, formatDbCheckPr, formatDbCheckText, runDbCheck } from '../src/core/db-check.js';

const cliEntry = path.resolve(__dirname, '../../../scripts/ts-rails-audit.cjs');

test('db-check flags destructive and locking DDL while ignoring safe patterns and comments', (t: TestContext) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rails-db-sql-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  fs.mkdirSync(path.join(tmp, 'migrations'), { recursive: true });

  fs.writeFileSync(path.join(tmp, 'migrations', '001_init.sql'), [
    '-- DROP TABLE fake_commented;',
    '/* TRUNCATE TABLE block_commented; */',
    'CREATE TABLE items (id uuid PRIMARY KEY, tenant_id uuid NOT NULL);',
    'CREATE INDEX items_tenant_idx ON items(tenant_id);',
    '',
  ].join('\n'));

  fs.writeFileSync(path.join(tmp, 'migrations', '002_risky.sql'), [
    'ALTER TABLE items ALTER COLUMN id TYPE text;',
    'ALTER TABLE items ADD COLUMN code text NOT NULL;',
    'CREATE INDEX items_code_idx ON items(code);',
    'DROP COLUMN old_col;',
    'DROP TABLE obsolete;',
    'TRUNCATE TABLE audit_log;',
    '',
  ].join('\n'));

  fs.writeFileSync(path.join(tmp, 'migrations', '003_safe.sql'), [
    "SET lock_timeout = '2s';",
    "ALTER TABLE items ADD COLUMN label text NOT NULL DEFAULT 'x';",
    "ALTER TABLE items ADD COLUMN tag text DEFAULT 'y' NOT NULL;",
    'ALTER TABLE items ADD CONSTRAINT tag_present CHECK (tag IS NOT NULL) NOT VALID;',
    'CREATE INDEX CONCURRENTLY items_label_idx ON items(label);',
    '',
  ].join('\n'));

  const report = runDbCheck(tmp, getTS(tmp));
  assert.equal(report.sqlFilesInspected, 3);
  const byFile = (name: string) => report.findings.filter(f => f.file.endsWith(name));
  assert.equal(byFile('001_init.sql').length, 0);
  assert.equal(byFile('003_safe.sql').length, 0);

  const risky = byFile('002_risky.sql');
  assert.equal(risky.filter(f => f.code === 'DESTRUCTIVE_DDL').length, 3);
  assert.equal(risky.filter(f => f.code === 'LOCKING_DDL').length, 3);
  assert.equal(risky.filter(f => f.code === 'MISSING_TIMEOUT_GUARD').length, 1);
  assert.ok(risky.every(f => f.line >= 1));
});

test('db-check flags sensitive select*/returning() and unscoped tenant queries with counterexamples', (t: TestContext) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rails-db-drizzle-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  fs.mkdirSync(path.join(tmp, 'src'), { recursive: true });

  fs.writeFileSync(path.join(tmp, 'src', 'schema.ts'), [
    "import { pgTable, text, uuid } from 'drizzle-orm/pg-core';",
    "export const users = pgTable('users', { id: uuid().primaryKey(), email: text().notNull(), passwordHash: text('password_hash').notNull() });",
    "export const notes = pgTable('notes', { id: uuid().primaryKey(), tenantId: uuid('tenant_id').notNull(), body: text().notNull() });",
    '',
  ].join('\n'));

  fs.writeFileSync(path.join(tmp, 'src', 'queries.ts'), [
    "import { and, eq } from 'drizzle-orm';",
    "import { notes, users } from './schema.js';",
    'const owned = (actor: { tenantId: string }) => eq(notes.tenantId, actor.tenantId);',
    'export const bad = async (db: any, id: string) => {',
    '  await db.select().from(users);',
    '  await db.update(users).set({ email: "a@b.com" }).returning();',
    '  await db.execute("SELECT * FROM users");',
    '  await db.select({ id: notes.id }).from(notes);',
    '  await db.update(notes).set({ body: "x" }).where(eq(notes.id, id));',
    '  await db.delete(notes).where(eq(notes.id, id));',
    '};',
    'export const good = async (db: any, actor: { tenantId: string }, id: string) => {',
    '  await db.select({ id: users.id, email: users.email }).from(users);',
    '  await db.update(users).set({ email: "a@b.com" }).returning({ id: users.id });',
    '  await db.select({ id: notes.id }).from(notes).where(owned(actor));',
    '  await db.update(notes).set({ body: "y" }).where(and(eq(notes.tenantId, actor.tenantId), eq(notes.id, id)));',
    '  await db.delete(notes).where(eq(notes.tenantId, actor.tenantId));',
    '};',
    '',
  ].join('\n'));

  const report = runDbCheck(tmp, getTS(tmp));
  assert.deepEqual(report.sensitiveTables, { users: ['passwordHash'] });
  assert.deepEqual(report.tenantTables, ['notes']);
  assert.equal(report.findings.filter(f => f.code === 'SENSITIVE_SELECT_STAR').length, 3);
  assert.equal(report.findings.filter(f => f.code === 'TENANT_QUERY_UNSCOPED').length, 3);
  assert.match(formatDbCheckAgent(report), /SENSITIVE_SELECT_STAR/);
  assert.match(formatDbCheckText(report), /TENANT_QUERY_UNSCOPED/);
  assert.match(formatDbCheckPr(report), /### DB Safety Check/);
});

test('db-check runs cleanly on examples/postgres-backend and examples/data with 0 P2 findings', () => {
  for (const example of ['examples/postgres-backend', 'examples/data']) {
    const res = spawnSync(process.execPath, [cliEntry, 'db-check', '--root', example, '--format', 'json'], { encoding: 'utf8' });
    assert.equal(res.status, 0, res.stderr);
    const parsed = JSON.parse(res.stdout) as { p2Count: number; findings: unknown[] };
    assert.equal(parsed.p2Count, 0, `${example} reported unexpected P2 findings: ${JSON.stringify(parsed.findings)}`);
  }
});
