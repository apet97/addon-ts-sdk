/** What goes wrong around a default step of `checkInvariants`: in Clockify's answers, its deliveries or the process. */
import { isPresent, until, type Declared, type People } from "./everyday";
import type { DefaultName } from "./invariants";
import { isWrite, limited } from "./limited-writes";
import type { VirtualTime } from "./virtual-time";
import { cloneOf } from "../shared/clone";

const MINUTE = 60_000;
/** A client without a deadline of its own would wait forever, and so would the test. */
const HANG_MS = 5 * MINUTE;
/** More requests than one step makes. */
const EVERY_REQUEST = 10_000;
/**
 * The pauses of Clockify before it sends a refused delivery again. The first three are measured. The fourth is documented,
 * not measured: https://clockify.me/help/administration/api-webhook-settings says four repeats, the last after 72 hours.
 */
const REDELIVERY_MS = [1, 11, 31, 72 * 60].map((minutes) => minutes * MINUTE);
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
  scheduled?(request: Request, run: number): Promise<void>;
  /** What a scheduled job stored in the database or sent to an outside service, in the same runs. */
  gave?(text: string, run: number): void;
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
  /**
   * Do the work while each database call and each request of the add-on takes a millisecond. Without it nothing in this
   * process takes time, so of two deliveries that come together one is done before the other begins.
   */
  slowly<T>(work: () => Promise<T>): Promise<T>;
}

export interface EverydayFault {
  readonly name: DefaultName;
  /** Whether it can happen to this add-on, or why it is left out. */
  readonly applies: (facts: Declared) => boolean | string;
  /**
   * Why nothing in this add-on can meet it, although it applies. It still plays, so that the runs of a seed stay the
   * same, and the report gives this reason in place of "Never came".
   */
  readonly misses?: (facts: Declared) => string | undefined;
  /** The step beside it: one that delivers events of an entry, or any. */
  readonly entry?: boolean;
  /** Whether the steps beside it change one entry more than once, or never: a later delivery repairs some mistakes. */
  readonly again?: boolean;
  /** Only a scheduled job can repair it. After every other fault the redeliveries are enough for the rules. */
  readonly jobRepairs?: boolean;
  start(context: FaultContext): Trouble;
}

/** Whether a request changes nothing: Clockify also reads a filtered list and a report with POST. */
const isRead = (request: Request) =>
  !isWrite(request) ||
  (request.method === "POST" &&
    /\/(?:audit-log|batch|info|logs|time-off\/requests|totals)$/.test(
      new URL(request.url).pathname,
    ));

/**
 * The records that a request is about: the ones in its path, or the only one that the body of a read names. A body with
 * several records asks for all of them at once, so a job is right to stop when that fails.
 */
async function recordsOf(request: Request, workspaceId: string): Promise<readonly string[]> {
  const idsIn = (text: string) =>
    [...new Set(text.match(ID) ?? [])].filter((id) => id !== workspaceId);
  const inPath = idsIn(new URL(request.url).pathname);
  if (inPath.length || request.method !== "POST" || !isRead(request)) return inPath;
  const inBody = idsIn(await cloneOf(request).text());
  return inBody.length === 1 ? inBody : [];
}

const reads = ({ operations }: Declared) => operations.length > 0;
const hears = ({ events }: Declared) => events.some((name) => /TIME_ENTRY|TIMER/.test(name));
const updates = ({ operations }: Declared) => operations.includes("timeEntries.update");
const lists = ({ operations }: Declared) => operations.some((name) => /\.list/.test(name));
/** `shifted` takes a record out of these lists. */
const missesList = ({ operations }: Declared) =>
  operations.some((name) =>
    /^(?:projects|clients|tags)\.list$|^timeEntries\.listForUser$/.test(name),
  )
    ? undefined
    : "the add-on reads no list of a person's entries, of projects, of clients or of tags";
const writes = ({ operations }: Declared) =>
  operations.some((name) => !/^reports\./.test(name) && !/\.(?:get|list|find|search)/.test(name));

/** Whether a text names a record of the workspace: with its ID, its name or its email address. */
function namesRecord(text: string, { world }: People): boolean {
  const records = Object.values(world.clock.state).filter(Array.isArray).flat() as {
    readonly id?: unknown;
    readonly name?: unknown;
    readonly email?: unknown;
  }[];
  return records.some((record) =>
    [record.id, record.name, record.email].some(
      (value) => typeof value === "string" && value !== "" && text.includes(value),
    ),
  );
}

const answer = (status: number, message: string) =>
  Response.json({ code: status === 500 ? 500 : 501, message }, { status });
const accepted = () => new Response(null, { status: 200 });

/** The same delivery once more. As in the recorded redeliveries, each attempt has an idempotency key of its own. */
function sentAgain(request: Request): Request {
  const again = new Request(cloneOf(request));
  again.headers.set("idempotency-key", crypto.randomUUID());
  return again;
}

/** Deliver a request that was held back, and send it again as Clockify does while the add-on refuses it. */
async function post(request: Request, next: Send, time: VirtualTime) {
  for (const pause of [0, ...REDELIVERY_MS]) {
    if (pause) await time.advance(pause);
    const { status } = await next(pause ? sentAgain(request) : cloneOf(request));
    if (status < 300) return;
  }
}

/**
 * Hold back the deliveries of the step until its end, and then give the last two, whose order matters most, to `together`.
 * None of them comes earlier: a delivery that Clockify makes for a write of the add-on would keep that write waiting.
 */
