import fs from 'node:fs';
import path from 'node:path';
import type ts from 'typescript';
import type { Compiler } from '../types/report.js';
import { collect, inside, relative } from './project-discovery.js';

export interface RouteTrace {
  method: string;
  path: string;
  file: string;
  line: number;
  maxHops: number;
  filesTouched: string[];
  chain: string[];
  validated: boolean;
  validationSignals: string[];
  authSignals: string[];
  dbOps: string[];
  hasWhereOrScope: boolean;
  readsBody: boolean;
  flags: string[];
}

export interface TraceResult {
  root: string;
  filesInspected: number;
  maxHopsLimit: number;
  routes: RouteTrace[];
  maxHopsObserved: number;
  pinballCount: number;
}

interface SymbolEntry {
  key: string;
  file: string;
  rel: string;
  name: string;
  label: string;
  body: ts.Node;
  source: ts.SourceFile;
}

interface FileIndex {
  file: string;
  rel: string;
  source: ts.SourceFile;
  imports: Map<string, { targetFile: string; importedName: string }>;
  namespaceImports: Map<string, string>;
  locals: Map<string, SymbolEntry>;
  methods: Map<string, SymbolEntry[]>;
  routerAuth: Map<string, Set<string>>;
}

const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'all']);
const NON_HTTP_RECEIVERS = new Set([
  'c', 'ctx', 'context', 'headers', 'map', 'set', 'cache', 'params', 'searchParams',
  'env', 'db', 'store', 'registry', 'dict', 'record', 'state', 'vars', 'cookies',
  'query', 'url', 'formData', 'req', 'request', 'res', 'response', 'process',
]);
const VALIDATION_CALLEES = new Set([
  'zValidator', 'vValidator', 'validator', 'sValidator', 'safeParse', 'parse',
  'parseAsync', 'safeParseAsync', 'validate',
]);
const AUTH_IDENT_NAMES = new Set([
  'authenticate', 'requireAuth', 'requireRole', 'requireSession', 'getSession',
  'auth', 'authMiddleware', 'verifyToken', 'verifySession', 'authorize',
]);
const AUTH_PROPS = new Set(['tenantId', 'tenant_id', 'ownerId', 'owner_id', 'actorId', 'actor_id']);
const DB_METHOD_OPS = new Map<string, string>([
  ['select', 'select'],
  ['selectDistinct', 'select'],
  ['insert', 'insert'],
  ['update', 'update'],
  ['delete', 'delete'],
  ['transaction', 'transaction'],
  ['prepare', 'sql'],
  ['query', 'sql'],
  ['execute', 'sql'],
  ['exec', 'sql'],
]);
const SQL_KEYWORD_RE = /\b(SELECT|INSERT|UPDATE|DELETE|BEGIN)\b/i;

function resolveFileCandidate(base: string, knownFiles: Set<string>): string | null {
  const candidates: string[] = [base];
  const extMatch = /\.(m|c)?js$/.exec(base);
  if (extMatch) {
    const prefix = extMatch[1] ?? '';
    const stem = base.slice(0, -extMatch[0].length);
    candidates.push(`${stem}.${prefix}ts`, `${stem}.${prefix}tsx`);
  } else {
    candidates.push(
      `${base}.ts`, `${base}.tsx`, `${base}.mts`, `${base}.cts`,
      path.join(base, 'index.ts'), path.join(base, 'index.tsx'),
    );
  }
  for (const cand of candidates) {
    if (knownFiles.has(cand)) return cand;
  }
  return null;
}

