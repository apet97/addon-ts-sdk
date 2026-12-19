import { addon } from "../generated/behavior-policy";

const MAX_RATE_LIMIT_WAIT_MS = addon.hintCap;

/** The wait that a rate-limited response asks for in Retry-After or X-RateLimit-Reset, at most `policy.addon.hintCap`. Undefined when it names no wait. */
export function requestedWait(response: Response): number | undefined {
  const header = response.headers.get("retry-after");
  if (header !== null && header.trim() !== "") {
    const value = header.trim();
    if (((addon.fractionalHint as boolean) ? /^\d+(?:\.\d+)?$/ : /^\d+$/).test(value))
      return Math.min(Math.ceil(Number(value) * 1000), MAX_RATE_LIMIT_WAIT_MS);
    if (/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)/i.test(value)) {
      const dateMs = Date.parse(value);
      if (Number.isFinite(dateMs))
        return Math.max(0, Math.min(dateMs - Date.now(), MAX_RATE_LIMIT_WAIT_MS));
    }
  }
  const resetHeader = response.headers.get("x-ratelimit-reset");
  if (resetHeader !== null) {
    const resetMs = Number(resetHeader) * 1000;
    const diffMs = resetMs - Date.now();
    if (Number.isFinite(resetMs) && diffMs > 0) return Math.min(diffMs, MAX_RATE_LIMIT_WAIT_MS);
  }
  return undefined;
}

/** Wait for `ms` milliseconds, or until one of the signals aborts, which rejects with its reason. */
export async function sleepOrAbort(
  ms: number,
  signals: readonly AbortSignal[],
  sleep?: (milliseconds: number) => Promise<void>,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const listeners: Array<{ signal: AbortSignal; listener: () => void }> = [];
  try {
    await new Promise<void>((resolve, reject) => {
      for (const signal of signals) {
        const listener = () => {
          clearTimeout(timer);
          reject(signal.reason);
        };
        listeners.push({ signal, listener });
        signal.addEventListener("abort", listener, { once: true });
        if (signal.aborted) {
          listener();
          return;
        }
      }
      if (sleep) sleep(ms).then(resolve, reject);
      else timer = setTimeout(resolve, ms);
    });
  } finally {
    for (const { signal, listener } of listeners) signal.removeEventListener("abort", listener);
  }
}
