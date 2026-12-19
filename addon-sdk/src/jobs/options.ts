import { addon } from "../generated/behavior-policy";

export const DEFAULT_JOB_LEASE_MS = addon.jobLease;
export const DEFAULT_JOB_RENEW_INTERVAL_MS = addon.jobRenewal;
export const DEFAULT_JOB_SHUTDOWN_WAIT_MS = addon.shutdown;
export const DEFAULT_MAX_CONCURRENT_JOBS = addon.jobs;
export const DEFAULT_MAX_CONCURRENT_ROWS = addon.rows;
export const MAX_CONCURRENT_ROWS = addon.maxRows;
export const DEFAULT_MAX_QUEUED_ROWS = addon.queue;
export const INTERRUPTED_JOB_MESSAGE = "The process running this job stopped.";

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
