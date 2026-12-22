import { client, sdk } from "./compile.mjs";
import { betweenReadAndSave } from "./read-last.mjs";
import { settingFields } from "./setting-advice.mjs";
import { wholeColumns } from "./stored-tables.mjs";
import { bare, wraps } from "./syntax.mjs";
import { unnamedNote, unnamedOperations } from "./unnamed-records.mjs";

/** A name of the code as a migration writes it: `quickTries` is the column `quick_tries`. */
const columnName = (name) =>
  name.replace(/[A-Z]/g, (letter) => "_" + letter.toLowerCase());

/** The columns that hold whole numbers, without those that share a name with an input or a setting for a fraction. */
function wholeNames({ spec, slots }) {
  const names = wholeColumns(spec);
  for (const { descriptor } of slots)
    for (const fields of [descriptor?.query, descriptor?.body])
      for (const [name, type] of Object.entries(fields ?? {}))
        if (/^number\??$/.test(type)) names.delete(columnName(name));
  if (spec.settings?.kind === "managed")
    for (const { field } of settingFields(spec.settings))
      if (field.fractions) names.delete(columnName(field.id));
  return names;
}

/** The seconds and the milliseconds of an hour. */
const hourUnits = [3_600, 3_600_000];
/** The functions that send a write again after a pause, by package. */
const resenders = {
  [sdk]: ["writeOnce"],
  [client]: ["runWrite", "resendRefusedWrite"],
};

/**
 * The checks of code that works with time: a decimal limit in hours, a write that waits with an old body, a request
 * that names no record, and a stop that ended another timer. `callsOf` lists the operations that a function reaches.
 */
