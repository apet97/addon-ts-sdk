import { onSchedule, visitHandler } from "./job-starts.mjs";
import { isChoice } from "./resource-flow.mjs";
import { bare, returned, wraps } from "./syntax.mjs";

const decision = "delivery.lostAnswer";
/** Functions of the language and the kit that give each value of a list to a function, and drop or hand on its answer. */
const overEach = new Set(["flatMap", "forEach", "forEachRecord", "map"]);
/** Methods of `Promise` that hand on the answers of a list. */
const together = new Set(["all", "allSettled", "any", "race"]);
/** Methods that hand on the value that they are called on. */
const handsOn = new Set(["catch", "finally"]);
/** Functions that give another value each time. */
const randomSource =
  /^(?:getRandomValues|random|randomBytes|randomInt|randomUUID)$/;
/** Functions that keep the instant of the time that they get. Another one can make a day or a week of it. */
const keepsInstant = new Set([
  "Number",
  "String",
  "getTime",
  "toISOString",
  "toJSON",
  "toString",
  "valueOf",
]);

/**
 * Where the code that a handler reaches holds `ctx.deliver`. The type decides, so an alias, a helper and
 * `ctx["deliver"]` count too.
 */
function deliversIn({ ts, checker, reach }, id) {
  const found = [];
  visitHandler({ ts, reach }, id, (node) => {
    if (
      (ts.isIdentifier(node) ||
        ts.isPropertyAccessExpression(node) ||
        ts.isElementAccessExpression(node)) &&
      isDeliver(checker, node)
    )
      found.push(node);
  });
  return found;
}
const isDeliver = (checker, node) =>
  checker.getTypeAtLocation(node).symbol?.name === "Deliver";

/** The last name of what a call calls. */
function calledName(ts, { expression }) {
  const callee = bare(ts, expression);
  return ts.isPropertyAccessExpression(callee)
    ? callee.name.text
    : ts.isIdentifier(callee)
      ? callee.text
      : undefined;
}

/** The calls of `ctx.deliver` whose answer is the value of an expression, also in a promise or a list. */
function answersIn(analysis, input, seen = new Set()) {
  const { ts, checker, own } = analysis;
  const node = bare(ts, input);
  if (!node || seen.has(node)) return [];
  seen.add(node);
  const of = (part) => answersIn(analysis, part, seen);
  if (ts.isAwaitExpression(node) || ts.isVoidExpression(node))
    return of(node.expression);
  if (ts.isArrayLiteralExpression(node)) return node.elements.flatMap(of);
  if (ts.isConditionalExpression(node))
    return [node.whenTrue, node.whenFalse].flatMap(of);
  if (ts.isBinaryExpression(node))
    return isChoice(ts, node) ? [node.left, node.right].flatMap(of) : [];
  if (!ts.isCallExpression(node)) return [];
  if (isDeliver(checker, node.expression)) return [node];
  const from = checker.getResolvedSignature(node)?.declaration;
  if (from?.body && own(from)) return returned(ts, from).flatMap(of);
  const name = calledName(ts, node);
  if (together.has(name)) return node.arguments.flatMap(of);
  if (handsOn.has(name)) return of(bare(ts, node.expression).expression);
  if (!overEach.has(name)) return [];
  return node.arguments
    .map((argument) => bare(ts, argument))
    .filter(({ body }) => body)
    .flatMap((each) => returned(ts, each).flatMap(of));
}

/** Whether one node is inside another one. */
const holds = (outer, node) => outer.pos <= node.pos && node.end <= outer.end;

/** Every other place in its file that names the same variable or function. */
function usesOf({ ts, checker }, name) {
  const symbol = checker.getSymbolAtLocation(name);
  const uses = [];
  const look = (node) => {
    if (
      ts.isIdentifier(node) &&
      node.text === name.text &&
      node !== name &&
      [
        checker.getSymbolAtLocation(node),
        checker.getShorthandAssignmentValueSymbol(node.parent),
      ].includes(symbol)
    )
      uses.push(node);
    ts.forEachChild(node, look);
  };
  look(name.getSourceFile());
  return uses;
}

/**
 * Where the function that declares a value comes to `node`: the node itself, and for one in a function inside it each
 * place that calls or hands on that function. A function without a name runs where it stands. Code that only keeps a
 * function can run it later, so with `last` such a node stays where it is, and nothing is known to come after it.
 */
