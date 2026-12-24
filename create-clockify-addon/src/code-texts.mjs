import { wraps } from "./syntax.mjs";

/** A text with more possible values than this counts as unknown. */
const maxTexts = 100;
/** Stands for a part of a text that the code does not show. */
export const unknown = "\0";

/**
 * Reads the texts of a project's code. `bare` gives the expression inside parentheses, casts and `await`,
 * `declarationOf` what a name of the project stands for, `textsOf` the texts that an expression can have, with
 * `unknown` for each part that the code does not show, and `listOf` the elements of a list that the code writes out.
 */
export function textReader({ ts, checker, own }) {
  function bare(node) {
    while (node && (wraps(ts, node) || ts.isAwaitExpression(node)))
      node = node.expression;
    return node;
  }
  const declarationOf = (node) => {
    let symbol = ts.isShorthandPropertyAssignment(node.parent)
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias)
      symbol = checker.getAliasedSymbol(symbol);
    const found = symbol?.valueDeclaration;
    return found && own(found) ? found : undefined;
  };
  /** The assignments to variables in a file: what gets a value, and the value. */
  const assignments = new Map();
  function assignedTo(declaration) {
    const file = declaration.getSourceFile();
    if (!assignments.has(file)) {
      const found = [];
      const collect = (node) => {
        if (
          ts.isBinaryExpression(node) &&
          ts.isIdentifier(node.left) &&
          node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
          node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
        )
          found.push([declarationOf(node.left), node.right]);
        ts.forEachChild(node, collect);
      };
      collect(file);
      assignments.set(file, found);
    }
    return assignments
      .get(file)
      .flatMap(([target, value]) => (target === declaration ? [value] : []));
  }
  function textsOf(node, seen = new Set()) {
    node = bare(node);
    if (!node || seen.has(node)) return [unknown];
    seen = new Set(seen).add(node);
    const join = (parts) =>
      parts.reduce(
        (all, next) =>
          all.length * next.length > maxTexts
            ? [unknown]
            : all.flatMap((start) => next.map((end) => start + end)),
        [""],
      );
    if (ts.isStringLiteralLike(node)) return [node.text];
    if (ts.isTemplateExpression(node))
      return join([
        [node.head.text],
        ...node.templateSpans.flatMap(({ expression, literal }) => [
          textsOf(expression, seen),
          [literal.text],
        ]),
      ]);
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.PlusToken
    )
      return join([textsOf(node.left, seen), textsOf(node.right, seen)]);
    if (ts.isConditionalExpression(node))
      return [node.whenTrue, node.whenFalse].flatMap((item) =>
        textsOf(item, seen),
      );
    const type = checker.getTypeAtLocation(node);
    const literals = type.isUnion() ? type.types : [type];
    if (literals.every((item) => item.isStringLiteral()))
      return literals.map(({ value }) => value);
    const declaration = ts.isIdentifier(node) && declarationOf(node);
    if (declaration && ts.isVariableDeclaration(declaration)) {
      const later = assignedTo(declaration);
      if (!later.length) return textsOf(declaration.initializer, seen);
      // The code builds the text in steps, and not each step always runs. One text with all the parts stands for it.
      if (seen.has(declaration)) return [""];
      seen.add(declaration);
      return join(
        [declaration.initializer ?? [], ...later]
          .flat()
          .map((part) => textsOf(part, seen)),
      );
    }
    // `["a", "b"].map((id) => …)`: the parameter has each value of the list.
    if (
      declaration &&
      ts.isParameter(declaration) &&
      declaration.parent.parameters[0] === declaration
    ) {
      const call = declaration.parent.parent;
      const list =
        ts.isCallExpression(call) &&
        call.arguments[0] === declaration.parent &&
        ts.isPropertyAccessExpression(call.expression) &&
        ["map", "flatMap", "forEach"].includes(call.expression.name.text) &&
        listOf(call.expression.expression);
      if (list) return list.flatMap((item) => textsOf(item, seen));
    }
    return [unknown];
  }
  function listOf(node) {
    node = bare(node);
    const declaration = node && ts.isIdentifier(node) && declarationOf(node);
    if (declaration && ts.isVariableDeclaration(declaration))
      return assignedTo(declaration).length
        ? undefined
        : listOf(declaration.initializer);
    return node &&
      ts.isArrayLiteralExpression(node) &&
      !node.elements.some(ts.isSpreadElement)
      ? node.elements
      : undefined;
  }
  return { bare, declarationOf, listOf, textsOf };
}
