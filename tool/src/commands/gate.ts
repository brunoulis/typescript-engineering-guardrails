import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type ts from 'typescript';
import type { Compiler } from '../types/report.js';
import { audit } from '../core/audit.js';
import { getTS, message } from '../core/compiler.js';
import { gitChangedAllFiles, matchesGlob } from '../core/git-scope.js';
import { writeOutput } from '../core/output.js';
import { collect, isTest, relative } from '../core/project-discovery.js';
import { prGateReport, type GateCheckSummary, type GateSummary } from '../reporters/pr.js';
import { projectRulesReminder } from './rules.js';

const USAGE =
  'Usage: node scripts/ts-rails-audit.cjs gate [--root DIR] [--skip fmt,lint,typecheck,test,audit] ' +
  '[--repeat N] [--fail-on P2|P3] [--write-scope GLOB] [--base REF] [--no-update-baseline] ' +
  '[--format text|json|pr] [--output FILE] [--limit N] [--gate-baseline FILE]';

const SKIPPABLE = new Set(['fmt', 'lint', 'typecheck', 'test', 'audit']);
const DEFAULT_BASELINE_REL = '.ts-guardrails/gate-baseline.json';
const HISTORY_REL = '.ts-guardrails/gate-history.jsonl';
const HISTORY_GITIGNORE_REL = '.ts-guardrails/.gitignore';
const STALL_AFTER = 3;

export interface GateBaseline {
  version: 1;
  tests: number;
  assertions: number;
}

export interface GateResult extends GateSummary {
  failingItems: number;
  tests: number;
  assertions: number;
  checks: GateCheckSummary[];
  baselineWritten: boolean;
  notes: string[];
}

function readJsonFile(file: string): Record<string, unknown> | null {
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    return raw && typeof raw === 'object' && !Array.isArray(raw)
      ? raw as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

function readDenoConfig(root: string): Record<string, unknown> | null {
  for (const name of ['deno.json', 'deno.jsonc']) {
    const file = path.join(root, name);
    if (!fs.existsSync(file)) continue;
    try {
      const stripped = fs.readFileSync(file, 'utf8').replace(
        /"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g,
        match => (match.startsWith('"') ? match : ''),
      );
      const raw: unknown = JSON.parse(stripped);
      return raw && typeof raw === 'object' && !Array.isArray(raw)
        ? raw as Record<string, unknown>
        : null;
    } catch {
      return {};
    }
  }
  return null;
}

function isDenoProject(root: string): boolean {
  const hasDeno = fs.existsSync(path.join(root, 'deno.json')) || fs.existsSync(path.join(root, 'deno.jsonc'));
  if (!hasDeno) return false;
  const pkg = readJsonFile(path.join(root, 'package.json'));
  const scripts = pkg?.['scripts'] && typeof pkg['scripts'] === 'object' ? pkg['scripts'] as Record<string, unknown> : null;
  const hasNodeCheck = typeof scripts?.['check'] === 'string';
  const hasNodeTest = typeof scripts?.['test'] === 'string' && !scripts['test'].includes('no test specified');
  return !hasNodeCheck && !hasNodeTest;
}

function parseBaseline(text: string): GateBaseline | null {
  try {
    const raw: unknown = JSON.parse(text);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;
    const tests = obj['tests'];
    const assertions = obj['assertions'];
    if (
      obj['version'] === 1 &&
      typeof tests === 'number' && Number.isInteger(tests) && tests >= 0 &&
      typeof assertions === 'number' && Number.isInteger(assertions) && assertions >= 0
    ) {
      return { version: 1, tests, assertions };
    }
    return null;
  } catch {
    return null;
  }
}

function readHeadBaseline(root: string, baselinePath: string): GateBaseline | null {
  const rel = path.relative(root, baselinePath).split(path.sep).join('/');
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  const result = spawnSync('git', ['show', `HEAD:${rel}`], { cwd: root, encoding: 'utf8' });
  if (result.status !== 0) return null;
  return parseBaseline(result.stdout);
}

function parseSourceFile(compiler: Compiler, file: string): { source: ts.SourceFile; errors: { line: number; text: string }[] } {
  const text = fs.readFileSync(file, 'utf8');
  const source = compiler.createSourceFile(file, text, compiler.ScriptTarget.Latest, true, file.endsWith('.tsx') ? compiler.ScriptKind.TSX : compiler.ScriptKind.TS);
  const diags = (source as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] }).parseDiagnostics;
  const errors = diags.map(d => ({
    line: source.getLineAndCharacterOfPosition(d.start ?? 0).line + 1,
    text: compiler.flattenDiagnosticMessageText(d.messageText, '\n'),
  }));
  return { source, errors };
}

