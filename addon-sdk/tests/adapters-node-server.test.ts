import { describe, it, expect, afterEach, vi } from "vitest";
import type { Server } from "node:http";
import { connect, Socket, type AddressInfo } from "node:net";
import {
  createClockifyRequestIdMiddleware,
  ClockifyAddon,
  ClockifyManifest,
  generated,
} from "../src";
import { createNodeHttpAddonServer } from "../src/adapters";

describe("Node HTTP server boot (integration)", () => {
  let server: Server | undefined;

  afterEach(async () => {
    const activeServer = server;
    server = undefined;
    if (activeServer) {
      await new Promise<void>((resolve, reject) => {
        activeServer.close((error) => (error ? reject(error) : resolve()));
      });
    }
  });

  const base = () =>
    ClockifyManifest.v1_4Builder()
      .key("k")
      .name("n")
      .baseUrl("https://example.com/addon")
      .requireBasicPlan()
      .build();

  function listen(
    addon: ClockifyAddon,
    options?: Parameters<typeof createNodeHttpAddonServer>[1],
  ): Promise<number> {
    server = createNodeHttpAddonServer(addon, options);
    return new Promise((resolve) => {
      server!.listen(0, "127.0.0.1", () => resolve((server!.address() as AddressInfo).port));
    });
  }

  function sendRawHttp(port: number, request: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const socket = connect({ host: "127.0.0.1", port }, () => socket.end(request));
      let response = "";
      socket.setEncoding("utf8");
      socket.on("data", (chunk) => {
        response += chunk;
      });
      socket.once("end", () => resolve(response));
      socket.once("error", reject);
    });
  }

  it("serves GET /manifest over the wire as JSON", async () => {
    const addon = new ClockifyAddon(base());
    const port = await listen(addon);
    const res = await fetch(`http://127.0.0.1:${port}/manifest`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/json");
    const body = await res.json();
    expect(body.key).toBe("k");
  });

  it("returns 404 for an unknown route over the wire", async () => {
    const addon = new ClockifyAddon(base());
    const port = await listen(addon);
    const res = await fetch(`http://127.0.0.1:${port}/nope`);
    expect(res.status).toBe(404);
  });

  it.each([false, true])(
    "keeps the Node request ID on router and adapter errors with trustIncoming=%s",
    async (trustIncoming) => {
      const addon = new ClockifyAddon(base());
      const seen = vi.fn();
      addon.use(createClockifyRequestIdMiddleware({ trustIncoming }));
      addon.registerHandler("/fail", "GET", ({ headers }) => {
        seen(headers["request-id"]);
        throw Error("handler");
      });
      addon.registerHandler("/encoding", "GET", ({ headers }) => {
        seen(headers["request-id"]);
        return { body: new Map() };
      });
      const port = await listen(addon, { maxBodyBytes: 4 });
      for (const [method, path, status, body] of [
        ["GET", "/missing", 404],
        ["OPTIONS", "/manifest", 204],
        ["POST", "/manifest", 405],
        ["GET", "/fail", 500],
        ["GET", "/encoding", 500],
        ["POST", "/manifest", 413, "12345"],
      ] as const) {
        seen.mockClear();
        const response = await fetch(`http://127.0.0.1:${port}${path}`, {
          method,
          body,
          headers: { "Request-Id": "trace" },
        });
        expect(response.status).toBe(status);
        const id = response.headers.get("request-id");
        if (trustIncoming) expect(id).toBe("trace");
        else expect(id).toMatch(/^[a-f0-9-]{36}$/);
        if (status === 500) expect(seen).toHaveBeenCalledExactlyOnceWith(id);
        else expect(seen).not.toHaveBeenCalled();
        await response.text();
      }
      const raw = await sendRawHttp(
        port,
        "GET //invalid HTTP/1.1\r\nHost: localhost\r\nRequest-Id: trace\r\nRequest-Id: other\r\nConnection: close\r\n\r\n",
      );
      expect(raw).toMatch(/^HTTP\/1\.1 400 /);
      expect(raw).toMatch(/Request-Id: [a-f0-9-]{36}\r\n/i);
    },
  );

  it("rejects a double-slash request target with 400 instead of treating it as a literal path", async () => {
    const addon = new ClockifyAddon(base());
    const handler = vi.fn(() => ({ status: 204 }));
    addon.registerHandler("/component", "GET", handler);
    const port = await listen(addon);

    const response = await sendRawHttp(
      port,
      [
        "GET //other.example/component HTTP/1.1",
        "Host: localhost",
        "Connection: close",
        "",
        "",
      ].join("\r\n"),
    );

    expect(response).toMatch(/^HTTP\/1\.1 400 /);
    expect(handler).not.toHaveBeenCalled();
  });

  it("dispatches a POST webhook handler over the wire", async () => {
    const addon = new ClockifyAddon(base());
    const webhook = generated.v1_4
      .ClockifyWebhookBuilder()
      .event("NEW_PROJECT")
      .path("/hooks/np")
      .build();
    let received: unknown = null;
    addon.registerWebhook(webhook, (req) => {
      received = req.body;
      return { status: 204 };
    });
    const port = await listen(addon);
    const res = await fetch(`http://127.0.0.1:${port}/hooks/np`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ok: true }),
    });
    expect(res.status).toBe(204);
    expect(received).toEqual({ ok: true });
  });

  it("returns 413 for oversized request bodies before dispatching", async () => {
    const addon = new ClockifyAddon(base());
    let dispatched = false;
    addon.registerHandler("/hooks/np", "POST", () => {
      dispatched = true;
      return { status: 204 };
    });

    const port = await listen(addon, { maxBodyBytes: 4 });
    const res = await fetch(`http://127.0.0.1:${port}/hooks/np`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ok: true }),
    });

    expect(res.status).toBe(413);
    expect(res.headers.get("connection")).toBe("close");
    expect(await res.text()).toBe("Payload Too Large");
    expect(dispatched).toBe(false);
  });

  /** Send a whole upload, then read: a browser does it in this order. */
  function upload(port: number, headers: string[], body: Buffer): Promise<string> {
    return new Promise((resolve, reject) => {
      const answer: Buffer[] = [];
      const socket = new Socket().pause().on("error", reject);
      socket.on("close", () => resolve(Buffer.concat(answer).toString()));
      socket.connect(port, "127.0.0.1");
      socket.write(["POST /hooks/np HTTP/1.1", "Host: localhost", ...headers, "", ""].join("\r\n"));
      socket.write(body, () => socket.on("data", (part) => answer.push(part)).resume());
    });
  }

  it.each([
    ["declares its length", (body: Buffer) => [`Content-Length: ${body.length}`], ""],
    ["is sent in chunks", () => ["Transfer-Encoding: chunked"], "chunked"],
  ])(
    "answers 413 to a client that %s and sends everything before it reads",
    async (_, headers, how) => {
      const text = Buffer.alloc(8 * 1024 * 1024, "x");
      const body = how
        ? Buffer.concat([
            Buffer.from(`${text.length.toString(16)}\r\n`),
            text,
            Buffer.from("\r\n0\r\n\r\n"),
          ])
        : text;
      const port = await listen(new ClockifyAddon(base()), { maxBodyBytes: 4 });
      const answer = await upload(port, headers(body), body);
      expect(answer).toMatch(/^HTTP\/1\.1 413 /);
      expect(answer.endsWith("\r\n\r\nPayload Too Large")).toBe(true);
    },
  );

  it("returns 400 without reporting malformed parser-accepted content lengths", async () => {
    const onError = vi.fn();
    const handle = vi.fn(() => ({ status: 204 }));
    const addon = { handle } as unknown as ClockifyAddon;
    const port = await listen(addon, { onError });

    const response = await sendRawHttp(
      port,
      [
        "POST /manifest HTTP/1.1",
        "Host: localhost",
        "Content-Length: 007",
        "Connection: close",
        "",
        "1234567",
      ].join("\r\n"),
    );

    expect(response).toMatch(/^HTTP\/1\.1 400 /);
    expect(response).toContain("Bad Request");
    expect(handle).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it("throws configuration errors before creating a server with an invalid body limit", () => {
    const addon = new ClockifyAddon(base());

    expect(() => createNodeHttpAddonServer(addon, { maxBodyBytes: 0 })).toThrow(/positive integer/);
  });

  it("reports Node HTTP adapter errors when dispatch throws outside the router", async () => {
    const error = new Error("server exploded");
    const onError = vi.fn();
    const addon = {
      handle: vi.fn().mockRejectedValue(error),
    } as unknown as ClockifyAddon;

    const port = await listen(addon, { onError });
    const res = await fetch(`http://127.0.0.1:${port}/manifest`);

    expect(res.status).toBe(500);
    expect(await res.text()).toBe("Internal Server Error");
    expect(onError).toHaveBeenCalledWith(
      error,
      expect.objectContaining({
        source: "node-http-adapter",
      }),
    );
  });
});
