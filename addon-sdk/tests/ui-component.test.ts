import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { CLOCKIFY_WINDOW_EVENTS, type ClockifyDocumentRoot } from "../src/ui";
import { html } from "../src/ui/blocks";
import {
  buildComponentBootstrap,
  callAction,
  callView,
  defineComponent,
  mountClockifyComponent,
  renderComponentDocument,
  type ComponentWindow,
} from "../src/ui/component";

const parentOrigin = "https://app.clockify.me";
const origin = "https://addon.example";
const info = { title: "Time & costs", parentOrigin };

describe("component document", () => {
  it("escapes all dynamic text and loads only external modules and styles", () => {
    const result = renderComponentDocument({
      ...info,
      heading: "<b>Today's costs</b>",
      body: ["First", '</p><script>alert("hi")</script>'],
      theme: 'DARK" onclick="oops',
      language: "pt_BR",
      scriptPath: "/assets/app.js",
      stylePath: "/assets/style.css",
      socketPolicy: ["wss://push.example"],
      connectPolicy: ["https://data.example"],
    });
    expect(result.status).toBe(200);
    expect(result.headers).toMatchObject({
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
    });
    const csp = result.headers?.["content-security-policy"];
    for (const policy of [
      "default-src 'none'",
      "frame-ancestors " + parentOrigin,
      "connect-src 'self' wss://push.example https://data.example",
      "script-src 'self'",
      "style-src 'self'",
      "base-uri 'none'",
      "form-action 'none'",
    ])
      expect(csp).toContain(policy);
    expect(csp).not.toContain("unsafe-inline");
    expect(result.body).toContain('<html lang="pt-br"');
    expect(result.body).toContain('data-clockify-theme="dark&quot; onclick=&quot;oops"');
    expect(result.body).toContain("<title>Time &amp; costs</title>");
    expect(result.body).toContain("<h1>&lt;b&gt;Today&#39;s costs&lt;/b&gt;</h1>");
    expect(result.body).toContain("<p>First</p>");
    expect(result.body).not.toContain("<script>");
    expect(result.body).toContain('<script type="module" src="/assets/app.js"></script>');
    expect(result.body).toContain('<link rel="stylesheet" href="/assets/style.css">');
    expect(buildComponentBootstrap("/assets/client.js")).toBe(
      'import { mountClockifyComponent } from "/assets/client.js";\nexport default mountClockifyComponent();\n',
    );
  });

  it("shows nothing for a part of the page that a condition leaves out", () => {
    const list = (people: readonly string[]) =>
      renderComponentDocument({
        ...info,
        body: [
          people.length > 1 && html`<b>${people.length} people</b>`,
          people.length === 0 ? "Nobody" : null,
          people.length === 1 ? people[0] : undefined,
        ],
      }).body;
    const main = (inside: string) => `<main id="app"><h1>Time &amp; costs</h1>\n${inside}</main>`;
    expect(list(["Ana", "Mark"])).toContain(main("<b>2 people</b>\n"));
    expect(list(["Ana"])).toContain(main("<p>Ana</p>\n"));
    expect(list([])).toContain(main("<p>Nobody</p>\n"));
    const single = (shown: boolean) =>
      renderComponentDocument({ ...info, body: shown && "Shown" }).body;
    expect(single(true)).toContain(main("<p>Shown</p>\n"));
    expect(single(false)).toContain(main(""));
  });

  it("uses the verified theme and parent without embedding credentials", () => {
    const handler = defineComponent({ title: "Dashboard", body: "Hello" });
    const ctx = { parentOrigin, claims: { theme: "DARK", language: "DE" }, token: "private" };
    const result = handler(ctx).value;
    expect(result.body).toContain('data-clockify-theme="dark"');
    // A screen reader speaks the page in this language, and the text is English until the author translates it.
    expect(result.body).toContain('lang="en"');
    expect(
      defineComponent<typeof ctx>((c) => ({ title: "Übersicht", language: c.claims.language }))(ctx)
        .value.body,
    ).toContain('lang="de"');
    expect(result.body).not.toContain(ctx.token);
    expect(result.body).not.toContain("<script");
    expect(result.headers?.["content-security-policy"]).toMatch(/connect-src 'self'$/);
    expect(
      defineComponent<typeof ctx>((c) => ({ title: c.claims.language }))(ctx).value.body,
    ).toContain("<h1>DE</h1>");
    expect(renderComponentDocument(info).body).toContain('lang="en" data-clockify-theme="default"');
  });

  it("rejects broad policies, paths in origins and external script URLs", () => {
    for (const bad of [
      { parentOrigin: "*" },
      { parentOrigin: parentOrigin + "/" },
      { socketPolicy: ["wss://*.example"] },
      { connectPolicy: ["https://api.example/v1"] },
      { stylePath: "https://elsewhere.invalid/app.css" },
      { scriptPath: "//cdn.invalid/app.js" },
    ])
      expect(() => renderComponentDocument({ ...info, ...bad })).toThrow();
    expect(() => buildComponentBootstrap("javascript:alert(1)")).toThrow();
  });
});

