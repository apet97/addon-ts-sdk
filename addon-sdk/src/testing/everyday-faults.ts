/** What goes wrong around a default step of `checkInvariants`: in Clockify's answers, its deliveries or the process. */
import { isPresent, type Declared, type People } from "./everyday";
import type { DefaultName } from "./invariants";
import type { VirtualTime } from "./virtual-time";
import { cloneOf } from "../shared/clone";

const MINUTE = 60_000;
/** A client without a deadline of its own would wait forever, and so would the test. */
const HANG_MS = 5 * MINUTE;
/** More requests than one step makes. */
const EVERY_REQUEST = 10_000;
/** The measured pauses of Clockify before it sends a refused delivery again. */
const REDELIVERY_MS = [1, 11, 31, 31, 31].map((minutes) => minutes * MINUTE);
const ID = /[0-9a-f]{24}/g;

export const INVARIANT_PERSON_EDIT = "the add-on keeps what a person changed meanwhile";
export const INVARIANT_REST = "a record that fails stops no other record";

type Send = (request: Request) => Promise<Response>;

/** One fault while it lasts. */
export interface Trouble {
  /** Stand between the add-on and Clockify. */
  request?(request: Request, next: Send): Promise<Response>;
  /** Stand between Clockify's delivery and the add-on. */
  deliver?(request: Request, next: Send): Promise<Response>;
  /** The fault ends: deliver what was held back. */
  end?(): Promise<void>;
  /** A request of a scheduled job, while the fault lasts and in the runs after it. `run` counts the runs of the jobs. */
  scheduled?(request: Request, run: number): void;
  /** The built-in rule that the add-on broke, when it did what the fault does not excuse. */
  verdict?(): { readonly rule: string; readonly message: string } | undefined;
}

export interface FaultContext {
  readonly people: People;
  readonly time: VirtualTime;
  /** The fault happened: a request or a delivery met it. */
  hit(): void;
  /** Whether the scheduled jobs run now. */
  onSchedule(): boolean;
  /** End the process of the add-on. The harness starts a new one after the step. */
  crash(): void;
}

export interface EverydayFault {
  readonly name: DefaultName;
  /** Whether it can happen to this add-on, or why it is left out. */
  readonly applies: (facts: Declared) => boolean | string;
  /** The step beside it: one that delivers events of an entry, or any. */
  readonly entry?: boolean;
  /** Whether the steps beside it change one entry more than once, or never: a later delivery repairs some mistakes. */
  readonly again?: boolean;
  /** Only a scheduled job can repair it. After every other fault the redeliveries are enough for the rules. */
  readonly jobRepairs?: boolean;
  start(context: FaultContext): Trouble;
}

const reads = ({ operations }: Declared) => operations.length > 0;
const hears = ({ events }: Declared) => events.some((name) => /TIME_ENTRY|TIMER/.test(name));
const updates = ({ operations }: Declared) => operations.includes("timeEntries.update");
/** A write of the add-on to Clockify. A report is read with POST. */
const isWrite = ({ method, url }: Request) =>
  method !== "GET" && !/\/reports?\//.test(new URL(url).pathname);
const writes = ({ operations }: Declared) =>
  operations.some((name) => !/^reports\./.test(name) && !/\.(?:get|list|find|search)/.test(name));

const answer = (status: number, message: string) =>
  Response.json({ code: status === 500 ? 500 : 501, message }, { status });
const accepted = () => new Response(null, { status: 200 });

/** Deliver a request that was held back, and send it again as Clockify does while the add-on refuses it. */
async function post(request: Request, next: Send, time: VirtualTime) {
  for (const pause of [0, ...REDELIVERY_MS]) {
    if (pause) await time.advance(pause);
    const { status } = await next(cloneOf(request));
    if (status < 300) return;
  }
}

