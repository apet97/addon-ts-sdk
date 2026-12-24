import { cloneOf } from "../shared/clone";
import { iso, people, records, startOfDay } from "./edge-workspace";
import type { TwinEmulator } from "./emulator";
import { steady } from "./every-answer";
import { isWrite } from "./limited-writes";
import type { OpenTwinOptions, Twin, TwinReply } from "./twin";
import { exampleDeliveries } from "./workspace";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Clockify sends a refused delivery again within about a minute. */
const REDELIVERY = 61_000;
const SLOT = 300_000;
const JOBS = "the scheduled jobs run";

/** A webhook event of the add-on with an example body, as `webhookExamples` in `src/generated/fixtures.ts` lists it. */
export interface EventExample {
  readonly event: string;
  readonly path: string;
  readonly payload: object;
}

/** How many writes to Clockify a change caused, and what the add-on sent, to outside services too. */
interface Caused {
  readonly writes: number;
  readonly sent: readonly unknown[];
}
type Work = readonly [name: string, act: () => Promise<unknown>];

const ID = /\b[0-9a-f]{24}\b/g;

const isEntryEvent = ({ event }: EventExample) => /TIMER|TIME_ENTRY/.test(event);

/** What the owner does with time entries. The emulator sends the events of each change. */
function entryChanges<E extends TwinEmulator>(twin: Twin<E>): Work[] {
  const today = startOfDay(twin.now());
  const entry = (description: string, start: number, end?: number) => ({
    description,
    projectId: records.project,
    taskId: records.task,
    tagIds: [records.tag],
    start: iso(start),
    ...(end !== undefined && { end: iso(end) }),
  });
  const done = (reply: TwinReply) => {
    if (reply.status < 300) return reply.body as { id: string };
    throw new Error(`The emulator answered ${reply.status}: ${JSON.stringify(reply.body)}`);
  };
  const save = async (body: object) => done(await twin.user("POST", "/time-entries", body));
  const midnight = today - 3 * DAY;
  let id = "";
  return [
    [
      "an entry over two midnights is saved",
      // In the workspace of the morning the running timer starts at 07:30, so before this end.
      () => save(entry("Two midnights", today - DAY - 2 * HOUR, today + 7.75 * HOUR)),
    ],
    [
      "an entry that ends at midnight is saved",
      async () => ({ id } = await save(entry("Until midnight", midnight - 2 * HOUR, midnight))),
    ],
    [
      "that entry gets an hour more",
      async () => {
        const longer = entry("Until midnight", midnight - 2 * HOUR, midnight + HOUR);
        return done(await twin.user("PUT", `/time-entries/${id}`, longer));
      },
    ],
    ["that entry is deleted", async () => done(await twin.user("DELETE", `/time-entries/${id}`))],
    [
      "an entry of today is saved while a timer runs",
      () => save(entry("Today", today + HOUR, today + 2 * HOUR)),
    ],
    [
      "the running timer is stopped",
      async () => {
        const end = iso(Math.floor(twin.now() / 1_000) * 1_000);
        return done(await twin.user("PATCH", `/user/${people.owner}/time-entries`, { end }));
      },
    ],
    ["a timer is started", () => save(entry("New timer", Math.floor(twin.now() / 1_000) * 1_000))],
  ];
}

/**
 * What the add-on sends to Clockify and to outside services by itself: after the changes that its webhooks `events` are
 * about and, with `jobs`, in its scheduled jobs. `start` starts the add-on in `edgeWorkspace`, with the transport that
 * this function gives it. All of it happens in a second workspace too, where Clockify fails the last write that each
 * change causes and then sends the event again. An add-on that finds what it has already done makes the same writes there.
 * The generated `tests/answers.test.ts` compares the result with the recorded one.
 */
export async function everyEvent<E extends TwinEmulator>(
  start: (transport: OpenTwinOptions<E>["transport"]) => Promise<Twin<E>>,
  events: readonly EventExample[],
  { jobs = false }: { readonly jobs?: boolean } = {},
): Promise<Record<string, unknown>> {
  /** What each change causes. `failing` says for a change which of its writes fails. */
  const play = async (failing: ReadonlyMap<string, number>) => {
    let sent: string[] = [];
    let untilFailure = 0;
    const twin = await start(async (request, next) => {
      if (!isWrite(request)) return next(request);
      if (--untilFailure === 0)
        return Response.json({ message: "Internal error", code: 500 }, { status: 500 });
      const line = `${request.method} ${new URL(request.url).pathname} ${await cloneOf(request).text()}`;
      const response = await next(request);
      if (response.ok) sent.push(line);
      return response;
    });
    const { clock, outside } = twin;
    const known = new Set(JSON.stringify([clock.workspaceId, clock.state]).match(ID));
    /** The ID of a new record is another one after a failure. */
    const named = (line: string) => line.replace(ID, (id) => (known.has(id) ? id : "{new}"));
    const works = events.some(isEntryEvent) ? entryChanges(twin) : [];
    for (const { event, path, payload } of events.filter((each) => !isEntryEvent(each)))
      for (const example of exampleDeliveries(event, payload, clock.state)) {
        const body = { ...example.payload, workspaceId: clock.workspaceId };
        const send = () => clock.sendWebhook(event, body, { path });
        // The emulator sends only its own events again.
        works.push([
          `${event} about ${example.about}`,
          async () => (await send()).ok || (await send()),
        ]);
      }
    if (jobs) works.push([JOBS, () => twin.runSchedules()]);
    const begin = twin.now();
    const caused = new Map<string, Caused>();
    for (const [index, [name, act]] of works.entries()) {
      // Each change comes at the same time in both workspaces, however long the add-on waited before it.
      await twin.advance(begin + index * SLOT - twin.now());
      sent = [];
      untilFailure = failing.get(name) ?? 0;
      const calls = outside.calls.length;
      await act();
      await twin.advance(REDELIVERY);
      const told = outside.calls
        .slice(calls)
        .map((call) => `${call.method} ${call.path} of outside.${call.service ?? ""} ${call.body}`);
      // Two writes at the same time have no fixed order.
      caused.set(name, {
        writes: sent.length,
        sent: steady([...sent, ...told].map(named).sort()) as unknown[],
      });
    }
    return { caused, errors: twin.errors };
  };
  const { caused, errors } = await play(new Map());
  const failing = [...caused].flatMap(([name, { writes }]) =>
    writes && name !== JOBS ? [[name, writes] as const] : [],
  );
  const failed = failing.length ? (await play(new Map(failing))).caused : caused;
  const differs = [...failed].filter(
    ([name, { sent }]) => JSON.stringify(sent) !== JSON.stringify(caused.get(name)?.sent),
  );
  const shown = (all: Iterable<[string, Caused]>) =>
    Object.fromEntries([...all].map(([name, { sent }]) => [name, sent.length ? sent : "nothing"]));
  return {
    ...shown(caused),
    ...(errors.length && { errors: steady(errors) }),
    "after a write that failed": differs.length ? shown(differs) : "the same",
  };
}
