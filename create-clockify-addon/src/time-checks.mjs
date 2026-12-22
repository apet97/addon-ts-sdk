import { client, peer, sdk } from "./compile.mjs";
import { unnamedNote, unnamedOperations } from "./unnamed-records.mjs";

/** The seconds and the milliseconds of an hour. */
const hourUnits = [3_600, 3_600_000];
/** The functions that send a write again after a pause, by package. */
const resenders = {
  [sdk]: ["writeOnce"],
  [client]: ["runWrite", "resendRefusedWrite"],
};

/**
 * The checks of code that works with time: a decimal limit in hours, a write that waits with an old body, and a
 * request that names no record. `callsOf` lists the operations that a function reaches.
 */
export function timeChecks({
  ts,
  checker,
  directory,
  catalog,
  packageOf,
  callsOf,
}) {
  const unnamed = unnamedOperations(directory);
  let find = () => undefined;
  try {
    find = peer(client + "/operations", directory).findOperation;
  } catch {
    // An older client has no request schemas. Its updates then go unchecked.
  }
  const methods = new Map(catalog.map((row) => [row.operation, row.method]));
  const inner = (node) => {
    while (ts.isParenthesizedExpression(node)) node = node.expression;
    return node;
  };
  const times = (node) =>
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.AsteriskToken;

  /** The value of a number that the code writes out: a literal, a constant or a product of these. */
  function constant(input, seen = new Set()) {
    const node = inner(input);
    if (ts.isNumericLiteral(node)) return Number(node.text);
    if (times(node)) {
      const left = constant(node.left, seen);
      return left === undefined ? undefined : left * constant(node.right, seen);
    }
    if (!ts.isIdentifier(node)) return;
    let symbol = checker.getSymbolAtLocation(node);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias)
      symbol = checker.getAliasedSymbol(symbol);
    const declaration = symbol?.valueDeclaration;
    if (
      !declaration ||
      seen.has(declaration) ||
      !ts.isVariableDeclaration(declaration) ||
      !declaration.initializer ||
      !(ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const)
    )
      return;
    return constant(declaration.initializer, seen.add(declaration));
  }
  const mathCall = (node, names) =>
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.expression.getText() === "Math" &&
    names.includes(node.expression.name.text);
  /** Whether a factor is a whole number by its form: one that the code writes out, a count or a rounded value. */
  const whole = (input) => {
    const node = inner(input);
    return (
      Number.isInteger(constant(node)) ||
      mathCall(node, ["round", "floor", "ceil", "trunc"]) ||
      (ts.isPropertyAccessExpression(node) && node.name.text === "length")
    );
  };

  /** A number of hours times the length of an hour, used as a length of time without rounding. */
  function hoursProduct(node) {
    if (!times(node)) return;
    const factor = [
      [node.left, node.right],
      [node.right, node.left],
    ].find(([unit]) => hourUnits.includes(constant(unit)))?.[1];
    if (!factor || whole(factor)) return;
    let outer = node.parent;
    while (ts.isParenthesizedExpression(outer)) outer = outer.parent;
    // An hour of the clock is added to a day. That is a question about the time zone, not about a fraction.
    if (
      mathCall(outer, ["round"]) ||
      (ts.isBinaryExpression(outer) &&
        [ts.SyntaxKind.PlusToken, ts.SyntaxKind.MinusToken].includes(
          outer.operatorToken.kind,
        ))
    )
      return;
    const text = factor.getText();
    return {
      code: "E_HOURS_FRACTION",
      says: (id, at) =>
        `${id} multiplies hours by the length of an hour at ${at}. The hours can have a fraction, and 8.2 * 3600000 is 29519999.999999996, so an entry of exactly 8 h 12 min compares wrong. Use hoursToMilliseconds(${text}) from ${sdk}/define and compare it with entryMilliseconds(entry).`,
    };
  }

  /** An update that replaces a record, sent again after a pause with the body from before the pause. */
  function staleResend(node, declaration) {
    if (!ts.isCallExpression(node) || !node.arguments.length) return;
    const name = declaration?.name?.getText?.();
    if (!name) return;
    const from = packageOf(declaration.getSourceFile().fileName);
    if (!Object.hasOwn(resenders, from ?? "")) return;
    if (!resenders[from].includes(name)) return;
    const options = node.arguments[1];
    if (
      name === "writeOnce" &&
      options &&
      checker.getTypeAtLocation(options).getProperty("read")
    )
      return;
    const sent = callsOf(node.arguments[0]).map(({ operation }) => operation);
    // A write function that reads the record itself does so before every send.
    if (sent.some((operation) => methods.get(operation) === "GET")) return;
    const operation = sent.find((item) => find(item)?.replacedBy);
    if (!operation) return;
    return {
      code: "E_STALE_RESEND",
      operation,
      says: (id, at) =>
        `${id} sends ${operation} through ${name} at ${at} with a body from before the call. After a 429 the send can wait most of a minute, and the old body then overwrites what a person changed meanwhile. Use writeOnce((current) => …, { read }) from ${sdk}/define: read runs before each send and returns the record, or undefined when it no longer needs the write. Build the body from current.`,
    };
  }

  /** A direct call of an operation that changes whichever record is current. */
  const unnamedCall = (operation) =>
    unnamed.has(operation)
      ? {
          code: "E_RECORD_UNNAMED",
          operation,
          says: (id, at) =>
            `${id} calls ${operation} directly at ${at}. ${unnamedNote} Use stopTimer(ctx.clockify, entry, { end }) from ${sdk}/define: it reads the running timer directly before the write, and says when Clockify stopped another one.`,
        }
      : undefined;

  return { hoursProduct, staleResend, unnamedCall };
}
