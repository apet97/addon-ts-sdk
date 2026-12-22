/**
 * The migration kit's business invariants, declared with defineInvariants and checked with checkInvariants of
 * @apet97/clockify-addon-sdk/testing against the Clockify twin. Each run imports CSV files and Harvest accounts one
 * after another under injected create faults, and sometimes the process dies after Clockify took a create and a new
 * process resumes the import from the SDK rows. In an outage among the rows with rates an import stops, and Close gives
 * the member the own rates back. A separate invariant compares every imported entry with the source data the test
 * generated, field by field.
 */
import assert from "node:assert/strict";
import {
  defineInvariants,
  type InvariantFault,
  type InvariantWorld,
} from "@apet97/clockify-addon-sdk/testing";
import type { AddonEmulator } from "@apet97/clockify115-testkit/addon";
import { tokenCodec } from "../src/generated/codec.js";
import type { Migration } from "../src/lib/store.js";
import {
  csvRows,
  entriesNamed,
  harvestResponse,
  harvestAccount,
  JOINED_PROJECT,
  JOB_OPTIONS,
  MEMBER,
  settledJob,
  type Reply,
  type SourceFact,
} from "./lab.js";

export const INVARIANTS = {
  once: "one source row never creates two destination entries",
  imported: "an import ends imported with every source row in Clockify",
  source:
    "each imported row is in Clockify as the source has it: person, start, end, project, billable and rates",
  totals: "the final check's expected and actual totals match",
} as const;

const ROWS = 6;
/** The zones an import reads its source times in, so an import that ignores the zone is caught. */
const ZONES = ["UTC", "Europe/Belgrade", "America/New_York"] as const;
/** The create that the dying process sends last. */
const CRASH_AT = 3;
const PUMP_MS = 500;

export function isEntryCreate(request: Request): boolean {
  return (
    request.method === "POST" &&
    /\/user\/[^/]+\/time-entries$/.test(new URL(request.url).pathname)
  );
}

type Twin = Pick<AddonEmulator, "state">;

interface TwinEntry {
  readonly userId?: string | null;
  readonly projectId?: string | null;
  readonly billable?: boolean | null;
  readonly hourlyRate?: { readonly amount?: number } | null;
  readonly costRate?: { readonly amount?: number } | null;
  readonly timeInterval?: {
    readonly start?: string;
    readonly end?: string | null;
  };
}

/**
 * How a Clockify entry differs from its source row. It reads the twin's stored entries and projects directly, so it
 * does not depend on the adapters, the engine or the kit's own final check.
 */
function differences(
  run: { readonly clock: Twin },
  fact: SourceFact,
  entry: TwinEntry,
): string[] {
  const projects = new Map(
    run.clock.state.projects.map((project) => [
      String(project.id),
      String(project.name),
    ]),
  );
  const found: string[] = [];
  const at = (text: string | null | undefined) =>
    text ? Date.parse(text) : Number.NaN;
  if (entry.userId !== fact.userId) found.push(`person ${entry.userId}`);
  if (at(entry.timeInterval?.start) !== fact.start)
    found.push(`start ${entry.timeInterval?.start}`);
  if (at(entry.timeInterval?.end) !== fact.end)
    found.push(`end ${entry.timeInterval?.end}`);
  const project = entry.projectId
    ? (projects.get(entry.projectId) ?? entry.projectId)
    : null;
  if (project !== fact.project) found.push(`project ${project}`);
  // The kit creates a missing project public, so every member it imports can log time on it.
  const row = run.clock.state.projects.find(
    (candidate) => String(candidate.id) === entry.projectId,
  ) as { public?: unknown; isPublic?: unknown } | undefined;
  if (
    row &&
    entry.projectId !== JOINED_PROJECT.id &&
    (row.public ?? row.isPublic) !== true
  )
    found.push(`project ${project} not public`);
  if (Boolean(entry.billable) !== fact.billable)
    found.push(`billable ${entry.billable}`);
  if (
    fact.billable &&
    fact.hourlyCents !== null &&
    entry.hourlyRate?.amount !== fact.hourlyCents
  )
    found.push(`rate ${entry.hourlyRate?.amount}`);
  if (fact.costCents !== null && entry.costRate?.amount !== fact.costCents)
    found.push(`cost rate ${entry.costRate?.amount}`);
  return found;
}

