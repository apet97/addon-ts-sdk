import { describe, it, expect, vi } from "vitest";
import { ClockifyAddon, ClockifyManifest, redactAddonRequest } from "../src";
import { ValidationException, IllegalArgumentException } from "../src/shared/errors";

describe("Router", () => {
  const mockManifest = ClockifyManifest.v1_4Builder()
    .key("my-addon")
    .name("My Addon")
    .baseUrl("https://example.com/addon")
    .requireBasicPlan()
    .build();

  it("handles an empty request path without throwing (fixes a latent Java empty-URI crash)", async () => {
    const addon = new ClockifyAddon(mockManifest);
    const response = await addon.handle({ method: "GET", path: "", headers: {} });
    expect(response.status).toBe(404);
  });

  it("should auto-register GET /manifest", async () => {
    const addon = new ClockifyAddon(mockManifest);
    const response = await addon.handle({
      method: "GET",
      path: "/manifest",
      headers: {},
    });

    expect(response.status).toBe(200);
    expect(response.headers?.["content-type"]).toBe("application/json");
    expect(response.body).toEqual(mockManifest);
  });

  it("routes GET /manifest without the route and identify methods of a subclass", async () => {
    const calls: string[] = [];
    class Subclass extends ClockifyAddon {
      async identify() {
        calls.push("identify");
        return { status: 418 };
      }
      async route() {
        calls.push("route");
        return { status: 418 };
      }
    }
    const response = await new Subclass(mockManifest).handle({
      method: "GET",
      path: "/manifest",
      headers: {},
    });

    expect(response.status).toBe(200);
    expect(response.body).toEqual(mockManifest);
    expect(calls).toEqual([]);
  });

  it("should trim trailing slash from request path during routing", async () => {
    const addon = new ClockifyAddon(mockManifest);
    const response = await addon.handle({
      method: "GET",
      path: "/manifest/",
      headers: {},
    });

    expect(response.status).toBe(200);
    expect(response.body).toEqual(mockManifest);
  });

  it("should not route parameter-like child paths by prefix", async () => {
    const addon = new ClockifyAddon(mockManifest);
    const handler = vi.fn(() => ({ status: 200, body: "matched" }));
    addon.registerHandler("/hooks", "POST", handler);

    const response = await addon.handle({
      method: "POST",
      path: "/hooks/abc-123",
      headers: {},
    });

    expect(response.status).toBe(404);
    expect(response.body).toBe("Not Found");
    expect(handler).not.toHaveBeenCalled();
  });

  it("should reject path registration with ending slash", () => {
    const addon = new ClockifyAddon(mockManifest);
    expect(() => {
      addon.registerHandler("/endpoint/", "GET", () => ({ status: 200 }));
    }).toThrow(ValidationException);
  });

  it("should reject path registration without leading slash", () => {
    const addon = new ClockifyAddon(mockManifest);
    expect(() => {
      addon.registerHandler("endpoint", "GET", () => ({ status: 200 }));
    }).toThrow(ValidationException);
  });

  it.each([
    "//endpoint",
    "/endpoint?mode=compact",
    "/endpoint#section",
    "/endpoint\\child",
    "/endpoint\r\n",
  ])("should reject a route path that cannot be represented by an HTTP pathname: %s", (path) => {
    const addon = new ClockifyAddon(mockManifest);
    expect(() => addon.registerHandler(path, "GET", () => ({ status: 200 }))).toThrow(
      ValidationException,
    );
  });

  it("reports malformed JavaScript inputs as validation errors", () => {
    const addon = new ClockifyAddon(mockManifest);
    expect(() =>
      addon.registerHandler(42 as unknown as string, "GET", () => ({ status: 200 })),
    ).toThrow(ValidationException);
    expect(() => addon.registerHandler("/endpoint", "", () => ({ status: 200 }))).toThrow(
      ValidationException,
    );
    expect(() =>
      addon.registerHandler("/endpoint", null as unknown as string, () => ({ status: 200 })),
    ).toThrow(ValidationException);
  });

  it("should reject duplicate path registration", () => {
    const addon = new ClockifyAddon(mockManifest);
    addon.registerHandler("/test", "GET", () => ({ status: 200 }));
    expect(() => {
      addon.registerHandler("/test", "GET", () => ({ status: 200 }));
    }).toThrow(IllegalArgumentException);
  });

  it("should allow registering same path with different HTTP method", async () => {
    const addon = new ClockifyAddon(mockManifest);
    addon.registerHandler("/test", "GET", () => ({ status: 200, body: "get" }));
    addon.registerHandler("/test", "POST", () => ({ status: 200, body: "post" }));

    const resGet = await addon.handle({ method: "GET", path: "/test", headers: {} });
    const resPost = await addon.handle({ method: "POST", path: "/test", headers: {} });

    expect(resGet.body).toBe("get");
    expect(resPost.body).toBe("post");
  });

  it("reflects a method registered after the allowed-methods cache is already warm", async () => {
    const addon = new ClockifyAddon(mockManifest);
    addon.registerHandler("/test", "GET", () => ({ status: 200, body: "get" }));

    const beforePost = await addon.handle({ method: "POST", path: "/test", headers: {} });
    expect(beforePost.status).toBe(405);
    expect(beforePost.headers?.allow).toBe("GET, HEAD, OPTIONS");

    addon.registerHandler("/test", "POST", () => ({ status: 200, body: "post" }));

    const afterPost = await addon.handle({ method: "POST", path: "/test", headers: {} });
    expect(afterPost.status).toBe(200);
    expect(afterPost.body).toBe("post");

    const options = await addon.handle({ method: "OPTIONS", path: "/test", headers: {} });
    expect(options.headers?.allow).toBe("GET, POST, HEAD, OPTIONS");
  });

  it("should return 405 Method Not Allowed for unregistered route/method", async () => {
    const addon = new ClockifyAddon(mockManifest);
    const response = await addon.handle({
      method: "POST",
      path: "/manifest",
      headers: {},
    });

    expect(response.status).toBe(405);
    expect(response.body).toBe("Method Not Allowed");
    expect(response.headers?.allow).toBe("GET, HEAD, OPTIONS");
  });

  it("supports HEAD and OPTIONS without invoking a GET body twice", async () => {
    const addon = new ClockifyAddon(mockManifest);
    const head = await addon.handle({ method: "HEAD", path: "/manifest", headers: {} });
    expect(head.status).toBe(200);
    expect(head.body).toBeUndefined();
    expect(head.headers?.["content-type"]).toBe("application/json");

    const options = await addon.handle({ method: "OPTIONS", path: "/manifest", headers: {} });
    expect(options.status).toBe(204);
    expect(options.headers?.allow).toBe("GET, HEAD, OPTIONS");
  });

  it("should return 500 on handler exceptions without logging by default", async () => {
    const addon = new ClockifyAddon(mockManifest);
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    addon.registerHandler("/fail", "GET", () => {
      throw new Error("Simulated failure");
    });

    try {
      const response = await addon.handle({
        method: "GET",
        path: "/fail",
        headers: {},
      });

      expect(response.status).toBe(500);
      expect(response.body).toBe("Internal Server Error");
      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });

  it("reports handled router errors when an error reporter is configured", async () => {
    const onError = vi.fn();
    const addon = new ClockifyAddon(mockManifest, undefined, { onError });
    addon.registerHandler("/fail", "GET", () => {
      throw new Error("Reported failure");
    });

    const request = { method: "GET", path: "/fail", headers: {} };
    const response = await addon.handle(request);

    expect(response.status).toBe(500);
    expect(onError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({
        source: "router",
        request,
      }),
    );
  });

  it("redacts credentials from the request before an error reporter sees it", async () => {
    const onError = vi.fn();
    const addon = new ClockifyAddon(mockManifest, undefined, { onError });
    addon.registerHandler("/fail", "POST", () => {
      throw new Error("Reported failure");
    });

    const query = new URLSearchParams({ auth_token: "secret-token" });
    const request = {
      method: "POST",
      path: "/fail",
      headers: {
        "clockify-signature": "jwt.jwt.jwt",
        "x-addon-token": "installation-secret",
        "content-type": "application/json",
      },
      query,
      body: { authToken: "body-secret", webhooks: [{ path: "/x", authToken: "hook-secret" }] },
      rawBody: new TextEncoder().encode(
        JSON.stringify({
          authToken: "raw-body-secret",
          webhooks: [{ path: "/x", authToken: "raw-hook-secret" }],
        }),
      ),
    };

    await addon.handle(request);

    expect(onError).toHaveBeenCalledOnce();
    const [, context] = onError.mock.calls[0]!;
    expect(context.request.headers["clockify-signature"]).toBe("__redacted__");
    expect(context.request.headers["x-addon-token"]).toBe("__redacted__");
    expect(context.request.headers["content-type"]).toBe("application/json");
    expect(context.request.query.get("auth_token")).toBe("__redacted__");
    expect(context.request.body).toEqual({
      authToken: "__redacted__",
      webhooks: [{ path: "/x", authToken: "__redacted__" }],
    });
    expect(context.request.rawBody).toBeUndefined();
    expect("rawBody" in context.request).toBe(false);
    expect(request.headers["clockify-signature"]).toBe("jwt.jwt.jwt");
    expect(query.get("auth_token")).toBe("secret-token");
    expect(new TextDecoder().decode(request.rawBody)).toContain("raw-body-secret");
  });

  it("preserves JSON array bodies and hides unstructured bodies while redacting a request", () => {
    const body = [{ id: "one", authToken: "secret" }, { id: "two" }];

    expect(redactAddonRequest({ method: "POST", path: "/items", headers: {}, body }).body).toEqual([
      { id: "one", authToken: "__redacted__" },
      { id: "two" },
    ]);
    expect(
      redactAddonRequest({
        method: "POST",
        path: "/items",
        headers: {},
        body: "malformed authToken=secret",
      }).body,
    ).toBe("__redacted__");
    expect(
      redactAddonRequest({
        method: "POST",
        path: "/items",
        headers: {},
        body: new TextEncoder().encode("secret"),
      }).body,
    ).toBe("__redacted__");
  });

  it("redacts nested authToken fields in arbitrary JSON objects", () => {
    const body = { payload: { installation: { authToken: "nested-secret" } } };

    expect(redactAddonRequest({ method: "POST", path: "/items", headers: {}, body }).body).toEqual({
      payload: { installation: { authToken: "__redacted__" } },
    });
  });

  it("should execute middleware chain in order", async () => {
    const addon = new ClockifyAddon(mockManifest);
    const order: number[] = [];

    addon.use(async (req, next) => {
      order.push(1);
      const res = await next(req);
      order.push(3);
      return res;
    });

    addon.use(async (req, next) => {
      order.push(2);
      return await next(req);
    });

    addon.registerHandler("/mid", "GET", () => {
      order.push(4);
      return { status: 200 };
    });

    await addon.handle({ method: "GET", path: "/mid", headers: {} });
    expect(order).toEqual([1, 2, 4, 3]);
  });

  it("should handle middleware that throws", async () => {
    const addon = new ClockifyAddon(mockManifest);
    addon.use(async () => {
      throw new Error("Middleware error");
    });

    addon.registerHandler("/mid-throw", "GET", () => {
      return { status: 200 };
    });

    const res = await addon.handle({ method: "GET", path: "/mid-throw", headers: {} });
    expect(res.status).toBe(500);
    expect(res.body).toBe("Internal Server Error");
  });

  it("should support middleware that swallows request and returns custom response", async () => {
    const addon = new ClockifyAddon(mockManifest);
    addon.use(async () => {
      return { status: 403, body: "Forbidden by middleware" };
    });

    addon.registerHandler("/mid-swallow", "GET", () => {
      return { status: 200, body: "ok" };
    });

    const res = await addon.handle({ method: "GET", path: "/mid-swallow", headers: {} });
    expect(res.status).toBe(403);
    expect(res.body).toBe("Forbidden by middleware");
  });

  it("should reject middleware that calls next multiple times after one handler execution", async () => {
    const addon = new ClockifyAddon(mockManifest);
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let count = 0;
    addon.use(async (req, next) => {
      await next(req);
      const res2 = await next(req);
      return res2;
    });

    addon.registerHandler("/mid-double", "GET", () => {
      count++;
      return { status: 200, body: `run-${count}` };
    });

    try {
      const res = await addon.handle({ method: "GET", path: "/mid-double", headers: {} });
      expect(count).toBe(1);
      expect(res.status).toBe(500);
      expect(res.body).toBe("Internal Server Error");
      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });
});

describe("route registration and reporting boundaries", () => {
  const build = () => new ClockifyAddon({ schemaVersion: "1.4" as const });
  it.each(["get ", "\tPOST", "A:B", "MÉTHOD", "GET\n"])("rejects invalid method %j", (method) => {
    expect(() => build().registerHandler("/path", method, () => ({}))).toThrow(ValidationException);
  });
  it.each(["/a/../b", "/.", "/b/..", "/a/%2E./b", "/a\u0000b", "/a\tb"])(
    "rejects noncanonical paths %j",
    (path) => {
      expect(() => build().registerHandler(path, "GET", () => ({}))).toThrow(ValidationException);
    },
  );
  it("prefers explicit HEAD and drops bodies on success, miss, method rejection and failure", async () => {
    const app = build();
    const head = (path: string) => app.handle({ method: "head", path, headers: {} });
    app.registerHandler("/manifest", "head", () => ({ status: 202, body: "explicit" }));
    app.registerHandler("/post", "POST", () => ({}));
    app.registerHandler("/fail", "HEAD", () => {
      throw new Error();
    });
    for (const [path, status] of [
      ["/manifest", 202],
      ["/missing", 404],
      ["/post", 405],
      ["/fail", 500],
    ] as const) {
      const result = await head(path);
      expect(result.status).toBe(status);
      expect(result.body).toBeUndefined();
    }
    for (let i = 0; i < 100; i++) await head("/unknown-" + i);
    expect(
      (app as unknown as { allowedMethodsByPath: Map<string, unknown> }).allowedMethodsByPath.size,
    ).toBe(3);
  });
  it("projects bounded data without evaluating accessors or retaining credentials", () => {
    const getter = vi.fn(() => "sensitive");
    const body = Object.create(null);
    Object.defineProperty(body, "__proto__", { value: { visible: true }, enumerable: true });
    Object.defineProperty(body, "getter", { get: getter, enumerable: true });
    body.self = body;
    body.url = "https://example.test?a=sensitive";
    body.deep = Array.from({ length: 50 }).reduce((next) => ({ next }), {});
    body.wide = Array(500).fill("item");
    const headers = Object.fromEntries(
      [
        "Cookie",
        "Set-Cookie",
        "Proxy-Authorization",
        "X-Custom-Sig",
        "X-Private-Key",
        "X-Secret",
        "X-AUTH",
        "X-Bearer-Token",
      ].map((key) => [key, "sensitive"]),
    );
    const projection = redactAddonRequest({
      method: "POST",
      path: "/path?q=sensitive",
      headers,
      body,
      query: new URLSearchParams("q=sensitive"),
    });
    expect(Object.getPrototypeOf(projection.headers)).toBe(null);
    expect(Object.getPrototypeOf(projection.body)).toBe(null);
    expect(Object.values(projection.headers)).toEqual(Array(8).fill("__redacted__"));
    expect(projection.query?.get("q")).toBe("__redacted__");
    expect(JSON.stringify(projection)).not.toContain("sensitive");
    expect(projection.body).toMatchObject({ self: "__redacted__", getter: "__redacted__" });
    expect(body.wide.length).toBe(500);
    expect((projection.body as typeof body).wide.length).toBeLessThan(256);
    expect(getter).not.toHaveBeenCalled();
  });
  it("skips the projection entirely without a reporter", async () => {
    const app = build();
    app.registerHandler("/fail", "GET", () => {
      throw new Error();
    });
    const observe = vi.fn();
    const req = new Proxy(
      { method: "GET", path: "/fail", headers: {} },
      {
        getOwnPropertyDescriptor(target, key) {
          observe();
          return Reflect.getOwnPropertyDescriptor(target, key);
        },
      },
    );
    expect((await app.handle(req)).status).toBe(500);
    expect(observe).not.toHaveBeenCalled();
  });
});
