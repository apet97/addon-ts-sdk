const decision = "delivery.lostAnswer";
const handler = (id) => `src/handlers/${id}.ts`;

/**
 * What the code that a handler reaches does with messages: where it holds `ctx.deliver`, and the jobs that it starts
 * (`undefined` in the set when the code does not show the name). The type decides, so an alias, a helper and
 * `ctx["deliver"]` count too.
 */
function messagesOf({ ts, checker, reach }, id) {
  const delivers = [];
  const starts = new Set();
  const seen = new Set();
  const typeName = (node) => checker.getTypeAtLocation(node).symbol?.name;
  const visit = (node) => {
    if (seen.has(node) || ts.isTypeNode(node) || ts.isImportDeclaration(node))
      return;
    seen.add(node);
    if (
      (ts.isIdentifier(node) ||
        ts.isPropertyAccessExpression(node) ||
        ts.isElementAccessExpression(node)) &&
      typeName(node) === "Deliver"
    )
      delivers.push(node);
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "start" &&
      typeName(node.expression.expression) === "AddonJobs" &&
      node.arguments[0]
    ) {
      const name = checker.getTypeAtLocation(node.arguments[0]);
      for (const type of name.isUnion() ? name.types : [name])
        starts.add(type.isStringLiteral() ? type.value : undefined);
    }
    ts.forEachChild(node, visit);
  };
  for (const node of reach(handler(id))?.nodes ?? []) visit(node);
  return { delivers, starts };
}

/**
 * Whether a handler that runs on a schedule holds `ctx.deliver`, or starts a job that does, at once or through other
 * jobs. These are the jobs with `every`, and `reconciled` of a projection, which the kit's hourly job calls.
 */
function scheduled(jobs, slots, messages) {
  const due = slots.filter(
    ({ id, type }) =>
      type === "ProjectionReconciled" ||
      (type === "Job" && jobs[id.slice("jobs.".length)].every),
  );
  const run = new Set(due.map(({ id }) => id));
  for (const id of run) {
    const { delivers, starts } = messages.get(id) ?? {};
    if (delivers?.length) return true;
    for (const next of starts ?? [])
      for (const job of next === undefined ? Object.keys(jobs) : [next])
        run.add(`jobs.${job}`);
  }
  return false;
}

/**
 * What the spec must say before code may send messages with `ctx.deliver`, beside the service itself, which
 * outside-calls.mjs checks: what happens after a lost answer, which only a person can decide, and a schedule, because
 * `ctx.deliver` never waits and a message that has to wait goes out in a later run. `slots` are those of the spec that
 * have a handler.
 */
export function deliveryFindings({ spec, slots, ...analysis }) {
  const messages = new Map(
    slots.map(({ id }) => [id, messagesOf(analysis, id)]),
  );
  const first = [...messages.values()].find(({ delivers }) => delivers.length);
  if (!first) return [];
  const at = analysis.where(first.delivers[0]);
  const findings = [];
  if (!spec.decisions?.[decision])
    findings.push({
      code: "E_DELIVERY_UNDECIDED",
      item: `decisions.${decision}`,
      at,
      message: `The code sends messages with ctx.deliver at ${at}, but the spec does not say what happens after a lost answer. Ask the requester whether the receiver may get a message twice (\`send-again\`) or whether a message may be lost (\`leave\`). Record the answer with its reason as decisions["${decision}"] in addon.spec.json, then run npm run regenerate.`,
    });
  if (!scheduled(spec.jobs ?? {}, slots, messages))
    findings.push({
      code: "E_DELIVERY_UNSCHEDULED",
      item: "jobs",
      at,
      message: `The code sends messages with ctx.deliver at ${at}, but nothing that runs on a schedule sends them or starts the job that does. A message that has to wait, for example after a 429, is then never sent. Set every on the job that sends, and let it call ctx.deliver for each message that is not final.`,
    });
  return findings;
}
