export const DEFAULT_JOB_LEASE_MS = 120_000;
export const DEFAULT_JOB_RENEW_INTERVAL_MS = 30_000;
export const DEFAULT_JOB_SHUTDOWN_WAIT_MS = 30_000;
export const DEFAULT_MAX_CONCURRENT_JOBS = 4;
export const DEFAULT_MAX_CONCURRENT_ROWS = 24;
export const MAX_CONCURRENT_ROWS = 32;
export const DEFAULT_MAX_QUEUED_ROWS = 1024;
export const INTERRUPTED_JOB_MESSAGE = "The process running this job stopped.";

export const MAX_TIMER_MS = 2_147_483_647;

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
