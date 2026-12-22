import { bare } from "./syntax.mjs";

/**
 * Follows a value in the code of a project back to where it comes from. `sourcesOf` gives the expressions that a
 * variable or a call of the project stands for, and `callsTo` the calls of a function.
 */
export function valueReader({ ts, checker, sourcesOf, callsTo }) {
  const symbolOf = (node) =>
    ts.isShorthandPropertyAssignment(node.parent)
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node);
  const joins = (node, ...tokens) =>
    ts.isBinaryExpression(node) && tokens.includes(node.operatorToken.kind);
  /** Whether an expression has a second value for a missing first one. */
  const isOr = (node) =>
    joins(node, ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken);
  /** Whether an expression has its value only under a condition: `more && { page }`. */
  const isAnd = (node) => joins(node, ts.SyntaxKind.AmpersandAmpersandToken);
  /**
   * What a function in the arguments of a call gets from that call. `runTimeReport(request, send)` gives `send` the
   * request: both have the same type parameter, and a call has no other value of that type.
   */
  function handedOn(parameter) {
    const { parent: fn } = parameter;
    if (!ts.isCallExpression(fn.parent)) return [];
    const { arguments: given } = fn.parent;
    const { declaration } = checker.getResolvedSignature(fn.parent) ?? {};
    const taken = declaration?.parameters.map(({ type }) => type) ?? [];
    const type = taken[given.indexOf(fn)];
    if (!type || !ts.isFunctionTypeNode(type)) return [];
    const name = type.parameters[fn.parameters.indexOf(parameter)]?.type;
    const text = name?.getText();
    if (!declaration.typeParameters?.some((own) => own.name.text === text))
      return [];
    return given.filter((_, index) => taken[index]?.getText() === text);
  }
  /** The expressions that a name, a branch, a parameter or a call of the project can stand for. */
  function valuesOf(node) {
    if (ts.isAwaitExpression(node)) return valuesOf(bare(ts, node.expression));
    if (ts.isConditionalExpression(node))
      return [node.whenTrue, node.whenFalse];
    if (isOr(node)) return [node.left, node.right];
    if (isAnd(node)) return [node.right];
    const values = sourcesOf(node);
    if (values.length || !ts.isIdentifier(node)) return values;
    const parameter = symbolOf(node)?.valueDeclaration;
    if (!parameter || !ts.isParameter(parameter)) return [];
    const index = parameter.parent.parameters.indexOf(parameter);
    const calls = callsTo(parameter.parent);
    return calls.length
      ? calls.flatMap((call) => call.arguments[index] ?? [])
      : handedOn(parameter);
  }
  /** The call that runs a method, or undefined when the code hands the method on. */
  function callOf(method) {
    let callee = method;
    while (bare(ts, callee.parent) === method) callee = callee.parent;
    const call = callee.parent;
    return ts.isCallExpression(call) && call.expression === callee
      ? call
      : undefined;
  }
  return { symbolOf, isOr, isAnd, valuesOf, callOf };
}
