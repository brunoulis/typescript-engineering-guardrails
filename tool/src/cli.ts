import path from 'node:path';
import type { AuditOptions } from './types/report.js';
import { audit } from './core/audit.js';
import { getTS, message } from './core/compiler.js';
import { readConfig } from './core/config.js';
import { gitHeadRevision } from './core/git-scope.js';
import { writeOutput } from './core/output.js';
import { INTEGRATIONS, isIntegration } from './constants/integrations.js';
import { compareBaseline, fingerprints, writeBaseline } from './core/baseline.js';
import { textReport } from './reporters/text.js';
import { jsonReport } from './reporters/json.js';
import { sarif } from './reporters/sarif.js';
import { agentReport } from './reporters/agent.js';
import { prAuditReport } from './reporters/pr.js';
import { guardrailsReport } from './reporters/guardrails.js';
import { dbCheckMain } from './commands/db-check.js';
import { denoPermsMain } from './commands/deno-perms.js';
import { depsMain } from './commands/deps.js';
import { generalDoctorMain } from './commands/doctor.js';
import { envCheckMain } from './commands/env-check.js';
import { explainMain } from './commands/explain.js';
import { gateMain } from './commands/gate.js';
import { initMain } from './commands/init.js';
import { projectRulesReminder, rulesMain } from './commands/rules.js';
import { traceMain } from './commands/trace.js';
import { watchMain } from './commands/watch.js';
import { startMcpServer } from './mcp/server.js';

const USAGE =
  'Usage: node scripts/ts-rails-audit.cjs <command> [options]\n' +
  'Commands: gate | trace | deps | deno-perms | db-check | env-check | rules | explain | doctor [oracle] | init | watch | mcp\n' +
  'Audit:    node scripts/ts-rails-audit.cjs --root DIR [--mode syntax|typed] [--project TSCONFIG] [--config JSON] ' +
  '[--path FILE_OR_DIR] [--changed] [--changed-base REF] [--exclude-tests] [--score] ' +
  '[--integration ' + INTEGRATIONS.join('|') + '] [--format text|json|sarif|agent|pr|guardrails] ' +
  '[--output FILE] [--limit N] [--verbose] [--max-memory-mb MB] [--low-memory] ' +
  '[--baseline JSON] [--write-baseline JSON] [--replace-baseline] [--fail-on-new] [--fail-on-signals]';