function findUnfinished(compiler: Compiler, source: ts.SourceFile, rel: string): string[] {
  const hits: string[] = [];
  const line = (node: ts.Node): number => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  const visit = (node: ts.Node): void => {
    if (compiler.isThrowStatement(node) && compiler.isNewExpression(node.expression)) {
      const expr = node.expression;
      const firstArg = expr.arguments?.[0];
      if (
        compiler.isIdentifier(expr.expression) && expr.expression.text === 'Error' &&
        firstArg && (compiler.isStringLiteral(firstArg) || compiler.isNoSubstitutionTemplateLiteral(firstArg)) &&
        /^\s*(todo|not implemented|unimplemented)\b/i.test(firstArg.text)
      ) {
        hits.push(`${rel}:${line(node)}`);
      }
    }
    if (compiler.isCallExpression(node) && compiler.isIdentifier(node.expression)) {
      if (node.expression.text === 'notImplemented' || node.expression.text === 'todo') {
        hits.push(`${rel}:${line(node)}`);
      }
    }
    compiler.forEachChild(node, visit);
  };
  visit(source);
  return hits;
}

function countTestsAndAssertions(compiler: Compiler, source: ts.SourceFile): { tests: number; assertions: number } {
  let tests = 0;
  let assertions = 0;
  const visit = (node: ts.Node): void => {
    if (compiler.isCallExpression(node)) {
      const callee = node.expression;
      if (compiler.isIdentifier(callee)) {
        if (callee.text === 'test' || callee.text === 'it') tests++;
        else if (callee.text === 'assert' || callee.text === 'expect') assertions++;
      } else if (compiler.isPropertyAccessExpression(callee)) {
        if (compiler.isIdentifier(callee.expression)) {
          if (callee.expression.text === 'Deno' && callee.name.text === 'test') tests++;
          else if (callee.expression.text === 'assert') assertions++;
        }
      }
    }
    compiler.forEachChild(node, visit);
  };
  visit(source);
  return { tests, assertions };
}

function fingerprintSources(files: string[]): string {
  const hash = crypto.createHash('sha256');
  for (const file of files) {
    hash.update(file);
    hash.update('\0');
    hash.update(fs.readFileSync(file));
    hash.update('\0');
  }
  return hash.digest('hex');
}

function parseHistoryLine(line: string): { fp: string; items: number } | null {
  try {
    const raw: unknown = JSON.parse(line);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;
    if (typeof obj['fp'] === 'string' && typeof obj['items'] === 'number') {
      return { fp: obj['fp'], items: obj['items'] };
    }
    return null;
  } catch {
    return null;
  }
}

function recordStall(root: string, fingerprint: string, failingItems: number, passed: boolean): boolean {
  const historyPath = path.join(root, HISTORY_REL);
  if (passed) {
    try {
      if (fs.existsSync(historyPath)) fs.unlinkSync(historyPath);
    } catch {
      // non-fatal cleanup on read-only filesystems
    }
    return false;
  }
  const guardDir = path.dirname(historyPath);
  const entries: { fp: string; items: number }[] = [];
  try {
    if (fs.existsSync(historyPath)) {
      for (const line of fs.readFileSync(historyPath, 'utf8').split(/\r?\n/)) {
        if (!line.trim()) continue;
        const entry = parseHistoryLine(line);
        if (entry) entries.push(entry);
      }
    }
    const last = entries[entries.length - 1];
    if (!last || last.fp !== fingerprint) {
      entries.push({ fp: fingerprint, items: failingItems });
      fs.mkdirSync(guardDir, { recursive: true });
      const gitignorePath = path.join(root, HISTORY_GITIGNORE_REL);
      if (!fs.existsSync(gitignorePath)) {
        fs.writeFileSync(gitignorePath, 'gate-history.jsonl\n', 'utf8');
      }
      fs.writeFileSync(historyPath, entries.map(e => JSON.stringify(e)).join('\n') + '\n', 'utf8');
    }
  } catch {
    // non-fatal history persistence on read-only CI checkouts
    return false;
  }
  if (entries.length < STALL_AFTER + 1) return false;
  let bestBefore = Infinity;
  const tailStart = entries.length - STALL_AFTER;
  for (let i = 0; i < tailStart; i++) {
    const entry = entries[i];
    if (entry && entry.items < bestBefore) bestBefore = entry.items;
  }
  return entries.slice(tailStart).every(e => e.items >= bestBefore);
}

