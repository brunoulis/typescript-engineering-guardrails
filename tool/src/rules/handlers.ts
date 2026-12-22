import type * as ts from 'typescript';
import type { Compiler, Emit } from '../types/report.js';
import { access, unwrap } from './syntax.js';

type HandlerFunction = ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration;

const RESPONSES = new Set(['json', 'text', 'html', 'body']);
const MAX_JOINED_CHECKS = 4;
// PostgreSQL integrity, transaction, access and resource classes; other five-character codes may be domain codes.
const SQLSTATE = /^(?:08|22|23|25|40|42|53|55|57)[0-9A-Z]{3}$/;

/**
 * Local evidence only: a handler is an inline or declared function of up to two parameters whose first one is used
 * as a Hono context (`c.req`, or `c.json(value)`). Ladders behind other wrappers and other frameworks are not seen.
 */
export function inspectHandlers(source: ts.SourceFile, ts: Compiler, emit: Emit): void {
  const at = (node: ts.Node): number => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;

  function find(node: ts.Node, visit: (node: ts.Node) => boolean | void): void {
    ts.forEachChild(node, child => { if (visit(child) !== false) find(child, visit); });
  }
  function some(node: ts.Node, matches: (node: ts.Node) => boolean): boolean {
    return matches(node) || !!ts.forEachChild(node, child => some(child, matches));
  }
  function isResponse(node: ts.Node, context: string): node is ts.CallExpression {
    if (!ts.isCallExpression(node) || node.arguments.length === 0) return false;
    const method = access(node.expression, ts);
    return !!method && RESPONSES.has(method.name) && ts.isIdentifier(method.object) && method.object.text === context;
  }
  function contextOf(node: ts.Node): string | undefined {
    if (!ts.isArrowFunction(node) && !ts.isFunctionExpression(node) && !ts.isFunctionDeclaration(node)) return undefined;
    const first = node.parameters[0];
    if (!node.body || !first || node.parameters.length > 2 || !ts.isIdentifier(first.name)) return undefined;
    const name = first.name.text;
    const used = some(node.body, child => {
      const property = access(child, ts);
      return isResponse(child, name) || (!!property && property.name === 'req' && ts.isIdentifier(property.object) && property.object.text === name);
    });
    return used ? name : undefined;
  }
  function joinedChecks(expression: ts.Expression): number {
    expression = unwrap(expression, ts);
    return ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.BarBarToken
      ? joinedChecks(expression.left) + joinedChecks(expression.right) : 1;
  }

  /** Input values a condition looks at: `body.name` counts as `name`, and `body` itself then stops counting. */
  function fields(condition: ts.Expression): number {
    const names = new Set<string>(), bases = new Set<string>(), local = new Set<string>();
    function visit(node: ts.Node): void {
      if (ts.isParameter(node) && ts.isIdentifier(node.name)) local.add(node.name.text);
      const property = access(node, ts);
      if (property && ts.isIdentifier(property.object) && property.name !== 'length' && !(ts.isCallExpression(node.parent) && node.parent.expression === node)) {
        bases.add(property.object.text);
        names.add('.' + property.name);
      } else if (ts.isIdentifier(node) && /^[a-z_$]/.test(node.text) && node.text !== 'undefined' &&
          !(ts.isCallExpression(node.parent) && node.parent.expression === node) &&
          !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)) names.add(node.text);
      ts.forEachChild(node, visit);
    }
    visit(condition);
    return [...names].filter(name => !bases.has(name) && !local.has(name)).length;
  }

  const ladders: number[] = [];
  let handlers = 0;

  function inspectHandler(handler: HandlerFunction, context: string): void {
    handlers++;
    const tries: ts.TryStatement[] = [];
    const messages = new Set<string>();
    let instanceChecks = 0, catchBranches = 0;
    const readsMessage = (node: ts.Node): boolean => some(node, child => access(child, ts)?.name === 'message');

    find(handler, node => {
      if (contextOf(node)) return false;
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && readsMessage(node.initializer)) messages.add(node.name.text);
      if (ts.isTryStatement(node)) tries.push(node);
      if (ts.isCatchClause(node)) catchBranches = Math.max(catchBranches, node.block.statements.filter(ts.isIfStatement).length);
      if (ts.isIfStatement(node)) {
        if (some(node.expression, child => ts.isBinaryExpression(child) && child.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword)) instanceChecks++;
        const checks = joinedChecks(node.expression);
        if (checks > MAX_JOINED_CHECKS && fields(node.expression) > 1 && some(node.thenStatement, child => isResponse(child, context))) {
          emit('HANDLER_COMPOUND_GUARD', 'P2', at(node), checks + ' checks on several fields joined with || return the same response, so nobody can tell which one failed');
        }
      }
      if (isResponse(node, context)) {
        const [body, status] = node.arguments;
        const leaks = (child: ts.Node): boolean => access(child, ts)?.name === 'message' ||
          (ts.isIdentifier(child) && messages.has(child.text) && !(ts.isPropertyAssignment(child.parent) && child.parent.name === child));
        if (body && status && ts.isNumericLiteral(status) && Number(status.text) >= 500 && some(body, leaks)) {
          emit('HANDLER_ERROR_LEAK', 'P2', at(node), 'An internal error message is returned to the client in a ' + status.text + ' response; check what it can contain');
        }
      }
      return undefined;
    });
    if (tries[1]) emit('HANDLER_MULTIPLE_TRY', 'P2', at(tries[1]), tries.length + ' try blocks in one handler split its error path');
    if (Math.max(instanceChecks, catchBranches) >= 2) ladders.push(at(handler));
  }

  find(source, node => {
    const context = contextOf(node);
    if (context) inspectHandler(node as HandlerFunction, context);
  });

  if (ladders.length >= 2) {
    emit('HANDLER_ERROR_LADDER', 'P2', ladders[0]!, 'The same kind of error-to-status ladder is repeated in ' + ladders.length + ' handlers (lines ' + ladders.join(', ') + ')');
  }

  // Colocated handlers that query directly own their database errors; layered controllers do not.
  const layered = source.statements.some(statement => ts.isImportDeclaration(statement) && !statement.importClause?.isTypeOnly &&
    ts.isStringLiteral(statement.moduleSpecifier) && /service|repositor/i.test(statement.moduleSpecifier.text));
  if (!handlers || !layered) return;
  find(source, node => {
    if (!ts.isBinaryExpression(node) || ![ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken].includes(node.operatorToken.kind)) return;
    const name = access(node.left, ts)?.name;
    if ((name === 'code' && ts.isStringLiteral(node.right) && SQLSTATE.test(node.right.text)) || (name === 'errorNum' && ts.isNumericLiteral(node.right))) {
      emit('HANDLER_DB_ERROR_CODE', 'P2', at(node), 'Database error code ' + node.right.getText(source) + ' is interpreted in a controller that already has a service or repository');
    }
  });
}
