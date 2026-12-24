import {
  type JobConcurrency,
  type SubjectRef,
  type JobStore,
  JobFenceError,
  jobFenceErrorOf,
  migrateJobs,
  type JobContext,
  type JobRow,
  type JobRunnerOptions,
  type JobStart,
  type JobStateTableSpec,
  type JobSubject,
  type RepairingJobSubject,
} from "../jobs";
import { fenceQuery, gateOf, hasAdvanced } from "../jobs/fence";
import type { JobLimits, WrappedJobFields } from "../jobs/preset";
import { D1_QUERY_LIMIT, MAX_TIMER_MS } from "../jobs/options";
import {
  runnerLifecycle,
  runnerWithLifecycle,
  type JobRefusal,
  type Scheduled,
  type ScheduledRunner,
} from "../jobs/runner";
import { loadSubject, recoverSubject } from "../jobs/repair";
import { isOpenConflict, openKey } from "../jobs/subjects";
import { reportAddonError, type AddonErrorReporter } from "../shared/addon";
import { sleepOrAbort } from "../shared/retry";
import {
  firstRow,
  sql,
  sqlInt,
  sqlOptionalText,
  sqlText,
  type SqlDatabase,
  type SqlStatement,
} from "../stores/sql";
import { AddonDefinitionError } from "./common";
import { InstallationRemoved, type Fence, type WaitUntil } from "./context";
import { deliveries, type Deliver, type DeliveryRules } from "./deliver";
import type { SentWrites } from "./failures";
import { boundGeneration, type JobProgress, type Kit, type WorkspaceData } from "./kit";
import { storedKind, type Machine } from "./job-machines";
import type { HandlerContext } from "./handlers";
import type { AddonEvent } from "./observe";
import type { OperationList, Uses } from "./policy";
import type { JobPeriod } from "./schedules";
import { KIT_COLLECTIONS } from "./kit-collections";
import { afterFailure, NEW_SETUP, type UnfinishedSetup } from "./setup";
import type { Values } from "./settings";

export type AddonJobContext<U extends Uses = never, S = Values> = JobContext<JobStateTableSpec> &
  Pick<
    HandlerContext<U, S>,
    | "addonId"
    | "workspaceId"
    | "settings"
    | "clockify"
    | "jobs"
    | "links"
    | "storage"
    | "outside"
    | "variables"
    | "secrets"
    | "now"
  > & {
    /**
     * Send one message to a service in `outside` of the spec, by its ID: `ctx.deliver("hook", { id, to, body })`. The
     * kit stores the message before the first send, and sends the same text again when it is safe. Each call sends at
     * most once and never waits, so call it for each message that is not final in every scheduled run. The decision
     * `delivery.lostAnswer` in the spec says what happens after a lost answer. The generated context names the services
     * with `WithOutside`; without a declaration there is nothing to send to.
     */
    readonly deliver: Deliver<never>;
    /** Record how far this run has come. `jobs.progress(subjectId)` reads the latest report of the current run. */
    progress(report: {
      readonly done: number;
      readonly total?: number;
      readonly message?: string;
    }): Promise<void>;
    /** The subject ID given to `start`, a random UUID when it gave none, or the job name for a scheduled run. */
    readonly subjectId: string;
    /** The kind given to `start`, else the job's own kind. */
    readonly kind: string;
    /** The data that `start` stored when it created the subject. */
    readonly data: unknown;
    /**
     * Wait `ms` milliseconds on the add-on's clock (the `now` given to `instantiate`), checking the fence every ten
     * seconds and at the end. Throws as `fence` does when the run loses its job. Pass it as `sleep` to the peer's
     * `createClockifyLag`, so read-backs wait on the same clock.
     */
    sleep(ms: number): Promise<void>;
  };

interface JobHandler<U extends Uses, S, Id extends string = string> extends OperationList<U> {
  readonly id?: Id;
  readonly kind?: string;
  /** Start the job once per period for each active installation. See AddonInstance.runSchedules. */
  readonly every?: JobPeriod;
  run(ctx: AddonJobContext<U, S>): unknown;
}

type LimitedStates<L> = Omit<JobStateTableSpec, "oneOpenPerWorkspace"> & {
  readonly oneOpenPerWorkspace?: L;
};
type StateOptions<Bare extends boolean, L> = Bare extends true
  ? LimitedStates<L>
  : { readonly states?: LimitedStates<L> };

type JobPolicy<Bare extends boolean, Id extends string> =
  | ({ readonly concurrency?: never } & StateOptions<
      Bare,
      boolean | readonly string[] | JobLimits<Id>["one-per-job"]
    >)
  | ({ readonly concurrency: JobConcurrency } & StateOptions<Bare, never>)
  | {
      [C in JobConcurrency]: { readonly concurrency: C } & StateOptions<Bare, JobLimits<Id>[C]>;
    }[JobConcurrency];

