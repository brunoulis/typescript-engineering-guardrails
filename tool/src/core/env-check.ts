import fs from 'node:fs';
import path from 'node:path';
import type ts from 'typescript';
import type { Compiler } from '../types/report.js';
import { collect, relative } from './project-discovery.js';

export type EnvCheckCode =
  | 'UNSAFE_SECRET_FALLBACK'
  | 'HARDCODED_SECRET_LITERAL'
  | 'UNDOCUMENTED_ENV'
  | 'SCATTERED_ENV_READ'
  | 'UNBOUNDED_ENV_DUMP';

export interface EnvFinding {
  code: EnvCheckCode;
  severity: 'P2' | 'P3';
  file: string;
  line: number;
  variable?: string;
  detail: string;
  fix: string;
}

export interface EnvCheckReport {
  root: string;
  filesInspected: number;
  exampleFile: string | null;
  documentedVars: string[];
  usedVars: string[];
  undocumentedVars: string[];
  nonConfigReadFiles: string[];
  suggestedDenoAllowEnv: string | null;
  findings: EnvFinding[];
  p2Count: number;
  p3Count: number;
}

const EXAMPLE_CANDIDATES = ['.env.example', '.env.sample', '.env.template'] as const;
const AMBIENT_OS_VARS = new Set([
  'NODE_ENV', 'CI', 'HOME', 'PATH', 'PWD', 'TMPDIR', 'TEMP', 'TMP', 'TZ', 'DEBUG',
  'NO_COLOR', 'FORCE_COLOR', 'DENO_DIR', 'DENO_ENV', 'BUN_ENV', 'TERM', 'SHELL', 'USER', 'LANG', 'LC_ALL',
]);
const SENSITIVE_VAR_RE = /SECRET|TOKEN|PASSWORD|PASSWD|API_?KEY|PRIVATE_?KEY|CREDENTIAL|AUTH_?KEY|SIGNING_?KEY|ENCRYPTION_?KEY|DATABASE_?URL|DB_?URL|DSN|CONNECTION_?STRING/i;
const CONFIG_FILE_RE = /(?:^|\/)(?:env|config|settings|constants|runtime-config|bootstrap|main|index)\.[cm]?tsx?$/i;
const CONFIG_DIR_RE = /(?:^|\/)config\//i;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1', '0.0.0.0', 'postgres', 'db', 'redis', 'host', 'example.com', 'example.org']);