/** Hold back the last two deliveries of the step, whose order matters most, and then give both to `together`. */
const pair =
  (together: (earlier: () => Promise<void>, later: () => Promise<void>) => Promise<unknown>) =>
  ({ hit, time }: FaultContext): Trouble => {
    const held: (() => Promise<void>)[] = [];
    return {
      async deliver(request, next) {
        held.push(() => post(request, next, time));
        if (held.length > 2) await held.shift()!();
        return accepted();
      },
      async end() {
        const [earlier, later] = [held.at(0), held.at(1)];
        if (!earlier || !later) return earlier?.();
        hit();
        await together(earlier, later);
      },
    };
  };

/** Wait until Clockify took a change of a person. The change can also be refused. */
async function until(taken: () => boolean) {
  for (let turn = 0; turn < 100 && !taken(); turn++)
    await new Promise<void>((resolve) => void setTimeout(resolve, 1));
}

const EDITED = "Edited by a person meanwhile";

/** When a person edits the entry. Each time the add-on can still read the entry again before it writes. */
type Moment = "while its delivery was on the way" | "while the add-on waited for a 429";

/** A person gives the entry that the add-on changes another description. */
const meanwhile =
  (moment: Moment) =>
  ({ people, hit }: FaultContext): Trouble => {
    let edited: string | undefined;
    let edit: Promise<unknown> | undefined;
    const change = async (entryId: string) => {
      edited = entryId;
      hit();
      // The delivery of the edit can wait for this very request, so nobody waits for the delivery here.
      edit = people.edit(entryId, { description: EDITED }).catch(() => undefined);
      await until(() => people.entry(entryId)?.description === EDITED);
    };
    return {
      async deliver(request, next) {
        if (moment === "while its delivery was on the way" && !edited) {
          const { id: entryId } = (await cloneOf(request).json()) as { id: string };
          if (people.entry(entryId) && people.mayChange(entryId)) await change(entryId);
        }
        return next(request);
      },
      async request(request, next) {
        const entryId = /\/time-entries\/([0-9a-f]{24})$/.exec(new URL(request.url).pathname)?.[1];
        const waits = moment === "while the add-on waited for a 429" && request.method === "PUT";
        if (!waits || edited || !entryId || !people.mayChange(entryId)) return next(request);
        await change(entryId);
        return Response.json(
          { message: "Too many requests!" },
          { status: 429, headers: { "Retry-After": "1" } },
        );
      },
      async end() {
        await edit;
      },
      verdict() {
        const held =
          edited && people.saved.get(edited) === EDITED ? people.entry(edited) : undefined;
        if (held && !held.description?.includes(EDITED))
          return {
            rule: INVARIANT_PERSON_EDIT,
            message:
              `A person changed the description of entry ${held.id} ${moment}, and the add-on ` +
              `wrote ${JSON.stringify(held.description)} over it. Read the record again before each send: pass read to writeOnce.`,
          };
        return undefined;
      },
    };
  };