/** Source rows with more than one destination entry. */
function duplicates(
  run: { readonly clock: Twin },
  names: readonly string[],
): string[] {
  return names.filter((name) => entriesNamed(run.clock, name).length > 1);
}

/** Source rows with no destination entry. */
export function absent(
  run: { readonly clock: Twin },
  names: readonly string[],
): string[] {
  return names.filter((name) => entriesNamed(run.clock, name).length === 0);
}

/** What one run imported, and how its last import and final check ended. */
interface Run {
  readonly names: string[];
  /** What each source row must be in Clockify, by name, as the test data states it. */
  readonly facts: Map<string, SourceFact>;
  imports: number;
  last?: {
    readonly names: readonly string[];
    readonly migration: Migration;
    readonly check: Migration;
  };
  /** Set while the next import is to die after Clockify took its `at`th create. */
  crash?: { readonly at: number; creates: number; reached: boolean };
  /** Set while the next import is to lose Clockify after the first row that it wrote with a rate of the source. */
  outage?: { rated: boolean; reached: boolean };
}
const runs = new WeakMap<InvariantWorld, Run>();
function runOf(world: InvariantWorld): Run {
  let run = runs.get(world);
  if (!run)
    runs.set(world, (run = { names: [], facts: new Map(), imports: 0 }));
  return run;
}
const twinOf = (world: InvariantWorld) =>
  world.clock as unknown as AddonEmulator;

async function post(
  world: InvariantWorld,
  path: string,
  body: object = {},
): Promise<Reply> {
  const response = await world.action(path, body, { role: "admin" });
  assert.equal(response.status, 200, path);
  return (await response.json()) as Reply;
}

/** Wait for a job of the migration to end, letting virtual time pass. `until` ends the wait early with undefined. */
async function settled(
  world: InvariantWorld,
  subjectId: unknown,
): Promise<Migration>;
async function settled(
  world: InvariantWorld,
  subjectId: unknown,
  until: () => boolean,
): Promise<Migration | undefined>;
async function settled(
  world: InvariantWorld,
  subjectId: unknown,
  until?: () => boolean,
) {
  const early = new Error("ended early");
  try {
    return await settledJob(
      {
        db: world.db,
        identity: { workspaceId: world.workspaceId, addonId: world.addonId },
        addon: () => world.app,
        async pump() {
          if (until?.()) throw early;
          await world.advance(PUMP_MS);
        },
      },
      String(subjectId),
    );
  } catch (error) {
    if (error === early) return undefined;
    throw error;
  }
}

async function start(world: InvariantWorld) {
  const preview = await post(world, "/actions/preview");
  assert.equal(preview.status, "previewed", JSON.stringify(preview));
  assert.deepEqual(preview.blockers, []);
  const started = await post(world, "/actions/start", {
    digest: preview.digest,
  });
  assert.equal(started.status, "started", JSON.stringify(started));
  return started;
}

/** Continue a stopped import as an admin would, then run the final check and close the migration. */
async function finish(
  world: InvariantWorld,
  names: readonly string[],
  first: Migration,
) {
  let migration = first;
  for (let round = 1; round < 4 && migration.status === "stopped"; round++) {
    world.note(`stopped: ${migration.stop?.code}`);
    migration = await settled(world, (await start(world)).subjectId);
  }
  const started = await post(world, "/actions/reconcile");
  assert.equal(started.status, "started", JSON.stringify(started));
  const check = await settled(world, started.subjectId);
  runOf(world).last = { names, migration, check };
  // The page shows the import's progress until the migration is closed. The kit's progress rule checks the ID it asks for.
  const page = await world.clock.sendComponent("/components/migrate");
  assert.equal(page.status, 200);
  const closed = await post(world, "/actions/close", {
    migrationId: check.id,
  });
  assert.equal(closed.status, "closed");
}

interface TwinMember {
  readonly userId: string;
  readonly hourlyRate?: { readonly amount?: number } | null;
  readonly costRate?: { readonly amount?: number } | null;
}

