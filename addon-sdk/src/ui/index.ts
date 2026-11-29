import { isHttpsOrLoopbackHttp } from "../shared/loopback";
import { isClockifyAdminRole as checkClockifyAdminRole } from "../clockify/clockify-request-wire";

export const CLOCKIFY_WINDOW_EVENTS = {
  URL_CHANGED: "URL_CHANGED",
  TIME_ENTRY_STARTED: "TIME_ENTRY_STARTED",
  TIME_ENTRY_CREATED: "TIME_ENTRY_CREATED",
  TIME_ENTRY_STOPPED: "TIME_ENTRY_STOPPED",
  TIME_ENTRY_DELETED: "TIME_ENTRY_DELETED",
  TIME_ENTRY_UPDATED: "TIME_ENTRY_UPDATED",
  TIME_TRACKING_SETTINGS_UPDATED: "TIME_TRACKING_SETTINGS_UPDATED",
  WORKSPACE_SETTINGS_UPDATED: "WORKSPACE_SETTINGS_UPDATED",
  PROFILE_UPDATED: "PROFILE_UPDATED",
  USER_SETTINGS_UPDATED: "USER_SETTINGS_UPDATED",
} as const;

export function isClockifyAdminRole(role: unknown): boolean {
  return checkClockifyAdminRole(role);
}

export interface ClockifyWindowMessage {
  readonly title: string;
  readonly body?: unknown;
}

export interface ClockifyBrowserWindow {
  readonly parent: { postMessage(message: string, targetOrigin: string): void };
  addEventListener(
    name: "message",
    listener: (event: {
      readonly origin: string;
      readonly source: unknown;
      readonly data: unknown;
    }) => void,
  ): void;
  removeEventListener(
    name: "message",
    listener: (event: {
      readonly origin: string;
      readonly source: unknown;
      readonly data: unknown;
    }) => void,
  ): void;
}

export interface CreateClockifyBridgeOptions {
  readonly window: ClockifyBrowserWindow;
  readonly parentOrigin: string;
  readonly onError?: (error: unknown) => void;
  readonly onInvalidMessage?: (
    rawData: unknown,
    reason: "invalid-json" | "missing-title" | "invalid-body",
  ) => void;
}

export type ClockifyBridgeAction = "refreshAddonToken" | "preview" | "navigate" | "toastrPop";

export interface ClockifyBridge {
  subscribe(title: "URL_CHANGED", handler: (body: string) => void): () => void;
  subscribe(title: string, handler: (body: unknown) => void): () => void;
  dispatch(
    ...args:
      | [action: "refreshAddonToken" | "preview"]
      | [action: "navigate", payload: { type: "tracker" }]
      | [
          action: "toastrPop",
          payload: { type: "info" | "warning" | "success" | "error"; message: string },
        ]
  ): void;
  refreshAddonToken(): void;
  preview(): void;
  navigate(type: "tracker"): void;
  showToast(type: "info" | "warning" | "success" | "error", message: string): void;
  dispose(): void;
}

function assertParentOrigin(value: string): string {
  if (value === "*") throw new Error("A specific Clockify parent origin is required.");
  const url = new URL(value);
  if (!isHttpsOrLoopbackHttp(url)) {
    throw new Error("Clockify parent origin must use HTTPS outside localhost.");
  }
  if (url.hostname.includes("*")) throw new Error("An exact parent origin is required.");
  if (url.origin !== value) throw new Error("Clockify parent origin must not include a path.");
  return url.origin;
}

function notifyInvalidMessage(
  onInvalidMessage: CreateClockifyBridgeOptions["onInvalidMessage"],
  rawData: unknown,
  reason: "invalid-json" | "missing-title" | "invalid-body",
): void {
  try {
    onInvalidMessage?.(rawData, reason);
  } catch {
    return;
  }
}

