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

/** The text of a name that the source shows, or undefined for a computed one. */
function nameText(ts, name) {
  const node = ts.isComputedPropertyName(name)
    ? bare(ts, name.expression)
    : bare(ts, name);
  return ts.isStringLiteralLike(node) ||
    (node === name && ts.isIdentifier(node))
    ? node.text
    : undefined;
}

/** The member that `a.b` or `a["b"]` names, or undefined for another expression and for a computed name. */
export const memberName = (ts, node) =>
  ts.isPropertyAccessExpression(node)
    ? node.name.text
    : ts.isElementAccessExpression(node) &&
        !ts.isIdentifier(node.argumentExpression)
      ? nameText(ts, node.argumentExpression)
      : undefined;

/** The member that an element of an object pattern takes, or undefined for a computed name. */
export const elementName = (ts, element) =>
  nameText(ts, element.propertyName ?? element.name);

/** The value that an element of an object literal gives to `name`, also in the short form `{ name }`, or undefined. */
export function givenValue(ts, item, name) {
  if (ts.isShorthandPropertyAssignment(item))
    return item.name.text === name ? item.name : undefined;
  return ts.isPropertyAssignment(item) && nameText(ts, item.name) === name
    ? item.initializer
    : undefined;
}
