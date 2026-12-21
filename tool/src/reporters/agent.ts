import type { AuditReport, Finding } from '../types/report.js';
import { RULE_PLAYBOOKS } from '../constants/rules.js';

export interface AgentReportOptions {
  limit?: number;
  verbose?: boolean;
  failOnSignals?: boolean;
  failOnNew?: boolean;
  rulesReminder?: string | null;
}

interface FindingGroup {
  severity: Finding['severity'];
  code: string;
  file: string;
  lines: number[];
  hint: string;
}

export function groupFindings(results: Finding[]): FindingGroup[] {
  const map = new Map<string, FindingGroup>();
  for (const f of results) {
    const key = `${f.severity}|${f.code}|${f.file}`;
    const existing = map.get(key);
    if (existing) {
      if (!existing.lines.includes(f.line)) existing.lines.push(f.line);
    } else {
      map.set(key, {
        severity: f.severity,
        code: f.code,
        file: f.file,
        lines: [f.line],
        hint: RULE_PLAYBOOKS[f.code]?.minimal ?? f.detail,
      });
    }
  }
  return [...map.values()].sort((a, b) =>
    a.severity.localeCompare(b.severity) ||
    a.code.localeCompare(b.code) ||
    a.file.localeCompare(b.file),
  );
}

export function agentReport(report: AuditReport, opts: AgentReportOptions = {}): string {
  const limit = opts.limit ?? 10;
  const verbose = opts.verbose ?? false;
  const scopeNote = report.changedScope ? ` changed vs ${report.changedScope.base}` : '';
  const lines: string[] = [
    `ts-rails-audit ${report.root} [${report.mode ?? 'syntax'}${scopeNote}]: ${report.filesInspected}/${report.filesDiscovered} files, ${report.results.length} leads (${report.status})`,
  ];
  if (opts.rulesReminder) lines.push(opts.rulesReminder);

  const visible = verbose ? report.results : report.results.filter(f => f.severity !== 'P3');
  const hiddenP3 = report.results.length - visible.length;
  const groups = groupFindings(visible);
  for (const g of groups.slice(0, limit)) {
    const lineList = g.lines.sort((a, b) => a - b).slice(0, 6).join(',');
    const moreLines = g.lines.length > 6 ? ',...' : '';
    lines.push(`${g.severity}  ${g.code} ${g.file}:${lineList}${moreLines} -> ${g.hint}`);
  }
  if (groups.length > limit) lines.push(`... +${groups.length - limit} more group(s) (pass --limit ${groups.length})`);
  if (hiddenP3 > 0) lines.push(`(${hiddenP3} P3 lead(s) hidden; pass --verbose to list)`);

  for (const d of report.diagnostics.slice(0, limit)) {
    lines.push(`DIAG ${d.code} ${d.file}:${d.line} — ${d.message}`);
  }
  if (report.diagnostics.length > limit) {
    lines.push(`... +${report.diagnostics.length - limit} more diagnostic(s)`);
  }
  if (report.baseline) {
    lines.push(`baseline: ${report.baseline.added} new, ${report.baseline.known} known, ${report.baseline.absent} absent (comparable=${report.baseline.comparable})`);
  }
  if (verbose && report.score) {
    const dims = Object.entries(report.score.dimensions)
      .map(([k, v]) => `${k}=${v.grade ?? 'N/E'}(${v.evidence.length})`)
      .join(', ');
    lines.push(`score: ${dims}`);
  }
  const failed = report.status === 'INCOMPLETE' ||
    (opts.failOnSignals && report.results.length > 0) ||
    (opts.failOnNew && (report.baseline?.added ?? 0) > 0);
  const reason = report.status === 'INCOMPLETE'
    ? 'incomplete'
    : opts.failOnNew && (report.baseline?.added ?? 0) > 0
      ? `${report.baseline?.added} new lead(s)`
      : opts.failOnSignals && report.results.length > 0
        ? `${report.results.length} lead(s)`
        : '';
  lines.push(`verdict: ${failed ? `FAIL (${reason})` : 'PASS'}`);
  return lines.join('\n');
}
