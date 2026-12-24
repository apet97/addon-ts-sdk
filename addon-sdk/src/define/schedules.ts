import type { JobCompletion, JobRefusal } from "../jobs/runner";
import { lastRuns } from "../jobs/receipts";
import { reportAddonError, type AddonErrorReporter } from "../shared/addon";
import { sql, sqlInt, sqlOptionalText, sqlText, type SqlDatabase } from "../stores/sql";
import { AddonDefinitionError } from "./common";
import type { Machine } from "./job-machines";
import { scopedSubjectId, type ScheduledJobs, type StartedJob } from "./jobs";
import { KIT_COLLECTIONS } from "./kit-collections";
import type { UnfinishedSetup } from "./setup";

/**
 * How often a scheduled job starts for each active installation, counted from the check that started its last run. Two
 * checks are 5 minutes apart, or one minute when a job has the period `minute`: on Node, and in the generated cron
 * trigger of a Worker, where a minute is the shortest time between two triggers.
 */
export type JobPeriod =
  | "minute"
  | "5 minutes"
  | "10 minutes"
  | "15 minutes"
  | "20 minutes"
  | "30 minutes"
  | "hour"
  | "day";

/** The length of each job period. */
export const JOB_PERIOD_MS: Readonly<Record<JobPeriod, number>> = {
  minute: 60_000,
  "5 minutes": 300_000,
  "10 minutes": 600_000,
  "15 minutes": 900_000,
  "20 minutes": 1_200_000,
  "30 minutes": 1_800_000,
  hour: 3_600_000,
  day: 86_400_000,
};

/** How often the Node runtime checks for due scheduled jobs, unless a job has a shorter period. A Worker uses its cron trigger. */
export const SCHEDULE_TICK_MS = 300_000;

/** The time between two checks that keeps the period of each of these jobs. */
export const scheduleTickMs = (schedules: readonly { readonly every: JobPeriod }[]) =>
  Math.min(SCHEDULE_TICK_MS, ...schedules.map(({ every }) => JOB_PERIOD_MS[every]));

/**
 * How long before the end of its period a job may start when the check gives the time for which it was planned, as both
 * runtimes do. Two such checks are a period apart, except that a machine sets its clock right in small steps.
 */
export const SCHEDULE_CLOCK_STEP_MS = 1_000;

/**
 * How long before the end of its period a job may start when the check gives no time. The application's own scheduler
 * makes such a check, and it comes late by a different time each time. Without this margin a check that is less late than
 * the last one comes too soon, and the job waits for the next one. It is at most half of the period.
 */
export const SCHEDULE_MARGIN_MS = 60_000;

/** The installations that one query reads. D1 takes 100 values in a query. */
const INSTALLATION_PAGE_SIZE = 100;

type Identity = { readonly workspaceId: string; readonly addonId: string };

/** The result of one scheduled job for one installation, or a set-up of an installation that the check started. */
export type ScheduleOutcome = Identity & { readonly job: string } & (
    | { readonly status: "started"; readonly completion: Promise<JobCompletion<unknown>> }
    | { readonly status: "skipped"; readonly reason: "not-due" | "running" | "started-elsewhere" }
    | { readonly status: "refused"; readonly reason: JobRefusal["reason"] }
  );

/** A job that the SDK starts again under the same subject ID, so its start kind must leave each final state. */
export function checkRestart(
  { name, source, kind }: Pick<Machine, "name" | "source" | "kind">,
  purpose: string,
) {
  const start = source.kinds[kind];
  const ends = new Set([source.initial, start.succeeded, start.failed, start.interrupted]);
  const missing = [...ends].filter((state) => !start.from.includes(state));
  if (missing.length)
    throw new AddonDefinitionError(
      `Job ${name}: kind ${kind} must also start from ${missing.join(", ")} to ${purpose}.`,
    );
}

export function checkSchedule(machine: Omit<Machine, "table">) {
  const { name, spec } = machine;
  const every: unknown = spec.every;
  if (every === undefined) return;
  if (typeof every !== "string" || !Object.hasOwn(JOB_PERIOD_MS, every))
    throw new AddonDefinitionError(
      `Job ${name}: use one of these periods for every: ${Object.keys(JOB_PERIOD_MS).join(", ")}.`,
    );
  if (typeof spec.run !== "function")
    throw new AddonDefinitionError(`Job ${name}: a scheduled job needs its run method.`);
  checkRestart(machine, "run on a schedule");
}

