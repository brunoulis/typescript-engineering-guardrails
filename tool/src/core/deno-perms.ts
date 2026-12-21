import fs from 'node:fs';
import path from 'node:path';
import type ts from 'typescript';
import type { Compiler } from '../types/report.js';
import { collect } from './project-discovery.js';

export type PermKind = 'env' | 'net' | 'read' | 'write' | 'run' | 'ffi' | 'sys';

export interface PermTaskIssue {
  code: 'ALLOW_ALL' | 'OVER_BROAD' | 'UNUSED_GRANT' | 'MISSING_GRANT';
  kind: PermKind | 'all';
  detail: string;
}

export interface TaskPermissionAudit {
  name: string;
  subcommand: string;
  command: string;
  allowAll: boolean;
  granted: Record<PermKind, string[] | null>; // null = not granted, [] = unscoped, [...] = scoped list
  issues: PermTaskIssue[];
}

export interface DenoPermsReport {
  root: string;
  hasDenoConfig: boolean;
  filesInspected: number;
  used: Record<PermKind, string[]>; // present key = used; values = literal hints when known
  usedKinds: PermKind[];
  suggestedFlags: string[];
  tasks: TaskPermissionAudit[];
  issuesCount: number;
}

const ALL_KINDS: PermKind[] = ['env', 'net', 'read', 'write', 'run', 'ffi', 'sys'];
const DENO_READ_METHODS = new Set([
  'readTextFile', 'readTextFileSync', 'readFile', 'readFileSync', 'readDir', 'readDirSync',
  'stat', 'statSync', 'lstat', 'lstatSync', 'open', 'openSync', 'realPath', 'realPathSync', 'readLink', 'readLinkSync',
]);
const DENO_WRITE_METHODS = new Set([
  'writeTextFile', 'writeTextFileSync', 'writeFile', 'writeFileSync', 'mkdir', 'mkdirSync',
  'remove', 'removeSync', 'rename', 'renameSync', 'makeTempDir', 'makeTempDirSync', 'makeTempFile', 'makeTempFileSync', 'truncate', 'truncateSync',
]);
const DENO_NET_METHODS = new Set(['serve', 'connect', 'listen', 'connectTls', 'listenTls', 'resolveDns']);
const DENO_SYS_METHODS = new Set(['systemMemoryInfo', 'osRelease', 'hostname', 'networkInterfaces', 'uid', 'gid', 'loadavg']);
const NODE_NET_MODULES = new Set(['node:http', 'node:https', 'node:net', 'node:tls', 'pg', 'postgres', 'mysql2', 'ioredis']);

function stripJsonc(text: string): string {
  return text.replace(/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g, match =>
    match.startsWith('"') ? match : '',
  );
}

function readDenoConfig(root: string): Record<string, unknown> | null {
  for (const name of ['deno.json', 'deno.jsonc']) {
    const file = path.join(root, name);
    if (!fs.existsSync(file)) continue;
    try {
      const raw: unknown = JSON.parse(stripJsonc(fs.readFileSync(file, 'utf8')));
      return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
    } catch {
      return null;
    }
  }
  return null;
}

function emptyGrants(): Record<PermKind, string[] | null> {
  return { env: null, net: null, read: null, write: null, run: null, ffi: null, sys: null };
}

function emptyUsed(): Record<PermKind, Set<string>> {
  return {
    env: new Set(), net: new Set(), read: new Set(), write: new Set(),
    run: new Set(), ffi: new Set(), sys: new Set(),
  };
}

