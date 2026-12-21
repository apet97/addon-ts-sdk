import { requestedWait, sleepOrAbort } from "../shared/retry";
import { AddonDefinitionError } from "./common";
import type { AddonEvent } from "./observe";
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

interface Lane {
  /** Dispatch times inside the last window, oldest first. */
  readonly sent: number[];
  pausedUntil: number;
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
 * the wait it asks for. With `shared`, each dispatch also reserves a slot in the database, at
 * least 1001/`perSecond` ms after the workspace's previous one from any process; the pause after a
 * 429 stays per process.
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

  /**
   * Wait in line for a dispatch slot of this workspace, then start the request in the same turn, so
   * the recorded slot is the dispatch time. The lane counts the request as active until `done` is
   * called, or until the wait fails.
   */
  function acquire<T>(
    workspaceId: string,
    signal: AbortSignal | undefined,
    start: (waited: number) => T,
  ): Promise<{ readonly value: T; readonly done: () => void }> {
    const current = lane(workspaceId);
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
        signal?.throwIfAborted();
        const time = now();
        while (current.sent.length && current.sent[0]! <= time - WINDOW_MS) current.sent.shift();
        const free = current.sent.length < perSecond ? time : current.sent[0]! + WINDOW_MS;
        const at = Math.max(free, current.pausedUntil);
        if (at <= time) {
          const retry = shared ? await shared.take(workspaceId, interval) : 0;
          if (retry > 0) {
            await sleepOrAbort(retry, signal ? [signal] : []);
            continue;
          }
          const sent = shared ? now() : time;
          current.sent.push(sent);
          return { value: start(sent - queued), done };
        }
        await sleepOrAbort(Math.ceil(at - time), signal ? [signal] : []);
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
   * Wrap a transport so each request waits for its slot and a 429 pauses the workspace. With
   * `retryReads`, a read (GET or HEAD) answered 429 waits in line again for the end of the pause
   * and is sent again, up to twice; a write is never resent here. A write Clockify refused for its
   * own rate limit is resent above this layer, by `runWrite` and `writeOnce`, so each resend waits
   * in line again and, in a job, passes the job's fence first. Pages that a person waits for use
   * it; webhooks answer at once so that Clockify redelivers, and jobs keep their own policy.
   */
  function wrap(
    workspaceId: string,
    dispatch: typeof fetch = globalThis.fetch,
    options: { readonly retryReads?: boolean } = {},
  ): typeof fetch {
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
      const retries = options.retryReads && SAFE_METHODS.has(method) ? READ_RETRIES_AFTER_429 : 0;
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
          const sending = await acquire(workspaceId, signal, (waited) => {
            wait = waited;
            started = now();
            return dispatch(input, init);
          });
          let response: Response;
          try {
            response = await sending.value;
          } finally {
            sending.done();
          }
          if (response.status === 429)
            pause(workspaceId, requestedWait(response) ?? DEFAULT_PAUSE_MS);
          report(response.status);
          if (response.status !== 429 || attempt >= retries) return response;
          await response.body?.cancel().catch(() => undefined);
        } catch (error) {
          report("error");
          throw error;
        }
      }
    };
  }

  return { perSecond, wrap, pause };
}

export type RequestBudget = ReturnType<typeof createRequestBudget>;
