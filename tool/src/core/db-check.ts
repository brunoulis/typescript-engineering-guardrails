import fs from 'node:fs';
import path from 'node:path';
import type ts from 'typescript';
import { EXCLUDED_DIRS } from '../constants/defaults.js';
import type { Compiler } from '../types/report.js';
import { collect, inside, isTest, relative } from './project-discovery.js';

export type DbCheckCode =
  | 'DESTRUCTIVE_DDL'
  | 'LOCKING_DDL'
  | 'MISSING_TIMEOUT_GUARD'
  | 'SENSITIVE_SELECT_STAR'
  | 'TENANT_QUERY_UNSCOPED';

export interface DbCheckFinding {
  code: DbCheckCode;
  severity: 'P2' | 'P3';
  file: string;
  line: number;
  detail: string;
  fix: string;
}

export interface DbCheckReport {
  root: string;
  sqlFilesInspected: number;
  tsFilesInspected: number;
  sensitiveTables: Record<string, string[]>;
  tenantTables: string[];
  findings: DbCheckFinding[];
  p2Count: number;
  p3Count: number;
}

const DRIZZLE_TABLE_FACTORIES = new Set(['pgTable', 'sqliteTable', 'mysqlTable']);
const SENSITIVE_COLUMN_RE = /^(?:password(?:hash|_hash)?|passwd|secret|two_?factor_?secret|mfa_?secret|totp_?secret|refresh_?token|access_?token|id_?token|api_?key|private_?key|salt|token|session_?token)$/i;
const TENANT_COLUMN_RE = /^(?:tenant_?id|org_?id|organization_?id|workspace_?id)$/i;
const TENANT_SCOPE_RE = /\b(?:tenantId|tenant_id|orgId|org_id|organizationId|organization_id|workspaceId|workspace_id|ownerId|owner_id|actorId|actor_id)\b/;
const TENANT_HELPER_RE = /\b(?:tenantId|tenant_id|orgId|org_id|organizationId|organization_id|workspaceId|workspace_id|ownerId|owner_id|actorId|actor_id|membership)\b/;
const COMMON_SENSITIVE_SQL_TABLES = new Set([
  'users',
  'auth_user',
  'auth_account',
  'auth_session',
  'accounts',
  'sessions',
  'credentials',
  'api_keys',
]);
const SQL_SELECT_STAR_RE = /\bSELECT\s+\*\s+FROM\s+["'`]?([a-zA-Z0-9_.]+)["'`]?/gi;

function lineAt(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) line++;
  }
  return line;
}

function stripSqlComments(sql: string): string {
  return sql.replace(/'(?:''|[^'])*'|--[^\r\n]*|\/\*[\s\S]*?\*\//g, match => {
    if (match.startsWith("'")) return match;
    return match.replace(/[^\n]/g, ' ');
  });
}

function bareTableName(raw: string): string {
  const parts = raw.trim().replaceAll('"', '').replaceAll('`', '').split('.');
  const last = parts[parts.length - 1] ?? '';
  return last.toLowerCase();
}

function collectSqlFiles(canonicalRoot: string, paths?: string[]): string[] {
  const selected = new Set<string>();
  const visited = new Set<string>();
  const explicitPaths = paths && paths.length > 0 ? paths : null;

  const visit = (target: string, isExplicitFile: boolean): void => {
    if (visited.has(target)) return;
    visited.add(target);
    const stat = fs.lstatSync(target);
    if (stat.isSymbolicLink()) return;
    if (stat.isDirectory()) {
      if (target !== canonicalRoot && EXCLUDED_DIRS.has(path.basename(target))) return;
      for (const entry of fs.readdirSync(target).sort()) {
        visit(path.join(target, entry), false);
      }
      return;
    }
    if (stat.isFile() && target.toLowerCase().endsWith('.sql')) {
      const rel = relative(canonicalRoot, target);
      if (isExplicitFile || !isTest(rel)) selected.add(target);
    }
  };

  for (const entry of explicitPaths ?? ['.']) {
    const resolved = path.resolve(canonicalRoot, entry);
    if (!inside(canonicalRoot, resolved)) throw Error('Selected path escapes outside --root: ' + entry);
    const actual = fs.realpathSync(resolved);
    if (!inside(canonicalRoot, actual)) throw Error('Selected path resolves outside --root: ' + entry);
    const stat = fs.lstatSync(resolved);
    visit(resolved, explicitPaths !== null && stat.isFile());
  }
  return [...selected].sort();
}

