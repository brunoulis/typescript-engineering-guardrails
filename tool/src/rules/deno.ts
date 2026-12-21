import type * as ts from 'typescript';
import type { Compiler, Emit } from '../types/report.js';
import { memberName, unwrap } from './syntax.js';

const SHELL_BINARIES = new Set([
  'sh', '/bin/sh', 'bash', '/bin/bash', 'zsh', '/bin/zsh', 'cmd', 'cmd.exe', 'powershell', 'pwsh',
]);
const SHELL_EXEC_FLAGS = new Set(['-c', '/c', '-Command']);
const SECRET_ENV_RE = /(?:SECRET|TOKEN|KEY|PASSWORD|PASSWD|DSN|PRIVATE|CREDENTIAL)/i;

export function isUnpinnedDenoSpecifier(spec: string): boolean {
  const match = /^(npm|jsr):(.+)$/.exec(spec.trim());
  if (!match || !match[2]) return false;
  const rest = match[2];
  // Extract package name (respecting optional @scope/pkg) and check for trailing @<version>.
  const afterScope = rest.startsWith('@') ? rest.indexOf('/') + 1 : 0;
  if (rest.startsWith('@') && afterScope === 0) return false;
  const slashIdx = rest.indexOf('/', afterScope);
  const pkgSegment = slashIdx === -1 ? rest : rest.slice(0, slashIdx);
  const versionAt = pkgSegment.indexOf('@', afterScope);
  return versionAt === -1 || versionAt === pkgSegment.length - 1;
}

function isDenoEnvGet(node: ts.Expression, compiler: Compiler): ts.CallExpression | null {
  const expr = unwrap(node, compiler);
  if (!compiler.isCallExpression(expr) || !compiler.isPropertyAccessExpression(expr.expression)) return null;
  const inner = expr.expression;
  if (inner.name.text !== 'get') return null;
  if (!compiler.isPropertyAccessExpression(inner.expression)) return null;
  if (inner.expression.name.text !== 'env') return null;
  if (!compiler.isIdentifier(inner.expression.expression) || inner.expression.expression.text !== 'Deno') return null;
  return expr;
}

function isDenoObjectCall(call: ts.CallExpression, method: string, compiler: Compiler): boolean {
  if (!compiler.isPropertyAccessExpression(call.expression)) return false;
  return call.expression.name.text === method &&
    compiler.isIdentifier(call.expression.expression) &&
    call.expression.expression.text === 'Deno';
}

function isStaticString(node: ts.Expression, compiler: Compiler): string | null {
  if (compiler.isStringLiteral(node) || compiler.isNoSubstitutionTemplateLiteral(node)) return node.text;
  return null;
}

