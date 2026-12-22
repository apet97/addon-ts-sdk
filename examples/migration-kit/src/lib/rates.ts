import type { Destination } from "./clockify.js";
import { iso } from "./source.js";
import type { LentRates, MemberRates } from "./store.js";

/**
 * From when a rate counts that the import sets at this moment: a minute earlier. Clockify refuses a rate that counts from
 * the future, and the add-on's clock, which counts when an answer has no date, may be a little ahead.
 */
export const ratesFrom = (at: number) => iso(at - 60_000);

type Kind = keyof MemberRates;

/** Whether the member has a rate that the import sent. In Clockify a rate of 0 counts as none. */
const isLent = (lent: LentRates, now: MemberRates, kind: Kind) =>
  lent.sent.some((rates) => rates[kind] === (now[kind] ?? 0));

const wasSent = (lent: LentRates, kind: Kind) =>
  typeof lent.sent.at(-1)?.[kind] === "number";

/** Whether the import sent this rate and somebody else set another one since. */
const isReplaced = (lent: LentRates, now: MemberRates, kind: Kind) =>
  wasSent(lent, kind) &&
  !isLent(lent, now, kind) &&
  (now[kind] ?? 0) !== (lent.back[kind] ?? 0);

/**
 * What to keep before a member gets `rates` for the next rows. `now` are the member's rates in Clockify: one that the
 * import did not send is the member's own, also when somebody set it a moment ago, and comes back later. A member
 * without an own rate gets the `latest` one of the source.
 */
export function lend(
  member: Pick<LentRates, "projectId" | "userId" | "who">,
  rates: MemberRates,
  now: MemberRates,
  latest: MemberRates,
  at: number,
  lent?: LentRates,
): LentRates {
  const last = lent?.sent.at(-1);
  const back = (kind: Kind) =>
    lent && isLent(lent, now, kind)
      ? lent.back[kind]
      : (now[kind] ?? latest[kind]);
  return {
    ...member,
    since: lent?.since ?? ratesFrom(at),
    sent: [
      ...(last ? [last] : []),
      {
        hourlyCents: rates.hourlyCents ?? last?.hourlyCents ?? null,
        costCents: rates.costCents ?? last?.costCents ?? null,
      },
    ],
    back: { hourlyCents: back("hourlyCents"), costCents: back("costCents") },
  };
}

/** Whether somebody else changed one of the rates that the import had sent. */
export function isChanged(lent: LentRates, now: MemberRates): boolean {
  return (
    isReplaced(lent, now, "hourlyCents") || isReplaced(lent, now, "costCents")
  );
}

/**
 * Give a member the own rates again. A rate that somebody else changed stays, and then the answer is true. `recent` says
 * that the import set its rates a moment ago. A read can be old then, so the own rate is sent also when Clockify shows it
 * already.
 */
export async function giveBack(
  destination: Pick<Destination, "memberRates" | "setMemberRates">,
  lent: LentRates,
  recent = false,
): Promise<boolean> {
  const { projectId, userId, since, back } = lent;
  const now = await destination.memberRates(projectId, userId);
  // The project or the member is gone, and the rate with it.
  if (!now) return false;
  const own = (kind: Kind) =>
    isLent(lent, now, kind) ||
    (recent && wasSent(lent, kind) && !isReplaced(lent, now, kind))
      ? back[kind]
      : null;
  await destination.setMemberRates(projectId, userId, {
    hourlyCents: own("hourlyCents"),
    costCents: own("costCents"),
    since,
  });
  return isChanged(lent, now);
}
