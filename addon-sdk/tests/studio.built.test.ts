import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { launchBrowser } from "../../create-clockify-addon/src/browser.mjs";
import { findChrome, startAddonStudio } from "../../create-clockify-addon/src/index.mjs";
import { generated, ownDatabase, project, readinessTimeoutMs } from "./readiness-projects";

const fakeToken =
  "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJzdHVkaW8tdGVzdC10b2tlbiJ9.c2lnbmF0dXJlLXZhbHVlLWZvci10ZXN0";
const restartMs = 60_000;
const pollMs = 200;
const requestMs = 5_000;
const quietHandler = `import type { WebhookHandler } from "../generated/handlers.js";\n\nconst handler: WebhookHandler<"webhooks.count"> = () => undefined;\nexport default handler;\n`;
const stuckHandler = "await new Promise(() => undefined);\nexport default () => undefined;\n";
const hangingHandler = `import { writeFileSync } from "node:fs";\nimport type { WebhookHandler } from "../generated/handlers.js";\n\nconst handler: WebhookHandler<"webhooks.count"> = async ({ payload }) => {\n  if (payload.description !== "hang") return;\n  writeFileSync("hanging", "");\n  await new Promise(() => undefined);\n};\nexport default handler;\n`;
const postgres = process.env.CLOCKIFY_TEST_POSTGRES_URL;

// Each restart starts a new Studio process that closes the old one's connections. A kept-alive socket
// to the old process could take the next request before this process read the close, and that request
// failed (EPIPE). Every request here uses its own connection instead.
const fetch: typeof globalThis.fetch = (input, init) => {
  const headers = new Headers(init?.headers);
  headers.set("connection", "close");
  return globalThis.fetch(input, { ...init, headers });
};

function statusFor(origin: string, host: string) {
  return new Promise<number | undefined>((done, fail) =>
    request(`${origin}/__studio/state`, { headers: { host } }, (response) => {
      response.resume();
      done(response.statusCode);
    })
      .on("error", fail)
      .end(),
  );
}