function scanSourceCapabilities(
  source: ts.SourceFile,
  compiler: Compiler,
  detected: Set<PermKind>,
  hints: Record<PermKind, Set<string>>,
): void {
  const visit = (node: ts.Node): void => {
    if (compiler.isImportDeclaration(node) && compiler.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      if (NODE_NET_MODULES.has(spec)) detected.add('net');
      if (spec === 'node:child_process') detected.add('run');
      if (spec === 'node:os') detected.add('sys');
    } else if (compiler.isCallExpression(node)) {
      const callee = node.expression;
      if (compiler.isIdentifier(callee) && callee.text === 'fetch') {
        detected.add('net');
      } else if (compiler.isPropertyAccessExpression(callee)) {
        const obj = callee.expression;
        const prop = callee.name.text;
        if (compiler.isIdentifier(obj) && obj.text === 'Deno') {
          if (DENO_READ_METHODS.has(prop)) detected.add('read');
          else if (DENO_WRITE_METHODS.has(prop)) detected.add('write');
          else if (DENO_NET_METHODS.has(prop)) detected.add('net');
          else if (DENO_SYS_METHODS.has(prop)) detected.add('sys');
          else if (prop === 'dlopen') detected.add('ffi');
        } else if (compiler.isPropertyAccessExpression(obj) && compiler.isIdentifier(obj.expression) && obj.expression.text === 'Deno' && obj.name.text === 'env') {
          detected.add('env');
          if ((prop === 'get' || prop === 'has' || prop === 'set') && node.arguments[0] && compiler.isStringLiteral(node.arguments[0])) {
            hints.env.add(node.arguments[0].text);
          }
        }
      }
    } else if (compiler.isNewExpression(node)) {
      const expr = node.expression;
      if (compiler.isIdentifier(expr) && expr.text === 'WebSocket') {
        detected.add('net');
      } else if (compiler.isPropertyAccessExpression(expr) && compiler.isIdentifier(expr.expression) && expr.expression.text === 'Deno' && expr.name.text === 'Command') {
        detected.add('run');
        const first = node.arguments?.[0];
        if (first && compiler.isStringLiteral(first)) hints.run.add(first.text);
      }
    } else if (compiler.isPropertyAccessExpression(node) && compiler.isPropertyAccessExpression(node.expression) &&
        compiler.isIdentifier(node.expression.expression) && node.expression.expression.text === 'process' && node.expression.name.text === 'env') {
      detected.add('env');
      hints.env.add(node.name.text);
    }
    compiler.forEachChild(node, visit);
  };
  visit(source);
}

function parseTaskCommand(name: string, command: string, detected: Set<PermKind>, hints: Record<PermKind, Set<string>>): TaskPermissionAudit | null {
  const tokens = command.match(/"[^"]*"|'[^']*'|[^\s]+/g)?.map(t => t.replace(/^(['"])(.*)\1$/, '$2')) ?? [];
  if (!/^(?:deno|deno\.exe)$/.test(tokens[0] ?? '')) return null;
  const subcommand = tokens[1] ?? '';
  if (!['run', 'test', 'serve', 'bench'].includes(subcommand)) return null;

  let allowAll = false;
  const granted = emptyGrants();
  for (let i = 2; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token) continue;
    if (token === '--' || !token.startsWith('-')) break;
    if (token === '-A' || token === '--allow-all') {
      allowAll = true;
      continue;
    }
    if (['--config', '-c', '--import-map'].includes(token)) {
      i++;
      continue;
    }
    const match = /^--allow-(env|net|read|write|run|ffi|sys)(?:=(.*))?$/.exec(token);
    if (match && match[1]) {
      const kind = match[1] as PermKind;
      const scope = match[2] ? match[2].split(',').map(s => s.trim()).filter(Boolean) : [];
      if (granted[kind] === null) {
        granted[kind] = scope;
      } else if (granted[kind].length > 0 && scope.length === 0) {
        granted[kind] = [];
      } else if (granted[kind].length > 0) {
        granted[kind].push(...scope);
      }
    }
  }

  const issues: PermTaskIssue[] = [];
  if (allowAll) {
    issues.push({ code: 'ALLOW_ALL', kind: 'all', detail: 'Uses -A / --allow-all; replace with explicit least-privilege flags' });
  } else {
    for (const kind of ALL_KINDS) {
      const grant = granted[kind];
      const used = detected.has(kind);
      if (grant !== null) {
        if (!used && subcommand !== 'test') {
          issues.push({ code: 'UNUSED_GRANT', kind, detail: `Grants --allow-${kind} but no matching capability was found in non-test source` });
        } else if (grant.length === 0 && (kind === 'run' || kind === 'write' || kind === 'ffi')) {
          issues.push({ code: 'OVER_BROAD', kind, detail: `Unscoped --allow-${kind}; restrict to explicit paths/binaries where possible` });
        } else if (grant.length === 0 && kind === 'env' && hints.env.size > 0) {
          issues.push({ code: 'OVER_BROAD', kind, detail: `Unscoped --allow-env; source reads literal var(s): ${[...hints.env].sort().join(',')}` });
        }
      } else if (used && (subcommand === 'run' || subcommand === 'serve')) {
        issues.push({ code: 'MISSING_GRANT', kind, detail: `Source uses '${kind}' capability but task omits --allow-${kind}` });
      }
    }
  }
  return { name, subcommand, command, allowAll, granted, issues };
}

