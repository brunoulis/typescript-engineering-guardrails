import fs from 'node:fs';
import { getTS, message } from '../core/compiler.js';
import { writeOutput } from '../core/output.js';
import { formatTraceAgent, formatTracePr, formatTraceText, traceProject } from '../core/trace.js';

const USAGE =
  'Usage: node scripts/ts-rails-audit.cjs trace [--root DIR] [--path FILE_OR_DIR] ' +
  '[--max-hops N] [--limit N] [--format text|agent|json|pr] [--output FILE]';

export function traceMain(args: string[]): number {
  try {
    let root = '.', format = 'text', maxHops = 2, limit = 20, output: string | undefined;
    const paths: string[] = [];
    const value = (i: number): string => {
      const result = args[i];
      if (!result || result.startsWith('--')) throw Error('Missing value for ' + args[i - 1]);
      return result;
    };
    for (let i = 0; i < args.length; i++) {
      switch (args[i]) {
        case '--root': root = value(++i); break;
        case '--path': paths.push(value(++i)); break;
        case '--max-hops': {
          const n = Number(value(++i));
          if (!Number.isSafeInteger(n) || n < 0) throw Error('--max-hops must be a non-negative integer');
          maxHops = n;
          break;
        }
        case '--limit': {
          const n = Number(value(++i));
          if (!Number.isSafeInteger(n) || n < 1) throw Error('--limit must be a positive integer');
          limit = n;
          break;
        }
        case '--format': format = value(++i); break;
        case '--output': output = value(++i); break;
        case '--help':
        case '-h':
          console.log(USAGE);
          return 0;
        default:
          throw Error('Unknown argument ' + args[i] + '\n' + USAGE);
      }
    }
    if (!['text', 'agent', 'json', 'pr'].includes(format)) throw Error('Invalid format: ' + format);
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
      throw Error('--root is not an existing directory: ' + root);
    }
    const result = traceProject(root, getTS(root), { maxHops, ...(paths.length ? { paths } : {}) });
    const rendered = format === 'json'
      ? JSON.stringify(result, null, 2)
      : format === 'agent'
        ? formatTraceAgent(result, limit)
        : format === 'pr'
          ? formatTracePr(result, limit)
          : formatTraceText(result);
    if (output) writeOutput(output, rendered);
    else console.log(rendered);
    return 0;
  } catch (error) {
    console.error(message(error));
    return 1;
  }
}
