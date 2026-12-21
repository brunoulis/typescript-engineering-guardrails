import fs from 'node:fs';
import path from 'node:path';
import type { AuditOptions, Finding } from '../types/report.js';
import { audit } from '../core/audit.js';
import { getTS, message } from '../core/compiler.js';
import { gitChangedFiles } from '../core/git-scope.js';
import { collect } from '../core/project-discovery.js';
import { agentReport } from '../reporters/agent.js';
import { projectRulesReminder } from './rules.js';

const USAGE =
  'Usage: node scripts/ts-rails-audit.cjs watch [--root DIR] [--changed-base REF] ' +
  '[--path FILE_OR_DIR] [--interval-ms N] [--once] [--max-cycles N] [--limit N] [--verbose] [--fail-on-signals]';

function findingKey(f: Finding): string {
  return `${f.severity}|${f.code}|${f.file}|${f.line}`;
}

function signature(files: string[]): string {
  return files
    .map(f => {
      const stat = fs.lstatSync(f, { throwIfNoEntry: false });
      return stat ? `${f}:${stat.mtimeMs}:${stat.size}` : `${f}:missing`;
    })
    .join('|');
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export async function watchMain(args: string[]): Promise<number> {
  try {
    let root = '.', changedBase = 'HEAD', intervalMs = 1000, once = false;
    let maxCycles: number | undefined, limit = 10, verbose = false, failOnSignals = false;
    const paths: string[] = [];
    const value = (i: number): string => {
      const result = args[i];
      if (!result || result.startsWith('--')) throw Error('Missing value for ' + args[i - 1]);
      return result;
    };
    for (let i = 0; i < args.length; i++) {
      switch (args[i]) {
        case '--root': root = value(++i); break;
        case '--changed-base': changedBase = value(++i); break;
        case '--path': paths.push(value(++i)); break;
        case '--interval-ms': {
          const n = Number(value(++i));
          if (!Number.isSafeInteger(n) || n < 100) throw Error('--interval-ms must be an integer >= 100');
          intervalMs = n;
          break;
        }
        case '--once': once = true; break;
        case '--max-cycles': {
          const n = Number(value(++i));
          if (!Number.isSafeInteger(n) || n < 1) throw Error('--max-cycles must be a positive integer');
          maxCycles = n;
          break;
        }
        case '--limit': {
          const n = Number(value(++i));
          if (!Number.isSafeInteger(n) || n < 1) throw Error('--limit must be a positive integer');
          limit = n;
          break;
        }
        case '--verbose': verbose = true; break;
        case '--fail-on-signals': failOnSignals = true; break;
        case '--help':
        case '-h':
          console.log(USAGE);
          return 0;
        default:
          throw Error('Unknown argument ' + args[i] + '\n' + USAGE);
      }
    }
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
      throw Error('--root is not an existing directory: ' + root);
    }
    const canonicalRoot = fs.realpathSync.native(path.resolve(root));
    const ts = getTS(canonicalRoot);
    const rulesReminder = projectRulesReminder(canonicalRoot);
    let stop = false;
    const onStop = (): void => { stop = true; };
    process.once('SIGINT', onStop);
    process.once('SIGTERM', onStop);

    const resolveWatchFiles = (): { files: string[]; useChanged: boolean } => {
      const git = gitChangedFiles(canonicalRoot, changedBase);
      if (git.isGitRepo && !git.error) return { files: git.files, useChanged: true };
      const all = collect(canonicalRoot, paths.length ? { paths } : {}).files;
      return { files: all, useChanged: false };
    };

    let lastSig = '';
    let prevKeys = new Map<string, Finding>();
    let cycle = 0;
    let lastExit = 0;
    try {
      while (!stop) {
        cycle++;
        const scope = resolveWatchFiles();
        const sig = signature(scope.files);
        if (cycle === 1 || sig !== lastSig) {
          lastSig = sig;
          const opts: AuditOptions = scope.useChanged
            ? { changed: true, changedBase, ...(paths.length ? { paths } : {}) }
            : { ...(paths.length ? { paths } : {}) };
          const report = audit(canonicalRoot, ts, opts);
          const nextKeys = new Map<string, Finding>();
          for (const f of report.results) nextKeys.set(findingKey(f), f);
          if (cycle === 1) {
            console.log(agentReport(report, { limit, verbose, failOnSignals, rulesReminder }));
          } else {
            const added = [...nextKeys.entries()].filter(([k]) => !prevKeys.has(k)).map(([, f]) => f);
            const removed = [...prevKeys.entries()].filter(([k]) => !nextKeys.has(k)).map(([, f]) => f);
            if (added.length === 0 && removed.length === 0) {
              console.log(`[watch cycle ${cycle}] unchanged findings (${report.results.length} total, ${report.status})`);
            } else {
              console.log(`[watch cycle ${cycle}] +${added.length} / -${removed.length} (${report.results.length} total, ${report.status})`);
              for (const f of added.slice(0, limit)) console.log(`  + ${f.severity} ${f.code} ${f.file}:${f.line} — ${f.detail}`);
              for (const f of removed.slice(0, limit)) console.log(`  - ${f.severity} ${f.code} ${f.file}:${f.line}`);
            }
          }
          prevKeys = nextKeys;
          lastExit = report.status === 'INCOMPLETE' ? 1 : (failOnSignals && report.results.length > 0) ? 2 : 0;
        }
        if (once || (maxCycles !== undefined && cycle >= maxCycles)) break;
        await sleep(intervalMs);
      }
    } finally {
      process.removeListener('SIGINT', onStop);
      process.removeListener('SIGTERM', onStop);
    }
    return lastExit;
  } catch (error) {
    console.error(message(error));
    return 1;
  }
}
