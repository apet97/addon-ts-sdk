import { client, sdk } from "./compile.mjs";
import { isChoice } from "./resource-flow.mjs";
import { bare, elementName, memberName, returned } from "./syntax.mjs";
import { countedTimer, timersLeftOut } from "./timers-left-out.mjs";
import { wideWindow } from "./viewer-zone.mjs";

/** The helpers of the client that give a person's entries, running timers too. */
const withTimers = ["entriesStartingIn", "entriesInPeriod"];
/** The helpers of the kit that are 0 for a running timer, so code that adds only their results counts none. */
const zeroForTimers = ["entryHours", "entryMilliseconds", "billableAmount"];
/** The operations that can give a running timer to code that uses them without a helper that leaves timers out. */
const timerReads =
  /\btimeEntries\.(?:listForUser|listInProgress|get|getMultipleTimeEntries)$/;
const fixedWeeks = { MONDAY: "monday", SUNDAY: "sunday" };
/** A piece of code in one line of a finding. */
const short = (code) => {
  const line = code.replace(/\s+/g, " ");
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
};

/**
 * What the code of one handler shows about the decisions of the spec, beside the calls that the walk of the scope
 * check compares: whether it counts a running timer, where the first day of a week comes from, what a request for a
 * report asks, and whether anything looks at the type of a report's rows. Each reading names an option of a decision,
 * or a word of its own when no option fits. Only what the code writes out is judged, never a value that it gets later.
 */