function loadDenoImportMap(root: string): Map<string, string> {
  const map = new Map<string, string>();
  const strip = (text: string): string => text.replace(/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g, m => m.startsWith('"') ? m : '');
  const readObj = (file: string): Record<string, unknown> | null => {
    if (!fs.existsSync(file)) return null;
    try {
      const stat = fs.lstatSync(file);
      if (stat.isSymbolicLink() || !inside(root, fs.realpathSync(file))) return null;
      const raw: unknown = JSON.parse(strip(fs.readFileSync(file, 'utf8')));
      return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
    } catch {
      return null;
    }
  };
  const cfg = readObj(path.join(root, 'deno.json')) ?? readObj(path.join(root, 'deno.jsonc'));
  if (!cfg) return map;
  const addEntries = (obj: unknown): void => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      if (typeof v === 'string') map.set(k, v);
    }
  };
  const importMapFile = cfg['importMap'];
  if (typeof importMapFile === 'string') {
    const ext = readObj(path.resolve(root, importMapFile));
    addEntries(ext?.['imports']);
  }
  addEntries(cfg['imports']);
  return map;
}

function resolveImportSpec(
  root: string,
  fromFile: string,
  spec: string,
  knownFiles: Set<string>,
  importMap: Map<string, string>,
): string | null {
  if (spec.startsWith('.')) {
    return resolveFileCandidate(path.resolve(path.dirname(fromFile), spec), knownFiles);
  }
  const exact = importMap.get(spec);
  if (exact && exact.startsWith('.')) {
    return resolveFileCandidate(path.resolve(root, exact), knownFiles);
  }
  let bestPrefix = '';
  let bestTarget = '';
  for (const [key, target] of importMap) {
    if (key.endsWith('/') && spec.startsWith(key) && key.length > bestPrefix.length && target.startsWith('.')) {
      bestPrefix = key;
      bestTarget = target;
    }
  }
  if (bestPrefix) {
    const mapped = bestTarget + spec.slice(bestPrefix.length);
    return resolveFileCandidate(path.resolve(root, mapped), knownFiles);
  }
  return null;
}

function isStringRoute(node: ts.Expression, compiler: Compiler): string | null {
  if (compiler.isStringLiteral(node) || compiler.isNoSubstitutionTemplateLiteral(node)) {
    const text = node.text;
    if (text.startsWith('/') || text === '*') return text;
  }
  return null;
}

function unwrapExpr(node: ts.Expression, compiler: Compiler): ts.Expression {
  let cur = node;
  while (compiler.isParenthesizedExpression(cur)) cur = cur.expression;
  return cur;
}

function getPropName(prop: ts.ObjectLiteralElementLike, compiler: Compiler): string | null {
  if (!compiler.isPropertyAssignment(prop)) return null;
  if (compiler.isIdentifier(prop.name) || compiler.isStringLiteral(prop.name)) return prop.name.text;
  return null;
}

function isFunctionNode(node: ts.Node, compiler: Compiler): node is ts.ArrowFunction | ts.FunctionExpression {
  return compiler.isArrowFunction(node) || compiler.isFunctionExpression(node);
}

