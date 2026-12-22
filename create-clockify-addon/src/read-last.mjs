import { bare } from "./syntax.mjs";

/**
 * Finds a Clockify call that runs between the read of a record and its save. The save of a whole record puts back every
 * field as the read saw it. A call in between can wait most of a minute after a 429, and what a person changes in that
 * time is lost.
 *
 * The walk follows the code as it runs: one statement after the other, the ways of an `if` apart, the arguments of a
 * call before the call, and the project's own functions from the inside. It goes through a loop once. `callsOf` lists
 * the operations that a node reaches. `reads` says of an operation whether it reads the record: `true`, `false`, or
 * `undefined` for a read of records of that kind which can be another one.
 */
export function betweenReadAndSave(
  { ts, checker, own, callsOf },
  { read, write, reads, save },
) {
  const kinds = ts.SyntaxKind;
  const choices = [
    kinds.AmpersandAmpersandToken,
    kinds.BarBarToken,
    kinds.QuestionQuestionToken,
    kinds.AmpersandAmpersandEqualsToken,
    kinds.BarBarEqualsToken,
    kinds.QuestionQuestionEqualsToken,
  ];
  let found;
  /** The functions that the walk is in, so that one that calls itself ends. */
  const inside = new Set();
  /** For each call that the walk is in, the operations met so far, so that it does not count those of its arguments. */
  const met = [];
  const placeOf = ({ operation, at }) => `${operation} ${at}`;
  const reached = new Map();
  const reachedFrom = (node) => {
    if (!reached.has(node)) reached.set(node, callsOf(node));
    return reached.get(node);
  };

  // A state says whether the record was read and which call came after that. A way that ended has none.
  const rank = (state) => (!state ? 0 : state.between ? 3 : state.read ? 2 : 1);
  /** Where two ways meet, the one that can do more harm counts. */
  const worst = (states) =>
    states.reduce((a, b) => (rank(b) > rank(a) ? b : a), undefined);

  function meet(item, state) {
    for (const places of met) places.add(placeOf(item));
    if (item.operation === save) {
      found ??= state.between;
      return state;
    }
    const isRead = reads(item.operation);
    if (isRead || (isRead === undefined && !state.read)) return { read: true };
    return isRead === false && state.read && !state.between && !item.may
      ? { read: true, between: item }
      : state;
  }

  /** The function of the project that an expression stands for. */
  function functionOf(input) {
    const node = input && bare(ts, input);
    if (!node) return;
    if (ts.isFunctionLike(node)) return node.body ? node : undefined;
    if (!ts.isIdentifier(node) && !ts.isPropertyAccessExpression(node)) return;
    let symbol = checker.getSymbolAtLocation(node);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias)
      symbol = checker.getAliasedSymbol(symbol);
    const declaration = symbol?.valueDeclaration;
    if (!declaration || !own(declaration)) return;
    if (ts.isFunctionLike(declaration) && declaration.body) return declaration;
    if (ts.isVariableDeclaration(declaration))
      return functionOf(declaration.initializer);
  }

  /** The states in which a function ends. With `value`, only the ways that return something. */
  function ends(called, state, value = false) {
    if (inside.has(called)) return [state];
    inside.add(called);
    const ways = { returned: [], empty: [], left: [] };
    const end = run(called.body, state, ways);
    inside.delete(called);
    if (!ts.isBlock(called.body)) return [end];
    return value ? ways.returned : [end, ...ways.returned, ...ways.empty];
  }

  function each(nodes, state, ways) {
    let now = state;
    for (const node of nodes) now &&= run(node, now, ways);
    return now;
  }

  /** A part that `break` and `continue` leave. It can also run not at all. */
  function leavable(state, ways, part) {
    const inner = { ...ways, left: [] };
    const end = state && part(inner);
    return worst([state, end, ...inner.left]);
  }

  function run(node, state, ways) {
    if (!node || ts.isTypeNode(node) || ts.isFunctionLike(node)) return state;
    if (ts.isBlock(node)) return each(node.statements, state, ways);
    if (ts.isIfStatement(node) || ts.isConditionalExpression(node)) {
      const [asked, yes, no] = ts.isIfStatement(node)
        ? [node.expression, node.thenStatement, node.elseStatement]
        : [node.condition, node.whenTrue, node.whenFalse];
      const now = run(asked, state, ways);
      return now && worst([run(yes, now, ways), run(no, now, ways)]);
    }
    if (
      ts.isBinaryExpression(node) &&
      choices.includes(node.operatorToken.kind)
    ) {
      const left = run(node.left, state, ways);
      return left && worst([left, run(node.right, left, ways)]);
    }
    if (ts.isReturnStatement(node)) {
      const end = run(node.expression, state, ways);
      const value = node.expression && bare(ts, node.expression);
      const empty =
        !value || ts.isVoidExpression(value) || value.getText() === "undefined";
      (empty ? ways.empty : ways.returned).push(end);
      return;
    }
    if (ts.isThrowStatement(node)) return;
    if (ts.isBreakStatement(node) || ts.isContinueStatement(node)) {
      ways.left.push(state);
      return;
    }
    if (ts.isForStatement(node)) {
      const begun = each([node.initializer, node.condition], state, ways);
      return leavable(begun, ways, (inner) =>
        each([node.statement, node.incrementor], begun, inner),
      );
    }
    if (ts.isIterationStatement(node, false)) {
      const begun = run(node.expression, state, ways);
      return leavable(begun, ways, (inner) =>
        run(node.statement, begun, inner),
      );
    }
    if (ts.isSwitchStatement(node)) {
      const asked = run(node.expression, state, ways);
      return leavable(asked, ways, (inner) =>
        worst(
          node.caseBlock.clauses.map((clause) =>
            each(clause.statements, asked, inner),
          ),
        ),
      );
    }
    if (ts.isTryStatement(node)) {
      const tried = run(node.tryBlock, state, ways);
      const caught =
        node.catchClause &&
        run(node.catchClause.block, worst([state, tried]), ways);
      const end = worst([tried, caught]);
      return end && run(node.finallyBlock, end, ways);
    }
    if (ts.isCallExpression(node) || ts.isNewExpression(node))
      return call(node, state, ways);
    let now = state;
    ts.forEachChild(node, (child) => {
      now &&= run(child, now, ways);
    });
    return now;
  }

  function call(node, state, ways) {
    const given = [...(node.arguments ?? [])];
    // Requests that go out together have no order. The record is as new as the answers beside it.
    const [parts] = given;
    if (
      /^Promise\.all(?:Settled)?$/.test(node.expression.getText()) &&
      parts &&
      ts.isArrayLiteralExpression(parts)
    ) {
      const alone = parts.elements.map((part) => run(part, {}, ways));
      return alone.some((end) => rank(end) === 2)
        ? { read: true }
        : worst([
            state,
            ...parts.elements.map((part) => run(part, state, ways)),
          ]);
    }
    met.push(new Set());
    let now = each([node.expression, ...given], state, ways);
    const called = functionOf(node.expression);
    if (now && called) now = worst(ends(called, now));
    else if (now) {
      // A function of a package runs the functions that it gets.
      for (const argument of given) {
        const callback = functionOf(argument);
        if (callback) now = worst(ends(callback, now)) ?? now;
      }
      for (const item of reachedFrom(node))
        if (!met.at(-1).has(placeOf(item))) now = meet(item, now);
    }
    met.pop();
    return now;
  }

  // When the read function returns nothing, no save follows.
  const seen = read ? worst(ends(read, {}, true)) : {};
  if (seen) ends(write, seen);
  return found;
}
