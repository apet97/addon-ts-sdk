import { setTimeout as delay } from "node:timers/promises";
import type { AddonJobs } from "@apet97/clockify-addon-sdk/define";

/**
 * The one delivery subject of a workspace. Each run of it keeps the same row ledger, so an alert that a run has
 * already sent, or may have sent, is never sent again.
 */
export const DELIVERIES = "alerts";
const START_ATTEMPTS = 3;
const START_RETRY_MS = 100;

/**
 * Start the delivery run of the workspace. A run that is just ending refuses the start after its last look at the
 * pending alerts, so a start that finds a run is tried again a few times.
 */
export async function deliverAlerts(jobs: AddonJobs): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    const started = await jobs.start("deliver", { subjectId: DELIVERIES });
    if (
      started.status === "started" ||
      started.reason !== "already-running" ||
      attempt === START_ATTEMPTS
    )
      return;
    await delay(START_RETRY_MS);
  }
}