describe("add-on studio", () => {
  it(
    "previews pages, sends lifecycle, webhook and job events, shows state and checks, and restarts on each change",
    async () => {
      const { directory, at } = await generated(project);
      const events: { type: string; file?: string; message?: string }[] = [];
      const studio = await startAddonStudio({
        directory,
        port: 0,
        onEvent: (event: { type: string }) => events.push(event),
      });
      onTestFinished(() => studio.close());
      const origin = new URL(studio.url).origin;
      const state = async () =>
        (
          await fetch(`${origin}/__studio/state`, { signal: AbortSignal.timeout(requestMs) })
        ).json();
      const stuck = async () => {
        const restarting = events.filter(({ type }) => type === "restarting").length;
        await writeFile(at("src/handlers/webhooks.count.ts"), stuckHandler);
        await vi.waitFor(
          () =>
            expect(events.filter(({ type }) => type === "restarting")).toHaveLength(restarting + 1),
          { timeout: restartMs, interval: pollMs },
        );
        // The old process can still answer for a moment after the event.
        await vi.waitFor(() => expect(state()).rejects.toThrow(), {
          timeout: restartMs,
          interval: pollMs,
        });
      };
      const act = async (body: object, from = origin) => {
        const response = await fetch(`${origin}/__studio/action`, {
          method: "POST",
          headers: { origin: from, "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        return { status: response.status, body: await response.json() };
      };
      const signed = async (path: string) => {
        const response = await fetch(
          `${origin}/__studio/preview?path=${encodeURIComponent(path)}`,
          { redirect: "manual" },
        );
        expect(response.status).toBe(302);
        return response.headers.get("location")!;
      };
      const settled = (check: (current: Awaited<ReturnType<typeof state>>) => void) =>
        vi.waitFor(async () => check(await state()), { timeout: restartMs, interval: pollMs });

      expect((await fetch(studio.url)).headers.get("content-security-policy")).toContain(
        "frame-ancestors 'none'",
      );
      await settled((current) => expect(current.readiness.status).toBe("done"));
      const first = await state();
      expect(first.failure).toBeUndefined();
      expect(first).toMatchObject({
        session: { role: "owner", plan: "TRIAL", currency: "USD", timeZone: "UTC" },
        capabilities: [{ operation: "workspaces.get", status: "supported", evidence: "observed" }],
        schedules: [{ job: "backfill", every: "hour" }],
        readiness: { ready: true },
        installation: { authToken: "[redacted]" },
      });
      expect(first.pages.map(({ path }: { path: string }) => path)).toEqual([
        "/components/audit",
        "/settings",
      ]);
      expect(first.activity).toEqual([
        expect.objectContaining({ label: "INSTALLED", status: "204" }),
      ]);
      expect(JSON.stringify(first)).not.toMatch(/eyJ[\w-]{10,}\./);

      const audit = await signed("/components/audit");
      const rendered = await fetch(audit);
      expect(rendered.status).toBe(200);
      expect(rendered.headers.get("content-security-policy")).toContain(
        `frame-ancestors ${origin}`,
      );
      const viewer = { "x-addon-token": new URL(audit).searchParams.get("auth_token")! };
      const workspace = `${origin}/api/v1/workspaces/${first.installation.workspaceId}`;
      expect((await fetch(workspace, { headers: viewer })).status).toBe(200);
      expect((await state()).requests.at(-1)).toMatchObject({
        method: "GET",
        status: 200,
        kind: "observed",
      });
      const calls = (await state()).requests.length;
      const forged = await fetch(`${workspace}/time-entries`, {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: JSON.stringify({ start: "2026-01-01T00:00:00Z", description: "forged" }),
      });
      expect(forged.status).toBe(403);
      const crossSite = await fetch(
        `${origin}/__studio/preview?path=${encodeURIComponent("/components/audit")}`,
        { redirect: "manual", headers: { "sec-fetch-site": "cross-site" } },
      );
      expect(crossSite.status).toBe(403);
      expect((await state()).requests).toHaveLength(calls);

      expect(await act({ kind: "session", role: "member", plan: "TRIAL" })).toMatchObject({
        status: 200,
        body: { status: "ready" },
      });
      expect((await fetch(await signed("/settings"))).status).toBe(403);
      expect((await state()).activity.at(-1)).toMatchObject({
        label: "Page /settings",
        status: "403",
      });
      expect((await fetch(await signed("/components/audit"))).status).toBe(200);
      expect(
        await act({
          kind: "session",
          role: "owner",
          plan: "BASIC",
          currency: "EUR",
          timeZone: "Asia/Tokyo",
        }),
      ).toMatchObject({ status: 200, body: { label: "Session: owner on BASIC, EUR, Asia/Tokyo" } });
      expect((await state()).session).toEqual({
        role: "owner",
        plan: "BASIC",
        currency: "EUR",
        timeZone: "Asia/Tokyo",
      });
      expect(
        (await act({ kind: "session", role: "owner", plan: "BASIC", currency: "XXX" })).status,
      ).toBe(400);

      const [example] = first.webhooks;
      // The example is about an entry of the workspace, so a handler that reads the entry finds it.
      expect(first.users.map(({ id }: { id: string }) => id)).toContain(example.payload.userId);
      const delivery = {
        kind: "webhook",
        event: example.event,
        path: example.path,
        payload: example.payload,
      };
      expect(await act(delivery)).toMatchObject({
        body: { label: "NEW_TIME_ENTRY", status: "204" },
      });
      expect(await act({ ...delivery, again: true })).toMatchObject({
        body: { label: "NEW_TIME_ENTRY again", status: "204" },
      });
      expect(await act({ kind: "schedules" })).toMatchObject({ body: { status: "1 checked" } });
      await settled((current) =>
        expect(
          current.activity.map(({ label, status }: Record<string, string>) => `${label} ${status}`),
        ).toContain("Job backfill succeeded"),
      );
      await act({ kind: "schedules" });
      await act({ kind: "schedules", ahead: true });
      const jobs = (await state()).activity.map(
        ({ label, status }: Record<string, string>) => `${label} ${status}`,
      );
      expect(jobs).toContain("Job backfill skipped (not-due)");
      expect(jobs.filter((line: string) => line === "Job backfill started")).toHaveLength(2);

      expect(await act({ kind: "lifecycle", type: "DELETED" })).toMatchObject({
        body: { status: "204" },
      });
      expect((await fetch(await signed("/components/audit"))).status).toBe(403);
      expect((await state()).installation).toBeNull();
      expect(await act({ kind: "lifecycle", type: "INSTALLED" })).toMatchObject({
        body: { status: "204" },
      });
      expect((await state()).installation).toMatchObject({ authToken: "[redacted]" });
      expect(await act({ kind: "status", status: "PAUSED" })).toMatchObject({ status: 400 });
      expect(await act({ kind: "verify" }, "https://example.com")).toMatchObject({ status: 403 });
      expect(await statusFor(origin, "example.com")).toBe(421);

      const { boot } = await state();
      await writeFile(
        at("src/handlers/webhooks.count.ts"),
        `import type { WebhookHandler } from "../generated/handlers.js";\n\nconst handler: WebhookHandler<"webhooks.count"> = () => {\n  console.log("delivered with ${fakeToken}");\n  throw new Error("refused ${fakeToken}");\n};\nexport default handler;\n`,
      );
      await settled((current) => expect(current.boot).not.toBe(boot));
      expect(events).toContainEqual(expect.objectContaining({ type: "restarting" }));
      expect(events).not.toContainEqual(expect.objectContaining({ type: "stopped" }));
      expect(await act(delivery)).toMatchObject({ body: { status: "500" } });
      const logged = await state();
      expect(logged.logs).toContain("delivered with [token]");
      expect(logged.logs).toContainEqual(
        expect.stringMatching(/^\[clockify-addon\] router POST \/webhooks\/new-time-entry: /),
      );
      expect(JSON.stringify(logged)).not.toContain(fakeToken);

      await writeFile(
        at("src/handlers/webhooks.count.ts"),
        `import type { WebhookHandler } from "../generated/handlers.js";\n\nconst handler: WebhookHandler<"webhooks.count"> = () => {\n  setTimeout(() => {\n    throw new Error("crashed with ${fakeToken}");\n  });\n};\nexport default handler;\n`,
      );
      await settled((current) => expect(current.boot).not.toBe(logged.boot));
      const crashing = (await state()).boot;
      await act(delivery);
      await vi.waitFor(
        () => expect(events).toContainEqual(expect.objectContaining({ type: "stopped" })),
        { timeout: restartMs, interval: pollMs },
      );
      const crash = events.find(({ type }) => type === "stopped")!.message!;
      expect(crash).toContain("crashed with [token]");
      expect(crash).not.toContain(fakeToken);
      expect(crash).not.toContain(directory);

      await writeFile(at("src/handlers/webhooks.count.ts"), "export default (;\n");
      await settled((current) => {
        expect(current.boot).not.toBe(crashing);
        expect(current.failure).toContain("webhooks.count.ts");
      });
      expect(events).toContainEqual(expect.objectContaining({ type: "failed" }));
      expect((await fetch(`${origin}/manifest`)).status).toBe(503);

      await stuck();
      await writeFile(at("src/handlers/webhooks.count.ts"), quietHandler);
      await settled((current) => {
        expect(current.failure).toBeUndefined();
        expect(current.session).toEqual({
          role: "owner",
          plan: "TRIAL",
          currency: "USD",
          timeZone: "UTC",
        });
      });

      const recovered = (await state()).boot;
      await writeFile(at(".gitignore"), `${await readFile(at(".gitignore"), "utf8")}studio\n`);
      await settled((current) => expect(current.boot).not.toBe(recovered));
      expect(events).toContainEqual({ type: "restarting", file: ".gitignore" });

      if (findChrome()) {
        const browser = await launchBrowser();
        onTestFinished(() => browser.close());
        const page = await browser.newPage();
        await page.goto(studio.url);
        await page.waitFor("document.querySelectorAll('#pages button').length === 2");
        // Show the second page with the keyboard's focus on its button.
        await page.evaluate(
          "(() => { const button = document.querySelectorAll('#pages button')[1]; button.focus(); button.click(); })()",
        );
        await page.waitFor(
          "document.getElementById('preview').contentWindow.location.pathname === '/settings'",
        );
        expect(
          await page.evaluate(
            "[...document.querySelectorAll('#pages button')].map((button) => [button.getAttribute('aria-pressed'), button === document.activeElement])",
          ),
        ).toEqual([
          ["false", false],
          ["true", true],
        ]);
        await browser.close();
      }

      await stuck();
      await studio.close();
      await expect(fetch(`${origin}/__studio/state`)).rejects.toThrow();
    },
    readinessTimeoutMs,
  );

  it("has status texts that a person can read on a light and on a dark screen", async () => {
    const page = await readFile(
      new URL("../../create-clockify-addon/src/studio.html", import.meta.url),
      "utf8",
    );
    const light = (color: string) => {
      const [r, g, b] = [1, 3, 5]
        .map((at) => parseInt(color.slice(at, at + 2), 16) / 255)
        .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    // Chrome's page color for a dark color scheme is #121212.
    const screens = ["#ffffff", "#121212"].map(light);
    for (const name of [".pass", "#failure", ".warn"]) {
      const value = new RegExp(`${name} \\{\\s*color: ([^;]+);`).exec(page)![1]!;
      const colors = value.match(/#[0-9a-f]{6}/g)!;
      const contrasts = screens.map((screen, index) => {
        const text = light(colors[index] ?? colors[0]!);
        return (Math.max(text, screen) + 0.05) / (Math.min(text, screen) + 0.05);
      });
      expect(Math.min(...contrasts), `${name}: ${value}`).toBeGreaterThan(4.5);
    }
  });

  it(
    "shows why the add-on refused a setting",
    async () => {
      const limit = { id: "limit", name: "Limit", type: "NUMBER", value: 7 };
      const { directory } = await generated({
        specVersion: 2,
        key: "limits",
        name: "Limits",
        runtime: "node",
        store: "sqlite",
        settings: {
          kind: "managed",
          tabs: [{ id: "general", name: "General", settings: [limit] }],
        },
      });
      const studio = await startAddonStudio({ directory, port: 0 });
      onTestFinished(() => studio.close());
      const { origin } = new URL(studio.url);
      const save = async (value: number) => {
        const response = await fetch(`${origin}/__studio/action`, {
          method: "POST",
          headers: { origin, "content-type": "application/json" },
          body: JSON.stringify({ kind: "settings", settings: [{ ...limit, value }] }),
        });
        return response.json();
      };
      expect(await save(8)).toMatchObject({ label: "SETTINGS_UPDATED", status: "204" });
      expect(await save(7.5)).toMatchObject({
        label:
          'SETTINGS_UPDATED Enter a whole number for "Limit". 7.5 is not a whole number. The add-on keeps its earlier settings.',
        status: "400",
      });
    },
    readinessTimeoutMs,
  );

  it.runIf(postgres)(
    "drops its PostgreSQL schemas when it closes while a webhook handler hangs",
    async () => {
      const schemas = await ownDatabase(postgres!);
      const { directory, at } = await generated({ ...project, store: "postgres" });
      await writeFile(at("src/handlers/webhooks.count.ts"), hangingHandler);
      const studio = await startAddonStudio({ directory, port: 0 });
      onTestFinished(() => studio.close());
      const origin = new URL(studio.url).origin;
      const { webhooks } = await (await fetch(`${origin}/__studio/state`)).json();
      const [example] = webhooks;
      void fetch(`${origin}/__studio/action`, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({
          kind: "webhook",
          event: example.event,
          path: example.path,
          payload: { ...example.payload, description: "hang" },
        }),
      }).catch(() => undefined);
      await vi.waitFor(() => expect(existsSync(at("hanging"))).toBe(true), {
        timeout: restartMs,
        interval: pollMs,
      });
      expect(await schemas()).not.toEqual([]);
      await studio.close();
      expect(await schemas()).toEqual([]);
    },
    readinessTimeoutMs,
  );
});