export function decisionReadings({
  ts,
  checker,
  program,
  own,
  where,
  packageOf,
  sourcesOf,
  zoneSource,
  isReportRow,
  escapeReason,
  callsTo,
}) {
  const typesOf = (node) => {
    const type = checker.getTypeAtLocation(node);
    return type.isUnion() ? type.types : [type];
  };
  /** Whether a value can be a time: a number, a text or a Date. */
  const isTime = (node) =>
    typesOf(node).some(
      ({ flags, symbol }) =>
        flags & (ts.TypeFlags.NumberLike | ts.TypeFlags.StringLike) ||
        symbol?.name === "Date",
    );
  /** The name of the helper of the kit or the client that a call runs. */
  function helperOf(node) {
    if (!ts.isCallExpression(node)) return;
    const declaration = checker.getResolvedSignature(node)?.declaration;
    const from = declaration && packageOf(declaration.getSourceFile().fileName);
    return from === sdk || from === client
      ? declaration.name?.getText()
      : undefined;
  }
  /** The member that a node reads, and the value that has it: `a.b`, `a["b"]` or an element of an object pattern. */
  const readOf = (node) =>
    ts.isBindingElement(node)
      ? { name: elementName(ts, node), owner: node.parent }
      : { name: memberName(ts, node), owner: node.expression };

  /**
   * Whether an expression, or the pattern that takes it apart, is the `timeInterval` of an entry, also behind a name or
   * a helper of the project, as in `record(entry.timeInterval)`.
   */
  function isInterval(input, seen = new Set()) {
    const node = ts.isObjectBindingPattern(input)
      ? input.parent
      : bare(ts, input);
    if (seen.has(node)) return false;
    seen.add(node);
    const from = (items) => items.some((item) => isInterval(item, seen));
    if (ts.isVariableDeclaration(node))
      return Boolean(node.initializer) && from([node.initializer]);
    const name = ts.isBindingElement(node)
      ? elementName(ts, node)
      : ts.isIdentifier(node)
        ? node.text
        : memberName(ts, node);
    return (
      name === "timeInterval" ||
      typesOf(input).some((type) =>
        type
          .getProperty("duration")
          ?.declarations?.some(
            (item) =>
              type.getProperty("end") &&
              packageOf(item.getSourceFile().fileName) === client,
          ),
      ) ||
      (ts.isCallExpression(node) && from([...node.arguments])) ||
      (ts.isIdentifier(node) && from(sourcesOf(node)))
    );
  }
  /** Whether a node reads the end or the length of an entry. A running timer has neither. */
  const isEnd = (node) => {
    const { name, owner } = readOf(node);
    return (name === "end" || name === "duration") && isInterval(owner);
  };
  /** Whether a node reads the end that a projection keeps of an entry, which is null for a running timer. */
  const isKeptEnd = (node) => {
    const { name, owner } = readOf(node);
    return (
      name === "endedAt" &&
      typesOf(owner).some((type) =>
        type
          .getProperty(name)
          ?.declarations?.some(
            (item) => packageOf(item.getSourceFile().fileName) === sdk,
          ),
      )
    );
  };
  const isAnyEnd = (node) => isEnd(node) || isKeptEnd(node);
  const leavesOut = timersLeftOut({ ts, checker, sourcesOf, isEnd: isAnyEnd });
  /** Whether a node is the time of the read: `ctx.now()`, `new Date()`, or a name such as `now`. */
  const isClock = (node) =>
    (ts.isCallExpression(node) &&
      memberName(ts, bare(ts, node.expression)) === "now") ||
    (ts.isNewExpression(node) &&
      !node.arguments?.length &&
      node.expression.getText() === "Date") ||
    (ts.isIdentifier(node) && /^now/i.test(node.text));
  /** Whether a value comes from something that `test` finds, also through a name of the project. */
  function comesFrom(input, test, seen = new Set()) {
    const node = bare(ts, input);
    if (seen.has(node) || ts.isFunctionLike(node)) return false;
    seen.add(node);
    if (test(node)) return true;
    if (!ts.isIdentifier(node))
      return Boolean(
        ts.forEachChild(node, (child) => comesFrom(child, test, seen)),
      );
    const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
    return declaration && ts.isBindingElement(declaration)
      ? test(declaration)
      : isTime(node) &&
          sourcesOf(node).some((item) => comesFrom(item, test, seen));
  }
  /** The values of which the code takes one: of a choice, of the returns of a function, or of a variable. */
  function options(node) {
    if (ts.isConditionalExpression(node))
      return [node.whenTrue, node.whenFalse];
    if (ts.isBinaryExpression(node) && isChoice(ts, node))
      return [node.left, node.right];
    if (ts.isFunctionLike(node)) return returned(ts, node);
    return ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)
      ? sourcesOf(node.name)
      : [];
  }
  /**
   * Among these values, the clock that stands where another one has the end of an entry, with the ends that the others
   * read. `kept` tells that each of these comes from a projection.
   */
  function clockForEnd(values) {
    const times = values.filter(isTime);
    const ends = [];
    const collect = (node) => isAnyEnd(node) && void ends.push(node);
    for (const value of times) comesFrom(value, collect);
    const clock =
      ends.length &&
      times.find(
        (value) => comesFrom(value, isClock) && !comesFrom(value, isAnyEnd),
      );
    if (!clock || leavesOut(clock, ends)) return;
    return { clock, kept: !ends.some(isEnd) };
  }

  /** The object literal that an expression stands for, when the code shows just one. */
  function literalOf(input, seen = new Set()) {
    const node = bare(ts, input);
    if (ts.isObjectLiteralExpression(node)) return node;
    if (seen.has(node)) return;
    seen.add(node);
    const sources = sourcesOf(node);
    return sources.length === 1 ? literalOf(sources[0], seen) : undefined;
  }
  /** The expression that an object literal has for a key, also through a spread, or undefined when none shows. */
  function valueOf(object, key) {
    for (const item of [...object.properties].reverse()) {
      if (ts.isSpreadAssignment(item)) {
        const spread = literalOf(item.expression);
        const value = spread && valueOf(spread, key);
        if (value) return value;
        // The spread can have the key, and the code does not show its value.
        if (typesOf(item.expression).some((type) => type.getProperty(key)))
          return;
      } else if (item.name?.getText() === key)
        return ts.isShorthandPropertyAssignment(item)
          ? item.name
          : item.initializer;
    }
  }
  /** The type of a value, also of the short form `{ weekStart }`. */
  function typeOf(node) {
    const symbol =
      ts.isShorthandPropertyAssignment(node.parent) &&
      checker.getShorthandAssignmentValueSymbol(node.parent);
    return symbol
      ? checker.getTypeOfSymbolAtLocation(symbol, node)
      : checker.getTypeAtLocation(bare(ts, node));
  }
  /** Whether a value is `true` or `false` in the code, or undefined for one that the code gets later. */
  const written = (value) =>
    value && { true: true, false: false }[checker.typeToString(typeOf(value))];

  /**
   * Whether a bound of a report is a day written as text. Clockify reads it as wall-clock time in the time zone of the
   * request, so that zone decides which entries the day has. A bound that is the instant of a local midnight goes with
   * UTC, whatever zone the period has.
   */
  function isDay(input, seen = new Set()) {
    const node = bare(ts, input);
    if (seen.has(node)) return false;
    seen.add(node);
    return (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateExpression(node) ||
      (ts.isBinaryExpression(node) && isDay(node.right, seen)) ||
      sourcesOf(node).some((item) => isDay(item, seen))
    );
  }
  /** The first day of a week, when the code writes it out or takes it from the viewer's profile. */
  function weekStart(value, how) {
    const source = zoneSource(value);
    // Of a choice between two days, the code takes one later.
    if (!source || (source.reading === "fixed" && !source.text)) return;
    const { reading, text } = source;
    return {
      decision: "period.weekStart",
      reading: text ? (fixedWeeks[text] ?? "fixed") : reading,
      how: `${how} with weekStart: ${source.how}`,
      node: value,
    };
  }
  /** The week that a `localPeriod` builds. Without `weekStart` it starts on Monday. */
  function week(call) {
    const literal = call.arguments[1] && literalOf(call.arguments[1]);
    const period = literal && valueOf(literal, "period");
    const kind = period && typeOf(period);
    if (
      !(kind?.isUnion() ? kind.types : [kind]).some(
        (type) => type?.isStringLiteral() && type.value === "week",
      )
    )
      return;
    const value = valueOf(literal, "weekStart");
    if (value) return weekStart(value, "localPeriod");
    if (checker.getTypeAtLocation(literal).getProperty("weekStart")) return;
    return {
      decision: "period.weekStart",
      reading: "monday",
      how: "localPeriod without weekStart, which is Monday",
      node: call,
    };
  }
  /** Whether the project has the rounding rule of the workspace, to round the hours itself. */
  let rounds;
  const roundsItself = () =>
    (rounds ??= program
      .getSourceFiles()
      .some(
        (file) =>
          own(file) &&
          /\b(?:roundDuration|timeRoundingInReports)\b/.test(file.text),
      ));
  /** What a request for a report asks. No other object of an add-on has the two bounds of its range. */
  function report(literal) {
    const type = checker.getTypeAtLocation(literal);
    if (
      !type.getProperty("dateRangeStart") ||
      !type.getProperty("dateRangeEnd")
    )
      return [];
    const found = [];
    const add = (decision, reading, key, value, against) =>
      found.push({
        decision,
        reading,
        how: `a report request with ${key}`,
        node: value,
        against,
      });
    const zone = valueOf(literal, "timeZone");
    const source = zone && zoneSource(zone);
    const from = valueOf(literal, "dateRangeStart");
    if (source && (source.text !== "UTC" || (from && isDay(from))))
      found.push({
        decision: "period.timeZone",
        reading: source.reading,
        how: `a report request with timeZone: ${source.how}`,
        node: zone,
        accept: wideWindow,
        reason: escapeReason(zone, wideWindow.escape),
      });
    const archived = valueOf(literal, "archived");
    if (written(archived) !== undefined)
      add(
        "records.archivedProjects",
        written(archived) ? "archived-only" : "active-only",
        `archived: ${written(archived)}`,
        archived,
      );
    const rounding = valueOf(literal, "rounding");
    if (written(rounding))
      add("period.rounding", "clockify", "rounding: true", rounding);
    else if (written(rounding) === false && !roundsItself())
      // The exact time is also what a rule of the add-on's own starts from.
      add("period.rounding", "exact", "rounding: false", rounding, "clockify");
    const day = valueOf(literal, "weekStart");
    const starts = day && weekStart(day, "a report request");
    if (starts) found.push(starts);
    return found;
  }

  /** Whether a node reads the `type` of a report's row. A row that the code casts has a type of the project. */
  function isRowType(node) {
    const { name, owner } = readOf(node);
    if (name !== "type") return false;
    const types = typesOf(owner);
    const from = types.flatMap(
      (type) => type.getProperty("type")?.declarations ?? [],
    );
    return (
      isReportRow(owner) ||
      !from.length ||
      (from.some(own) &&
        (types.some((type) => type.getProperty("timeInterval")) ||
          isFromRows(owner)))
    );
  }
  /** Whether a value, or the pattern that takes it apart, comes from the rows of a detailed report. */
  function isFromRows(input, seen = new Set()) {
    let node = ts.isObjectBindingPattern(input)
      ? input.parent
      : bare(ts, input);
    if (seen.has(node)) return false;
    seen.add(node);
    const from = (items) => items.some((item) => isFromRows(item, seen));
    if (isRows(node) || isReportRow(node)) return true;
    if (
      memberName(ts, node) !== undefined ||
      ts.isElementAccessExpression(node)
    )
      return from([node.expression]);
    if (ts.isAwaitExpression(node)) return from([node.expression]);
    if (ts.isCallExpression(node))
      return from([node.expression, ...node.arguments]);
    if (ts.isConditionalExpression(node) || ts.isBinaryExpression(node))
      return from(options(node));
    if (ts.isIdentifier(node))
      node = checker.getSymbolAtLocation(node)?.valueDeclaration ?? node;
    while (ts.isBindingElement(node)) node = node.parent.parent;
    if (ts.isVariableDeclaration(node)) {
      const loop = node.parent.parent;
      return ts.isForOfStatement(loop)
        ? from([loop.expression])
        : from(
            ts.isIdentifier(node.name)
              ? sourcesOf(node.name)
              : [node.initializer].flatMap((item) => item ?? []),
          );
    }
    if (!ts.isParameter(node)) return false;
    // `rows.filter((row) => …)` gives a row to its function.
    const fn = node.parent;
    if (ts.isCallExpression(fn.parent)) return from([fn.parent.expression]);
    const index = fn.parameters.indexOf(node);
    const calls = callsTo(fn);
    // `rows.filter(isWork)` hands on the function, so no call shows what it gets.
    return calls.length
      ? from(calls.flatMap((call) => call.arguments[index] ?? []))
      : typesOf(node.name).some((type) => type.getProperty("type"));
  }
  /** Whether a node gives the rows of a detailed report. */
  const isRows = (node) => {
    if (helperOf(node) === "detailedEntries") return true;
    const { name, owner } = readOf(node);
    return (
      (name === "timeentries" || name === "timeEntries") &&
      typesOf(owner).some((type) => type.getProperty("totals"))
    );
  };

  /** Whether the declarations that a handler reaches use the end or the length of an entry. */
  function readsEnd(nodes) {
    const seen = new Set();
    const look = (node) => {
      if (seen.has(node) || ts.isImportDeclaration(node)) return false;
      seen.add(node);
      return isEnd(node) || Boolean(ts.forEachChild(node, look));
    };
    return nodes.some(look);
  }

  /** The readings of the declarations that a handler reaches. */
  function readings(nodes) {
    const found = [];
    /** The reads that give running timers, the clocks in place of an end, and the rows of reports. */
    const timers = [];
    /** The reads that leave out running timers, and whether entries come from another place too. */
    let finished = 0;
    let others = false;
    const clocks = [];
    const rows = [];
    /** The values that the code adds to each variable. */
    const sums = new Map();
    let looksAtEnd = false;
    let looksAtType = false;
    const seen = new Set();
    const visit = (node) => {
      if (seen.has(node) || ts.isImportDeclaration(node)) return;
      seen.add(node);
      const helper = helperOf(node);
      if (helper === "localPeriod") found.push(week(node));
      if (withTimers.includes(helper))
        timers.push({ node, how: `${helper}, which gives running timers too` });
      if (helper === "timeEntriesIn") {
        const literal = node.arguments[2] && literalOf(node.arguments[2]);
        const running = literal && valueOf(literal, "running");
        if (written(running))
          timers.push({ node, how: "timeEntriesIn with running: true" });
        else if (literal && (!running || written(running) === false))
          finished += 1;
        else others = true;
      }
      others ||=
        ts.isPropertyAccessExpression(node) && timerReads.test(node.getText());
      if (ts.isObjectLiteralExpression(node)) found.push(...report(node));
      if (isRows(node)) rows.push(node);
      looksAtEnd ||= isEnd(node) || zeroForTimers.includes(helper);
      looksAtType ||= isRowType(node);
      const clock = clockForEnd(options(node));
      if (clock) clocks.push(clock);
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken
      ) {
        const target =
          checker.getSymbolAtLocation(node.left) ?? node.left.getText();
        sums.set(target, [...(sums.get(target) ?? []), node.right]);
      }
      ts.forEachChild(node, visit);
    };
    nodes.forEach(visit);
    for (const values of sums.values()) {
      const clock = clockForEnd(values);
      if (clock) clocks.push(clock);
    }
    const counted = (node, how) => ({
      decision: "period.runningTimers",
      reading: "counted",
      how,
      node,
    });
    // Code that asks for finished entries alone gets no timer, so its clock counts none.
    const getsTimers = timers.length || others || !finished;
    for (const { clock, kept } of clocks)
      if (kept || getsTimers)
        found.push({
          ...counted(
            clock,
            `${short(clock.getText())} in place of the end that a timer lacks`,
          ),
          kept,
          accept: countedTimer,
          reason: escapeReason(clock, countedTimer.escape),
        });
    if (!clocks.length && !looksAtEnd)
      for (const { node, how } of timers)
        found.push(
          counted(
            node,
            `${how}, and no code here looks for an entry without an end`,
          ),
        );
    if (!looksAtType)
      for (const node of rows)
        found.push({
          decision: "period.entryTypes",
          reading: "all",
          how: "the rows of a detailed report, and no code here looks at their `type`",
          node,
        });
    const kinds = new Set(found.map((item) => item?.reading));
    // One request for each kind of project reads the time on all of them.
    const all = kinds.has("active-only") && kinds.has("archived-only");
    return found
      .filter(
        (item) =>
          item && !(all && item.decision === "records.archivedProjects"),
      )
      .map(({ node, ...reading }) => ({ ...reading, at: where(node) }));
  }

  return { readings, readsEnd };
}
