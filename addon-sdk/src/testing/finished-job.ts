import type { AddonInstance } from "../define/instance";
import { sql, sqlText } from "../stores/sql";
import type { VirtualTime } from "./virtual-time";

/** How long a job may take on the add-on's clock, its pauses included, before `finished` gives up. */
const JOB_WAIT_MS = 2 * 3_600_000;
const JOB_POLL_MS = 5;
const MAX_JOB_POLL_MS = 1_000;

interface Identity {
  readonly workspaceId: string;
  readonly addonId: string;
}

/** The subject IDs of this installation, as its handlers gave them, in the order in which their jobs started. */
export async function jobSubjects(app: AddonInstance, { workspaceId, addonId }: Identity) {
  const rows = await app.stores.db?.run(
    sql(
      "SELECT id FROM clockify_job_subjects WHERE workspace_id = ? AND addon_id = ? ORDER BY created_at, id",
      [workspaceId, addonId],
    ),
  );
  return (rows ?? []).map((row) => (JSON.parse(sqlText(row.id, "id")) as string[])[2]!);
}

/** What a test can wait for. */
async function knownSubjects(app: AddonInstance, identity: Identity) {
  const ids = await jobSubjects(app, identity);
  return ids.length
    ? `The jobs have ${ids.map((id) => JSON.stringify(id)).join(", ")}.`
    : "No job has started.";
}

/** Wait on the add-on's clock until a job subject has ended. Returns its final state. */
export async function finishedJob(
  app: AddonInstance,
  time: VirtualTime,
  identity: Identity,
  subjectId: string,
): Promise<string | undefined> {
  const jobs = app.jobs.forInstallation(identity, () =>
    Promise.reject(new Error("A status read needs no Clockify client.")),
  );
  const began = time.now();
  let subject = await jobs.status(subjectId);
  for (
    let pause = JOB_POLL_MS;
    subject?.status !== "unowned" && time.now() - began < JOB_WAIT_MS;
    pause = Math.min(2 * pause, MAX_JOB_POLL_MS)
  ) {
    await time.sleep(pause);
    subject = await jobs.status(subjectId);
  }
  if (!subject) {
    const known = await knownSubjects(app, identity);
    throw new Error(`No job has the subject ID ${JSON.stringify(subjectId)}. ${known}`);
  }
  if (subject.status !== "unowned")
    throw new Error(
      `Job subject ${subjectId} did not end in ${JOB_WAIT_MS / 3_600_000} hours of the add-on's clock.`,
    );
  return subject.state;
}
