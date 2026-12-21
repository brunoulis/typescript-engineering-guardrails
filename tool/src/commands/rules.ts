import fs from 'node:fs';
import path from 'node:path';
import { message } from '../core/compiler.js';
import { writeOutput } from '../core/output.js';

export const PROJECT_RULES_REL = 'ts/RULES.md';

const RULES_HEADER =
  '# TypeScript rules\n\n' +
  'Corrections from the user that every change must follow. Agents read them ' +
  'before writing code (`ts-rails-audit rules --root .`); add one with ' +
  '`ts-rails-audit rules --root . --add "<rule>"`. Only `- ` bullets are rules; ' +
  'other text is kept as written.\n\n';

const USAGE =
  'Usage: node scripts/ts-rails-audit.cjs rules [--root DIR] [--add RULE] [--format text|json] [--output FILE]';

export function loadProjectRules(root: string): string[] {
  const file = path.join(root, PROJECT_RULES_REL);
  if (!fs.existsSync(file)) return [];
  const text = fs.readFileSync(file, 'utf8');
  const rules: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trimStart();
    if (!trimmed.startsWith('- ')) continue;
    const body = trimmed.slice(2).trim();
    if (body.length > 0) rules.push(body);
  }
  return rules;
}

export function projectRulesReminder(root: string): string | null {
  try {
    const count = loadProjectRules(root).length;
    if (count === 0) return null;
    return `rules: ${count} project rule(s) in ${PROJECT_RULES_REL}; read them with \`ts-rails-audit rules --root .\` before editing`;
  } catch {
    return null;
  }
}

export function rulesMain(args: string[]): number {
  try {
    let root = '.', format = 'text', output: string | undefined;
    const additions: string[] = [];
    const value = (i: number): string => {
      const result = args[i];
      if (!result || result.startsWith('--')) throw Error('Missing value for ' + args[i - 1]);
      return result;
    };
    for (let i = 0; i < args.length; i++) {
      switch (args[i]) {
        case '--root': root = value(++i); break;
        case '--add': additions.push(value(++i)); break;
        case '--format': format = value(++i); break;
        case '--output': output = value(++i); break;
        case '--help':
        case '-h':
          console.log(USAGE);
          return 0;
        default: throw Error('Unknown argument ' + args[i] + '\n' + USAGE);
      }
    }
    if (format !== 'text' && format !== 'json') throw Error('Invalid format: ' + format);
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
      throw Error('--root is not an existing directory: ' + root);
    }
    const canonicalRoot = fs.realpathSync.native(path.resolve(root));
    const file = path.join(canonicalRoot, PROJECT_RULES_REL);
    const rules = loadProjectRules(canonicalRoot);
    const added: string[] = [];
    const skipped: string[] = [];

    for (const raw of additions) {
      const normalized = raw.trim().replace(/\s+/g, ' ');
      if (!normalized) throw Error('--add rule cannot be empty');
      if (rules.includes(normalized)) {
        skipped.push(normalized);
      } else {
        rules.push(normalized);
        added.push(normalized);
      }
    }
    if (added.length > 0) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : RULES_HEADER;
      const prefix = existing.length === 0 || existing.endsWith('\n') ? existing : existing + '\n';
      const lines = added.map(r => `- ${r}`).join('\n') + '\n';
      fs.writeFileSync(file, prefix + lines, 'utf8');
    }

    let rendered: string;
    if (format === 'json') {
      rendered = JSON.stringify({ file: PROJECT_RULES_REL, rules, added, skipped }, null, 2);
    } else if (rules.length === 0) {
      rendered = `No project rules found in ${PROJECT_RULES_REL}. Add one with --add "<rule>".`;
    } else {
      const out = [`Project rules (${PROJECT_RULES_REL}):`, ...rules.map(r => `- ${r}`)];
      if (added.length > 0) out.push('', `Added ${added.length} rule(s).`);
      if (skipped.length > 0) out.push(`Skipped ${skipped.length} duplicate rule(s).`);
      rendered = out.join('\n');
    }
    if (output) writeOutput(output, rendered);
    else console.log(rendered);
    return 0;
  } catch (error) {
    console.error(message(error));
    return 1;
  }
}