export function inspectDenoSource(source: ts.SourceFile, compiler: Compiler, emit: Emit): void {
  const at = (node: ts.Node): number => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;

  const visit = (node: ts.Node): void => {
    // 1. DENO_UNPINNED_SPECIFIER on imports, exports, and dynamic import('...').
    if (compiler.isImportDeclaration(node) && compiler.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      if (isUnpinnedDenoSpecifier(spec)) {
        emit('DENO_UNPINNED_SPECIFIER', 'P2', at(node.moduleSpecifier), `Unpinned Deno specifier '${spec}'; pin a version (e.g. '${spec}@^1.0.0') or map it in deno.json`);
      }
    } else if (compiler.isExportDeclaration(node) && node.moduleSpecifier && compiler.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      if (isUnpinnedDenoSpecifier(spec)) {
        emit('DENO_UNPINNED_SPECIFIER', 'P2', at(node.moduleSpecifier), `Unpinned Deno specifier '${spec}'; pin a version or map it in deno.json`);
      }
    } else if (compiler.isCallExpression(node) && node.expression.kind === compiler.SyntaxKind.ImportKeyword) {
      const first = node.arguments[0];
      const spec = first ? isStaticString(first, compiler) : null;
      if (first && spec && isUnpinnedDenoSpecifier(spec)) {
        emit('DENO_UNPINNED_SPECIFIER', 'P2', at(first), `Unpinned dynamic Deno specifier '${spec}'; pin a version or map it in deno.json`);
      }
    }

    // 2. DENO_COMMAND_SHELL on `new Deno.Command(shell, { args: ['-c', dynamicExpr] })`.
    if (compiler.isNewExpression(node) && compiler.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'Command' &&
        compiler.isIdentifier(node.expression.expression) && node.expression.expression.text === 'Deno') {
      const cmdArg = node.arguments?.[0];
      const optsArg = node.arguments?.[1];
      const shell = cmdArg ? isStaticString(cmdArg, compiler) : null;
      if (shell && SHELL_BINARIES.has(shell) && optsArg && compiler.isObjectLiteralExpression(optsArg)) {
        const argsProp = optsArg.properties.find(p => compiler.isPropertyAssignment(p) && memberName(p.name, compiler) === 'args');
        if (argsProp && compiler.isPropertyAssignment(argsProp) && compiler.isArrayLiteralExpression(argsProp.initializer)) {
          const els = argsProp.initializer.elements;
          for (let i = 0; i < els.length - 1; i++) {
            const flagEl = els[i];
            const valEl = els[i + 1];
            const flag = flagEl ? isStaticString(flagEl, compiler) : null;
            if (flag && SHELL_EXEC_FLAGS.has(flag) && valEl && isStaticString(valEl, compiler) === null) {
              emit('DENO_COMMAND_SHELL', 'P2', at(node), `Shell invocation '${shell} ${flag}' with dynamic command text risks command injection; invoke the binary directly with argument array`);
              break;
            }
          }
        }
      }
    }

    // 3. DENO_SERVE_NO_ERROR_OR_SIGNAL on `Deno.serve(...)` without a `signal` option.
    if (compiler.isCallExpression(node) && isDenoObjectCall(node, 'serve', compiler)) {
      const first = node.arguments[0];
      const hasSignal = first !== undefined && compiler.isObjectLiteralExpression(first) &&
        first.properties.some(p => compiler.isPropertyAssignment(p) && memberName(p.name, compiler) === 'signal');
      if (!hasSignal) {
        emit('DENO_SERVE_NO_ERROR_OR_SIGNAL', 'P3', at(node), 'Deno.serve() has no AbortSignal option for graceful shutdown; consider wiring signal and sanitized onError handling');
      }
    }

    // 4. DENO_UNVALIDATED_ENV_ASSERTION on `Deno.env.get(...)!`, `as string`, or secret fallbacks.
    if (compiler.isNonNullExpression(node) && isDenoEnvGet(node.expression, compiler)) {
      emit('DENO_UNVALIDATED_ENV_ASSERTION', 'P2', at(node), 'Non-null assertion on Deno.env.get() bypasses missing-variable handling; validate explicitly at startup');
    } else if ((compiler.isAsExpression(node) || compiler.isTypeAssertionExpression(node)) && isDenoEnvGet(node.expression, compiler)) {
      if (node.type.kind === compiler.SyntaxKind.StringKeyword) {
        emit('DENO_UNVALIDATED_ENV_ASSERTION', 'P2', at(node), 'Type assertion `as string` on Deno.env.get() does not guarantee the variable is set; check and fail fast at startup');
      }
    } else if (compiler.isBinaryExpression(node) &&
        (node.operatorToken.kind === compiler.SyntaxKind.QuestionQuestionToken || node.operatorToken.kind === compiler.SyntaxKind.BarBarToken)) {
      const envCall = isDenoEnvGet(node.left, compiler);
      const varArg = envCall?.arguments[0];
      const varName = varArg ? isStaticString(varArg, compiler) : null;
      const fallback = isStaticString(node.right, compiler);
      if (varName && SECRET_ENV_RE.test(varName) && fallback !== null) {
        emit('DENO_UNVALIDATED_ENV_ASSERTION', 'P2', at(node), `Hardcoded fallback literal for sensitive environment variable '${varName}'; require explicit configuration`);
      }
    }

    // 5. DENO_TEST_SANITIZER_DISABLED on `Deno.test({ sanitizeOps: false | sanitizeResources: false | sanitizeExit: false })`.
    if (compiler.isCallExpression(node) && isDenoObjectCall(node, 'test', compiler)) {
      const first = node.arguments[0];
      if (first && compiler.isObjectLiteralExpression(first)) {
        for (const prop of first.properties) {
          if (!compiler.isPropertyAssignment(prop)) continue;
          const name = memberName(prop.name, compiler);
          if (name && ['sanitizeOps', 'sanitizeResources', 'sanitizeExit'].includes(name) &&
              unwrap(prop.initializer, compiler).kind === compiler.SyntaxKind.FalseKeyword) {
            emit('DENO_TEST_SANITIZER_DISABLED', 'P2', at(prop), `Deno.test disables '${name}', which can hide leaked timers, handles, or background ops`);
          }
        }
      }
    }

    compiler.forEachChild(node, visit);
  };
  visit(source);
}

export function inspectDenoConfigRules(source: ts.SourceFile, compiler: Compiler, emit: Emit): void {
  const statement = source.statements[0];
  const object = statement && compiler.isExpressionStatement(statement) && statement.expression;
  if (!object || !compiler.isObjectLiteralExpression(object)) return;
  const imports = object.properties.find(p => compiler.isPropertyAssignment(p) && memberName(p.name, compiler) === 'imports');
  if (!imports || !compiler.isPropertyAssignment(imports) || !compiler.isObjectLiteralExpression(imports.initializer)) return;
  for (const prop of imports.initializer.properties) {
    if (!compiler.isPropertyAssignment(prop)) continue;
    const target = compiler.isStringLiteral(prop.initializer) ? prop.initializer.text : null;
    if (target && isUnpinnedDenoSpecifier(target)) {
      emit('DENO_UNPINNED_SPECIFIER', 'P2', source.getLineAndCharacterOfPosition(prop.initializer.getStart(source)).line + 1,
        `Unpinned Deno import map specifier '${target}'; pin a version constraint (e.g. '${target}@^1.0.0')`);
    }
  }
}