function runCommand(cmd: string, args: string[], cwd: string): { status: number | null; output: string } {
  const result = spawnSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    shell: process.platform === 'win32' && cmd === 'npm',
    maxBuffer: 16 * 1024 * 1024,
  });
  return { status: result.status, output: ((result.stdout ?? '') + (result.stderr ?? '')).trim() };
}

function runDenoSimple(name: 'fmt' | 'lint', args: string[], root: string, fix: string): GateCheckSummary {
  const res = runCommand('deno', args, root);
  return res.status === 0
    ? { name, status: 'pass', detail: `deno ${args.join(' ')} passed` }
    : { name, status: 'fail', detail: `deno ${args.join(' ')} failed`, locations: [res.output.split(/\r?\n/).find(l => l.trim().length > 0) ?? `${name} failed`], fix };
}

function runTypecheck(root: string, denoMode: boolean): GateCheckSummary {
  const pkg = readJsonFile(path.join(root, 'package.json'));
  const scripts = pkg?.['scripts'] && typeof pkg['scripts'] === 'object' ? pkg['scripts'] as Record<string, unknown> : null;
  const hasTsconfig = fs.existsSync(path.join(root, 'tsconfig.json'));
  const denoConfig = readDenoConfig(root);
  const denoTasks = denoConfig?.['tasks'] && typeof denoConfig['tasks'] === 'object' ? denoConfig['tasks'] as Record<string, unknown> : null;
  const localTsc = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc');

  if (!denoMode && typeof scripts?.['check'] === 'string') {
    const res = runCommand('npm', ['run', 'check'], root);
    return res.status === 0
      ? { name: 'typecheck', status: 'pass', detail: 'npm run check passed' }
      : { name: 'typecheck', status: 'fail', detail: 'npm run check failed', locations: [res.output.split(/\r?\n/)[0] ?? 'check failed'], fix: 'npm run check' };
  }
  if (!denoMode && hasTsconfig && fs.existsSync(localTsc)) {
    const res = runCommand(process.execPath, [localTsc, '--noEmit'], root);
    return res.status === 0
      ? { name: 'typecheck', status: 'pass', detail: 'tsc --noEmit passed' }
      : { name: 'typecheck', status: 'fail', detail: 'tsc --noEmit failed', locations: [res.output.split(/\r?\n/)[0] ?? 'tsc failed'], fix: 'npx tsc --noEmit' };
  }
  if (denoConfig !== null) {
    const hasCheckTask = denoTasks?.['check'] !== undefined;
    const hasLock = fs.existsSync(path.join(root, 'deno.lock'));
    const args = hasCheckTask ? ['task', 'check'] : ['check', ...(hasLock ? ['--frozen'] : [])];
    const res = runCommand('deno', args, root);
    return res.status === 0
      ? { name: 'typecheck', status: 'pass', detail: `deno ${args.join(' ')} passed` }
      : { name: 'typecheck', status: 'fail', detail: `deno ${args.join(' ')} failed`, locations: [res.output.split(/\r?\n/).find(l => l.trim().length > 0) ?? 'deno check failed'], fix: `deno ${args.join(' ')}` };
  }
  return { name: 'typecheck', status: 'skip', detail: 'no check script, local tsc, or deno.json found' };
}

function runTests(root: string, repeat: number, denoMode: boolean): GateCheckSummary {
  const pkg = readJsonFile(path.join(root, 'package.json'));
  const scripts = pkg?.['scripts'] && typeof pkg['scripts'] === 'object' ? pkg['scripts'] as Record<string, unknown> : null;
  const denoConfig = readDenoConfig(root);
  const denoTasks = denoConfig?.['tasks'] && typeof denoConfig['tasks'] === 'object' ? denoConfig['tasks'] as Record<string, unknown> : null;
  let cmd: string | null = null;
  let args: string[] = [];
  if (!denoMode && typeof scripts?.['test'] === 'string' && !scripts['test'].includes('no test specified')) {
    cmd = 'npm';
    args = ['test'];
  } else if (denoConfig !== null) {
    cmd = 'deno';
    args = denoTasks?.['test'] !== undefined ? ['task', 'test'] : ['test'];
  }
  if (!cmd) return { name: 'test', status: 'skip', detail: 'no test script configured' };

  let failedRuns = 0;
  let lastError = '';
  for (let i = 0; i < repeat; i++) {
    const res = runCommand(cmd, args, root);
    if (res.status !== 0) {
      failedRuns++;
      lastError = res.output.split(/\r?\n/).find(l => l.trim().length > 0) ?? 'test failed';
    }
  }
  if (failedRuns === 0) {
    return { name: 'test', status: 'pass', detail: `${cmd} ${args.join(' ')} passed (${repeat} run${repeat === 1 ? '' : 's'})` };
  }
  const intermittent = repeat > 1 && failedRuns < repeat ? ' (intermittent)' : '';
  return {
    name: 'test',
    status: 'fail',
    detail: `failed ${failedRuns} of ${repeat} runs${intermittent}`,
    locations: [lastError],
    fix: `${cmd} ${args.join(' ')}`,
  };
}

