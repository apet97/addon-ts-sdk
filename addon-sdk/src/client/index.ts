import { brandClass } from "../shared/brand";
import { isCanonicalLoopbackHostname } from "../shared/loopback";
import type { ClockifyInstallationRecord } from "../clockify/clockify-installation-store";
import type { ClockifySettings } from "../clockify/clockify-models";

export type ClockifyStructuredSettingsResponse = ClockifySettings;

export interface ClockifySettingUpdate {
  readonly id: string;
  readonly value: unknown;
}

export interface ClockifyAddonClientRetryInfo {
  readonly attempt: number;
  readonly status?: number;
  readonly error?: unknown;
  readonly delayMs: number;
}

export interface ClockifyAddonClientOptions {
  readonly token: string;
  readonly backendUrl: string;
  readonly fetch?: typeof globalThis.fetch;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly maxAttempts?: number;
  readonly sleep?: (milliseconds: number) => Promise<void>;
  readonly onRetry?: (info: ClockifyAddonClientRetryInfo) => void;
}

export interface ClockifyAddonRequestOptions extends RequestInit {
  readonly query?: URLSearchParams;
}

export class ClockifyAddonHttpError extends Error {
  static {
    brandClass(this, "ClockifyAddonHttpError");
  }

  readonly status: number;
  readonly responseBody: string;

  constructor(status: number, responseBody: string) {
    super(`Clockify add-on request failed with HTTP ${status}.`);
    this.name = "ClockifyAddonHttpError";
    this.status = status;
    this.responseBody = responseBody;
  }
}

function normalizeBackendUrl(value: string): URL {
  const trimmed = value.trim();
  const url = new URL(trimmed);
  if (url.username !== "" || url.password !== "") {
    throw new Error("Clockify backendUrl must not include credentials.");
  }
  const rawHostname =
    /^[a-z][a-z\d+.-]*:\/\/(\[[^?/#\\]+\]|[^:/?#\\]+)(?::[^/?#\\]*)?(?:[/?#\\]|$)/i.exec(
      trimmed,
    )?.[1];
  const loopback = rawHostname === url.hostname && isCanonicalLoopbackHostname(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new Error("Clockify backendUrl must use HTTPS outside canonical loopback hosts.");
  }
  url.search = "";
  url.hash = "";
  url.pathname = url.pathname.replace(/\/+$/, "");
  return url;
}

function isBadClockifyPathSegment(segment: string): boolean {
  if (segment === "" || segment === "." || segment === "..") return true;
  let decoded: string;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    return true;
  }
  return decoded === "" || decoded === "." || decoded === "..";
}

function requestUrl(base: URL, segments: readonly string[]): URL {
  if (segments.length === 0) {
    throw new Error("Clockify API path segments must contain at least one segment.");
  }
  if (segments.some(isBadClockifyPathSegment)) {
    throw new Error("Clockify API path segments must be non-empty and must not be '.' or '..'.");
  }
  const url = new URL(base);
  const suffix = segments.map((segment) => encodeURIComponent(segment)).join("/");
  url.pathname = `${base.pathname}/${suffix}`.replace(/\/{2,}/g, "/");
  return url;
}

function retryDelay(response: Response, attempt: number): number {
  const header = response.headers.get("retry-after");
  if (header !== null && header.trim() !== "") {
    const value = header.trim();
    if (/^\d+$/.test(value)) return Math.min(Number(value) * 1000, 30_000);
    if (/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)/i.test(value)) {
      const dateMs = Date.parse(value);
      if (Number.isFinite(dateMs)) return Math.max(0, Math.min(dateMs - Date.now(), 30_000));
    }
  }
  const resetHeader = response.headers.get("x-ratelimit-reset");
  if (resetHeader !== null) {
    const resetMs = Number(resetHeader) * 1000;
    const diffMs = resetMs - Date.now();
    if (Number.isFinite(resetMs) && diffMs > 0) return Math.min(diffMs, 30_000);
  }
  return Math.min(100 * 2 ** (attempt - 1), 2_000);
}

function snapshotBody(
  body: BodyInit | null | undefined,
  headers: Headers,
): BodyInit | null | undefined {
  if (body instanceof URLSearchParams) {
    if (!headers.has("content-type"))
      headers.set("content-type", "application/x-www-form-urlencoded;charset=UTF-8");
    return body.toString();
  }
  if (body instanceof ArrayBuffer) return new Uint8Array(body.slice(0));
  if (ArrayBuffer.isView(body))
    return new Uint8Array(new Uint8Array(body.buffer, body.byteOffset, body.byteLength));
  return body;
}

