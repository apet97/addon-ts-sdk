import type {
  InvariantEmulator,
  InvariantFault,
  InvariantStep,
  InvariantWorld,
} from "./invariants";
import { isPresent } from "./everyday";
import type { InvariantEntry } from "./records";

const SECOND = 1_000;
const HOUR = 3_600_000;
/** The longest entry that a step logs, in seconds. */
const LONGEST = 14_400;
/** A new entry starts at most this many hours before the twin's time, so a short window has entries in and out. */
const OLDEST_HOURS = 240;
/** A change picks one of this many latest entries of these steps, so it hits an entry that the add-on already knows. */
const RECENT = 8;

/** The deleted entries of each run that a later step can restore. */
const deleted = new WeakMap<InvariantEmulator, string[]>();

/** The entries of these steps and of the suite. A default step of the harness counts on its own entries. */
const entriesOf = (world: InvariantWorld) =>
  world.clock.state.entries.filter(({ id }) => !world.everyday(id));
const recent = (world: InvariantWorld) => entriesOf(world).slice(-RECENT);
/** The ones whose person can still change them: a step of the suite may let somebody leave. */
const present = (world: InvariantWorld, entries: readonly InvariantEntry[]) => {
  const here = new Set(world.clock.state.users.filter(isPresent).map(({ id }) => id));
  return entries.filter(({ userId }) => here.has(userId));
};
/** Clockify keeps the start and the end of an entry in whole seconds. */
const iso = (ms: number) => new Date(Math.floor(ms / SECOND) * SECOND).toISOString();
/** Clockify refuses a billable entry on the plan FREE. */
const canBill = (world: InvariantWorld) => world.setting.plan !== "FREE";

/** A length in whole seconds, so that a wrong rounding of minutes shows. */
const lengthOf = (world: InvariantWorld) => (1 + world.random.int(LONGEST)) * SECOND;

async function send(
  world: InvariantWorld,
  userId: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> {
  const response = await world.userFetch(userId)(
    new Request(`${world.clock.url}/workspaces/${world.workspaceId}${path}`, {
      method,
      headers: { "x-api-key": "local", "content-type": "application/json" },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    }),
  );
  if (!response.ok) throw new Error(`${method} ${path} returned ${response.status}.`);
  return response;
}

async function create(world: InvariantWorld, userId: string, body: object): Promise<string> {
  const response = await send(world, userId, "POST", "/time-entries", body);
  return ((await response.json()) as InvariantEntry).id;
}

/**
 * What the people of a workspace do with time entries, as steps for `checkInvariants`: log an entry, start and stop a
 * timer, change, delete and restore an entry, move one to another user, and let an hour pass with its scheduled jobs.
 * The twin sends the webhooks of each change but the move. Use them for an add-on that keeps a copy of time entries,
 * alone or beside its own steps.
 */
export const timeEntrySteps: readonly InvariantStep[] = [
  {
    name: "a user logs an entry",
    weight: 3,
    async run(world) {
      const userId = world.random.pick(world.people());
      if (!userId) return;
      const start = world.clock.now() - (5 + world.random.int(OLDEST_HOURS)) * HOUR;
      const id = await create(world, userId, {
        start: iso(start),
        end: iso(start + lengthOf(world)),
        billable: world.random.chance(0.5) && canBill(world),
        description: `Step ${world.random.int(1000)}`,
      });
      world.note(`${userId} logged ${id}`);
    },
  },
  {
    name: "a user starts a timer",
    async run(world) {
      const userId = world.random.pick(world.people());
      if (!userId) return;
      const start = iso(world.clock.now());
      world.note(
        `${userId} started ${await create(world, userId, { start, description: "Timer" })}`,
      );
    },
  },
  {
    name: "a user stops the timer",
    weight: 2,
    async run(world) {
      const timer = present(world, entriesOf(world)).find((entry) => !entry.timeInterval.end);
      if (!timer) return;
      await send(world, timer.userId, "PATCH", `/user/${timer.userId}/time-entries`, {
        end: iso(world.clock.now()),
      });
      world.note(`${timer.userId} stopped ${timer.id}`);
    },
  },
  {
    name: "a user changes an entry",
    weight: 2,
    async run(world) {
      const entry = world.random.pick(
        present(world, recent(world)).filter((item) => item.timeInterval.end),
      );
      if (!entry) return;
      const { start } = entry.timeInterval;
      await send(world, entry.userId, "PUT", `/time-entries/${entry.id}`, {
        start,
        end: iso(Date.parse(start) + lengthOf(world)),
        billable: !entry.billable && canBill(world),
        description: `Changed ${world.random.int(1000)}`,
      });
      world.note(`${entry.userId} changed ${entry.id}`);
    },
  },
  {
    name: "a user deletes an entry",
    weight: 2,
    async run(world) {
      const entry = world.random.pick(present(world, recent(world)));
      if (!entry) return;
      await send(world, entry.userId, "DELETE", `/time-entries/${entry.id}`);
      deleted.set(world.clock, [...(deleted.get(world.clock) ?? []), entry.id]);
      world.note(`${entry.userId} deleted ${entry.id}`);
    },
  },
  {
    name: "a user restores a deleted entry",
    async run(world) {
      const timeEntryId = deleted.get(world.clock)?.pop();
      if (!timeEntryId) return;
      const twin = world.clock as unknown as {
        act(change: string, input: { timeEntryId: string }): Promise<unknown>;
      };
      await twin.act("timeEntries.restore", { timeEntryId });
      world.note(`restored ${timeEntryId}`);
    },
  },
  {
    // The twin has no request for this move, so it sends no webhook. A copy learns of it from the lists.
    name: "an entry moves to another user",
    async run(world) {
      const entry = world.random.pick(recent(world).filter((item) => item.timeInterval.end));
      const to = world.random.pick(world.people().filter((id) => id !== entry?.userId));
      if (!entry || !to) return;
      world.note(`${entry.id} moved from ${entry.userId} to ${to}`);
      Object.assign(entry, { userId: to });
    },
  },
  {
    name: "an hour passes",
    async run(world) {
      world.note(`schedules: ${JSON.stringify(await world.runSchedules())}`);
    },
  },
];

/**
 * Faults that a copy of time entries must survive, for `checkInvariants`: a lost and a repeated delivery, a rate limit,
 * a server error, and a list page that is short or comes twice.
 */
export const timeEntryFaults: readonly InvariantFault[] = [
  { kind: "webhook-lost" },
  { kind: "webhook-repeat" },
  { kind: "clockify-429", operation: "timeEntries.listForUser", retryAfter: 0 },
  { kind: "server-error", operation: "timeEntries.get" },
  { kind: "server-error", operation: "timeEntries.listForUser" },
  { kind: "partial-page", operation: "timeEntries.listForUser" },
  { kind: "repeat-page", operation: "timeEntries.listForUser" },
];