function indexFile(root: string, file: string, rel: string, source: ts.SourceFile, knownFiles: Set<string>, importMap: Map<string, string>, compiler: Compiler): FileIndex {
  const imports = new Map<string, { targetFile: string; importedName: string }>();
  const namespaceImports = new Map<string, string>();
  const locals = new Map<string, SymbolEntry>();
  const methods = new Map<string, SymbolEntry[]>();
  const routerAuth = new Map<string, Set<string>>();

  const addLocal = (name: string, body: ts.Node): void => {
    const entry: SymbolEntry = { key: `${file}#${name}`, file, rel, name, label: `${rel}:${name}`, body, source };
    locals.set(name, entry);
  };
  const addMethod = (className: string, methodName: string, body: ts.Node): void => {
    const entry: SymbolEntry = {
      key: `${file}#${className}.${methodName}`,
      file, rel, name: methodName,
      label: `${rel}:${className}.${methodName}`,
      body, source,
    };
    const list = methods.get(methodName) ?? [];
    list.push(entry);
    methods.set(methodName, list);
  };

  for (const stmt of source.statements) {
    if (compiler.isImportDeclaration(stmt) && !stmt.importClause?.isTypeOnly && compiler.isStringLiteral(stmt.moduleSpecifier)) {
      const targetFile = resolveImportSpec(root, file, stmt.moduleSpecifier.text, knownFiles, importMap);
      if (!targetFile || !stmt.importClause) continue;
      if (stmt.importClause.name) {
        imports.set(stmt.importClause.name.text, { targetFile, importedName: 'default' });
      }
      const bindings = stmt.importClause.namedBindings;
      if (bindings) {
        if (compiler.isNamespaceImport(bindings)) {
          namespaceImports.set(bindings.name.text, targetFile);
        } else if (compiler.isNamedImports(bindings)) {
          for (const el of bindings.elements) {
            if (el.isTypeOnly) continue;
            const importedName = el.propertyName ? el.propertyName.text : el.name.text;
            imports.set(el.name.text, { targetFile, importedName });
          }
        }
      }
    } else if (compiler.isFunctionDeclaration(stmt) && stmt.name && stmt.body) {
      addLocal(stmt.name.text, stmt.body);
    } else if (compiler.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (compiler.isIdentifier(decl.name) && decl.initializer && isFunctionNode(decl.initializer, compiler) && decl.initializer.body) {
          addLocal(decl.name.text, decl.initializer.body);
        }
      }
    } else if (compiler.isClassDeclaration(stmt) && stmt.name) {
      const className = stmt.name.text;
      for (const member of stmt.members) {
        if (compiler.isMethodDeclaration(member) && member.body && compiler.isIdentifier(member.name)) {
          addMethod(className, member.name.text, member.body);
        }
      }
    }
  }

  // Record router-level middleware `.use(...)` auth signals.
  const scanUse = (node: ts.Node): void => {
    if (compiler.isCallExpression(node) && compiler.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'use') {
      const receiver = compiler.isIdentifier(node.expression.expression) ? node.expression.expression.text : '*';
      const sigs = new Set<string>();
      for (const arg of node.arguments) {
        scanAuthInNode(arg, compiler, sigs);
      }
      if (sigs.size > 0) {
        const existing = routerAuth.get(receiver) ?? new Set<string>();
        for (const s of sigs) existing.add(s);
        routerAuth.set(receiver, existing);
      }
    }
    compiler.forEachChild(node, scanUse);
  };
  scanUse(source);

  return { file, rel, source, imports, namespaceImports, locals, methods, routerAuth };
}

function scanAuthInNode(node: ts.Node, compiler: Compiler, out: Set<string>): void {
  const visit = (n: ts.Node): void => {
    if (compiler.isIdentifier(n) && (AUTH_IDENT_NAMES.has(n.text) || AUTH_PROPS.has(n.text))) {
      out.add(n.text);
    } else if (compiler.isStringLiteral(n) && ['actor', 'user', 'session', 'tenantId', 'tenant_id'].includes(n.text)) {
      const parent = n.parent;
      if (compiler.isCallExpression(parent) && compiler.isPropertyAccessExpression(parent.expression) && parent.expression.name.text === 'get') {
        out.add(`ctx.get(${n.text})`);
      }
    } else if (compiler.isCallExpression(n) && compiler.isPropertyAccessExpression(n.expression)) {
      const name = n.expression.name.text;
      if (AUTH_IDENT_NAMES.has(name)) out.add(name);
    }
    compiler.forEachChild(n, visit);
  };
  visit(node);
}