export const EVERYDAY_FAULTS: readonly EverydayFault[] = [
  {
    name: "one operation fails while the others work",
    jobRepairs: true,
    applies: reads,
    start({ people, hit }) {
      const operation = people.random.pick(people.facts.operations)!;
      const { clock } = people.world;
      people.world.note(`${operation} fails`);
      clock.inject({ kind: "server-error", operation, remaining: EVERY_REQUEST });
      return {
        async request(request, next) {
          const response = await next(request);
          if (response.headers.get("X-Clockify-Emulator-Fault") === "server-error") hit();
          return response;
        },
        async end() {
          clock.clearFaults?.(
            (fault) => fault.operation === operation && Number(fault.remaining) > EVERY_REQUEST / 2,
          );
        },
      };
    },
  },
  {
    name: "a delivery comes twice",
    applies: hears,
    entry: true,
    start: ({ hit }) => ({
      async deliver(request, next) {
        hit();
        await next(cloneOf(request));
        return next(request);
      },
    }),
  },
  {
    name: "Clockify hangs on a read",
    applies: reads,
    start({ hit, time }) {
      let hung = false;
      return {
        request(request, next) {
          if (hung || isWrite(request)) return next(request);
          hung = true;
          hit();
          return new Promise((_, reject) => {
            const { signal } = request;
            const end = () => reject(signal.reason ?? new TypeError("fetch failed"));
            signal.addEventListener("abort", end, { once: true });
            void time.sleep(HANG_MS).then(end);
          });
        },
      };
    },
  },
  {
    name: "two deliveries come in the wrong order",
    applies: hears,
    entry: true,
    again: true,
    start: pair(async (earlier, later) => {
      await later();
      await earlier();
    }),
  },
  {
    name: "the requests of one record fail",
    jobRepairs: true,
    applies: reads,
    start({ people, hit, onSchedule }) {
      let record: string | undefined;
      let over = false;
      /** The records of each request that the jobs sent to one path in one run, during the fault and after it. */
      const asked = { during: new Map<string, string[][]>(), after: new Map<string, string[][]>() };
      return {
        scheduled(request, run) {
          const { pathname } = new URL(request.url);
          const at = `${run} ${pathname.replace(ID, "{id}")}`;
          const ids = [...(pathname.match(ID) ?? [])].filter(
            (id) => id !== people.world.workspaceId,
          );
          const runs = asked[over ? "after" : "during"];
          runs.set(at, [...(runs.get(at) ?? []), ids]);
        },
        async end() {
          over = true;
        },
        verdict() {
          if (!record) return undefined;
          for (const [at, requests] of asked.during) {
            // The run went on when it asked for another record after the last answer for this one.
            if (!requests.at(-1)!.includes(record)) continue;
            const path = at.slice(at.indexOf(" ") + 1);
            const had = new Set(requests.flat());
            // A later run that takes this record again shows how many a run takes. It can be a part of them, and then the
            // run above had its part too.
            const whole = [...asked.after]
              .filter(([later]) => later.endsWith(` ${path}`))
              .map(([, all]) => new Set(all.flat()))
              .find((all) => all.has(record!) && all.size > had.size);
            if (!whole) continue;
            const forgotten = [...whole].filter((id) => !had.has(id));
            return {
              rule: INVARIANT_REST,
              message:
                `While each GET ${path} of record ${record} failed, no scheduled job sent it for ${forgotten.length} ` +
                `other records, such as ${forgotten[0]}. Go over the records with forEachRecord, which ` +
                "goes on with the next one and lets the job fail at its end.",
            };
          }
          return undefined;
        },
        async request(request, next) {
          const ids: readonly string[] = new URL(request.url).pathname.match(ID) ?? [];
          // A job goes over many records, so it meets the fault before a delivery does.
          if (onSchedule() || !people.facts.scheduled)
            record ??= ids.find((id) => id !== people.world.workspaceId);
          if (!record || !ids.includes(record)) return next(request);
          hit();
          return answer(500, "Internal Server Error");
        },
      };
    },
  },
  {
    name: "a delivery comes late",
    applies: hears,
    entry: true,
    start({ hit, time }) {
      const held: { request: Request; next: Send }[] = [];
      return {
        async deliver(request, next) {
          if (held.length) return next(request);
          hit();
          held.push({ request, next });
          return accepted();
        },
        async end() {
          await time.advance(10 * MINUTE);
          for (const { request, next } of held) await post(request, next, time);
        },
      };
    },
  },
  {
    name: "a new entry is not found at first",
    again: false,
    applies: ({ operations }) => operations.includes("timeEntries.get"),
    entry: true,
    start({ people, hit }) {
      // Each control waits for the next new entry.
      for (let entries = 0; entries < 3; entries++)
        people.world.clock.inject({ kind: "not-visible", resource: "timeEntries", remaining: 1 });
      return {
        async request(request, next) {
          const response = await next(request);
          if (response.headers.get("X-Clockify-Emulator-Fault") === "not-visible") hit();
          return response;
        },
        async end() {
          people.world.clock.clearFaults?.((fault) => fault.kind === "not-visible");
        },
      };
    },
  },
  {
    name: "the process stops in the middle of a job",
    jobRepairs: true,
    applies: ({ scheduled, operations }) => scheduled && operations.length > 0,
    start({ people, hit, crash }) {
      let left = 1 + people.random.int(3);
      return {
        request(request, next) {
          if (left < 0 || --left > 0) return next(request);
          if (left === 0) {
            left = -1;
            hit();
            crash();
          }
          return new Promise(() => undefined);
        },
      };
    },
  },
  {
    name: "two deliveries come at the same time",
    applies: hears,
    entry: true,
    // The kit takes the deliveries about one entry one after the other, so they are about two.
    again: false,
    start: pair((earlier, later) => Promise.all([earlier(), later()])),
  },
  {
    name: "Clockify refuses a write",
    applies: writes,
    entry: true,
    start({ people, hit }) {
      let refused = false;
      return {
        async request(request, next) {
          if (refused || !isWrite(request)) return next(request);
          refused = true;
          hit();
          return people.random.chance(0.5)
            ? answer(403, "Access Denied")
            : answer(400, "The request is not valid.");
        },
      };
    },
  },
  {
    name: "a delivery never comes",
    jobRepairs: true,
    applies: (facts) =>
      hears(facts) &&
      (facts.scheduled || "no scheduled job reads Clockify, so nothing tells the add-on about it"),
    entry: true,
    start({ hit }) {
      return {
        async deliver() {
          hit();
          return accepted();
        },
      };
    },
  },
  {
    name: "a person edits the entry while its delivery is on the way",
    applies: (facts) => hears(facts) && updates(facts),
    entry: true,
    start: meanwhile("while its delivery was on the way"),
  },
  {
    name: "a person edits the entry while a 429 is waited out",
    applies: updates,
    entry: true,
    start: meanwhile("while the add-on waited for a 429"),
  },
  {
    name: "a record goes while a list is read",
    jobRepairs: true,
    applies: ({ operations }) => operations.some((name) => /\.list/.test(name)),
    start({ people, hit }) {
      let gone = false;
      let removal: Promise<unknown> | undefined;
      /** What the first page of each list gave. */
      const firstPages = new Map<string, readonly string[]>();
      return {
        async request(request, next) {
          const { pathname, searchParams } = new URL(request.url);
          const list = /\/user\/[0-9a-f]{24}\/time-entries$/.test(pathname)
            ? "entries"
            : /\/(projects|clients|tags)$/.exec(pathname)?.[1];
          if (gone || request.method !== "GET" || !list) return next(request);
          if (Number(searchParams.get("page") ?? 1) > 1) {
            const rows = people.world.clock.state[list] as { id: string; userId?: string }[];
            const present = new Set(
              (people.world.clock.state.users as { id: string }[])
                .filter(isPresent)
                .map(({ id }) => id),
            );
            const record = rows.find(
              ({ id, userId }) =>
                people.owns(id) &&
                (userId === undefined || present.has(userId)) &&
                firstPages.get(pathname)?.includes(id),
            );
            if (record) {
              gone = true;
              hit();
              people.world.note(`${record.id} went between two pages`);
              // The emulator has no answer to a read of a deleted entry, so an add-on with a job hears of it there.
              if (record.userId === undefined || people.facts.scheduled)
                rows.splice(rows.indexOf(record), 1);
              else {
                // As with an edit, the delivery can wait for this read.
                removal = people
                  .send(record.userId, "DELETE", `/time-entries/${record.id}`)
                  .catch(() => undefined);
                await until(() => !people.entry(record.id));
              }
            }
            return next(request);
          }
          const response = await next(request);
          const rows: unknown = response.ok ? await cloneOf(response).json() : [];
          if (Array.isArray(rows))
            firstPages.set(
              pathname,
              rows.map(({ id }: { id: string }) => id),
            );
          return response;
        },
        async end() {
          await removal;
        },
      };
    },
  },
];
