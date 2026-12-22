import { bare, wraps } from "./syntax.mjs";

/**
 * The jobs that a call of `ctx.jobs.start` can start, with `undefined` for a name that the code does not show. Another
 * call gives nothing. The type decides, so an alias of `ctx.jobs` counts too.
 */
export function startedJobs({ ts, checker }, node) {
  if (!ts.isCallExpression(node) || !node.arguments[0]) return;
  const called = bare(ts, node.expression);
  if (
    !ts.isPropertyAccessExpression(called) ||
    called.name.text !== "start" ||
    checker.getTypeAtLocation(called.expression).symbol?.name !== "AddonJobs"
  )
    return;
  const name = checker.getTypeAtLocation(node.arguments[0]);
  return (name.isUnion() ? name.types : [name]).map((type) =>
    type.isStringLiteral() ? type.value : undefined,
  );
}

/** Gives `visit` each node of the code that a handler reaches, once. */
export function visitHandler({ ts, reach }, id, visit) {
  const seen = new Set();
  const walk = (node) => {
    if (seen.has(node) || ts.isTypeNode(node) || ts.isImportDeclaration(node))
      return;
    seen.add(node);
    visit(node);
    ts.forEachChild(node, walk);
  };
  for (const node of reach(`src/handlers/${id}.ts`)?.nodes ?? []) walk(node);
}

/**
 * The handlers that run on a schedule: the jobs with `every`, `reconciled` of a projection, which the kit's hourly job
 * calls, and each job that one of these starts. A start whose name the code does not show can be any job.
 */
export function onSchedule({ jobs = {}, slots, ...analysis }) {
  const run = new Set(
    slots
      .filter(
        ({ id, type }) =>
          type === "ProjectionReconciled" ||
          (type === "Job" && jobs[id.slice("jobs.".length)].every),
      )
      .map(({ id }) => id),
  );
  for (const id of run)
    visitHandler(analysis, id, (node) => {
      for (const next of startedJobs(analysis, node) ?? [])
        for (const job of next === undefined ? Object.keys(jobs) : [next])
          run.add(`jobs.${job}`);
    });
  return run;
}

/** Whether nothing uses the value of a call: `await start();`, `void start()` or `start().catch(…);`. */
function dropped(ts, node) {
  const { parent } = node;
  if (ts.isVoidExpression(parent) || ts.isExpressionStatement(parent))
    return true;
  if (wraps(ts, parent) || ts.isAwaitExpression(parent))
    return dropped(ts, parent);
  return (
    ts.isPropertyAccessExpression(parent) &&
    ["catch", "finally"].includes(parent.name.text) &&
    ts.isCallExpression(parent.parent) &&
    dropped(ts, parent.parent)
  );
}

/** The type of a property as the code writes it. The type of the whole object has `string` for a text. */
function writtenType({ ts, checker }, object, name) {
  const declared = checker
    .getTypeAtLocation(object)
    .getProperty(name)?.valueDeclaration;
  if (!declared) return;
  if (ts.isPropertyAssignment(declared))
    return checker.getTypeAtLocation(declared.initializer);
  if (ts.isShorthandPropertyAssignment(declared))
    return checker.getTypeOfSymbolAtLocation(
      checker.getShorthandAssignmentValueSymbol(declared),
      declared,
    );
}

/** The handlers that no person waits for. */
const unattended = /^(?:jobs|lifecycle|projections|webhooks)\./;

/**
 * A start whose answer nobody reads, although another run can refuse it: the subject has one name for all runs, or the
 * concurrency of the job allows one open run. The open run may be past the data that the handler changed. A subject
 * that names one piece of work is another matter: its open run does that work. So is a job that runs on a schedule
 * when no person waits for the answer: its next run does the work.
 */
export function droppedStart({ ts, checker }, node) {
  const names = startedJobs({ ts, checker }, node);
  if (!names?.every(Boolean) || !dropped(ts, node)) return;
  const [, options] = node.arguments;
  const subject = options && writtenType({ ts, checker }, options, "subjectId");
  return {
    code: "E_START_UNREAD",
    escape: "start-unread",
    // The first run after an installation finds no other one, and a repeated INSTALLED finds the run that it wants.
    applies: (id, { spec: { jobs }, scheduled }) =>
      id !== "lifecycle.installed" &&
      (subject?.isStringLiteral() ||
        names.some((name) => jobs?.[name]?.concurrency?.startsWith("one-"))) &&
      !(
        unattended.test(id) &&
        names.every((name) => scheduled().has(`jobs.${name}`))
      ),
    says: (id, at) =>
      `${id} starts the job ${names.join(" or ")} at ${at} and does not look at the answer.`,
    advice:
      'While another run goes on, the answer is a refusal, and no second run starts. That run can be past the data that the handler changed. Keep the answer: when its status is "refused", say so to the person, or start the job again after the run. When a later run does the same work and nobody waits for it, write a // start-unread: <reason> comment above the line.',
  };
}