function scanSqlFile(relFile: string, content: string, findings: DbCheckFinding[]): void {
  const stripped = stripSqlComments(content);
  const createdTables = new Set<string>();

  const createTableRe = /\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z0-9_."`]+)/gi;
  let match: RegExpExecArray | null;
  while ((match = createTableRe.exec(stripped)) !== null) {
    const tbl = match[1];
    if (tbl) createdTables.add(bareTableName(tbl));
  }

  const destructivePatterns: { re: RegExp; label: string; fix: string }[] = [
    {
      re: /\bDROP\s+TABLE\b(?:\s+IF\s+EXISTS)?\s+([a-zA-Z0-9_."`]+)/gi,
      label: 'DROP TABLE',
      fix: 'Use expand/contract across deploys; document forward recovery before dropping tables.',
    },
    {
      re: /\bDROP\s+COLUMN\b(?:\s+IF\s+EXISTS)?\s+([a-zA-Z0-9_."`]+)/gi,
      label: 'DROP COLUMN',
      fix: 'Stop reading/writing the column in an earlier deploy before dropping it.',
    },
    {
      re: /\bTRUNCATE\s+(?:TABLE\s+)?([a-zA-Z0-9_."`]+)/gi,
      label: 'TRUNCATE',
      fix: 'Avoid destructive TRUNCATE in migrations; use bounded batched deletes if data cleanup is required.',
    },
  ];
  for (const pat of destructivePatterns) {
    while ((match = pat.re.exec(stripped)) !== null) {
      const target = match[1] ? ` ${bareTableName(match[1])}` : '';
      findings.push({
        code: 'DESTRUCTIVE_DDL',
        severity: 'P2',
        file: relFile,
        line: lineAt(stripped, match.index),
        detail: `Destructive DDL (${pat.label}${target}) can cause irreversible data loss or break running clients.`,
        fix: pat.fix,
      });
    }
  }

  let firstExistingTableDdlLine: number | null = null;
  const alterTableRe = /\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?([a-zA-Z0-9_."`]+)/gi;
  while ((match = alterTableRe.exec(stripped)) !== null) {
    const tbl = match[1] ? bareTableName(match[1]) : '';
    if (tbl && !createdTables.has(tbl) && firstExistingTableDdlLine === null) {
      firstExistingTableDdlLine = lineAt(stripped, match.index);
    }
  }

  const alterTypeRe = /\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?([a-zA-Z0-9_."`]+)[^;]*?\bALTER\s+(?:COLUMN\s+)?[a-zA-Z0-9_."`]+\s+(?:SET\s+DATA\s+)?TYPE\b/gi;
  while ((match = alterTypeRe.exec(stripped)) !== null) {
    const tbl = match[1] ? bareTableName(match[1]) : 'table';
    if (createdTables.has(tbl)) continue;
    findings.push({
      code: 'LOCKING_DDL',
      severity: 'P2',
      file: relFile,
      line: lineAt(stripped, match.index),
      detail: `ALTER COLUMN TYPE on existing table '${tbl}' can acquire an ACCESS EXCLUSIVE table rewrite lock.`,
      fix: 'Add a new column, backfill in batches, swap reads/writes, then drop the old column later.',
    });
  }

  const addNotNullRe = /\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?([a-zA-Z0-9_."`]+)[^;]*?\bADD\s+(?!CONSTRAINT\b)(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?([^,;]+)(?<!\bIS\s)\bNOT\s+NULL\b([^,;]*)/gi;
  while ((match = addNotNullRe.exec(stripped)) !== null) {
    const tbl = match[1] ? bareTableName(match[1]) : '';
    const before = match[2] ?? '';
    const after = match[3] ?? '';
    if (!tbl || createdTables.has(tbl) || /\bDEFAULT\b/i.test(before) || /\bDEFAULT\b/i.test(after)) continue;
    findings.push({
      code: 'LOCKING_DDL',
      severity: 'P2',
      file: relFile,
      line: lineAt(stripped, match.index),
      detail: `ADD COLUMN ... NOT NULL without DEFAULT on existing table '${tbl}' blocks writes or fails on populated rows.`,
      fix: 'Add the column nullable, backfill in batches, then add CHECK (col IS NOT NULL) NOT VALID and VALIDATE CONSTRAINT.',
    });
  }

  const createIndexRe = /\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+(?!CONCURRENTLY\b)(?:IF\s+NOT\s+EXISTS\s+)?(?:[a-zA-Z0-9_."`]+\s+)?ON\s+(?:ONLY\s+)?([a-zA-Z0-9_."`]+)/gi;
  while ((match = createIndexRe.exec(stripped)) !== null) {
    const tbl = match[1] ? bareTableName(match[1]) : '';
    if (!tbl || createdTables.has(tbl)) continue;
    const line = lineAt(stripped, match.index);
    if (firstExistingTableDdlLine === null || line < firstExistingTableDdlLine) {
      firstExistingTableDdlLine = line;
    }
    findings.push({
      code: 'LOCKING_DDL',
      severity: 'P2',
      file: relFile,
      line,
      detail: `CREATE INDEX without CONCURRENTLY on existing table '${tbl}' blocks concurrent writes.`,
      fix: 'Use CREATE INDEX CONCURRENTLY (outside a transaction block) on populated PostgreSQL tables.',
    });
  }

  if (firstExistingTableDdlLine !== null && !/\b(?:lock_timeout|statement_timeout)\b/i.test(stripped)) {
    findings.push({
      code: 'MISSING_TIMEOUT_GUARD',
      severity: 'P3',
      file: relFile,
      line: firstExistingTableDdlLine,
      detail: 'Migration alters or indexes an existing table without setting lock_timeout or statement_timeout.',
      fix: "Guard migrations with SET lock_timeout = '2s'; (and statement_timeout as appropriate) to prevent lock queues.",
    });
  }
}

interface ParsedSource {
  file: string;
  rel: string;
  text: string;
  source: ts.SourceFile;
}

interface ChainStep {
  name: string;
  args: readonly ts.Expression[];
  callNode: ts.CallExpression;
}

function unwrapParens(node: ts.Expression, compiler: Compiler): ts.Expression {
  let current = node;
  while (compiler.isParenthesizedExpression(current)) current = current.expression;
  return current;
}

function extractTableIdent(node: ts.Expression, compiler: Compiler): string | null {
  const expr = unwrapParens(node, compiler);
  if (compiler.isIdentifier(expr)) return expr.text;
  if (compiler.isPropertyAccessExpression(expr)) return expr.name.text;
  return null;
}

function isOuterChainCall(node: ts.CallExpression, compiler: Compiler): boolean {
  const parent = node.parent;
  if (parent && compiler.isPropertyAccessExpression(parent) && parent.expression === node) {
    const grand = parent.parent;
    if (grand && compiler.isCallExpression(grand) && grand.expression === parent) return false;
  }
  return true;
}

function flattenCallChain(rootCall: ts.CallExpression, compiler: Compiler): ChainStep[] {
  const steps: ChainStep[] = [];
  let current: ts.Expression = rootCall;
  while (compiler.isCallExpression(current) && compiler.isPropertyAccessExpression(current.expression)) {
    steps.push({
      name: current.expression.name.text,
      args: current.arguments,
      callNode: current,
    });
    current = current.expression.expression;
  }
  steps.reverse();
  return steps;
}

function getPropertyKeyName(prop: ts.ObjectLiteralElementLike, compiler: Compiler): string | null {
  if (!compiler.isPropertyAssignment(prop) && !compiler.isShorthandPropertyAssignment(prop)) return null;
  if (compiler.isIdentifier(prop.name)) return prop.name.text;
  if (compiler.isStringLiteral(prop.name)) return prop.name.text;
  return null;
}

function indexDrizzleTables(
  sources: ParsedSource[],
  compiler: Compiler,
): {
  sensitiveTables: Map<string, string[]>;
  sqlToSensitiveVar: Map<string, string>;
  tenantTables: Set<string>;
} {
  const sensitiveTables = new Map<string, string[]>();
  const sqlToSensitiveVar = new Map<string, string>();
  const tenantTables = new Set<string>();

  for (const parsed of sources) {
    const visit = (node: ts.Node): void => {
      if (compiler.isVariableDeclaration(node) && compiler.isIdentifier(node.name) && node.initializer && compiler.isCallExpression(node.initializer)) {
        const call = node.initializer;
        const callee = call.expression;
        if (compiler.isIdentifier(callee) && DRIZZLE_TABLE_FACTORIES.has(callee.text)) {
          const varName = node.name.text;
          const sqlArg = call.arguments[0];
          const colsArg = call.arguments[1];
          const sqlName = sqlArg && compiler.isStringLiteral(sqlArg) ? bareTableName(sqlArg.text) : varName.toLowerCase();
          if (colsArg && compiler.isObjectLiteralExpression(colsArg)) {
            const sensitiveCols: string[] = [];
            let hasTenant = false;
            for (const prop of colsArg.properties) {
              const key = getPropertyKeyName(prop, compiler);
              if (!key) continue;
              if (SENSITIVE_COLUMN_RE.test(key)) sensitiveCols.push(key);
              if (TENANT_COLUMN_RE.test(key)) hasTenant = true;
            }
            if (sensitiveCols.length > 0) {
              sensitiveTables.set(varName, sensitiveCols.sort());
              sqlToSensitiveVar.set(sqlName, varName);
            }
            if (hasTenant) tenantTables.add(varName);
          }
        }
      }
      compiler.forEachChild(node, visit);
    };
    visit(parsed.source);
  }
  return { sensitiveTables, sqlToSensitiveVar, tenantTables };
}

function collectTenantHelpers(parsed: ParsedSource, compiler: Compiler): Set<string> {
  const helpers = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (compiler.isVariableDeclaration(node) && compiler.isIdentifier(node.name) && node.initializer) {
      if (compiler.isArrowFunction(node.initializer) || compiler.isFunctionExpression(node.initializer)) {
        const bodyText = node.initializer.body.getText(parsed.source);
        if (TENANT_HELPER_RE.test(bodyText)) helpers.add(node.name.text);
      }
    } else if (compiler.isFunctionDeclaration(node) && node.name && node.body) {
      const bodyText = node.body.getText(parsed.source);
      if (TENANT_HELPER_RE.test(bodyText)) helpers.add(node.name.text);
    }
    compiler.forEachChild(node, visit);
  };
  visit(parsed.source);
  return helpers;
}

function whereHasTenantScope(whereArgs: readonly ts.Expression[], source: ts.SourceFile, helpers: Set<string>): boolean {
  for (const arg of whereArgs) {
    const text = arg.getText(source);
    if (TENANT_SCOPE_RE.test(text)) return true;
    for (const helper of helpers) {
      const helperRe = new RegExp(`\\b${helper}\\s*\\(`);
      if (helperRe.test(text)) return true;
    }
  }
  return false;
}

function nodeLine(source: ts.SourceFile, node: ts.Node): number {
  return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
}

function scanDrizzleSource(
  parsed: ParsedSource,
  compiler: Compiler,
  sensitiveTables: Map<string, string[]>,
  sqlToSensitiveVar: Map<string, string>,
  tenantTables: Set<string>,
  findings: DbCheckFinding[],
): void {
  const helpers = collectTenantHelpers(parsed, compiler);

  const checkRawSqlLiteral = (literal: string, node: ts.Node): void => {
    SQL_SELECT_STAR_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = SQL_SELECT_STAR_RE.exec(literal)) !== null) {
      const tbl = match[1] ? bareTableName(match[1]) : '';
      if (!tbl) continue;
      if (sqlToSensitiveVar.has(tbl) || COMMON_SENSITIVE_SQL_TABLES.has(tbl)) {
        findings.push({
          code: 'SENSITIVE_SELECT_STAR',
          severity: 'P2',
          file: parsed.rel,
          line: nodeLine(parsed.source, node),
          detail: `Raw SELECT * targets sensitive table '${tbl}' and may leak credentials or tokens.`,
          fix: 'Project only the explicit non-sensitive columns needed by the caller.',
        });
      }
    }
  };

  const visit = (node: ts.Node): void => {
    if (compiler.isStringLiteral(node) || compiler.isNoSubstitutionTemplateLiteral(node)) {
      checkRawSqlLiteral(node.text, node);
    } else if (compiler.isTemplateExpression(node)) {
      const combined = node.head.text + node.templateSpans.map(s => ' ' + s.literal.text).join('');
      checkRawSqlLiteral(combined, node);
    } else if (compiler.isCallExpression(node) && isOuterChainCall(node, compiler)) {
      const steps = flattenCallChain(node, compiler);
      if (steps.length > 0) {
        const selectStep = steps.find(s => s.name === 'select');
        const fromStep = steps.find(s => s.name === 'from');
        const updateStep = steps.find(s => s.name === 'update');
        const deleteStep = steps.find(s => s.name === 'delete');
        const insertStep = steps.find(s => s.name === 'insert');
        const returningStep = steps.find(s => s.name === 'returning');
        const whereSteps = steps.filter(s => s.name === 'where');

        const fromTable = fromStep?.args[0] ? extractTableIdent(fromStep.args[0], compiler) : null;
        const mutTable = updateStep?.args[0]
          ? extractTableIdent(updateStep.args[0], compiler)
          : deleteStep?.args[0]
            ? extractTableIdent(deleteStep.args[0], compiler)
            : insertStep?.args[0]
              ? extractTableIdent(insertStep.args[0], compiler)
              : null;

        if (selectStep && selectStep.args.length === 0 && fromTable) {
          const cols = sensitiveTables.get(fromTable);
          if (cols) {
            findings.push({
              code: 'SENSITIVE_SELECT_STAR',
              severity: 'P2',
              file: parsed.rel,
              line: nodeLine(parsed.source, selectStep.callNode),
              detail: `Unprojected .select() on '${fromTable}' returns sensitive column(s): ${cols.join(', ')}.`,
              fix: `Pass an explicit column map to .select({ ... }) omitting ${cols.join(', ')}.`,
            });
          }
        }

        if (returningStep && returningStep.args.length === 0 && mutTable) {
          const cols = sensitiveTables.get(mutTable);
          if (cols) {
            findings.push({
              code: 'SENSITIVE_SELECT_STAR',
              severity: 'P2',
              file: parsed.rel,
              line: nodeLine(parsed.source, returningStep.callNode),
              detail: `Unprojected .returning() on '${mutTable}' returns sensitive column(s): ${cols.join(', ')}.`,
              fix: `Pass an explicit column map to .returning({ ... }) omitting ${cols.join(', ')}.`,
            });
          }
        }

        const scopedTarget = selectStep && fromTable
          ? { op: 'select', table: fromTable, node: fromStep?.callNode ?? selectStep.callNode }
          : updateStep && mutTable
            ? { op: 'update', table: mutTable, node: updateStep.callNode }
            : deleteStep && mutTable
              ? { op: 'delete', table: mutTable, node: deleteStep.callNode }
              : null;

        if (scopedTarget && tenantTables.has(scopedTarget.table)) {
          const hasScope = whereSteps.some(w => whereHasTenantScope(w.args, parsed.source, helpers));
          if (!hasScope) {
            findings.push({
              code: 'TENANT_QUERY_UNSCOPED',
              severity: 'P2',
              file: parsed.rel,
              line: nodeLine(parsed.source, scopedTarget.node),
              detail: `.${scopedTarget.op}() on tenant-scoped table '${scopedTarget.table}' has no tenant/owner predicate in .where(...).`,
              fix: `Scope .where(...) by the authenticated actor's tenant/owner column (e.g. eq(${scopedTarget.table}.tenantId, actor.tenantId)).`,
            });
          }
        }
      }
    }
    compiler.forEachChild(node, visit);
  };
  visit(parsed.source);
}

export function runDbCheck(
  root: string,
  compiler: Compiler,
  options: { paths?: string[] } = {},
): DbCheckReport {
  const canonicalRoot = fs.realpathSync.native(path.resolve(root));
  const sqlFiles = collectSqlFiles(canonicalRoot, options.paths);
  const tsInventory = collect(canonicalRoot, {
    excludeTests: true,
    ...(options.paths?.length ? { paths: options.paths } : {}),
  });

  const findings: DbCheckFinding[] = [];
  for (const sqlFile of sqlFiles) {
    const rel = relative(canonicalRoot, sqlFile);
    const content = fs.readFileSync(sqlFile, 'utf8');
    scanSqlFile(rel, content, findings);
  }

  const parsedSources: ParsedSource[] = [];
  for (const file of tsInventory.files) {
    const text = fs.readFileSync(file, 'utf8');
    const kind = file.endsWith('.tsx') ? compiler.ScriptKind.TSX : compiler.ScriptKind.TS;
    const source = compiler.createSourceFile(file, text, compiler.ScriptTarget.Latest, true, kind);
    parsedSources.push({ file, rel: relative(canonicalRoot, file), text, source });
  }

  const { sensitiveTables, sqlToSensitiveVar, tenantTables } = indexDrizzleTables(parsedSources, compiler);
  for (const parsed of parsedSources) {
    scanDrizzleSource(parsed, compiler, sensitiveTables, sqlToSensitiveVar, tenantTables, findings);
  }

  findings.sort((a, b) =>
    a.severity.localeCompare(b.severity)
    || a.file.localeCompare(b.file)
    || a.line - b.line
    || a.code.localeCompare(b.code),
  );

  const sensitiveRecord: Record<string, string[]> = {};
  for (const [name, cols] of [...sensitiveTables.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    sensitiveRecord[name] = cols;
  }

  const p2Count = findings.filter(f => f.severity === 'P2').length;
  const p3Count = findings.filter(f => f.severity === 'P3').length;

  return {
    root: canonicalRoot,
    sqlFilesInspected: sqlFiles.length,
    tsFilesInspected: parsedSources.length,
    sensitiveTables: sensitiveRecord,
    tenantTables: [...tenantTables].sort(),
    findings,
    p2Count,
    p3Count,
  };
}

export function formatDbCheckAgent(report: DbCheckReport): string {
  const lines = [
    `ts-rails-audit db-check ${report.root}: ${report.sqlFilesInspected} sql, ${report.tsFilesInspected} ts, P2=${report.p2Count} P3=${report.p3Count}`,
  ];
  if (report.findings.length === 0) {
    lines.push('OK    no static migration or Drizzle data-safety leads');
    return lines.join('\n');
  }
  for (const f of report.findings) {
    lines.push(`${f.severity}  ${f.code.padEnd(22)} ${f.file}:${f.line} -> ${f.fix}`);
  }
  return lines.join('\n');
}

export function formatDbCheckText(report: DbCheckReport): string {
  const lines = [
    `DB Safety Check: ${report.root}`,
    `SQL files: ${report.sqlFilesInspected} | TS files: ${report.tsFilesInspected} | P2: ${report.p2Count} | P3: ${report.p3Count}`,
    `Sensitive tables: ${Object.keys(report.sensitiveTables).join(', ') || 'none'}`,
    `Tenant-scoped tables: ${report.tenantTables.join(', ') || 'none'}`,
  ];
  for (const f of report.findings) {
    lines.push('', `[${f.severity}] ${f.code} (${f.file}:${f.line})`, `  ${f.detail}`, `  fix: ${f.fix}`);
  }
  return lines.join('\n');
}

export function formatDbCheckPr(report: DbCheckReport): string {
  const lines = [
    `### DB Safety Check — P2: ${report.p2Count}, P3: ${report.p3Count}`,
    '',
    `Scanned \`${report.sqlFilesInspected}\` SQL file(s) and \`${report.tsFilesInspected}\` TS file(s).`,
  ];
  if (report.findings.length > 0) {
    lines.push('', '| Severity | Rule | Location | Detail | Fix |', '| --- | --- | --- | --- | --- |');
    for (const f of report.findings) {
      lines.push(`| ${f.severity} | \`${f.code}\` | \`${f.file}:${f.line}\` | ${f.detail} | ${f.fix} |`);
    }
  }
  return lines.join('\n');
}
