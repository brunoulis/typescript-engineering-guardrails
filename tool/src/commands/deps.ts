import fs from 'node:fs';
import { message } from '../core/compiler.js';
import { formatDepsAgent, formatDepsPr, formatDepsText, inspectDeps } from '../core/deps.js';
import { writeOutput } from '../core/output.js';

const USAGE =
  'Usage: node scripts/ts-rails-audit.cjs deps [--root DIR] [--all] [--format text|agent|json|pr] [--output FILE]';

export function depsMain(args: string[]): number {
  try {
    let root = '.', format = 'text', showAll = false, output: string | undefined;
    const value = (i: number): string => {
      const result = args[i];
      if (!result || result.startsWith('--')) throw Error('Missing value for ' + args[i - 1]);
      return result;
    };
    for (let i = 0; i < args.length; i++) {
      switch (args[i]) {
        case '--root': root = value(++i); break;
        case '--all': showAll = true; break;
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
    const report = inspectDeps(root);
    const rendered = format === 'json'
      ? JSON.stringify(report, null, 2)
      : format === 'agent'
        ? formatDepsAgent(report, showAll)
        : format === 'pr'
          ? formatDepsPr(report, showAll)
          : formatDepsText(report, showAll);
    if (output) writeOutput(output, rendered);
    else console.log(rendered);
    return 0;
  } catch (error) {
    console.error(message(error));
    return 1;
  }
}
