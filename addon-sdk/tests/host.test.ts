import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { findChrome, openHostSession, runLocalHost, startLocalHost } from "create-clockify-addon";
import { action, component, defineAddon, text } from "../src/define";
import { createSqliteDatabase } from "../src/stores/sqlite";
import { form, html, list, pageScript, pageStyle, parseForm } from "../src/ui/blocks";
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
            form({ id: "add", action: "/actions/save", fields: [note], submit: "Save" }),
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

describe("local Clockify host", { timeout: 60_000 }, () => {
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
    expect((await host.page("/components/notes")).html).toMatch(/MEMBER · GBP · Asia\/Tokyo/);
    await expect(host.switch({ role: "guest" as never })).rejects.toThrow(/Choose a role/);
    await expect(host.switch({ timeZone: "Mars/Olympus" })).rejects.toThrow(/IANA/);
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
      { encoding: "utf8", timeout: 120_000 },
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

  it("expects admin-only pages and settings to refuse a member", { timeout: 180_000 }, async () => {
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
            : { canPerform: () => ({}) },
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
    { timeout: 180_000 },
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
