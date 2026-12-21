import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { TOOL_VERSION } from '../constants/defaults.js';
import { getTS, message } from '../core/compiler.js';
import { writeOutput } from '../core/output.js';
import { doctorMain as oracleDoctorMain } from '../doctor-cli.js';
import { loadProjectRules, PROJECT_RULES_REL } from './rules.js';

const USAGE =
  'Usage: node scripts/ts-rails-audit.cjs doctor [--root DIR] [--format text|json] [--output FILE]\n' +
  '       node scripts/ts-rails-audit.cjs doctor oracle [--root DIR] [--client-dir DIR] [--min-client MAJOR[.MINOR]] [--format text|json]';

interface ToolCheck {
  name: string;
  available: boolean;
  version: string | null;
}

export interface GeneralDoctorReport {
  auditorVersion: string;
  root: string;
  node: { version: string; ok: boolean };
  typescript: { version: string | null; ok: boolean; error?: string };
  tools: ToolCheck[];
  project: {
    packageJson: boolean;
    tsconfigJson: boolean;
    denoJson: boolean;
    configJson: boolean;
    gateBaseline: boolean;
    rulesFile: boolean;
    rulesCount: number;
  };
}

function probe(cmd: string, args: string[]): ToolCheck {
  const result = spawnSync(cmd, args, { encoding: 'utf8', shell: process.platform === 'win32' });
  if (result.error || result.status !== 0) return { name: cmd, available: false, version: null };
  const firstLine = (result.stdout || result.stderr).split(/\r?\n/)[0]?.trim() || null;
  return { name: cmd, available: true, version: firstLine };
}

function nodeMeetsMinimum(version: string): boolean {
  const match = /^v?(\d+)\.(\d+)/.exec(version);
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return major > 22 || (major === 22 && minor >= 13);
}

export function runGeneralDoctor(root: string): GeneralDoctorReport {
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw Error('--root is not an existing directory: ' + root);
  }
  const canonicalRoot = fs.realpathSync.native(path.resolve(root));
  let tsVersion: string | null = null;
  let tsError: string | undefined;
  try {
    tsVersion = getTS(canonicalRoot).version;
  } catch (error) {
    tsError = message(error);
  }
  return {
    auditorVersion: TOOL_VERSION,
    root: canonicalRoot,
    node: { version: process.version, ok: nodeMeetsMinimum(process.version) },
    typescript: { version: tsVersion, ok: tsVersion !== null, ...(tsError ? { error: tsError } : {}) },
    tools: [
      probe('npm', ['--version']),
      probe('bun', ['--version']),
      probe('deno', ['--version']),
      probe('git', ['--version']),
      probe('rg', ['--version']),
    ],
    project: {
      packageJson: fs.existsSync(path.join(canonicalRoot, 'package.json')),
      tsconfigJson: fs.existsSync(path.join(canonicalRoot, 'tsconfig.json')),
      denoJson: fs.existsSync(path.join(canonicalRoot, 'deno.json')) || fs.existsSync(path.join(canonicalRoot, 'deno.jsonc')),
      configJson: fs.existsSync(path.join(canonicalRoot, '.ts-rails.json')),
      gateBaseline: fs.existsSync(path.join(canonicalRoot, '.ts-guardrails/gate-baseline.json')),
      rulesFile: fs.existsSync(path.join(canonicalRoot, PROJECT_RULES_REL)),
      rulesCount: loadProjectRules(canonicalRoot).length,
    },
  };
}

export function formatDoctorText(report: GeneralDoctorReport): string {
  return [
    `ts-rails-audit doctor v${report.auditorVersion}`,
    `root:       ${report.root}`,
    `node:       ${report.node.version} (${report.node.ok ? 'ok' : 'requires >=22.13.0'})`,
    `typescript: ${report.typescript.version ?? 'MISSING'} (${report.typescript.ok ? 'ok' : 'error'})`,
    ...report.tools.map(t => `${(t.name + ':').padEnd(11)} ${t.available ? (t.version ?? 'available') : 'not found'}`),
    `project:    package.json=${report.project.packageJson}, tsconfig.json=${report.project.tsconfigJson}, deno.json=${report.project.denoJson}, .ts-rails.json=${report.project.configJson}, gate-baseline=${report.project.gateBaseline}, rules=${report.project.rulesCount}`,
  ].join('\n');
}

export function generalDoctorMain(args: string[]): number {
  if (args[0] === 'oracle') return oracleDoctorMain(args);
  try {
    let root = '.', format = 'text', output: string | undefined;
    const value = (i: number): string => {
      const result = args[i];
      if (!result || result.startsWith('--')) throw Error('Missing value for ' + args[i - 1]);
      return result;
    };
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      switch (arg) {
        case '--root': root = value(++i); break;
        case '--format': format = value(++i); break;
        case '--output': output = value(++i); break;
        case '--help':
        case '-h':
          console.log(USAGE);
          return 0;
        default:
          throw Error('Unknown argument ' + arg + '\n' + USAGE);
      }
    }
    if (format !== 'text' && format !== 'json') throw Error('Invalid format: ' + format);
    const report = runGeneralDoctor(root);
    const rendered = format === 'json' ? JSON.stringify(report, null, 2) : formatDoctorText(report);
    if (output) writeOutput(output, rendered);
    else console.log(rendered);
    return report.node.ok && report.typescript.ok ? 0 : 1;
  } catch (error) {
    console.error(message(error));
    return 1;
  }
}
