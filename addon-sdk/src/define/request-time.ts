import type { AddonRequest } from "../shared/request";

/*
 * The time that a request has for its answer. A wait that would end later is not started, so that the handler can still
 * say what happened. A job has no such time, and neither has a stored delivery that the operator replays.
 */

/** Who waits for the answer. Clockify sends a webhook again when it gets none. */
export type Waiting = "person" | "webhook" | "lifecycle";

/**
 * `person`: the kit's own choice. The emulator of the test kit ends a request after 30 s, so the answer is there before.
 *
 * `webhook`: Clockify gives up after about 8 s and sends the delivery again. Measured on 2026-12-19 in the developer
 * environment: 7.4 to 8.3 s in 13 of 13 deliveries, from the times in Clockify's own delivery log
 * (`spec/evidence/recordings/webhook-redelivery.json` of the Clockify SDK).
 *
 * `lifecycle`: nobody measured how long Clockify waits here, or whether it sends the call again. The kit takes the time
 * of a webhook.
 */
const ANSWER_MS: Readonly<Record<Waiting, number>> = {
  person: 25_000,
  webhook: 7_000,
  lifecycle: 7_000,
};
/** A wait leaves this much time to the call that comes after it, and to the answer. */
const AFTER_WAIT_MS = 1_000;

/** When a request came in, on the clock of `performance.now()`. */
export const arrival = Symbol("arrival");

export class RequestTime {
  /** Clockify limited the rate of this request: it refused a call, or a pause held one back. */
  limited = false;
  /** The whole time in milliseconds. */
  readonly ms: number;

  constructor(
    readonly waiting: Waiting,
    private readonly arrived: number,
  ) {
    this.ms = ANSWER_MS[waiting];
  }

  /** The milliseconds that a wait can take, below zero when no wait fits any more. */
  left(): number {
    return this.arrived + this.ms - AFTER_WAIT_MS - performance.now();
  }
}

/** The time of a request, unless nobody waits for it. */
export function requestTime(
  waiting: Waiting,
  request: AddonRequest & { readonly [arrival]?: number },
): RequestTime | undefined {
  const arrived = request[arrival];
  return arrived === undefined ? undefined : new RequestTime(waiting, arrived);
}

let listener: ((time: RequestTime) => void) | undefined;

/**
 * Run `call`, and give `learn` the time of the request whose Clockify client it uses. A handler gives `writeOnce` its
 * calls and nothing else, so the client says whether somebody waits, and no handler can forget it. A callback that waits
 * for something else before its first call of Clockify does not say it: its write then waits as in a job.
 */
export function learnTime<T>(learn: (time: RequestTime) => void, call: () => T): T {
  const outer = listener;
  listener = learn;
  try {
    return call();
  } finally {
    listener = outer;
  }
}

/** The Clockify client of a request. Each of its calls gives `learnTime` the time of the request. */
export function timedClient<W extends object>(workspace: W, time: RequestTime): W {
  const wrap = (target: object, read: (value: unknown) => unknown) =>
    new Proxy(target, { get: (_, key) => read(Reflect.get(target, key)) });
  const timed = (method: unknown) =>
    typeof method === "function"
      ? (...args: unknown[]) => {
          listener?.(time);
          return method(...args) as unknown;
        }
      : method;
  return wrap(workspace, (resource) =>
    typeof resource === "object" && resource !== null ? wrap(resource, timed) : resource,
  ) as W;
}
