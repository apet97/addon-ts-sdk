import { setTimeout as delay } from "node:timers/promises";
import type { AddonJobs } from "@apet97/clockify-addon-sdk/define";

const START_ATTEMPTS = 3;
const START_RETRY_MS = 100;

/**
 * Start the delivery run of the workspace. Every run uses one subject, whose row ledger keeps each alert that a run
 * has sent or may have sent from being sent again. A run that is just ending refuses the start after its last look at
 * the pending alerts, so a start that finds a run is tried again a few times.
 */
export async function deliverAlerts(jobs: AddonJobs): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    const started = await jobs.start("deliver", { subjectId: "alerts" });
    if (
      started.status === "started" ||
      started.reason !== "already-running" ||
      attempt === START_ATTEMPTS
    )
      return;
    await delay(START_RETRY_MS);
  }
}