export function runGate(options: {
  root: string;
  skip?: Set<string>;
  repeat?: number;
  failOn?: 'P2' | 'P3';
  baselineFile?: string;
  noUpdateBaseline?: boolean;
  writeScope?: string[];
  base?: string;
}): GateResult {
  const canonicalRoot = fs.realpathSync.native(path.resolve(options.root));
  const skip = options.skip ?? new Set<string>();
  const repeat = options.repeat ?? 1;
  const failOn = options.failOn ?? 'P2';
  const noUpdateBaseline = options.noUpdateBaseline === true;
  const writeScope = (options.writeScope ?? []).flatMap(s => s.split(',')).map(s => s.trim()).filter(Boolean);
  const baseRef = options.base ?? 'HEAD';
  const baselinePath = options.baselineFile
    ? path.resolve(options.baselineFile)
    : path.join(canonicalRoot, DEFAULT_BASELINE_REL);

  const checks: GateCheckSummary[] = [];
  let failingItems = 0;
  const denoMode = isDenoProject(canonicalRoot);

  if (denoMode) {
    checks.push(skip.has('fmt')
      ? { name: 'fmt', status: 'skip', detail: 'skipped via --skip' }
      : runDenoSimple('fmt', ['fmt', '--check'], canonicalRoot, 'deno fmt'));
    if (checks[checks.length - 1]?.status === 'fail') failingItems++;

    checks.push(skip.has('lint')
      ? { name: 'lint', status: 'skip', detail: 'skipped via --skip' }
      : runDenoSimple('lint', ['lint'], canonicalRoot, 'deno lint'));
    if (checks[checks.length - 1]?.status === 'fail') failingItems++;
  }

  checks.push(skip.has('typecheck')
    ? { name: 'typecheck', status: 'skip', detail: 'skipped via --skip' }
    : runTypecheck(canonicalRoot, denoMode));
  if (checks[checks.length - 1]?.status === 'fail') failingItems++;

  checks.push(skip.has('test')
    ? { name: 'test', status: 'skip', detail: 'skipped via --skip' }
    : runTests(canonicalRoot, repeat, denoMode));
  if (checks[checks.length - 1]?.status === 'fail') failingItems++;

  const compiler = getTS(canonicalRoot);
  const allFiles = collect(canonicalRoot, {}).files;
  const prodFiles = allFiles.filter(f => !isTest(relative(canonicalRoot, f)));
  const testFiles = allFiles.filter(f => isTest(relative(canonicalRoot, f)));

  const parseLocations: string[] = [];
  const unfinishedLocations: string[] = [];
  for (const file of prodFiles) {
    const rel = relative(canonicalRoot, file);
    const parsed = parseSourceFile(compiler, file);
    if (parsed.errors.length > 0) {
      for (const e of parsed.errors) parseLocations.push(`${rel}:${e.line}`);
    } else {
      unfinishedLocations.push(...findUnfinished(compiler, parsed.source, rel));
    }
  }
  if (parseLocations.length === 0) {
    checks.push({ name: 'source', status: 'pass', detail: `${prodFiles.length} production file(s) parsed` });
  } else {
    failingItems += parseLocations.length;
    checks.push({ name: 'source', status: 'fail', detail: `${parseLocations.length} syntax error(s)`, locations: parseLocations, fix: 'Fix syntax errors reported above' });
  }

  if (unfinishedLocations.length === 0) {
    checks.push({ name: 'unfinished', status: 'pass', detail: 'no todo/notImplemented stubs in production code' });
  } else {
    failingItems += unfinishedLocations.length;
    checks.push({ name: 'unfinished', status: 'fail', detail: `${unfinishedLocations.length} unfinished stub(s)`, locations: unfinishedLocations, fix: 'Implement or remove stubbed error paths' });
  }

  if (skip.has('audit')) {
    checks.push({ name: 'audit', status: 'skip', detail: 'skipped via --skip' });
  } else {
    const report = audit(canonicalRoot, compiler, { excludeTests: true });
    if (report.status === 'INCOMPLETE') {
      failingItems += Math.max(1, report.diagnostics.length);
      checks.push({
        name: 'audit',
        status: 'fail',
        detail: `audit incomplete (${report.diagnostics.length} diagnostic(s))`,
        locations: report.diagnostics.map(d => `${d.file}:${d.line}`),
        fix: 'node scripts/ts-rails-audit.cjs --root . --format agent',
      });
    } else {
      const triggering = report.results.filter(f => failOn === 'P3' || f.severity === 'P2');
      if (triggering.length === 0) {
        checks.push({ name: 'audit', status: 'pass', detail: `0 findings at >=${failOn} (${report.results.length} total)` });
      } else {
        failingItems += triggering.length;
        checks.push({
          name: 'audit',
          status: 'fail',
          detail: `${triggering.length} finding(s) at >=${failOn}`,
          locations: triggering.map(f => `${f.file}:${f.line} ${f.code}`),
          fix: 'node scripts/ts-rails-audit.cjs --root . --format agent',
        });
      }
    }
  }

  let tests = 0;
  let assertions = 0;
  for (const file of testFiles) {
    const parsed = parseSourceFile(compiler, file);
    if (parsed.errors.length === 0) {
      const counts = countTestsAndAssertions(compiler, parsed.source);
      tests += counts.tests;
      assertions += counts.assertions;
    }
  }
  const working = fs.existsSync(baselinePath) ? parseBaseline(fs.readFileSync(baselinePath, 'utf8')) : null;
  const head = readHeadBaseline(canonicalRoot, baselinePath);
  const effective: GateBaseline | null = working && head
    ? { version: 1, tests: Math.max(working.tests, head.tests), assertions: Math.max(working.assertions, head.assertions) }
    : (working ?? head);

  if (effective && (tests < effective.tests || assertions < effective.assertions)) {
    const drops: string[] = [];
    if (tests < effective.tests) drops.push(`tests ${tests} < baseline ${effective.tests}`);
    if (assertions < effective.assertions) drops.push(`assertions ${assertions} < baseline ${effective.assertions}`);
    failingItems += drops.length;
    checks.push({
      name: 'test-count',
      status: 'fail',
      detail: drops.join(', '),
      fix: 'Restore removed tests/assertions or update gate baseline intentionally',
    });
  } else {
    const baselineTag = effective
      ? ` (baseline ${effective.tests}/${effective.assertions})`
      : noUpdateBaseline
        ? ' (no baseline; --no-update-baseline)'
        : ' (baseline initialized)';
    checks.push({ name: 'test-count', status: 'pass', detail: `${tests} test(s), ${assertions} assertion(s)${baselineTag}` });
  }

  if (writeScope.length > 0) {
    const changed = gitChangedAllFiles(canonicalRoot, baseRef);
    if (changed.error) {
      failingItems += 1;
      checks.push({
        name: 'write-scope',
        status: 'fail',
        detail: 'changed files could not be listed',
        locations: [changed.error],
        fix: 'Run gate inside a Git work tree with a valid --base, or remove --write-scope',
      });
    } else {
      const nonExempt = changed.files.filter(
        f => !f.startsWith('.ts-guardrails/') && !f.includes('/.ts-guardrails/') && f !== 'ts/RULES.md' && !f.endsWith('/ts/RULES.md'),
      );
      const outside = nonExempt.filter(f => !writeScope.some(g => matchesGlob(g, f)));
      if (outside.length === 0) {
        checks.push({ name: 'write-scope', status: 'pass', detail: `${nonExempt.length} changed file(s) against ${baseRef}, all within --write-scope` });
      } else {
        failingItems += outside.length;
        checks.push({
          name: 'write-scope',
          status: 'fail',
          detail: `${outside.length} changed file(s) outside the agreed scope`,
          locations: outside.map(f => `${f}: outside --write-scope`),
          fix: 'Revert those changes, or ask the user to widen --write-scope',
        });
      }
    }
  }

  const passed = checks.every(c => c.status !== 'fail');
  const notes: string[] = [];
  let baselineWritten = false;
  if (passed) {
    const next: GateBaseline = {
      version: 1,
      tests: Math.max(tests, effective?.tests ?? 0),
      assertions: Math.max(assertions, effective?.assertions ?? 0),
    };
    const changedBaseline = !working || working.tests !== next.tests || working.assertions !== next.assertions;
    if (changedBaseline) {
      if (noUpdateBaseline) {
        notes.push(`baseline: unchanged (--no-update-baseline; ${baselinePath} not written)`);
      } else {
        fs.mkdirSync(path.dirname(baselinePath), { recursive: true });
        fs.writeFileSync(baselinePath, JSON.stringify(next, null, 2) + '\n', 'utf8');
        baselineWritten = true;
      }
    }
  }
  const stalled = recordStall(canonicalRoot, fingerprintSources(prodFiles), failingItems, passed);
  const rulesReminder = projectRulesReminder(canonicalRoot);
  return { root: canonicalRoot, passed, stalled, failingItems, tests, assertions, checks, baselineWritten, notes, rulesReminder };
}

