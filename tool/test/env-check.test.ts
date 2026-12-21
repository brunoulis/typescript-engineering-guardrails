import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { getTS } from '../src/core/compiler.js';
import { formatEnvCheckAgent, formatEnvCheckPr, formatEnvCheckText, runEnvCheck } from '../src/core/env-check.js';

const cliEntry = path.resolve(__dirname, '../../../scripts/ts-rails-audit.cjs');

test('env-check detects fallbacks, hardcoded secrets without echoing them, drift, scatter, and never reads .env', (t: TestContext) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rails-env-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  fs.mkdirSync(path.join(tmp, 'src'), { recursive: true });

  const secretSentinel = 'SENTINEL_DO_NOT_READ_FROM_DOTENV';
  const fakeStripe = 'sk_' + 'live_' + 'AbCdEf1234567890XyZ';
  const fakeAws = 'AKIA' + '1234567890ABCDEF';
  const fakeDsn = 'postgres://produser:prodpass@db.acme-cloud.io:5432/app';

  fs.writeFileSync(path.join(tmp, '.env'), `ONLY_IN_DOTENV=${secretSentinel}\n`);
  fs.writeFileSync(path.join(tmp, '.env.example'), 'PORT=8787\nDATABASE_URL=postgres://u:p@127.0.0.1:5432/dev\n');

  fs.writeFileSync(path.join(tmp, 'src', 'a.ts'), [
    "export const jwt = process.env.JWT_SECRET ?? 'dev-secret';",
    "export const bunKey = Bun.env.API_KEY || 'fallback-key';",
    "export const denoTok = Deno.env.get('AUTH_TOKEN') ?? 'deno-fallback';",
    "export const port = process.env.PORT ?? '8787';",
    "export const mode = process.env.NODE_ENV ?? 'development';",
    "export const localDsn = 'postgres://u:p@127.0.0.1:5432/local';",
    '',
  ].join('\n'));

  fs.writeFileSync(path.join(tmp, 'src', 'b.ts'), [
    `export const stripe = '${fakeStripe}';`,
    `export const aws = '${fakeAws}';`,
    `export const remote = '${fakeDsn}';`,
    "export const extra = Deno.env.get('MISSING_DOC_VAR');",
    '',
  ].join('\n'));

  fs.writeFileSync(path.join(tmp, 'src', 'c.ts'), [
    'export const all = Deno.env.toObject();',
    'export const copy = { ...process.env };',
    'export const hono = (c: { env: { BINDING: string } }) => c.env.BINDING;',
    '',
  ].join('\n'));

  const report = runEnvCheck(tmp, getTS(tmp));
  const rawJson = JSON.stringify(report);

  assert.equal(report.exampleFile, '.env.example');
  assert.ok(!rawJson.includes(secretSentinel), 'env-check must never read .env');
  assert.ok(!rawJson.includes('ONLY_IN_DOTENV'), 'env-check must never read .env keys');
  assert.ok(!rawJson.includes(fakeStripe), 'env-check must not echo secret literal');
  assert.ok(!rawJson.includes(fakeAws), 'env-check must not echo AWS key literal');
  assert.ok(!rawJson.includes('prodpass'), 'env-check must not echo DSN password');

  assert.equal(report.findings.filter(f => f.code === 'UNSAFE_SECRET_FALLBACK').length, 3);
  assert.equal(report.findings.filter(f => f.code === 'HARDCODED_SECRET_LITERAL').length, 3);
  assert.equal(report.findings.filter(f => f.code === 'UNBOUNDED_ENV_DUMP').length, 2);
  assert.equal(report.findings.filter(f => f.code === 'SCATTERED_ENV_READ').length, 1);
  assert.ok(report.undocumentedVars.includes('MISSING_DOC_VAR'));
  assert.ok(!report.undocumentedVars.includes('NODE_ENV'));
  assert.ok(!report.undocumentedVars.includes('PORT'));
  assert.ok(report.suggestedDenoAllowEnv?.startsWith('--allow-env='));

  assert.match(formatEnvCheckAgent(report), /UNSAFE_SECRET_FALLBACK/);
  assert.match(formatEnvCheckText(report), /HARDCODED_SECRET_LITERAL/);
  assert.match(formatEnvCheckPr(report), /### Env & Secret Check/);
});

test('env-check ignores Hono c.env for scatter and stays clean when centralized', (t: TestContext) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rails-env-clean-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  fs.mkdirSync(path.join(tmp, 'src'), { recursive: true });
  fs.writeFileSync(path.join(tmp, '.env.example'), 'DATABASE_URL=postgres://u:p@127.0.0.1:5432/db\nMY_BINDING=demo\n');
  fs.writeFileSync(path.join(tmp, 'src', 'config.ts'), 'export const dbUrl = process.env.DATABASE_URL;\n');
  for (const name of ['r1.ts', 'r2.ts', 'r3.ts']) {
    fs.writeFileSync(path.join(tmp, 'src', name), `export const read_${name.slice(0, 2)} = (c: { env: { MY_BINDING: string } }) => c.env.MY_BINDING;\n`);
  }

  const report = runEnvCheck(tmp, getTS(tmp));
  assert.equal(report.findings.length, 0);
  assert.equal(report.p2Count, 0);
  assert.equal(report.p3Count, 0);
});

test('env-check runs cleanly on examples/postgres-backend with 0 P2 findings', () => {
  const res = spawnSync(process.execPath, [cliEntry, 'env-check', '--root', 'examples/postgres-backend', '--format', 'json'], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  const parsed = JSON.parse(res.stdout) as { p2Count: number; findings: unknown[] };
  assert.equal(parsed.p2Count, 0, `unexpected P2 findings: ${JSON.stringify(parsed.findings)}`);
});