interface Installation extends Identity {
  readonly installedAt: number;
  readonly setup?: UnfinishedSetup;
}

/** The active installations, a page at a time, each with its set-up when that has not finished. */
async function* activeInstallations(
  db: SqlDatabase,
  setup: string | undefined,
): AsyncGenerator<readonly Installation[]> {
  let last: Identity | undefined;
  for (;;) {
    const rows = await db.run(
      sql(
        `SELECT i.workspace_id, i.addon_id, i.installed_at, d.value_json AS setup FROM clockify_installations i
         LEFT JOIN clockify_addon_data d ON d.workspace_id = i.workspace_id AND d.addon_id = i.addon_id
           AND d.collection = ? AND d.item_key = ?
         WHERE i.status = 'ACTIVE'${last ? " AND (i.workspace_id > ? OR (i.workspace_id = ? AND i.addon_id > ?))" : ""}
         ORDER BY i.workspace_id, i.addon_id LIMIT ?`,
        [
          KIT_COLLECTIONS.setup,
          setup ?? "",
          ...(last ? [last.workspaceId, last.workspaceId, last.addonId] : []),
          INSTALLATION_PAGE_SIZE,
        ],
      ),
    );
    const page = rows.map((row): Installation => {
      const mark = sqlOptionalText(row.setup, "setup");
      return {
        workspaceId: sqlText(row.workspace_id, "workspace_id"),
        addonId: sqlText(row.addon_id, "addon_id"),
        installedAt: sqlInt(row.installed_at, "installed_at"),
        ...(mark && { setup: JSON.parse(mark) as UnfinishedSetup }),
      };
    });
    last = page.at(-1);
    if (last) yield page;
    if (page.length < INSTALLATION_PAGE_SIZE) return;
  }
}

/** A job that may start now. */
interface Due {
  readonly identity: Identity;
  readonly job: string;
  /** Since when it may start. */
  readonly since: number;
  /** `shared`: this check has started another job before. */
  start(shared: boolean): Promise<StartedJob | undefined>;
}

export interface ScheduleCheck {
  /** The time of this check. */
  readonly at: number;
  /** How long before the end of its period a job may start. */
  readonly marginMs: number;
  readonly jobsFor: (identity: Identity) => ScheduledJobs;
  /** The job that sets up an installation, and how to start it again when it did not finish. */
  readonly setup?: {
    readonly job: string;
    readonly resume: (identity: Identity, shared: boolean) => Promise<StartedJob | undefined>;
  };
  readonly onError?: AddonErrorReporter;
}

/**
 * Start each due scheduled job once, and each set-up that did not finish. A job is due when its period has passed between
 * the check that started its last run and this check, however long that run took, and when no run is open. The receipt
 * keeps the time of the check, so each process on a store counts from the same moment and not from its own timer. A
 * scheduled run uses the job name as its subject ID and expects the revision it judged due, so the processes start it
 * once per period.
 *
 * The job that has been due the longest starts first, so that every installation gets its turn, however many there are.
 * Scheduled runs take at most half of the places (`jobLifecycle`), so that a person can start a job during a long check.
 * When those are taken, the next job starts as soon as a run of this check has ended. A database that limits the queries
 * of an invocation, as D1 does in a Worker, gets one run after the other: then the first one can use them all.
 * What is left when they are used up waits for the next check, and `onError` learns how many jobs that are.
 */
