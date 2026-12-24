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
  const isAssignment = (node) =>
    ts.isBinaryExpression(node) &&
    ts.isIdentifier(node.left) &&
    node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
    node.operatorToken.kind <= ts.SyntaxKind.LastAssignment;
  /** The assignments to variables in a file, each with the declaration of its variable. */
  const assignments = new Map();
  function stepsOf(declaration) {
    const file = declaration.getSourceFile();
    if (!assignments.has(file)) {
      const found = [];
      const collect = (node) => {
        if (isAssignment(node)) found.push([declarationOf(node.left), node]);
        ts.forEachChild(node, collect);
      };
      collect(file);
      assignments.set(file, found);
    }
    return assignments
      .get(file)
      .flatMap(([target, step]) => (target === declaration ? [step] : []));
  }
  const join = (parts) =>
    parts.reduce(
      (all, next) =>
        all.length * next.length > maxTexts
          ? [unknown]
          : all.flatMap((start) => next.map((end) => start + end)),
      [""],
    );
  const leaves = (node) => {
    const last = ts.isBlock(node) ? node.statements.at(-1) : node;
    return Boolean(
      last &&
      (ts.isReturnStatement(last) ||
        ts.isThrowStatement(last) ||
        ts.isContinueStatement(last) ||
        ts.isBreakStatement(last)),
    );
  };
  /**
   * The texts that a variable can have at `use`, after the steps before it: `text += " WHERE …"`. A step in an `if`
   * runs or not, and one in a loop counts as run once.
   */
  function textsAt(use, declaration, steps, seen) {
    const file = declaration.getSourceFile();
    const sameFile = use.getSourceFile() === file;
    let texts = declaration.initializer
      ? textsOf(declaration.initializer, seen)
      : [""];
    const holds = (node, inner) =>
      node && node.pos <= inner.pos && inner.end <= node.end;
    const holdsUse = (node) => sameFile && holds(node, use);
    const run = (node) => {
      if (sameFile && node.pos >= use.pos) return;
      if (!steps.some((step) => holds(node, step))) return;
      if (steps.includes(node) && !holdsUse(node)) {
        const { kind } = node.operatorToken;
        const now = new Map(seen).set(declaration, texts);
        const value = textsOf(node.right, now);
        if (kind === ts.SyntaxKind.EqualsToken) texts = value;
        else if (kind === ts.SyntaxKind.PlusEqualsToken)
          texts = join([texts, value]);
        else texts = [unknown];
      } else if (ts.isIfStatement(node)) {
        const { thenStatement, elseStatement } = node;
        if (holdsUse(thenStatement)) return run(thenStatement);
        if (holdsUse(elseStatement)) return run(elseStatement);
        const before = texts;
        run(thenStatement);
        const then = leaves(thenStatement) ? [] : texts;
        texts = before;
        if (elseStatement) run(elseStatement);
        if (elseStatement && leaves(elseStatement)) texts = [];
        const all = [...new Set([...then, ...texts])];
        // With too many ways, the check goes on without a step that can stay out.
        if (all.length <= maxTexts) texts = all;
      } else ts.forEachChild(node, run);
    };
    run(file);
    return texts;
  }
  /** `seen` holds what led here, and for a variable in the middle of its steps the texts that it has there. */
  function textsOf(node, seen = new Map()) {
    node = bare(node);
    if (!node || seen.has(node)) return [unknown];
    seen = new Map(seen).set(node);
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
      if (seen.has(declaration)) return seen.get(declaration);
      const steps = stepsOf(declaration);
      return steps.length
        ? textsAt(node, declaration, steps, seen)
        : textsOf(declaration.initializer, seen);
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
      return stepsOf(declaration).length
        ? undefined
        : listOf(declaration.initializer);
    return node &&
      ts.isArrayLiteralExpression(node) &&
      !node.elements.some(ts.isSpreadElement)
      ? node.elements
      : undefined;
  }
  return { bare, declarationOf, listOf, stepsOf, textsOf };
}