const RETRYABLE_READ_STATUS_CODES = new Set([408, 500, 502, 503, 504]);

function cancelResponseBody(response: Response): void {
  try {
    void response.body?.cancel().catch(() => undefined);
  } catch {
    return;
  }
}

async function sleepOrAbort(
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

async function readText(
  response: Response,
  signal: AbortSignal,
  limit = Infinity,
): Promise<string> {
  signal.throwIfAborted();
  if (response.bodyUsed) throw new TypeError("Clockify response body has already been consumed.");
  if (!response.body) return "";
  const reader = response.body.getReader();
  const cancel = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const decoder = new TextDecoder();
    let text = "";
    let remaining = limit;
    while (remaining >= 0) {
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      if (value.byteLength > remaining) {
        cancel();
        return text + decoder.decode(value.subarray(0, remaining)) + "… [truncated]";
      }
      text += decoder.decode(value, { stream: true });
      remaining -= value.byteLength;
    }
    return text + decoder.decode();
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

function parseJson<T>(text: string): T {
  try {
    return JSON.parse(text) as T;
  } catch (cause) {
    throw new Error("Clockify add-on response is not valid JSON.", { cause });
  }
}

export class ClockifyAddonClient {
  private readonly token: string;
  private readonly backendUrl: URL;
  private readonly fetch: typeof globalThis.fetch;
  private readonly signal?: AbortSignal;
  private readonly timeoutMs: number;
  private readonly maxAttempts: number;
  private readonly sleep?: (milliseconds: number) => Promise<void>;
  private readonly onRetry?: (info: ClockifyAddonClientRetryInfo) => void;

  constructor(options: ClockifyAddonClientOptions) {
    if (options.token.trim() === "") throw new Error("Clockify add-on token must not be empty.");
    this.token = options.token;
    this.backendUrl = normalizeBackendUrl(options.backendUrl);
    this.fetch = options.fetch ?? globalThis.fetch;
    this.signal = options.signal;
    const timeoutMs = options.timeoutMs ?? 15_000;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
      throw new Error("timeoutMs must be an integer between 1 and 2147483647.");
    }
    this.timeoutMs = timeoutMs;
    this.maxAttempts = options.maxAttempts ?? 3;
    this.sleep = options.sleep;
    if (!Number.isSafeInteger(this.maxAttempts) || this.maxAttempts < 1)
      throw new Error("maxAttempts must be a positive integer in the safe range.");
    this.onRetry = options.onRetry;
  }

  static fromInstallation(
    record: ClockifyInstallationRecord,
    options: Omit<ClockifyAddonClientOptions, "token" | "backendUrl"> = {},
  ): ClockifyAddonClient {
    if (!record.backendUrl?.trim())
      throw new Error(
        "Installation is missing backendUrl. Save the verified signed backendUrl from INSTALLED before creating the Marketplace client.",
      );
    for (const field of ["authToken", "workspaceId", "addonId"] as const) {
      if (typeof record[field] !== "string" || !record[field].trim())
        throw new Error(`Installation is missing ${field}.`);
    }
    return new ClockifyAddonClient({
      ...options,
      token: record.authToken,
      backendUrl: record.backendUrl,
    });
  }

  private notifyRetry(info: ClockifyAddonClientRetryInfo): void {
    try {
      this.onRetry?.(info);
    } catch {
      return;
    }
  }

  private async send<T>(
    segments: readonly string[],
    options: ClockifyAddonRequestOptions,
    consume: (response: Response, signal: AbortSignal) => T | Promise<T>,
  ): Promise<T> {
    const { query, ...init } = options;
    const url = requestUrl(this.backendUrl, segments);
    if (query !== undefined) url.search = query.toString();
    if (init.redirect === "follow") {
      throw new Error("Clockify add-on requests must not follow redirects.");
    }
    const method = (init.method ?? "GET").toUpperCase();
    const safeRequest = method === "GET" || method === "HEAD" || method === "OPTIONS";
    const callerSignals = [this.signal, init.signal].filter(
      (signal): signal is AbortSignal => signal !== undefined && signal !== null,
    );
    const initiallyAborted = callerSignals.find((signal) => signal.aborted);
    if (initiallyAborted) throw initiallyAborted.reason;
    const requestHeaders = new Headers(init.headers);
    requestHeaders.delete("authorization");
    requestHeaders.set("x-addon-token", this.token);
    init.body = snapshotBody(init.body, requestHeaders);
    const replayableBody =
      init.body == null || typeof init.body === "string" || init.body instanceof Uint8Array;
    for (let attempt = 1; attempt <= this.maxAttempts; attempt += 1) {
      const alreadyAborted = callerSignals.find((signal) => signal.aborted);
      if (alreadyAborted) throw alreadyAborted.reason;
      const controller = new AbortController();
      const timeoutError = new Error("Clockify add-on request timed out.");
      const timeout = setTimeout(() => controller.abort(timeoutError), this.timeoutMs);
      const abortListeners = callerSignals.map((signal) => {
        const listener = () => controller.abort(signal.reason);
        signal.addEventListener("abort", listener, { once: true });
        return { signal, listener };
      });
      const signal = controller.signal;
      let response: Response | undefined;
      let retry: ClockifyAddonClientRetryInfo;
      let onAbort!: () => void;
      const aborted = new Promise<never>((_, reject) => {
        onAbort = () => {
          reject(signal.reason);
          if (response && !response.body?.locked) cancelResponseBody(response);
        };
        signal.addEventListener("abort", onAbort, { once: true });
      });
      const dispatch = async (): Promise<
        { value: T } | { retry: ClockifyAddonClientRetryInfo }
      > => {
        const stopped = callerSignals.find((signal) => signal.aborted);
        if (stopped) throw stopped.reason;
        const received = await this.fetch(url, {
          ...init,
          redirect: "manual",
          headers: new Headers(requestHeaders),
          signal,
        });
        if (signal.aborted) {
          cancelResponseBody(received);
          throw signal.reason;
        }
        response = received;
        if (response.status >= 300 && response.status < 400) {
          cancelResponseBody(response);
          throw new Error(`Clockify add-on request rejected HTTP ${response.status} redirect.`);
        }
        const retryable =
          replayableBody &&
          (response.status === 429 ||
            (safeRequest && RETRYABLE_READ_STATUS_CODES.has(response.status)));
        if (retryable && attempt < this.maxAttempts) {
          cancelResponseBody(response);
          return {
            retry: { attempt, status: response.status, delayMs: retryDelay(response, attempt) },
          };
        }
        if (!response.ok) {
          throw new ClockifyAddonHttpError(response.status, await readText(response, signal, 8192));
        }
        return { value: await consume(response, signal) };
      };
      try {
        const result = await Promise.race([dispatch(), aborted]);
        signal.throwIfAborted();
        if ("value" in result) return result.value;
        retry = result.retry;
      } catch (cause) {
        const error = signal.aborted ? signal.reason : cause;
        if (
          response ||
          callerSignals.some((signal) => signal.aborted) ||
          !safeRequest ||
          !replayableBody ||
          attempt >= this.maxAttempts
        )
          throw error;
        retry = { attempt, error, delayMs: Math.min(100 * 2 ** (attempt - 1), 2_000) };
      } finally {
        signal.removeEventListener("abort", onAbort);
        clearTimeout(timeout);
        for (const { signal, listener } of abortListeners)
          signal.removeEventListener("abort", listener);
      }
      this.notifyRetry(retry);
      await sleepOrAbort(retry.delayMs, callerSignals, this.sleep);
    }
    throw new Error("Clockify add-on request exhausted retry attempts.");
  }

  async exchangeUserToken(userId: string): Promise<string> {
    return this.send(
      ["addon", "user", userId, "token"],
      {
        method: "POST",
        headers: { "content-type": "application/json" },
      },
      async (response, signal) => {
        const token = await readText(response, signal);
        if (!token.trim()) throw new Error("Clockify returned an empty user token.");
        return token;
      },
    );
  }

  async getSettings<T = ClockifyStructuredSettingsResponse>(workspaceId: string): Promise<T> {
    return this.send(
      ["addon", "workspaces", workspaceId, "settings"],
      { method: "GET" },
      async (response, signal) => parseJson<T>(await readText(response, signal)),
    );
  }

  async updateSettings<T = unknown>(
    workspaceId: string,
    updates: readonly ClockifySettingUpdate[],
  ): Promise<T> {
    return this.send(
      ["addon", "workspaces", workspaceId, "settings"],
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(updates),
      },
      async (response, signal) => {
        const text = await readText(response, signal);
        return text === "" ? (undefined as T) : parseJson<T>(text);
      },
    );
  }

  request(
    pathSegments: readonly string[],
    options: ClockifyAddonRequestOptions = {},
  ): Promise<Response> {
    return this.send(pathSegments, options, (response) => response);
  }
}
