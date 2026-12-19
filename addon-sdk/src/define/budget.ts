import { requestedWait, sleepOrAbort } from "../shared/retry";
import { AddonDefinitionError } from "./common";
import { bare, type AddonEvent } from "./observe";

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
}

interface Lane {
  /** Dispatch times inside the last window, oldest first. */
  readonly sent: number[];
  pausedUntil: number;
  tail: Promise<unknown>;
}

/** A small margin keeps timer and clock jitter from fitting one extra request into a window. */
const WINDOW_MS = 1_001;

/**
 * One budget for every Clockify request an instance sends for a workspace: requests, webhooks,
 * lifecycle hooks and jobs share it. No window of one second holds more than `perSecond`
 * dispatches, and waiting requests go out in arrival order. A 429 pauses the whole workspace for
 * the wait it asks for. The budget is per process: give each of several processes serving the
 * same workspaces a share.
 */
export function createRequestBudget(
  options: RequestBudgetOptions = {},
  hooks: {
    readonly now?: () => number;
    readonly observe?: (event: AddonEvent) => void;
  } = {},
) {
  const perSecond = options.perSecond ?? DEFAULT_REQUESTS_PER_SECOND;
  if (
    typeof perSecond !== "number" ||
    !Number.isSafeInteger(perSecond) ||
    perSecond < 1 ||
    perSecond > CLOCKIFY_WORKSPACE_REQUEST_LIMIT
  )
    throw new AddonDefinitionError(
      `requestBudget.perSecond must be a whole number from 1 to ${CLOCKIFY_WORKSPACE_REQUEST_LIMIT}.`,
    );
  const now = hooks.now ?? (() => performance.now());
  const observe = hooks.observe ?? (() => undefined);
  const lanes = new Map<string, Lane>();

  function lane(workspaceId: string) {
    let current = lanes.get(workspaceId);
    if (!current) {
      if (lanes.size >= IDLE_ENTRIES) {
        const time = now();
        for (const [key, item] of lanes)
          if ((item.sent.at(-1) ?? -Infinity) < time - WINDOW_MS && item.pausedUntil < time)
            lanes.delete(key);
      }
      current = { sent: [], pausedUntil: 0, tail: Promise.resolve() };
      lanes.set(workspaceId, current);
    }
    return current;
  }

  /** Wait in line for a dispatch slot of this workspace, then start the request in the same turn, so the recorded slot is the dispatch time. */
  function acquire<T>(
    workspaceId: string,
    signal: AbortSignal | undefined,
    start: (waited: number) => T,
  ): Promise<T> {
    const current = lane(workspaceId);
    const queued = now();
    const turn = current.tail.then(async () => {
      for (;;) {
        signal?.throwIfAborted();
        const time = now();
        while (current.sent.length && current.sent[0]! <= time - WINDOW_MS) current.sent.shift();
        const free = current.sent.length < perSecond ? time : current.sent[0]! + WINDOW_MS;
        const at = Math.max(free, current.pausedUntil);
        if (at <= time) {
          current.sent.push(time);
          return start(time - queued);
        }
        await sleepOrAbort(Math.ceil(at - time), signal ? [signal] : []);
      }
    });
    current.tail = turn.catch(() => undefined);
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
   * and is sent again, up to twice; a write is never resent here. Pages that a person waits for
   * use it; webhooks answer at once so that Clockify redelivers, and jobs keep their own policy.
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
        path = bare(new URL(url).pathname);
      } catch {
        path = "";
      }
      const retries = options.retryReads && SAFE_METHODS.has(method) ? READ_RETRIES_AFTER_429 : 0;
      for (let attempt = 0; ; attempt++) {
        let wait = 0;
        let started = 0;
        try {
          const sending = await acquire(workspaceId, signal ?? undefined, (waited) => {
            wait = waited;
            started = now();
            return { response: dispatch(input, init) };
          });
          const response = await sending.response;
          if (response.status === 429)
            pause(workspaceId, requestedWait(response) ?? DEFAULT_PAUSE_MS);
          observe({
            type: "clockify",
            workspaceId,
            method,
            path,
            status: response.status,
            durationMs: Math.round(now() - started),
            waitedMs: Math.round(wait),
          });
          if (response.status !== 429 || attempt >= retries) return response;
          await response.body?.cancel().catch(() => undefined);
        } catch (error) {
          observe({
            type: "clockify",
            workspaceId,
            method,
            path,
            status: "error",
            durationMs: Math.round(now() - started),
            waitedMs: Math.round(wait),
          });
          throw error;
        }
      }
    };
  }

  return { perSecond, wrap, pause };
}

export type RequestBudget = ReturnType<typeof createRequestBudget>;
