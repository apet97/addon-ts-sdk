import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { decodeWebhookPayload } from "@apet97/clockify115-sdk/webhook-codecs";
import {
  findChrome,
  HOST_TRIGGERS,
  openHostSession,
  runLocalHost,
  startLocalHost,
} from "create-clockify-addon";
import { CLOCKIFY_WEBHOOK_EVENT_NAMES } from "@apet97/clockify115-sdk/webhook-events";
import { action, component, defineAddon, text, webhook, type OutsideService } from "../src/define";
import { createSqliteDatabase } from "../src/stores/sqlite";
import { form, html, list, pageScript, pageStyle, parseForm } from "../src/ui/blocks";
import { refusalLog } from "../src/testing/refusals";
import { defineComponent } from "../src/ui/component";

const scriptPath = "/assets/page.js";
const stylePath = "/assets/page.css";
const note = text({ id: "note", name: "Note", value: "", required: true });
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const notes = defineAddon({
  key: "host-notes",
  name: "Host notes",
  store: "sqlite",
  assets: {
    [scriptPath]: { type: "module", body: pageScript() },
    [stylePath]: { type: "style", body: pageStyle },
  },
  components: {
    notes: component.sidebar({
      uses: ["workspaces.get"],
      async handler(ctx) {
        const workspace = await ctx.clockify.workspaces.get();
        const currency = workspace.currencies?.find((item) => item.isDefault)?.code ?? "none";
        const claims = ctx.claims as unknown as Record<string, unknown>;
        const saved = await ctx.storage.list<string>("notes");
        return defineComponent({
          title: "Notes",
          scriptPath,
          stylePath,
          body: [
            html`<p id="context">
              ${String(claims.workspaceRole)} · ${currency} · ${String(claims.timezone)}
            </p>`,
            list({
              label: "Notes",
              items: saved.items,
              empty: "No notes yet.",
              key: (row) => row.key,
              value: (row) => row.value,
            }),
            form({
              id: "add",
              action: "/actions/save",
              fields: [note],
              submit: "Save",
              values: {},
            }),
          ],
        })(ctx);
      },
    }),
  },
  actions: {
    save: action({
      parseBody: (input: unknown) => parseForm([note], input),
      async handler(ctx) {
        await ctx.storage.put("notes", crypto.randomUUID(), ctx.body.note);
        return { message: `Saved ${ctx.body.note}.` };
      },
    }),
  },
});

async function started(options: Partial<Parameters<typeof startLocalHost>[0]> = {}) {
  const db = createSqliteDatabase(":memory:");
  const host = await startLocalHost({ addon: notes, db, ...options });
  onTestFinished(async () => {
    await host.close();
    db.close();
  });
  return host;
}

