import readline from 'node:readline';
import { TOOL_VERSION } from '../constants/defaults.js';
import { audit } from '../core/audit.js';
import { getTS, message } from '../core/compiler.js';
import { formatDbCheckAgent, formatDbCheckPr, formatDbCheckText, runDbCheck } from '../core/db-check.js';
import { auditDenoPerms, formatDenoPermsAgent, formatDenoPermsPr, formatDenoPermsText } from '../core/deno-perms.js';
import { formatDepsAgent, formatDepsPr, formatDepsText, inspectDeps } from '../core/deps.js';
import { formatEnvCheckAgent, formatEnvCheckPr, formatEnvCheckText, runEnvCheck } from '../core/env-check.js';
import { gitHeadRevision } from '../core/git-scope.js';
import { doctorText, oracleDoctor } from '../core/oracle-doctor.js';
import { formatTraceAgent, formatTracePr, formatTraceText, traceProject } from '../core/trace.js';
import { agentReport } from '../reporters/agent.js';
import { guardrailsReport } from '../reporters/guardrails.js';
import { jsonReport } from '../reporters/json.js';
import { prAuditReport, prGateReport } from '../reporters/pr.js';
import { textReport } from '../reporters/text.js';
import { formatDoctorText, runGeneralDoctor } from '../commands/doctor.js';
import { runExplain } from '../commands/explain.js';
import { runGate } from '../commands/gate.js';
import { formatRulesText, projectRulesReminder, runRules } from '../commands/rules.js';
import type { AuditOptions } from '../types/report.js';

