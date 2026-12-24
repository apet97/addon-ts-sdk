import { client, sdk } from "./compile.mjs";
import { wraps } from "./syntax.mjs";

/** What a decision's finding advises, by the choice that the spec records. */
export const decisionAdvice = {
  "period.timeZone": {
    viewer: `Take the time zone from viewerCalendar(ctx.clockify, ctx.claims) of ${sdk}/define, and give it to the call. It asks the profile when the token names no zone.`,
    user: `Take the time zone of the person who logged the time from users.list. On a page of the viewer's own entries, take it from viewerCalendar(ctx.clockify, ctx.claims) of ${sdk}/define.`,
    workspace:
      "Give the call the time zone that an admin set in the add-on, and read it where the code needs it.",
  },
  "period.weekStart": {
    monday: 'Pass weekStart: "MONDAY".',
    sunday: 'Pass weekStart: "SUNDAY".',
    profile: `Take the day from viewerCalendar(ctx.clockify, ctx.claims) of ${sdk}/define, and pass it as weekStart. A job or a webhook handler takes it from ctx.clockify.memberProfiles.get({ userId }), because users.list says MONDAY for everybody.`,
    workspace:
      "Take the day from workspaceSettings.weekStart of ctx.clockify.workspaces.get(), and pass it as weekStart. Clockify starts a week on Monday when the settings name no day.",
    setting:
      "Give the call the weekday that an admin set in the add-on, as weekStart.",
  },
  "period.entryTypes": {
    work: `Read working time with timeEntriesIn(ctx.clockify, window, { types: ["REGULAR"] }) from ${sdk}/define. A filter after a read of every type is not needed then. In a detailed report, skip each row whose \`type\` is another.`,
  },
  "period.runningTimers": {
    counted:
      "Count a timer from its start to ctx.now(). timeEntriesIn gives one that started in the window with running: true, as an entry without an end. timeEntries.listInProgress lists each timer that runs now, also an older one. A projection keeps it with running: true. Where the code must leave out timers in one place, pass running: true there too and skip the entries without an end.",
    skipped:
      "Leave running: true out of timeEntriesIn. Where the code needs the timers for something else, skip each entry without an end before it counts.",
  },
  "period.rounding": {
    exact: "Send rounding: false, and round only the figure that you show.",
    clockify: `Send rounding: true in the report request, or round each entry with roundDuration of ${client}/domain by the rule in workspaceSettings.round.`,
    custom: "Send rounding: false, and apply the rule to the exact time.",
  },
  "records.archivedProjects": {
    included:
      "Leave `archived` out of the report request. The report then has the time on archived projects too.",
    "active-only": "Send archived: false in the report request.",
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
export function zoneSources({ ts, checker, packageOf, bare, sourcesOf }) {
  /** The source that a property of a kit type is. */
  function propertySource(symbol) {
    const declaration = symbol?.declarations?.find(
      (item) => packageOf(item.getSourceFile().fileName) === sdk,
    );
    if (!declaration) return;
    if (symbol.name === "timezone")
      return { reading: "token", how: "the timezone claim" };
    const owner = ts.findAncestor(
      declaration,
      (node) =>
        ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node),
    )?.name.text;
    const calendar = owner === "ViewerCalendar";
    if (symbol.name === "weekStart" && calendar)
      return { reading: "profile", how: "viewerCalendar" };
    if (symbol.name !== "timeZone") return;
    if (calendar) return { reading: "viewer", how: "viewerCalendar" };
    // Other types of the kit, such as WorkingPerson, hold the zone that the author gave them.
    if (owner === "ComponentContext")
      return { reading: "token", how: "ctx.timeZone" };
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
      return { reading: "fixed", how: `"${node.text}"`, text: node.text };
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
      // One of two texts, which the code picks later.
      if (first.text !== second.text && first.reading === second.reading)
        return { ...first, text: undefined };
      // A zone written as text stands in for one that is missing.
      if (second.reading === "fixed" || first.reading === second.reading)
        return first;
      return first.reading === "fixed" ? second : undefined;
    }
    if (!ts.isIdentifier(node)) return;
    const symbol = ts.isShorthandPropertyAssignment(node.parent)
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node);
    const declaration = symbol?.valueDeclaration;
    if (!declaration) return;
    if (ts.isBindingElement(declaration)) return readSource(declaration);
    if (
      ts.isVariableDeclaration(declaration) &&
      declaration.initializer &&
      ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const
    )
      return zoneSource(declaration.initializer);
  }
  /** The one value that a name or a call of the project stands for, or the expression itself. */
  function valueOf(input, seen = new Set()) {
    const node = bare(ts, input);
    const sources = seen.has(node) ? [] : sourcesOf(node);
    seen.add(node);
    return sources.length === 1 ? valueOf(sources[0], seen) : node;
  }
  /** The object of a call of its method `name`, when the arguments are these texts. */
  function calledOn(node, name, ...texts) {
    if (!node || !ts.isCallExpression(node)) return;
    const { expression, arguments: given } = node;
    return ts.isPropertyAccessExpression(expression) &&
      expression.name.text === name &&
      given.length === texts.length &&
      given.every((item, place) => (item.text ?? "") === texts[place])
      ? valueOf(expression.expression)
      : undefined;
  }
  /**
   * Whether a day is the date that UTC has now, such as `new Date(ctx.now()).toISOString().slice(0, 10)`. Far from UTC,
   * it is another day than that of the person for a part of each day. A time that the code moved first proves nothing.
   */
  function isUtcToday(input) {
    const node = valueOf(input);
    const text = ts.isElementAccessExpression(node)
      ? node.argumentExpression.getText() === "0" &&
        calledOn(valueOf(node.expression), "split", "T")
      : (calledOn(node, "slice", "0", "10") ??
        calledOn(node, "substring", "0", "10"));
    const date = text && calledOn(text, "toISOString");
    if (!date || !ts.isNewExpression(date)) return false;
    const [time, ...more] = date.arguments ?? [];
    if (date.expression.getText() !== "Date" || more.length) return false;
    return !time || Boolean(calledOn(valueOf(time), "now"));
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
    isUtcToday,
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