export type JobOptions<
  U extends Uses,
  S,
  Id extends string = string,
  Slot extends string = Id,
> = JobHandler<U, S, Id> & WrappedJobFields & JobPolicy<false, Slot>;

export type JobDefinition<U extends Uses, S, Id extends string = string> =
  JobOptions<U, S, Id> | (Partial<JobHandler<U, S, Id>> & JobPolicy<true, Id>);

export interface StartOptions {
  readonly subjectId?: string;
  readonly data?: unknown;
  readonly kind?: string;
  readonly expectedRevision?: number;
  readonly expectedGeneration?: string;
  /** Supply the implementation at admission when using a bare state table. */
  run?(ctx: AddonJobContext): unknown;
}

export interface AddonJobs {
  /** Start the declared job `name` for one subject of this installation. A refusal such as `already-running`, `conflict` or `shutting-down` is returned, not thrown. When another process holds the subject's lease, a start without `expectedRevision` tries once more after that lease expires, if that process never ended its run. On D1 it does not. */
  start(
    name: string,
    options?: StartOptions,
  ): Promise<JobStart<unknown> & { readonly subjectId: string }>;
  /** The subject of this installation with this ID, or `undefined`. */
  status(subjectId: string): Promise<JobSubject | RepairingJobSubject | undefined>;
  /**
   * The latest progress that the subject's current generation reported, or `undefined`. Give the `subjectId` of the
   * `start` call. An ID that no job has answers `undefined` too, as a job that has not started does; `checkInvariants`
   * fails when a handler asks only for such IDs.
   */
  progress(subjectId: string): Promise<JobProgress | undefined>;
  /**
   * Up to `limit` row outcomes (default 500, at most 1,000) of the subject's current generation, in row key order after
   * `after`. Read them to show what a run sent, refused or left uncertain. An unknown subject has no rows.
   */
  rows(
    subjectId: string,
    options?: { readonly after?: string; readonly limit?: number },
  ): Promise<JobRow[]>;
}

/** The answer to a start. */
export type StartedJob = Awaited<ReturnType<AddonJobs["start"]>>;

/** What the kit's own starts of a schedule and of a set-up add. */
interface KitStart extends StartOptions, Scheduled {
  /** Try once more after the lease of another process, also with `expectedRevision`. */
  readonly afterLease?: boolean;
  /**
   * The invocation has started other jobs before this one, and they used some of its queries. So when the limit of
   * queries stops this run, that says nothing about the job itself.
   */
  readonly shared?: boolean;
}

/** The jobs of one installation for the kit's own starts. */
export interface ScheduledJobs extends AddonJobs {
  start(name: string, options?: KitStart): ReturnType<AddonJobs["start"]>;
}

type Identity = { readonly workspaceId: string; readonly addonId: string };
type Bind = (
  spec: OperationList,
  fence: Fence,
) => Promise<
  Pick<
    AddonJobContext<Uses>,
    "settings" | "clockify" | "links" | "storage" | "outside" | "variables" | "secrets" | "now"
  >
>;

export type JobOptionsOverride = Omit<JobRunnerOptions<JobStateTableSpec>, "states">;
export type JobService = Awaited<ReturnType<typeof startRunners>>;

const SLOT_PAGE_SIZE = 64;

/** The stored ID of a subject: subject IDs are unique within one installation. */
export const scopedSubjectId = (workspaceId: string, addonId: string, id: string) =>
  JSON.stringify([workspaceId, addonId, id]);

/** The longest real wait before `ctx.sleep` looks at the clock again. */
export const JOB_SLEEP_TICK_MS = 250;
/** How often `ctx.sleep` checks the fence: a query each time, and a run on D1 has 1,000 in all. */
const SLEEP_FENCE_MS = 10_000;
/**
 * How long the add-on's clock may show the same time before `ctx.sleep` gives up. Longer than the step of a clock that
 * counts whole seconds, and shorter than the usual 5 s limit of a test.
 */
const STILL_CLOCK_MS = 3_000;

/**
 * So many D1 queries of an invocation stay for the end of its jobs: they store how far they came, what became of the
 * requests that they sent, and when they go on.
 */
const RESERVED_QUERIES = 150;

/** How long after a lease expires a start that the lease refused tries once more. */
export const JOB_LEASE_EXPIRY_MARGIN_MS = 1_000;

/** The refusals of a set-up that end when another job ends. The other refusals of a run that is open need no wait. */
const NO_PLACE: ReadonlySet<JobRefusal["reason"]> = new Set([
  "too-many-jobs",
  "open-subject-exists",
]);
/** The refusals of a set-up that no later try repairs. */
const NEVER_STARTS: ReadonlySet<JobRefusal["reason"]> = new Set([
  "conflict",
  "invalid-kind",
  "invalid-state",
  "installation-removed",
]);