const pair =
  (
    together: (
      earlier: () => Promise<void>,
      later: () => Promise<void>,
      context: FaultContext,
    ) => Promise<unknown>,
  ) =>
  (context: FaultContext): Trouble => {
    const held: (() => Promise<void>)[] = [];
    return {
      deliver(request, next) {
        held.push(() => post(request, next, context.time));
        return Promise.resolve(accepted());
      },
      async end() {
        const later = held.pop();
        const earlier = held.pop();
        for (const give of held) await give();
        if (!earlier || !later) return later?.();
        context.hit();
        await together(earlier, later, context);
      },
    };
  };

const EDITED = "Edited by a person meanwhile";

/** When a person edits the entry. Each time the add-on can still read the entry again before it writes. */
type Moment =
  | "while its delivery was on the way"
  | "while the add-on waited for a 429"
  | "after a write whose answer got lost";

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
        if (request.method !== "PUT" || edited || !entryId || !people.mayChange(entryId))
          return next(request);
        if (moment === "while its delivery was on the way") return next(request);
        const lost = moment === "after a write whose answer got lost";
        if (lost) await next(request);
        await change(entryId);
        if (lost) throw new TypeError("fetch failed");
        return limited();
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

const ONE_RECORD = /\/(?:time-entries|projects|clients|tags)\/[0-9a-f]{24}$/;

/**
 * A record goes between two pages of a list, so the next page begins one record later and a record that is still there
 * is on neither. With `alsoAgain` the add-on gets no answer when it looks a second time, at the list or at one record.
 */
const shifted =
  (alsoAgain: boolean) =>
  ({ people, hit }: FaultContext): Trouble => {
    let gone = false;
    let removal: Promise<unknown> | undefined;
    /** What the first page of each list gave. */
    const firstPages = new Map<string, readonly string[]>();
    return {
      async request(request, next) {
        const { pathname, searchParams } = new URL(request.url);
        const later = Number(searchParams.get("page") ?? 1) > 1;
        if (gone) {
          const again = !later && (firstPages.has(pathname) || ONE_RECORD.test(pathname));
          return alsoAgain && again && request.method === "GET"
            ? answer(500, "Internal Server Error")
            : next(request);
        }
        const list = /\/user\/[0-9a-f]{24}\/time-entries$/.test(pathname)
          ? "entries"
          : /\/(projects|clients|tags)$/.exec(pathname)?.[1];
        if (request.method !== "GET" || !list) return next(request);
        if (later) {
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
            if (record.userId === undefined) rows.splice(rows.indexOf(record), 1);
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
        return next(sentAgain(request));
      },
    }),
  },
  {
    name: "Clockify hangs on a read",
    applies: reads,
    start({ hit, time }) {
      /** The read that hangs, until it ends. */
      let read: Promise<void> | undefined;
      return {
        async request(request, next) {
          if (read || isWrite(request)) return next(request);
          hit();
          const { signal } = request;
          read = new Promise((end) => {
            signal.addEventListener("abort", () => end(), { once: true });
            void time.sleep(HANG_MS).then(end);
          });
          await read;
          throw signal.reason ?? new TypeError("fetch failed");
        },
        async end() {
          // Clockify gives up on a lifecycle event before the add-on gives up on the read, which must not keep the next
          // step waiting.
          await read;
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
      /** The runs after the fault that did something for single records. */
      const forRecords = new Set<number>();
      return {
        gave(text, run) {
          if (over && namesRecord(text, people)) forRecords.add(run);
        },
        async scheduled(request, run) {
          if (over && !isRead(request)) forRecords.add(run);
          const { pathname } = new URL(request.url);
          const at = `${run} ${request.method} ${pathname.replace(ID, "{id}")}`;
          const runs = asked[over ? "after" : "during"];
          const ids = [...(await recordsOf(request, people.world.workspaceId))];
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
            const what = at.slice(at.indexOf(" ") + 1);
            const had = new Set(requests.flat());
            // A later run that takes this record again shows how many a run takes. It can be a part of them, and then the
            // run above had its part too.
            // A run that gives only one result of all records, such as a total, is right to stop: without this record
            // the result would be wrong.
            const whole = [...asked.after]
              .filter(
                ([later]) => later.endsWith(` ${what}`) && forRecords.has(Number.parseInt(later)),
              )
              .map(([, all]) => new Set(all.flat()))
              .find((all) => all.has(record!) && all.size > had.size);
            if (!whole) continue;
            const forgotten = [...whole].filter((id) => !had.has(id));
            return {
              rule: INVARIANT_REST,
              message:
                `While each ${what} of record ${record} failed, no scheduled job sent it for ${forgotten.length} ` +
                `other records, such as ${forgotten[0]}. Go over the records with forEachRecord, which ` +
                "goes on with the next one and lets the job fail at its end.",
            };
          }
          return undefined;
        },
        async request(request, next) {
          const ids = await recordsOf(request, people.world.workspaceId);
          // A job goes over many records, so it meets the fault before a delivery does.
          if (onSchedule() || !people.facts.scheduled) record ??= ids[0];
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
    start: pair((earlier, later, { slowly }) => slowly(() => Promise.all([earlier(), later()]))),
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
    name: "Clockify limits the rate of writes for a second",
    jobRepairs: true,
    applies: writes,
    start({ hit, time }) {
      let over: number | undefined;
      return {
        async request(request, next) {
          if (!isWrite(request)) return next(request);
          over ??= time.now() + 1_000;
          if (time.now() >= over) return next(request);
          hit();
          return limited();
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
    name: "a person edits the entry after a write whose answer got lost",
    applies: updates,
    entry: true,
    start: meanwhile("after a write whose answer got lost"),
  },
  {
    name: "a record goes while a list is read",
    jobRepairs: true,
    applies: lists,
    misses: missesList,
    start: shifted(false),
  },
  {
    name: "a record goes while a list is read, and the second look fails",
    jobRepairs: true,
    applies: lists,
    misses: missesList,
    start: shifted(true),
  },
];
