import type { AuditReport } from '../types/report.js';
import { groupFindings } from './agent.js';

export interface GateCheckSummary {
  name: string;
  status: 'pass' | 'fail' | 'skip';
  detail: string;
  locations?: string[];
  fix?: string;
}

export interface GateSummary {
  root: string;
  passed: boolean;
  stalled: boolean;
  checks: GateCheckSummary[];
  notes?: string[];
  rulesReminder?: string | null;
}

function cell(text: string): string {
  return text.replaceAll('|', '\\|').replace(/\r?\n/g, ' ').trim();
}

export function prAuditReport(report: AuditReport, opts: { limit?: number; rulesReminder?: string | null } = {}): string {
  const limit = opts.limit ?? 10;
  const scopeNote = report.changedScope ? ` (changed vs \`${report.changedScope.base}\`)` : '';
  const lines: string[] = [
    `### TypeScript Engineering Guardrails — ${report.status}${scopeNote}`,
    '',
    `Inspected \`${report.filesInspected}/${report.filesDiscovered}\` file(s), \`${report.results.length}\` heuristic lead(s).`,
  ];
  if (opts.rulesReminder) lines.push('', `> ${opts.rulesReminder}`);
  const groups = groupFindings(report.results);
  if (groups.length > 0) {
    lines.push('', '| Severity | Rule | Location | Minimal check |', '| --- | --- | --- | --- |');
    for (const g of groups.slice(0, limit)) {
      const loc = `${g.file}:${g.lines.sort((a, b) => a - b).slice(0, 4).join(',')}`;
      lines.push(`| ${g.severity} | \`${g.code}\` | \`${cell(loc)}\` | ${cell(g.hint)} |`);
    }
    if (groups.length > limit) lines.push('', `*(+${groups.length - limit} more group(s))*`);
  }
  if (report.diagnostics.length > 0) {
    lines.push('', '#### Diagnostics', '');
    for (const d of report.diagnostics.slice(0, limit)) {
      lines.push(`- \`${d.code}\` \`${d.file}:${d.line}\` — ${cell(d.message)}`);
    }
  }
  lines.push('', '<sub>Heuristic leads, not confirmed vulnerabilities.</sub>');
  return lines.join('\n');
}

export function prGateReport(gate: GateSummary, opts: { limit?: number } = {}): string {
  const limit = opts.limit ?? 5;
  const status = gate.passed ? 'PASS' : 'FAIL';
  const lines: string[] = [
    `### TypeScript Guardrails Gate — ${status}`,
    '',
    '| Check | Status | Details |',
    '| --- | --- | --- |',
  ];
  for (const check of gate.checks) {
    const locNote = check.locations?.length
      ? ` (${check.locations.slice(0, limit).join(', ')})`
      : '';
    lines.push(`| \`${check.name}\` | ${check.status.toUpperCase()} | ${cell(check.detail + locNote)} |`);
  }
  if (gate.notes?.length) {
    lines.push('', '#### Notes', '');
    for (const note of gate.notes) lines.push(`- ${cell(note)}`);
  }
  if (gate.stalled) {
    lines.push('', '> **Stalled:** 3 consecutive changes did not reduce failing items. Stop and review with the user.');
  }
  if (gate.rulesReminder) lines.push('', `> ${gate.rulesReminder}`);
  return lines.join('\n');
}
