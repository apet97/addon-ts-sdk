import { json } from "@apet97/clockify-addon-sdk/define";
import type { Context } from "../generated/context.js";
import { people } from "./people.js";
import type { Outcome } from "./workflow.js";

/** The person behind a page action, from the verified token, and the settings that say what they may do. */
export async function actor(
  ctx: Pick<Context["actions.approve"], "storage" | "jobs" | "userId">,
) {
  return {
    storage: ctx.storage,
    jobs: ctx.jobs,
    userId: ctx.userId,
    config: await people(ctx.storage),
    now: Date.now(),
  };
}

/** 200 with what happened, or the refusal's status: 400, 403 or 409. */
export function reply(outcome: Outcome) {
  return json(outcome, outcome.ok ? 200 : outcome.status);
}

/**
 * The fields of an action body, one value each. The page's forms post each field as a one-item array; API clients
 * and tests post plain values.
 */
export function fields(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) return {};
  return Object.fromEntries(
    Object.entries(body).map(([name, value]) => [
      name,
      Array.isArray(value) && value.length === 1 ? value[0] : value,
    ]),
  );
}