interface JsonRpcRequest {
  jsonrpc?: unknown;
  id?: string | number | null;
  method?: unknown;
  params?: unknown;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

const SUPPORTED_PROTOCOLS = new Set(['2025-03-26', '2024-11-05']);

const TOOLS = [
  {
    name: 'ts_rails_audit',
    description: 'Run read-only TypeScript static audit (syntax or typed mode) and return compact heuristic leads.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        root: { type: 'string', description: 'Project root directory (default: ".").' },
        paths: { type: 'array', items: { type: 'string' }, description: 'Relative files or directories to inspect.' },
        changed: { type: 'boolean', description: 'Audit only Git-changed TypeScript files.' },
        changedBase: { type: 'string', description: 'Git revision to diff against when changed=true (default: "HEAD").' },
        mode: { type: 'string', enum: ['syntax', 'typed'], description: 'Analysis mode (default: "syntax").' },
        project: { type: 'string', description: 'Path to tsconfig.json for typed mode.' },
        excludeTests: { type: 'boolean', description: 'Exclude test files.' },
        score: { type: 'boolean', description: 'Include quality/over-abstraction dimensions.' },
        format: { type: 'string', enum: ['agent', 'text', 'pr', 'json', 'guardrails'], description: 'Output format (default: "agent").' },
        limit: { type: 'integer', minimum: 1, description: 'Maximum finding groups shown (default: 10).' },
        verbose: { type: 'boolean', description: 'Include P3 leads and score details.' },
      },
    },
  },
  {
    name: 'ts_rails_trace',
    description: 'Trace Hono/Express/Fastify endpoints across validation, auth/tenant checks, call-graph hops, and DB ops to detect pinball indirection.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        root: { type: 'string', description: 'Project root directory (default: ".").' },
        paths: { type: 'array', items: { type: 'string' }, description: 'Relative files or directories to trace.' },
        maxHops: { type: 'integer', minimum: 0, description: 'Threshold before flagging PINBALL_INDIRECTION (default: 2).' },
        limit: { type: 'integer', minimum: 1, description: 'Maximum endpoints shown (default: 20).' },
        format: { type: 'string', enum: ['agent', 'text', 'pr', 'json'], description: 'Output format (default: "agent").' },
      },
    },
  },
  {
    name: 'ts_rails_deps',
    description: 'Read-only R0a dependency inspector comparing package.json, lockfiles, and installed node_modules plus Deno imports.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        root: { type: 'string', description: 'Project root directory (default: ".").' },
        all: { type: 'boolean', description: 'Show all dependencies instead of stack keys and issues only.' },
        format: { type: 'string', enum: ['agent', 'text', 'pr', 'json'], description: 'Output format (default: "agent").' },
      },
    },
  },
  {
    name: 'ts_rails_gate',
    description: 'Run the executable done-check (typecheck, test, source parsing, unfinished stubs, audit, test-count ratchet, stall detection).',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        root: { type: 'string', description: 'Project root directory (default: ".").' },
        skip: { type: 'array', items: { type: 'string', enum: ['fmt', 'lint', 'typecheck', 'test', 'audit'] }, description: 'Checks to skip.' },
        repeat: { type: 'integer', minimum: 1, description: 'Repeat tests N times for flakiness checks (default: 1).' },
        failOn: { type: 'string', enum: ['P2', 'P3'], description: 'Audit severity threshold (default: "P2").' },
        writeScope: { type: 'array', items: { type: 'string' }, description: 'Glob(s) of files a change may touch against base.' },
        base: { type: 'string', description: 'Git revision writeScope compares against (default: "HEAD").' },
        noUpdateBaseline: { type: 'boolean', description: 'Enforce existing baseline without writing updates (for parallel workers and read-only CI).' },
        limit: { type: 'integer', minimum: 1, description: 'Maximum detail lines per failing check (default: 5).' },
        format: { type: 'string', enum: ['text', 'pr', 'json'], description: 'Output format (default: "text").' },
      },
    },
  },
  {
    name: 'ts_rails_rules',
    description: 'Read or append persistent project rules stored in ts/RULES.md.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        root: { type: 'string', description: 'Project root directory (default: ".").' },
        add: { type: 'array', items: { type: 'string' }, description: 'Rule bullets to append (deduplicated).' },
        format: { type: 'string', enum: ['text', 'json'], description: 'Output format (default: "text").' },
      },
    },
  },
  {
    name: 'ts_rails_explain',
    description: 'List all 36 auditor rules or inspect the full remediation playbook for one rule.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        rule: { type: 'string', description: 'Optional rule code (e.g. "PASSTHROUGH_FUNCTION").' },
        format: { type: 'string', enum: ['text', 'json'], description: 'Output format (default: "text").' },
      },
    },
  },
  {
    name: 'ts_rails_deno_perms',
    description: 'Cross-check Deno source capabilities (env, net, read, write, run, ffi, sys) against deno.json(c) task permission flags and suggest least-privilege flags.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        root: { type: 'string', description: 'Project root directory (default: ".").' },
        paths: { type: 'array', items: { type: 'string' }, description: 'Relative files or directories to scan.' },
        format: { type: 'string', enum: ['agent', 'text', 'pr', 'json'], description: 'Output format (default: "agent").' },
      },
    },
  },
  {
    name: 'ts_rails_db_check',
    description: 'Static, offline SQL migration DDL safety and Drizzle/SQL sensitive-column or multi-tenant query scoping auditor.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        root: { type: 'string', description: 'Project root directory (default: ".").' },
        paths: { type: 'array', items: { type: 'string' }, description: 'Relative files or directories to scan.' },
        format: { type: 'string', enum: ['agent', 'text', 'pr', 'json'], description: 'Output format (default: "agent").' },
      },
    },
  },
  {
    name: 'ts_rails_env_check',
    description: 'Static, read-only environment drift (.env.example), unsafe secret fallback, and hardcoded secret literal auditor (never reads .env).',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        root: { type: 'string', description: 'Project root directory (default: ".").' },
        paths: { type: 'array', items: { type: 'string' }, description: 'Relative files or directories to scan.' },
        format: { type: 'string', enum: ['agent', 'text', 'pr', 'json'], description: 'Output format (default: "agent").' },
      },
    },
  },
  {
    name: 'ts_rails_doctor',
    description: 'Inspect Node, TypeScript compiler, CLI tools, project readiness, or Oracle Instant Client preflight.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        root: { type: 'string', description: 'Project root directory (default: ".").' },
        oracle: { type: 'boolean', description: 'Run Oracle Instant Client preflight instead of general doctor.' },
        clientDir: { type: 'string', description: 'Optional Oracle Instant Client directory (when oracle=true).' },
        minClient: { type: 'string', description: 'Minimum Oracle client version (default: "19.1").' },
        format: { type: 'string', enum: ['text', 'json'], description: 'Output format (default: "text").' },
      },
    },
  },
];

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function asString(value: unknown, fallback?: string): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : fallback;
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((v): v is string => typeof v === 'string' && v.length > 0);
}

function asPosInt(value: unknown, fallback: number, min = 1): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min ? value : fallback;
}

