import { rateLimitRefusal, readRequests } from "../clockify115/guard";
import { jobFenceErrorOf } from "../jobs/fence";
import { requestedWait, sleepOrAbort } from "../shared/retry";
import type { SqlStatement } from "../stores/sql";
import { AddonDefinitionError } from "./common";
import type { AddonEvent } from "./observe";
import type { RequestTime } from "./request-time";
import type { SharedRequestBudget } from "./shared-budget";

/** Clockify's documented limit for add-on calls is 50 requests per second per workspace. */
export const CLOCKIFY_WORKSPACE_REQUEST_LIMIT = 50;
/** The default budget leaves headroom under the limit for clock skew and other clients. */
export const DEFAULT_REQUESTS_PER_SECOND = 40;
const DEFAULT_PAUSE_MS = 1_000;
/** A read answered 429 is sent again after the pause, at most this many times. */
const READ_RETRIES_AFTER_429 = 2;
const SAFE_METHODS = new Set(["GET", "HEAD"]);
const IDLE_ENTRIES = 1_000;

export interface RequestBudgetOptions {
  /** Requests per second for each workspace, from 1 to 50. Defaults to 40. */
  readonly perSecond?: number;
  /**
   * Share the budget with every process and isolate that uses the same database, so together they
   * stay under it. Defaults to true on D1 and PostgreSQL, false on SQLite and memory.
   */
  readonly shared?: boolean;
}

/** The run of a job that sends the requests. It sends one only while it owns its job. */
export interface RequestOwner {
  /** Throws the `JobFenceError` of a run that lost its job. */
  check(): Promise<void>;
  /** The same question as a query: it gives a row while the run owns its job. */
  owned(): SqlStatement;
}

interface CallOptions {
  /** The run of a job that sends the calls. */
  readonly owner?: RequestOwner;
  /** The time of the request that sends the calls. A job has none. */
  readonly time?: RequestTime;
}

/** The pause of the workspace ends after the time of the request, so the call was not sent. */
class PauseTooLong extends Error {
  constructor(readonly ms: number) {
    super("The pause of the workspace is longer than the time of the request.");
  }
}

/**
 * Send a read for a person, and end it when it gets no answer in the time that a person waits for one: the client alone
 * waits for minutes. Each read has the whole time, so a page that makes many calls still shows late.
 */
async function sendRead(
  send: (signal: AbortSignal) => Promise<Response>,
  ms: number,
  signal: AbortSignal | undefined,
): Promise<Response> {
  const over = new AbortController();
  const timer = setTimeout(
    () => over.abort(new DOMException("Clockify did not answer in time.", "TimeoutError")),
    ms,
  );
  try {
    return await send(signal ? AbortSignal.any([signal, over.signal]) : over.signal);
  } finally {
    clearTimeout(timer);
  }
}

interface Lane {
  /** Dispatch times inside the last window, oldest first. */
  readonly sent: number[];
  pausedUntil: number;
  /** The last slot from the database: its time there, and its time on this process's clock. */
  slot?: { readonly at: number; readonly here: number };
  tail: Promise<unknown>;
  /** Requests waiting in line or in flight. A lane with any is never swept. */
  active: number;
}

/** A small margin keeps timer and clock jitter from fitting one extra request into a window. */
const WINDOW_MS = 1_001;
/**
 * A shared slot is reserved before the database round trip and used after it, and that delay
 * differs per process, so shared slots leave room for it within each window.
 */
const SHARED_SLACK_MS = 50;

/**
 * One budget for every Clockify request an instance sends for a workspace: requests, webhooks,
 * lifecycle hooks and jobs share it. No window of one second holds more than `perSecond`
 * dispatches, and waiting requests go out in arrival order. A 429 pauses the whole workspace for
 * the wait it asks for. A call that has no time for the pause is not sent: it gets the same refusal at
 * once. With `shared`, each dispatch also reserves a slot in the database, at
 * least 1051/`perSecond` ms after the workspace's previous one from any process. A process that is
 * held up sends the request of its slot late, and it has one slot at a time. So a window can hold one
 * more for each process that is held up. The pause after a 429 stays per process. The run of a job
 * checks that it owns its job after the wait in line, before each dispatch: in the reservation itself,
 * or by a query of its own without `shared`. When it lost its job, all its waiting requests end at
 * once, and none of them was sent.
 */
