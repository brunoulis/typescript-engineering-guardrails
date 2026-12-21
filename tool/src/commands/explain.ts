import { RULE_PLAYBOOKS } from '../constants/rules.js';
import { message } from '../core/compiler.js';
import { writeOutput } from '../core/output.js';

const USAGE = 'Usage: node scripts/ts-rails-audit.cjs explain [RULE] [--format text|json] [--output FILE]';

export function explainMain(args: string[]): number {
  try {
    let format = 'text', output: string | undefined, ruleArg: string | undefined;
    const value = (i: number): string => {
      const result = args[i];
      if (!result || result.startsWith('--')) throw Error('Missing value for ' + args[i - 1]);
      return result;
    };
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      switch (arg) {
        case '--format': format = value(++i); break;
        case '--output': output = value(++i); break;
        case '--help':
        case '-h':
          console.log(USAGE);
          return 0;
        default:
          if (arg && !arg.startsWith('-') && !ruleArg) ruleArg = arg;
          else throw Error('Unknown argument ' + arg + '\n' + USAGE);
      }
    }
    if (format !== 'text' && format !== 'json') throw Error('Invalid format: ' + format);

    let rendered: string;
    if (!ruleArg) {
      const list = Object.values(RULE_PLAYBOOKS).sort((a, b) => a.id.localeCompare(b.id));
      if (format === 'json') {
        rendered = JSON.stringify({ rules: list }, null, 2);
      } else {
        rendered = [
          `Rules (${list.length}):`,
          ...list.map(r => `${r.defaultSeverity}  ${r.id.padEnd(32)} [${r.category}] ${r.title}`),
        ].join('\n');
      }
    } else {
      const key = ruleArg.toUpperCase();
      const playbook = RULE_PLAYBOOKS[key];
      if (!playbook) throw Error(`Unknown rule: ${ruleArg}. Run \`explain\` to list all rules.`);
      if (format === 'json') {
        rendered = JSON.stringify(playbook, null, 2);
      } else {
        rendered = [
          `${playbook.id} (${playbook.defaultSeverity}, ${playbook.category})`,
          playbook.title,
          '',
          `Why:        ${playbook.why}`,
          `Keep when:  ${playbook.keep}`,
          `Minimal:    ${playbook.minimal}`,
          `Structural: ${playbook.structural}`,
          `Verify:     ${playbook.verify.join('; ')}`,
          `Reference:  ${playbook.reference}`,
        ].join('\n');
      }
    }
    if (output) writeOutput(output, rendered);
    else console.log(rendered);
    return 0;
  } catch (error) {
    console.error(message(error));
    return 1;
  }
}
