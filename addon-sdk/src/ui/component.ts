import {
  applyClockifyLanguage,
  applyClockifyTheme,
  CLOCKIFY_WINDOW_EVENTS,
  createClockifyBridge,
  createClockifyDateFormatter,
  type ClockifyBrowserWindow,
  type ClockifyDocumentRoot,
  type CreateClockifyBridgeOptions,
} from "./index";
import {
  createClockifyComponentHtmlResponse,
  escapeClockifyHtmlText as escape,
  type ClockifySecurityHeaderOptions,
} from "../clockify/clockify-security";
import { ClockifyHeaders, ClockifyQueryParams } from "../clockify/clockify-request-wire";
import { isCanonicalRequestPath } from "../shared/path";
import type { AddonResponse } from "../shared/response";

export interface ComponentDocument extends Pick<
  ClockifySecurityHeaderOptions,
  "socketPolicy" | "connectPolicy"
> {
  readonly parentOrigin: string;
  readonly title: string;
  readonly heading?: string;
  readonly body?: string | readonly string[];
  readonly theme?: string;
  readonly language?: string;
  /** Same-origin ES module which calls mountClockifyComponent. */
  readonly scriptPath?: string;
  readonly stylePath?: string;
}

function path(value: string) {
  if (!isCanonicalRequestPath(value)) throw new TypeError("Expected a same-origin absolute path.");
  return value;
}

/** Serve the returned JavaScript as an external ES module under the component's origin. */
export function buildComponentBootstrap(modulePath: string): string {
  return `import { mountClockifyComponent } from ${JSON.stringify(path(modulePath))};\nexport default mountClockifyComponent();\n`;
}

/** Render text as escaped paragraphs. Only explicitly configured external scripts and styles can load. */
export function renderComponentDocument(options: ComponentDocument): AddonResponse {
  const {
    parentOrigin,
    title,
    heading = title,
    body = [],
    language,
    theme,
    socketPolicy = "none",
    connectPolicy,
    scriptPath,
    stylePath,
  } = options;
  const root: ClockifyDocumentRoot = { lang: "", dataset: {} };
  applyClockifyTheme(theme, root);
  applyClockifyLanguage(language, root);
  const paragraphs = typeof body === "string" ? [body] : body;
  const html = [
    "<!doctype html>",
    `<html lang="${escape(root.lang)}" data-clockify-theme="${escape(root.dataset.clockifyTheme!)}" data-clockify-parent-origin="${escape(parentOrigin)}">`,
    '<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escape(title)}</title>`,
    stylePath && `<link rel="stylesheet" href="${escape(path(stylePath))}">`,
    scriptPath && `<script type="module" src="${escape(path(scriptPath))}"></script>`,
    `</head><body><main id="app"><h1>${escape(heading)}</h1>`,
    ...paragraphs.map((text) => `<p>${escape(text)}</p>`),
    "</main></body></html>",
  ]
    .filter(Boolean)
    .join("\n");
  return createClockifyComponentHtmlResponse(html, {
    parentOrigin,
    socketPolicy,
    connectPolicy,
    contentSecurityPolicy: {
      ...(scriptPath && { "script-src": ["'self'"] }),
      ...(stylePath && { "style-src": ["'self'"] }),
    },
  });
}

interface RenderContext {
  readonly parentOrigin: string;
  readonly claims: { readonly theme?: string; readonly language?: string };
}

type DocumentInput = Omit<ComponentDocument, "parentOrigin">;

/** Use as a component or hosted settings handler. The runtime supplies the trusted parent origin. */
export function defineComponent<C extends RenderContext = RenderContext>(
  spec: DocumentInput | ((ctx: C) => DocumentInput),
): (ctx: C) => AddonResponse {
  return (ctx) =>
    renderComponentDocument({
      theme: ctx.claims.theme,
      language: ctx.claims.language,
      ...(typeof spec === "function" ? spec(ctx) : spec),
      parentOrigin: ctx.parentOrigin,
    });
}

export interface ComponentWindow extends ClockifyBrowserWindow {
  readonly location: { readonly href: string };
  readonly history: {
    readonly state?: unknown;
    replaceState(state: unknown, unused: string, url: string): void;
  };
  readonly document?: { readonly documentElement: ClockifyDocumentRoot };
}

type EventName = keyof typeof CLOCKIFY_WINDOW_EVENTS;
type Listeners = {
  readonly [E in EventName]?: (body: E extends "URL_CHANGED" ? string : unknown) => void;
};

export interface MountOptions extends Pick<
  CreateClockifyBridgeOptions,
  "onError" | "onInvalidMessage"
> {
  readonly window?: ComponentWindow;
  readonly root?: ClockifyDocumentRoot;
  readonly parentOrigin?: string;
  readonly theme?: string;
  readonly language?: string;
  readonly events?: Listeners;
  readonly fetch?: typeof fetch;
}

/** Send the transient component token to a local action and decode its JSON response. */
export async function callAction<T = unknown, Body = unknown>(
  actionPath: string,
  body: Body,
  token: string,
  dispatch: typeof fetch = globalThis.fetch,
): Promise<T | undefined> {
  if (!token?.trim()) throw new Error("A component token is required.");
  const response = await dispatch(path(actionPath), {
    method: "POST",
    mode: "same-origin",
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    referrerPolicy: "no-referrer",
    headers: { "content-type": "application/json", [ClockifyHeaders.ADDON_TOKEN]: token },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`Action failed (HTTP ${response.status}).`);
  return response.status === 204 ? undefined : response.json();
}

/** Remove the credential from browser history and keep it in this mount's closure. */
export function mountClockifyComponent(options: MountOptions = {}) {
  const win = options.window ?? (globalThis as { window?: ComponentWindow }).window;
  if (!win) throw new Error("Mount components in a browser window.");
  const url = new URL(win.location.href);
  const tokens = url.searchParams.getAll(ClockifyQueryParams.AUTH_TOKEN);
  if (tokens.length) {
    url.searchParams.delete(ClockifyQueryParams.AUTH_TOKEN);
    win.history.replaceState(win.history.state, "", url.href);
  }
  if (tokens.length > 1) throw new Error("Ambiguous component token.");
  let token = tokens[0];
  const root = options.root ?? win.document?.documentElement;
  const parentOrigin = options.parentOrigin ?? root?.dataset.clockifyParentOrigin;
  if (!root || !parentOrigin)
    throw new Error("A document root and exact parent origin are required.");
  applyClockifyTheme(options.theme ?? root.dataset.clockifyTheme, root);
  applyClockifyLanguage(options.language ?? root.lang, root);
  const bridge = createClockifyBridge({
    window: win,
    parentOrigin,
    onError: options.onError,
    onInvalidMessage: options.onInvalidMessage,
  });
  for (const title of Object.values(CLOCKIFY_WINDOW_EVENTS)) {
    const handler = options.events?.[title];
    if (handler) bridge.subscribe(title, handler as (body: unknown) => void);
  }
  return {
    ...bridge,
    bridge,
    events: CLOCKIFY_WINDOW_EVENTS,
    dates: createClockifyDateFormatter(root.lang),
    callAction: <T = unknown, Body = unknown>(path: string, body: Body, credential = token) =>
      callAction<T, Body>(path, body, credential, options.fetch),
    dispose() {
      token = "";
      bridge.dispose();
    },
  };
}