function callTool(name: string, rawArgs: unknown): { text: string; isError: boolean } {
  const args = asRecord(rawArgs);
  const root = asString(args['root'], '.') ?? '.';
  switch (name) {
    case 'ts_rails_audit': {
      const options: AuditOptions = {};
      const paths = asStringArray(args['paths']);
      if (paths?.length) options.paths = paths;
      if (args['changed'] === true) options.changed = true;
      const changedBase = asString(args['changedBase']);
      if (changedBase) { options.changed = true; options.changedBase = changedBase; }
      if (args['mode'] === 'typed' || args['mode'] === 'syntax') options.mode = args['mode'];
      const project = asString(args['project']);
      if (project) options.project = project;
      if (args['excludeTests'] === true) options.excludeTests = true;
      if (args['score'] === true) options.score = true;
      const report = audit(root, getTS(root), options);
      const format = asString(args['format'], 'agent');
      const limit = asPosInt(args['limit'], 10);
      const verbose = args['verbose'] === true;
      const rulesReminder = projectRulesReminder(report.root);
      const text = format === 'json'
        ? jsonReport(report)
        : format === 'text'
          ? textReport(report)
          : format === 'pr'
            ? prAuditReport(report, { limit, rulesReminder })
            : format === 'guardrails'
              ? guardrailsReport(report, { revision: gitHeadRevision(report.root) })
              : agentReport(report, { limit, verbose, rulesReminder });
      return { text, isError: report.status === 'INCOMPLETE' };
    }
    case 'ts_rails_trace': {
      const paths = asStringArray(args['paths']);
      const maxHops = asPosInt(args['maxHops'], 2, 0);
      const limit = asPosInt(args['limit'], 20);
      const format = asString(args['format'], 'agent');
      const result = traceProject(root, getTS(root), { maxHops, ...(paths?.length ? { paths } : {}) });
      const text = format === 'json'
        ? JSON.stringify(result, null, 2)
        : format === 'text'
          ? formatTraceText(result)
          : format === 'pr'
            ? formatTracePr(result, limit)
            : formatTraceAgent(result, limit);
      return { text, isError: false };
    }
    case 'ts_rails_deps': {
      const showAll = args['all'] === true;
      const format = asString(args['format'], 'agent');
      const report = inspectDeps(root);
      const text = format === 'json'
        ? JSON.stringify(report, null, 2)
        : format === 'text'
          ? formatDepsText(report, showAll)
          : format === 'pr'
            ? formatDepsPr(report, showAll)
            : formatDepsAgent(report, showAll);
      return { text, isError: false };
    }
    case 'ts_rails_deno_perms': {
      const paths = asStringArray(args['paths']);
      const format = asString(args['format'], 'agent');
      const report = auditDenoPerms(root, getTS(root), { ...(paths?.length ? { paths } : {}) });
      const text = format === 'json'
        ? JSON.stringify(report, null, 2)
        : format === 'text'
          ? formatDenoPermsText(report)
          : format === 'pr'
            ? formatDenoPermsPr(report)
            : formatDenoPermsAgent(report);
      return { text, isError: false };
    }
    case 'ts_rails_db_check': {
      const paths = asStringArray(args['paths']);
      const format = asString(args['format'], 'agent');
      const report = runDbCheck(root, getTS(root), { ...(paths?.length ? { paths } : {}) });
      const text = format === 'json'
        ? JSON.stringify(report, null, 2)
        : format === 'text'
          ? formatDbCheckText(report)
          : format === 'pr'
            ? formatDbCheckPr(report)
            : formatDbCheckAgent(report);
      return { text, isError: false };
    }
    case 'ts_rails_env_check': {
      const paths = asStringArray(args['paths']);
      const format = asString(args['format'], 'agent');
      const report = runEnvCheck(root, getTS(root), { ...(paths?.length ? { paths } : {}) });
      const text = format === 'json'
        ? JSON.stringify(report, null, 2)
        : format === 'text'
          ? formatEnvCheckText(report)
          : format === 'pr'
            ? formatEnvCheckPr(report)
            : formatEnvCheckAgent(report);
      return { text, isError: false };
    }
    case 'ts_rails_gate': {
      const skip = new Set(asStringArray(args['skip']) ?? []);
      const repeat = asPosInt(args['repeat'], 1);
      const failOn: 'P2' | 'P3' = args['failOn'] === 'P3' ? 'P3' : 'P2';
      let writeScope: string[] | undefined;
      if ('writeScope' in args && args['writeScope'] !== undefined) {
        const rawScope = args['writeScope'];
        if (!Array.isArray(rawScope) || !rawScope.every(item => typeof item === 'string')) {
          return { text: 'Invalid writeScope: expected a non-empty array of glob strings', isError: true };
        }
        writeScope = rawScope.flatMap(s => s.split(',')).map(s => s.trim()).filter(Boolean);
        if (writeScope.length === 0) {
          return { text: 'Invalid writeScope: expected at least one non-empty glob', isError: true };
        }
      }
      const base = asString(args['base']);
      const noUpdateBaseline = args['noUpdateBaseline'] === true;
      const limit = asPosInt(args['limit'], 5);
      const format = asString(args['format'], 'text');
      const result = runGate({
        root,
        skip,
        repeat,
        failOn,
        noUpdateBaseline,
        ...(writeScope?.length ? { writeScope } : {}),
        ...(base ? { base } : {}),
      });
      let text: string;
      if (format === 'json') {
        text = JSON.stringify(result, null, 2);
      } else if (format === 'pr') {
        text = prGateReport(result, { limit });
      } else {
        const lines: string[] = [];
        if (result.rulesReminder) lines.push(result.rulesReminder);
        for (const c of result.checks) {
          lines.push(`${c.status.toUpperCase().padEnd(4)}  ${c.name.padEnd(11)} ${c.detail}`);
          if (c.status === 'fail' && c.locations) {
            for (const loc of c.locations.slice(0, limit)) lines.push(`      - ${loc}`);
            if (c.locations.length > limit) lines.push(`      ... +${c.locations.length - limit} more`);
          }
          if (c.status === 'fail' && c.fix) lines.push(`      fix: ${c.fix}`);
        }
        for (const note of result.notes) lines.push(note);
        if (result.stalled) lines.push(`stalled: 3 changes in a row did not reduce failing items (current=${result.failingItems}); stop and review.`);
        lines.push(`gate: ${result.passed ? 'PASS' : 'FAIL'}`);
        text = lines.join('\n');
      }
      return { text, isError: !result.passed };
    }
    case 'ts_rails_rules': {
      const add = asStringArray(args['add']) ?? [];
      const format = asString(args['format'], 'text');
      const result = runRules(root, add);
      return { text: format === 'json' ? JSON.stringify(result, null, 2) : formatRulesText(result), isError: false };
    }
    case 'ts_rails_explain': {
      const rule = asString(args['rule']);
      const format: 'text' | 'json' = args['format'] === 'json' ? 'json' : 'text';
      return { text: runExplain(rule, format), isError: false };
    }
    case 'ts_rails_doctor': {
      const format = asString(args['format'], 'text');
      if (args['oracle'] === true) {
        const clientDir = asString(args['clientDir']);
        const minimum = asString(args['minClient'], '19.1') ?? '19.1';
        const report = oracleDoctor({ root, minimum, clientDir, env: process.env, platform: process.platform });
        return { text: format === 'json' ? JSON.stringify(report, null, 2) : doctorText(report), isError: false };
      }
      const report = runGeneralDoctor(root);
      return { text: format === 'json' ? JSON.stringify(report, null, 2) : formatDoctorText(report), isError: !(report.node.ok && report.typescript.ok) };
    }
    default:
      return { text: `Unknown tool: ${name}`, isError: true };
  }
}

