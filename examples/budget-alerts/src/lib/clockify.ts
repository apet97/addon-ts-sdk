import { setTimeout as delay } from "node:timers/promises";
import { classifyClockifyFailure } from "@apet97/clockify-addon-sdk/clockify115";

/** The most waits for one read before a rate limit ends the job. */
export const RATE_LIMIT_WAITS = 5;
const DEFAULT_RATE_LIMIT_WAIT_MS = 1_000;
const MAX_RATE_LIMIT_WAIT_MS = 30_000;

/** Repeat a read that Clockify rate limited after the wait it asks for. The bridge itself never repeats a request. */
export async function patient<T>(
  read: () => PromiseLike<T>,
  fence: () => Promise<unknown>,
): Promise<T> {
  for (let waits = 0; ; waits++) {
    try {
      return await read();
    } catch (error) {
      const failure = await classifyClockifyFailure(error);
      if (failure.kind !== "rate-limited" || waits === RATE_LIMIT_WAITS)
        throw error;
      await delay(
        Math.min(
          failure.retryAfterMs ?? DEFAULT_RATE_LIMIT_WAIT_MS,
          MAX_RATE_LIMIT_WAIT_MS,
        ),
      );
      await fence();
    }
  }
}