function reachedAt(analysis, node, value, last = false, seen = new Set()) {
  const { ts } = analysis;
  const around = ts.findAncestor(node.parent, ts.isFunctionLike);
  if (
    !around ||
    holds(around, value) ||
    !ts.findAncestor(around.parent, ts.isFunctionLike)
  )
    return [node];
  if (seen.has(around)) return [];
  seen.add(around);
  const { name } = ts.isVariableDeclaration(around.parent)
    ? around.parent
    : around;
  const uses =
    name && ts.isIdentifier(name) ? usesOf(analysis, name) : [around];
  return uses.flatMap((use) => {
    let at = use;
    while (wraps(ts, at.parent)) at = at.parent;
    const call = ts.isCallExpression(at.parent) ? at.parent : undefined;
    const isCalled = call?.expression === at;
    if (last && !isCalled && !(call && overEach.has(calledName(ts, call))))
      return [node];
    return reachedAt(analysis, isCalled ? call : at, value, last, seen);
  });
}

/**
 * Whether a loop comes to `use` only in another round than to `send`, because the round of the send ends before it or
 * takes another branch. With a value from before the loop, an earlier round can have stored it.
 */
function inOtherRound({ ts }, use, send, value) {
  const loop = ts.findAncestor(
    send,
    (node) => ts.isIterationStatement(node, false) && holds(node, use),
  );
  if (!loop || holds(loop, value)) return false;
  const ends = (statement) =>
    statement &&
    (ts.isReturnStatement(statement) ||
      ts.isThrowStatement(statement) ||
      ts.isContinueStatement(statement) ||
      (ts.isBreakStatement(statement) &&
        ts.isIterationStatement(
          ts.findAncestor(
            statement,
            (node) =>
              ts.isIterationStatement(node, false) ||
              ts.isSwitchStatement(node),
          ),
          false,
        )));
  for (let part = send; part !== loop.statement; part = part.parent) {
    if (holds(part, use)) return false;
    const { parent } = part;
    if (
      ts.isIfStatement(parent) &&
      part !== parent.expression &&
      holds(parent, use)
    )
      return true;
    if (ts.isBlock(part) && ends(part.statements.at(-1))) return true;
  }
  return false;
}

/** Whether the code comes to a use of a value only after the send: a run that stops between the two forgets the value. */
function isLate(analysis, use, send, value) {
  const { ts } = analysis;
  const around = (node) => ts.findAncestor(node.parent, ts.isFunctionLike);
  const sends = reachedAt(analysis, send, value, true);
  return (
    sends.length > 0 &&
    reachedAt(analysis, use, value).every((at) =>
      sends.every(
        (sent) =>
          at.pos >= sent.end &&
          around(at) === around(sent) &&
          !inOtherRound(analysis, at, sent, value),
      ),
    )
  );
}

/**
 * What makes the ID of a message another one in each call: the time or a random part. `message` tells whether a node is
 * in a message, and holds the `send` that the ID goes into. `through` holds the values of the names that led here.
 */
function changesIn(analysis, input, message, instant = true, through = []) {
  const { ts, checker } = analysis;
  const node = bare(ts, input);
  const of = (part, keeps = instant) =>
    changesIn(analysis, part, message, keeps, through);
  if (ts.isTemplateExpression(node))
    return node.templateSpans
      .map(({ expression }) => of(expression))
      .find(Boolean);
  if (ts.isBinaryExpression(node)) {
    const joins = node.operatorToken.kind === ts.SyntaxKind.PlusToken;
    return of(node.left, instant && joins) || of(node.right, instant && joins);
  }
  if (ts.isNewExpression(node))
    return node.expression.getText() === "Date" && !node.arguments?.length
      ? instant && "the time"
      : node.arguments?.map((part) => of(part)).find(Boolean);
  if (ts.isCallExpression(node)) {
    const name = calledName(ts, node);
    if (randomSource.test(name)) return "a random part";
    if (name === "now") return instant && "the time";
    const callee = bare(ts, node.expression);
    return [
      ...(ts.isPropertyAccessExpression(callee) ? [callee.expression] : []),
      ...node.arguments,
    ]
      .map((part) => of(part, instant && keepsInstant.has(name)))
      .find(Boolean);
  }
  if (!ts.isIdentifier(node)) return;
  // A name for a value that only messages use. A value that is used elsewhere can be stored, and then it stays the same.
  const symbol = ts.isShorthandPropertyAssignment(node.parent)
    ? checker.getShorthandAssignmentValueSymbol(node.parent)
    : checker.getSymbolAtLocation(node);
  const from = symbol?.valueDeclaration;
  if (
    !from ||
    !ts.isVariableDeclaration(from) ||
    !from.initializer ||
    !(from.parent.flags & ts.NodeFlags.Const)
  )
    return;
  /** Whether a use only makes the next name of the ID. A function that gets the value there can store it. */
  const isPart = (use) => {
    const next = through.find((value) => holds(value, use));
    let part = use;
    while (part !== next && next) {
      const { parent } = part;
      if (
        ts.isCallExpression(parent) &&
        parent.expression !== part &&
        !keepsInstant.has(calledName(ts, parent))
      )
        return false;
      part = parent;
    }
    return Boolean(next);
  };
  const { inMessage, send } = message;
  const elsewhere = usesOf(analysis, from.name).some(
    (use) =>
      !inMessage(use) &&
      !isPart(use) &&
      !(send && isLate(analysis, use, send, from)),
  );
  return elsewhere
    ? undefined
    : changesIn(analysis, from.initializer, message, instant, [
        ...through,
        from.initializer,
      ]);
}

