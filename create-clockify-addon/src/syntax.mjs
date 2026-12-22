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