export function auditDenoPerms(
  root: string,
  compiler: Compiler,
  options: { paths?: string[] } = {},
): DenoPermsReport {
  const canonicalRoot = fs.realpathSync.native(path.resolve(root));
  const denoConfig = readDenoConfig(canonicalRoot);
  const inventory = collect(canonicalRoot, { excludeTests: true, ...(options.paths?.length ? { paths: options.paths } : {}) });
  const detected = new Set<PermKind>();
  const hints = emptyUsed();

  for (const file of inventory.files) {
    const text = fs.readFileSync(file, 'utf8');
    const source = compiler.createSourceFile(file, text, compiler.ScriptTarget.Latest, true, file.endsWith('.tsx') ? compiler.ScriptKind.TSX : compiler.ScriptKind.TS);
    scanSourceCapabilities(source, compiler, detected, hints);
  }

  const usedKinds = ALL_KINDS.filter(k => detected.has(k));
  const used: Record<PermKind, string[]> = {
    env: [...hints.env].sort(),
    net: [...hints.net].sort(),
    read: [...hints.read].sort(),
    write: [...hints.write].sort(),
    run: [...hints.run].sort(),
    ffi: [...hints.ffi].sort(),
    sys: [...hints.sys].sort(),
  };

  const suggestedFlags = usedKinds.map(k => {
    const h = used[k];
    return (k === 'env' || k === 'run') && h.length > 0 ? `--allow-${k}=${h.join(',')}` : `--allow-${k}`;
  });

  const tasks: TaskPermissionAudit[] = [];
  const rawTasks = denoConfig?.['tasks'];
  if (rawTasks && typeof rawTasks === 'object' && !Array.isArray(rawTasks)) {
    for (const [name, value] of Object.entries(rawTasks as Record<string, unknown>)) {
      let command: string | null = null;
      if (typeof value === 'string') command = value;
      else if (value && typeof value === 'object' && typeof (value as Record<string, unknown>)['command'] === 'string') {
        command = (value as Record<string, unknown>)['command'] as string;
      }
      if (!command) continue;
      // Handle simple `&&` chained commands by checking each direct deno segment.
      for (const seg of command.split('&&')) {
        const parsed = parseTaskCommand(name, seg.trim(), detected, hints);
        if (parsed) tasks.push(parsed);
      }
    }
  }

  const issuesCount = tasks.reduce((sum, t) => sum + t.issues.length, 0);
  return { root: canonicalRoot, hasDenoConfig: denoConfig !== null, filesInspected: inventory.files.length, used, usedKinds, suggestedFlags, tasks, issuesCount };
}

export function formatDenoPermsAgent(report: DenoPermsReport): string {
  const lines = [
    `ts-rails-audit deno-perms ${report.root}: ${report.filesInspected} file(s), ${report.tasks.length} deno task(s), ${report.issuesCount} issue(s)`,
    `used: [${report.usedKinds.join(', ') || 'none'}] | suggested: ${report.suggestedFlags.join(' ') || '(none)'}`,
  ];
  for (const t of report.tasks) {
    if (t.issues.length === 0) {
      lines.push(`OK    task:${t.name} (${t.subcommand})`);
    } else {
      for (const issue of t.issues) {
        lines.push(`${issue.code.padEnd(14)} task:${t.name} (${issue.kind}) -> ${issue.detail}`);
      }
    }
  }
  return lines.join('\n');
}

export function formatDenoPermsText(report: DenoPermsReport): string {
  const lines = [
    `Deno Permissions Audit: ${report.root}`,
    `Config: ${report.hasDenoConfig ? 'found' : 'missing deno.json(c)'} | Files: ${report.filesInspected} | Tasks: ${report.tasks.length} | Issues: ${report.issuesCount}`,
    `Detected capabilities: ${report.usedKinds.join(', ') || 'none'}`,
    `Suggested flags: ${report.suggestedFlags.join(' ') || '(none)'}`,
  ];
  for (const t of report.tasks) {
    lines.push('', `Task '${t.name}' (${t.subcommand}): ${t.command}`);
    if (t.issues.length === 0) lines.push('  OK — permissions match detected capabilities');
    for (const issue of t.issues) lines.push(`  [${issue.code}] ${issue.detail}`);
  }
  return lines.join('\n');
}

export function formatDenoPermsPr(report: DenoPermsReport): string {
  const lines = [
    `### Deno Permissions Audit — ${report.issuesCount} issue(s)`,
    '',
    `Detected: \`${report.usedKinds.join(', ') || 'none'}\` · Suggested: \`${report.suggestedFlags.join(' ') || 'none'}\``,
  ];
  if (report.tasks.length > 0) {
    lines.push('', '| Task | Issue | Kind | Detail |', '| --- | --- | --- | --- |');
    for (const t of report.tasks) {
      if (t.issues.length === 0) {
        lines.push(`| \`${t.name}\` | OK | - | Matches detected capabilities |`);
      } else {
        for (const issue of t.issues) {
          lines.push(`| \`${t.name}\` | \`${issue.code}\` | ${issue.kind} | ${issue.detail} |`);
        }
      }
    }
  }
  return lines.join('\n');
}