/** The call of `ctx.deliver` that a value goes into. */
function sendOf({ ts, checker }, node) {
  const call = ts.findAncestor(
    node.parent,
    (up) => ts.isCallExpression(up) || ts.isFunctionLike(up),
  );
  return call &&
    ts.isCallExpression(call) &&
    isDeliver(checker, call.expression)
    ? call
    : undefined;
}

/** A message that nobody learns about, or that no later call can find again. */
function messageFindings(analysis, item, node) {
  const { ts, checker, where } = analysis;
  const isMessage = (literal) => {
    if (!ts.isObjectLiteralExpression(literal)) return false;
    const type = checker.getContextualType(literal);
    return [type, ...(type?.types ?? [])].some(
      (part) => part?.symbol?.name === "DeliveryMessage",
    );
  };
  if (ts.isExpressionStatement(node))
    return answersIn(analysis, node.expression).map((call) => {
      const at = where(call);
      return {
        code: "E_RESULT_UNREAD",
        item,
        at,
        message: `${item} does not look at what ctx.deliver answers at ${at}. The answer says whether the service has the message, or why not, and nothing else says it. Keep it with the message, and show its reason to a person.`,
      };
    });
  if (!isMessage(node)) return [];
  const id = node.properties.find(({ name }) => name?.getText() === "id");
  const value = id?.initializer ?? id?.name;
  const inMessage = (use) => {
    for (let up = use.parent; up; up = up.parent)
      if (isMessage(up)) return true;
    return false;
  };
  const changes =
    value &&
    changesIn(analysis, value, { inMessage, send: sendOf(analysis, value) });
  if (!changes) return [];
  const at = where(value);
  return [
    {
      code: "E_MESSAGE_ID",
      item,
      at,
      message: `${item} makes the ID of a message with ${changes} at ${at}, so each call of ctx.deliver brings a new message: one that has to wait is lost, and a run that starts again sends it twice. Make the ID from the record that the message is about, or store it with the record.`,
    },
  ];
}

/**
 * What the spec must say before code may send messages with `ctx.deliver`, beside the service itself, which
 * outside-calls.mjs checks: what happens after a lost answer, which only a person can decide, and a schedule, because
 * `ctx.deliver` never waits and a message that has to wait goes out in a later run. The code must read each answer, and
 * give a message the same ID in each call. `slots` are those of the spec that have a handler.
 */
export function deliveryFindings({ spec, slots, ...analysis }) {
  const delivers = new Map(
    slots.map(({ id }) => [id, deliversIn(analysis, id)]),
  );
  const first = [...delivers.values()].find((places) => places.length);
  if (!first) return [];
  const at = analysis.where(first[0]);
  const findings = [];
  const answer = spec.decisions?.[decision];
  if (!answer || answer.by === "open")
    findings.push({
      code: "E_DELIVERY_UNDECIDED",
      item: `decisions.${decision}`,
      at,
      ...(answer && { open: true }),
      message: `The code sends messages with ctx.deliver at ${at}, but nobody has decided what happens after a lost answer. Ask the requester whether the receiver may get a message twice (\`send-again\`) or whether a message may be lost (\`leave\`). Record the answer with its reason as decisions["${decision}"] in addon.spec.json, then run npm run regenerate.`,
    });
  const seen = new Set();
  for (const [id, places] of delivers)
    if (places.length)
      visitHandler(analysis, id, (node) => {
        if (seen.has(node)) return;
        seen.add(node);
        findings.push(...messageFindings(analysis, id, node));
      });
  const scheduled = [...onSchedule({ ...analysis, jobs: spec.jobs, slots })];
  if (!scheduled.some((id) => delivers.get(id)?.length))
    findings.push({
      code: "E_DELIVERY_UNSCHEDULED",
      item: "jobs",
      at,
      message: `The code sends messages with ctx.deliver at ${at}, but nothing that runs on a schedule sends them or starts the job that does. A message that has to wait, for example after a 429, is then never sent. Set every on the job that sends, and let it call ctx.deliver for each message that is not final.`,
    });
  return findings;
}
