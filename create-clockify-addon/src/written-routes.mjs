import { bare } from "./syntax.mjs";

/** Stands for a part of a path that the text of a test does not show, such as an ID. */
const unknown = "\0";
/** The helpers of tests/twin.ts and of the emulator that call a route with a signed token, a GET without a method. */
const signedCalls = new Set(["call", "sendFromComponent"]);
/** The helper that calls a route as a stranger, which shows nothing about what the route does. */
const strangerCalls = new Set(["anonymous"]);

const nameOf = (ts, callee) =>
  ts.isPropertyAccessExpression(callee)
    ? callee.name.text
    : ts.isIdentifier(callee)
      ? callee.text
      : undefined;

/** The first value of the closest `const` with the name of `identifier`. */
function constant(ts, identifier) {
  for (let scope = identifier.parent; scope; scope = scope.parent)
    for (const statement of scope.statements ?? [])
      if (
        ts.isVariableStatement(statement) &&
        statement.declarationList.flags & ts.NodeFlags.Const
      )
        for (const { name, initializer } of statement.declarationList
          .declarations)
          if (ts.isIdentifier(name) && name.text === identifier.text)
            return initializer;
}

/** The text that an expression gives, with `unknown` for each part that only a run shows. */
function textOf(ts, expression) {
  const node = bare(ts, expression);
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isTemplateExpression(node))
    return node.templateSpans.reduce(
      (text, span) =>
        text + (textOf(ts, span.expression) ?? unknown) + span.literal.text,
      node.head.text,
    );
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.PlusToken
  ) {
    const [left, right] = [node.left, node.right].map((side) =>
      textOf(ts, side),
    );
    if (left !== undefined || right !== undefined)
      return (left ?? unknown) + (right ?? unknown);
  }
  if (ts.isIdentifier(node)) {
    const value = constant(ts, node);
    // A constant can name itself only by mistake, and then it has no text.
    if (value && !(node.pos >= value.pos && node.end <= value.end))
      return textOf(ts, value);
  }
}

/** The method of the call that gets `node` as its path. Undefined when the code does not show it. */
function methodOf(ts, node) {
  const { parent } = node;
  if (!ts.isCallExpression(parent) || parent.arguments[0] !== node) return;
  if (!signedCalls.has(nameOf(ts, parent.expression))) return;
  const [, options] = parent.arguments;
  if (!options) return "GET";
  if (!ts.isObjectLiteralExpression(options)) return;
  if (options.properties.some((property) => ts.isSpreadAssignment(property)))
    return;
  const method = options.properties.find(
    ({ name }) => name?.getText() === "method",
  );
  if (!method) return "GET";
  return ts.isPropertyAssignment(method)
    ? textOf(ts, method.initializer)
    : undefined;
}

/** The paths that the code under `root` names, each with its method where the code shows it. Comments do not count. */
export function writtenPaths(ts, root) {
  const found = [];
  (function visit(node) {
    if (
      ts.isCallExpression(node) &&
      strangerCalls.has(nameOf(ts, node.expression))
    )
      return;
    const text = textOf(ts, node);
    if (text === undefined) ts.forEachChild(node, visit);
    // The place that uses a constant path counts, not the constant.
    else if (text.includes("/") && !ts.isVariableDeclaration(node.parent))
      found.push({ text, method: methodOf(ts, node) });
  })(root);
  return found;
}

/** Whether a written path is one of `route`, where a parameter stands for one segment of any value. */
export function namesRoute(text, route) {
  const path = text
    .split(/[?#]/)[0]
    // The origin of the add-on may stand before the path.
    .replace(/^(?:\0|https?:\/\/[^/]*)(?=\/)/, "")
    // What follows a whole last segment is a query: "/api/total" + query.
    .replace(/([^/\0])\0$/, "$1");
  const parts = path.split("/");
  const wanted = route.split("/");
  return (
    parts.length === wanted.length &&
    wanted.every((part, index) =>
      part.startsWith(":") ? parts[index] !== "" : parts[index] === part,
    )
  );
}