describe("local Clockify host", { timeout: 300_000 }, () => {
  it("installs, uses, screenshots and uninstalls an add-on with no network access", async (test) => {
    const host = await started({
      role: "admin",
      plan: "PRO",
      currency: "EUR",
      timeZone: "Europe/Belgrade",
    });
    expect(await host.install()).toEqual({ status: 204 });
    const page = await host.page("/components/notes");
    expect(page.status).toBe(200);
    expect(page.html).toMatch(/ADMIN · EUR · Europe\/Belgrade/);
    expect(page.html).toContain("No notes yet.");
    expect(await host.call("/actions/save", { body: { note: "From the API" } })).toEqual({
      status: 200,
      body: { message: "Saved From the API." },
    });
    await expect(fetch("https://example.com/")).rejects.toThrow(/blocks network access/);
    expect(host.blocked).toEqual(["https://example.com"]);

    const chrome = findChrome();
    if (chrome) {
      const directory = await mkdtemp(join(tmpdir(), "host-shot-"));
      onTestFinished(() => rm(directory, { recursive: true, force: true }));
      const file = join(directory, "notes.png");
      const shot = await host.screenshot("/components/notes", {
        file,
        width: 480,
        height: 640,
        waitFor: "document.querySelector('form')",
        async act(page) {
          await page.fill("[name=note]", "From the browser");
          await page.click("button[type=submit]");
          await page.waitFor("document.body.innerText.includes('Saved From the browser.')");
          return page.text();
        },
      });
      expect(shot.png.subarray(0, 8)).toEqual(png);
      expect((await readFile(file)).subarray(0, 8)).toEqual(png);
      expect(shot.acted).toContain("Saved From the browser.");
      expect(shot.text).toContain("From the API");
      // The page handler drew the page again after the action, so the new note is in the list.
      expect(shot.acted).toMatch(/From the browser\n[^]*Note/);
      expect(shot.outside).toEqual([]);
      expect(shot.requests.some(({ url }) => url.endsWith("/actions/save"))).toBe(true);
      const listed = await host.page("/components/notes");
      expect(listed.html).toContain("From the browser");
    }

    const state = await host.state();
    expect(state).toMatchObject({
      role: "admin",
      plan: "PRO",
      currency: "EUR",
      timeZone: "Europe/Belgrade",
      installation: "ACTIVE",
    });
    expect(state.requests.every(({ status }) => status === 200)).toBe(true);
    expect(JSON.stringify(state)).not.toContain(host.emulator.authToken);
    expect(JSON.stringify(host.events)).not.toMatch(/eyJ[\w-]{10,}\./);

    const removed = await host.uninstall();
    expect(removed).toEqual({ status: 204, residual: {} });
    expect((await host.state()).installation).toBe("not installed");
    expect(host.blocked).toEqual(["https://example.com"]);
    if (!chrome) test.skip("Chrome or Chromium is not installed; set CHROME_PATH.");
  });

  it("switches role, plan, currency and time zone in a fresh workspace", async () => {
    const host = await started({ role: "owner", plan: "TRIAL" });
    await host.install();
    expect((await host.page("/components/notes")).html).toMatch(/OWNER · USD · UTC/);
    await host.switch({ role: "member", plan: "PRO", currency: "GBP", timeZone: "Asia/Tokyo" });
    expect((await host.state()).installation).toBe("not installed");
    await host.install();
    expect((await host.page("/components/notes")).html).toMatch(/REGULAR_USER · GBP · Asia\/Tokyo/);
    // The plan switch uses the SDK's plan matrix: the Feature flags follow the plan.
    expect((await host.state()).features).toContain("DISABLE_MANUAL_MODE");
    await host.switch({ plan: "BASIC" });
    const basic = (await host.state()).features;
    expect(basic).toContain("REQUIRED_FIELDS");
    expect(basic).not.toContain("APPROVAL");
    expect(basic).not.toContain("DISABLE_MANUAL_MODE");
    await expect(host.switch({ role: "guest" as never })).rejects.toThrow(/Choose a role/);
    await expect(host.switch({ timeZone: "Mars/Olympus" })).rejects.toThrow(/IANA/);
  });

  it("answers more requests than one second of Clockify allows, because its clock stands still", async () => {
    const host = await started({ plan: "PRO" });
    await host.install();
    const answers = new Set<number>();
    for (let opened = 0; opened < 60; opened++)
      answers.add((await host.page("/components/notes")).status);
    expect([...answers]).toEqual([200]);
  });

  it("opens a page while it signs the URL of another call", async () => {
    const host = await started();
    await host.install();
    const path = "/components/notes";
    const [url, page] = await Promise.all([host.url(path), host.page(path)]);
    expect(new URL(url).pathname).toBe(path);
    expect(page).toMatchObject({ status: 200, html: expect.stringContaining("<") });
  });

  it("knows the installation that follows an uninstall", async () => {
    const host = await started();
    await host.install();
    const first = host.identity.addonId;
    await host.uninstall();
    await host.install();
    expect((await host.state()).installation).toBe("ACTIVE");
    expect(host.identity.addonId).not.toBe(first);
  });

  it("serves an add-on page at a path of a Clockify service to a browser, with the calls of that page", async () => {
    const host = await started({
      addon: defineAddon({
        key: "host-paths",
        name: "Host paths",
        store: "sqlite",
        components: {
          pto: component.sidebar({
            path: "/pto",
            uses: ["workspaces.get"],
            handler: () => new Response("<p>Days off</p>"),
            actions: {
              save: action({ path: "/pto/save/:id", handler: ({ request }) => request.params }),
            },
          }),
        },
      }),
    });
    await host.install();
    const url = await host.url("/pto");
    const page = await fetch(url);
    expect([page.status, await page.text()]).toEqual([200, "<p>Days off</p>"]);
    const headers = {
      "x-addon-token": new URL(url).searchParams.get("auth_token")!,
      "content-type": "application/json",
      origin: host.origin,
    };
    const saved = await fetch(`${host.origin}/pto/save/7`, { method: "POST", headers, body: "{}" });
    expect([saved.status, await saved.json()]).toEqual([200, { id: "7" }]);
    // Clockify's own paths still go to the emulator, and only with a token.
    const workspace = `${host.origin}/api/v1/workspaces/${host.identity.workspaceId}`;
    expect((await fetch(workspace)).status).toBe(403);
    expect((await fetch(workspace, { headers })).status).toBe(200);
  });

  it("gives the network back and closes its server when the add-on does not compile", async () => {
    const original = globalThis.fetch;
    const servers = () =>
      process.getActiveResourcesInfo().filter((name) => name === "TCPServerWrap").length;
    const before = servers();
    const page = { handler: () => new Response("") };
    const addon = defineAddon({
      key: "host-two",
      name: "Host two",
      store: "memory",
      components: { one: component.sidebar(page), two: component.sidebar(page) },
    });
    await expect(startLocalHost({ addon })).rejects.toThrow(/At most one sidebar/);
    expect(globalThis.fetch).toBe(original);
    await expect.poll(servers).toBe(before);
  });

  it("starts one Chrome for screenshots that begin together, and tries again after a failed start", async () => {
    const directory = await mkdtemp(join(tmpdir(), "host-chrome-"));
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
    const chrome = join(directory, "chrome");
    await writeFile(chrome, `#!/bin/sh\necho started >> '${directory}/starts'\nexit 1\n`, {
      mode: 0o755,
    });
    const starts = async () =>
      (await readFile(join(directory, "starts"), "utf8")).trim().split("\n").length;
    const host = await started({ chrome });
    await host.install();
    const shot = () => host.screenshot("/components/notes");
    const together = await Promise.allSettled([shot(), shot()]);
    expect(together.map(({ status }) => status)).toEqual(["rejected", "rejected"]);
    expect(await starts()).toBe(1);
    await expect(shot()).rejects.toThrow("Chrome did not start.");
    expect(await starts()).toBe(2);
  });

  it("accepts --offline with --host on the command line", () => {
    const run = spawnSync(
      process.execPath,
      [
        join(import.meta.dirname, "../../create-clockify-addon/bin/create-clockify-addon.mjs"),
        join(import.meta.dirname, "../../examples/budget-alerts"),
        "--host",
        "--offline",
        "--plan",
        "GOLD",
      ],
      { encoding: "utf8", timeout: 300_000 },
    );
    expect(run.stderr).not.toMatch(/Use --host with/);
    // The plan is checked in the sandboxed child, so off macOS the offline refusal comes first.
    expect(run.stderr).toMatch(
      process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec")
        ? /Choose a plan/
        : /needs macOS sandbox-exec/,
    );
  });

  it("leaves no Chrome pipe open after close, so a host process can exit", async (test) => {
    if (!findChrome()) return test.skip("Chrome or Chromium is not installed; set CHROME_PATH.");
    const pipes = () =>
      process.getActiveResourcesInfo().filter((name) => name === "PipeWrap").length;
    const before = pipes();
    // Chrome's helpers inherit its stderr and sometimes outlive it, so repeat to catch a leaked pipe.
    for (let run = 0; run < 3; run++) {
      const db = createSqliteDatabase(":memory:");
      const host = await startLocalHost({ addon: notes, db });
      await host.install();
      await host.screenshot("/components/notes");
      await host.close();
      db.close();
    }
    expect(pipes()).toBe(before);
  });

  it(
    "drives a webhook-only add-on from twin changes and reports a failing handler",
    { timeout: 300_000 },
    async () => {
      const seen: string[] = [];
      let fail = false;
      const hooks = defineAddon({
        key: "host-hooks",
        name: "Host hooks",
        store: "sqlite",
        webhooks: {
          entries: webhook({
            events: ["NEW_TIME_ENTRY", "TIME_ENTRY_DELETED", "TIME_ENTRY_RESTORED"],
            handler(ctx) {
              if (fail) throw new Error("handler broke");
              seen.push(`${ctx.payload.event}:${String((ctx.payload as { id?: string }).id)}`);
              return "ok";
            },
          }),
        },
      });
      const host = await started({ addon: hooks });
      await host.install();
      const created = await host.trigger("NEW_TIME_ENTRY");
      expect(created).toMatchObject({
        event: "NEW_TIME_ENTRY",
        status: "delivered",
        deliveries: [{ event: "NEW_TIME_ENTRY", status: 200 }],
      });
      const deleted = await host.trigger("TIME_ENTRY_DELETED");
      expect(deleted.status).toBe("delivered");
      expect(deleted.deliveries.map(({ event }) => event)).toEqual([
        "NEW_TIME_ENTRY",
        "TIME_ENTRY_DELETED",
      ]);
      expect(seen).toHaveLength(3);
      expect(seen[2]).toMatch(/^TIME_ENTRY_DELETED:/);
      const restored = await host.trigger("TIME_ENTRY_RESTORED");
      expect(restored.status).toBe("delivered");
      expect(restored.deliveries.map(({ event }) => event)).toEqual([
        "NEW_TIME_ENTRY",
        "TIME_ENTRY_DELETED",
        "TIME_ENTRY_RESTORED",
        "NEW_TIME_ENTRY",
      ]);
      // Clockify reports an undone deletion with two events, and both name the entry by its old ID.
      const id = seen.at(-1)!.split(":")[1];
      expect(seen.slice(-3)).toEqual([
        `TIME_ENTRY_DELETED:${id}`,
        `TIME_ENTRY_RESTORED:${id}`,
        `NEW_TIME_ENTRY:${id}`,
      ]);
      await expect(host.trigger("NEW_TAG")).rejects.toThrow(/declares no NEW_TAG/);
      fail = true;
      const broken = await host.trigger("NEW_TIME_ENTRY");
      expect(broken.status).toBe("failed");
      expect(broken.deliveries[0]!.status).toBeGreaterThanOrEqual(500);
    },
  );

  it(
    "waits for the job that an event started, so that its error names this event and not the next one",
    { timeout: 300_000 },
    async () => {
      const addon = defineAddon({
        key: "host-jobs",
        name: "Host jobs",
        store: "sqlite",
        jobs: {
          count: {
            concurrency: "parallel",
            async run() {
              await new Promise((done) => setTimeout(done, 200));
              throw new Error("the count broke");
            },
          },
        },
        webhooks: {
          entries: webhook({
            events: ["NEW_TIME_ENTRY"],
            async handler(ctx) {
              await ctx.jobs.start("count");
            },
          }),
          tags: webhook({ events: ["NEW_TAG"], handler: () => "ok" }),
        },
      });
      const host = await started({ addon });
      await host.install();
      const first = await host.trigger("NEW_TIME_ENTRY");
      expect(first).toMatchObject({ status: "failed", deliveries: [{ status: 204 }] });
      expect(host.errors.map(({ message }) => message).join()).toContain("the count broke");
      const before = host.errors.length;
      expect(await host.trigger("NEW_TAG")).toMatchObject({ status: "delivered" });
      expect(host.errors).toHaveLength(before);
      expect(await host.settled()).toBe(true);
    },
  );

  it.each([...CLOCKIFY_WEBHOOK_EVENT_NAMES])(
    "makes the twin send %s to a declared handler with a verified, decodable payload",
    { timeout: 300_000 },
    async (event) => {
      const received: Record<string, unknown>[] = [];
      const addon = defineAddon({
        key: `host-${event.toLowerCase().replaceAll("_", "-")}`,
        name: "Host events",
        store: "sqlite",
        webhooks: {
          // Each event is the twin's only subscription, so every delivery reaching the handler is this one.
          received: webhook({
            events: [event],
            handler(ctx) {
              received.push({ ...ctx.payload, signedWorkspace: ctx.claims.workspaceId });
              return "ok";
            },
          }),
        },
      });
      const host = await started({ addon });
      await host.install();
      const run = await host.trigger(event);
      expect(run, JSON.stringify(run)).toMatchObject({ event, status: "delivered" });
      expect(run.deliveries.filter((row) => row.event === event)).toEqual([{ event, status: 200 }]);
      expect(host.errors).toEqual([]);
      // The SDK verified the signature and decoded the payload against the SDK codec before the handler ran.
      expect(received).toHaveLength(1);
      // Recorded invoice and user deliveries name no workspace; the signed token does.
      const [payload] = received as [Record<string, unknown>];
      expect(payload).toMatchObject({ event, signedWorkspace: host.identity.workspaceId });
      if ("workspaceId" in payload) expect(payload.workspaceId).toBe(host.identity.workspaceId);
      const { event: _event, signedWorkspace: _signed, ...body } = payload;
      expect(decodeWebhookPayload(event, body).ok).toBe(true);
    },
  );

  // A manifest takes at most 20 webhooks. The second group has every time-off event and BALANCE_UPDATED.
  it.each([0, 20, 40])(
    "delivers the 20 events from number %i on, one after the other on one host",
    { timeout: 300_000 },
    async (first) => {
      const events = CLOCKIFY_WEBHOOK_EVENT_NAMES.slice(first, first + 20);
      const host = await started({
        addon: defineAddon({
          key: "host-many-events",
          name: "Host many events",
          store: "sqlite",
          webhooks: { all: webhook({ events, handler: () => "ok" }) },
        }),
      });
      await host.install();
      const began = host.emulator.now();
      const runs = [];
      for (const event of events) runs.push(await host.trigger(event));
      expect(runs.filter(({ status }) => status !== "delivered")).toEqual([]);
      // Time off that lies ahead would move the clock when it starts, and with it all later work of the add-on.
      expect(host.emulator.now()).toBe(began);
    },
  );

  it.each([
    [["NEW_APPROVAL_REQUEST", "APPROVAL_REQUEST_STATUS_UPDATED"] as const],
    [["APPROVAL_REQUEST_STATUS_UPDATED", "NEW_APPROVAL_REQUEST"] as const],
  ])("submits a week of its own, which the add-on can read, for each of %j", async (events) => {
    const requests = new Map<string, { week: string; entries: number }>();
    const host = await started({
      addon: defineAddon({
        key: "host-approvals",
        name: "Host approvals",
        store: "sqlite",
        webhooks: {
          all: webhook({
            events: [...events],
            uses: ["approvals.list"],
            async handler(ctx) {
              const { id, status } = ctx.payload as { id: string; status: { state: "PENDING" } };
              const listed = await ctx.clockify.approvals.list({ status: status.state });
              const item = listed.find(({ approvalRequest }) => approvalRequest?.id === id);
              requests.set(id, {
                week: item?.approvalRequest?.dateRange?.start ?? "not listed",
                entries: item?.entries?.length ?? 0,
              });
              return "ok";
            },
          }),
        },
      }),
    });
    await host.install();
    // Clockify refuses a week without time, and nobody can say what it answers to a week that is approved.
    for (const event of events)
      expect(await host.trigger(event)).toMatchObject({ event, status: "delivered" });
    expect((await host.state()).refusals).toEqual([]);
    const found = [...requests.values()];
    expect(found.map(({ entries }) => entries)).toEqual([1, 1]);
    expect(new Set(found.map(({ week }) => week)).size).toBe(2);
  });

  it("has a trigger recipe for every webhook event Clockify sends", () => {
    expect([...HOST_TRIGGERS].sort()).toEqual([...CLOCKIFY_WEBHOOK_EVENT_NAMES].sort());
  });

  it("answers not-triggered with a reason when the plan or role cannot make the change", async () => {
    const addon = defineAddon({
      key: "host-gates",
      name: "Host gates",
      store: "sqlite",
      webhooks: {
        gated: webhook({
          events: ["NEW_INVOICE", "TIME_OFF_REQUESTED", "USER_DEACTIVATED_ON_WORKSPACE"],
          handler: () => "ok",
        }),
      },
    });
    const host = await started({ addon, plan: "FREE" });
    await host.install();
    expect(await host.trigger("NEW_INVOICE")).toMatchObject({
      status: "not-triggered",
      reason: expect.stringMatching(/NEW_INVOICE needs the STANDARD plan or higher.*FREE/),
      deliveries: [],
    });
    expect((await host.trigger("TIME_OFF_REQUESTED")).reason).toMatch(/STANDARD plan/);
    await host.switch({ plan: "PRO", role: "member" });
    await host.install();
    expect((await host.trigger("USER_DEACTIVATED_ON_WORKSPACE")).reason).toMatch(/owner or admin/);
    expect((await host.trigger("NEW_INVOICE")).reason).toMatch(/member role cannot/);
    expect((await host.trigger("TIME_OFF_REQUESTED")).status).toBe("delivered");
  });

  it(
    "fails --host when a spec project's webhook is not delivered",
    { timeout: 300_000 },
    async () => {
      const report = await runLocalHost({
        directory: join(import.meta.dirname, "../../examples/short-entries"),
      });
      expect(report.webhooks.map(({ event, status }) => [event, status])).toEqual([
        ["NEW_TIME_ENTRY", "delivered"],
        ["TIMER_STOPPED", "delivered"],
        ["TIME_ENTRY_UPDATED", "delivered"],
        ["TIME_ENTRY_SPLIT", "delivered"],
        ["TIME_ENTRY_DELETED", "delivered"],
        ["TIME_ENTRY_RESTORED", "delivered"],
      ]);
      expect(report.ok).toBe(true);
      const only = await runLocalHost({
        directory: join(import.meta.dirname, "../../examples/short-entries"),
        triggers: ["TIME_ENTRY_DELETED"],
      });
      expect(only.webhooks.map(({ event }) => event)).toEqual(["TIME_ENTRY_DELETED"]);
    },
  );

  it(
    "fails --host when a declared event was not triggered, and names the handler that did not run",
    { timeout: 300_000 },
    async () => {
      // A member submits time, but only an owner or admin decides on it.
      const report = await runLocalHost({
        directory: join(import.meta.dirname, "../../examples/client-approval"),
        role: "member",
        triggers: ["NEW_TIME_ENTRY", "APPROVAL_REQUEST_STATUS_UPDATED"],
      });
      expect(report.webhooks).toMatchObject([
        { event: "NEW_TIME_ENTRY", status: "delivered" },
        {
          event: "APPROVAL_REQUEST_STATUS_UPDATED",
          paths: ["/webhooks/approval-request-status-updated"],
          status: "not-triggered",
          reason: expect.stringContaining("Only an owner or admin makes the change"),
        },
      ]);
      expect(report.failures).toEqual([
        "The handler of APPROVAL_REQUEST_STATUS_UPDATED at /webhooks/approval-request-status-updated did not run: Only an owner or admin makes the change behind APPROVAL_REQUEST_STATUS_UPDATED; switch the role to owner or admin.",
      ]);
      expect(report.ok).toBe(false);
    },
  );

  it("expects admin-only pages and settings to refuse a member", { timeout: 300_000 }, async () => {
    const report = await runLocalHost({
      directory: join(import.meta.dirname, "../../examples/budget-alerts"),
      role: "member",
    });
    expect(report.pages).toEqual([
      { path: "/components/alerts", status: 403, expected: 403 },
      { path: "/settings", status: 403, expected: 403 },
    ]);
    expect(report.ok).toBe(true);
  });

  it("names no cause when the role alone does not decide what Clockify answers", async () => {
    // A member changes its own entry, and Clockify refuses the entry of somebody else.
    const host = await started({ role: "member", operations: ["timeEntries.update"] });
    expect((await host.state()).capabilities).toMatchObject([
      { operation: "timeEntries.update", reason: "the role alone does not decide it" },
    ]);
  });

  it("gives the add-on's handlers the twin's clock, which moves when the twin's time passes", async () => {
    const timed = defineAddon({
      key: "host-clock",
      name: "Host clock",
      store: "sqlite",
      actions: { now: action({ handler: (ctx) => ({ now: ctx.now() }) }) },
    });
    const host = await started({ addon: timed });
    await host.install();
    /** How far a handler's clock is ahead of the twin's. It ticks while the host runs. */
    const ahead = async () =>
      ((await host.call("/actions/now")).body as { now: number }).now - host.emulator.now();
    expect(await ahead()).toBeGreaterThanOrEqual(0);
    expect(await ahead()).toBeLessThan(60_000);
    // A day passes for the twin only if the handlers read its clock: the real clock cannot follow.
    await host.emulator.advance(86_400_000);
    expect(await ahead()).toBeGreaterThanOrEqual(0);
    expect(await ahead()).toBeLessThan(60_000);
  });

  it("stands in for the outside services and gives each operator variable a value", async () => {
    const variable = { type: "secret", description: "A key." } as const;
    const host = await started({
      addon: defineAddon({
        key: "host-outside",
        name: "Host outside",
        store: "sqlite",
        outside: {
          mail: {
            address: { url: "https://mail.example.com" },
            sends: ["hours"],
            variables: { MAIL_KEY: variable },
          },
        },
        variables: { LICENSE_KEY: variable },
        actions: {
          send: action({
            handler: async (ctx: { outside: unknown }) => {
              const { mail } = ctx.outside as { mail: OutsideService };
              return { status: (await mail.fetch("/x", { method: "POST", body: "1" })).status };
            },
          }),
        },
      }),
    });
    await host.install();
    expect((await host.call("/actions/send")).body).toEqual({ status: 200 });
    expect(host.outside!.calls).toMatchObject([{ method: "POST", path: "/x", body: "1" }]);
    host.outside!.answerNext(503);
    expect((await host.call("/actions/send")).body).toEqual({ status: 503 });
  });

  it("keeps a secret without a codec, also after a switch, and says why a handler failed", async () => {
    const secrets = defineAddon({
      key: "host-secrets",
      name: "Host secrets",
      store: "sqlite",
      actions: {
        save: action({
          handler: async (ctx) => {
            await ctx.secrets.put("signing", "kept");
            return { saved: await ctx.secrets.get("signing") };
          },
        }),
        fail: action({
          handler: () => {
            throw new Error("The key of the calendar is missing.", { cause: new Error("No row.") });
          },
        }),
      },
    });
    const host = await started({ addon: secrets });
    await host.install();
    const save = () => host.call("/actions/save");
    expect(await save()).toEqual({ status: 200, body: { saved: "kept" } });
    await host.switch({ role: "admin" });
    await host.install();
    expect(await save()).toEqual({ status: 200, body: { saved: "kept" } });
    expect(host.errors).toEqual([]);
    expect((await host.call("/actions/fail")).status).toBe(500);
    const message = "The key of the calendar is missing. Caused by: No row.";
    expect(host.errors).toMatchObject([{ source: "router", message }]);
    expect((await host.state()).errors).toEqual([{ source: "router", message }]);
  });

  it("runs the twin with the invariants' model decisions unless told otherwise", async () => {
    const seen: unknown[] = [];
    const open = (decisions?: string) =>
      openHostSession({
        addon: notes,
        manifest: {},
        origin: "http://127.0.0.1:1",
        ...(decisions && { decisions }),
        load: async (name: string) =>
          name.endsWith("/addon")
            ? {
                emulateAddon: (options: { decisions?: unknown }) => {
                  seen.push(options.decisions);
                  throw new Error("stop");
                },
              }
            : { canPerform: () => ({}), refusalLog },
      } as never);
    await expect(open()).rejects.toThrow("stop");
    await expect(open("recorded")).rejects.toThrow("stop");
    expect(seen).toEqual(["model", "recorded"]);
  });

  it("refuses an add-on without instantiate and unknown switches", async () => {
    await expect(startLocalHost({ addon: {} as never })).rejects.toThrow(/defineAddon/);
    await expect(
      openHostSession({
        addon: notes,
        manifest: {},
        origin: "http://127.0.0.1:1",
        plan: "GOLD",
      } as never),
    ).rejects.toThrow(/Choose a plan/);
  });

  it.runIf(process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec"))(
    "runs a spec project with outbound network denied by the operating system",
    { timeout: 300_000 },
    async () => {
      const directory = await mkdtemp(join(tmpdir(), "host-offline-"));
      onTestFinished(() => rm(directory, { recursive: true, force: true }));
      const report = await runLocalHost({
        directory: join(import.meta.dirname, "../../examples/budget-alerts"),
        offline: true,
        role: "admin",
        plan: "PRO",
        currency: "EUR",
        timeZone: "Europe/Belgrade",
        ...(findChrome() && { screenshots: directory }),
      });
      expect(report).toMatchObject({
        ok: true,
        isolation: "os-sandbox",
        install: { status: 204 },
        uninstall: { status: 204, residual: {} },
        blocked: [],
      });
      expect(report.pages.map(({ path, status }) => [path, status])).toEqual([
        ["/components/alerts", 200],
        ["/settings", 200],
      ]);
      if (findChrome())
        for (const { file } of report.pages)
          expect((await readFile(file!)).subarray(0, 8)).toEqual(png);
    },
  );
});
