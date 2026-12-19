import type {
  AddonJobs,
  WorkspaceData,
} from "@apet97/clockify-addon-sdk/define";
import { refusal, type Duty, type People } from "./people.js";
import {
  readPeriod,
  update,
  validPeriod,
  type Period,
  type Transition,
} from "./periods.js";

/** What an action answers: what happened, or why nothing did. */
export type Outcome =
  | { readonly ok: true; readonly message: string; readonly stage: string }
  | {
      readonly ok: false;
      readonly status: 400 | 403 | 409;
      readonly message: string;
    };

interface Actor {
  readonly storage: WorkspaceData;
  readonly jobs: AddonJobs;
  readonly userId: string;
  readonly config: People;
  readonly now: number;
}

const refused = (message: string, status: 400 | 403 | 409 = 409): Outcome => ({
  ok: false,
  status,
  message,
});

function step(
  period: Period,
  changes: Partial<Period>,
  transition: Transition,
): Period {
  return {
    ...period,
    ...changes,
    history: [...period.history, transition],
  };
}

/** Start the job for the current preparation or export attempt. A run that already exists keeps going. */
export async function startPrepare(jobs: AddonJobs, period: Period) {
  return jobs.start("prepare", {
    subjectId: `prepare-${period.start}-${period.preparation}`,
    data: { start: period.start, preparation: period.preparation },
  });
}

export async function startExport(jobs: AddonJobs, period: Period) {
  return jobs.start("export", {
    subjectId: `export-${period.start}-${period.attempts}`,
    data: { start: period.start, attempt: period.attempts },
  });
}

/** Check the request and the person before any change. */
function admitted(
  actor: Actor,
  duty: Duty,
  start: unknown,
): Outcome | undefined {
  if (!validPeriod(start, actor.now))
    return refused(
      "Name a period by the Monday it starts on, after the week has ended.",
      400,
    );
  const why = refusal(actor.config, actor.userId, duty);
  return why === undefined ? undefined : refused(why, 403);
}

/** A manager asks for a fresh snapshot of a period: a new one, an open one, or one whose time changed. */
export async function prepare(actor: Actor, start: unknown): Promise<Outcome> {
  const problem = admitted(actor, "prepare", start);
  if (problem) return problem;
  const period = start as string;
  const result = await update(actor.storage, period, (current) => {
    if (current && current.stage !== "open" && current.stage !== "changed")
      return `The period is ${current.stage}. Only a new, open or changed period can be prepared.`;
    const base: Period = current ?? {
      start: period,
      stage: "preparing",
      preparation: 0,
      lines: [],
      digest: "",
      attempts: 0,
      history: [],
    };
    return step(
      base,
      {
        stage: "preparing",
        preparation: base.preparation + 1,
        approval: undefined,
        confirmation: undefined,
        export: undefined,
      },
      { event: "prepare", by: actor.userId, at: actor.now },
    );
  });
  if (typeof result === "string") return refused(result);
  await startPrepare(actor.jobs, result);
  return {
    ok: true,
    stage: result.stage,
    message: `Preparing the week of ${period}.`,
  };
}

/** A manager approves the lines they saw. digest names them, so a change in between refuses the approval. */
export async function approve(
  actor: Actor,
  start: unknown,
  digest: unknown,
): Promise<Outcome> {
  const problem = admitted(actor, "approve", start);
  if (problem) return problem;
  const result = await update(actor.storage, start as string, (current) => {
    if (current?.stage !== "open")
      return "Only an open period can be approved.";
    if (digest !== current.digest)
      return "The time changed since you loaded the page. Reload it and check the period again.";
    const decision = {
      by: actor.userId,
      at: actor.now,
      digest: current.digest,
    };
    return step(
      current,
      { stage: "approved", approval: decision },
      { event: "approved", ...decision },
    );
  });
  if (typeof result === "string") return refused(result);
  return { ok: true, stage: result.stage, message: "Approved." };
}

/** A payroll officer, not the approver, confirms an approved period. The export starts at once. */
export async function confirm(
  actor: Actor,
  start: unknown,
  digest: unknown,
): Promise<Outcome> {
  const problem = admitted(actor, "confirm", start);
  if (problem) return problem;
  const approver = (await readPeriod(actor.storage, start as string))?.approval
    ?.by;
  const why = refusal(actor.config, actor.userId, "confirm", approver);
  if (why) return refused(why, 403);
  const result = await update(actor.storage, start as string, (current) => {
    if (current?.stage !== "approved")
      return "Only an approved period can be confirmed.";
    const why = refusal(
      actor.config,
      actor.userId,
      "confirm",
      current.approval?.by,
    );
    if (why) return why;
    if (digest !== current.digest)
      return "The time changed since you loaded the page. Reload it and check the period again.";
    const decision = {
      by: actor.userId,
      at: actor.now,
      digest: current.digest,
    };
    return step(
      current,
      {
        stage: "confirmed",
        confirmation: decision,
        attempts: current.attempts + 1,
        export: { attempt: current.attempts + 1, status: "queued" },
      },
      { event: "confirmed", ...decision },
    );
  });
  if (typeof result === "string") return refused(result);
  await startExport(actor.jobs, result);
  return {
    ok: true,
    stage: result.stage,
    message: "Confirmed. The export has started.",
  };
}

/** A payroll officer tries again after the payroll system refused an export. */
export async function retry(actor: Actor, start: unknown): Promise<Outcome> {
  const problem = admitted(actor, "retry", start);
  if (problem) return problem;
  const result = await update(actor.storage, start as string, (current) => {
    if (current?.stage !== "confirmed" || current.export?.status !== "refused")
      return "Only a refused export can be tried again.";
    return step(
      current,
      {
        attempts: current.attempts + 1,
        export: { attempt: current.attempts + 1, status: "queued" },
      },
      { event: "retry", by: actor.userId, at: actor.now },
    );
  });
  if (typeof result === "string") return refused(result);
  await startExport(actor.jobs, result);
  return {
    ok: true,
    stage: result.stage,
    message: "The export has started again.",
  };
}
