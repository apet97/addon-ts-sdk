import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { writeChecks } from "./bare-writes.mjs";
import { bodyFindings } from "./body-fields.mjs";
import { loadTypeScript } from "./project-tools.mjs";
import {
  client,
  compileSpec,
  helperManifest,
  helpersFor,
  packageAround,
  peer,
  sdk,
} from "./compile.mjs";
import { compilerHost } from "./compiler-host.mjs";
import { decisionReadings } from "./decision-readings.mjs";
import { decisionPoints } from "./decisions.mjs";
import { deliveryFindings } from "./delivery-check.mjs";
import { expenseChecks } from "./expense-units.mjs";
import { pageChecks } from "./first-pages.mjs";
import { droppedStart, onSchedule } from "./job-starts.mjs";
import { olderTimers } from "./older-timers.mjs";
import {
  outsideFinding,
  namesOwnFiles,
  outsideReader,
  readFinding,
} from "./outside-calls.mjs";
import { pageFindings } from "./page-checks.mjs";
import { replacingOperations, updateChecks } from "./partial-updates.mjs";
import { isChoice, resourceFlow } from "./resource-flow.mjs";
import { rowFindings } from "./row-scope.mjs";
import { clientless, givesReason, refuse } from "./schema.mjs";
import { storedTables } from "./stored-tables.mjs";
import { handlerStubs, logicSlots } from "./stubs.mjs";
import {
  bare,
  elementName,
  givenValue,
  memberName,
  returned,
  wraps,
} from "./syntax.mjs";
import { personStatus, personStatusRead } from "./person-status.mjs";
import { timeChecks } from "./time-checks.mjs";
import { timeText, timeTextAdvice } from "./time-text.mjs";
import { valueReader } from "./values.mjs";
import { decisionAdvice, wideWindow, zoneSources } from "./viewer-zone.mjs";
import { workerGlobals } from "./worker-globals.mjs";

const handlers = "src/handlers/";
/** The SDK's helper that reads time entries. The other helpers for the same list belong to the client. */
const kitEntryReader = "timeEntriesIn";

/** The argument that holds the time zone in each day helper of the kit and of the client. */
const zoneArgument = {
  days: 2,
  dayWindow: 2,
  startOfDayIn: 1,
  localPeriod: 1,
  clockHourIn: 2,
};
/** The day helpers that give an object whose start and end are each the start of a local day. */
const dayWindows = ["days", "dayWindow", "localPeriod"];
/** The Date methods that move a time by the days or hours of UTC or of the process. */
const daySetter =
  /^set(?:UTC)?(?:FullYear|Month|Date|Hours|Minutes|Seconds|Milliseconds)$/;
/** The findings about one expression that a `// <escape>: <reason>` comment above it accepts. */
const rawReads = {
  E_RAW_CLOCK: {
    escape: "raw-clock",
    does: (what) => `reads the process's clock with ${what}`,
    advice:
      "The tests run the add-on at the dates they choose, such as a week start or a daylight-saving change, only through the handler's clock. Use ctx.now() instead, and give library code the time as an argument.",
  },
  E_ROUNDED_AMOUNT: {
    escape: "rounded-amount",
    does: (what) => `reads ${what} of a detailed report row`,
    advice: `Clockify rounds it to a whole minor unit, but it does not round the rows before it adds the total, so a sum of these amounts differs from the total. Use detailedAmount(row, "EARNED", "EARNED") from ${client}/reports instead (COST or PROFIT for the other amounts), and round only what you show.`,
  },
  E_REPORT_ROW_ID: {
    escape: "report-row-id",
    does: (what) => `reads id of ${what}`,
    advice: `Clockify's reports send no id, so it is always undefined. The ID stands in _id: write String(group._id ?? "") for a group of a summary report, where an empty text is the group without a client, project or task. Use detailedRowId(row) from ${client}/reports for a row of a detailed or expense report.`,
  },
  E_RAW_DAY_HOUR: {
    escape: "raw-day-hour",
    does: (what) => `moves the start of a local day with ${what}`,
    advice: `A day with a clock change has 23 or 25 hours, so the result is another clock hour or another day. Use clockHourIn(day, hour, timeZone) from ${sdk}/define for a clock hour, and the start of the later day for a number of days.`,
  },
  E_PERSON_STATUS: personStatusRead,
  E_RAW_CSV: {
    escape: "raw-csv",
    does: (what) => `writes a CSV file itself (${what})`,
    advice: `A spreadsheet runs a text that starts with =, +, - or @ as a formula, and every member of a workspace can write one in Clockify. Return csv(header, rows) from ${sdk}/define, which makes it text.`,
  },
};
/** What each type of a report row stands for. None of the 8,000 recorded rows has an `id`. */
const reportRows = {
  GroupOneDto: "a group of a summary report",
  TimeEntryDto: "a detailed report row",
  ExpenseReportDtoV1: "an expense report row",
};
/** The finding for a time as text that the code turns into a number. No comment accepts it: it is never right. */
const textAsNumber = (what) =>
  what && {
    code: "E_TIME_TEXT",
    what,
    advice: timeTextAdvice,
    says: (id, at) =>
      `${id} turns a time that is text into a number with ${what} at ${at}.`,
  };
/** The finding for an expression that does one of these. `what` is the part of the code that shows it. */
function rawRead(code, what) {
  if (!what) return;
  const { does, ...about } = rawReads[code];
  return {
    code,
    what,
    ...about,
    says: (id, at) => `${id} ${does(what)} at ${at}.`,
  };
}
/** What a handler does when its code shows one reading of a decision, for the finding. */
const readings = {
  "period.timeZone": {
    viewer: "reads a period in the viewer's time zone",
    token:
      "takes the time zone from the viewer's token, which names none for a workspace owner, so that the owner gets UTC,",
    fixed: "reads a period in a time zone written in the code",
  },
  "period.entryTypes": {
    work: "reads only entries of the type REGULAR",
    all: "reads entries of every type",
    chosen: "reads a list of entry types",
  },
  "period.runningTimers": {
    skipped: "reads finished entries only",
    counted: "counts a timer that still runs",
  },
  "period.weekStart": {
    monday: "starts each week on Monday",
    sunday: "starts each week on Sunday",
    fixed: "starts each week on a day written in the code",
    profile: "starts a week on the day in the viewer's profile",
  },
  "period.rounding": {
    exact: "reads durations without rounding",
    clockify: "rounds each duration by the rule of the workspace",
  },
  "records.archivedProjects": {
    "active-only": "leaves out the time on archived projects",
    "archived-only": "reads the time on archived projects only",
  },
};
/** The helpers of the kit that read a person's entries and still give no running timer to the code. */
const withoutTimers = [kitEntryReader, "stopTimer"];
const timerReads = ["timeEntries.listForUser", "timeEntries.listInProgress"];
/** The reports of time. No running timer is in one: the recorded reports beside a timer are empty. */
const timeReports = ["reports.detailed", "reports.summary", "reports.weekly"];
/** The events that bring a time entry or a timer to the add-on. */
const entryEvent = /^(?:NEW_)?TIME(?:R|_ENTRY)_?/;
/** The operations that read time entries. */
const entryReads = /^(?:timeEntries\.(?:get|list)|reports\.)/;

/** What a finding adds when the comment that could accept it has no reason. */
const noReason = (escape) =>
  ` The ${escape} comment above gives no reason. Write one after the colon.`;

/** What code, or a part of the spec, shows about a decision. */
const shows = (id, decision, reading, how, at) =>
  `${id} ${readings[decision][reading]}${at ? ` at ${at}` : ""} (${how})`;

/** The finding for another reading than the recorded choice. */
function contradicted(id, decision, reading, how, choice, at) {
  const { label } = decisionPoints
    .find((point) => point.id === decision)
    .options.find((option) => option.id === choice);
  return {
    code: "E_DECISION_CONTRADICTED",
    item: id,
    decision,
    ...(at && { at }),
    message: `${shows(id, decision, reading, how, at)}, but decisions.${decision} in addon.spec.json is \`${choice}\`: ${label} ${decisionAdvice[decision]?.[choice] ?? "Change the code."} If the decision is wrong, change it and have the new proposal approved.`,
  };
}

/** Ask a question about a file or a type once. The walk through the code asks the same ones again for each name. */
function once(answer) {
  const answers = new Map();
  return (item) => {
    if (!answers.has(item)) answers.set(item, answer(item));
    return answers.get(item);
  };
}

/** What the code does with the whole client where the walk does not follow it. */
const handsOn = "hands on";
/** A comment that accepts something: `raw-clock: the log needs the real time`. */
const commentTag = /^([\w-]+):(.*)$/;

/**
 * Find the Clockify operations that code in src reaches, through helpers, aliases and casts.
 * Walks the TypeScript program from a node and follows each declaration in src that it references. A call of
 * a function from a package counts as the operations that the package's helper-operations.json lists for it.
 * With `library`, src is a helper package itself: a function parameter can hold the client, typed by shape,
 * and an operation reached only inside a branch is one the code may call.
 */
