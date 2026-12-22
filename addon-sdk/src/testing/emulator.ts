/** What `checkInvariants` and `openTwin` share about the Clockify emulator: starting it, and saying why it refused. */
import type { InvariantEmulator, InvariantFault } from "./invariants";
import { isRefusal, TWIN_HEADER } from "./refusals";
import type { VirtualTime } from "./virtual-time";

const FAULT_HEADER = "X-Clockify-Emulator-Fault";
/** Sends of one request of a person while the emulator's own request limit refuses it. */
const MAX_SENDS = 5;
/** Waits before one of them. The emulator's clock stands still while it waits for the add-on to answer a webhook. */
const MAX_WAITS = 100;
const DEFAULT_LIMIT = { limit: 50, windowMs: 1_000 };

interface RateLimit {
  readonly limit: number;
  readonly windowMs: number;
}
/** The emulator as the harness uses it. The testkit gives `state` a type of its own. */
export type TwinEmulator = Omit<InvariantEmulator, "state"> & { readonly state: object };
type Emulator = TwinEmulator & { readonly rateLimit?: RateLimit | false };

/** The emulator refused the request for its own limit, not for a fault that a test injected. */
const overLimit = (response: Response) =>
  response.status === 429 &&
  response.headers.has(TWIN_HEADER) &&
  !response.headers.has(FAULT_HEADER);

const limitOf = (clock: Emulator) => clock.rateLimit || DEFAULT_LIMIT;

/** What a refusal of the emulator says it cannot answer. */
export async function reasonOf(response: Response): Promise<string> {
  const body = (await response
    .clone()
    .json()
    .catch(() => undefined)) as { message?: unknown } | undefined;
  return `emulator cannot answer ${String(body?.message ?? "this request")}`;
}

/** Why the emulator has no measured answer to a request, or undefined when it answered. */
const unanswered = async (response: Response): Promise<string | undefined> =>
  isRefusal(response) ? `The ${await reasonOf(response)}` : undefined;

/**
 * A person's fetch that throws when the emulator has no measured answer. Such a request changes nothing, so a step that
 * goes on checks less than its suite says.
 */
export const answeredOnly =
  (send: typeof fetch): typeof fetch =>
  async (input, init) => {
    const request = new Request(input, init);
    const { method } = request;
    const { pathname } = new URL(request.url);
    const response = await send(request);
    const reason = await unanswered(response);
    if (reason) throw new Error(`${method} ${pathname} got no answer. ${reason}`);
    return response;
  };

/** Why requests to the emulator got no usable answer, for the lines a test prints. */
export function emulatorRefusals(clock: Emulator) {
  const said = new Map<number, string>();
  return {
    /**
     * Remember the reason of a refusal that the add-on got. Returns it once, for the trace. An answer with the same
     * status and another cause, such as an injected fault, takes the reason's place.
     */
    async read(response: Response): Promise<string | undefined> {
      let reason = await unanswered(response);
      if (reason === undefined && overLimit(response)) {
        const { limit, windowMs } = limitOf(clock);
        reason =
          `The emulator allows ${limit} requests in ${windowMs} ms of its clock, which stands at ` +
          `${new Date(clock.now()).toISOString()}. Let time pass on that clock, or send fewer requests.`;
      }
      if (reason === undefined) said.delete(response.status);
      if (reason === undefined || said.get(response.status) === reason) return;
      said.set(response.status, reason);
      return reason;
    },
    /** The text of an error, with the emulator's reason when the error is about one of these refusals. */
    explain(text: string): string {
      for (const [status, reason] of said)
        if (text.includes(`HTTP ${status}`) && !text.includes(reason)) return `${text} ${reason}`;
      return text;
    },
  };
}

/**
 * The emulator refuses more than 50 requests in one second of its clock. A person who prepares data in a test is not
 * that fast, so each request of a person waits on the test's clock and goes out again: `fetch`, and the `fetch` that
 * `asUser` and `asRole` give. The emulator checks its limit before it changes a record. Returns the plain `fetch`, for
 * the add-on.
 */
export function letPeopleWait(clock: Emulator, time: VirtualTime): typeof fetch {
  const plain = clock.fetch.bind(clock);
  const patient =
    (send: typeof fetch): typeof fetch =>
    (input, init) =>
      time.run(async () => {
        const request = new Request(input, init);
        for (let sends = 1; ; sends++) {
          const response = await send(request.clone());
          if (sends === MAX_SENDS || !overLimit(response)) return response;
          await response.body?.cancel();
          const { windowMs } = limitOf(clock);
          const refused = clock.now();
          for (let waits = 0; waits < MAX_WAITS && clock.now() - refused < windowMs; waits++)
            await time.sleep(windowMs);
        }
      });
  const people = clock as unknown as Record<string, unknown>;
  for (const name of ["asUser", "asRole"]) {
    const bound = people[name];
    if (typeof bound === "function")
      people[name] = (...args: unknown[]) => {
        const person = bound.apply(clock, args) as { readonly fetch: typeof fetch };
        return { ...person, fetch: patient(person.fetch) };
      };
  }
  (clock as { fetch: typeof fetch }).fetch = patient(plain);
  return plain;
}

/** A fault hits the add-on's own requests unless it names a caller, so a person of a test never gets one. */
export function aimFaults(clock: Pick<InvariantEmulator, "inject">) {
  const inject = clock.inject.bind(clock);
  clock.inject = (fault: InvariantFault) => inject({ caller: "addon", ...fault });
}
