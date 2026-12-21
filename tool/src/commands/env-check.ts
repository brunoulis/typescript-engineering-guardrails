import fs from 'node:fs';
import { getTS, message } from '../core/compiler.js';
import { formatEnvCheckAgent, formatEnvCheckPr, formatEnvCheckText, runEnvCheck } from '../core/env-check.js';
import { writeOutput } from '../core/output.js';

const USAGE =
  'Usage: node scripts/ts-rails-audit.cjs env-check [--root DIR] [--path FILE_OR_DIR] ' +
  '[--format text|agent|json|pr] [--output FILE]';

export function envCheckMain(args: string[]): number {
  try {
    let root = '.', format = 'text', output: string | undefined;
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
    const report = runEnvCheck(root, getTS(root), { ...(paths.length ? { paths } : {}) });
    const rendered = format === 'json'
      ? JSON.stringify(report, null, 2)
      : format === 'agent'
        ? formatEnvCheckAgent(report)
        : format === 'pr'
          ? formatEnvCheckPr(report)
          : formatEnvCheckText(report);
    if (output) writeOutput(output, rendered);
    else console.log(rendered);
    return 0;
  } catch (error) {
    console.error(message(error));
    return 1;
  }
}
