import { addon } from "../generated/behavior-policy";

export const DEFAULT_JOB_LEASE_MS = addon.jobLease;
export const DEFAULT_JOB_RENEW_INTERVAL_MS = addon.jobRenewal;
export const DEFAULT_JOB_SHUTDOWN_WAIT_MS = addon.shutdown;
export const DEFAULT_MAX_CONCURRENT_JOBS = addon.jobs;
export const DEFAULT_MAX_CONCURRENT_ROWS = addon.rows;
export const MAX_CONCURRENT_ROWS = addon.maxRows;
export const DEFAULT_MAX_QUEUED_ROWS = addon.queue;
export const INTERRUPTED_JOB_MESSAGE = "The process running this job stopped.";
/**
 * Cloudflare ends an invocation of a Worker after so many D1 queries on the free plan, and after 10,000 on a paid one. The
 * kit counts with the lower limit on both: a Worker cannot see its plan, and a run that Cloudflare ends stores nothing.
 */
export const D1_QUERY_LIMIT = 1_000;
/** So many queries of its own can a run still send after the limit stopped it, to store how far it came. */
export const LAST_QUERIES = 20;
export const QUERY_LIMIT_MESSAGE = `The run stopped before the limit of D1: Cloudflare allows ${D1_QUERY_LIMIT.toLocaleString("en")} queries in one invocation of a Worker on the free plan. The kit counts with it on each plan.`;

export const MAX_TIMER_MS = addon.deadlineCap;

export function bounded(
  value: number,
  name: string,
  min = 1,
  max = Number.MAX_SAFE_INTEGER,
): number {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new RangeError(`Use an integer from ${min} to ${max} for ${name}.`);
  }
  return value;
}