export function handleMcpMessage(msg: JsonRpcRequest): JsonRpcResponse | null {
  const id = msg.id ?? null;
  const isNotification = !('id' in msg) || msg.id === undefined;
  const method = typeof msg.method === 'string' ? msg.method : '';

  if (isNotification) return null;

  if (method === 'initialize') {
    const params = asRecord(msg.params);
    const requested = typeof params['protocolVersion'] === 'string' ? params['protocolVersion'] : '';
    const protocolVersion = SUPPORTED_PROTOCOLS.has(requested) ? requested : '2024-11-05';
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'typescript-engineering-guardrails', version: TOOL_VERSION },
      },
    };
  }
  if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };
  if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
  if (method === 'tools/call') {
    const params = asRecord(msg.params);
    const name = typeof params['name'] === 'string' ? params['name'] : '';
    if (!name) return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Missing tool name' } };
    try {
      const outcome = callTool(name, params['arguments']);
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: outcome.text }],
          ...(outcome.isError ? { isError: true } : {}),
        },
      };
    } catch (error) {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: message(error) }],
          isError: true,
        },
      };
    }
  }
  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
}

export function startMcpServer(): void {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', line => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      const err: JsonRpcResponse = { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } };
      process.stdout.write(JSON.stringify(err) + '\n');
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      const err: JsonRpcResponse = { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
      process.stdout.write(JSON.stringify(err) + '\n');
      return;
    }
    const response = handleMcpMessage(parsed as JsonRpcRequest);
    if (response !== null) {
      process.stdout.write(JSON.stringify(response) + '\n');
    }
  });
}
