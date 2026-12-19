const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/**
 * Send a Clockify call again after a 429 (a rate-limited write was not applied) or, for calls
 * that are safe to repeat, after a 5xx. Waits as long as Clockify asks, at most `attempts` times.
 */
export async function retrying<T>(
  call: () => Promise<T>,
  { repeatable = false, attempts = 10 } = {},
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await call();
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      const again =
        status === 429 || (repeatable && status !== undefined && status >= 500);
      if (!again || attempt >= attempts) throw error;
      const headers = (error as { rawResponse?: { headers?: Headers } })
        .rawResponse?.headers;
      const after = Number(headers?.get?.("retry-after"));
      await sleep(
        Number.isFinite(after) && after > 0 ? after * 1000 : 500 * attempt,
      );
    }
  }
}
