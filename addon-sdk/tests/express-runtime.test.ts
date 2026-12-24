import { afterEach, describe, expect, it } from "vitest";
import express from "express";
import { createRequire } from "node:module";
import type { IncomingMessage, Server } from "node:http";
import type { AddressInfo } from "node:net";
import { ClockifyAddon, ClockifyManifest } from "../src";
import { createExpressAddonHandler } from "../src/adapters";

const require = createRequire(import.meta.url);
const expressVersion = require("express/package.json").version as string;

/** The sender of an incoming call signs these bytes. */
const keepBytes = (req: IncomingMessage & { rawBody?: Buffer }, _res: unknown, bytes: Buffer) => {
  req.rawBody = bytes;
};

describe("Express runtime adapter", () => {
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

  function manifest() {
    return ClockifyManifest.v1_4Builder()
      .key("express-runtime")
      .name("Express Runtime")
      .baseUrl("https://example.com/addon")
      .requireBasicPlan()
      .build();
  }

  function listen(addon: ClockifyAddon, queryParser = "simple"): Promise<number> {
    const app = express();
    app.set("query parser", queryParser);
    app.use(express.json({ limit: "1mb", verify: keepBytes }));
    // A Slack command and many forms are not JSON. The add-on reads their text.
    app.use(express.text({ limit: "1mb", verify: keepBytes, type: () => true }));
    app.use(createExpressAddonHandler(addon));
    app.use(
      (err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
        res.status(599).send(err.message);
      },
    );
    server = app.listen(0);
    return new Promise((resolve) => {
      server!.on("listening", () => resolve((server!.address() as AddressInfo).port));
    });
  }

  it("runs against Express 5 in the SDK compatibility fixture", () => {
    expect(expressVersion.startsWith("5.")).toBe(true);
  });

  it.each(["simple", "extended"])(
    "gives the handler each query pair as sent with the %s query parser",
    async (queryParser) => {
      const addon = new ClockifyAddon(manifest());
      let received: string[][] = [];
      addon.registerHandler("/component", "GET", (request) => {
        received = [...(request.query ?? [])];
        return { status: 204 };
      });
      const port = await listen(addon, queryParser);
      const sent = [
        ["f[status]", "open"],
        ["tag[]", "x"],
        ["tag[]", "y"],
        ...Array.from({ length: 25 }, (_, index) => ["project", `p${index}`]),
      ];
      const response = await fetch(
        `http://127.0.0.1:${port}/component?${new URLSearchParams(sent)}`,
      );
      expect(response.status).toBe(204);
      expect(received).toStrictEqual(sent);
    },
  );

  it("serves the manifest and dispatches JSON POST bodies", async () => {
    const addon = new ClockifyAddon(manifest());
    let received: unknown = null;
    addon.registerHandler("/webhook", "POST", (request) => {
      received = request.body;
      return { status: 202, body: { accepted: true } };
    });

    const port = await listen(addon);

    const manifestResponse = await fetch(`http://127.0.0.1:${port}/manifest`);
    expect(manifestResponse.status).toBe(200);
    expect((await manifestResponse.json()).key).toBe("express-runtime");

    const webhookResponse = await fetch(`http://127.0.0.1:${port}/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ event: "NEW_PROJECT" }),
    });
    expect(webhookResponse.status).toBe(202);
    expect(await webhookResponse.json()).toEqual({ accepted: true });
    expect(received).toEqual({ event: "NEW_PROJECT" });
  });

  it("gives a handler the text of a form and the bytes of each body, as the other adapters do", async () => {
    const addon = new ClockifyAddon(manifest());
    const received: unknown[] = [];
    addon.registerHandler("/feed", "POST", ({ body, rawBody }) => {
      received.push(body, rawBody && new TextDecoder().decode(rawBody));
      return { status: 204 };
    });
    const port = await listen(addon);
    for (const [type, body] of [
      ["application/x-www-form-urlencoded", "command=%2Fclock&text=in"],
      ["text/plain", "in"],
      ["application/json", '{ "a": 1 }'],
    ] as const)
      await fetch(`http://127.0.0.1:${port}/feed`, {
        method: "POST",
        headers: { "content-type": type },
        body,
      });
    expect(received).toEqual([
      "command=%2Fclock&text=in",
      "command=%2Fclock&text=in",
      "in",
      "in",
      { a: 1 },
      '{ "a": 1 }',
    ]);
  });

  it("delegates adapter errors to Express error middleware", async () => {
    const addon = new ClockifyAddon(manifest());
    addon.handle = async () => {
      throw new Error("adapter exploded");
    };
    const port = await listen(addon);

    const response = await fetch(`http://127.0.0.1:${port}/boom`);

    expect(response.status).toBe(599);
    expect(await response.text()).toBe("adapter exploded");
  });
});
