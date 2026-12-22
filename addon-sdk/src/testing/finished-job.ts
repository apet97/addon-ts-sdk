import type { AddonInstance } from "../define/instance";
import type { VirtualTime } from "./virtual-time";

/** How long a job may take on the add-on's clock, its pauses included, before `finished` gives up. */
const JOB_WAIT_MS = 2 * 3_600_000;
const JOB_POLL_MS = 5;
const MAX_JOB_POLL_MS = 1_000;

/** Wait on the add-on's clock until a job subject has ended. Returns its final state. */
export async function finishedJob(
  app: AddonInstance,
  time: VirtualTime,
  identity: { readonly workspaceId: string; readonly addonId: string },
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
  if (subject?.status !== "unowned")
    throw new Error(
      `Job subject ${subjectId} did not end in ${JOB_WAIT_MS / 3_600_000} hours of the add-on's clock.`,
    );
  return subject.state;
}
