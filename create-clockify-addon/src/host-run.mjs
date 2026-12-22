import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { database } from "./probe.mjs";
import { startLocalHost } from "./host.mjs";

const keyBytes = 32;

function slug(path) {
  return (
    path
      .replace(/^\/+/, "")
      .replace(/[^\w-]+/g, "-")
      .replace(/-+$/, "") || "page"
  );
}

/**
 * Child process entry: run the project's add-on in the local host, install it, open and
 * screenshot each page, trigger each declared webhook event, uninstall it and send a JSON report
 * to the parent.
 */
export async function main(load, input) {
  const options = JSON.parse(input);
  const directory = process.cwd();
  const file = (name) => pathToFileURL(join(directory, name)).href;
  const target = JSON.parse(
    await readFile(join(directory, "package.json"), "utf8"),
  ).clockifyAddon;
  const storage = await database(target.store, load);
  if (storage.skip)
    throw new Error(storage.skip.replace("the runtime checks", "the host"));
  const { addon } = await import(file("src/generated/addon.ts"));
  const secret = Buffer.from(
    crypto.getRandomValues(new Uint8Array(keyBytes)),
  ).toString("base64");
  const host = await startLocalHost({
    addon,
    load,
    role: options.role,
    plan: options.plan,
    currency: options.currency,
    timeZone: options.timeZone,
    db: storage.db,
    codec:
      storage.db &&
      (await import(file("src/generated/codec.ts"))).tokenCodec(secret),
  });
  const report = {
    switches: {},
    install: undefined,
    pages: [],
    uninstall: undefined,
  };
  try {
    const { role, plan, currency, timeZone } = await host.state();
    report.switches = { role, plan, currency, timeZone };
    report.install = await host.install();
    // Clockify shows admin-only pages to owners and admins alone; other roles must be refused.
    const admin = role === "owner" || role === "admin";
    const pages = [
      ...(host.manifest.components ?? []),
      ...(typeof host.manifest.settings === "string"
        ? [{ path: host.manifest.settings, accessLevel: "ADMINS" }]
        : []),
    ];
    if (options.screenshots)
      await mkdir(options.screenshots, { recursive: true });
    for (const { path, accessLevel } of pages) {
      const opened = await host.page(path);
      const expected = accessLevel === "ADMINS" && !admin ? 403 : 200;
      const entry = { path, status: opened.status, expected };
      if (options.screenshots && opened.status === 200) {
        const shot = await host.screenshot(path, {
          file: join(options.screenshots, slug(path) + ".png"),
        });
        Object.assign(entry, { file: shot.file, outside: shot.outside });
      }
      report.pages.push(entry);
    }
    // Make the twin send each declared webhook event as Clockify would, unless --trigger picked some.
    const declared = [
      ...new Set((host.manifest.webhooks ?? []).map(({ event }) => event)),
    ];
    report.webhooks = [];
    for (const event of options.triggers ?? declared)
      report.webhooks.push(await host.trigger(event));
    const state = await host.state();
    report.clockifyRequests = state.requests.length;
    report.refusals = state.refusals;
    report.errors = state.errors;
    report.uninstall = await host.uninstall();
    report.blocked = [...host.blocked];
  } finally {
    await host.close();
    await storage.close?.();
  }
  report.ok =
    report.install.status < 300 &&
    report.pages.every(
      ({ status, expected, outside = [] }) =>
        status === expected && !outside.length,
    ) &&
    report.webhooks.every(({ status }) => status !== "failed") &&
    // A declared webhook must really be exercised: at least one delivery that the add-on accepted.
    (!report.webhooks.length ||
      report.webhooks.some(({ status }) => status === "delivered")) &&
    report.uninstall.status < 300 &&
    !Object.keys(report.uninstall.residual).length &&
    !report.blocked.length &&
    !report.errors.length;
  process.send?.({ type: "report", report });
}
