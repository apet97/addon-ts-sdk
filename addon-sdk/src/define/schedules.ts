import type { JobCompletion, JobRefusal } from "../jobs/runner";
import { lastStart } from "../jobs/receipts";
import { sql, sqlText, type SqlDatabase } from "../stores/sql";
import { AddonDefinitionError } from "./common";
import type { Machine } from "./job-machines";
import { scopedSubjectId, type ScheduledJobs, type StartedJob } from "./jobs";

/**
 * How often a scheduled job starts for each active installation, counted from the check that started its last run. A
 * period in minutes is a multiple of the 5 minutes between two checks, on Node and in the generated cron trigger of a
 * Worker.
 */
export type JobPeriod =
  "5 minutes" | "10 minutes" | "15 minutes" | "20 minutes" | "30 minutes" | "hour" | "day";

/** The length of each job period. */
export const JOB_PERIOD_MS: Readonly<Record<JobPeriod, number>> = {
  "5 minutes": 300_000,
  "10 minutes": 600_000,
  "15 minutes": 900_000,
  "20 minutes": 1_200_000,
  "30 minutes": 1_800_000,
  hour: 3_600_000,
  day: 86_400_000,
};

/** How often the Node runtime checks for due scheduled jobs. A Worker uses its cron trigger. */
export const SCHEDULE_TICK_MS = 300_000;

/**
 * How long before the end of its period a job may start when the check gives the time for which it was planned, as both
 * runtimes do. Two such checks are a period apart, except that a machine sets its clock right in small steps.
 */
export const SCHEDULE_CLOCK_STEP_MS = 1_000;

/**
 * How long before the end of its period a job may start when the check gives no time. The application's own scheduler
 * makes such a check, and it comes late by a different time each time. Without this margin a check that is less late than
 * the last one comes too soon, and the job waits for the next one.
 */
export const SCHEDULE_MARGIN_MS = 60_000;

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

async function* activeInstallations(db: SqlDatabase): AsyncGenerator<Identity> {
  let last: Identity | undefined;
  for (;;) {
    const after = last ? " AND (workspace_id > ? OR (workspace_id = ? AND addon_id > ?))" : "";
    const rows = await db.run(
      sql(
        `SELECT workspace_id, addon_id FROM clockify_installations
         WHERE status = 'ACTIVE'${after} ORDER BY workspace_id, addon_id LIMIT ?`,
        last
          ? [last.workspaceId, last.workspaceId, last.addonId, INSTALLATION_PAGE_SIZE]
          : [INSTALLATION_PAGE_SIZE],
      ),
    );
    for (const row of rows) {
      last = {
        workspaceId: sqlText(row.workspace_id, "workspace_id"),
        addonId: sqlText(row.addon_id, "addon_id"),
      };
      yield last;
    }
    if (rows.length < INSTALLATION_PAGE_SIZE) return;
  }
}

/**
 * Start each due scheduled job once. A job is due when its period has passed between the check that started its last run
 * and this check, however long that run took, and when no run is open. The receipt keeps the time of the check, so each
 * process on a store counts from the same moment and not from its own timer. A scheduled run uses the job name as its
 * subject ID and expects the revision it judged due, so the processes start it once per period. `resume` first starts a
 * set-up that did not finish. That run is an outcome too, so a caller that waits for all of them does not cut it off.
 */
export async function runSchedules(
  db: SqlDatabase | undefined,
  machines: readonly Machine[],
  jobsFor: (identity: Identity) => ScheduledJobs,
  /** The time of this check, and how long before the end of its period a job may start. */
  { at: checkedAt, marginMs }: { readonly at: number; readonly marginMs: number },
  resume?: (identity: Identity) => Promise<StartedJob | undefined>,
): Promise<ScheduleOutcome[]> {
  const scheduled = machines.flatMap(({ name, spec }) =>
    spec.every ? [{ name, period: JOB_PERIOD_MS[spec.every] }] : [],
  );
  const outcomes: ScheduleOutcome[] = [];
  if (!db || !(scheduled.length || resume)) return outcomes;
  for await (const identity of activeInstallations(db)) {
    const setup = await resume?.(identity);
    if (setup?.status === "started")
      outcomes.push({
        ...identity,
        job: setup.subjectId,
        status: "started",
        completion: setup.completion,
      });
    const jobs = jobsFor(identity);
    for (const { name, period } of scheduled) {
      const at = { ...identity, job: name };
      const subject = await jobs.status(name);
      if (subject?.status === "running") {
        outcomes.push({ ...at, status: "skipped", reason: "running" });
        continue;
      }
      const last =
        subject &&
        (await lastStart(db, scopedSubjectId(identity.workspaceId, identity.addonId, name)));
      if (last !== undefined && checkedAt - last < period - marginMs) {
        outcomes.push({ ...at, status: "skipped", reason: "not-due" });
        continue;
      }
      const started = await jobs.start(name, {
        subjectId: name,
        expectedRevision: subject?.revision ?? 0,
        scheduledAt: checkedAt,
      });
      if (started.status === "started")
        outcomes.push({ ...at, status: "started", completion: started.completion });
      else if (started.reason === "conflict" || started.reason === "already-running")
        outcomes.push({ ...at, status: "skipped", reason: "started-elsewhere" });
      else outcomes.push({ ...at, status: "refused", reason: started.reason });
    }
  }
  return outcomes;
}
