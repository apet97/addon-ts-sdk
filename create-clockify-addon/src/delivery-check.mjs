import { onSchedule, visitHandler } from "./job-starts.mjs";

const decision = "delivery.lostAnswer";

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
      checker.getTypeAtLocation(node).symbol?.name === "Deliver"
    )
      found.push(node);
  });
  return found;
}

/**
 * What the spec must say before code may send messages with `ctx.deliver`, beside the service itself, which
 * outside-calls.mjs checks: what happens after a lost answer, which only a person can decide, and a schedule, because
 * `ctx.deliver` never waits and a message that has to wait goes out in a later run. `slots` are those of the spec that
 * have a handler.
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