async function restoreOpenSlots(
  db: SqlDatabase,
  byKind: ReadonlyMap<string, { machine: Machine }>,
  phase: "release" | "assign",
) {
  if (phase === "release")
    return restoreSlotsWhere(db, byKind, phase, sql("s.open_key IS NOT NULL"));
  // Subjects that have finished stay until the uninstall, so a start must not read them all: they need no slot.
  for (const [kind, { machine }] of byKind) {
    const closed = machine.table.states.filter(
      (state) => openKey(machine.table, { workspaceId: "", addonId: "", kind }, state) === null,
    );
    const finished = closed.length
      ? ` AND NOT (s.open_key IS NULL AND s.running_owner IS NULL AND s.state IN (${closed.map(() => "?").join(", ")}))`
      : "";
    await restoreSlotsWhere(db, byKind, phase, sql(`s.kind = ?${finished}`, [kind, ...closed]));
  }
}

async function restoreSlotsWhere(
  db: SqlDatabase,
  byKind: ReadonlyMap<string, { machine: Machine }>,
  phase: "release" | "assign",
  subjects: SqlStatement,
) {
  let cursor: string | undefined;
  for (;;) {
    const rows = await db.run(
      sql(
        `SELECT s.id, s.generation, s.revision, s.kind, s.workspace_id, s.addon_id, s.state, s.open_key,
          (SELECT r.kind FROM clockify_job_receipts r WHERE r.subject_id = s.id AND r.generation = s.generation
            AND r.owner = s.running_owner AND r.status = 'running') AS running_kind
         FROM clockify_job_subjects s
         WHERE ${subjects.sql}${cursor === undefined ? "" : " AND s.id > ?"}
         ORDER BY s.id LIMIT ?`,
        [...subjects.params, ...(cursor === undefined ? [] : [cursor]), SLOT_PAGE_SIZE],
      ),
    );
    const changes = [];
    for (const row of rows) {
      cursor = sqlText(row.id, "id");
      const previous = sqlText(row.kind, "kind");
      const current = byKind.get(previous);
      if (!current) continue;
      const kind = sqlOptionalText(row.running_kind, "running_kind") ?? previous;
      const state = sqlText(row.state, "state");
      if (
        byKind.get(kind)?.machine !== current.machine ||
        !current.machine.table.states.includes(state)
      )
        throw new AddonDefinitionError(
          `Cannot restore a job slot for an unknown stage or state: job ${current.machine.name} of workspace ${sqlText(row.workspace_id, "workspace_id")} is in the state ${state}, which another version of the add-on stored. Start the version that has it, or give the job a state of this version in a migration.`,
        );
      const key = openKey(
        current.machine.table,
        {
          kind,
          workspaceId: sqlText(row.workspace_id, "workspace_id"),
          addonId: sqlText(row.addon_id, "addon_id"),
        },
        state,
      );
      if (key === row.open_key && kind === previous) continue;
      changes.push(
        sql(
          `UPDATE clockify_job_subjects SET open_key = ?, kind = ?
          WHERE id = ? AND generation = ? AND revision = ? AND kind = ? AND state = ?
            AND open_key IS NOT DISTINCT FROM ? RETURNING id`,
          [
            phase === "release" ? null : key,
            kind,
            cursor,
            sqlText(row.generation, "generation"),
            sqlInt(row.revision, "revision"),
            previous,
            state,
            sqlOptionalText(row.open_key, "open_key") ?? null,
          ],
        ),
      );
    }
    if (changes.length) {
      const results = await db.atomic(changes);
      if (results.length !== changes.length || results.some((updated) => updated.length !== 1))
        throw new AddonDefinitionError("A job changed while restoring open slots. Retry startup.");
    }
    if (rows.length < SLOT_PAGE_SIZE) return;
  }
}

