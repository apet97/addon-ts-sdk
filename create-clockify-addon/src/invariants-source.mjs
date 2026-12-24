/**
 * What an expression of the invariants file can be, as its source shows it: texts, objects and lists, through
 * constants, templates, helpers of the file and loops. Whatever the source does not show stays unknown, so a
 * check that reads it refuses no correct file.
 */
import { wraps } from "./syntax.mjs";

/** Any text, in a string that the source shows only in part. */
export const any = "\u0000";

const unknown = [undefined];

/**
 * Join the parts of a text, each with the texts that it can hold. Two parts that vary can depend on each other,
 * so a text names one value of one varying part and leaves the others open.
 */
function joined(parts) {
  const varied = parts.flatMap((part, index) =>
    part.length > 1
      ? part.map((value) =>
          parts
            .map((other, i) =>
              i === index ? value : other.length > 1 ? any : (other[0] ?? any),
            )
            .join(""),
        )
      : [],
  );
  return varied.length
    ? varied
    : [parts.map(([value]) => value ?? any).join("")];
}

/** Read the source. `reads` says whether a call only reads its arguments, as a call of the harness does. */
export function sourceReader(ts, checker, source, reads) {
  const calls = [];
  const uses = new Map();
  const symbolOf = (node) =>
    ts.isShorthandPropertyAssignment(node.parent)
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node);
  source.forEachChild(function visit(node) {
    if (ts.isCallExpression(node)) calls.push(node);
    if (ts.isIdentifier(node)) {
      const symbol = symbolOf(node);
      if (symbol) uses.set(symbol, [...(uses.get(symbol) ?? []), node]);
    }
    node.forEachChild(visit);
  });

  const isAccess = (node) =>
    ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);
  const isWrapper = (node) => wraps(ts, node);

  /** Whether a name, or a property of it, is the target of an assignment. */
  function isTarget(node) {
    const { parent } = node;
    if (ts.isBinaryExpression(parent))
      return (
        parent.left === node &&
        parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment
      );
    if (
      ts.isPostfixUnaryExpression(parent) ||
      ts.isPrefixUnaryExpression(parent)
    )
      return [
        ts.SyntaxKind.PlusPlusToken,
        ts.SyntaxKind.MinusMinusToken,
      ].includes(parent.operator);
    if (ts.isForOfStatement(parent) || ts.isForInStatement(parent))
      return parent.initializer === node;
    if (ts.isDeleteExpression(parent)) return true;
    if (
      isWrapper(parent) ||
      (isAccess(parent) && parent.expression === node) ||
      ts.isArrayLiteralExpression(parent) ||
      ts.isObjectLiteralExpression(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isShorthandPropertyAssignment(parent) ||
      ts.isSpreadElement(parent) ||
      ts.isSpreadAssignment(parent)
    )
      return isTarget(parent);
    return false;
  }
  const isWritten = (symbol) => (uses.get(symbol) ?? []).some(isTarget);

  const isPlain = (node) =>
    !(
      checker.getTypeAtLocation(node).flags &
      (ts.TypeFlags.Object | ts.TypeFlags.Any | ts.TypeFlags.Unknown)
    );
  /** Whether code that gets this object or list only reads it. Anything else can change what it holds. */
  function isRead(name) {
    let node = name;
    while (
      isWrapper(node.parent) ||
      (isAccess(node.parent) && node.parent.expression === node)
    )
      node = node.parent;
    if (
      ts.isTypeQueryNode(node.parent) ||
      (node.parent.name === node &&
        !ts.isShorthandPropertyAssignment(node.parent))
    )
      return true;
    if (node !== name && isPlain(node)) return true;
    if (ts.isForOfStatement(node.parent)) return true;
    if (
      ts.isVariableDeclaration(node.parent) &&
      ts.isObjectBindingPattern(node.parent.name)
    )
      return node.parent.name.elements.every(isPlain);
    let outer = node.parent;
    while (
      ts.isObjectLiteralExpression(outer) ||
      ts.isArrayLiteralExpression(outer) ||
      ts.isPropertyAssignment(outer) ||
      ts.isShorthandPropertyAssignment(outer) ||
      ts.isSpreadElement(outer)
    )
      outer = outer.parent;
    return (
      ts.isCallExpression(outer) && outer.expression !== node && reads(outer)
    );
  }

  /** The expressions that a node stands for, with undefined for each that the source does not show. */
  function values(node, seen = new Set()) {
    if (!node || seen.has(node)) return unknown;
    const next = new Set(seen).add(node);
    if (isWrapper(node)) return values(node.expression, next);
    if (ts.isConditionalExpression(node))
      return [...values(node.whenTrue, next), ...values(node.whenFalse, next)];
    if (isAccess(node)) {
      const names = ts.isPropertyAccessExpression(node)
        ? [node.name.text]
        : texts(node.argumentExpression, next);
      return values(node.expression, next).flatMap((object) =>
        names.flatMap((name) => member(object, name, next)),
      );
    }
    if (!ts.isIdentifier(node)) return [node];
    const symbol = symbolOf(node);
    if (symbol?.declarations?.length !== 1 || isWritten(symbol)) return unknown;
    const found = bound(symbol.declarations[0], next);
    const holds = found.some(
      (value) =>
        value &&
        (ts.isObjectLiteralExpression(value) ||
          ts.isArrayLiteralExpression(value)),
    );
    return holds && !uses.get(symbol).every(isRead) ? unknown : found;
  }

  /** What a variable, a parameter or a name of a destructuring pattern holds. */
  function bound(declaration, seen) {
    if (ts.isVariableDeclaration(declaration)) {
      const loop = declaration.parent.parent;
      if (ts.isForOfStatement(loop)) return elements(loop.expression, seen);
      return values(declaration.initializer, seen);
    }
    if (ts.isBindingElement(declaration)) {
      const { parent, propertyName, name, initializer, dotDotDotToken } =
        declaration;
      const key = propertyName ?? name;
      if (
        !ts.isObjectBindingPattern(parent) ||
        initializer ||
        dotDotDotToken ||
        !ts.isIdentifier(key)
      )
        return unknown;
      return bound(parent.parent, seen).flatMap((object) =>
        member(object, key.text, seen),
      );
    }
    if (!ts.isParameter(declaration) || declaration.dotDotDotToken)
      return unknown;
    // What a helper of the file gets: what each of its callers passes.
    const index = declaration.parent.parameters.indexOf(declaration);
    const passed = calls
      .filter(
        (call) =>
          checker.getResolvedSignature(call)?.declaration ===
          declaration.parent,
      )
      .flatMap(({ arguments: given }) =>
        given.slice(0, index + 1).some(ts.isSpreadElement)
          ? unknown
          : values(given[index] ?? declaration.initializer, seen),
      );
    return passed.length ? passed : unknown;
  }

  /** A property of an object literal: its values, or none when the literal does not have it. */
  function member(object, name, seen) {
    if (!object || !ts.isObjectLiteralExpression(object) || name.includes(any))
      return unknown;
    for (const item of object.properties.toReversed()) {
      if (!item.name || ts.isComputedPropertyName(item.name)) return unknown;
      if (item.name.text !== name) continue;
      if (ts.isPropertyAssignment(item)) return values(item.initializer, seen);
      return ts.isShorthandPropertyAssignment(item)
        ? values(item.name, seen)
        : unknown;
    }
    return [];
  }

  /** The items of a list. */
  function elements(node, seen) {
    return values(node, seen).flatMap((list) =>
      list && ts.isArrayLiteralExpression(list)
        ? list.elements.flatMap((item) =>
            ts.isSpreadElement(item) || ts.isOmittedExpression(item)
              ? unknown
              : values(item, seen),
          )
        : unknown,
    );
  }

  /** The fixed texts that the type of a node allows, if it allows no others. */
  function typed(node) {
    const type = checker.getTypeAtLocation(node);
    const options = type.isUnion() ? type.types : [type];
    return options.every((option) => option.isStringLiteral())
      ? options.map((option) => option.value)
      : [any];
  }

  /** The texts that one value holds. */
  function textsOf(value, seen) {
    if (!value) return [any];
    if (ts.isStringLiteralLike(value)) return [value.text];
    const next = new Set(seen).add(value);
    if (ts.isTemplateExpression(value))
      return joined([
        [value.head.text],
        ...value.templateSpans.flatMap(({ expression, literal }) => [
          texts(expression, next),
          [literal.text],
        ]),
      ]);
    if (
      ts.isBinaryExpression(value) &&
      value.operatorToken.kind === ts.SyntaxKind.PlusToken &&
      checker.getTypeAtLocation(value).flags & ts.TypeFlags.StringLike
    )
      return joined([texts(value.left, next), texts(value.right, next)]);
    return typed(value);
  }

  /** The texts that an expression can hold, with `any` for a part that the source does not show. */
  function texts(node, seen = new Set()) {
    const found = values(node, seen);
    if (found.some(Boolean) || !node)
      return found.flatMap((value) => textsOf(value, seen));
    // A variable that changes can have a type that names more texts than it holds here.
    return ts.isIdentifier(node) && isWritten(symbolOf(node))
      ? [any]
      : typed(node);
  }

  /** The helpers and loops of the file that bind a name of an expression, also through other names. */
  function binders(node, seen = new Set()) {
    if (!node || seen.has(node)) return [];
    seen.add(node);
    const found = [];
    if (
      ts.isIdentifier(node) &&
      symbolOf(node)?.valueDeclaration?.getSourceFile() === source
    ) {
      let declaration = symbolOf(node).valueDeclaration;
      while (ts.isBindingElement(declaration))
        declaration = declaration.parent.parent;
      const loop = declaration.parent?.parent;
      if (ts.isParameter(declaration)) found.push(declaration.parent);
      else if (ts.isVariableDeclaration(declaration))
        if (loop && ts.isForOfStatement(loop)) found.push(loop);
        else found.push(...binders(declaration.initializer, seen));
    }
    node.forEachChild((child) => void found.push(...binders(child, seen)));
    return found;
  }
  /** Whether a statement can end a function or a round of a loop. */
  const leaves = (node) =>
    ts.isReturnStatement(node) ||
    ts.isContinueStatement(node) ||
    ts.isBreakStatement(node) ||
    ts.isThrowStatement(node) ||
    (!ts.isFunctionLike(node) && Boolean(node.forEachChild(leaves)));
  /**
   * Whether a call runs only for some of the values of its argument: it stands under a condition inside the helper or
   * the loop that binds a name of the argument.
   */
  function isChosen(call, argument) {
    const around = new Set(binders(argument));
    let chosen = false;
    for (let node = call; node.parent; node = node.parent) {
      const { parent } = node;
      if (around.has(node)) return chosen;
      chosen ||=
        ((ts.isIfStatement(parent) || ts.isSwitchStatement(parent)) &&
          node !== parent.expression) ||
        (ts.isConditionalExpression(parent) && node !== parent.condition) ||
        (ts.isBinaryExpression(parent) &&
          node === parent.right &&
          [
            ts.SyntaxKind.AmpersandAmpersandToken,
            ts.SyntaxKind.BarBarToken,
            ts.SyntaxKind.QuestionQuestionToken,
          ].includes(parent.operatorToken.kind)) ||
        (ts.isBlock(parent) &&
          parent.statements
            .slice(0, parent.statements.indexOf(node))
            .some(leaves));
    }
    return false;
  }

  return {
    calls,
    isChosen,
    texts: (node) => [...new Set(texts(node))],
    /** The texts of a property of an object, or `absent` when the object does not have it. */
    textsIn: (node, name, absent = []) => [
      ...new Set(
        values(node).flatMap((object) => {
          const found = member(object, name, new Set());
          return found.length
            ? found.flatMap((value) => textsOf(value, new Set()))
            : absent;
        }),
      ),
    ],
    /** The IDs of the items in a list of an object. An ID that the source does not show at all is left out. */
    idsIn: (node, name) => [
      ...new Set(
        (node ? values(node) : [])
          .flatMap((object) => member(object, name, new Set()))
          .flatMap((list) => elements(list, new Set()))
          .flatMap((item) => member(item, "id", new Set()))
          .flatMap((id) => textsOf(id, new Set()))
          .filter((id) => id !== any),
      ),
    ],
  };
}
