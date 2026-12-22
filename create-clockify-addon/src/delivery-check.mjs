const decision = "delivery.lostAnswer";

/** The places in src where code reaches `ctx.deliver`, by its type, so an alias or a helper counts too. */
function deliveryCalls({ ts, program, checker, own }) {
  const found = [];
  for (const file of program.getSourceFiles()) {
    if (!own(file) || !/\bdeliver\b/.test(file.text)) continue;
    const visit = (node) => {
      if (
        ts.isIdentifier(node) &&
        // Not the name of the type itself, in an import or an annotation.
        node.text !== "Deliver" &&
        checker.getTypeAtLocation(node).symbol?.name === "Deliver"
      )
        found.push(node);
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return found;
}

/**
 * What the spec must say before code may send messages with `ctx.deliver`, beside the service itself, which
 * outside-calls.mjs checks: what happens after a lost answer, which only a person can decide, and a schedule, because
 * `ctx.deliver` never waits and a message that has to wait goes out in a later run.
 */
export function deliveryFindings({ spec, ...analysis }) {
  const [first] = deliveryCalls(analysis);
  if (!first) return [];
  const at = analysis.where(first);
  const findings = [];
  if (!spec.decisions?.[decision])
    findings.push({
      code: "E_DELIVERY_UNDECIDED",
      item: `decisions.${decision}`,
      at,
      message: `The code sends messages with ctx.deliver at ${at}, but the spec does not say what happens after a lost answer. Ask the requester whether the receiver may get a message twice (\`send-again\`) or whether a message may be lost (\`leave\`). Record the answer with its reason as decisions["${decision}"] in addon.spec.json, then run npm run regenerate.`,
    });
  if (!Object.values(spec.jobs ?? {}).some((job) => job.every))
    findings.push({
      code: "E_DELIVERY_UNSCHEDULED",
      item: "jobs",
      at,
      message: `The code sends messages with ctx.deliver at ${at}, but no job runs on a schedule. A message that has to wait, for example after a 429, is then never sent. Set every on the job that sends, and let it call ctx.deliver for each message that is not final.`,
    });
  return findings;
}
