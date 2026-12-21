import type { AuditReport } from '../types/report.js';
import { SKILL_VERSION, TOOL_VERSION } from '../constants/defaults.js';
import { RULE_PLAYBOOKS } from '../constants/rules.js';

export function guardrailsReport(report: AuditReport, opts: { revision?: string | null } = {}): string {
  const omissions: { path: string; reason: string }[] = report.skipped.map(s => ({
    path: s.path,
    reason: s.reason,
  }));
  for (const d of report.diagnostics) {
    omissions.push({ path: d.file, reason: `${d.code}: ${d.message}` });
  }
  if (report.changedScope) {
    omissions.push({
      path: '.',
      reason: `Incremental --changed scope against ${report.changedScope.base} does not cover the full repository`,
    });
  }
  if (report.filesInspected === 0) {
    omissions.push({
      path: '.',
      reason: 'No TypeScript source files were inspected',
    });
  }

  const complete = report.status === 'COMPLETE' &&
    !report.changedScope &&
    report.filesInspected > 0 &&
    report.diagnostics.length === 0;

  const doc = {
    schemaVersion: '1.0.0',
    producer: {
      skill: 'typescript-engineering-guardrails',
      skillVersion: SKILL_VERSION,
      tool: 'ts-rails-audit',
      toolVersion: TOOL_VERSION,
    },
    scope: {
      root: report.root,
      revision: opts.revision ?? null,
      filesInspected: report.filesInspected,
      complete,
      omissions,
    },
    analysisStatus: complete ? 'COMPLETE' : 'INCOMPLETE',
    findings: report.results.map(f => ({
      ruleId: f.code,
      severity: f.severity,
      originalSeverity: f.severity,
      confidence: 'heuristic',
      message: f.detail,
      locations: [{ path: f.file, line: Math.max(1, f.line), column: null }],
      evidence: [{ kind: 'source', text: f.detail }],
      minimalFix: RULE_PLAYBOOKS[f.code]?.minimal ?? null,
      disposition: 'REVIEW',
    })),
    checks: [
      {
        id: 'ts-rails-audit',
        status: complete ? 'PASS' : 'FAIL',
        command: 'ts-rails-audit',
        reason: complete
          ? 'Selected static analysis completed.'
          : 'Selected static analysis incomplete; inspect omissions and diagnostics.',
        counts: {
          selected: report.filesDiscovered,
          executed: report.filesInspected,
          passed: complete ? report.filesInspected : null,
          failed: report.diagnostics.length,
          skipped: report.skipped.length,
        },
      },
      {
        id: 'runtime-tests',
        status: 'UNVERIFIED',
        command: null,
        reason: 'Static auditor does not execute target runtime test suites.',
        counts: null,
      },
    ],
    measurements: [],
  };
  return JSON.stringify(doc, null, 2);
}