export async function startRunners(
  db: SqlDatabase | undefined,
  machines: readonly Machine[],
  options?: JobOptionsOverride,
  onError?: AddonErrorReporter,
  kit?: Kit,
  observe: (event: AddonEvent) => void = () => undefined,
  delivery?: DeliveryRules,
  /** The job that each installation starts. */
  setup?: string,
) {
  const local = runnerLifecycle(options);
  const now = options?.now ?? Date.now;
  // A second attempt waits for the end of another run's lease. A Worker ends with its request before that.
  const leaseTimers = options?.autoRenew ?? db?.dialect !== "d1";
  const retrying = new Set<string>();
  /** The set-ups that wait in this process for a place or for the time of their next try, by subject ID. */
  const waiting = new Map<
    string,
    { readonly nextAt: number; start(waitUntil?: WaitUntil): Promise<unknown> }
  >();
  let freed = 0;
  /** A place is free: start the set-ups that may start now, in the context of the job that gave it. */
  async function startWaiting(waitUntil?: WaitUntil) {
    freed++;
    const due = [...waiting].filter(([, { nextAt }]) => nextAt <= now());
    for (const [id] of due) waiting.delete(id);
    for (const [, { start }] of due)
      await start(waitUntil).catch((error: unknown) =>
        reportAddonError(onError, error, { source: "job" }),
      );
  }
  /** Start the set-up when a job of this process ends at `nextAt` or later. */
  function startLater(name: string, identity: Identity, bind: Bind, nextAt: number) {
    waiting.set(scopedSubjectId(identity.workspaceId, identity.addonId, name), {
      nextAt,
      start: (waitUntil) => continueSetup(name, identity, bind, waitUntil),
    });
  }
  const rooms = new WeakMap<WaitUntil, () => boolean>();
  /**
   * Whether an invocation of a Worker may send more queries, or `undefined` when the database has no limit. Its
   * `waitUntil` stands for the invocation, and the first call begins to count. The database object counts the queries of
   * every invocation in its isolate, so an invocation has at least this room. `spent`: the queries that it sent before,
   * to start the add-on.
   */
  function roomOf(waitUntil: WaitUntil, spent = 0): (() => boolean) | undefined {
    const queries = db?.queries;
    if (!queries) return;
    let room = rooms.get(waitUntil);
    if (!room) {
      const limit = queries() + D1_QUERY_LIMIT - RESERVED_QUERIES - spent;
      room = () => queries() < limit;
      rooms.set(waitUntil, room);
    }
    return room;
  }
  const runners = new Map<JobStateTableSpec, ScheduledRunner<JobStateTableSpec>>();
  const byKind = new Map<string, { machine: Machine; kind: string }>();
  if (machines.length) {
    if (!db) throw new AddonDefinitionError("Jobs require SQL storage");
    await migrateJobs(db, { now: options?.now });
    for (const machine of machines) {
      const { table, name, kinds } = machine;
      for (const kind of kinds) byKind.set(storedKind(name, kind), { machine, kind });
      const runner = runnerWithLifecycle(db, { ...options, states: table }, local);
      runners.set(table, runner);
    }
  }

  async function repairInterrupted() {
    if (!db || !byKind.size) return;
    for (const key of byKind.keys()) {
      await db.run(
        sql(
          `DELETE FROM clockify_job_subjects
         WHERE kind = ? AND creation = 'legacy' AND revision = 0 AND running_owner IS NULL
           AND NOT EXISTS (SELECT 1 FROM clockify_job_leases l WHERE l.subject_id = clockify_job_subjects.id
              AND l.generation = clockify_job_subjects.generation AND l.confirmed_until > ?)
           AND NOT EXISTS (SELECT 1 FROM clockify_job_receipts r WHERE r.subject_id = clockify_job_subjects.id
              AND r.generation = clockify_job_subjects.generation)
           AND NOT EXISTS (SELECT 1 FROM clockify_job_rows r WHERE r.subject_id = clockify_job_subjects.id
              AND r.generation = clockify_job_subjects.generation)`,
          [key, now()],
        ),
      );
    }
    try {
      await restoreOpenSlots(db, byKind, "release");
      for (const runner of runners.values()) await runner.repairInterrupted();
      await restoreOpenSlots(db, byKind, "assign");
    } catch (cause) {
      if (!isOpenConflict(cause)) throw cause;
      throw new AddonDefinitionError(
        "Existing subjects need the same open job slot. Finish the earlier jobs or select a separate slot per job.",
        { cause },
      );
    }
  }

  function forInstallation(
    { workspaceId, addonId }: Identity,
    bind: Bind,
    waitUntil: WaitUntil = () => undefined,
    /** The route or job that these jobs belong to, for the events. */
    owner?: string,
    /** Learns that the request started a job. */
    writes?: SentWrites,
  ): ScheduledJobs {
    const room = roomOf(waitUntil);
    const scoped = (id: string) => scopedSubjectId(workspaceId, addonId, id);
    async function lookup(subjectId: string) {
      if (!db || !runners.size) return;
      const id = scoped(subjectId);
      const row = await firstRow(
        db,
        sql(
          "SELECT kind, generation FROM clockify_job_subjects WHERE id = ? AND workspace_id = ? AND addon_id = ?",
          [id, workspaceId, addonId],
        ),
      );
      if (!row) return;
      const found = byKind.get(sqlText(row.kind, "kind"));
      if (!found) return null;
      const store = runners.get(found.machine.table)!.store;
      const subject = await recoverSubject(store, id, sqlText(row.generation, "generation"));
      if (!subject) return null;
      const active = byKind.get(subject.kind);
      if (active?.machine !== found.machine) return null;
      return {
        machine: found.machine,
        subject: { ...subject, id: subjectId, kind: active.kind },
      };
    }
    async function retryAfterLease(
      name: string,
      input: KitStart,
      subject: { id: string; generation: string; revision: number; runningOwner: string },
    ) {
      const id = scoped(subject.id);
      const held = [id, subject.generation, subject.runningOwner];
      const lease = await firstRow(
        db!,
        sql(
          "SELECT confirmed_until FROM clockify_job_leases WHERE subject_id = ? AND generation = ? AND owner = ?",
          held,
        ),
      );
      if (!lease || retrying.has(id)) return;
      retrying.add(id);
      async function attempt() {
        const stale = await firstRow(
          db!,
          sql(
            `SELECT 1 FROM clockify_job_subjects s WHERE s.id = ? AND s.generation = ? AND s.running_owner = ? AND s.revision = ?
             AND NOT EXISTS (SELECT 1 FROM clockify_job_leases l WHERE l.subject_id = s.id
               AND l.generation = s.generation AND l.owner = s.running_owner AND l.confirmed_until > ?)`,
            [...held, subject.revision, now()],
          ),
        );
        if (!stale) return;
        await jobs.start(name, {
          ...input,
          afterLease: false,
          expectedRevision: subject.revision + 1,
          expectedGeneration: subject.generation,
        });
      }
      const delay =
        sqlInt(lease.confirmed_until, "confirmed_until") - now() + JOB_LEASE_EXPIRY_MARGIN_MS;
      const timer = setTimeout(
        () => {
          retrying.delete(id);
          if (!local.accepting()) return;
          void local
            .trackLookup(attempt())
            .catch((error: unknown) =>
              reportAddonError(onError, error, { source: "job", job: name, workspaceId }),
            );
        },
        Math.min(delay, MAX_TIMER_MS),
      );
      (timer as unknown as { unref?: () => void }).unref?.();
    }
    const jobs: ScheduledJobs = {
      async status(subjectId) {
        return (await lookup(subjectId))?.subject;
      },
      async rows(subjectId, options) {
        const found = await lookup(subjectId);
        if (!found) return [];
        const store = runners.get(found.machine.table)!.store;
        const rows = await store.listRows(scoped(subjectId), options);
        return rows.map((row) => ({ ...row, subjectId }));
      },
      async progress(subjectId) {
        const found = await lookup(subjectId);
        if (owner !== undefined)
          observe({
            type: "job-progress",
            workspaceId,
            subjectId,
            askedBy: owner,
            found: Boolean(found),
          });
        if (!found || !kit) return;
        return kit.progress(workspaceId, addonId, {
          id: scoped(subjectId),
          generation: found.subject.generation,
        });
      },
      async start(name, input = {}) {
        const { subjectId = crypto.randomUUID(), data, expectedRevision } = input;
        const machine = machines.find((item) => item.name === name);
        const runner = machine && runners.get(machine.table);
        const kind = input.kind ?? machine?.kind;
        const run = machine?.spec.run ?? input.run;
        if (!machine || !runner || !kind || !run || !machine.kinds.includes(kind)) {
          return { status: "refused", subjectId, reason: "invalid-kind" };
        }
        const key = storedKind(name, kind);
        if (runner.lifecycle !== "accepting")
          return { status: "refused", subjectId, reason: "shutting-down" };
        if (room?.() === false) return { status: "refused", subjectId, reason: "query-limit" };
        const existing =
          input.subjectId === undefined ? undefined : await local.trackLookup(lookup(subjectId));
        if (!local.accepting()) return { status: "refused", subjectId, reason: "shutting-down" };
        if (existing?.subject.status === "repairing")
          return { status: "refused", subjectId, reason: "already-running" };
        if (
          existing === null ||
          (existing && existing.machine !== machine) ||
          (input.expectedGeneration !== undefined &&
            input.expectedGeneration !== existing?.subject.generation)
        )
          return { status: "refused", subjectId, reason: "conflict" };
        const started = await runner.start({
          subjectId: scoped(subjectId),
          kind: key,
          expectedRevision: expectedRevision ?? existing?.subject.revision,
          expectedGeneration: existing?.subject.generation,
          create: existing ? undefined : { workspaceId, addonId, data },
          scheduledAt: input.scheduledAt,
          room,
          countFrom: input.countFrom,
          run: async (context) => {
            const { proceed, spend, stopped } = gateOf(context.fence);
            const isSetup = name === setup && subjectId === setup;
            /** The installation that this run sets up. */
            let installed: string | undefined;
            /**
             * Change the mark of that installation. After an uninstall, another one can have the same IDs and a mark of its
             * own, and this run has lost its job. A run that stopped before it knew its installation leaves the mark.
             */
            const changeMark = async (change: (data: WorkspaceData) => Promise<unknown>) => {
              if (installed === undefined) return;
              try {
                await change(kit!.own(workspaceId, addonId, installed));
              } catch (error) {
                if (error instanceof InstallationRemoved)
                  throw new JobFenceError("installation-removed");
                throw error;
              }
            };
            /** Remember when the set-up goes on. */
            const putOffSetup = (
              when: (mark: UnfinishedSetup) => UnfinishedSetup | Promise<UnfinishedSetup>,
            ) =>
              changeMark(async (data) => {
                const mark = await data.get<UnfinishedSetup>(KIT_COLLECTIONS.setup, name);
                // Without a mark the set-up has finished, and this is a later run of the same job, as on a schedule.
                if (!mark) return;
                const next = await when(mark.value);
                await data.put(KIT_COLLECTIONS.setup, name, next, {
                  expectedRevision: mark.revision,
                });
                startLater(name, { workspaceId, addonId }, bind, next.nextAt);
              });
            /**
             * Remember how the set-up ended. A success removes the mark, and a failure puts off the next try. A run that
             * lost its job is not an end, so the next event starts it again.
             */
            const endSetup = async (failure?: { readonly error: unknown }) => {
              if (!isSetup) return;
              await context.fence();
              if (failure) await putOffSetup((mark) => afterFailure(mark, failure.error, now()));
              else await changeMark((data) => data.delete(KIT_COLLECTIONS.setup, name));
            };
            /** The limit of queries stopped the run. Another run ends the work, when a whole invocation can. */
            const stoppedAtLimit = async () => {
              if (input.shared) return;
              const advanced = hasAdvanced(context.fencedAtomic);
              const error = new Error(
                `Job ${name} stopped before the limit of D1, ${D1_QUERY_LIMIT} queries in one invocation of a Worker. ` +
                  "Unless it stores how far it came, its next run starts over and stops there again. Read and write more records in each query.",
              );
              if (!advanced)
                reportAddonError(onError, error, { source: "job", job: name, workspaceId });
              // A set-up that goes on lets the jobs go first that have waited longer.
              if (isSetup)
                await putOffSetup((mark) =>
                  advanced ? { ...mark, nextAt: now() } : afterFailure(mark, error, now()),
                );
            };
            const pause = async (ms: number) => {
              const paused = local.pause(context.subject.id, sleepOrAbort(ms, []));
              const others = startWaiting(waitUntil);
              await paused;
              await others;
            };
            const messages = deliveries({
              db: db!,
              now,
              workspaceId,
              addonId,
              atomic: context.fencedAtomic,
              onError,
              ...delivery!,
            });
            try {
              const visible = publicJobContext(context, machine, subjectId, scoped);
              const owned = () => fenceQuery(context.fence);
              if (isSetup) {
                // One transaction with the check that the run owns its job, so no other installation can be the answer.
                const [rows] = await context.fencedAtomic([
                  sql(
                    "SELECT generation FROM clockify_installations WHERE workspace_id = ? AND addon_id = ?",
                    [workspaceId, addonId],
                  ),
                ]);
                installed = sqlText(rows[0].generation, "generation");
              }
              const bound = await bind(machine.spec, {
                kind: "job",
                check: context.writeFence,
                owned,
                pause,
              });
              await context.fence();
              proceed();
              const own = forInstallation({ workspaceId, addonId }, bind, waitUntil, `job ${name}`);
              const { createSubject, moveSubject, getSubject, getRow, listRows, getReceipt } =
                visible.store;
              const result = await run({
                ...visible,
                ...bound,
                // `start` answers for itself when the invocation has no room.
                jobs: { ...asking(own, spend), start: own.start },
                ...(room && {
                  db: {
                    ...visible.db,
                    ...asking(
                      {
                        run: (statement: SqlStatement) => db!.run(statement),
                        atomic: (statements: readonly SqlStatement[]) => db!.atomic(statements),
                      },
                      spend,
                    ),
                  },
                  store: {
                    ...visible.store,
                    ...asking(
                      { createSubject, moveSubject, getSubject, getRow, listRows, getReceipt },
                      spend,
                    ),
                  },
                  storage: asking(bound.storage, spend),
                  secrets: asking(bound.secrets, spend),
                  links: asking(bound.links, spend),
                }),
                workspaceId,
                addonId,
                subjectId,
                kind,
                data: context.subject.data,
                deliver: messages.deliver,
                async sleep(ms) {
                  if (!Number.isFinite(ms) || ms < 0)
                    throw new RangeError("Sleep a finite, non-negative number of milliseconds.");
                  const until = now() + ms;
                  let ask = -Infinity;
                  let seen: number | undefined;
                  let still = 0;
                  for (;;) {
                    proceed();
                    if (now() >= Math.min(ask, until)) {
                      await context.fence();
                      ask = now() + SLEEP_FENCE_MS;
                    }
                    const time = now();
                    const left = until - time;
                    if (left <= 0) return;
                    if (time !== seen) still = 0;
                    if (still >= STILL_CLOCK_MS)
                      throw new AddonDefinitionError(
                        `ctx.sleep(${ms}) cannot end: the add-on's clock stands still at ${new Date(time).toISOString()}. ` +
                          "In a test, use a clock that a wait moves: startTwin and checkInvariants have one. " +
                          "Else give the add-on a `now` that moves.",
                      );
                    seen = time;
                    const tick = Math.min(left, JOB_SLEEP_TICK_MS);
                    await new Promise((done) => setTimeout(done, tick));
                    still += tick;
                  }
                },
                async progress({ done, total, message }) {
                  if (
                    !Number.isSafeInteger(done) ||
                    done < 0 ||
                    (total !== undefined && (!Number.isSafeInteger(total) || total < done)) ||
                    (message !== undefined && (typeof message !== "string" || message.length > 500))
                  )
                    throw new TypeError(
                      "Report progress as whole numbers with done at most total, and a message of at most 500 characters.",
                    );
                  const stored = await kit?.setProgress(
                    workspaceId,
                    addonId,
                    { id: context.subject.id, generation: context.subject.generation },
                    { done, total, message },
                    boundGeneration(bound.storage),
                    owned(),
                  );
                  // It throws why the run may not report.
                  if (!stored) await context.fence();
                  observe({ type: "job-progress", workspaceId, subjectId });
                },
              });
              // The handler caught the error, and what it asked for is not done.
              const caught = stopped();
              if (caught) throw caught;
              await endSetup();
              return result;
            } catch (error) {
              const fenced = stopped() ?? jobFenceErrorOf(error);
              if (fenced?.reason === "query-limit") await stoppedAtLimit();
              if (fenced) throw fenced;
              reportAddonError(onError, error, { source: "job", job: name, workspaceId });
              // The run has failed whatever happens here. A mark that stays as it is lets the next event start the job.
              await endSetup({ error }).catch(() => undefined);
              throw error;
            } finally {
              await messages.end();
            }
          },
        });
        if (started.status === "started") {
          if (writes) writes.startedJob = true;
          waitUntil(started.completion);
          const next = () => startWaiting(waitUntil);
          const others = started.completion.then(next, next);
          if (setup !== undefined) waitUntil(others);
        } else if (
          leaseTimers &&
          started.reason === "already-running" &&
          existing?.subject.status === "running" &&
          (expectedRevision === undefined || input.afterLease)
        )
          await retryAfterLease(name, input, existing.subject);
        return { ...started, subjectId };
      },
    };
    return jobs;
  }

  /** Start the set-up. Without a place it waits for one in this process. */
  async function trySetup(
    name: string,
    identity: Identity,
    bind: Bind,
    waitUntil?: WaitUntil,
    { expectedRevision, shared }: Pick<KitStart, "expectedRevision" | "shared"> = {},
  ) {
    const jobs = forInstallation(identity, bind, waitUntil);
    for (;;) {
      const seen = freed;
      const started = await jobs.start(name, {
        subjectId: name,
        expectedRevision,
        shared,
        afterLease: true,
      });
      if (started.status === "started" || !NO_PLACE.has(started.reason)) return started;
      if (freed !== seen) continue;
      startLater(name, identity, bind, 0);
      return started;
    }
  }

  /** Start a set-up that has not finished, unless its next try comes later. */
  async function continueSetup(
    name: string,
    identity: Identity,
    bind: Bind,
    waitUntil?: WaitUntil,
    shared?: boolean,
  ): Promise<StartedJob | undefined> {
    if (waitUntil && roomOf(waitUntil)?.() === false)
      return { status: "refused", subjectId: name, reason: "query-limit" };
    const { workspaceId, addonId } = identity;
    const read = async () =>
      local.accepting()
        ? local.trackLookup(
            kit!.own(workspaceId, addonId).get<UnfinishedSetup>(KIT_COLLECTIONS.setup, name),
          )
        : undefined;
    const mark = await read();
    if (!mark) return;
    const { nextAt } = mark.value;
    if (nextAt > now()) {
      startLater(name, identity, bind, nextAt);
      return;
    }
    const subject = await forInstallation(identity, bind).status(name);
    // Another process can have made this try since the first read. Then the mark has changed or is gone, or the start
    // finds another revision.
    if ((await read())?.revision !== mark.revision) return;
    return trySetup(name, identity, bind, waitUntil, {
      expectedRevision: subject?.revision ?? 0,
      shared,
    });
  }

  /**
   * Start the job that sets up a new installation, with its name as the subject ID. A stored mark says that the set-up
   * has not finished, so it starts later when it has no place, its process ends or its run fails: when a job of this
   * process ends, at the next check of the schedules, or at the next event of the installation. After a failure all
   * processes wait for the time in the mark. A Worker needs the mark most: it ends the work of a request 30 seconds after
   * the answer, and a set-up can take longer.
   * https://developers.cloudflare.com/workers/runtime-apis/context/#waituntil
   */
  async function startSetup(identity: Identity, bind: Bind, waitUntil?: WaitUntil) {
    if (setup === undefined) return;
    const { workspaceId, addonId } = identity;
    await kit!.own(workspaceId, addonId).put(KIT_COLLECTIONS.setup, setup, NEW_SETUP);
    let started = await trySetup(setup, identity, bind, waitUntil);
    // Another process can have changed the subject since this start read it.
    if (started.status === "refused" && started.reason === "conflict")
      started = await trySetup(setup, identity, bind, waitUntil);
    if (started.status === "refused" && NEVER_STARTS.has(started.reason))
      throw new Error(`The installation could not start the job ${setup}: ${started.reason}.`);
  }

  /** Start the set-up of this installation again when it has not finished. It never rejects. */
  async function resumeSetup(
    identity: Identity,
    bind: Bind,
    waitUntil?: WaitUntil,
    shared?: boolean,
  ) {
    if (setup === undefined) return;
    const task = continueSetup(setup, identity, bind, waitUntil, shared).catch((error: unknown) => {
      reportAddonError(onError, error, {
        source: "job",
        job: setup,
        workspaceId: identity.workspaceId,
      });
      return undefined;
    });
    waitUntil?.(task);
    return task;
  }

  return {
    setup,
    roomOf,
    forInstallation,
    startSetup,
    resumeSetup,
    repairInterrupted,
    shutdown: local.shutdown,
    get accepting() {
      return local.accepting();
    },
  };
}

