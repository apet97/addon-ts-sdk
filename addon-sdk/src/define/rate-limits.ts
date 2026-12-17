import { requestedWait, sleepOrAbort } from "../shared/retry";

/** The most waits for one rate-limited GET or HEAD read in a job. After the last wait, the read fails with the 429. */
export const JOB_RATE_LIMIT_WAITS = 5;
const DEFAULT_RATE_LIMIT_WAIT_MS = 1_000;
const READS = new Set(["GET", "HEAD"]);

/** Send a rate-limited GET or HEAD read again after the wait that the 429 asks for, and check the job's fence before each repeat. */
export function waitOutRateLimits(
  dispatch: typeof fetch,
  fence: () => Promise<void>,
): typeof fetch {
  return async (input, init) => {
    if (!(input instanceof Request) || !READS.has(input.method)) return dispatch(input, init);
    for (let waits = 0; ; waits++) {
      const response = await dispatch(input, init);
      if (response.status !== 429 || waits === JOB_RATE_LIMIT_WAITS) return response;
      response.body?.cancel().catch(() => {});
      await sleepOrAbort(requestedWait(response) ?? DEFAULT_RATE_LIMIT_WAIT_MS, [input.signal]);
      await fence();
    }
  };
}
