import { createRequire } from "node:module";
import { join } from "node:path";

/** The project's own TypeScript, or the one next to the creator. */
export function loadTypeScript(directory) {
  for (const base of [join(directory, "package.json"), import.meta.url]) {
    try {
      return createRequire(base)("typescript");
    } catch (error) {
      if (error.code !== "MODULE_NOT_FOUND") throw error;
    }
  }
}

/** Parentheses, a cast or a non-null assertion around an expression. */
export const wraps = (ts, node) =>
  ts.isParenthesizedExpression(node) ||
  ts.isAsExpression(node) ||
  ts.isTypeAssertionExpression(node) ||
  ts.isNonNullExpression(node) ||
  (ts.isSatisfiesExpression && ts.isSatisfiesExpression(node));

/** Strip parentheses, casts and non-null assertions, so `(ctx.clockify as any).x.y` still resolves. */
export function bare(ts, node) {
  while (wraps(ts, node)) node = node.expression;
  return node;
}

export const parse = (ts, text) =>
  ts.createSourceFile("code.ts", text, ts.ScriptTarget.Latest, true);

/** The tokens of a node, so that two pieces of code are equal when only comments, spaces or trailing commas differ. */
export function tokens(ts, node) {
  const source = node.getSourceFile();
  const found = [];
  (function visit(part) {
    if (ts.isJSDoc(part)) return;
    const children = part.getChildren(source);
    if (children.length) return children.forEach(visit);
    const text = part.getText(source);
    if (/^[)\]}]$/.test(text) && found.at(-1) === ",") found.pop();
    if (text) found.push(text);
  })(node);
  return found.join("\n");
}