function scanDirectSignals(
  node: ts.Node,
  compiler: Compiler,
  validation: Set<string>,
  auth: Set<string>,
  dbOps: Set<string>,
  scopeRef: { where: boolean; readsBody: boolean },
): void {
  const visit = (n: ts.Node): void => {
    if (compiler.isCallExpression(n)) {
      const callee = n.expression;
      if (compiler.isIdentifier(callee)) {
        if (VALIDATION_CALLEES.has(callee.text)) validation.add(callee.text);
        if (callee.text === 'readJson') scopeRef.readsBody = true;
        if (AUTH_IDENT_NAMES.has(callee.text)) auth.add(callee.text);
      } else if (compiler.isPropertyAccessExpression(callee)) {
        const prop = callee.name.text;
        if (VALIDATION_CALLEES.has(prop)) validation.add(prop);
        if (prop === 'where') scopeRef.where = true;
        if (prop === 'json' || prop === 'text' || prop === 'parseBody') {
          const recv = callee.expression.getText();
          if (recv.endsWith('req') || recv.endsWith('request')) scopeRef.readsBody = true;
        }
        const dbOp = DB_METHOD_OPS.get(prop);
        if (dbOp && !isContextGet(callee, compiler)) dbOps.add(dbOp);
        if (AUTH_IDENT_NAMES.has(prop)) auth.add(prop);
      }
    } else if (compiler.isPropertyAccessExpression(n)) {
      const prop = n.name.text;
      if (AUTH_PROPS.has(prop)) {
        auth.add(prop);
        scopeRef.where = true;
      }
      if (prop === 'body' && n.expression.getText().endsWith('req')) scopeRef.readsBody = true;
    } else if (compiler.isIdentifier(n) && AUTH_IDENT_NAMES.has(n.text)) {
      auth.add(n.text);
    } else if (compiler.isStringLiteral(n) || compiler.isNoSubstitutionTemplateLiteral(n)) {
      const text = n.text;
      const kw = SQL_KEYWORD_RE.exec(text);
      if (kw && kw[1] && text.length > 8 && /FROM|INTO|SET|WHERE|TRANSACTION/i.test(text)) {
        dbOps.add(kw[1].toLowerCase());
        if (/\bWHERE\b/i.test(text)) scopeRef.where = true;
      }
      if (['actor', 'user', 'session'].includes(text)) {
        const parent = n.parent;
        if (compiler.isCallExpression(parent) && compiler.isPropertyAccessExpression(parent.expression) && parent.expression.name.text === 'get') {
          auth.add(`ctx.get(${text})`);
        }
      }
    } else if (compiler.isTaggedTemplateExpression(n) && compiler.isIdentifier(n.tag) && n.tag.text === 'sql') {
      dbOps.add('sql');
    } else if (compiler.isTemplateExpression(n)) {
      const text = n.head.text + n.templateSpans.map(s => s.literal.text).join(' ');
      const kw = SQL_KEYWORD_RE.exec(text);
      if (kw && kw[1] && /FROM|INTO|SET|WHERE/i.test(text)) {
        dbOps.add(kw[1].toLowerCase());
        if (/\bWHERE\b/i.test(text)) scopeRef.where = true;
      }
    }
    compiler.forEachChild(n, visit);
  };
  visit(node);
}

function isContextGet(prop: ts.PropertyAccessExpression, compiler: Compiler): boolean {
  if (prop.name.text !== 'get' && prop.name.text !== 'delete') return false;
  if (compiler.isIdentifier(prop.expression)) {
    if (prop.expression.text === 'db' || prop.expression.text === 'tx') return false;
    return NON_HTTP_RECEIVERS.has(prop.expression.text);
  }
  return false;
}