/** The same methods, each of which calls `ask` first. What it throws rejects the call. */
function asking<T extends object>(target: T, ask: () => void): T {
  const methods = Object.entries(target).map(([name, method]) => [
    name,
    async (...input: unknown[]) => {
      ask();
      return (method as (...input: unknown[]) => unknown).apply(target, input);
    },
  ]);
  return Object.fromEntries(methods) as T;
}

function publicJobContext(
  context: JobContext<JobStateTableSpec>,
  machine: Machine,
  subjectId: string,
  scoped: (id: string) => string,
): JobContext<JobStateTableSpec> {
  const { store, subject } = context;
  const { workspaceId, addonId, generation } = subject;
  const ref = (target: SubjectRef) =>
    typeof target === "string"
      ? target === subjectId
        ? { id: subject.id, generation }
        : scoped(target)
      : { id: scoped(target.id), generation: target.generation };
  const kindOf = (name: string) =>
    machine.kinds.find((kind) => storedKind(machine.name, kind) === name);
  const expose = (row: JobSubject, id: string) => ({
    ...row,
    id,
    kind: kindOf(row.kind) ?? machine.kind,
  });
  const visible: JobStore<JobStateTableSpec> = {
    ...store,
    states: machine.source,
    async createSubject(input) {
      const id = input.id ?? crypto.randomUUID();
      const result = await store.createSubject({
        ...input,
        id: scoped(id),
        workspaceId,
        addonId,
        kind: storedKind(machine.name, input.kind),
      });
      return result.ok ? { ok: true, subject: expose(result.subject, id) } : result;
    },
    async getSubject(id) {
      const row = await loadSubject(store, scoped(id), id === subjectId ? generation : undefined);
      return row && expose(row, id);
    },
    async listRows(id, options) {
      const rows = await store.listRows(scoped(id), options);
      return rows.map((row) => ({ ...row, subjectId: id }));
    },
    async getRow(id, rowKey) {
      const row = await store.getRow(scoped(id), rowKey);
      return row && (id !== subjectId || row.generation === generation)
        ? { ...row, subjectId: id }
        : undefined;
    },
    async getReceipt(id) {
      const row = await store.getReceipt(id);
      if (!row || row.subjectId !== subject.id || row.generation !== generation) return;
      return { ...row, subjectId, kind: kindOf(row.kind) ?? machine.kind };
    },
    async moveSubject(move) {
      const id = move.subjectId;
      if (
        id === subjectId &&
        move.expectedGeneration !== undefined &&
        move.expectedGeneration !== generation
      )
        return { ok: false, reason: "conflict" };
      const result = await store.moveSubject({
        ...move,
        subjectId: scoped(id),
        expectedGeneration: id === subjectId ? generation : move.expectedGeneration,
      });
      return result.ok ? { ok: true, subject: expose(result.subject, id) } : result;
    },
    leaseAcquire: (id, ...args) => store.leaseAcquire(ref(id), ...args),
    leaseRenew: (id, ...args) => store.leaseRenew(ref(id), ...args),
    leaseRelease: (id, owner) => store.leaseRelease(ref(id), owner),
    leaseHolder: (id) => store.leaseHolder(ref(id)),
  };
  return {
    ...context,
    store: visible,
    subject: expose(subject, subjectId),
    async processRow(input) {
      const { readBack } = input;
      const result = await context.processRow({
        ...input,
        readBack: readBack && ((marker, row) => readBack(marker, { ...row, subjectId })),
      });
      return { ...result, subjectId };
    },
  };
}