export function timeChecks({
  ts,
  checker,
  directory,
  catalog,
  replacing,
  packageOf,
  program,
  own,
  callsOf,
}) {
  const unnamed = unnamedOperations(directory);
  const rows = new Map(catalog.map((row) => [row.operation, row]));
  const inner = (node) => bare(ts, node);
  const times = (node) =>
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.AsteriskToken;

  /**
   * The value of a number that the code writes out: a literal, a constant or a product of these. A property of a
   * constant object counts when the object is `as const`. Otherwise the code can change it.
   */
  function constant(input, seen = new Set()) {
    const node = inner(input);
    const type = checker.getTypeAtLocation(node);
    if (type.isNumberLiteral()) return type.value;
    if (times(node)) {
      const left = constant(node.left, seen);
      const right = constant(node.right, seen);
      return left === undefined || right === undefined
        ? undefined
        : left * right;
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
  /** The node around an expression, without parentheses and casts. */
  const around = (node) => {
    let outer = node.parent;
    while (wraps(ts, outer)) outer = outer.parent;
    return outer;
  };
  const binary = (node, ...kinds) =>
    ts.isBinaryExpression(node) && kinds.includes(node.operatorToken.kind);
  const {
    PlusToken: plus,
    MinusToken: minus,
    SlashToken: slash,
    AsteriskEqualsToken: timesEquals,
    PlusEqualsToken: plusEquals,
  } = ts.SyntaxKind;
  /** The variable that a name stands for, when the code declares it with a value. */
  const variable = (node) => {
    if (!ts.isIdentifier(node)) return;
    const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
    return declaration &&
      ts.isVariableDeclaration(declaration) &&
      declaration.initializer
      ? declaration
      : undefined;
  };
  const isConst = (declaration) =>
    Boolean(ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const);
  /** Whether a loop counts in whole steps: `for (let i = 0; …; i++)`. */
  const counts = (declaration) => {
    const loop = declaration.parent.parent;
    if (!ts.isForStatement(loop) || !loop.incrementor) return false;
    const step = loop.incrementor;
    return (
      ts.isPostfixUnaryExpression(step) ||
      ts.isPrefixUnaryExpression(step) ||
      (binary(step, plusEquals) && whole(step.right))
    );
  };
  /**
   * Whether a number is whole by its form: one that the code writes out, a count or a rounded value. `columns` has the
   * names of the columns that hold whole numbers.
   */
  const whole = (input, columns) => {
    const node = inner(input);
    if (Number.isInteger(constant(node))) return true;
    if (binary(node, plus, minus) || times(node))
      return whole(node.left, columns) && whole(node.right, columns);
    const declaration = variable(node);
    if (declaration)
      return (
        (isConst(declaration) || counts(declaration)) &&
        whole(declaration.initializer, columns)
      );
    if (ts.isCallExpression(node) && node.expression.getText() === "Number")
      return node.arguments.length === 1 && whole(node.arguments[0], columns);
    const name = ts.isPropertyAccessExpression(node) ? node.name : node;
    return (
      mathCall(node, ["round", "floor", "ceil", "trunc"]) ||
      (ts.isCallExpression(node) &&
        ["parseInt", "Number.parseInt"].includes(node.expression.getText())) ||
      (ts.isIdentifier(name) &&
        ((name !== node && name.text === "length") ||
          Boolean(columns?.has(columnName(name.text)))))
    );
  };
  /** Whether a number is a moment by its form. A moment minus a moment is a length of time. */
  const instant = (input) => {
    const node = inner(input);
    if (binary(node, plus)) return instant(node.left) || instant(node.right);
    if (binary(node, minus)) return instant(node.left) && !instant(node.right);
    const declaration = variable(node);
    if (declaration)
      return isConst(declaration) && instant(declaration.initializer);
    if (!ts.isCallExpression(node)) return false;
    const called = node.expression;
    return (
      ["Date.parse", "Date.UTC"].includes(called.getText()) ||
      (ts.isPropertyAccessExpression(called) &&
        ["getTime", "now"].includes(called.name.text))
    );
  };
  /** Whether the code rounds a value before it uses it, or adds it to a moment. */
  const settled = (node) => {
    let value = node;
    for (;;) {
      const outer = around(value);
      if (mathCall(outer, ["round"])) return true;
      if (binary(outer, plus, minus)) {
        const isLeft = inner(outer.left) === inner(value);
        // A moment has 13 digits, so the sum has no room for the error of the product.
        if (instant(isLeft ? outer.right : outer.left)) return true;
      } else if (!binary(outer, slash)) {
        if (!ts.isVariableDeclaration(outer) || !isConst(outer)) return false;
        const uses = [];
        const symbol = checker.getSymbolAtLocation(outer.name);
        const look = (part) => {
          if (
            ts.isIdentifier(part) &&
            part !== outer.name &&
            checker.getSymbolAtLocation(part) === symbol
          )
            uses.push(part);
          ts.forEachChild(part, look);
        };
        look(outer.parent.parent.parent);
        return (
          uses.length > 0 &&
          uses.every((use) => mathCall(around(use), ["round"]))
        );
      }
      value = outer;
    }
  };
  /** The factors of a whole product: `hours * 60 * 60 * 1000` has four. */
  const factorsOf = (input) => {
    const node = inner(input);
    return times(node) && constant(node) === undefined
      ? [...factorsOf(node.left), ...factorsOf(node.right)]
      : [node];
  };

  /** A number of hours times the length of an hour, used as a length of time without rounding. */
  function hoursProduct(node) {
    const assigns = binary(node, timesEquals);
    if (!times(node) && !assigns) return;
    if (!assigns && times(around(node))) return;
    const factors = assigns
      ? [node.left, ...factorsOf(node.right)]
      : [node.left, node.right].flatMap(factorsOf);
    const values = factors.map((factor) => constant(factor));
    const number = values.reduce(
      (product, value) => (Number.isInteger(value) ? product * value : product),
      1,
    );
    const unit = hourUnits.findLast((length) => number % length === 0);
    // The length of a day in a product of days has the hour in it too.
    if (
      !unit ||
      !(
        number === unit ||
        (values.some((value) => hourUnits.includes(value)) &&
          number % (24 * unit))
      )
    )
      return;
    const hours = factors.filter((_, i) => !Number.isInteger(values[i]));
    const allWhole = (columns) =>
      hours.every(
        (factor, i) => !(assigns && i === 0) && whole(factor, columns),
      );
    if (
      allWhole() ||
      Number.isInteger(constant(node)) ||
      (!assigns && settled(node))
    )
      return;
    const text = [
      ...hours.map((factor) => factor.getText()),
      ...(number === unit ? [] : [number / unit]),
    ].join(" * ");
    const advice =
      unit === 3_600
        ? `For whole seconds write Math.round(${text} * 3600). For milliseconds use hoursToMilliseconds(${text}) from ${sdk}/define and compare it with entryMilliseconds(entry).`
        : `Use hoursToMilliseconds(${text}) from ${sdk}/define and compare it with entryMilliseconds(entry).`;
    return {
      code: "E_HOURS_FRACTION",
      escape: "hours-fraction",
      applies: (_, addon) => !allWhole(wholeNames(addon)),
      says: (id, at) =>
        `${id} multiplies hours by the length of an hour at ${at}.`,
      advice: `The hours can have a fraction, and 8.2 * 3600000 is 29519999.999999996, so an entry of exactly 8 h 12 min compares wrong. ${advice} If the number is always whole or is no number of hours, write a // hours-fraction: <reason> comment above the line.`,
    };
  }

  /** Each call in the project's code of one of its own functions. */
  function callsTo(called) {
    const found = [];
    const look = (node) => {
      if (
        ts.isCallExpression(node) &&
        checker.getResolvedSignature(node)?.declaration === called
      )
        found.push(node);
      ts.forEachChild(node, look);
    };
    for (const file of program.getSourceFiles()) if (own(file)) look(file);
    return found;
  }
  /**
   * The functions that an argument can hold, through names and through the parameter of a function of the project.
   * `undefined` in the list is a value that the code does not show.
   */
  function functionsOf(input, seen = new Set()) {
    const node = input && inner(input);
    if (!node || seen.has(node)) return [undefined];
    seen.add(node);
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node))
      return [node];
    if (!ts.isIdentifier(node)) return [undefined];
    let symbol = checker.getSymbolAtLocation(node);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias)
      symbol = checker.getAliasedSymbol(symbol);
    const declaration = symbol?.valueDeclaration;
    if (!declaration || !own(declaration)) return [undefined];
    if (ts.isFunctionDeclaration(declaration)) return [declaration];
    if (ts.isVariableDeclaration(declaration) && isConst(declaration))
      return functionsOf(declaration.initializer, seen);
    if (!ts.isParameter(declaration)) return [undefined];
    const index = declaration.parent.parameters.indexOf(declaration);
    const calls = callsTo(declaration.parent);
    return calls.length
      ? calls.flatMap((call) =>
          functionsOf(call.arguments[index], new Set(seen)),
        )
      : [undefined];
  }
  const isRead = (operation) => rows.get(operation)?.method === "GET";
  /**
   * The write functions that an argument can hold. A function that only calls another one, as `() => send()` does, stands
   * for that one. `undefined` in the list is a write that the code does not show, such as the method of an object that
   * only an interface describes.
   */
  function writesOf(input, seen = new Set()) {
    return functionsOf(input).flatMap((write) => {
      if (!write || seen.has(write)) return [write];
      seen.add(write);
      if (!callsOf(write).every(({ operation }) => isRead(operation)))
        return [write];
      const behind = [];
      const look = (node) => {
        const declaration =
          ts.isCallExpression(node) &&
          checker.getResolvedSignature(node)?.declaration;
        if (declaration && own(declaration) && !declaration.body)
          behind.push(node.expression);
        ts.forEachChild(node, look);
      };
      look(write.body);
      return behind.length
        ? behind.flatMap((callee) => writesOf(callee, seen))
        : [write];
    });
  }
  /** Whether a write function builds something from the record that it gets. The ID alone is no content. */
  function usesRecord(write) {
    const parameter = write?.parameters[0];
    if (!parameter) return false;
    let used = false;
    const look = (node) => {
      if (ts.isIdentifier(node)) {
        const symbol = ts.isShorthandPropertyAssignment(node.parent)
          ? checker.getShorthandAssignmentValueSymbol(node.parent)
          : checker.getSymbolAtLocation(node);
        const declared = symbol?.valueDeclaration;
        const access = node.parent;
        used ||=
          Boolean(declared) &&
          ts.findAncestor(declared, (item) => item === parameter) !==
            undefined &&
          !(ts.isPropertyAccessExpression(access) && access.name.text === "id");
      }
      ts.forEachChild(node, look);
    };
    look(write.body);
    return used;
  }
  /**
   * Tells of an operation whether it reads the record that an update changes, by its ID or in the list that holds it. It
   * says `undefined` for a read of records of that kind which can be another one.
   */
  function readerOf(update) {
    const { path } = rows.get(update);
    // The update of a part of a record ends with the name of the part: /projects/{projectId}/memberships.
    const record = path.replace(/(\{\w+\})\/[\w-]+$/, "$1");
    const paths = [path, record, record.replace(/\/\{\w+\}$/, "")];
    const isExact = (row) => row?.method === "GET" && paths.includes(row.path);
    // Clockify has no read of one assignment, so each read of assignments can give the record.
    const other = catalog.some(isExact) ? undefined : true;
    const [service] = update.split(".");
    return (operation) => {
      const row = rows.get(operation);
      if (isExact(row)) return true;
      return row?.method === "GET" && operation.startsWith(`${service}.`)
        ? other
        : false;
    };
  }

  /** The functions of the project that `read` in the options of writeOnce can be. */
  function readFunctions(options) {
    const declared = checker
      .getTypeAtLocation(options)
      .getProperty("read")?.valueDeclaration;
    if (!declared || !own(declared)) return [];
    if (ts.isMethodDeclaration(declared)) return [declared];
    if (ts.isPropertyAssignment(declared))
      return functionsOf(declared.initializer);
    const held =
      ts.isShorthandPropertyAssignment(declared) &&
      checker.getShorthandAssignmentValueSymbol(declared)?.valueDeclaration;
    if (!held) return [];
    return ts.isFunctionDeclaration(held)
      ? [held]
      : functionsOf(held.initializer);
  }
  /** A Clockify call that runs between the last read of the record and its update. */
  function callBetween(read, write, operation) {
    return betweenReadAndSave(
      { ts, checker, own, callsOf },
      { read, write, save: operation, reads: readerOf(operation) },
    );
  }

  /** The name of the helper that a declaration is, when it is one that sends a write again. */
  function resenderOf(declaration) {
    const name = declaration?.name?.getText?.();
    const from = name && packageOf(declaration.getSourceFile().fileName);
    return Object.hasOwn(resenders, from ?? "") &&
      resenders[from].includes(name)
      ? name
      : undefined;
  }
  /** An update that replaces a record, sent again after a pause with the body from before the pause. */
  function staleResend(node, declaration) {
    if (!ts.isCallExpression(node) || !node.arguments.length) return;
    const name = resenderOf(declaration);
    if (!name) return;
    const options = node.arguments[1];
    const read =
      name === "writeOnce" &&
      options &&
      checker.getTypeAtLocation(options).getProperty("read");
    const use = `Use writeOnce((current) => …, { read }) from ${sdk}/define: read runs before each send and returns the record, or undefined when it no longer needs the write. Build the body from current.`;
    for (const write of writesOf(node.arguments[0])) {
      const sent = callsOf(write ?? node.arguments[0]).map(
        ({ operation }) => operation,
      );
      const operation = sent.find((item) => replacing.has(item));
      if (!write && (sent.every(isRead) || (operation && read)))
        return {
          code: "E_STALE_RESEND",
          escape: "stale-resend",
          says: (id, at) =>
            `${id} gives ${name} a write at ${at} that the check cannot follow, so an update could be sent again with an old body.`,
          advice: `Write the function where ${name} is called, or give it by the name of a function of the project. If it sends no update, write a // stale-resend: <reason> comment above the line.`,
        };
      if (!operation) continue;
      // A write function that reads the record itself does so before every send.
      if (sent.some(readerOf(operation)) || (read && usesRecord(write))) {
        const between = (read ? readFunctions(options) : [undefined])
          .map((from) => callBetween(from, write, operation))
          .find(Boolean);
        if (!between) continue;
        return {
          code: "E_STALE_RESEND",
          operation,
          says: (id, at) =>
            `${id} calls ${between.operation} at ${between.at} after it read the record that ${name} saves at ${at}. That call can wait most of a minute after a 429, and ${operation} then puts back every field as it was before a change that a person made meanwhile. Read the record last, after every other call that the save needs. When such a call needs a value of the record, read the record once more after it.`,
        };
      }
      return {
        code: "E_STALE_RESEND",
        operation,
        says: (id, at) =>
          `${id} sends ${operation} through ${name} at ${at} with a body from before the call. ${read ? "It has a read, but the write does not use the record that read returns. " : ""}After a 429 the send can wait most of a minute, and the old body then overwrites what a person changed meanwhile. ${use}`,
      };
    }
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

  /** Whether the code of the project holds a text. A type that lists it does nothing when the add-on runs. */
  function holds(text) {
    const look = (node) =>
      !ts.isTypeNode(node) &&
      ((ts.isStringLiteralLike(node) && node.text === text) ||
        Boolean(ts.forEachChild(node, look)));
    return program.getSourceFiles().some((file) => own(file) && look(file));
  }
  /** A stop whose answer can say that another timer ended, in a project that never looks for that answer. */
  function otherStopped(declaration) {
    if (
      declaration?.name?.getText?.() !== "stopTimer" ||
      packageOf(declaration.getSourceFile().fileName) !== sdk ||
      holds("other-stopped")
    )
      return;
    return {
      code: "E_OTHER_STOPPED",
      escape: "other-stopped",
      says: (id, at) =>
        `${id} stops a timer at ${at}, and no code looks for the answer "other-stopped".`,
      advice:
        'The stop names a person and no timer. When the person starts another timer directly before it, Clockify ends that one, and they do not know. Tell them: if (stopped.status === "other-stopped"), the timer in stopped.entry has ended. When nobody can start a timer in that moment, write a // other-stopped: <reason> comment above the line.',
    };
  }

  return {
    hoursProduct,
    staleResend,
    unnamedCall,
    otherStopped,
    callsTo,
    resenderOf,
  };
}
