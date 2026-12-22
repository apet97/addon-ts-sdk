import { once } from "../shared/once";

const loadErrors = /* @__PURE__ */ once(() => import("@apet97/clockify115-sdk/errors"));

/**
 * How long after `INSTALLED` a job waits for its installation token.
 *
 * Measured on developer.clockify.me on 2026-12-22 with two installations: Clockify refuses the new token until the
 * add-on has answered `INSTALLED`, and accepts it 1 to 2 ms after the answer. This limit is for an answer that takes
 * long to arrive.
 */
export const TOKEN_ACTIVATION_MS = 60_000;

/** The waits between two tries. They double from the first to the longest. */
const FIRST_PAUSE_MS = 100;
const LONGEST_PAUSE_MS = 5_000;

/** Clockify's code of `Token is not valid`. A missing scope, a missing plan feature and a closed operation have others. */
const INVALID_TOKEN = "4017";

interface RawCall {
  withRawResponse(): Promise<{ readonly data: unknown }>;
}
type Method = (...args: unknown[]) => RawCall;

/** A workspace client and the stored installation that it was built from. */
export interface Connection<W extends object> {
  readonly workspace: W;
  readonly token: string;
  readonly installedAt: number;
}

/** Whether Clockify refused the token itself. It answers so before the add-on's answer, and to a removed or disabled add-on. */
const refusesToken = async (error: unknown) =>
  (await loadErrors()).getErrorCode(error) === INVALID_TOKEN;

/**
 * A job's workspace client that waits until the token of a new installation works. Clockify refuses a call with 401
 * before it applies anything, so the same call is sent again, a write too, until the limit has passed. The job's
 * transport checks the fence before each send, so a removed or disabled add-on ends the wait at the next try.
 *
 * `reconnect` reads the installation again before each repeat: `INSTALLED` can come again with another token while the
 * job runs. `pause` waits without a place among the running jobs.
 *
 * It waits around the whole call and not in the transport: the Clockify SDK ends a write after its own deadline and
 * would report the wait as a write that may have been applied.
 */
export function awaitActivation<W extends object>(
  first: Connection<W>,
  reconnect: (current: Connection<W>) => Promise<Connection<W>>,
  now: () => number,
  pause: (ms: number) => Promise<void>,
): W {
  let current = first;
  async function send<T>(call: (workspace: W) => Promise<T>): Promise<T> {
    // The add-on's clock can stand still in a test, so the waits themselves count too.
    let budget = TOKEN_ACTIVATION_MS;
    const left = () => Math.min(budget, current.installedAt + TOKEN_ACTIVATION_MS - now());
    const renew = async () => {
      const { token } = current;
      current = await reconnect(current);
      if (current.token !== token) budget = TOKEN_ACTIVATION_MS;
    };
    for (let next = FIRST_PAUSE_MS; ; next = Math.min(next * 2, LONGEST_PAUSE_MS)) {
      try {
        return await call(current.workspace);
      } catch (error) {
        if (!(await refusesToken(error))) throw error;
        // A long run can meet the token of an installation that came after its start.
        if (left() <= 0) await renew();
        const wait = Math.min(next, left());
        if (wait <= 0) throw error;
        await pause(wait);
        budget -= wait;
        await renew();
      }
    }
  }
  const waiting =
    (method: (workspace: W) => Method) =>
    (...args: unknown[]) => {
      const raw = send((workspace) => method(workspace)(...args).withRawResponse());
      const data = raw.then((response) => response.data);
      return Object.assign(data, {
        withRawResponse() {
          // The caller takes the raw answer, so its error arrives there.
          data.catch(() => undefined);
          return raw;
        },
      });
    };
  return new Proxy(first.workspace, {
    get(_, key) {
      const resource: unknown = Reflect.get(current.workspace, key);
      if (resource === null || typeof resource !== "object") return resource;
      return new Proxy(resource, {
        get(_, name) {
          const method: unknown = Reflect.get(resource, name);
          if (typeof method !== "function") return method;
          return waiting(
            (workspace) => Reflect.get(Reflect.get(workspace, key) as object, name) as Method,
          );
        },
      });
    },
  });
}
