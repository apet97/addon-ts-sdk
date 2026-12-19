import type { JobHandler } from "../generated/handlers.js";
import { prepareJob } from "../lib/jobs.js";

const handler: JobHandler<"jobs.prepare"> = prepareJob;
export default handler;
