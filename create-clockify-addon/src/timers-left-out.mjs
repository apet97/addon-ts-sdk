import { bare, memberName } from "./syntax.mjs";

/** The comment that accepts a clock in place of the end of a timer, and when it is right. */
export const countedTimer = {
  escape: "running-timers",
  advice:
    "If no total has the time of a timer, as in a warning about a long one, write a // running-timers: <reason> comment above the line.",
};

/**
 * Tells whether the code leaves out each running timer before a clock counts for it. `isEnd` says whether a node reads
 * the end of an entry, which a timer lacks. Only an entry whose own end the code tests counts as left out.
 */
export function timersLeftOut({ ts, checker, sourcesOf, isEnd }) {
  /** The declaration that holds the entry from which a node takes a member: `entry` for `entry.timeInterval.end`. */
  function entryOf(node) {
    while (ts.isBindingElement(node)) node = node.parent.parent;
    if (ts.isParameter(node)) return node;
    if (ts.isVariableDeclaration(node))
      return node.initializer ? entryOf(bare(ts, node.initializer)) : node;
    if (memberName(ts, node) !== undefined)
      return entryOf(bare(ts, node.expression));
    const found =
      ts.isIdentifier(node) &&
      checker.getSymbolAtLocation(node)?.valueDeclaration;
    if (!found) return;
    return ts.isBindingElement(found) ||
      (ts.isVariableDeclaration(found) &&
        found.initializer &&
        memberName(ts, bare(ts, found.initializer)) !== undefined)
      ? entryOf(found)
      : found;
  }
  /** Whether an expression is the end of one of these entries itself, or a name for it. */
  function isEndOf(input, entries) {
    const node = bare(ts, input);
    if (isEnd(node)) return entries.includes(entryOf(node));
    if (!ts.isIdentifier(node)) return false;
    const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
    if (declaration && ts.isBindingElement(declaration))
      return isEnd(declaration) && entries.includes(entryOf(declaration));
    const sources = sourcesOf(node);
    return sources.length === 1 && isEndOf(sources[0], entries);
  }
  /** Whether a condition holds for each entry without an end (`missing`), or for none of them. */
  function holds(input, missing, entries, seen = []) {
    const node = bare(ts, input);
    const { SyntaxKind } = ts;
    if (seen.includes(node)) return false;
    seen = [...seen, node];
    if (
      ts.isPrefixUnaryExpression(node) &&
      node.operator === SyntaxKind.ExclamationToken
    )
      return holds(node.operand, !missing, entries, seen);
    if (ts.isBinaryExpression(node)) {
      const { left, right } = node;
      const kind = node.operatorToken.kind;
      const either = [left, right].some((item) =>
        holds(item, missing, entries, seen),
      );
      if (kind === SyntaxKind.BarBarToken) return missing && either;
      if (kind === SyntaxKind.AmpersandAmpersandToken)
        return !missing && either;
      const same = [
        SyntaxKind.EqualsEqualsToken,
        SyntaxKind.EqualsEqualsEqualsToken,
      ].includes(kind);
      const other = [
        SyntaxKind.ExclamationEqualsToken,
        SyntaxKind.ExclamationEqualsEqualsToken,
      ].includes(kind);
      const isKind = (item) =>
        ts.isTypeOfExpression(item) && isEndOf(item.expression, entries);
      return [
        [left, right],
        [right, left],
      ].some(([item, value]) =>
        /^(?:null|undefined)$/.test(bare(ts, value).getText())
          ? (missing ? same : other) && isEndOf(item, entries)
          : // An end is a text, and a number in a projection.
            /^["'](?:string|number)["']$/.test(bare(ts, value).getText()) &&
            (missing ? other : same) &&
            isKind(bare(ts, item)),
      );
    }
    if (isEndOf(node, entries)) return !missing;
    // A name for the test, or a function of the project that gives it, as in `isRunning(entry)`.
    const sources = sourcesOf(node);
    if (sources.length !== 1) return false;
    if (!ts.isCallExpression(node))
      return holds(sources[0], missing, entries, seen);
    const parameters =
      checker.getResolvedSignature(node)?.declaration?.parameters ?? [];
    const given = parameters.filter((_, index) => {
      const argument = node.arguments[index];
      return argument && entries.includes(entryOf(bare(ts, argument)));
    });
    return holds(sources[0], missing, given, seen);
  }
  /** Whether a statement goes away for each entry without an end: `if (!end) { …; continue; }`. */
  function turnsAway(statement, entries) {
    if (
      !ts.isIfStatement(statement) ||
      !holds(statement.expression, true, entries)
    )
      return false;
    const { thenStatement } = statement;
    const last = ts.isBlock(thenStatement)
      ? thenStatement.statements.at(-1)
      : thenStatement;
    return Boolean(
      last &&
      (ts.isContinueStatement(last) ||
        ts.isBreakStatement(last) ||
        ts.isReturnStatement(last) ||
        ts.isThrowStatement(last)),
    );
  }
  /** Whether a node is a branch that runs only for an entry with an end. */
  function needsEnd(node, entries) {
    const { parent } = node;
    const { AmpersandAmpersandToken, BarBarToken } = ts.SyntaxKind;
    const isJoin = (token) =>
      ts.isBinaryExpression(parent) &&
      node === parent.right &&
      parent.operatorToken.kind === token;
    const [test, withEnd, without] = ts.isIfStatement(parent)
      ? [parent.expression, parent.thenStatement, parent.elseStatement]
      : ts.isConditionalExpression(parent)
        ? [parent.condition, parent.whenTrue, parent.whenFalse]
        : isJoin(AmpersandAmpersandToken)
          ? [parent.left, node]
          : isJoin(BarBarToken)
            ? [parent.left, undefined, node]
            : [];
    return (
      (node === withEnd && holds(test, false, entries)) ||
      (node === without && holds(test, true, entries))
    );
  }
  /**
   * Whether the code leaves out each running timer before the clock counts for it: the clock is where an entry has an
   * end, or an `if` turns the timers away before the code uses the value for more than a test or a call of its own.
   */
  function leavesOut(clock, ends) {
    const entries = ends.map(entryOf).filter(Boolean);
    for (
      let node = clock;
      node.parent && !ts.isFunctionLike(node);
      node = node.parent
    ) {
      if (needsEnd(node, entries)) return true;
      if (!ts.isBlock(node.parent)) continue;
      const { statements } = node.parent;
      const at = statements.indexOf(node);
      const turn = statements.findIndex((item) => turnsAway(item, entries));
      if (turn < 0) continue;
      if (
        turn < at ||
        (turn > at &&
          ts.isVariableStatement(node) &&
          waits(statements.slice(at, turn), statements[turn]))
      )
        return true;
    }
    return false;
  }
  /**
   * Whether the values of these statements reach no result before `turn` sends the timers away. A declaration may take a
   * value on, and `turn` may test it, and give it to a call behind that test, as in a warning about a long timer.
   */
  function waits([first, ...between], turn) {
    const names = new Set();
    const declare = ({ declarationList }) => {
      for (const { name } of declarationList.declarations) names.add(name.text);
    };
    const mentions = (node) =>
      (ts.isIdentifier(node) && names.has(node.text)) ||
      Boolean(ts.forEachChild(node, mentions));
    const keeps = (node, tested) =>
      ts.isReturnStatement(node) ||
      (ts.isBinaryExpression(node) &&
        node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) ||
      (ts.isCallExpression(node) &&
        (!tested ||
          /^(?:push|unshift|set|add)$/.test(
            memberName(ts, bare(ts, node.expression)),
          )));
    const takes = (node, tested) =>
      ts.isIfStatement(node)
        ? [node.thenStatement, node.elseStatement].some(
            (item) => item && takes(item, tested || mentions(node.expression)),
          )
        : (keeps(node, tested) && mentions(node)) ||
          Boolean(ts.forEachChild(node, (child) => takes(child, tested)));
    declare(first);
    for (const statement of between)
      if (mentions(statement)) {
        if (!ts.isVariableStatement(statement)) return false;
        declare(statement);
      }
    return !takes(turn.thenStatement, false);
  }

  return leavesOut;
}
