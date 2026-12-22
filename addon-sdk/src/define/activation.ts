import { sleepOrAbort } from "../shared/retry";

/**
 * How long after `INSTALLED` a 401 can mean that the installation token does not work yet.
 *
 * Measured on developer.clockify.me on 2026-12-22: Clockify refuses the new token with 401 until the add-on has
 * answered `INSTALLED`, and a first request some seconds after the answer got 200.
 *
 * Not measured: how long after the answer the token starts to work, and the text that tells this 401 from another one.
 * So this limit is a guess on the safe side, and every 401 inside it counts as "not active yet".
 */
export const TOKEN_ACTIVATION_MS = 60_000;

/** The waits between two tries. A guess: they double from the first to the longest. */
const FIRST_PAUSE_MS = 500;
const LONGEST_PAUSE_MS = 5_000;

interface RawCall {
  withRawResponse(): Promise<{ readonly data: unknown }>;
}

const unauthorized = (error: unknown) =>
  (error as { readonly statusCode?: unknown } | null)?.statusCode === 401;

/**
 * A job's workspace client that waits until the token of a new installation works. Clockify refuses a call with 401
 * before it applies anything, so the same call is sent again, a write too, until the limit has passed. The job's
 * transport checks the fence before each send, so a removed installation ends the wait at the next try.
 *
 * It waits around the whole call and not in the transport: the Clockify SDK ends a write after its own deadline and
 * would report the wait as a write that may have been applied.
 */
export function awaitActivation<W extends object>(
  workspace: W,
  installedAt: number,
  now: () => number,
): W {
  const left = () => Math.min(installedAt + TOKEN_ACTIVATION_MS - now(), TOKEN_ACTIVATION_MS);
  if (left() <= 0) return workspace;
  async function send<T>(call: () => Promise<T>): Promise<T> {
    // The add-on's clock can stand still in a test, so the waits themselves count too.
    let budget = left();
    for (let pause = FIRST_PAUSE_MS; ; pause = Math.min(pause * 2, LONGEST_PAUSE_MS)) {
      try {
        return await call();
      } catch (error) {
        const wait = Math.min(pause, budget, left());
        if (!unauthorized(error) || wait <= 0) throw error;
        await sleepOrAbort(wait, []);
        budget -= wait;
      }
    }
  }
  const waiting =
    (method: (...args: unknown[]) => RawCall) =>
    (...args: unknown[]) => {
      const raw = send(() => method(...args).withRawResponse());
      const data = raw.then((response) => response.data);
      return Object.assign(data, {
        withRawResponse() {
          // The caller takes the raw answer, so its error arrives there.
          data.catch(() => undefined);
          return raw;
        },
      });
    };
  const wrap = <T extends object>(target: T, member: (value: unknown) => unknown): T =>
    new Proxy(target, { get: (from, key) => member(Reflect.get(from, key)) });
  return wrap(workspace, (resource) =>
    resource !== null && typeof resource === "object"
      ? wrap(resource, (method) =>
          typeof method === "function" ? waiting(method as Parameters<typeof waiting>[0]) : method,
        )
      : resource,
  );
}
