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
  createClockifyHtmlResponse,
  escapeClockifyHtmlText as escape,
  type ClockifySecurityHeaderOptions,
} from "../clockify/clockify-security";
import { ClockifyHeaders, ClockifyQueryParams } from "../clockify/clockify-request-wire";
import { isCanonicalRequestPath } from "../shared/path";
import {
  httpResponse,
  isHtml,
  type Html,
  type JsonResult,
  type HttpResult,
} from "../define/responses";
import type { AddonResponse } from "../shared/response";

export interface ComponentDocument extends Pick<
  ClockifySecurityHeaderOptions,
  "socketPolicy" | "connectPolicy"
> {
  readonly parentOrigin: string;
  readonly title: string;
  readonly heading?: string;
  /** Text becomes escaped paragraphs. Html from the UI blocks is used as it is. False, null and undefined show nothing. */
  readonly body?:
    string | Html | false | null | readonly (string | Html | false | null | undefined)[];
  readonly theme?: string;
  /**
   * The language of the text on this page, in which a screen reader speaks it. English when you leave it out, as the
   * texts of the UI blocks are. Give `ctx.claims.language` only when your own text follows the language of the person.
   */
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

function documentMarkup(
  attributes: string,
  {
    title,
    heading = title,
    body = [],
    scriptPath,
    stylePath,
  }: Omit<ComponentDocument, "parentOrigin">,
) {
  return [
    "<!doctype html>",
    `<html ${attributes}>`,
    '<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escape(title)}</title>`,
    stylePath && `<link rel="stylesheet" href="${escape(path(stylePath))}">`,
    scriptPath && `<script type="module" src="${escape(path(scriptPath))}"></script>`,
    `</head><body><main id="app"><h1>${escape(heading)}</h1>`,
    ...[body]
      .flat()
      .filter((item) => item !== false && item !== null && item !== undefined)
      .map((item) => (isHtml(item) ? item.value : `<p>${escape(item)}</p>`)),
    "</main></body></html>",
  ]
    .filter(Boolean)
    .join("\n");
}

function assetPolicy({
  scriptPath,
  stylePath,
}: Pick<ComponentDocument, "scriptPath" | "stylePath">) {
  return {
    ...(scriptPath && { "script-src": ["'self'"] }),
    ...(stylePath && { "style-src": ["'self'"] }),
  };
}

/** Render text as escaped paragraphs. Only explicitly configured external scripts and styles can load. */
export function renderComponentDocument(options: ComponentDocument): AddonResponse {
  const { parentOrigin, language, theme, socketPolicy = "none", connectPolicy } = options;
  const root: ClockifyDocumentRoot = { lang: "", dataset: {} };
  applyClockifyTheme(theme, root);
  applyClockifyLanguage(language, root);
  const html = documentMarkup(
    `lang="${escape(root.lang)}" data-clockify-theme="${escape(root.dataset.clockifyTheme!)}" data-clockify-parent-origin="${escape(parentOrigin)}"`,
    options,
  );
  return createClockifyComponentHtmlResponse(html, {
    parentOrigin,
    socketPolicy,
    connectPolicy,
    contentSecurityPolicy: assetPolicy(options),
  });
}

/** The static page of a signed link. Its script reads the credential from the fragment and loads the content. */
export function renderLinkDocument(
  options: Pick<ComponentDocument, "title" | "scriptPath" | "stylePath">,
): AddonResponse {
  return createClockifyHtmlResponse(documentMarkup('lang="en" data-addon-link=""', options), {
    socketPolicy: "none",
    contentSecurityPolicy: assetPolicy(options),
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
): (ctx: C) => HttpResult {
  return (ctx) =>
    httpResponse(
      renderComponentDocument({
        theme: ctx.claims.theme,
        ...(typeof spec === "function" ? spec(ctx) : spec),
        parentOrigin: ctx.parentOrigin,
      }),
    );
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

type HandlerBody<T, Body> = T extends { handler(ctx: infer Context): unknown }
  ? Context extends { readonly body: infer Parsed }
    ? Parsed
    : Body
  : Body;

type Input<T, Body> = T extends { parseBody?(input: infer Wire): unknown }
  ? unknown extends Wire
    ? HandlerBody<T, Body>
    : Wire
  : HandlerBody<T, Body>;

type OmittedValue = undefined | symbol | ((...args: never[]) => unknown);
type JsonOutput<T> = T extends { toJSON(key: string): infer Value } ? Value : T;
type JsonElement<T> = T extends OmittedValue ? null : T;
type JsonFields<T, Depth extends unknown[]> = T extends readonly unknown[]
  ? { [K in keyof T]: JsonElement<JsonData<T[K], Depth>> }
  : T extends OmittedValue
    ? undefined
    : T extends object
      ? {
          [
            K in keyof T as K extends symbol
              ? never
              : JsonOutput<T[K]> extends OmittedValue
                ? never
                : K
          ]: JsonData<T[K], Depth>;
        }
      : T;
type JsonData<T, Depth extends unknown[] = []> = Depth["length"] extends 12
  ? unknown
  : JsonFields<JsonOutput<T>, [...Depth, unknown]>;

type Data<T> = T extends Html
  ? string
  : T extends JsonResult<infer Value>
    ? JsonData<Value>
    : T extends HttpResult | Response
      ? unknown
      : T extends void
        ? undefined
        : JsonData<T>;
type Reply<T> = T extends { handler(ctx: never): infer Output } ? Data<Awaited<Output>> : T;

async function call<T>(
  method: "GET" | "POST",
  route: string,
  token: unknown,
  dispatch: typeof fetch,
  body?: unknown,
): Promise<Reply<T> | undefined> {
  if (typeof token !== "string" || !token.trim()) throw new Error("A component token is required.");
  const post = method === "POST";
  const headers: Record<string, string> = { [ClockifyHeaders.ADDON_TOKEN]: token };
  if (post) headers["content-type"] = "application/json";
  const response = await dispatch(path(route), {
    method,
    mode: "same-origin",
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    referrerPolicy: "no-referrer",
    headers,
    ...(post && { body: JSON.stringify(body) }),
  });
  const name = post ? "Action" : "View";
  if (!response.ok) {
    const reply: unknown = await response.json().catch(() => undefined);
    const reason = (reply as { error?: unknown } | undefined)?.error;
    throw new Error(
      `${name} failed (HTTP ${response.status}).` +
        (typeof reason === "string" ? ` ${reason}` : ""),
    );
  }
  if (response.status === 204 || response.status === 205) return;
  const content = await response.text();
  if (!content) return;
  if (
    !/^(?:application\/json|[^;]+\+json)(?:;|$)/i.test(response.headers.get("content-type") ?? "")
  )
    return content as Reply<T>;
  try {
    return JSON.parse(content);
  } catch {
    throw new Error(`${name} returned invalid JSON.`);
  }
}

/** Supply typeof the action to infer the wire request body and the handler result. */
export function callAction<T = unknown, Body = unknown>(
  actionPath: string,
  body: Input<T, Body>,
  token: string,
  dispatch: typeof fetch = globalThis.fetch,
): Promise<Reply<T> | undefined> {
  return call<T>("POST", actionPath, token, dispatch, body);
}

/** Fetch a same-origin view. Supply typeof the view or its JSON result type. */
export function callView<T = unknown>(
  viewPath: string,
  token: string,
  dispatch: typeof fetch = globalThis.fetch,
): Promise<Reply<T> | undefined> {
  return call<T>("GET", viewPath, token, dispatch);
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
    callAction: <T = unknown, Body = unknown>(
      path: string,
      body: Input<T, Body>,
      credential = token,
    ) => callAction<T, Body>(path, body, credential, options.fetch),
    callView: <T = unknown>(path: string, credential = token) =>
      callView<T>(path, credential, options.fetch),
    dispose() {
      token = "";
      bridge.dispose();
    },
  };
}