export function main(args: string[] = process.argv.slice(2)): number {
  const first = args[0];
  if (first === 'doctor') return generalDoctorMain(args.slice(1));
  if (first === 'trace') return traceMain(args.slice(1));
  if (first === 'deps') return depsMain(args.slice(1));
  if (first === 'deno-perms') return denoPermsMain(args.slice(1));
  if (first === 'db-check') return dbCheckMain(args.slice(1));
  if (first === 'env-check') return envCheckMain(args.slice(1));
  if (first === 'rules') return rulesMain(args.slice(1));
  if (first === 'explain') return explainMain(args.slice(1));
  if (first === 'init') return initMain(args.slice(1));
  if (first === 'gate') return gateMain(args.slice(1));
  if (first === 'mcp') { startMcpServer(); return 0; }
  if (first === 'watch') {
    void watchMain(args.slice(1)).then(code => { process.exitCode = code; });
    return 0;
  }
  try {
    let root = '.', format = 'text', fail = false, config: string | undefined;
    let baseline: string | undefined, destination: string | undefined, failNew = false, replace = false;
    let output: string | undefined, limit = 10, verbose = false, lowMemory = false;
    const cli: AuditOptions = {};
    const value = (i: number): string => {
      const result = args[i];
      if (!result || result.startsWith('--')) throw Error('Missing value for ' + args[i - 1]);
      return result;
    };
    for (let i = 0; i < args.length; i++) {
      switch (args[i]) {
        case '--root': root = value(++i); break;
        case '--format': format = value(++i); break;
        case '--config': config = value(++i); break;
        case '--path': (cli.paths ??= []).push(value(++i)); break;
        case '--changed': cli.changed = true; break;
        case '--changed-base': cli.changed = true; cli.changedBase = value(++i); break;
        case '--exclude-tests': cli.excludeTests = true; break;
        case '--score': cli.score = true; break;
        case '--project': cli.project = value(++i); break;
        case '--output': output = value(++i); break;
        case '--limit': {
          const n = Number(value(++i));
          if (!Number.isSafeInteger(n) || n < 1) throw Error('--limit must be a positive integer');
          limit = n;
          break;
        }
        case '--verbose': verbose = true; break;
        case '--max-memory-mb': {
          const n = Number(value(++i));
          if (!Number.isSafeInteger(n) || n < 64) throw Error('--max-memory-mb must be an integer >= 64');
          break;
        }
        case '--low-memory': lowMemory = true; break;
        case '--mode': {
          const mode = value(++i);
          if (mode !== 'syntax' && mode !== 'typed') throw Error('Invalid mode: ' + mode);
          cli.mode = mode; break;
        }
        case '--integration': {
          const name = value(++i);
          if (!isIntegration(name)) throw Error('Invalid integration: ' + name);
          (cli.integrations ??= []).push(name); break;
        }
        case '--fail-on-signals': fail = true; break;
        case '--baseline': baseline = value(++i); break;
        case '--write-baseline': destination = value(++i); break;
        case '--fail-on-new': failNew = true; break;
        case '--replace-baseline': replace = true; break;
        case '--help':
        case '-h':
          console.log(USAGE);
          return 0;
        default: throw Error('Unknown argument ' + args[i]);
      }
    }
    if (!['text', 'json', 'sarif', 'agent', 'pr', 'guardrails'].includes(format)) throw Error('Invalid format: ' + format);
    if (failNew && !baseline) throw Error('--fail-on-new requires --baseline');
    if (replace && !destination) throw Error('--replace-baseline requires --write-baseline');
    if (cli.changed && destination) throw Error('Cannot combine --changed with --write-baseline');
    if (baseline && destination && path.resolve(baseline) === path.resolve(destination)) throw Error('Cannot compare and overwrite the same baseline in one invocation');
    const options: AuditOptions = { ...(config ? readConfig(config) : {}), ...cli };
    if (lowMemory && !cli.mode) options.mode = 'syntax';
    const ts = getTS(root);
    const report = audit(root, ts, options);
    if (baseline || destination || format === 'sarif') fingerprints(report, ts);
    try {
      if (baseline) compareBaseline(baseline, report, options);
      if (destination) writeBaseline(destination, report, options, replace);
    } catch (error) {
      report.diagnostics.push({ code: 'BASELINE_ERROR', file: '.', line: 1, message: message(error) });
      report.status = 'INCOMPLETE';
      for (const dimension of Object.values(report.score?.dimensions ?? {})) dimension.grade = null;
    }
    const rulesReminder = projectRulesReminder(report.root);
    let rendered: string;
    switch (format) {
      case 'json': rendered = jsonReport(report); break;
      case 'sarif': rendered = JSON.stringify(sarif(report), null, 2); break;
      case 'agent': rendered = agentReport(report, { limit, verbose, failOnSignals: fail, failOnNew: failNew, rulesReminder }); break;
      case 'pr': rendered = prAuditReport(report, { limit, rulesReminder }); break;
      case 'guardrails': rendered = guardrailsReport(report, { revision: gitHeadRevision(report.root) }); break;
      default: rendered = textReport(report); break;
    }
    if (output) writeOutput(output, rendered);
    else console.log(rendered);
    return report.status === 'INCOMPLETE' ? 1 : (fail && report.results.length) || (failNew && report.baseline?.added) ? 2 : 0;
  } catch (error) { console.error(message(error)); return 1; }
}
