import type { JobHandler } from "../generated/handlers.js";
import { exportJob } from "../lib/jobs.js";

const handler: JobHandler<"jobs.export"> = exportJob;
export default handler;
