/**
 * A write that Clockify refuses for its rate limit and that nobody sends again. The code often looks as if it did: its
 * loop reads a field that the error does not have, and a cast hides that from the compiler and from `--check`. So a
 * test refuses a write once and looks whether it comes again.
 */
import { cloneOf } from "../shared/clone";
import type { TwinEmulator } from "./emulator";
import { TOKEN } from "./refusals";

type Json = Readonly<Record<string, unknown>>;

/** A write of the add-on to Clockify. A report is read with POST. */
export const isWrite = ({ method, url }: Request) =>
  method !== "GET" && !/\/reports?\//.test(new URL(url).pathname);

/** What Clockify answers while an add-on is over its rate limit. */
export const limited = () =>
  Response.json(
    { message: "Too many requests!", code: 429 },
    { status: 429, headers: { "Retry-After": "1" } },
  );

/**
 * What tells a new record from another one: they have the same path. An update names its record in the path, and a form
 * has another boundary each time.
 */
const newRecord = async (request: Request) =>
  request.method === "POST" && request.headers.get("Content-Type")?.includes("json")
    ? await cloneOf(request).text()
    : "";

export interface LimitedSettings {
  /** Whether Clockify refused a write. Otherwise `lost` says nothing about the add-on. */
  readonly refused: boolean;
  /**
   * Save the managed settings as an admin who changes each field, once as usual and once while Clockify refuses the
   * first write of each kind. Then save the declared values again. Returns each refused write that never came through.
   * `settled` waits for the jobs that the event started, and `later` runs the scheduled jobs, which may repair it.
   */
  lost(options?: { settled?(): Promise<unknown>; later?(): Promise<unknown> }): Promise<string[]>;
  /**
   * Send the add-on one request with `send`, and refuse each of its writes until it answers. Without `send`, an admin
   * saves the managed settings with other values. Returns the first refused write, and how long after it the answer came on
   * the emulator's clock, on which an add-on of `openTwin` pauses. The emulator ends a request that gets no answer.
   * `missing` lists the refused writes that the add-on has not sent again since then. Ask after the event came again, and
   * after the jobs that may repair it.
   */
  whileLimited(
    send?: () => Promise<unknown>,
  ): Promise<{ readonly write?: string; ms: number; missing(): readonly string[] }>;
}

interface Refusal {
  readonly write: string;
  readonly at: number;
}

/** A loop that sends again without a pause would never end. */
const MOST_REFUSALS = 100;

/** Stand between the add-on and the emulator. Call it before the add-on starts. */
export function limitedSettings(clock: TwinEmulator, settings: unknown): LimitedSettings {
  const { fetch: send } = clock;
  /** One refusal for each kind of write: an add-on that changes a hundred records has no time for a hundred pauses. */
  const met = new Set<string>();
  /** The refused writes that did not come again yet. */
  const waiting = new Map<string, string>();
  let limits = false;
  /** The writes that were refused while a request of `whileLimited` waits for its answer. */
  let refusals: Refusal[] | undefined;
  /** The writes that `whileLimited` refused and that the add-on has not sent again since then. */
  let missed = new Set<string>();
  const fetch: typeof send = async (input, init) => {
    const request = new Request(input, init);
    if (!isWrite(request) || !request.headers.has(TOKEN)) return send(request);
    const path = new URL(request.url).pathname.replace(/^.*\/workspaces\/[^/]+/, "");
    const write = `${request.method} ${path}`;
    if (refusals && refusals.length < MOST_REFUSALS) {
      refusals.push({ write, at: clock.now() });
      missed.add(write);
      return limited();
    }
    const kind = write.replace(/[0-9a-f]{24}/g, "{id}");
    const same = write + (await newRecord(request));
    if (limits && !met.has(kind)) {
      met.add(kind);
      waiting.set(same, write);
      return limited();
    }
    const response = await send(request);
    if (response.ok) waiting.delete(same);
    // The add-on sent it again. The emulator can have no answer for a write.
    missed.delete(write);
    return response;
  };
  Object.assign(clock, { fetch });
  const save = (round: number) =>
    clock.sendLifecycle("SETTINGS_UPDATED", { settings: otherSettings(settings, round) });
  return {
    get refused() {
      return met.size > 0;
    },
    async lost({ settled, later } = {}) {
      const saved = async (round: number) => {
        const { ok } = await save(round);
        await settled?.();
        return ok;
      };
      // A handler that takes none of these values says nothing about the limit.
      limits = await saved(1);
      const ok = limits && (await saved(2).finally(() => (limits = false)));
      if (ok && waiting.size) await later?.();
      const lost = [...waiting.values()].map(
        (write) =>
          `The handler of SETTINGS_UPDATED never sent ${write} again after Clockify refused it once for its rate limit ` +
          `(HTTP 429). Let it start a job with ctx.jobs.start, and send each write there with writeOnce, which waits and ` +
          `sends it again.`,
      );
      await saved(0);
      return lost;
    },
    async whileLimited(send = () => save(3)) {
      const found: Refusal[] = [];
      refusals = found;
      const mine = (missed = new Set());
      try {
        await send();
      } catch (error) {
        if (!(error instanceof Error && error.name === "TimeoutError")) throw error;
      } finally {
        refusals = undefined;
      }
      const first = found.at(0);
      // Clockify delivers a webhook some time after the change, and that time is not the add-on's.
      const missing = () => [...mine];
      return first
        ? { write: first.write, ms: clock.now() - first.at, missing }
        : { ms: 0, missing };
    },
  };
}

/** The value that an admin gives a setting in a round. Round 0 is the declared one. Undefined: this test leaves it. */
function valueIn(round: number, { type, value, allowedValues, readOnly }: Json): unknown {
  if (readOnly) return undefined;
  const choices = Array.isArray(allowedValues) ? (allowedValues as unknown[]) : [];
  const choice = () => choices[(choices.indexOf([value].flat()[0]) + round) % choices.length];
  switch (type) {
    case "TXT":
      return round ? `Sample ${round}` : value;
    case "LINK":
      return round ? `https://example.com/${round}` : value;
    case "NUMBER":
      return Number(value) + round;
    case "CHECKBOX":
      return round % 2 ? !value : value;
    case "DROPDOWN_SINGLE":
      return choices.length ? choice() : undefined;
    case "DROPDOWN_MULTIPLE":
      return choices.length ? (round ? [choice()] : value) : undefined;
    default:
      return undefined;
  }
}

/** The settings that an admin saves in a round, however deep the tabs and groups of the form hold them. */
function otherSettings(
  part: unknown,
  round: number,
): { id: string; name: string; value: unknown }[] {
  if (part === null || typeof part !== "object") return [];
  const { id, name } = part as Json;
  const value = valueIn(round, part as Json);
  return [
    ...(value === undefined ? [] : [{ id: String(id), name: String(name), value }]),
    ...Object.values(part).flatMap((item) => otherSettings(item, round)),
  ];
}
