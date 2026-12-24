import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { handleMcpMessage } from '../src/mcp/server.js';

const mcpEntry = path.resolve(__dirname, '../../../scripts/ts-rails-mcp.cjs');

test('handleMcpMessage handles initialize, notifications, ping, tools/list, and errors', () => {
  const init = handleMcpMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
  assert.equal(init?.id, 1);
  assert.equal((init?.result as { protocolVersion: string }).protocolVersion, '2025-03-26');

  assert.equal(handleMcpMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);

  const ping = handleMcpMessage({ jsonrpc: '2.0', id: 2, method: 'ping' });
  assert.deepEqual(ping?.result, {});

  const list = handleMcpMessage({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
  const tools = (list?.result as { tools: { name: string }[] }).tools;
  assert.deepEqual(
    tools.map(t => t.name).sort(),
    ['ts_rails_audit', 'ts_rails_db_check', 'ts_rails_deno_perms', 'ts_rails_deps', 'ts_rails_doctor', 'ts_rails_env_check', 'ts_rails_explain', 'ts_rails_gate', 'ts_rails_rules', 'ts_rails_trace'],
  );

  const unknownMethod = handleMcpMessage({ jsonrpc: '2.0', id: 4, method: 'no/such' });
  assert.equal(unknownMethod?.error?.code, -32601);

  const unknownTool = handleMcpMessage({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'nope', arguments: {} } });
  assert.equal((unknownTool?.result as { isError?: boolean }).isError, true);
});

test('handleMcpMessage executes all 10 tools cleanly', (t: TestContext) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rails-mcp-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  fs.writeFileSync(path.join(tmp, 'app.ts'), 'export const x = 1;\n');
  fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'demo', dependencies: {} }));

  const textOf = (name: string, args: Record<string, unknown>): string => {
    const res = handleMcpMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
    const result = res?.result as { content: { text: string }[]; isError?: boolean };
    assert.ok(!result.isError, `${name} returned error: ${result.content[0]?.text}`);
    return result.content[0]?.text ?? '';
  };

  assert.match(textOf('ts_rails_audit', { root: tmp }), /verdict: PASS/);
  assert.match(textOf('ts_rails_trace', { root: tmp }), /endpoint\(s\)/);
  assert.match(textOf('ts_rails_deps', { root: tmp }), /ts-rails-audit deps/);
  assert.match(textOf('ts_rails_deno_perms', { root: tmp }), /ts-rails-audit deno-perms/);
  assert.match(textOf('ts_rails_db_check', { root: tmp }), /ts-rails-audit db-check/);
  assert.match(textOf('ts_rails_env_check', { root: tmp }), /ts-rails-audit env-check/);
  assert.match(textOf('ts_rails_rules', { root: tmp, add: ['Keep it flat.'] }), /Keep it flat\./);
  assert.match(textOf('ts_rails_explain', { rule: 'PASSTHROUGH_FUNCTION' }), /PASSTHROUGH_FUNCTION/);
  assert.match(textOf('ts_rails_doctor', { root: tmp }), /ts-rails-audit doctor/);
  assert.match(textOf('ts_rails_gate', { root: tmp, skip: ['typecheck', 'test'], noUpdateBaseline: true }), /gate: PASS/);
  assert.equal(fs.existsSync(path.join(tmp, '.ts-guardrails/gate-baseline.json')), false);
  assert.match(textOf('ts_rails_gate', { root: tmp, skip: ['typecheck', 'test'], noUpdateBaseline: true, format: 'pr' }), /#### Notes/);
  assert.match(textOf('ts_rails_gate', { root: tmp, skip: ['typecheck', 'test'] }), /gate: PASS/);
  assert.equal(fs.existsSync(path.join(tmp, '.ts-guardrails/gate-baseline.json')), true);

  // MCP writeScope validation: non-array or empty array returns isError=true rather than silently skipping.
  for (const badScope of ['app.ts', [], ['  ']]) {
    const bad = handleMcpMessage({
      jsonrpc: '2.0',
      id: 9,
      method: 'tools/call',
      params: { name: 'ts_rails_gate', arguments: { root: tmp, skip: ['typecheck', 'test'], writeScope: badScope } },
    })?.result as { content: { text: string }[]; isError?: boolean };
    assert.equal(bad.isError, true, `expected error for writeScope=${JSON.stringify(badScope)}`);
    assert.match(bad.content[0]?.text ?? '', /Invalid writeScope/);
  }

  // MCP writeScope pass and fail in a git repo.
  assert.equal(spawnSync('git', ['init'], { cwd: tmp }).status, 0);
  assert.equal(spawnSync('git', ['config', 'user.email', 'test@example.com'], { cwd: tmp }).status, 0);
  assert.equal(spawnSync('git', ['config', 'user.name', 'Test User'], { cwd: tmp }).status, 0);
  assert.equal(spawnSync('git', ['add', '.'], { cwd: tmp }).status, 0);
  assert.equal(spawnSync('git', ['commit', '-m', 'init'], { cwd: tmp }).status, 0);
  fs.writeFileSync(path.join(tmp, 'app.ts'), 'export const x = 2;\n');
  assert.match(textOf('ts_rails_gate', { root: tmp, skip: ['typecheck', 'test'], writeScope: ['app.ts'], noUpdateBaseline: true }), /PASS\s+write-scope/);

  fs.writeFileSync(path.join(tmp, 'extra.txt'), 'out of scope\n');
  const outScope = handleMcpMessage({
    jsonrpc: '2.0',
    id: 10,
    method: 'tools/call',
    params: { name: 'ts_rails_gate', arguments: { root: tmp, skip: ['typecheck', 'test'], writeScope: ['app.ts'], noUpdateBaseline: true } },
  })?.result as { content: { text: string }[]; isError?: boolean };
  assert.equal(outScope.isError, true);
  assert.match(outScope.content[0]?.text ?? '', /extra\.txt: outside --write-scope/);
});

test('live stdio MCP server responds with clean JSON-RPC lines only', () => {
  const input = [
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }),
    JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'ts_rails_trace', arguments: { root: 'examples/backend' } } }),
  ].join('\n') + '\n';
  const res = spawnSync(process.execPath, [mcpEntry], { input, encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stderr, '');
  const lines = res.stdout.trim().split('\n').map(l => JSON.parse(l) as { id: number; result?: unknown });
  assert.equal(lines.length, 3);
  assert.deepEqual(lines.map(l => l.id), [1, 2, 3]);
  const traceText = (lines[2]?.result as { content: { text: string }[] }).content[0]?.text ?? '';
  assert.match(traceText, /POST\s+\//);
});
