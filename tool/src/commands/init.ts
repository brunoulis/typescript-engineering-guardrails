import fs from 'node:fs';
import path from 'node:path';
import { message } from '../core/compiler.js';
import { validateOptions } from '../core/config.js';
import { writeOutput } from '../core/output.js';

const USAGE = 'Usage: node scripts/ts-rails-audit.cjs init [--root DIR] [--dry-run] [--force]';

export function initMain(args: string[]): number {
  try {
    let root = '.', dryRun = false, force = false;
    const value = (i: number): string => {
      const result = args[i];
      if (!result || result.startsWith('--')) throw Error('Missing value for ' + args[i - 1]);
      return result;
    };
    for (let i = 0; i < args.length; i++) {
      switch (args[i]) {
        case '--root': root = value(++i); break;
        case '--dry-run': dryRun = true; break;
        case '--force': force = true; break;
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
    const hasTsconfig = fs.existsSync(path.join(canonicalRoot, 'tsconfig.json'));
    const hasDeno = fs.existsSync(path.join(canonicalRoot, 'deno.json')) || fs.existsSync(path.join(canonicalRoot, 'deno.jsonc'));
    const hasSrc = fs.existsSync(path.join(canonicalRoot, 'src')) && fs.statSync(path.join(canonicalRoot, 'src')).isDirectory();

    const config: Record<string, unknown> = {
      version: 1,
      mode: hasTsconfig && !hasDeno ? 'typed' : 'syntax',
      ...(hasTsconfig && !hasDeno ? { project: 'tsconfig.json' } : {}),
      ...(hasSrc ? { paths: ['src'] } : {}),
      excludeTests: true,
      score: true,
    };
    validateOptions(config, true);
    const rendered = JSON.stringify(config, null, 2);
    if (dryRun) {
      console.log(rendered);
      return 0;
    }
    const dest = path.join(canonicalRoot, '.ts-rails.json');
    if (fs.existsSync(dest) && !force) {
      throw Error(`${dest} already exists; pass --force to overwrite or --dry-run to preview`);
    }
    writeOutput(dest, rendered);
    console.log(`Wrote ${dest}`);
    return 0;
  } catch (error) {
    console.error(message(error));
    return 1;
  }
}