function resolveCallees(node: ts.Node, idx: FileIndex, all: Map<string, FileIndex>, compiler: Compiler): SymbolEntry[] {
  const callees: SymbolEntry[] = [];
  const seen = new Set<string>();
  const push = (entry: SymbolEntry | undefined): void => {
    if (entry && !seen.has(entry.key)) {
      seen.add(entry.key);
      callees.push(entry);
    }
  };
  const visit = (n: ts.Node): void => {
    if (compiler.isCallExpression(n)) {
      const expr = n.expression;
      if (compiler.isIdentifier(expr)) {
        const name = expr.text;
        const local = idx.locals.get(name);
        if (local) push(local);
        else {
          const imp = idx.imports.get(name);
          if (imp) {
            const targetIdx = all.get(imp.targetFile);
            push(targetIdx?.locals.get(imp.importedName));
          }
        }
      } else if (compiler.isPropertyAccessExpression(expr)) {
        const methodName = expr.name.text;
        if (compiler.isIdentifier(expr.expression)) {
          const nsTarget = idx.namespaceImports.get(expr.expression.text);
          if (nsTarget) {
            push(all.get(nsTarget)?.locals.get(methodName));
          } else {
            const localMethods = idx.methods.get(methodName);
            if (localMethods && localMethods.length === 1) push(localMethods[0]);
            else {
              // Look in directly imported files for a uniquely named method.
              const candidates: SymbolEntry[] = [];
              for (const imp of idx.imports.values()) {
                const targetIdx = all.get(imp.targetFile);
                const list = targetIdx?.methods.get(methodName);
                if (list) candidates.push(...list);
              }
              if (candidates.length === 1) push(candidates[0]);
            }
          }
        } else if (expr.expression.kind === compiler.SyntaxKind.ThisKeyword) {
          const localMethods = idx.methods.get(methodName);
          if (localMethods && localMethods.length === 1) push(localMethods[0]);
        }
      }
    }
    compiler.forEachChild(n, visit);
  };
  visit(node);
  return callees;
}

function isRouteCall(
  call: ts.CallExpression,
  compiler: Compiler,
): { method: string; path: string; handlers: ts.Expression[]; receiver: string }[] {
  if (!compiler.isPropertyAccessExpression(call.expression)) return [];
  const prop = call.expression.name.text;
  const recvNode = call.expression.expression;
  const recvName = compiler.isIdentifier(recvNode) ? recvNode.text : '';
  if (NON_HTTP_RECEIVERS.has(recvName)) return [];

  if (HTTP_METHODS.has(prop) && call.arguments.length >= 2) {
    const first = call.arguments[0];
    if (!first) return [];
    const routePath = isStringRoute(first, compiler);
    if (routePath === null) return [];
    return [{ method: prop.toUpperCase(), path: routePath, handlers: call.arguments.slice(1), receiver: recvName }];
  }
  if (prop === 'on' && call.arguments.length >= 3) {
    const methodArg = call.arguments[0];
    const pathArg = call.arguments[1];
    if (!methodArg || !pathArg) return [];
    const routePath = isStringRoute(pathArg, compiler);
    if (routePath === null) return [];
    const methods: string[] = [];
    if (compiler.isStringLiteral(methodArg)) methods.push(methodArg.text.toUpperCase());
    else if (compiler.isArrayLiteralExpression(methodArg)) {
      for (const el of methodArg.elements) {
        if (compiler.isStringLiteral(el)) methods.push(el.text.toUpperCase());
      }
    }
    return methods.map(m => ({ method: m, path: routePath, handlers: call.arguments.slice(2), receiver: recvName }));
  }
  if (prop === 'route' && call.arguments.length === 1) {
    const arg = call.arguments[0];
    if (!arg || !compiler.isObjectLiteralExpression(arg)) return [];
    let method = '', routePath = '';
    const handlers: ts.Expression[] = [];
    for (const p of arg.properties) {
      const name = getPropName(p, compiler);
      if (!name || !compiler.isPropertyAssignment(p)) continue;
      if (name === 'method' && compiler.isStringLiteral(p.initializer)) method = p.initializer.text.toUpperCase();
      if (name === 'url' && compiler.isStringLiteral(p.initializer)) routePath = p.initializer.text;
      if (name === 'handler' || name === 'preHandler') handlers.push(p.initializer);
    }
    if (method && routePath && handlers.length > 0) {
      return [{ method, path: routePath, handlers, receiver: recvName }];
    }
  }
  if (prop === 'serve' && recvName === 'Deno' && call.arguments.length >= 1) {
    const handler = call.arguments[call.arguments.length - 1];
    if (handler && isFunctionNode(unwrapExpr(handler, compiler), compiler)) {
      return [{ method: 'SERVE', path: '*', handlers: [handler], receiver: 'Deno' }];
    }
  }
  return [];
}