export function gateMain(args: string[]): number {
  try {
    let root = '.', format = 'text', output: string | undefined, limit = 5, repeat = 1;
    let failOn: 'P2' | 'P3' = 'P2', baselineFile: string | undefined;
    let noUpdateBaseline = false, base: string | undefined, writeScopeSeen = false;
    const writeScope: string[] = [];
    const skip = new Set<string>();
    const value = (i: number): string => {
      const result = args[i];
      if (!result || result.startsWith('--')) throw Error('Missing value for ' + args[i - 1]);
      return result;
    };
    for (let i = 0; i < args.length; i++) {
      switch (args[i]) {
        case '--root': root = value(++i); break;
        case '--skip':
          for (const part of value(++i).split(',')) {
            const name = part.trim();
            if (!SKIPPABLE.has(name)) throw Error(`Invalid --skip check: ${name} (allowed: ${[...SKIPPABLE].join(', ')})`);
            skip.add(name);
          }
          break;
        case '--repeat': {
          const n = Number(value(++i));
          if (!Number.isSafeInteger(n) || n < 1) throw Error('--repeat must be a positive integer');
          repeat = n;
          break;
        }
        case '--fail-on': {
          const level = value(++i);
          if (level !== 'P2' && level !== 'P3') throw Error('--fail-on must be P2 or P3');
          failOn = level;
          break;
        }
        case '--write-scope':
          writeScopeSeen = true;
          for (const part of value(++i).split(',')) {
            const glob = part.trim();
            if (glob) writeScope.push(glob);
          }
          break;
        case '--base': base = value(++i); break;
        case '--no-update-baseline': noUpdateBaseline = true; break;
        case '--format': format = value(++i); break;
        case '--output': output = value(++i); break;
        case '--limit': {
          const n = Number(value(++i));
          if (!Number.isSafeInteger(n) || n < 1) throw Error('--limit must be a positive integer');
          limit = n;
          break;
        }
        case '--gate-baseline': baselineFile = value(++i); break;
        case '--help':
        case '-h':
          console.log(USAGE);
          return 0;
        default:
          throw Error('Unknown argument ' + args[i] + '\n' + USAGE);
      }
    }
    if (!['text', 'json', 'pr'].includes(format)) throw Error('Invalid format: ' + format);
    if (writeScopeSeen && writeScope.length === 0) throw Error('--write-scope requires at least one non-empty glob');
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
      throw Error('--root is not an existing directory: ' + root);
    }
    const result = runGate({
      root,
      skip,
      repeat,
      failOn,
      noUpdateBaseline,
      ...(writeScope.length > 0 ? { writeScope } : {}),
      ...(base ? { base } : {}),
      ...(baselineFile ? { baselineFile } : {}),
    });
    let rendered: string;
    if (format === 'json') {
      rendered = JSON.stringify(result, null, 2);
    } else if (format === 'pr') {
      rendered = prGateReport(result, { limit });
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
      if (result.stalled) {
        lines.push(`stalled: ${STALL_AFTER} changes in a row did not reduce failing items (current=${result.failingItems}); stop and show the user what still fails.`);
      }
      lines.push(`gate: ${result.passed ? 'PASS' : 'FAIL'}`);
      rendered = lines.join('\n');
    }
    if (output) writeOutput(output, rendered);
    else console.log(rendered);
    return result.passed ? 0 : 1;
  } catch (error) {
    console.error(message(error));
    return 1;
  }
}
