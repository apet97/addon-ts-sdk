import type { JobHandler } from "../generated/handlers.js";
import { reconcileJob } from "../lib/jobs.js";

const handler: JobHandler<"jobs.reconcile"> = reconcileJob;
export default handler;
