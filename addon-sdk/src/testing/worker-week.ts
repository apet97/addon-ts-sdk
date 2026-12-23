const HOUR = 3_600_000;
const STEP = 3 * HOUR;
const WEEK = 7 * 24 * HOUR;
/** How long a run may take: 1,000 looks at the table, 10 ms apart. */
const LOOKS = 1000;
const PAUSE_MS = 10;
/** So many different results of a job stand in its line. */
const SHOWN = 4;

/**
 * The entry of a Worker with D1 whose clock a test sets, for `stdin` of esbuild in the folder of the project. Each start
 * of the cron trigger sets the clock to its `?time=`. Until then it is the clock of this machine.
 */
export const clockedWorker: string = `import { env } from "cloudflare:workers";
import { worker } from "@apet97/clockify-addon-sdk/runtime/worker";
import { addon } from "./src/generated/addon.ts";
import { tokenCodec } from "./src/generated/codec.ts";
let ahead = 0;
const app = worker(addon, {
  publicKey: env.PUBLIC_KEY,
  codec: tokenCodec(env.ADDON_KEY),
  now: () => Date.now() + ahead,
});
export default {
  fetch: app.fetch,
  scheduled(event, bindings, context) {
    ahead = event.scheduledTime - Date.now();
    return app.scheduled(event, bindings, context);
  },
};
`;

export interface ScheduledWeekOptions {
  /** The clock of the emulator. It ends a week later. Its requests say which ones no recording answers (HTTP 501). */
  readonly clock: {
    now(): number;
    advance(ms: number): unknown;
    readonly requests?: readonly {
      readonly kind: string;
      readonly action: string;
      readonly refusal?: { readonly reason: string };
    }[];
  };
  /** The D1 database of the Worker. */
  readonly db: { prepare(query: string): { all(): PromiseLike<{ readonly results: unknown[] }> } };
  /** Starts the cron trigger of a `clockedWorker` at an instant, and waits for the answer. */
  start(at: number): PromiseLike<unknown>;
  /** The stand-in for the outside services, when the add-on has one. */
  readonly outside?: { readonly calls: readonly unknown[] };
}

export interface ScheduledWeek {
  /** What each job did, in words. A job that had nothing to do on any day shows it here. */
  readonly lines: readonly string[];
  /**
   * The runs that failed, with their time. A run that failed because the emulator has no recorded answer for its request
   * is no fault of the add-on, so `lines` names it as not tested. When several jobs ran at that time, it stays here.
   */
  readonly failed: readonly string[];
}

interface Run {
  readonly id: string;
  readonly kind: string;
  readonly status: string;
  readonly result_json: string | null;
  readonly error: string | null;
}

const instant = (at: number) =>
  `${new Date(at).toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" })} ${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC`;

/**
 * Starts the scheduled jobs of a built Worker every three hours for a week. A job with a rule about days or hours does
 * nothing at most times, so one run at the time of the test says little: it ends well on a day when the job has no work.
 */
export async function scheduledWeek({
  clock,
  db,
  start,
  outside,
}: ScheduledWeekOptions): Promise<ScheduledWeek> {
  const read = async () =>
    (
      await db
        .prepare(
          "SELECT id, kind, status, result_json, error FROM clockify_job_receipts ORDER BY started_at",
        )
        .all()
    ).results as Run[];
  const seen = new Set((await read()).map(({ id }) => id));
  const sent = outside?.calls.length;
  const jobs = new Map<string, Map<string, { times: number; readonly first: number }>>();
  const failed: string[] = [];
  for (let passed = 0; passed < WEEK; passed += STEP) {
    const asked = clock.requests?.length ?? 0;
    await clock.advance(STEP);
    const at = clock.now();
    await start(at);
    let runs = await read();
    for (let look = 0; look < LOOKS && runs.some(({ status }) => status === "running"); look++) {
      await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
      runs = await read();
    }
    const ended = runs.filter(({ id }) => !seen.has(id));
    // A request names no job, so a request without an answer explains a failure only when one job ran.
    const alone = new Set(ended.map(({ kind }) => kind)).size === 1;
    const refused = clock.requests?.slice(asked).find(({ kind }) => kind === "unknown");
    const why = refused
      ? `the emulator has no recorded answer for ${refused.action}${refused.refusal ? `: ${refused.refusal.reason.replace(/\s+/g, " ")}` : ""}`
      : "";
    for (const { id, kind, status, result_json, error } of ended) {
      seen.add(id);
      const name = String((JSON.parse(kind) as unknown[])[0]);
      const untested = status === "failed" && alone && why ? `not tested, because ${why}` : "";
      if (status !== "succeeded" && !untested)
        failed.push(
          `${name} on ${instant(at)}: ${status}${error ? `, ${error}` : ""}${why ? ` At that time ${why}` : ""}`,
        );
      const results = jobs.get(name) ?? new Map<string, { times: number; first: number }>();
      jobs.set(name, results);
      const result = status === "succeeded" ? (result_json ?? "no result") : untested || status;
      const counted = results.get(result) ?? { times: 0, first: at };
      results.set(result, { ...counted, times: counted.times + 1 });
    }
  }
  const lines = [...jobs].map(([name, results]) => {
    const all = [...results];
    const shown = all
      .slice(0, SHOWN)
      .map(([result, { times, first }]) => `${times} × ${result}, first on ${instant(first)}`);
    const more = all.length > SHOWN ? [`${all.length - SHOWN} other results`] : [];
    return `A week of ${name}: ${[...shown, ...more].join("; ")}.`;
  });
  if (outside && outside.calls.length === sent)
    lines.push(
      "In this week no run sent anything to an outside service. Seed what a job needs in a test of your own.",
    );
  return { lines, failed };
}