function parseMessage(
  data: unknown,
  onInvalidMessage?: CreateClockifyBridgeOptions["onInvalidMessage"],
): ClockifyWindowMessage | null {
  let candidate = data;
  if (typeof candidate === "string") {
    try {
      candidate = JSON.parse(candidate);
    } catch {
      notifyInvalidMessage(onInvalidMessage, data, "invalid-json");
      return null;
    }
  }
  if (typeof candidate !== "object" || candidate === null || !("title" in candidate)) {
    notifyInvalidMessage(onInvalidMessage, data, "missing-title");
    return null;
  }
  const title = (candidate as { readonly title?: unknown }).title;
  if (typeof title !== "string" || title.trim() === "") {
    notifyInvalidMessage(onInvalidMessage, data, "missing-title");
    return null;
  }
  const { body } = candidate as ClockifyWindowMessage;
  if (title === CLOCKIFY_WINDOW_EVENTS.URL_CHANGED && typeof body !== "string") {
    notifyInvalidMessage(onInvalidMessage, data, "invalid-body");
    return null;
  }
  return { title, body };
}

export function createClockifyBridge(options: CreateClockifyBridgeOptions): ClockifyBridge {
  const origin = assertParentOrigin(options.parentOrigin);
  let disposed = false;
  const assertActive = () => {
    if (disposed) throw new Error("Clockify bridge has been disposed.");
  };
  const handlers = new Map<string, Set<(body: unknown) => void>>();
  const listener = (event: {
    readonly origin: string;
    readonly source: unknown;
    readonly data: unknown;
  }) => {
    if (disposed || event.origin !== origin || event.source !== options.window.parent) return;
    const message = parseMessage(event.data, options.onInvalidMessage);
    if (!message) return;
    for (const handler of handlers.get(message.title) ?? []) {
      try {
        handler(message.body);
      } catch (error) {
        try {
          options.onError?.(error);
        } catch {
          continue;
        }
      }
    }
  };
  options.window.addEventListener("message", listener);

  const dispatch = (action: ClockifyBridgeAction, payload?: unknown): void => {
    assertActive();
    const envelope = payload === undefined ? { action } : { action, payload };
    options.window.parent.postMessage(JSON.stringify(envelope), origin);
  };

  return {
    subscribe(title, handler) {
      assertActive();
      const existing = handlers.get(title) ?? new Set<(body: unknown) => void>();
      const subscriber = handler as (body: unknown) => void;
      existing.add(subscriber);
      handlers.set(title, existing);
      return () => {
        existing.delete(subscriber);
        if (existing.size === 0 && handlers.get(title) === existing) handlers.delete(title);
      };
    },
    dispatch,
    refreshAddonToken: () => dispatch("refreshAddonToken"),
    preview: () => dispatch("preview"),
    navigate: (type) => dispatch("navigate", { type }),
    showToast: (type, message) => dispatch("toastrPop", { type, message }),
    dispose() {
      if (disposed) return;
      disposed = true;
      handlers.clear();
      options.window.removeEventListener("message", listener);
    },
  };
}

export interface ClockifyDocumentRoot {
  readonly dataset: Record<string, string | undefined>;
  lang: string;
}

const CLOCKIFY_EXPLICIT_DATE_TIME_KEYS = [
  "dateStyle",
  "timeStyle",
  "weekday",
  "era",
  "year",
  "month",
  "day",
  "dayPeriod",
  "hour",
  "minute",
  "second",
  "fractionalSecondDigits",
  "timeZoneName",
] as const satisfies readonly (keyof Intl.DateTimeFormatOptions)[];

export function applyClockifyTheme(
  theme: string | undefined,
  root: Pick<ClockifyDocumentRoot, "dataset">,
): void {
  root.dataset.clockifyTheme = (theme?.trim() || "DEFAULT").toLowerCase();
}

export function applyClockifyLanguage(
  language: string | undefined,
  root: Pick<ClockifyDocumentRoot, "lang">,
): void {
  root.lang = (language?.trim() || "EN").toLowerCase().replaceAll("_", "-");
}

export function createClockifyDateFormatter(
  locale: string,
  options: Intl.DateTimeFormatOptions = {},
): Intl.DateTimeFormat {
  const formatterOptions = CLOCKIFY_EXPLICIT_DATE_TIME_KEYS.some(
    (key) => options[key] !== undefined,
  )
    ? options
    : { dateStyle: "medium" as const, ...options };
  let language = locale;
  try {
    Intl.getCanonicalLocales(locale);
  } catch {
    language = "en";
  }
  return new Intl.DateTimeFormat(language, formatterOptions);
}

export function formatClockifyDate(
  value: Date | number,
  locale: string,
  options: Intl.DateTimeFormatOptions = {},
): string {
  return createClockifyDateFormatter(locale, options).format(value);
}