function analyse(ts, directory, catalog, library = false) {
  const config = ts.getParsedCommandLineOfConfigFile(
    join(directory, "tsconfig.json"),
    {},
    { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} },
  );
  const src = resolve(directory, "src") + sep;
  const options = { ...config?.options, noEmit: true };
  const located = (name) =>
    ts.resolveModuleName(name, join(src, "index.ts"), options, ts.sys)
      .resolvedModule;
  // Without the SDK's types every client call is untyped, so the check could prove nothing.
  const types = library || located(sdk + "/define");
  const scopes = located(client + "/addon-scopes");
  if (!types || !scopes) return;
  const sdkPackage = packageAround(
    realpathSync(scopes.resolvedFileName),
    client,
  );
  if (!sdkPackage)
    refuse("E_SPEC_PEER", client, `Install ${client} in the project.`);
  const sdkRoot = sdkPackage.folder + sep;
  const manifests = new Map();
  /** The helper manifest that a package exports, found as the project resolves the package. */
  const manifestOf = (name) => {
    if (!manifests.has(name))
      manifests.set(name, helperManifest(name, directory));
    return manifests.get(name);
  };
  // Without it a helper's calls are invisible, and so is the list of operations with a wall-clock window.
  const sdkManifest =
    manifestOf(client) ??
    refuse(
      "E_SPEC_PEER",
      `${client}/helper-operations.json`,
      `This build of ${client} does not say which operations its helpers call. Install a build that exports helper-operations.json.`,
    );
  const windows = library ? {} : (sdkManifest.wallClockWindows ?? {});
  const program = ts.createProgram({
    rootNames: (config?.fileNames ?? []).filter((name) =>
      resolve(name).startsWith(src),
    ),
    options,
    host: compilerHost(ts, directory, options),
  });
  const checker = program.getTypeChecker();
  const known = new Set(catalog.map((row) => row.operation));
  const resources = new Set(
    [...known].map((operation) => operation.split(".")[0]),
  );
  const methods = new Set(
    [...known].map((operation) => operation.split(".")[1]),
  );
  const ownFile = once(
    (file) => resolve(file.fileName).startsWith(src) && !file.isDeclarationFile,
  );
  const own = (node) => ownFile(node.getSourceFile());
  const where = (node) => {
    const file = node.getSourceFile();
    const { line } = file.getLineAndCharacterOfPosition(node.getStart());
    return `${relative(directory, file.fileName).split(sep).join("/")}:${line + 1}`;
  };
  const filesOf = (type) =>
    (type.symbol?.declarations ?? []).map(
      (declaration) => declaration.getSourceFile().fileName,
    );
  const isOfClient = (type) =>
    filesOf(type).some((file) => resolve(file).startsWith(sdkRoot));
  /**
   * Whether a type is a call of the client. The kit gives the calls of `ctx.clockify` a type of its own, without the
   * options that change nothing there. Such a call still answers with the client's promise.
   */
  function isClientFn(type) {
    const calls = type.getCallSignatures();
    if (!calls.length || isOfClient(type)) return calls.length > 0;
    return (
      filesOf(type).some((file) => packageOf(file) === sdk) &&
      calls.some((call) => isOfClient(call.getReturnType()))
    );
  }
  const member = (type, name, node) => {
    const property = type?.getProperty(name);
    return property && checker.getTypeOfSymbolAtLocation(property, node);
  };
  const isResource = once((type) =>
    type
      .getProperties()
      .some((property) => isClientFn(checker.getTypeOfSymbol(property))),
  );
  /** Whether a type is a resource of the client: its own type, `Pick` and such of it, or a choice of several. */
  const isClientResource = (type, node) =>
    type.isUnion()
      ? type.types.some((part) => isClientResource(part, node))
      : type
          .getProperties()
          .some(
            (property) =>
              methods.has(property.name) &&
              isClientFn(checker.getTypeOfSymbolAtLocation(property, node)),
          ) &&
        ((type.symbol?.declarations ?? []).some((declaration) =>
          [sdk, client].includes(
            packageOf(declaration.getSourceFile().fileName),
          ),
        ) ||
          (type.aliasTypeArguments ?? []).some((part) =>
            isClientResource(part, node),
          ));
  /** The resources that the current walk passes to functions of the project. */
  let flow;
  /**
   * The resources that an expression can hold: the name and type of each one that the code names, and whether it can
   * hold one that the code does not name.
   */
  function resourcesOf(input, seen = new Set()) {
    const node = bare(ts, input);
    const both = (one, other) => {
      const [a, b] = [resourcesOf(one, seen), resourcesOf(other, seen)];
      return {
        named: [...a.named, ...b.named],
        unnamed: a.unnamed || b.unnamed,
      };
    };
    if (ts.isConditionalExpression(node))
      return both(node.whenTrue, node.whenFalse);
    if (ts.isBinaryExpression(node) && isChoice(ts, node))
      return both(node.left, node.right);
    const key = memberName(ts, node);
    if (key !== undefined) {
      const type = member(
        checker.getTypeAtLocation(bare(ts, node.expression)),
        key,
        node,
      );
      if (type && isResource(type)) return one(key, type, node);
      // A cast or a narrower type hides the resource. The name still says which operation runs.
      return isWorkspace(node.expression)
        ? one(key, undefined, node)
        : unnamed(node);
    }
    if (!ts.isIdentifier(node)) return unnamed(node);
    if (seen.has(node)) return { named: [], unnamed: false };
    seen.add(node);
    const declaration = declarationOf(node);
    if (!declaration) return unnamed(node);
    const found = checker.getTypeAtLocation(node);
    const type = isResource(found) ? found : undefined;
    const typed = ({ named, ...held }) => ({
      ...held,
      named: named.map(({ name }) => ({ name, type })),
    });
    if (ts.isParameter(declaration))
      return typed(passedFor(declaration, node, seen));
    if (
      ts.isBindingElement(declaration) &&
      ts.isObjectBindingPattern(declaration.parent)
    )
      return declaration.dotDotDotToken
        ? typed(resourcesOfPattern(declaration.parent, seen))
        : elementOf(declaration, type, node);
    if (
      ts.isVariableDeclaration(declaration) &&
      declaration.initializer &&
      (type || !library)
    ) {
      const from = resourcesOf(declaration.initializer, seen);
      if (from.named.length || from.unnamed) return typed(from);
    }
    return unnamed(node);
  }
  /** What an expression holds when the code does not name it: perhaps a resource, by its type. */
  const unnamed = (node) => ({
    named: [],
    unnamed:
      !library && isClientResource(checker.getTypeAtLocation(node), node),
  });
  const one = (name, type, node) =>
    library || resources.has(name)
      ? { named: [{ name, type }], unnamed: false }
      : unnamed(node);
  /**
   * The resources that a parameter holds: those that the calls pass and those of its default. The type of a parameter
   * can describe the resource by shape, so the calls say which resource it is.
   */
  function passedFor(parameter, node, seen) {
    const from = parameter.initializer
      ? resourcesOf(parameter.initializer, seen)
      : { named: [], unnamed: false };
    return {
      named: [
        ...flow.names(parameter).map((name) => ({ name })),
        ...from.named,
      ],
      unnamed:
        from.unnamed ||
        (!flow.isBound(parameter) &&
          !from.named.length &&
          unnamed(node).unnamed),
    };
  }
  /** The resource that an element of an object pattern takes from the client, as in `const { tasks } = ctx.clockify`. */
  function elementOf(element, type, node) {
    const name = elementName(ts, element);
    return name !== undefined &&
      (type || (!library && isWorkspacePattern(element.parent)))
      ? one(name, type, node)
      : unnamed(node);
  }
  /** The resources whose operations an object pattern takes, as in `const { get } = ctx.clockify.timeEntries`. */
  function resourcesOfPattern(pattern, seen = new Set()) {
    const owner = pattern.parent;
    if (ts.isParameter(owner)) return passedFor(owner, pattern, seen);
    if (ts.isVariableDeclaration(owner))
      return owner.initializer
        ? resourcesOf(owner.initializer, seen)
        : unnamed(pattern);
    if (!ts.isObjectBindingPattern(owner.parent)) return unnamed(pattern);
    const type = checker.getTypeAtLocation(pattern);
    return elementOf(owner, isResource(type) ? type : undefined, pattern);
  }
  /** The declaration of the variable, parameter or pattern element that a name stands for. */
  function declarationOf(name) {
    const symbol = ts.isShorthandPropertyAssignment(name.parent)
      ? checker.getShorthandAssignmentValueSymbol(name.parent)
      : checker.getSymbolAtLocation(name);
    return symbol?.valueDeclaration ?? symbol?.declarations?.[0];
  }
  const isWorkspaceType = once(
    (type) =>
      /\bBridgeWorkspace</.test(checker.typeToString(type)) ||
      type
        .getProperties()
        .some((property) => isResource(checker.getTypeOfSymbol(property))),
  );
  /** The resources that a type of the project describes by shape, as in `{ tags: { list(…): Promise<…> } }`. */
  const shapedResources = once((type) =>
    type.flags & ts.TypeFlags.Any
      ? []
      : type.getProperties().filter(
          (property) =>
            resources.has(property.name) &&
            (property.declarations ?? []).some(own) &&
            checker
              .getTypeOfSymbol(property)
              .getProperties()
              .some(({ name }) => methods.has(name)),
        ),
  );
  /** Whether a type says nothing about its value: `any` or `unknown`. */
  const saysNothing = (type) =>
    Boolean(type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown));
  /** Whether a member with this name and type is the client: `clockify` of a context, also when the type has only a shape or says nothing. */
  const isNamedClient = (name, type) =>
    !library &&
    name === "clockify" &&
    (saysNothing(type) || shapedResources(type).length > 0);
  function isWorkspace(node, seen = new Set()) {
    const target = bare(ts, node);
    const type = checker.getTypeAtLocation(target);
    if (isWorkspaceType(type)) return true;
    const key = memberName(ts, target);
    if (isNamedClient(key, type)) return true;
    // `this.api` of `constructor(private api: Api)` is the parameter.
    const declaration = ts.isIdentifier(target)
      ? declarationOf(target)
      : ts.isPropertyAccessExpression(target)
        ? checker.getSymbolAtLocation(target.name)?.valueDeclaration
        : undefined;
    if (!declaration) return false;
    if (ts.isBindingElement(declaration))
      return isNamedClient(elementName(ts, declaration), type);
    // The type of a variable can hide the client, as in `const api = ctx.clockify as unknown as Api`.
    if (!library && ts.isVariableDeclaration(declaration)) {
      if (!declaration.initializer || seen.has(declaration)) return false;
      seen.add(declaration);
      return isWorkspace(declaration.initializer, seen);
    }
    return (
      ts.isParameter(declaration) && (library || flow.isClient(declaration))
    );
  }
  /** Whether the client goes to a place with a type of the project that says only its shape, so that nothing there names the client. */
  function hidesClient(node) {
    if (library || !flow.leaves(node) || !isWorkspace(node)) return false;
    let child = node;
    while (wraps(ts, child.parent)) child = child.parent;
    const { parent } = child;
    // The package of a function that is not the project's lists what it calls.
    if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) return false;
    if (
      (ts.isPropertyAssignment(parent) && parent.name.text === "clockify") ||
      (ts.isShorthandPropertyAssignment(parent) && node.text === "clockify") ||
      (ts.isBinaryExpression(parent) &&
        memberName(ts, parent.left) === "clockify")
    )
      return false;
    const type = checker.getContextualType(child);
    return (
      type !== undefined &&
      !isWorkspaceType(type) &&
      shapedResources(type).length > 0
    );
  }
  /** Whether an object pattern takes resources from the client, as in `const { timeEntries } = ctx.clockify`. */
  const isWorkspacePattern = ({ parent }) =>
    ts.isVariableDeclaration(parent) && parent.initializer
      ? isWorkspace(parent.initializer)
      : (ts.isParameter(parent) && flow.isClient(parent)) ||
        isWorkspaceType(checker.getTypeAtLocation(parent.name)) ||
        (ts.isBindingElement(parent) &&
          isNamedClient(
            elementName(ts, parent),
            checker.getTypeAtLocation(parent.name),
          ));
  /** Whether `clockify` of this object is the client, or a name that its type does not have, as in `ctx` of a hook without a client. */
  function isClientOf(owner, node) {
    if (owner.flags & ts.TypeFlags.Any) return false;
    const type = member(owner, "clockify", node);
    return !type || isWorkspaceType(type) || isNamedClient("clockify", type);
  }
  const packages = new Map();
  /** The name of the package that holds a file. */
  const packageOf = (file) => {
    const folder = dirname(file);
    if (!packages.has(folder)) packages.set(folder, packageAround(file)?.name);
    return packages.get(folder);
  };
  /** The name of a helper function and what the manifest of its package lists for it, or undefined. */
  function helper(declaration) {
    const name = declaration.name ?? declaration.parent?.name;
    if (!name || !ts.isIdentifier(name)) return;
    const from = packageOf(declaration.getSourceFile().fileName);
    const helpers = from && manifestOf(from)?.helpers;
    return helpers && Object.hasOwn(helpers, name.text)
      ? { name: name.text, ...helpers[name.text] }
      : undefined;
  }
  /** Whether a node runs only for some inputs: inside a branch of `if`, `switch`, `?:`, `&&`, `||` or `??`. */
  function inBranch(node) {
    for (let child = node; child.parent; child = child.parent) {
      const parent = child.parent;
      if (
        (ts.isIfStatement(parent) && child !== parent.expression) ||
        (ts.isConditionalExpression(parent) && child !== parent.condition) ||
        ts.isCaseClause(parent) ||
        ts.isDefaultClause(parent) ||
        (ts.isBinaryExpression(parent) &&
          child === parent.right &&
          isChoice(ts, parent))
      )
        return true;
    }
    return false;
  }
  const timeAsNumber = timeText(ts, checker);
  const zones = zoneSources({ ts, checker, packageOf, bare, sourcesOf });
  /** The keys that a spread adds: those of its type, or `undefined` when the type can hold any key. */
  function spreadKeys(expression) {
    const type = checker.getTypeAtLocation(expression);
    const keys = [];
    for (const part of type.isUnion() ? type.types : [type]) {
      if (part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)) continue;
      if (
        !(part.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)) ||
        checker.getIndexInfosOfType(part).length
      )
        return [undefined];
      for (const property of checker.getPropertiesOfType(part))
        keys.push(property.name);
    }
    return keys;
  }
  /**
   * The request keys of a direct call, or undefined when the code does not show the request. The request is the
   * call's first argument. When a pager of the kit or the SDK gets the operation as a value, as in
   * `listAll(ctx.clockify.timeEntries.listForUser, { userId })`, the request is the argument after it. A call
   * without a request has no keys. A computed key is `undefined` in the list, since it can be any key.
   */
  function requestKeys(access) {
    let callee = access;
    while (wraps(ts, callee.parent)) callee = callee.parent;
    const call = callee.parent;
    if (!ts.isCallExpression(call)) return;
    let argument = call.arguments[0];
    if (call.expression !== callee) {
      const pager = checker.getResolvedSignature(call)?.declaration;
      const from = pager && packageOf(pager.getSourceFile().fileName);
      if (!from || !manifestOf(from)) return;
      argument = call.arguments[call.arguments.indexOf(callee) + 1];
    }
    if (!argument) return [];
    const request = bare(ts, argument);
    if (!ts.isObjectLiteralExpression(request)) return;
    return request.properties.flatMap((property) =>
      ts.isSpreadAssignment(property)
        ? spreadKeys(property.expression)
        : property.name &&
            (ts.isIdentifier(property.name) ||
              ts.isStringLiteralLike(property.name))
          ? [property.name.text]
          : [undefined],
    );
  }
  /** The reason in a `// <tag>: <reason>` comment above a node or above its statement, empty when it gives none. */
  function escapeReason(node, tag) {
    const file = node.getSourceFile();
    const starts = file.getLineStarts();
    let statement = node;
    while (statement.parent && !ts.isStatement(statement))
      statement = statement.parent;
    for (const start of [node.getStart(), statement.getStart()]) {
      let { line } = file.getLineAndCharacterOfPosition(start);
      // Several comments can stand above one call, and a reason can go on in the lines below its tag.
      for (let rest = ""; line > 0; line--) {
        const above = file.text.slice(starts[line - 1], starts[line]).trim();
        if (!above.startsWith("//")) break;
        const text = above.slice(2).trim();
        const found = commentTag.exec(text);
        if (found?.[1] === tag) {
          const reason = `${found[2].trim()} ${rest}`.trim();
          return givesReason(reason) ? reason : "";
        }
        rest = found ? "" : `${text} ${rest}`.trim();
      }
    }
  }
  /** Whether a name is the built-in one, not a declaration of the project. */
  const builtIn = (node, name) =>
    ts.isIdentifier(node) &&
    node.text === name &&
    !(checker.getSymbolAtLocation(node)?.declarations ?? []).some(own);
  /** The type of a report row that the client gives a node, such as `TimeEntryDto`, a time entry of the detailed report. */
  const reportRow = (node) => {
    const type = checker.getTypeAtLocation(bare(ts, node));
    return (type.isUnion() ? type.types : [type]).find(
      ({ symbol }) =>
        Object.hasOwn(reportRows, symbol?.name ?? "") &&
        symbol.declarations?.some((item) =>
          resolve(item.getSourceFile().fileName).startsWith(sdkRoot),
        ),
    )?.symbol.name;
  };
  const isReportRow = (node) => reportRow(node) === "TimeEntryDto";
  /** The field that a node reads and what it reads it from: `row.amount` or `const { amount } = row`. */
  const fieldRead = (node) =>
    ts.isBindingElement(node)
      ? [elementName(ts, node), node.parent]
      : [memberName(ts, node), node.expression];
  /** How a node reads the rounded amount of a detailed report row, if it does. */
  function roundedAmount(node) {
    const [name, row] = fieldRead(node);
    return name === "amount" && isReportRow(row) ? name : undefined;
  }
  /**
   * Whether the code takes `_id` of the same row where `id` is missing: `row._id ?? row.id`, a choice between the two,
   * `{ id = row._id }`, or a pattern with both. A comparison or an object that only names `_id` beside it does not.
   */
  function takesRealId(node) {
    /** The text of the row, which a pattern does not name in its elements. */
    const row = node.expression && bare(ts, node.expression).getText();
    const reads = (part) =>
      ts.isConditionalExpression(part)
        ? reads(part.whenTrue) || reads(part.whenFalse)
        : (memberName(ts, part) === "_id" &&
            [undefined, bare(ts, part.expression).getText()].includes(row)) ||
          Boolean(ts.forEachChild(part, reads));
    if (ts.isBindingElement(node))
      return (
        Boolean(node.initializer && reads(node.initializer)) ||
        node.parent.elements.some(
          (element) => elementName(ts, element) === "_id",
        )
      );
    const { BarBarToken, QuestionQuestionToken } = ts.SyntaxKind;
    const isPart = (child, { operatorToken, condition }) =>
      operatorToken
        ? [BarBarToken, QuestionQuestionToken].includes(operatorToken.kind)
        : Boolean(condition) && child !== condition;
    let whole = node;
    while (wraps(ts, whole.parent) || isPart(whole, whole.parent))
      whole = whole.parent;
    return reads(whole);
  }
  /** The report row whose `id` a node reads, if it does. */
  function rowId(node) {
    const [name, row] = fieldRead(node);
    const kind = name === "id" && reportRows[reportRow(row)];
    return kind && !takesRealId(node) ? kind : undefined;
  }

  /** The values that the code assigns to a variable after its declaration. */
  const assigned = new Map();
  function assignedTo(declaration) {
    if (ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const) return [];
    const file = declaration.getSourceFile();
    if (!assigned.has(file)) {
      const values = [];
      const collect = (node) => {
        if (
          ts.isBinaryExpression(node) &&
          node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          ts.isIdentifier(node.left)
        )
          values.push([
            checker.getSymbolAtLocation(node.left)?.valueDeclaration,
            node.right,
          ]);
        ts.forEachChild(node, collect);
      };
      collect(file);
      assigned.set(file, values);
    }
    return assigned
      .get(file)
      .flatMap(([target, value]) => (target === declaration ? [value] : []));
  }
  /** The expressions that a name or a call of the project can stand for: what a variable gets, or what a function returns. */
  function sourcesOf(input) {
    const node = bare(ts, input);
    const call = ts.isCallExpression(node);
    let target = call ? bare(ts, node.expression) : node;
    // `lib.weekOf` of `import * as lib` is a name too.
    if (ts.isPropertyAccessExpression(target)) target = target.name;
    if (!ts.isIdentifier(target)) return [];
    let symbol = ts.isShorthandPropertyAssignment(target.parent)
      ? checker.getShorthandAssignmentValueSymbol(target.parent)
      : checker.getSymbolAtLocation(target);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias)
      symbol = checker.getAliasedSymbol(symbol);
    const declaration = symbol?.valueDeclaration;
    if (!declaration || !own(declaration)) return [];
    const value = ts.isVariableDeclaration(declaration)
      ? declaration.initializer
      : declaration;
    if (!call)
      return ts.isVariableDeclaration(declaration)
        ? [...(value ? [value] : []), ...assignedTo(declaration)]
        : [];
    return value && ts.isFunctionLike(value) ? returned(ts, value) : [];
  }
  /** The day helper of the kit or the client that an expression calls, or undefined. */
  function dayHelper(node) {
    if (!ts.isCallExpression(node)) return;
    const declaration = checker.getResolvedSignature(node)?.declaration;
    const name = declaration?.name?.getText();
    if (!name || !Object.hasOwn(zoneArgument, name)) return;
    const from = packageOf(declaration.getSourceFile().fileName);
    return from === sdk || from === client ? name : undefined;
  }
  /** Whether an expression holds the member `name` of a window that a day helper gives. */
  function isDayBound(input, name, seen) {
    const node = bare(ts, input);
    if (seen.has(node)) return false;
    seen.add(node);
    if (dayWindows.includes(dayHelper(node)))
      return name === "start" || name === "end";
    if (ts.isObjectLiteralExpression(node))
      return node.properties.some((item) => {
        const value = givenValue(ts, item, name);
        return value && isDayStart(value, seen);
      });
    return sourcesOf(node).some((item) => isDayBound(item, name, seen));
  }
  /** Whether an expression is the start of a local day: what a day helper gives, as text, a Date or milliseconds. */
  function isDayStart(input, seen = new Set()) {
    const node = bare(ts, input);
    if (seen.has(node)) return false;
    seen.add(node);
    if (dayHelper(node) === "startOfDayIn") return true;
    if (ts.isConditionalExpression(node))
      return (
        isDayStart(node.whenTrue, seen) || isDayStart(node.whenFalse, seen)
      );
    if (ts.isNewExpression(node))
      return (
        builtIn(node.expression, "Date") &&
        node.arguments?.length === 1 &&
        isDayStart(node.arguments[0], seen)
      );
    if (
      ts.isPrefixUnaryExpression(node) &&
      node.operator === ts.SyntaxKind.PlusToken
    )
      return isDayStart(node.operand, seen);
    const key = memberName(ts, node);
    if (key !== undefined) return isDayBound(node.expression, key, seen);
    if (ts.isCallExpression(node)) {
      const callee = bare(ts, node.expression);
      if (ts.isPropertyAccessExpression(callee)) {
        const { expression, name } = callee;
        if (builtIn(expression, "Date") && name.text === "parse")
          return node.arguments.some((item) => isDayStart(item, seen));
        if (name.text === "getTime" || name.text === "valueOf")
          return isDayStart(expression, seen);
      }
      if (builtIn(callee, "Number"))
        return node.arguments.some((item) => isDayStart(item, seen));
    }
    if (ts.isIdentifier(node)) {
      const declaration = declarationOf(node);
      if (
        declaration &&
        ts.isBindingElement(declaration) &&
        ts.isVariableDeclaration(declaration.parent.parent) &&
        declaration.parent.parent.initializer
      )
        return isDayBound(
          declaration.parent.parent.initializer,
          (declaration.propertyName ?? declaration.name).getText(),
          seen,
        );
    }
    return sourcesOf(node).some((item) => isDayStart(item, seen));
  }
  /**
   * Whether an expression is surely a length of time and not an instant: a number written in the code, or a product.
   * The difference of two instants is a length too, so a subtraction is a mistake only when this holds.
   */
  function isLength(input, seen = new Set()) {
    const node = bare(ts, input);
    if (seen.has(node)) return false;
    seen.add(node);
    if (checker.getTypeAtLocation(node).isNumberLiteral()) return true;
    if (ts.isPrefixUnaryExpression(node)) return isLength(node.operand, seen);
    if (ts.isBinaryExpression(node)) {
      const { AsteriskToken, SlashToken, PlusToken, MinusToken } =
        ts.SyntaxKind;
      const { operatorToken, left, right } = node;
      return (
        [AsteriskToken, SlashToken].includes(operatorToken.kind) ||
        ([PlusToken, MinusToken].includes(operatorToken.kind) &&
          isLength(left, seen) &&
          isLength(right, seen))
      );
    }
    const sources = sourcesOf(node);
    return sources.length > 0 && sources.every((item) => isLength(item, seen));
  }
  /** Whether the code writes out less than a second: the end of a day minus 1 ms is its last moment, also at a clock change. */
  function underSecond(input) {
    const type = checker.getTypeAtLocation(bare(ts, input));
    return type.isNumberLiteral() && Math.abs(type.value) < 1_000;
  }
  /** The type of a CSV file, where the code gives it as the content type of an answer. */
  function csvType(node) {
    const named = ts.isPropertyAssignment(node)
      ? [node.name, node.initializer]
      : ts.isCallExpression(node)
        ? node.arguments
        : [];
    const [name, value] = named.map((item) => item.getText());
    return /^["'`]content-type["'`]$/i.test(name) &&
      /^["'`]text\/csv\b/i.test(value)
      ? value.slice(1, -1)
      : undefined;
  }
  /** How a node moves the start of a local day by a length of time, if it does: a sum, a difference, or a call such as setUTCHours. */
  function dayHour(node) {
    const isNumber = (item) =>
      Boolean(checker.getTypeAtLocation(item).flags & ts.TypeFlags.NumberLike);
    if (ts.isBinaryExpression(node)) {
      const { operatorToken, left, right } = node;
      const { PlusToken, PlusEqualsToken, MinusToken, MinusEqualsToken } =
        ts.SyntaxKind;
      const adds = [PlusToken, PlusEqualsToken].includes(operatorToken.kind);
      if (!adds && ![MinusToken, MinusEqualsToken].includes(operatorToken.kind))
        return;
      return isNumber(left) &&
        isNumber(right) &&
        (adds
          ? isDayStart(left) || isDayStart(right)
          : isDayStart(left) && isLength(right) && !underSecond(right))
        ? operatorToken.getText()
        : undefined;
    }
    if (!ts.isCallExpression(node)) return;
    const callee = bare(ts, node.expression);
    return ts.isPropertyAccessExpression(callee) &&
      daySetter.test(callee.name.text) &&
      isDayStart(callee.expression)
      ? callee.name.text
      : undefined;
  }

  const statusOfPerson = personStatus({
    ts,
    checker,
    packageOf,
    files: () => program.getSourceFiles().filter(ownFile),
  });

  /** How a node reads the process's own clock, if it does: `Date.now`, `new Date()` or `performance.timeOrigin`. */
  function clockRead(node) {
    if (ts.isNewExpression(node))
      return builtIn(node.expression, "Date") && !node.arguments?.length
        ? "new Date()"
        : undefined;
    const name = memberName(ts, node);
    if (name === undefined) return;
    if (builtIn(node.expression, "Date") && name === "now") return "Date.now()";
    // A duration from performance.now() alone is no date. Its origin makes it one.
    if (builtIn(node.expression, "performance") && name === "timeOrigin")
      return "performance.timeOrigin";
  }

  /**
   * The reading of a decision that a call of a kit or client helper shows, or undefined when the call shows
   * none. `ctx.days` without a zone and `ctx.timeZone` are the zone of the viewer's token. A zone written as text,
   * and `dayWindow` without a zone (UTC), are a fixed zone.
   */
  function readingOf(call, declaration) {
    const name =
      declaration.name && ts.isIdentifier(declaration.name)
        ? declaration.name.text
        : undefined;
    const from = packageOf(declaration.getSourceFile().fileName);
    if (from !== sdk && from !== client) return;
    if (clientReaderOf(declaration))
      return { decision: "period.entryTypes", reading: "all", how: name };
    const property = (argument, key) => {
      const object = argument && bare(ts, argument);
      return object && ts.isObjectLiteralExpression(object)
        ? object.properties
            .map((item) => givenValue(ts, item, key))
            .find(Boolean)
        : undefined;
    };
    if (name === "timeEntriesIn") {
      const options = call.arguments[2];
      const types =
        options && member(checker.getTypeAtLocation(options), "types", options);
      const written = property(options, "types");
      const element =
        types && checker.getIndexTypeOfType(types, ts.IndexKind.Number);
      const reading =
        types?.isStringLiteral() && types.value === "all"
          ? "all"
          : !element ||
              types.flags & ts.TypeFlags.StringLike ||
              element.flags & ts.TypeFlags.Never
            ? undefined
            : element.isStringLiteral() && element.value === "REGULAR"
              ? "work"
              : "chosen";
      return (
        reading && {
          decision: "period.entryTypes",
          reading,
          how: `timeEntriesIn with types: ${written && !ts.isIdentifier(written) ? written.getText() : checker.typeToString(types)}`,
        }
      );
    }
    if (!Object.hasOwn(zoneArgument, name ?? "")) return;
    const decision = "period.timeZone";
    if (call.arguments.slice(0, zoneArgument[name]).some(zones.isUtcToday))
      return {
        decision,
        reading: "fixed",
        how: `${name} with the date that UTC has now, not dayIn(ctx.now(), timeZone)`,
      };
    if (name === "localPeriod" && zones.takesOnlyDates(call)) return;
    const argument = call.arguments[zoneArgument[name]];
    const given =
      name === "localPeriod" ? property(argument, "timeZone") : argument;
    if (!given) {
      if (name === "days")
        return {
          decision,
          reading: "token",
          how: "ctx.days without a time zone",
        };
      if (name === "dayWindow")
        return {
          decision,
          reading: "fixed",
          how: "dayWindow without a time zone, which is UTC",
        };
      return;
    }
    const source = zones.zoneSource(given);
    return (
      source && {
        decision,
        reading: source.reading,
        how: `${name} with ${source.how}`,
      }
    );
  }

  /** The helper of the Clockify SDK that reads the entries of a period. It always gives the running timers too. */
  function clientReaderOf(declaration) {
    const name = declaration?.name?.getText?.();
    return (name === "entriesStartingIn" || name === "entriesInPeriod") &&
      packageOf(declaration.getSourceFile().fileName) === client
      ? name
      : undefined;
  }

  /** The type of `running` in the options of a `timeEntriesIn`: "boolean" when the code decides it, "none" without one. */
  function timersOf(call, declaration) {
    if (
      declaration?.name?.getText?.() !== kitEntryReader ||
      packageOf(declaration.getSourceFile().fileName) !== sdk ||
      !call.arguments[2]
    )
      return;
    const options = checker.getTypeAtLocation(call.arguments[2]);
    if (options.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return;
    const running = member(options, "running", call.arguments[2]);
    return running ? checker.typeToString(running) : "none";
  }
  /** The reading of a `timeEntriesIn` that leaves out running timers, as it does unless `running` is true. */
  function finishedOnly(call, declaration) {
    const timers = timersOf(call, declaration);
    if (timers !== "false" && timers !== "none") return;
    return {
      decision: "period.runningTimers",
      reading: "skipped",
      how: `${kitEntryReader} ${timers === "false" ? "with running: false" : "without running: true"}`,
    };
  }

  const readOutside = outsideReader({
    ts,
    program,
    checker,
    bare,
    packageOf,
    own,
    packages: { sdk, client },
  });
  /** Whether a name stands for a value that the code uses, not for a re-export or a type. */
  function isValue(node) {
    if (ts.isBindingElement(node)) return false;
    for (
      let parent = node.parent;
      parent && !ts.isBlock(parent);
      parent = parent.parent
    )
      if (ts.isExportDeclaration(parent) || ts.isTypeNode(parent)) return false;
    return true;
  }
  /**
   * Whether a name stands for an object literal of which the code takes only named members, as in `api.read(ctx)` or
   * `const { read } = api`. The walk then follows these members, not the others in the literal.
   */
  function takesMembers(node) {
    if (!ts.isIdentifier(node)) return false;
    let symbol = checker.getSymbolAtLocation(node);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias)
      symbol = checker.getAliasedSymbol(symbol);
    const declaration = symbol?.valueDeclaration;
    if (
      !declaration ||
      !ts.isVariableDeclaration(declaration) ||
      !declaration.initializer
    )
      return false;
    const literal = bare(ts, declaration.initializer);
    if (!ts.isObjectLiteralExpression(literal)) return false;
    let value = node;
    while (wraps(ts, value.parent)) value = value.parent;
    const user = value.parent;
    const names =
      user.expression === value && memberName(ts, user) !== undefined
        ? [memberName(ts, user)]
        : ts.isVariableDeclaration(user) &&
            user.initializer === value &&
            ts.isObjectBindingPattern(user.name)
          ? user.name.elements.map((element) =>
              element.dotDotDotToken ? undefined : elementName(ts, element),
            )
          : [undefined];
    const type = checker.getTypeAtLocation(node);
    // An annotation on the variable makes the member's declaration the one of its type.
    return names.every(
      (name) =>
        name !== undefined &&
        type
          .getProperty(name)
          ?.declarations?.some(({ parent }) => parent === literal),
    );
  }

  const memo = new Map();
  /** The functions whose calls are being listed, so that one that sends itself again ends. */
  const listing = new Set();
  const replacing = !library && replacingOperations(directory);
  const time =
    replacing &&
    timeChecks({
      ts,
      checker,
      directory,
      catalog,
      replacing,
      packageOf,
      program,
      own,
      callsOf(node) {
        if (listing.has(node)) return [];
        listing.add(node);
        const outer = flow;
        try {
          return walk(node, { repeated: true }).calls;
        } finally {
          flow = outer;
          listing.delete(node);
        }
      },
    });
  const values =
    time && valueReader({ ts, checker, sourcesOf, callsTo: time.callsTo });
  const updates =
    time && updateChecks({ ts, checker, replacing, packageOf, values });
  const expenses =
    time && expenseChecks({ ts, values, bodyOf: updates.bodyOf });
  const lists = time && pageChecks({ ts, checker, directory, values });
  const reach = (name) => {
    if (!memo.has(name)) {
      const file = program.getSourceFile(join(directory, name));
      const found = file && walk(file);
      found?.shown.push(...decided.readings(found.nodes));
      memo.set(name, found);
    }
    return memo.get(name);
  };
  const writes =
    time &&
    writeChecks({ ts, checker, program, own, directory, values, time, reach });
  /**
   * What the code reached from a node does. With `repeated`, only what runs each time that the root function runs: a
   * variable from outside the function got its value once, before.
   */
  function walk(root, { repeated = false } = {}) {
    const calls = [];
    const dynamic = [];
    const raw = [];
    const shown = [];
    /** What the code does with each resource that the walk cannot name, by its node. */
    const unfollowed = new Map();
    /** The names of the resources that go where the walk does not follow them, by the node. */
    const left = new Map();
    /** The calls that name an operation on a value whose type is `any`, by the node. The value can be the client. */
    const untyped = new Map();
    flow = resourceFlow(ts, checker, own, (node) => bare(ts, node));
    const outside = [];
    const timing = [];
    /** The places that take the client from a context. */
    const clients = [];
    const note = (finding, node) =>
      finding &&
      timing.push({
        ...finding,
        at: where(node),
        reason: finding.escape && escapeReason(node, finding.escape),
      });
    /** Each walked declaration, and whether it was reached only inside a branch. */
    const visited = new Map();
    const queue = [[root, false]];
    let branch = false;
    const add = (operation, node, { may = false, via } = {}) => {
      if (known.has(operation))
        calls.push({
          operation,
          at: where(node),
          may: may || (library && (branch || inBranch(node))),
          ...(via && { via }),
        });
    };
    /** A call that project code makes itself, which sends a time window unless its request shows none. */
    const direct = (operation, node) => {
      add(operation, node);
      if (time)
        for (const finding of [
          time.unnamedCall(operation),
          updates.partialUpdate(operation, node),
          expenses.expenseInMinorUnits(operation, node),
          lists.firstPage(operation, node),
          writes.bareWrite(operation, node),
        ])
          note(finding, node);
      if (!Object.hasOwn(windows, operation)) return;
      const keys = requestKeys(node);
      const window = keys?.includes("start") || keys?.includes("end");
      if (keys && !window && !keys.includes(undefined)) return;
      raw.push({
        operation,
        at: where(node),
        window: Boolean(window),
        reason: escapeReason(node, "raw-time-window"),
      });
    };
    /** The callees of the helper calls already counted. */
    const counted = new Set();
    const addHelper = (called, node) => {
      const via = called.name;
      for (const operation of called.uses) add(operation, node, { via });
      for (const operation of called.mayUse ?? [])
        add(operation, node, { may: true, via });
    };
    const followSymbol = (found, node) => {
      const symbol =
        found && found.flags & ts.SymbolFlags.Alias
          ? checker.getAliasedSymbol(found)
          : found;
      for (const declaration of symbol?.declarations ?? []) {
        if (!own(declaration)) {
          const called =
            !counted.has(node) && isValue(node) && helper(declaration);
          if (called) addHelper(called, node);
          continue;
        }
        // `lib` in `lib.budgetsOf` stands for one function of its module, which the walk follows by its own name.
        if (
          ts.isSourceFile(declaration) &&
          memberName(ts, node.parent) !== undefined &&
          node.parent.expression === node
        )
          continue;
        const target = ts.isBindingElement(declaration)
          ? ts.walkUpBindingElementsAndPatterns(declaration)
          : declaration;
        if (
          visited.get(target) === false ||
          ts.isParameter(target) ||
          ts.isImportSpecifier(target) ||
          ts.isImportClause(target) ||
          (repeated && settled(target))
        )
          continue;
        queue.push([target, library && (branch || inBranch(node))]);
      }
    };
    /** Whether a variable got its value before the root function runs. */
    const settled = (target) => {
      if (!ts.isVariableDeclaration(target)) return false;
      const { initializer } = target;
      if (initializer && ts.isFunctionLike(bare(ts, initializer))) return false;
      let node = target;
      while (node && !visited.has(node)) node = node.parent;
      return !node;
    };
    /** Follow the value that a name stands for: an identifier, or the text in `a["b"]`. */
    const follow = (node) => {
      if (takesMembers(node)) return;
      followSymbol(
        ts.isShorthandPropertyAssignment(node.parent)
          ? checker.getShorthandAssignmentValueSymbol(node.parent)
          : checker.getSymbolAtLocation(node),
        node,
      );
    };
    /** Walk the function of a parameter again when a later call passes it another resource. */
    const again = (parameter) => {
      let node = parameter.parent;
      while (node && !visited.has(node)) node = node.parent;
      if (!node) return;
      queue.push([node, visited.get(node)]);
      visited.delete(node);
    };
    const visit = (node) => {
      unfollowed.delete(node);
      const seen = !library && readOutside(node);
      if (seen)
        outside.push({
          ...seen,
          at: where(seen.node ?? node),
          reason: seen.escape && escapeReason(node, seen.escape),
          files:
            seen.kind === "variable" &&
            namesOwnFiles(ts, node.getSourceFile(), seen.name),
        });
      // An import runs none of the functions that it names. The code that uses the name does.
      if (ts.isImportDeclaration(node)) return;
      if (time) note(time.hoursProduct(node), node);
      const zone = zones.contextZone(node);
      if (zone) shown.push({ ...zone, at: where(node) });
      if (!library) {
        note(rawRead("E_RAW_CLOCK", clockRead(node)), node);
        note(rawRead("E_ROUNDED_AMOUNT", roundedAmount(node)), node);
        note(rawRead("E_REPORT_ROW_ID", rowId(node)), node);
        note(rawRead("E_RAW_DAY_HOUR", dayHour(node)), node);
        note(rawRead("E_RAW_CSV", csvType(node)), node);
        note(rawRead("E_PERSON_STATUS", statusOfPerson(node)), node);
        note(textAsNumber(timeAsNumber(node)), node);
      }
      const key = memberName(ts, node);
      if (
        key === "clockify" &&
        isClientOf(checker.getTypeAtLocation(bare(ts, node.expression)), node)
      )
        clients.push(where(node));
      if (key !== undefined) {
        const held = resourcesOf(node.expression);
        for (const { name, type } of held.named)
          if (!type || isClientFn(member(type, key, node) ?? type))
            direct(`${name}.${key}`, node);
        if (held.unnamed && methods.has(key))
          unfollowed.set(node, `uses ${key} of`);
        const operation = `${memberName(ts, bare(ts, node.expression))}.${key}`;
        if (
          !library &&
          known.has(operation) &&
          !held.named.length &&
          !held.unnamed &&
          saysNothing(checker.getTypeAtLocation(node))
        )
          untyped.set(node, operation);
        else untyped.delete(node);
        if (ts.isElementAccessExpression(node))
          follow(bare(ts, node.argumentExpression));
      } else if (ts.isElementAccessExpression(node)) {
        const target = bare(ts, node.expression);
        const { named, unnamed } = resourcesOf(target);
        if (
          !ts.isNumericLiteral(node.argumentExpression) &&
          (isWorkspace(target) || named.length || unnamed)
        )
          dynamic.push(where(node));
      } else if (ts.isObjectBindingPattern(node)) {
        const { named, unnamed } = resourcesOfPattern(node);
        const type = checker.getTypeAtLocation(node);
        for (const element of node.elements) {
          // The use of a rest object names the operation.
          if (element.dotDotDotToken) continue;
          const name = elementName(ts, element);
          if (name === "clockify" && isClientOf(type, element))
            clients.push(where(element));
          if (name === undefined) {
            if (named.length || unnamed || isWorkspacePattern(node))
              dynamic.push(where(element));
          } else if (named.length)
            for (const { name: resource } of named)
              direct(`${resource}.${name}`, element);
          // No identifier names the module of `const { read } = await import("./read.js")`.
          else followSymbol(type.getProperty(name), element);
        }
        if (unnamed) unfollowed.set(node, `uses ${node.getText()} of`);
      }
      if (ts.isNewExpression(node) || ts.isCallExpression(node)) {
        const { gained, unnamed } = flow.pass(node, resourcesOf, isWorkspace);
        gained.forEach(again);
        if (unnamed) unfollowed.set(node, "passes");
      }
      left.delete(node);
      if (
        !library &&
        (key !== undefined || ts.isIdentifier(node)) &&
        flow.leaves(node)
      )
        left.set(node, resourcesOf(node).named);
      if ((key !== undefined || ts.isIdentifier(node)) && hidesClient(node))
        unfollowed.set(node, handsOn);
      if (ts.isCallExpression(node)) {
        const declaration = checker.getResolvedSignature(node)?.declaration;
        const called = declaration && !own(declaration) && helper(declaration);
        if (called) {
          const callee = bare(ts, node.expression);
          counted.add(
            ts.isPropertyAccessExpression(callee) ? callee.name : callee,
          );
          addHelper(called, node);
        }
        for (const read of [readingOf, finishedOnly]) {
          const reading =
            declaration && !own(declaration) && read(node, declaration);
          if (reading)
            shown.push({
              ...reading,
              at: where(node),
              ...(reading.decision === "period.timeZone" && {
                accept: wideWindow,
                reason: escapeReason(node, wideWindow.escape),
              }),
            });
        }
        if (time) {
          note(time.staleResend(node, declaration), node);
          note(time.otherStopped(declaration), node);
          const unasked = clientReaderOf(declaration);
          if (unasked || /true|boolean/.test(timersOf(node, declaration)))
            note(
              olderTimers({
                reader: unasked ?? kitEntryReader,
                unasked: unasked !== undefined,
                calls,
                readsEnd: () => decided.readsEnd([...visited.keys()]),
              }),
              node,
            );
        }
        if (!library) note(droppedStart({ ts, checker }, node), node);
      }
      if (ts.isIdentifier(node)) follow(node);
      ts.forEachChild(node, visit);
    };
    while (queue.length) {
      const [node, optional] = queue.pop();
      if (visited.has(node) && (optional || !visited.get(node))) continue;
      visited.set(node, optional);
      branch = optional;
      visit(node);
    }
    for (const call of flow.untypedCalls()) unfollowed.set(call, "passes");
    return {
      calls,
      dynamic,
      raw,
      shown,
      outside,
      timing,
      clients,
      nodes: [...visited.keys()],
      unfollowed: [...unfollowed].map(([node, what]) => ({
        what,
        at: where(node),
      })),
      left: [...left].flatMap(([node, held]) =>
        held.map(({ name }) => ({ name, at: where(node) })),
      ),
      untyped: [...untyped].map(([node, operation]) => ({
        operation,
        at: where(node),
      })),
    };
  }
  const decided = decisionReadings({
    ts,
    checker,
    program,
    own,
    where,
    packageOf,
    sourcesOf,
    zoneSource: zones.zoneSource,
    isReportRow,
    escapeReason,
    callsTo: (called) => time?.callsTo(called) ?? [],
  });
  return {
    program,
    checker,
    own,
    where,
    walk,
    /** The helper manifests that name a helper for an operation: the kit's, then the client's. */
    manifests: [!library && manifestOf(sdk), sdkManifest],
    reach,
  };
}

/** A link page and its submit handler share one uses list, so they count as one handler. */
export const handlerOf = ({ type, id }) =>
  type === "LinkSubmit" ? id.replace(/\.submit$/, "") : id;

/** The file that holds a slot's handler. */
export const handlerFile = ({ id }) => handlers + id + ".ts";

/**
 * What to do about a page that shows only its title. Often it is there only because a route seemed to need a page, so
 * the text says that it needs none. A route inside a page has the page's access level. Outside it is open to everyone.
 */
function titleOnlyMessage(id, file, slots) {
  const from = id.startsWith("components.") ? "components in " : "";
  const routes = slots.some((slot) => slot.id.startsWith(id + "."))
    ? " Its own views and actions then move to `views` and `actions` at the top of the spec, each with the accessLevel of the page."
    : "";
  return `${id} shows only its title, because ${file} is still the generated stub. Write the page, or remove it from ${from}addon.spec.json when only the route is needed: a view and an action work without a page.${routes}`;
}

/** The compiled spec of a project and the analysis of its src. Refuses when the project cannot load what they need. */
export async function analyseAddon(directory) {
  const ts = loadTypeScript(directory);
  if (!ts)
    refuse(
      "E_SCOPE_CHECK_UNAVAILABLE",
      directory,
      "Install typescript in the project to check its Clockify calls.",
    );
  const spec = JSON.parse(
    await readFile(join(directory, "addon.spec.json"), "utf8"),
  );
  const catalog = peer(
    client + "/addon-scopes",
    directory,
  ).ADDON_SCOPE_OPERATIONS;
  const plan = compileSpec(spec, {
    directory,
    source: directory,
    operations: catalog,
  });
  const analysis = analyse(ts, directory, catalog);
  if (!analysis)
    refuse(
      "E_SCOPE_CHECK_UNAVAILABLE",
      directory,
      `TypeScript cannot resolve ${sdk} and ${client} from src. Run npm install.`,
    );
  return { ts, spec, catalog, plan, analysis };
}

/**
 * Adds a finding that a comment in the code can accept: with a reason it goes to the escapes. `fact` says what the code
 * does, for the list of the accepted ones. `escape` is the name of the comment, for one that gives no reason.
 */
const reporter =
  ({ findings, escapes }) =>
  (finding, { fact, reason, escape }) => {
    if (reason)
      escapes.push({
        ...finding,
        reason,
        message: `${fact} Reason given: ${reason}`,
      });
    else
      findings.push(
        reason === "" && escape
          ? { ...finding, message: finding.message + noReason(escape) }
          : finding,
      );
  };

/**
 * What to do about an operation that a stub lists. A page and a lifecycle hook may stay a stub when they list none. The
 * work of a page is often in a view or an action, its own or one of no page. Then only the list of the page is wrong.
 */
function repairOf(id, operation, { analysis, written }) {
  const { type } = written.find((slot) => slot.id === id);
  if (logicSlots.has(type)) return "Implement it.";
  const caller =
    type === "Component" &&
    written.find(
      (slot) =>
        ["Action", "View"].includes(slot.type) &&
        (slot.id.startsWith(id + ".") ||
          /^(?:actions|views)\./.test(slot.id)) &&
        analysis
          .reach(handlerFile(slot))
          ?.calls.some((call) => call.operation === operation),
    );
  return caller
    ? `${caller.id} calls it already. Remove it from the uses of ${id}.`
    : "Implement it, or remove the operation from uses.";
}

/**
 * What the code of one handler does, and what its spec declares. The outside services, the messages and the packages that
 * it uses go to the lists of the whole add-on. Handlers share code, so `reported` holds the places that one before it had.
 */
function readHandler(
  id,
  { files, declared },
  {
    analysis,
    spec,
    addon,
    stubs,
    reported,
    services,
    hidden,
    messages,
    external,
    unkeyed,
    findings,
    escapes,
  },
) {
  const operations = [...declared].sort();
  const called = new Map();
  /** Operations that a called helper uses only for some arguments. */
  const optional = new Map();
  const dynamic = new Set();
  /** What the code does with a resource that the check cannot name, by its place. */
  const unfollowed = new Map();
  /** The first place where each resource goes out of the check's sight. */
  const left = new Map();
  /** The first place that names each operation on a value whose type is `any`. */
  const untyped = new Map();
  const raw = [];
  const shown = [];
  const timing = [];
  const hook = Object.hasOwn(clientless, id) ? clientless[id] : undefined;
  const timersToo = files.some((file) =>
    analysis
      .reach(file)
      ?.calls.some(
        ({ operation, via }) =>
          timerReads.includes(operation) && !withoutTimers.includes(via),
      ),
  );
  /** Whether a projection keeps running timers, so that a row of it can lack an end. */
  const keepsTimers = Object.values(spec.projections ?? {}).some(
    ({ running }) => running,
  );
  for (const file of files) {
    const reached = analysis.reach(file);
    const clients = hook ? new Set(reached?.clients) : new Set();
    for (const at of clients)
      findings.push({
        code: hook.code,
        item: id,
        at,
        message: `${id} uses the Clockify client at ${at}, but it has none. ${hook.reason} ${hook.callAdvice}`,
      });
    // The hook has no uses to add an operation to, so these findings would give the wrong advice.
    const found = clients.size
      ? {
          ...reached,
          calls: [],
          dynamic: [],
          unfollowed: [],
          left: [],
          untyped: [],
        }
      : reached;
    for (const { operation, at, may } of found?.calls ?? []) {
      const calls = may ? optional : called;
      if (!calls.has(operation)) calls.set(operation, at);
    }
    for (const at of found?.dynamic ?? []) dynamic.add(at);
    for (const { what, at } of found?.unfollowed ?? [])
      unfollowed.set(at, what);
    for (const { name, at } of found?.left ?? [])
      if (!left.has(name)) left.set(name, at);
    for (const { operation, at } of found?.untyped ?? [])
      if (!untyped.has(operation)) untyped.set(operation, at);
    for (const call of found?.raw ?? []) {
      if (reported.has(call.at)) continue;
      reported.add(call.at);
      raw.push(call);
    }
    for (const call of found?.shown ?? []) {
      const choice = spec.decisions?.[call.decision]?.choice;
      if (call.against && call.against !== choice) continue;
      if (timersToo && call.reading === "skipped") continue;
      if (call.kept && !keepsTimers) continue;
      const place = `${call.decision} ${call.at}`;
      if (reported.has(place)) continue;
      reported.add(place);
      shown.push(call);
    }
    for (const seen of found?.outside ?? []) {
      for (const service of seen.services ?? []) {
        services.add(service);
        if (seen.kind === "message" && id.startsWith("jobs.")) {
          const job = id.slice("jobs.".length);
          const key = `${job} ${service}`;
          const again = seen.again || Boolean(messages.get(key)?.again);
          messages.set(key, { job, service, again });
        }
      }
      if (seen.kind === "package") external.add(seen.name);
      if (seen.kind === "hidden" && !hidden.has(seen.hidden))
        hidden.set(seen.hidden, seen.at);
      for (const finding of [
        outsideFinding(id, seen, spec.outside),
        readFinding(id, seen, spec.outside),
      ]) {
        const place =
          finding && `${finding.code} ${seen.at} ${seen.name ?? ""}`;
        if (!finding || reported.has(place)) continue;
        reported.add(place);
        (finding.reason ? escapes : findings).push(finding);
      }
    }
    for (const item of found?.timing ?? []) {
      if (item.unkeyed?.(id, addon))
        unkeyed.set(`${id} ${item.at}`, {
          item: id,
          operation: item.operation,
          at: item.at,
        });
      if (item.applies && !item.applies(id, addon)) continue;
      const place = `${item.code} ${item.at} ${item.what ?? ""}`;
      if (reported.has(place)) continue;
      reported.add(place);
      timing.push(item);
    }
  }
  // Such an operation counts as called when the spec lists it, and is not asked for when it does not.
  for (const [operation, at] of optional)
    if (operations.includes(operation) && !called.has(operation))
      called.set(operation, at);
  return {
    declared: operations,
    stub: files.every((file) => stubs.untouched.has(file)),
    called,
    dynamic,
    unfollowed,
    left,
    untyped,
    raw,
    shown,
    timing,
  };
}

/**
 * Adds the findings about the calls of one handler: against its `uses`, about time, and against the recorded decisions.
 * `unproven` gets each operation that a call which the check cannot follow can be.
 */
function callFindings(
  id,
  {
    declared,
    stub,
    called,
    dynamic,
    unfollowed,
    left,
    untyped,
    raw,
    shown,
    timing,
  },
  { analysis, spec, written, unproven, findings, escapes },
) {
  const report = reporter({ findings, escapes });
  for (const [operation, at] of called)
    if (!declared.includes(operation))
      findings.push({
        code: "E_CALL_UNDECLARED",
        item: id,
        operation,
        at,
        message: `${id} calls ${operation} at ${at}, but its uses in addon.spec.json do not list it.`,
      });
  const way =
    "Write the resource by its name in a direct call of the function, as in budgetsOf(project, ctx.clockify.tasks), or pass ctx.clockify and call ctx.clockify.<resource>.<operation>.";
  // A call that the check cannot name can be the operation that looks unused, so the advice is to name it.
  for (const [at, what] of unfollowed)
    findings.push({
      code: "E_CALL_UNFOLLOWED",
      item: id,
      at,
      message:
        what === handsOn
          ? `${id} hands on ctx.clockify at ${at} to a place whose type says only its shape, so the check cannot see which operations run there. Give the place the type of ctx.clockify, or pass ctx.clockify to the function itself.`
          : `${id} ${what} a Clockify resource at ${at}, and the check cannot see which resource it is. ${way}`,
    });
  for (const operation of declared) {
    // The stub of a webhook already calls its read, so a stub is unfinished whether or not it calls the operation.
    if (called.has(operation) && !stub) continue;
    const at = left.get(operation.split(".")[0]);
    const named = untyped.get(operation);
    if (unfollowed.size || dynamic.size || at || named) unproven.add(operation);
    if (unfollowed.size || dynamic.size) continue;
    if (named)
      findings.push({
        code: "E_CALL_UNFOLLOWED",
        item: id,
        operation,
        at: named,
        message: `${id} names ${operation} at ${named} on a value of type any, so the check cannot see that it is ctx.clockify. Give the value the type of ctx.clockify, for example with the type of the handler's ctx, or pass ctx.clockify to the function itself.`,
      });
    else if (at)
      findings.push({
        code: "E_CALL_UNFOLLOWED",
        item: id,
        operation,
        at,
        message: `${id} hands on ctx.clockify.${operation.split(".")[0]} at ${at} where the check cannot follow it, so it cannot see whether the code calls ${operation}. ${way} If nothing calls ${operation}, remove it from uses.`,
      });
    else
      findings.push({
        code: "E_OPERATION_UNUSED",
        item: id,
        operation,
        ...(stub && { stub }),
        message: stub
          ? `${id} lists ${operation} in uses, but its handler is still the generated stub. ${repairOf(id, operation, { analysis, written })}`
          : `${id} lists ${operation} in uses, but the check finds no call of it. Remove it from uses. If the code does call it, write the call as ctx.clockify.${operation}(...) so that the check can see it.`,
      });
  }
  for (const at of dynamic)
    findings.push({
      code: "E_CALL_DYNAMIC",
      item: id,
      at,
      message: `${id} picks a Clockify operation by a computed name at ${at}. Call each operation by name so the scope check can prove it.`,
    });
  for (const { operation, at, window, reason } of raw) {
    const names = helpersFor(operation, analysis.manifests).map(
      ({ name }) => name,
    );
    const list = (type, of) =>
      new Intl.ListFormat("en-GB", { type }).format(of);
    const others = names.filter((name) => name !== kitEntryReader);
    // The kit's helper and the client's differ on one point, which changes a total without an error.
    const timers =
      others.length && names.includes(kitEntryReader)
        ? ` They differ on running timers: ${kitEntryReader} skips them unless you pass running: true, and ${list("conjunction", others)} ${others.length > 1 ? "yield" : "yields"} them with end null.`
        : "";
    report(
      {
        code: "E_RAW_TIME_WINDOW",
        item: id,
        operation,
        at,
        message:
          `${id} calls ${operation} directly at ${at}. Clockify reads its start and end as wall-clock time in the caller's time zone, so a UTC window is shifted by the installing user's offset. Use ${list("disjunction", names)} instead.${timers}` +
          (reason === ""
            ? " The raw-time-window comment above the call gives no reason. Write one after the colon."
            : window
              ? ""
              : " If the call sends no start or end, write its argument as an object literal without them."),
      },
      { fact: `${id} calls ${operation} directly at ${at}.`, reason },
    );
  }
  for (const { decision, reading, how, at, accept, reason } of shown) {
    const choice = spec.decisions?.[decision]?.choice;
    // A list of types can also be sorted out in the code, after a read of all. A rule of the add-on's own is in words.
    if (!choice || [reading, "chosen", "custom"].includes(choice)) continue;
    // Who logs the time is often the viewer: on a page of their own entries, both readings are one time zone.
    if (reading === "viewer" && choice === "user") continue;
    const finding = contradicted(id, decision, reading, how, choice, at);
    if (accept) finding.message += ` ${accept.advice}`;
    report(finding, {
      fact: `${shows(id, decision, reading, how, at)}.`,
      reason,
      escape: accept?.escape,
    });
  }
  for (const item of timing) {
    const { code, operation, at, reason, escape } = item;
    const advice =
      typeof item.advice === "function" ? item.advice(id) : item.advice;
    const fact = item.says(id, at);
    report(
      {
        code,
        item: id,
        ...(operation && { operation }),
        at,
        message: fact + (advice ? ` ${advice}` : ""),
      },
      { fact, reason, escape },
    );
  }
}

/**
 * Adds the scopes that the manifest lacks or requests for nothing, and gives both lists. `used` has the first place of each
 * operation that the add-on calls, `pending` what only stubs declare, and `unproven` what the check could not follow.
 */
function scopeFindings(
  { manifest },
  { catalog, used, pending, unproven, findings },
) {
  const rows = new Map(catalog.map((row) => [row.operation, row]));
  const scopeOf = (operation) => rows.get(operation)?.addonScope.scope;
  const required = new Map();
  for (const [operation, at] of used) {
    const scope = scopeOf(operation);
    if (scope && !required.has(scope))
      required.set(scope, `${operation} at ${at}`);
  }
  const declaredScopes = [...(manifest.scopes ?? [])].sort();
  for (const [scope, reason] of required)
    if (!declaredScopes.includes(scope))
      findings.push({
        code: "E_SCOPE_MISSING",
        item: scope,
        message: `The manifest does not request ${scope}, which ${reason} needs.`,
      });
  const stubbed = new Set([...pending].map(scopeOf));
  const open = new Set([...unproven].map(scopeOf));
  for (const scope of declaredScopes)
    if (!required.has(scope) && !open.has(scope))
      findings.push({
        code: "E_SCOPE_UNUSED",
        item: scope,
        ...(stubbed.has(scope) && { stub: true }),
        message: `The manifest requests ${scope}, but no handler calls an operation that needs it.`,
      });
  return { declared: declaredScopes, required: [...required.keys()].sort() };
}

/**
 * Compare the Clockify calls that the code makes with the operations and scopes that the spec declares.
 * The result proves the scopes minimal and complete, or lists each finding with a code and a location.
 * A direct call of an operation whose time window Clockify reads on the caller's clock is a finding too,
 * unless a `// raw-time-window: <reason>` comment above it accepts it. So is a read of the process's own clock
 * (`Date.now()`, `new Date()` without an argument, `performance.timeOrigin`) in the code a handler reaches, unless a
 * `// raw-clock: <reason>` comment above it accepts it. The same holds for a number of hours times the length of an
 * hour (`// hours-fraction: <reason>`), a read of the rounded `amount` of a detailed report row
 * (`// rounded-amount: <reason>`), a comparison of a person's `status` (`// person-status: <reason>`), the amount of an expense times 100 (`// expense-units: <reason>`), a sum or
 * difference with the start of a local day (`// raw-day-hour: <reason>`), a send with `ctx.outside` where nobody waits
 * for the answer (`// raw-send: <reason>`), a `stopTimer` in a project that never looks for the answer that another
 * timer ended (`// other-stopped: <reason>`), a read of the running timers of a period in an add-on that never lists
 * those that run now (`// older-timers: <reason>`), a start of a job whose answer
 * nobody reads although an open run can refuse it (`// start-unread: <reason>`), an update that resets what its body
 * leaves out (`// partial-update: <reason>`), a CSV file that the code writes without `csv` (`// raw-csv: <reason>`),
 * a list of which the code reads only the first page
 * (`// first-page: <reason>`), a write of a job, a webhook or a feed that Clockify applies again each time that it comes
 * (`// bare-write: <reason>`), and a write that a helper sends again and that the code does not show
 * (`// stale-resend: <reason>`). The result lists the accepted ones as escapes.
 * So is a handler that nobody wrote: it still has the code of the generated stub.
 * A call that shows another reading than the spec's `decisions` block records is a finding as well. A window that only
 * has to hold every entry can be in another zone (`// wide-window: <reason>`).
 */
export async function checkAddonScopes(options = {}) {
  const directory = resolve(options.directory ?? ".");
  let analysed;
  try {
    analysed = await analyseAddon(directory);
  } catch (error) {
    if (options.optional && error.code === "E_SCOPE_CHECK_UNAVAILABLE") return;
    throw error;
  }
  const { ts, spec, catalog, plan, analysis } = analysed;
  const findings = [];
  const escapes = [];
  const slots = {};
  const used = new Map();
  // The SDK makes these calls to keep a projection, so no handler of the project shows them.
  for (const { id, uses } of plan.kept)
    for (const operation of uses) used.set(operation, id);
  /** The places of the direct time-window calls and raw reads already reported, since handlers share code. */
  const reported = new Set();
  const groups = new Map();
  /** Operations that only unimplemented generated stubs declare. */
  const pending = new Set();
  /** Operations that a call which the check cannot follow can be. Their scopes are not reported as unused. */
  const unproven = new Set();
  const services = new Set();
  /** The first place that names each service on an `outside` whose type is not that of `ctx.outside`. */
  const hidden = new Map();
  /** The jobs that send with `ctx.deliver`, by job and service. */
  const messages = new Map();
  /** The npm packages whose code a handler runs. Nothing here looks inside them. */
  const external = new Set();
  /** The places where a job or a webhook makes a new record and no key says for which one it is. */
  const unkeyed = new Map();
  /** The first report of time that each handler reads. */
  const reportReads = [];
  let unwritten = false;
  for (const slot of plan.slots) {
    if (slot.start) continue;
    const id = handlerOf(slot);
    const group = groups.get(id) ?? { files: [], declared: new Set() };
    group.files.push(handlerFile(slot));
    for (const operation of slot.uses) group.declared.add(operation);
    groups.set(id, group);
  }
  const stubs = await handlerStubs(directory, plan);
  const written = plan.slots.filter(({ start }) => !start);
  let due;
  /** What a finding in the code of one handler can need of the whole add-on. */
  const addon = {
    spec,
    slots: plan.slots,
    /** Whether any handler reaches a call of an operation. */
    calls: (operation) =>
      written.some((slot) =>
        analysis
          .reach(handlerFile(slot))
          ?.calls.some((call) => call.operation === operation),
      ),
    /** The handlers that run on a schedule. Few findings need the list, so it is made when one asks for it. */
    scheduled: () =>
      (due ??= onSchedule({
        ...analysis,
        ts,
        jobs: spec.jobs,
        slots: written,
      })),
  };
  /** What the parts of the check share. */
  const check = {
    analysis,
    spec,
    addon,
    stubs,
    written,
    reported,
    services,
    hidden,
    messages,
    external,
    unkeyed,
    unproven,
    findings,
    escapes,
  };
  for (const [id, group] of groups) {
    const handler = readHandler(id, group, check);
    const { declared, stub, called } = handler;
    unwritten ||= stub;
    for (const [operation, at] of called)
      if (!used.has(operation)) used.set(operation, at);
    const report = timeReports.find((operation) => called.has(operation));
    if (report)
      reportReads.push({
        id,
        how: `${report}, which lists no running timer`,
        at: called.get(report),
      });
    callFindings(id, handler, check);
    if (stub) for (const operation of declared) pending.add(operation);
    slots[id] = {
      files: group.files,
      declared,
      calls: [...called.keys()].sort(),
    };
  }
  // An add-on that knows time only from reports, or from a copy of finished entries, has no timer to count.
  if (
    spec.decisions?.["period.runningTimers"]?.choice === "counted" &&
    !Object.values(slots).some(({ calls }) =>
      timerReads.some((operation) => calls.includes(operation)),
    ) &&
    !Object.values(spec.webhooks ?? {}).some(({ events }) =>
      [events].flat().some((event) => entryEvent.test(event)),
    )
  ) {
    const copies = Object.entries(spec.projections ?? {});
    const reads = copies.length
      ? copies
          .filter(([, { running }]) => !running)
          .map(([name]) => ({
            id: `projections.${name}`,
            how: "running: false",
          }))
      : reportReads;
    for (const { id, how, at } of reads)
      findings.push(
        contradicted(id, "period.runningTimers", "skipped", how, "counted", at),
      );
  }
  for (const service of Object.keys(spec.outside ?? {}))
    if (!services.has(service))
      findings.push({
        code: "E_OUTSIDE_UNUSED",
        item: `outside.${service}`,
        ...(unwritten && { stub: true }),
        message: hidden.has(service)
          ? `The code names ${service} at ${hidden.get(service)} on an \`outside\` with a type of its own, so the check cannot see what it sends. Give it the type of the handler's ctx.`
          : `The spec declares the outside service ${service}, but no handler uses it. Call it with ctx.outside.${service}.fetch(…), send to it with ctx.deliver("${service}", …), or remove it from \`outside\`.`,
      });
  const pages = plan.slots.filter(({ type }) => type === "Component");
  findings.push(
    ...deliveryFindings({
      ...analysis,
      ts,
      spec,
      slots: written,
    }),
    ...pageFindings({
      ...analysis,
      ts,
      slots: plan.slots,
      stubs: pages.some((page) => stubs.untouched.has(handlerFile(page))),
    }),
    ...bodyFindings({
      ...analysis,
      ts,
      slots: written,
      buttons: new Set(
        Object.values(plan.actions ?? {}).flatMap((actions) =>
          actions.map(([, path]) => path),
        ),
      ),
    }),
    ...rowFindings({
      ...analysis,
      ts,
      tables: storedTables(
        spec,
        peer(sdk + "/stores/sql", directory).CLOCKIFY_INSTALLATIONS_TABLE_SQL,
        plan.kept,
      ),
    }),
  );
  if (plan.spec.runtime === "worker")
    findings.push(...(await workerGlobals(ts, analysis, directory)));
  for (const { id, type, file, uses, titleOnly } of stubs.hollow) {
    // A stub that lists operations is reported above, once for each operation. The page of a link and its form share
    // one list, so there only two stubs are. A page with only its title comes here too, because the add-on may need
    // no page at all.
    const { files } = groups.get(handlerOf({ id, type }));
    if (
      !titleOnly &&
      uses.length &&
      files.every((name) => stubs.untouched.has(name))
    )
      continue;
    findings.push({
      code: "E_HANDLER_STUB",
      item: id,
      at: file,
      stub: true,
      message: titleOnly
        ? titleOnlyMessage(id, file, plan.slots)
        : `${id} is still the generated stub in ${file}, so it does nothing. Implement it, or remove it from addon.spec.json.`,
    });
  }
  /** The records that a handler works on: those that its events are about, or else those that it reads. */
  const recordsOf = (id) => {
    const events = [
      spec.webhooks?.[id.replace(/^webhooks\./, "")]?.events ?? [],
    ].flat();
    const those = (names, pattern) => names.some((name) => pattern.test(name));
    const of = (names, entries, expenses) => [
      ...(those(names, entries) ? ["entry"] : []),
      ...(those(names, expenses) ? ["expense"] : []),
    ];
    const reported = of(events, entryEvent, /^EXPENSE_/);
    return reported.length
      ? reported
      : of(slots[id].calls, entryReads, /^expenses\.(?:get|list)$/);
  };
  const scopes = scopeFindings(plan, {
    catalog,
    used,
    pending,
    unproven,
    findings,
  });
  return {
    directory,
    ok: findings.length === 0,
    scopes,
    slots,
    findings,
    escapes,
    packages: [...external].sort(),
    messages: [...messages.values()],
    unkeyed: [...unkeyed.values()]
      .map((place) => ({ ...place, records: recordsOf(place.item) }))
      .filter(({ records }) => records.length),
  };
}

/**
 * The helper-operations.json of a helper package: each function that `entry` exports and that calls a Clockify
 * operation on a client it is given. `uses` lists the operations it always calls. `mayUse` lists those it calls
 * only inside a branch, and those that a helper it calls may use.
 */
export function helperOperations({ directory, entry }) {
  const folder = resolve(directory);
  const ts = loadTypeScript(folder);
  const catalog = peer(client + "/addon-scopes", folder).ADDON_SCOPE_OPERATIONS;
  const analysis = analyse(ts, folder, catalog, true);
  if (!analysis)
    refuse(
      "E_SPEC_PEER",
      client,
      `TypeScript cannot resolve ${client} from ${entry}. Build the paired client first.`,
    );
  const { program, checker, walk } = analysis;
  const module = checker.getSymbolAtLocation(
    program.getSourceFile(join(folder, entry)),
  );
  const helpers = {};
  for (const exported of checker.getExportsOfModule(module)) {
    const symbol =
      exported.flags & ts.SymbolFlags.Alias
        ? checker.getAliasedSymbol(exported)
        : exported;
    const declaration = symbol.valueDeclaration;
    if (
      !declaration ||
      !checker.getTypeOfSymbol(symbol).getCallSignatures().length
    )
      continue;
    const required = new Set();
    const optional = new Set();
    for (const { operation, may } of walk(declaration).calls)
      (may ? optional : required).add(operation);
    if (!required.size && !optional.size) continue;
    const mayUse = [...optional].filter((name) => !required.has(name)).sort();
    helpers[exported.name] = {
      uses: [...required].sort(),
      ...(mayUse.length && { mayUse }),
    };
  }
  return {
    package: packageAround(join(folder, entry)).name,
    helpers: Object.fromEntries(
      Object.entries(helpers).sort(([a], [b]) => (a < b ? -1 : 1)),
    ),
  };
}