/** The rates that the other member has in the joined project now. */
function ratesOfMember(world: InvariantWorld) {
  const project = twinOf(world).state.projects.find(
    ({ id }) => id === JOINED_PROJECT.id,
  ) as { memberships?: TwinMember[] } | undefined;
  const member = project?.memberships?.find((m) => m.userId === MEMBER.id);
  return [member?.hourlyRate?.amount, member?.costRate?.amount];
}

async function importCsv(
  world: InvariantWorld,
  costs = world.random.chance(0.5),
) {
  const run = runOf(world);
  const index = ++run.imports;
  const timeZone = world.random.pick(ZONES)!;
  world.note(`  zone ${timeZone}`);
  const { csv, names, facts } = csvRows(
    ROWS,
    // Every other import has notes longer than a short label, so a note cut short shows as a missing entry.
    `S${world.seed} I${index}${index % 2 ? " with a note longer than a short label" : ""}`,
    `s${world.seed}i${index}r`,
    timeZone,
    costs,
  );
  run.names.push(...names);
  for (const fact of facts) run.facts.set(fact.name, fact);
  const read = await post(world, "/actions/read", { csv, timeZone });
  assert.equal(read.status, "read", JSON.stringify(read));
  return names;
}

export const migrationInvariants = defineInvariants({
  env: {
    codec: tokenCodec(
      Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
        "base64",
      ),
    ),
    jobOptions: JOB_OPTIONS,
  },
  /**
   * The dying process: Clockify takes the create, and its answer never arrives. In the outage, no write arrives after the
   * first row with a rate.
   */
  async transport(request, next, world) {
    const { crash, outage } = runOf(world);
    if (outage) {
      if (outage.reached && request.method !== "GET")
        throw new TypeError("fetch failed");
      const response = await next(request);
      if (response.ok && request.url.endsWith("-rate")) outage.rated = true;
      if (response.ok && outage.rated && isEntryCreate(request))
        outage.reached = true;
      return response;
    }
    if (!crash || !isEntryCreate(request) || ++crash.creates !== crash.at)
      return next(request);
    await next(request);
    crash.reached = true;
    return new Promise<Response>(() => undefined);
  },
  invariants: [
    {
      name: INVARIANTS.once,
      check(world) {
        world.compared(runOf(world).names.length, "a row of a source");
        const twice = duplicates({ clock: twinOf(world) }, runOf(world).names);
        if (twice.length) return `Written twice: ${twice.join(", ")}.`;
      },
    },
    {
      name: INVARIANTS.imported,
      check(world) {
        const last = runOf(world).last;
        if (!last) return;
        world.compared(last.names.length, "a row of an import that ended");
        if (last.migration.status !== "imported")
          return `The import ended ${last.migration.status} (${last.migration.stop?.code ?? "no stop"}).`;
        const missing = absent({ clock: twinOf(world) }, last.names);
        if (missing.length) return `Not in Clockify: ${missing.join(", ")}.`;
      },
    },
    {
      name: INVARIANTS.source,
      check(world) {
        const run = { clock: twinOf(world) };
        const wrong: string[] = [];
        for (const fact of runOf(world).facts.values())
          for (const entry of entriesNamed(run.clock, fact.name)) {
            world.compared(1, "an entry that an import created");
            const found = differences(run, fact, entry as TwinEntry);
            if (found.length) wrong.push(`${fact.name}: ${found.join(", ")}`);
          }
        if (wrong.length)
          return `Clockify differs from the source: ${wrong.join("; ")}.`;
      },
    },
    {
      name: INVARIANTS.totals,
      check(world) {
        const report = runOf(world).last?.check.report;
        if (!report) return;
        if (report.status !== "passed")
          return `The final check ${report.status}: ${JSON.stringify(report)}.`;
        assert.deepEqual(report.expected, report.actual);
        // The totals from the source data the test wrote, not from the kit's plan: whole seconds per row, and the
        // billable amount Clockify computes from the hourly rate.
        const last = runOf(world).last!;
        const facts = last.names.map((name) => runOf(world).facts.get(name)!);
        world.compared(facts.length, "a row that a final check read");
        const expected = { seconds: 0, billableCents: 0 };
        for (const fact of facts) {
          const seconds = Math.round((fact.end - fact.start) / 1000);
          expected.seconds += seconds;
          if (fact.billable && fact.hourlyCents)
            expected.billableCents += Math.round(
              (fact.hourlyCents * seconds) / 3600,
            );
        }
        if (JSON.stringify(report.expected) !== JSON.stringify(expected))
          return `The final check expected ${JSON.stringify(report.expected)}, but the source holds ${JSON.stringify(expected)}.`;
        if (
          report.compared !== facts.length ||
          report.missing ||
          report.refused
        )
          return `The final check compared ${report.compared} of ${facts.length} rows, ${report.missing} missing, ${report.refused} refused.`;
      },
    },
  ],
  steps: [
    {
      name: "an admin imports a CSV file",
      weight: 2,
      async run(world) {
        const names = await importCsv(world);
        await finish(
          world,
          names,
          await settled(world, (await start(world)).subjectId),
        );
      },
    },
    {
      name: "an admin imports a Harvest account",
      async run(world) {
        const run = runOf(world);
        const index = ++run.imports;
        const timeZone = world.random.pick(ZONES)!;
        world.note(`  zone ${timeZone}`);
        const harvest = harvestAccount(
          ROWS,
          `H${world.seed} I${index}${index % 2 ? " with a note longer than a short label" : ""}`,
          1000 * (index + 1),
          timeZone,
        );
        run.names.push(...harvest.names);
        for (const fact of harvest.facts) run.facts.set(fact.name, fact);
        world.outside.answer = (call) => harvestResponse(harvest, call);
        const read = await post(world, "/actions/read", {
          token: "harvest-token",
          accountId: "42",
          timeZone,
        });
        assert.equal(read.status, "read", JSON.stringify(read));
        await finish(
          world,
          harvest.names,
          await settled(world, (await start(world)).subjectId),
        );
      },
    },
    {
      name: "the process dies after Clockify took a create, and a new process resumes the import",
      async run(world) {
        const run = runOf(world);
        const names = await importCsv(world);
        const crash = { at: CRASH_AT, creates: 0, reached: false };
        run.crash = crash;
        const started = await start(world);
        // A fault may stop the import before it reaches the create that the process dies on.
        const ended = await settled(
          world,
          started.subjectId,
          () => crash.reached,
        );
        run.crash = undefined;
        if (!crash.reached) {
          world.note("the import ended before the crash");
          return finish(world, names, ended!);
        }
        // The hour until the next schedule outlasts the lease of the dead process. It passes on both clocks: `laterMs`
        // would put only the add-on's clock ahead, and Clockify refuses a rate that counts from the future.
        await world.restart({ crash: true });
        const resumed = await world.runSchedules();
        assert.ok(
          resumed.length,
          "The hourly resume job starts the import again.",
        );
        await finish(world, names, await settled(world, started.subjectId));
      },
    },
    {
      name: "Clockify takes no write after the first row with a rate, and an admin closes the stopped import",
      async run(world) {
        const run = runOf(world);
        const own = ratesOfMember(world);
        const names = await importCsv(world, true);
        const outage = { rated: false, reached: false };
        run.outage = outage;
        const ended = await settled(world, (await start(world)).subjectId);
        run.outage = undefined;
        if (!outage.reached) {
          world.note("the import ended before the outage");
          return finish(world, names, ended);
        }
        assert.equal(ended.status, "stopped");
        const closed = await post(world, "/actions/close", {
          migrationId: ended.id,
        });
        assert.equal(closed.status, "closed", JSON.stringify(closed));
        // A member without an own rate keeps the latest one of the source.
        const facts = names.map((name) => run.facts.get(name));
        const latest = (["hourlyCents", "costCents"] as const).map(
          (kind) => facts.findLast((fact) => fact?.[kind] != null)?.[kind],
        );
        assert.deepEqual(
          ratesOfMember(world),
          own.map((amount, index) => amount || latest[index]),
        );
      },
    },
  ],
  faults: (
    [
      { kind: "disconnect-after-write" },
      { kind: "after-write", status: 502 },
      { kind: "before-write", status: 503 },
      { kind: "clockify-429", retryAfter: 1 },
    ] as const
  ).flatMap((fault): InvariantFault[] =>
    [1, 2].map((remaining) => ({
      ...fault,
      operation: "timeEntries.createForUser",
      remaining,
    })),
  ),
  faultRate: 0.5,
  length: 3,
});
