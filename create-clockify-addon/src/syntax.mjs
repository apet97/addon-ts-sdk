/** Whether a node only wraps an expression: parentheses, `as`, `satisfies`, `!` or an old cast. */
export const wraps = (ts, node) =>
  ts.isParenthesizedExpression(node) ||
  ts.isAsExpression(node) ||
  ts.isSatisfiesExpression(node) ||
  ts.isNonNullExpression(node) ||
  ts.isTypeAssertionExpression(node);

/** The expression inside, so `(ctx.clockify as any).x.y` still resolves. */
export function bare(ts, node) {
  while (node && wraps(ts, node)) node = node.expression;
  return node;
}

/** The expressions that a function of the project returns. */
export function returned(ts, fn) {
  if (!fn.body) return [];
  if (!ts.isBlock(fn.body)) return [fn.body];
  const values = [];
  const collect = (node) => {
    if (ts.isReturnStatement(node)) {
      if (node.expression) values.push(node.expression);
    } else if (!ts.isFunctionLike(node)) ts.forEachChild(node, collect);
  };
  collect(fn.body);
  return values;
}