function browser(search = "?page=1&auth_token=viewer&tab=open") {
  type Listener = Parameters<ComponentWindow["addEventListener"]>[1];
  const listeners = new Set<Listener>();
  const root: ClockifyDocumentRoot = {
    lang: "FR_CA",
    dataset: { clockifyParentOrigin: parentOrigin, clockifyTheme: "DARK" },
  };
  const parent = { postMessage: vi.fn<(message: string, target: string) => void>() };
  const history = { state: { id: 42 }, replaceState: vi.fn() };
  const window: ComponentWindow = {
    parent,
    location: { href: origin + "/sidebar" + search + "#section" },
    history,
    document: { documentElement: root },
    addEventListener: (_type, handle) => listeners.add(handle),
    removeEventListener: (_type, handle) => listeners.delete(handle),
  };
  function send(title: string, body: unknown, from = parentOrigin, source: unknown = parent) {
    for (const handle of listeners)
      handle({ origin: from, source, data: JSON.stringify({ title, body }) });
  }
  return { window, history, root, parent, listeners, send };
}

describe("component client", () => {
  it("removes only auth_token, initializes presentation, and filters all ten events by origin and source", () => {
    const { window, history, root, send, parent, listeners } = browser();
    const received = vi.fn();
    const events = Object.fromEntries(
      Object.keys(CLOCKIFY_WINDOW_EVENTS).map((name) => [
        name,
        (value: unknown) => received(name, value),
      ]),
    );
    const mounted = mountClockifyComponent({ window, events });
    expect(history.replaceState).toHaveBeenCalledExactlyOnceWith(
      history.state,
      "",
      origin + "/sidebar?page=1&tab=open#section",
    );
    expect(root.lang).toBe("fr-ca");
    expect(root.dataset.clockifyTheme).toBe("dark");
    expect(mounted.dates).toBeInstanceOf(Intl.DateTimeFormat);
    expect(Object.keys(mounted.events)).toHaveLength(10);
    for (const event of Object.values(mounted.events)) {
      const body = event === "URL_CHANGED" ? "/reports" : { id: 1 };
      send(event, body, "https://untrusted.example");
      send(event, body, parentOrigin, {});
      send(event, body);
      expect(received).toHaveBeenLastCalledWith(event, body);
    }
    const changed = vi.fn();
    const unsubscribe = mounted.subscribe("URL_CHANGED", (value) => {
      expectTypeOf(value).toEqualTypeOf<string>();
      changed(value);
    });
    send("URL_CHANGED", 42);
    expect(received).toHaveBeenCalledTimes(10);
    send("URL_CHANGED", "/next");
    unsubscribe();
    send("URL_CHANGED", "/last");
    expect(changed).toHaveBeenCalledExactlyOnceWith("/next");
    mounted.refreshAddonToken();
    mounted.preview();
    mounted.navigate("tracker");
    mounted.showToast("success", "Saved");
    expect(
      parent.postMessage.mock.calls.map(([message, origin]) => {
        expect(origin).toBe(parentOrigin);
        return JSON.parse(message);
      }),
    ).toEqual([
      { action: "refreshAddonToken" },
      { action: "preview" },
      { action: "navigate", payload: { type: "tracker" } },
      { action: "toastrPop", payload: { type: "success", message: "Saved" } },
    ]);
    mounted.dispose();
    expect(listeners.size).toBe(0);
    expect(() => mounted.preview()).toThrow(/disposed/);
  });

  it("honors mount overrides, rejects ambiguous tokens, and requires an exact parent", () => {
    expect(() => mountClockifyComponent()).toThrow(/browser window/);
    const { window, root, history } = browser("");
    const mounted = mountClockifyComponent({
      window,
      root,
      theme: "default",
      language: "de_DE",
      parentOrigin,
    });
    expect(root.lang).toBe("de-de");
    expect(root.dataset.clockifyTheme).toBe("default");
    expect(history.replaceState).not.toHaveBeenCalled();
    mounted.dispose();
    expect(() => mountClockifyComponent({ window, parentOrigin: "*" })).toThrow();
    expect(() => mountClockifyComponent({ window: { ...window, document: undefined } })).toThrow();
    const ambiguous = browser("?auth_token=a&auth_token=b");
    expect(() => mountClockifyComponent({ window: ambiguous.window })).toThrow(/Ambiguous/);
    expect(ambiguous.history.replaceState).toHaveBeenCalledWith(
      ambiguous.history.state,
      "",
      origin + "/sidebar#section",
    );
  });

  it("fetches a view with no request body or scripted origin and clears its token on disposal", async () => {
    const dispatch = vi.fn<typeof fetch>(async () => Response.json({ title: "hello" }));
    const mounted = mountClockifyComponent({ window: browser().window, fetch: dispatch });
    expect(await mounted.callView<{ title: string }>("/views/title")).toEqual({ title: "hello" });
    expect(dispatch).toHaveBeenCalledWith("/views/title", {
      method: "GET",
      mode: "same-origin",
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      headers: { "x-addon-token": "viewer" },
    });
    mounted.dispose();
    await expect(mounted.callView("/views/title")).rejects.toThrow(/token/);
    await expect(callView("//other", "token", dispatch)).rejects.toThrow(/same-origin/);
    dispatch.mockResolvedValueOnce(new Response(null, { status: 200 }));
    expect(await callView("/views/empty", "token", dispatch)).toBeUndefined();
    dispatch.mockResolvedValueOnce(
      new Response("not json", { headers: { "content-type": "application/json" } }),
    );
    await expect(callView("/views/title", "token", dispatch)).rejects.toThrow(
      "View returned invalid JSON.",
    );
  });

  it("applies toJSON once before omitting fields from a view reply", async () => {
    const payload = {
      item: Object.assign(() => 0, { toJSON: (key?: string): number => (key === "item" ? 42 : 0) }),
      plain: () => 1,
      omitted: { toJSON: () => undefined },
      self: {
        n: 1,
        toJSON() {
          return this;
        },
      },
      date: new Date(0),
    };
    const route = { handler: () => payload };
    const result = await callView<typeof route>("/views/data", "viewer", async () =>
      Response.json(route.handler()),
    );
    expectTypeOf(result).toEqualTypeOf<
      { item: number; self: { n: number }; date: string } | undefined
    >();
    expect(result).toStrictEqual({ item: 42, self: { n: 1 }, date: "1970-01-01T00:00:00.000Z" });
  });

  it("keeps credentials in a same-origin POST header and discards them on disposal", async () => {
    const dispatch = vi.fn<typeof fetch>(async () => Response.json({ done: true }));
    const mounted = mountClockifyComponent({ window: browser().window, fetch: dispatch });
    const result = await mounted.callAction<{ done: boolean }>("/actions/save", { name: "sample" });
    expectTypeOf(result).toEqualTypeOf<{ done: boolean } | undefined>();
    expect(result).toEqual({ done: true });
    expect(dispatch).toHaveBeenCalledWith("/actions/save", {
      method: "POST",
      mode: "same-origin",
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      headers: { "content-type": "application/json", "x-addon-token": "viewer" },
      body: '{"name":"sample"}',
    });
    await mounted.callAction("/actions/save", {}, "updated");
    expect(dispatch.mock.lastCall?.[1]?.headers).toHaveProperty("x-addon-token", "updated");
    mounted.dispose();
    await expect(mounted.callAction("/actions/save", {})).rejects.toThrow(/token/);
    for (const bad of [
      "//elsewhere.example",
      "/a/../b",
      "https://other.example",
      "/a?token=x",
      "/a\\b",
    ])
      await expect(callAction(bad, {}, "credential", dispatch)).rejects.toThrow(/same-origin/);
    expect(dispatch).toHaveBeenCalledTimes(2);
    dispatch.mockResolvedValueOnce(new Response(null, { status: 204 }));
    expect(await callAction("/ok", {}, "token", dispatch)).toBeUndefined();
    dispatch.mockResolvedValueOnce(new Response("sensitive details", { status: 403 }));
    await expect(callAction("/save", {}, "token", dispatch)).rejects.toThrow(
      "Action failed (HTTP 403).",
    );
    dispatch.mockResolvedValueOnce(Response.json({ error: "Try again." }, { status: 503 }));
    await expect(callAction("/save", {}, "token", dispatch)).rejects.toThrow(
      "Action failed (HTTP 503). Try again.",
    );
  });
});
