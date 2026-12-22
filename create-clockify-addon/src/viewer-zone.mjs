import { sdk } from "./compile.mjs";
import { wraps } from "./syntax.mjs";

/** What a decision's finding advises, by the choice that the spec records. */
export const decisionAdvice = {
  "period.timeZone": {
    viewer: `Take the time zone from viewerCalendar(ctx.clockify, ctx.claims) of ${sdk}/define, and give it to the call. It asks the profile when the token names no zone.`,
    user: `Take the time zone of the person who logged the time from users.list. On a page of the viewer's own entries, take it from viewerCalendar(ctx.clockify, ctx.claims) of ${sdk}/define.`,
  },
  "period.entryTypes": {
    work: `Read working time with timeEntriesIn(ctx.clockify, window, { types: ["REGULAR"] }) from ${sdk}/define. A filter after a read of every type is not needed then.`,
  },
  "period.runningTimers": {
    counted:
      "Count a timer from its start to ctx.now(). timeEntriesIn gives it with running: true, as an entry without an end. timeEntries.listInProgress lists each timer that runs now, for an add-on that reads reports. A projection keeps it with running: true. Where the code must leave out timers in one place, pass running: true there too and skip the entries without an end.",
  },
};

/** The comment that accepts a period in another zone than the decision, and when it is right. */
export const wideWindow = {
  escape: "wide-window",
  advice:
    "A window that only has to hold every entry can be in any zone when the code then gives each entry its day in the right one: start it a day early, end it a day late, and write a // wide-window: <reason> comment above the line.",
};

/**
 * Where a time zone in the code comes from: `viewer` is the zone of `viewerCalendar`, `token` the one that the
 * viewer's token names (`ctx.timeZone` and the `timezone` claim), and `fixed` one that the code writes out. The
 * recorded token of a workspace owner names no zone, so `token` is UTC for the owner.
 */
export function zoneSources({ ts, checker, packageOf, bare }) {
  /** The source that a property of a kit type is. */
  function propertySource(symbol) {
    const declaration = symbol?.declarations?.find(
      (item) => packageOf(item.getSourceFile().fileName) === sdk,
    );
    if (!declaration) return;
    if (symbol.name === "timezone")
      return { reading: "token", how: "the timezone claim" };
    if (symbol.name !== "timeZone") return;
    return declaration.parent.name?.text === "ViewerCalendar"
      ? { reading: "viewer", how: "viewerCalendar" }
      : { reading: "token", how: "ctx.timeZone" };
  }
  /** The source that a property access or a destructured name reads, or undefined. */
  function readSource(node) {
    if (ts.isPropertyAccessExpression(node))
      return propertySource(checker.getSymbolAtLocation(node.name));
    if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent))
      return propertySource(
        checker
          .getTypeAtLocation(node.parent)
          .getProperty((node.propertyName ?? node.name).getText()),
      );
  }
  function zoneSource(input) {
    const node = bare(ts, input);
    if (ts.isStringLiteralLike(node))
      return { reading: "fixed", how: `"${node.text}"` };
    if (ts.isPropertyAccessExpression(node)) return readSource(node);
    const parts = ts.isConditionalExpression(node)
      ? [node.whenTrue, node.whenFalse]
      : ts.isBinaryExpression(node) &&
          [
            ts.SyntaxKind.QuestionQuestionToken,
            ts.SyntaxKind.BarBarToken,
          ].includes(node.operatorToken.kind)
        ? [node.left, node.right]
        : undefined;
    if (parts) {
      const [first, second] = parts.map(zoneSource);
      if (!first || !second) return;
      // A zone written as text stands in for one that is missing.
      if (second.reading === "fixed" || first.reading === second.reading)
        return first;
      return first.reading === "fixed" ? second : undefined;
    }
    if (!ts.isIdentifier(node)) return;
    const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
    if (!declaration) return;
    if (ts.isBindingElement(declaration)) return readSource(declaration);
    if (
      ts.isVariableDeclaration(declaration) &&
      declaration.initializer &&
      ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const
    )
      return zoneSource(declaration.initializer);
  }
  /** Each place that names a variable of a file. */
  function usesOf(declaration) {
    const variable = checker.getSymbolAtLocation(declaration.name);
    const uses = [];
    const look = (node) => {
      if (
        ts.isIdentifier(node) &&
        node.text === variable.name &&
        node !== declaration.name
      ) {
        const { parent } = node;
        const named = ts.isShorthandPropertyAssignment(parent)
          ? checker.getShorthandAssignmentValueSymbol(parent)
          : ts.isExportSpecifier(parent)
            ? checker.getExportSpecifierLocalTargetSymbol(parent)
            : checker.getSymbolAtLocation(node);
        if (named === variable) uses.push(node);
      }
      ts.forEachChild(node, look);
    };
    look(declaration.getSourceFile());
    return uses;
  }
  /** Whether the code takes only `from` and `through` of a `localPeriod`. No time zone changes these plain dates. */
  function takesOnlyDates(input) {
    const isDate = ({ text }) => text === "from" || text === "through";
    let node = input;
    while (wraps(ts, node.parent)) node = node.parent;
    const { parent } = node;
    if (ts.isPropertyAccessExpression(parent)) return isDate(parent.name);
    if (!ts.isVariableDeclaration(parent)) return false;
    if (ts.isObjectBindingPattern(parent.name))
      return parent.name.elements.every(
        ({ dotDotDotToken, propertyName, name }) =>
          !dotDotDotToken && isDate(propertyName ?? name),
      );
    return (
      !(ts.getCombinedModifierFlags(parent) & ts.ModifierFlags.Export) &&
      usesOf(parent).every(takesOnlyDates)
    );
  }
  return {
    zoneSource,
    takesOnlyDates,
    /** A read of `ctx.timeZone`, wherever its value goes: only the viewer's own zone is contradicted by it. */
    contextZone(node) {
      const found = readSource(node);
      return found?.how === "ctx.timeZone"
        ? { decision: "period.timeZone", ...found, against: "viewer" }
        : undefined;
    },
  };
}
