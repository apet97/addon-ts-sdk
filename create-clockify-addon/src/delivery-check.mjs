const decision = "delivery.lostAnswer";
const handler = (id) => `src/handlers/${id}.ts`;

/** Whether a call of `fetch` only reads, as far as its code shows. */
function reads(ts, checker, call) {
  const [input, init] = call.arguments;
  if (!init) {
    const type = input && checker.getTypeAtLocation(input);
    return (
      Boolean(type) &&
      !type.getProperty("method") &&
      !(type.flags & ts.TypeFlags.Any)
    );
  }
  if (
    ts.isObjectLiteralExpression(init) &&
    init.properties.every(
      ({ name }) => name && !ts.isComputedPropertyName(name),
    )
  ) {
    const method = init.properties.find(({ name }) => name.text === "method");
    return (
      !method ||
      (ts.isPropertyAssignment(method) &&
        ts.isStringLiteralLike(method.initializer) &&
        /^(?:GET|HEAD)$/i.test(method.initializer.text))
    );
  }
  const type = checker.getTypeAtLocation(init);
  return !type.getProperty("method") && !(type.flags & ts.TypeFlags.Any);
}

/**
 * What the code that a handler reaches does with messages: where it holds `ctx.deliver`, the jobs that it starts
 * (`undefined` in the set when the code does not show the name), and where it sends a request with `fetch` itself. The
 * type decides, so an alias, a helper, `ctx["deliver"]` and the client's `boundedFetch` count too.
 */
function messagesOf(ts, { checker, reach, own }, id) {
  const delivers = [];
  const starts = new Set();
  const sends = [];
  const seen = new Set();
  const named = (node) => checker.getTypeAtLocation(node).symbol;
  const visit = (node) => {
    if (seen.has(node) || ts.isTypeNode(node) || ts.isImportDeclaration(node))
      return;
    seen.add(node);
    if (
      (ts.isIdentifier(node) ||
        ts.isPropertyAccessExpression(node) ||
        ts.isElementAccessExpression(node)) &&
      named(node)?.name === "Deliver"
    )
      delivers.push(node);
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const called = named(callee);
      if (
        called?.name === "fetch" &&
        !called.declarations?.some(own) &&
        !reads(ts, checker, node)
      )
        sends.push(node);
      if (
        ts.isPropertyAccessExpression(callee) &&
        callee.name.text === "start" &&
        named(callee.expression)?.name === "AddonJobs" &&
        node.arguments[0]
      ) {
        const name = checker.getTypeAtLocation(node.arguments[0]);
        for (const type of name.isUnion() ? name.types : [name])
          starts.add(type.isStringLiteral() ? type.value : undefined);
      }
    }
    ts.forEachChild(node, visit);
  };
  for (const node of reach(handler(id))?.nodes ?? []) visit(node);
  return { delivers, starts, sends };
}

/** Whether a job with `every` holds `ctx.deliver`, or starts a job that does, at once or through other jobs. */
function scheduled(jobs, messages) {
  const due = Object.keys(jobs).filter((name) => jobs[name].every);
  const run = new Set(due);
  for (const name of run) {
    const { delivers, starts } = messages.get(`jobs.${name}`) ?? {};
    if (delivers?.length) return true;
    for (const next of starts ?? [])
      for (const job of next === undefined ? Object.keys(jobs) : [next])
        run.add(job);
  }
  return false;
}

/**
 * What the spec must say before code may send messages to an address outside Clockify: what happens after a lost
 * answer, which only a person can decide, and a schedule, because `ctx.deliver` never waits and a message that has to
 * wait goes out in a later run. Code that sends with `fetch` itself has none of this, so it is a finding unless a
 * `// raw-send: <reason>` comment above it accepts it. `ids` are the slots of the spec that have a handler.
 */
export function deliveryFindings(ts, analysis, ids, spec) {
  const { where, escapeReason } = analysis;
  const messages = new Map(ids.map((id) => [id, messagesOf(ts, analysis, id)]));
  const findings = [];
  const escapes = [];
  const reported = new Set();
  for (const [item, { sends }] of messages)
    for (const call of sends) {
      const at = where(call);
      if (reported.has(at)) continue;
      reported.add(at);
      const reason = escapeReason(call, "raw-send");
      const message = `${item} sends a request with fetch at ${at}.`;
      if (reason)
        escapes.push({
          code: "E_RAW_SEND",
          item,
          at,
          reason,
          message: `${message} Reason given: ${reason}`,
        });
      else
        findings.push({
          code: "E_RAW_SEND",
          item,
          at,
          message: `${message} A message that gets a 429 or whose answer is lost is then lost or sent twice. Send it with ctx.deliver from a job. If the add-on needs the answer of the service, and a repeat does no harm, write // raw-send: <reason> above the call.${reason === "" ? " The raw-send comment above the call gives no reason. Write one after the colon." : ""}`,
        });
    }
  const first = [...messages.values()].find(({ delivers }) => delivers.length);
  if (!first) return { findings, escapes };
  const at = where(first.delivers[0]);
  if (!spec.decisions?.[decision])
    findings.push({
      code: "E_DELIVERY_UNDECIDED",
      item: `decisions.${decision}`,
      at,
      message: `The code sends messages with ctx.deliver at ${at}, but the spec does not say what happens after a lost answer. Ask the requester whether the receiver may get a message twice (\`send-again\`) or whether a message may be lost (\`leave\`). Record the answer with its reason as decisions["${decision}"] in addon.spec.json, then run npm run regenerate.`,
    });
  if (!scheduled(spec.jobs ?? {}, messages))
    findings.push({
      code: "E_DELIVERY_UNSCHEDULED",
      item: "jobs",
      at,
      message: `The code sends messages with ctx.deliver at ${at}, but no job that runs on a schedule sends them or starts the job that does. A message that has to wait, for example after a 429, is then never sent. Set every on the job that sends, and let it call ctx.deliver for each message that is not final.`,
    });
  return { findings, escapes };
}