export function traceProject(
  root: string,
  compiler: Compiler,
  options: { paths?: string[]; maxHops?: number } = {},
): TraceResult {
  const canonicalRoot = fs.realpathSync.native(path.resolve(root));
  const maxHopsLimit = options.maxHops ?? 2;
  const inventory = collect(canonicalRoot, { excludeTests: true, ...(options.paths?.length ? { paths: options.paths } : {}) });
  const knownFiles = new Set(inventory.files);
  const importMap = loadDenoImportMap(canonicalRoot);
  const indexes = new Map<string, FileIndex>();

  for (const file of inventory.files) {
    const text = fs.readFileSync(file, 'utf8');
    const source = compiler.createSourceFile(file, text, compiler.ScriptTarget.Latest, true, file.endsWith('.tsx') ? compiler.ScriptKind.TSX : compiler.ScriptKind.TS);
    indexes.set(file, indexFile(canonicalRoot, file, relative(canonicalRoot, file), source, knownFiles, importMap, compiler));
  }

  const routes: RouteTrace[] = [];

  for (const idx of indexes.values()) {
    const visit = (node: ts.Node): void => {
      if (compiler.isCallExpression(node)) {
        const discovered = isRouteCall(node, compiler);
        for (const r of discovered) {
          const line = idx.source.getLineAndCharacterOfPosition(node.getStart(idx.source)).line + 1;
          const validation = new Set<string>();
          const auth = new Set<string>();
          const dbOps = new Set<string>();
          const scopeRef = { where: false, readsBody: false };
          const filesTouched = new Set<string>([idx.rel]);

          const inherited = idx.routerAuth.get(r.receiver) ?? idx.routerAuth.get('*');
          if (inherited) for (const s of inherited) auth.add(s);

          const startCallees: SymbolEntry[] = [];
          for (const h of r.handlers) {
            const unwrapped = unwrapExpr(h, compiler);
            scanDirectSignals(unwrapped, compiler, validation, auth, dbOps, scopeRef);
            for (const c of resolveCallees(unwrapped, idx, indexes, compiler)) startCallees.push(c);
          }

          let maxHops = 0;
          let bestChain: string[] = [idx.rel];

          const dfs = (entry: SymbolEntry, depth: number, chain: string[], visited: Set<string>): void => {
            if (depth > 8 || visited.has(entry.key)) return;
            const nextVisited = new Set(visited);
            nextVisited.add(entry.key);
            const nextChain = [...chain, entry.label];
            filesTouched.add(entry.rel);
            if (depth > maxHops) {
              maxHops = depth;
              bestChain = nextChain;
            }
            const targetIdx = indexes.get(entry.file);
            if (!targetIdx) return;
            scanDirectSignals(entry.body, compiler, validation, auth, dbOps, scopeRef);
            for (const next of resolveCallees(entry.body, targetIdx, indexes, compiler)) {
              dfs(next, depth + 1, nextChain, nextVisited);
            }
          };

          for (const c of startCallees) {
            dfs(c, 1, [idx.rel], new Set<string>());
          }

          const flags: string[] = [];
          const touched = [...filesTouched].sort();
          if (maxHops > maxHopsLimit || touched.length >= 4) flags.push('PINBALL_INDIRECTION');
          if (['POST', 'PUT', 'PATCH'].includes(r.method) && scopeRef.readsBody && validation.size === 0) {
            flags.push('UNVALIDATED_WRITE');
          }
          if (auth.size === 0) flags.push('NO_AUTH_SIGNAL');
          if ((dbOps.has('update') || dbOps.has('delete')) && !scopeRef.where) {
            flags.push('MUTATION_NO_SCOPE');
          }

          routes.push({
            method: r.method,
            path: r.path,
            file: idx.rel,
            line,
            maxHops,
            filesTouched: touched,
            chain: bestChain,
            validated: validation.size > 0,
            validationSignals: [...validation].sort(),
            authSignals: [...auth].sort(),
            dbOps: [...dbOps].sort(),
            hasWhereOrScope: scopeRef.where,
            readsBody: scopeRef.readsBody,
            flags,
          });
        }
      }
      compiler.forEachChild(node, visit);
    };
    visit(idx.source);
  }

  routes.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.method.localeCompare(b.method));
  const maxHopsObserved = routes.reduce((m, r) => Math.max(m, r.maxHops), 0);
  const pinballCount = routes.filter(r => r.flags.includes('PINBALL_INDIRECTION')).length;
  return { root: canonicalRoot, filesInspected: indexes.size, maxHopsLimit, routes, maxHopsObserved, pinballCount };
}