export async function runSchedules(
  db: SqlDatabase,
  machines: readonly Machine[],
  { at: checkedAt, marginMs, jobsFor, setup, onError }: ScheduleCheck,
): Promise<ScheduleOutcome[]> {
  const scheduled = machines.flatMap(({ name, spec }) =>
    spec.every ? [{ name, period: JOB_PERIOD_MS[spec.every] }] : [],
  );
  if (!scheduled.length && !setup) return [];
  const outcomes: (ScheduleOutcome | Due)[] = [];
  for await (const page of activeInstallations(db, setup?.job)) {
    const runs = await Promise.all(
      scheduled.map(({ name }) =>
        lastRuns(
          db,
          page.map(({ workspaceId, addonId }) => scopedSubjectId(workspaceId, addonId, name)),
        ),
      ),
    );
    for (const { setup: mark, installedAt, ...identity } of page) {
      if (setup && mark && mark.nextAt <= checkedAt)
        outcomes.push({
          identity,
          job: setup.job,
          since: mark.nextAt,
          async start(shared) {
            const started = await setup.resume(identity, shared);
            // After another refusal it runs already, or it waits in this process for a place.
            return started?.status === "started" || started?.reason === "query-limit"
              ? started
              : undefined;
          },
        });
      for (const [index, { name, period }] of scheduled.entries()) {
        const at = { ...identity, job: name };
        const id = scopedSubjectId(identity.workspaceId, identity.addonId, name);
        const last = runs[index]!.get(id);
        let revision = last?.revision ?? 0;
        if (last?.open) {
          // It ends a run whose process is gone.
          const subject = await jobsFor(identity).status(name);
          if (subject?.status === "running") {
            outcomes.push({ ...at, status: "skipped", reason: "running" });
            continue;
          }
          revision = subject?.revision ?? 0;
        }
        const countedFrom = last?.countedFrom ?? installedAt - period;
        if (
          last?.countedFrom !== undefined &&
          checkedAt - countedFrom < period - Math.min(marginMs, period / 2)
        ) {
          outcomes.push({ ...at, status: "skipped", reason: "not-due" });
          continue;
        }
        outcomes.push({
          identity,
          job: name,
          since: countedFrom + period,
          start: (shared) =>
            jobsFor(identity).start(name, {
              subjectId: name,
              expectedRevision: revision,
              scheduledAt: checkedAt,
              shared,
              countFrom: (advanced) => {
                // It has not had a whole invocation for itself: it keeps its place in the line.
                if (shared) return countedFrom;
                // It goes on at the next check, behind the jobs that have waited since this one. A job that starts over
                // each time waits for its period.
                return advanced ? checkedAt - period + 1 : checkedAt;
              },
            }),
        });
      }
    }
  }
  return startDue(outcomes, db.queries ? 1 : Infinity, onError);
}

/** Start the due jobs, at most `together` at the same time, and put the outcome of each in its place. */
async function startDue(
  found: readonly (ScheduleOutcome | Due)[],
  together: number,
  onError: AddonErrorReporter | undefined,
): Promise<ScheduleOutcome[]> {
  const outcomes = new Map<ScheduleOutcome | Due, ScheduleOutcome>();
  const due = found.filter((item) => "start" in item).sort((one, other) => one.since - other.since);
  const open = new Set<Promise<void>>();
  let shared = false;
  let waiting = 0;
  for (const item of due) {
    const at = { ...item.identity, job: item.job };
    for (;;) {
      while (open.size >= together) await Promise.race(open);
      const started = await item.start(shared);
      if (!started) break;
      if (started.status === "started") {
        shared = true;
        const { completion } = started;
        const ended: Promise<void> = completion.then(
          () => void open.delete(ended),
          () => void open.delete(ended),
        );
        open.add(ended);
        outcomes.set(item, { ...at, status: "started", completion });
      } else if (started.reason === "too-many-jobs" && open.size) {
        await Promise.race(open);
        continue;
      } else if (started.reason === "conflict" || started.reason === "already-running")
        outcomes.set(item, { ...at, status: "skipped", reason: "started-elsewhere" });
      else {
        if (started.reason === "query-limit") waiting++;
        outcomes.set(item, { ...at, status: "refused", reason: started.reason });
      }
      break;
    }
  }
  if (waiting)
    reportAddonError(
      onError,
      new Error(
        `${waiting} due ${waiting === 1 ? "job waits" : "jobs wait"} for the next check of the schedules: this run of the Worker has used the D1 queries that it may send.`,
      ),
      { source: "job" },
    );
  return found.flatMap((item) => ("start" in item ? (outcomes.get(item) ?? []) : item));
}
