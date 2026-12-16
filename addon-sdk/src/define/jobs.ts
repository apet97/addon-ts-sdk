import {
  createJobRunner,
  migrateJobs,
  type JobContext,
  type JobRunner,
  type JobRunnerOptions,
  type JobStart,
  type JobStateTableSpec,
  type JobSubject,
} from "../jobs";
import { sql, type SqlDatabase } from "../stores/sql";
import { AddonDefinitionError } from "./common";
import { storedKind, type Machine } from "./job-machines";
import type { HandlerContext } from "./handlers";
import type { OperationList, Uses } from "./policy";
import type { Values } from "./settings";

export type AddonJobContext<U extends Uses = never, S = Values> = JobContext<JobStateTableSpec> &
  Pick<HandlerContext<U, S>, "addonId" | "workspaceId" | "settings" | "clockify" | "jobs"> & {
    readonly subjectId: string;
    readonly kind: string;
    readonly data: unknown;
  };

interface JobOptions<U extends Uses, S> extends OperationList<U> {
  readonly id?: string;
  readonly kind?: string;
  readonly concurrency?: "one-per-workspace" | "parallel";
  run(ctx: AddonJobContext<U, S>): unknown;
}

export type JobDefinition<U extends Uses, S> =
  | (JobOptions<U, S> & { readonly states?: JobStateTableSpec })
  | (JobStateTableSpec & Partial<JobOptions<U, S>>);

export interface StartOptions {
  readonly subjectId?: string;
  readonly data?: unknown;
  readonly kind?: string;
  readonly expectedRevision?: number;
  /** Supply the implementation at admission when using a bare state table. */
  run?(ctx: AddonJobContext): unknown;
}

export interface AddonJobs {
  start(
    name: string,
    options?: StartOptions,
  ): Promise<JobStart<unknown> & { readonly subjectId: string }>;
  status(subjectId: string): Promise<JobSubject | undefined>;
}

/** A job with a workspace client restricted to its own operations. */
export function job<const U extends Uses = never, S = Values>(
  spec: JobOptions<U, S> & { readonly states?: JobStateTableSpec },
): JobDefinition<NoInfer<U>, S> {
  return spec as JobDefinition<NoInfer<U>, S>;
}

type Identity = { readonly workspaceId: string; readonly addonId: string };
type Bind = (
  spec: OperationList,
  fence: JobContext["writeFence"],
) => Promise<Pick<AddonJobContext<Uses>, "settings" | "clockify">>;

export type JobOptionsOverride = Omit<JobRunnerOptions<JobStateTableSpec>, "states">;
export type JobService = Awaited<ReturnType<typeof startRunners>>;

export async function startRunners(
  db: SqlDatabase | undefined,
  machines: readonly Machine[],
  options?: JobOptionsOverride,
) {
  const runners = new Map<JobStateTableSpec, JobRunner<JobStateTableSpec>>();
  const byKind = new Map<string, { machine: Machine; kind: string }>();
  if (machines.length) {
    if (!db) throw new AddonDefinitionError("Jobs require SQL storage");
    await migrateJobs(db, { now: options?.now });
    for (const machine of machines) {
      const { table, name, kinds } = machine;
      for (const kind of kinds) byKind.set(storedKind(name, kind), { machine, kind });
      if (runners.has(table)) continue;
      const runner = createJobRunner(db, { ...options, states: table });
      runners.set(table, runner);
    }
  }

  async function repairInterrupted() {
    for (const runner of runners.values()) {
      await runner.repairInterrupted();
    }
  }

  function forInstallation(
    { workspaceId, addonId }: Identity,
    bind: Bind,
    waitUntil?: (task: Promise<unknown>) => void,
  ): AddonJobs {
    const scoped = (id: string) => JSON.stringify([workspaceId, addonId, id]);
    async function lookup(subjectId: string) {
      if (!db || !runners.size) return;
      const id = scoped(subjectId);
      const [row] = await db.run(
        sql(
          "SELECT kind FROM clockify_job_subjects WHERE id = ? AND workspace_id = ? AND addon_id = ?",
          [id, workspaceId, addonId],
        ),
      );
      const found = row && byKind.get(String(row.kind));
      if (!found) return;
      const subject = await runners.get(found.machine.table)?.store.getSubject(id);
      if (!subject || subject.kind !== row.kind) return;
      return {
        machine: found.machine,
        subject: { ...subject, id: subjectId, kind: found.kind },
      };
    }
    const jobs: AddonJobs = {
      async status(subjectId) {
        return (await lookup(subjectId))?.subject;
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
        const id = scoped(subjectId);
        const made = await runner.store.createSubject({
          id,
          workspaceId,
          addonId,
          kind: key,
          data,
        });
        if (!made.ok && made.reason !== "subject-exists") {
          const reason = made.reason === "invalid-transition" ? "invalid-state" : made.reason;
          return { status: "refused", subjectId, reason };
        }
        const existing = made.ok ? { machine, subject: made.subject } : await lookup(subjectId);
        if (existing?.machine !== machine)
          return { status: "refused", subjectId, reason: "conflict" };
        const started = await runner.start({
          subjectId: id,
          kind: key,
          expectedRevision,
          run: async (context) =>
            run({
              ...context,
              ...(await bind(machine.spec, context.writeFence)),
              workspaceId,
              addonId,
              subjectId,
              kind,
              data: existing.subject.data,
              jobs,
            }),
        });
        if (started.status === "started") waitUntil?.(started.completion);
        else if (made.ok)
          await runner.store.db.run(
            sql(
              `DELETE FROM clockify_job_subjects
              WHERE id = ? AND workspace_id = ? AND addon_id = ? AND kind = ? AND created_at = ?
                AND revision = 0 AND running_owner IS NULL
                AND NOT EXISTS (SELECT 1 FROM clockify_job_leases WHERE subject_id = ?)`,
              [id, workspaceId, addonId, key, made.subject.createdAt, id],
            ),
          );
        return { ...started, subjectId };
      },
    };
    return jobs;
  }

  return {
    forInstallation,
    repairInterrupted,
    async shutdown() {
      await Promise.all([...runners.values()].map((runner) => runner.shutdown()));
    },
    get accepting() {
      return [...runners.values()].every((runner) => runner.lifecycle === "accepting");
    },
  };
}