export function formatTraceAgent(result: TraceResult, limit = 20): string {
  const lines = [
    `ts-rails-audit trace ${result.root}: ${result.routes.length} endpoint(s) in ${result.filesInspected} file(s), max_hops=${result.maxHopsObserved}, ${result.pinballCount} pinball (>${result.maxHopsLimit} hops)`,
  ];
  for (const r of result.routes.slice(0, limit)) {
    const db = r.dbOps.length > 0 ? r.dbOps.join(',') : 'none';
    const flagStr = r.flags.length > 0 ? ` [${r.flags.join(',')}]` : '';
    const chainStr = r.chain.length > 1 ? ` chain: ${r.chain.join(' -> ')}` : '';
    lines.push(`${r.method.padEnd(6)} ${r.path} ${r.file}:${r.line} hops=${r.maxHops} files=${r.filesTouched.length} val=${r.validated ? 'yes' : 'no'} auth=${r.authSignals.length > 0 ? 'yes' : 'no'} db=${db}${flagStr}${chainStr}`);
  }
  if (result.routes.length > limit) lines.push(`... +${result.routes.length - limit} more endpoint(s) (pass --limit ${result.routes.length})`);
  return lines.join('\n');
}

export function formatTraceText(result: TraceResult): string {
  const lines = [
    `Endpoint Trace: ${result.routes.length} route(s), ${result.filesInspected} source file(s), max hops=${result.maxHopsObserved} (limit ${result.maxHopsLimit}), pinball=${result.pinballCount}`,
  ];
  for (const r of result.routes) {
    lines.push('');
    lines.push(`${r.method} ${r.path} (${r.file}:${r.line})`);
    lines.push(`  hops: ${r.maxHops} | files: ${r.filesTouched.join(', ')}`);
    lines.push(`  validation: ${r.validated ? r.validationSignals.join(', ') : 'none detected'}`);
    lines.push(`  auth/tenant: ${r.authSignals.length > 0 ? r.authSignals.join(', ') : 'none detected'}`);
    lines.push(`  db: ${r.dbOps.length > 0 ? r.dbOps.join(', ') : 'none detected'}${r.hasWhereOrScope ? ' (scoped)' : ''}`);
    if (r.chain.length > 1) lines.push(`  chain: ${r.chain.join(' -> ')}`);
    if (r.flags.length > 0) lines.push(`  flags: ${r.flags.join(', ')}`);
  }
  return lines.join('\n');
}

export function formatTracePr(result: TraceResult, limit = 20): string {
  const lines = [
    `### Endpoint Trace — ${result.routes.length} route(s), ${result.pinballCount} pinball (>${result.maxHopsLimit} hops)`,
    '',
    '| Method | Path | Location | Hops | Files | Val | Auth | DB | Flags |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const r of result.routes.slice(0, limit)) {
    const db = r.dbOps.length > 0 ? r.dbOps.join(',') : '-';
    const flags = r.flags.length > 0 ? r.flags.join(', ') : '-';
    lines.push(`| \`${r.method}\` | \`${r.path}\` | \`${r.file}:${r.line}\` | ${r.maxHops} | ${r.filesTouched.length} | ${r.validated ? 'yes' : 'no'} | ${r.authSignals.length > 0 ? 'yes' : 'no'} | ${db} | ${flags} |`);
  }
  if (result.routes.length > limit) lines.push('', `*(+${result.routes.length - limit} more endpoint(s))*`);
  return lines.join('\n');
}