const SECRET_LITERAL_PATTERNS: { re: RegExp; category: string }[] = [
  { re: /\bsk_live_[A-Za-z0-9]{16,}\b/, category: 'Stripe live key literal' },
  { re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/, category: 'GitHub token literal' },
  { re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/, category: 'GitHub fine-grained token literal' },
  { re: /\bAKIA[0-9A-Z]{16}\b/, category: 'AWS access key literal' },
  { re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/, category: 'private key PEM literal' },
];
const DSN_CREDENTIAL_RE = /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|rediss?):\/\/[^:\s'"`]+:[^@\s'"`]+@([^\/\s:'"`?]+)/i;

function isConfigFile(rel: string): boolean {
  return CONFIG_FILE_RE.test(rel) || CONFIG_DIR_RE.test(rel);
}

function isLocalOrExampleHost(host: string): boolean {
  const lower = host.toLowerCase();
  if (LOCAL_HOSTS.has(lower)) return true;
  return lower.endsWith('.example') || lower.endsWith('.local') || lower.endsWith('.test') || lower.endsWith('.invalid');
}

function readExampleEnvFile(canonicalRoot: string): { exampleFile: string | null; documentedVars: string[] } {
  // Never read .env / .env.local / .env.production — only template files.
  for (const name of EXAMPLE_CANDIDATES) {
    const file = path.join(canonicalRoot, name);
    if (!fs.existsSync(file)) continue;
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink() || !stat.isFile()) continue;
    const vars = new Set<string>();
    const content = fs.readFileSync(file, 'utf8');
    for (const line of content.split(/\r?\n/)) {
      const match = /^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=/.exec(line);
      if (match && match[1]) vars.add(match[1]);
    }
    return { exampleFile: name, documentedVars: [...vars].sort() };
  }
  return { exampleFile: null, documentedVars: [] };
}

function nodeLine(source: ts.SourceFile, node: ts.Node): number {
  return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
}

function unwrapParens(node: ts.Expression, compiler: Compiler): ts.Expression {
  let current = node;
  while (compiler.isParenthesizedExpression(current)) current = current.expression;
  return current;
}

function isNonEmptyStringLiteral(node: ts.Expression, compiler: Compiler): boolean {
  const expr = unwrapParens(node, compiler);
  if (compiler.isStringLiteral(expr) || compiler.isNoSubstitutionTemplateLiteral(expr)) {
    return expr.text.length > 0;
  }
  return false;
}

function hasUnsafeFallback(node: ts.Node, compiler: Compiler): boolean {
  let current: ts.Node = node;
  while (current.parent && compiler.isParenthesizedExpression(current.parent)) {
    current = current.parent;
  }
  const parent = current.parent;
  if (!parent || !compiler.isBinaryExpression(parent) || parent.left !== current) return false;
  const op = parent.operatorToken.kind;
  if (op !== compiler.SyntaxKind.QuestionQuestionToken && op !== compiler.SyntaxKind.BarBarToken) return false;
  return isNonEmptyStringLiteral(parent.right, compiler);
}

interface EnvReadMatch {
  variable: string;
  isRawRuntime: boolean;
}

function matchEnvRead(node: ts.Node, compiler: Compiler): EnvReadMatch | null {
  if (compiler.isCallExpression(node) && compiler.isPropertyAccessExpression(node.expression)) {
    const obj = node.expression.expression;
    const method = node.expression.name.text;
    if (
      (method === 'get' || method === 'has')
      && compiler.isPropertyAccessExpression(obj)
      && compiler.isIdentifier(obj.expression)
      && obj.expression.text === 'Deno'
      && obj.name.text === 'env'
      && node.arguments[0]
      && compiler.isStringLiteral(node.arguments[0])
    ) {
      return { variable: node.arguments[0].text, isRawRuntime: true };
    }
    return null;
  }

  if (compiler.isPropertyAccessExpression(node) && compiler.isPropertyAccessExpression(node.expression)) {
    const rootIdent = node.expression.expression;
    if (compiler.isIdentifier(rootIdent) && node.expression.name.text === 'env') {
      if (rootIdent.text === 'process' || rootIdent.text === 'Bun') {
        return { variable: node.name.text, isRawRuntime: true };
      }
      if (rootIdent.text === 'c' || rootIdent.text === 'ctx' || rootIdent.text === 'context') {
        return { variable: node.name.text, isRawRuntime: false };
      }
    }
  }

  if (
    compiler.isElementAccessExpression(node)
    && compiler.isPropertyAccessExpression(node.expression)
    && compiler.isIdentifier(node.expression.expression)
    && node.expression.name.text === 'env'
    && node.argumentExpression
    && compiler.isStringLiteral(node.argumentExpression)
  ) {
    const rootName = node.expression.expression.text;
    if (rootName === 'process' || rootName === 'Bun') {
      return { variable: node.argumentExpression.text, isRawRuntime: true };
    }
    if (rootName === 'c' || rootName === 'ctx' || rootName === 'context') {
      return { variable: node.argumentExpression.text, isRawRuntime: false };
    }
  }

  return null;
}

function isProcessOrBunEnv(node: ts.Expression, compiler: Compiler): boolean {
  const expr = unwrapParens(node, compiler);
  return compiler.isPropertyAccessExpression(expr)
    && compiler.isIdentifier(expr.expression)
    && (expr.expression.text === 'process' || expr.expression.text === 'Bun')
    && expr.name.text === 'env';
}

function checkSecretLiteral(text: string, rel: string, line: number, findings: EnvFinding[]): void {
  // Never include the literal secret value in finding details.
  for (const pat of SECRET_LITERAL_PATTERNS) {
    if (pat.re.test(text)) {
      findings.push({
        code: 'HARDCODED_SECRET_LITERAL',
        severity: 'P2',
        file: rel,
        line,
        detail: `Detected hardcoded ${pat.category} in non-test source.`,
        fix: 'Remove the literal secret, rotate it if real, and load it from validated runtime env.',
      });
    }
  }
  const dsnMatch = DSN_CREDENTIAL_RE.exec(text);
  if (dsnMatch && dsnMatch[1] && !isLocalOrExampleHost(dsnMatch[1])) {
    findings.push({
      code: 'HARDCODED_SECRET_LITERAL',
      severity: 'P2',
      file: rel,
      line,
      detail: 'Detected hardcoded non-local database DSN with embedded credentials.',
      fix: 'Move the connection string to a validated environment variable and rotate exposed credentials.',
    });
  }
}

export function runEnvCheck(
  root: string,
  compiler: Compiler,
  options: { paths?: string[] } = {},
): EnvCheckReport {
  const canonicalRoot = fs.realpathSync.native(path.resolve(root));
  const { exampleFile, documentedVars } = readExampleEnvFile(canonicalRoot);
  const documentedSet = new Set(documentedVars);
  const inventory = collect(canonicalRoot, {
    excludeTests: true,
    ...(options.paths?.length ? { paths: options.paths } : {}),
  });

  const findings: EnvFinding[] = [];
  const usedFirstSeen = new Map<string, { file: string; line: number }>();
  const nonConfigReadFiles = new Set<string>();

  for (const file of inventory.files) {
    const rel = relative(canonicalRoot, file);
    const text = fs.readFileSync(file, 'utf8');
    const kind = file.endsWith('.tsx') ? compiler.ScriptKind.TSX : compiler.ScriptKind.TS;
    const source = compiler.createSourceFile(file, text, compiler.ScriptTarget.Latest, true, kind);

    const visit = (node: ts.Node): void => {
      if (compiler.isStringLiteral(node) || compiler.isNoSubstitutionTemplateLiteral(node)) {
        checkSecretLiteral(node.text, rel, nodeLine(source, node), findings);
      } else if (compiler.isTemplateExpression(node)) {
        checkSecretLiteral(node.head.text, rel, nodeLine(source, node), findings);
        for (const span of node.templateSpans) {
          checkSecretLiteral(span.literal.text, rel, nodeLine(source, span.literal), findings);
        }
      } else if (
        compiler.isCallExpression(node)
        && compiler.isPropertyAccessExpression(node.expression)
        && node.expression.name.text === 'toObject'
        && compiler.isPropertyAccessExpression(node.expression.expression)
        && compiler.isIdentifier(node.expression.expression.expression)
        && node.expression.expression.expression.text === 'Deno'
        && node.expression.expression.name.text === 'env'
      ) {
        if (!isConfigFile(rel)) nonConfigReadFiles.add(rel);
        findings.push({
          code: 'UNBOUNDED_ENV_DUMP',
          severity: 'P3',
          file: rel,
          line: nodeLine(source, node),
          detail: 'Deno.env.toObject() reads the entire process environment, widening secret exposure and requiring unscoped --allow-env.',
          fix: 'Read only explicit keys with Deno.env.get(...) and scope --allow-env=KEY1,KEY2.',
        });
      } else if (compiler.isSpreadAssignment(node) && isProcessOrBunEnv(node.expression, compiler)) {
        if (!isConfigFile(rel)) nonConfigReadFiles.add(rel);
        findings.push({
          code: 'UNBOUNDED_ENV_DUMP',
          severity: 'P3',
          file: rel,
          line: nodeLine(source, node),
          detail: 'Spreading the entire runtime env object can accidentally copy or log unrelated secrets.',
          fix: 'Pick only the explicit validated environment variables you need.',
        });
      }

      const envRead = matchEnvRead(node, compiler);
      if (envRead) {
        const line = nodeLine(source, node);
        if (!usedFirstSeen.has(envRead.variable)) {
          usedFirstSeen.set(envRead.variable, { file: rel, line });
        }
        if (envRead.isRawRuntime && !isConfigFile(rel)) {
          nonConfigReadFiles.add(rel);
        }
        if (SENSITIVE_VAR_RE.test(envRead.variable) && hasUnsafeFallback(node, compiler)) {
          findings.push({
            code: 'UNSAFE_SECRET_FALLBACK',
            severity: 'P2',
            file: rel,
            line,
            variable: envRead.variable,
            detail: `Sensitive env var '${envRead.variable}' falls back to a hardcoded string literal.`,
            fix: `Fail fast at startup when '${envRead.variable}' is missing instead of defaulting to a literal.`,
          });
        }
      }

      compiler.forEachChild(node, visit);
    };
    visit(source);
  }

  const usedVars = [...usedFirstSeen.keys()].sort();
  const undocumentedVars: string[] = [];
  if (exampleFile !== null) {
    for (const variable of usedVars) {
      if (documentedSet.has(variable) || AMBIENT_OS_VARS.has(variable)) continue;
      undocumentedVars.push(variable);
      const seen = usedFirstSeen.get(variable);
      if (seen) {
        findings.push({
          code: 'UNDOCUMENTED_ENV',
          severity: 'P3',
          file: seen.file,
          line: seen.line,
          variable,
          detail: `Env var '${variable}' is read in source but missing from ${exampleFile}.`,
          fix: `Add ${variable}= with a safe placeholder to ${exampleFile}.`,
        });
      }
    }
  }

  const scatterFiles = [...nonConfigReadFiles].sort();
  if (scatterFiles.length >= 3) {
    const firstFile = scatterFiles[0] ?? '.';
    findings.push({
      code: 'SCATTERED_ENV_READ',
      severity: 'P3',
      file: firstFile,
      line: 1,
      detail: `Raw runtime env reads are scattered across ${scatterFiles.length} non-config files: ${scatterFiles.join(', ')}.`,
      fix: 'Centralize and validate environment variables once at startup (e.g. src/config.ts or src/env.ts).',
    });
  }

  findings.sort((a, b) =>
    a.severity.localeCompare(b.severity)
    || a.file.localeCompare(b.file)
    || a.line - b.line
    || a.code.localeCompare(b.code),
  );

  const p2Count = findings.filter(f => f.severity === 'P2').length;
  const p3Count = findings.filter(f => f.severity === 'P3').length;
  const suggestedDenoAllowEnv = usedVars.length > 0 ? `--allow-env=${usedVars.join(',')}` : null;

  return {
    root: canonicalRoot,
    filesInspected: inventory.files.length,
    exampleFile,
    documentedVars,
    usedVars,
    undocumentedVars,
    nonConfigReadFiles: scatterFiles,
    suggestedDenoAllowEnv,
    findings,
    p2Count,
    p3Count,
  };
}

export function formatEnvCheckAgent(report: EnvCheckReport): string {
  const lines = [
    `ts-rails-audit env-check ${report.root}: ${report.filesInspected} file(s), ${report.usedVars.length} var(s), P2=${report.p2Count} P3=${report.p3Count}`,
  ];
  if (report.suggestedDenoAllowEnv) lines.push(`deno: ${report.suggestedDenoAllowEnv}`);
  if (report.findings.length === 0) {
    lines.push('OK    no static env drift or secret hygiene leads');
    return lines.join('\n');
  }
  for (const f of report.findings) {
    lines.push(`${f.severity}  ${f.code.padEnd(25)} ${f.file}:${f.line} -> ${f.fix}`);
  }
  return lines.join('\n');
}

export function formatEnvCheckText(report: EnvCheckReport): string {
  const lines = [
    `Env & Secret Hygiene Check: ${report.root}`,
    `Files: ${report.filesInspected} | Example file: ${report.exampleFile ?? 'none'} | P2: ${report.p2Count} | P3: ${report.p3Count}`,
    `Used vars: ${report.usedVars.join(', ') || 'none'}`,
  ];
  if (report.suggestedDenoAllowEnv) lines.push(`Suggested Deno flag: ${report.suggestedDenoAllowEnv}`);
  if (report.undocumentedVars.length > 0) lines.push(`Undocumented vars: ${report.undocumentedVars.join(', ')}`);
  for (const f of report.findings) {
    lines.push('', `[${f.severity}] ${f.code} (${f.file}:${f.line})`, `  ${f.detail}`, `  fix: ${f.fix}`);
  }
  return lines.join('\n');
}

export function formatEnvCheckPr(report: EnvCheckReport): string {
  const lines = [
    `### Env & Secret Check — P2: ${report.p2Count}, P3: ${report.p3Count}`,
    '',
    `Files: \`${report.filesInspected}\` · Example: \`${report.exampleFile ?? 'none'}\` · Vars: \`${report.usedVars.length}\``,
  ];
  if (report.findings.length > 0) {
    lines.push('', '| Severity | Rule | Location | Detail | Fix |', '| --- | --- | --- | --- | --- |');
    for (const f of report.findings) {
      lines.push(`| ${f.severity} | \`${f.code}\` | \`${f.file}:${f.line}\` | ${f.detail} | ${f.fix} |`);
    }
  }
  return lines.join('\n');
}
