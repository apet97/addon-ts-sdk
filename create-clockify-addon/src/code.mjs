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