export function createRequestBudget(
  options: RequestBudgetOptions = {},
  hooks: {
    readonly now?: () => number;
    readonly observe?: (event: AddonEvent) => void;
    readonly shared?: SharedRequestBudget;
  } = {},
) {
  const perSecond = options.perSecond ?? DEFAULT_REQUESTS_PER_SECOND;
  if (
    !Number.isSafeInteger(perSecond) ||
    perSecond < 1 ||
    perSecond > CLOCKIFY_WORKSPACE_REQUEST_LIMIT
  )
    throw new AddonDefinitionError(
      `requestBudget.perSecond must be a whole number from 1 to ${CLOCKIFY_WORKSPACE_REQUEST_LIMIT}.`,
    );
  const now = hooks.now ?? (() => performance.now());
  const observe = hooks.observe ?? (() => undefined);
  const { shared } = hooks;
  const interval = Math.ceil((WINDOW_MS + SHARED_SLACK_MS) / perSecond);
  const lanes = new Map<string, Lane>();

  function lane(workspaceId: string) {
    let current = lanes.get(workspaceId);
    if (!current) {
      if (lanes.size >= IDLE_ENTRIES) {
        const time = now();
        // A lane with waiters or requests in flight stays, or a later request would start a new
        // lane with an empty window beside the old one and the workspace would exceed its share.
        for (const [key, item] of lanes)
          if (
            item.active === 0 &&
            (item.sent.at(-1) ?? -Infinity) < time - WINDOW_MS &&
            item.pausedUntil < time
          )
            lanes.delete(key);
      }
      current = { sent: [], pausedUntil: 0, tail: Promise.resolve(), active: 0 };
      lanes.set(workspaceId, current);
    }
    return current;
  }

  /** Reserve a slot and check the job. Answers how long to wait for the slot. */
  async function reserve(
    workspaceId: string,
    current: Lane,
    owner: RequestOwner | undefined,
  ): Promise<number> {
    if (!shared) {
      await owner?.check();
      return 0;
    }
    let slot = await shared.take(workspaceId, interval, owner?.owned());
    while (!slot) {
      // It throws why the run may not send, or the run owns its job again: a late renewal of its lease arrived.
      await owner?.check();
      slot = await shared.take(workspaceId, interval, owner?.owned());
    }
    const time = now();
    const last = current.slot;
    // The database's clock can stand still beside this process's timers: a test moves only the timers. So a slot is
    // never later than its distance from this process's last one.
    const here = Math.min(
      time + slot.wait,
      last ? last.here + Math.max(interval, slot.at - last.at) : Infinity,
    );
    current.slot = { at: slot.at, here: Math.max(time, here) };
    return here - time;
  }

  /**
   * Wait in line for a dispatch slot of this workspace, then start the request in the same turn, so
   * the recorded slot is the dispatch time. The lane counts the request as active until `done` is
   * called, or until the wait fails. Each of `signals` ends the wait, and so does a pause that ends after
   * the time `limit`.
   */
  function acquire<T>(
    workspaceId: string,
    { owner, time: limit }: CallOptions,
    signals: readonly AbortSignal[],
    start: (waited: number) => T,
  ): Promise<{ readonly value: T; readonly done: () => void }> {
    const current = lane(workspaceId);
    const checkPause = () => {
      const ms = current.pausedUntil - now();
      if (!limit || ms <= 0 || ms <= limit.left()) return;
      limit.limited = true;
      throw new PauseTooLong(ms);
    };
    // The requests that wait in line do not hold up an answer that is known already.
    checkPause();
    current.active++;
    let released = false;
    const done = () => {
      if (released) return;
      released = true;
      current.active--;
    };
    const queued = now();
    const turn = current.tail.then(async () => {
      for (;;) {
        for (const signal of signals) signal.throwIfAborted();
        checkPause();
        const time = now();
        while (current.sent.length && current.sent[0]! <= time - WINDOW_MS) current.sent.shift();
        const free = current.sent.length < perSecond ? time : current.sent[0]! + WINDOW_MS;
        const at = Math.max(free, current.pausedUntil);
        if (at <= time) {
          const wait = await reserve(workspaceId, current, owner);
          if (wait > 0) await sleepOrAbort(wait, signals);
          const sent = now();
          // An answer paused the workspace meanwhile. The slot passes, and the request takes another one.
          if (current.pausedUntil > sent) continue;
          current.sent.push(sent);
          return { value: start(sent - queued), done };
        }
        await sleepOrAbort(Math.ceil(at - time), signals);
      }
    });
    current.tail = turn.catch(() => undefined);
    turn.catch(done);
    return turn;
  }

  function pause(workspaceId: string, ms: number) {
    const current = lane(workspaceId);
    const until = now() + ms;
    if (until > current.pausedUntil) {
      current.pausedUntil = until;
      observe({ type: "rate-limited", workspaceId, pauseMs: ms });
    }
  }

  /**
   * Wrap a transport so each request waits for its slot and a 429 pauses the workspace. In a request
   * with a `time`, a read (GET or HEAD) answered 429 waits in line again for the end of the pause
   * and is sent again, up to twice; a write is never resent here. A write Clockify refused for its
   * own rate limit is resent above this layer, by `runWrite` and `writeOnce`, so each resend waits
   * in line again and, in a job, passes the job's fence first. A webhook does not repeat a read: it fails at
   * once, and Clockify sends it again. A read for a person that gets no answer ends after the time of the
   * request. Jobs keep their own policy and pass their run as `owner`.
   */
  function wrap(
    workspaceId: string,
    dispatch: typeof fetch = globalThis.fetch,
    { owner, time }: CallOptions = {},
  ): typeof fetch {
    const over = new AbortController();
    const repeatsReads = time !== undefined && time.waiting !== "webhook";
    function ends(error: unknown): never {
      if (jobFenceErrorOf(error)) over.abort(error);
      throw error;
    }
    const run: RequestOwner | undefined = owner && {
      owned() {
        try {
          return owner.owned();
        } catch (error) {
          return ends(error);
        }
      },
      check: () => owner.check().catch(ends),
    };
    return async (input, init) => {
      const request = input instanceof Request ? input : undefined;
      const signal = init?.signal ?? request?.signal ?? undefined;
      const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
      const url = request?.url ?? String(input);
      let path: string;
      try {
        path = new URL(url).pathname;
      } catch {
        path = "";
      }
      const retries = repeatsReads && SAFE_METHODS.has(method) ? READ_RETRIES_AFTER_429 : 0;
      const reads = SAFE_METHODS.has(method) || (request && readRequests.has(request));
      for (let attempt = 0; ; attempt++) {
        let wait = 0;
        let started = 0;
        const report = (status: number | "error") =>
          observe({
            type: "clockify",
            workspaceId,
            method,
            path,
            status,
            durationMs: Math.round(now() - started),
            waitedMs: Math.round(wait),
          });
        try {
          const signals = signal ? [signal, over.signal] : [over.signal];
          const sending = await acquire(workspaceId, { owner: run, time }, signals, (waited) => {
            wait = waited;
            started = now();
            return reads && time?.waiting === "person"
              ? sendRead((signal) => dispatch(input, { ...init, signal }), time.ms, signal)
              : dispatch(input, init);
          });
          let response: Response;
          try {
            response = await sending.value;
          } finally {
            sending.done();
          }
          if (response.status === 429) {
            if (time) time.limited = true;
            pause(workspaceId, requestedWait(response) ?? DEFAULT_PAUSE_MS);
          }
          report(response.status);
          if (response.status !== 429 || attempt >= retries) return response;
          await response.body?.cancel().catch(() => undefined);
        } catch (error) {
          if (error instanceof PauseTooLong) return rateLimitRefusal(error.ms);
          // A run that lost its job sent nothing.
          if (!jobFenceErrorOf(error)) report("error");
          throw error;
        }
      }
    };
  }

  return { perSecond, wrap, pause };
}

export type RequestBudget = ReturnType<typeof createRequestBudget>;
