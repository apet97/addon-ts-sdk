#!/usr/bin/env node
// Usage: node scripts/live-smoke.mjs <example> --hostname <public hostname> [--receipt <file>]
//
// Runs an example against the real Clockify, in a developer workspace: installation, a webhook after a real change, the
// add-on's page and its actions as a signed-in person, uninstallation, and a check that nothing stays behind. You install
// and uninstall the add-on by hand in the workspace's settings, when the script asks for it. It does the rest.
//
// It needs a built kit, the named Cloudflare Tunnel of `create-clockify-addon --tunnel`, and in the environment
// CLOCKIFY_DEV_WORKSPACE_ID and CLOCKIFY_DEV_API_KEY (the key of an admin). It calls developer.clockify.me only, names
// its records `zz-live-smoke` and deletes them. Neither its output nor the receipt holds a key, a token or an ID.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import {
  createClockifyAesGcmTokenCodec,
  wrapClockifyInstallationStoreWithEncryption,
} from "@apet97/clockify-addon-sdk";
import { createSqliteClockifyStores } from "@apet97/clockify-addon-sdk/stores/sqlite";
import { startAddonTunnel } from "create-clockify-addon";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const root = resolve(import.meta.dirname, "..");
const api = "https://developer.clockify.me/api/v1";
const name = "zz-live-smoke";

/** The Monday, five weeks ago or a little more, in UTC. */
const oldMonday = () => {
  const day = Math.floor(Date.now() / DAY) * DAY - 5 * 7 * DAY;
  return day - ((new Date(day).getUTCDay() + 6) % 7) * DAY;
};

/** What each example does with one real time entry. */
const scenarios = {
  "short-entries": {
    page: "/components/review",
    start: () => Date.now() - 2 * HOUR,
    async run({ entry, shows }) {
      await entry.create(60);
      await shows("the entry of one minute", (text) =>
        text.includes("1 min 0 s"),
      );
      await entry.change(1800);
      await shows("no short entry", (text) =>
        text.includes("No short entries."),
      );
    },
  },
  "time-ledger": {
    page: "/components/ledger",
    start: () => Date.now() - 2 * HOUR,
    async run({ entry, press, shows }) {
      const entries = (text) =>
        Number(/(\d+) finished entries/.exec(text)?.[1]);
      await entry.create(5400);
      await shows("one entry of 1.50 hours", (text) =>
        text.includes("1 finished entries, 1.50 hours in total."),
      );
      await press("/actions/backfill", {});
      await shows(
        "the older entries that the job read",
        (text) => entries(text) > 1,
      );
    },
  },
  "approval-payroll": {
    page: "/components/payroll",
    start: () => oldMonday() + 9 * HOUR,
    async run({ entry, press, shows, person }) {
      const period = new Date(oldMonday()).toISOString().slice(0, 10);
      await press("/actions/save", {
        [`manager-${person.id}`]: true,
        destination: "",
      });
      await entry.create(5400);
      await press("/actions/prepare", { period });
      const page = await shows("the prepared week", (text) =>
        text.includes(`Approve ${period}`),
      );
      const digest = /name="digest"[^>]*value="([^"]+)"/.exec(page.html)?.[1];
      await press("/actions/approve", { period, digest });
      await shows("the approval", (text) =>
        text.includes("Waiting for payroll."),
      );
      await entry.change(7200);
      await shows("that the approval no longer counts", (text) =>
        text.includes(
          "The time changed after the period was prepared or approved.",
        ),
      );
    },
  },
};

const {
  positionals: [example],
  values: { hostname, receipt },
} = parseArgs({
  allowPositionals: true,
  options: { hostname: { type: "string" }, receipt: { type: "string" } },
});
const scenario = scenarios[example];
const { CLOCKIFY_DEV_WORKSPACE_ID: workspaceId, CLOCKIFY_DEV_API_KEY: key } =
  process.env;
if (!scenario || !hostname || !workspaceId || !key) {
  console.error(
    `Usage: node scripts/live-smoke.mjs <${Object.keys(scenarios).join("|")}> --hostname <public hostname> [--receipt <file>]\n` +
      "Set CLOCKIFY_DEV_WORKSPACE_ID and CLOCKIFY_DEV_API_KEY.",
  );
  process.exit(2);
}

async function clockify(method, path, body) {
  const response = await fetch(`${api}${path}`, {
    method,
    headers: { "x-api-key": key, "content-type": "application/json" },
    body: body && JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) {
    const why = text.replaceAll(/[0-9a-f]{24}/g, "<id>").slice(0, 200);
    throw new Error(
      `${method} ${path.split("/")[3] ?? path} answered ${response.status}: ${why}`,
    );
  }
  return text ? JSON.parse(text) : undefined;
}
const inWorkspace = (method, path, body) =>
  clockify(method, `/workspaces/${workspaceId}/${path}`, body);

const steps = [];
async function step(what, run) {
  const started = Date.now();
  try {
    const result = await run();
    steps.push({ step: what, ms: Date.now() - started });
    console.log(`ok      ${what} (${Date.now() - started} ms)`);
    return result;
  } catch (error) {
    console.error(`FAILED  ${what}: ${error.message}`);
    throw error;
  }
}
async function until(check, ms) {
  const end = Date.now() + ms;
  for (;;) {
    const result = await check();
    if (result) return result;
    if (Date.now() > end) throw new Error(`Not within ${ms / 1000} seconds.`);
    await new Promise((done) => setTimeout(done, 250));
  }
}

const directory = join(root, "examples", example);
const spec = JSON.parse(
  await readFile(join(directory, "addon.spec.json"), "utf8"),
);
const data = join(homedir(), ".clockify-addon-tunnel", spec.key);
const store = join(data, "addon.sqlite");
/** Which migrations ran. They describe the database, not a workspace, and stay after the removal. */
const schemaRecords = new Set([
  "clockify_migrations",
  "clockify_migration_digests",
]);
const rows = () => {
  const db = new DatabaseSync(store, { readOnly: true });
  try {
    return db
      .prepare(
        "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
      )
      .all()
      .map((table) => [
        table.name,
        db.prepare(`SELECT count(*) AS n FROM "${table.name}"`).get().n,
      ])
      .filter(([table, n]) => n > 0 && !schemaRecords.has(table));
  } finally {
    db.close();
  }
};

/** The installation token, from the store that the add-on wrote. It stays in this process. */
async function installation() {
  const secret = Buffer.from(
    (await readFile(join(data, "addon-key"), "utf8")).trim(),
    "base64",
  );
  const aes = await crypto.subtle.importKey("raw", secret, "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
  const stores = await createSqliteClockifyStores(store);
  try {
    const encrypted = wrapClockifyInstallationStoreWithEncryption(
      stores.installations,
      createClockifyAesGcmTokenCodec(aes),
    );
    const db = new DatabaseSync(store, { readOnly: true });
    const { id } = db
      .prepare("SELECT addon_id AS id FROM clockify_installations")
      .get();
    db.close();
    return await encrypted.load(workspaceId, id);
  } finally {
    stores.close();
  }
}

const workspace = await clockify("GET", `/workspaces/${workspaceId}`);
if (workspace.id !== workspaceId)
  throw new Error("The key does not open the named workspace.");
const person = await clockify("GET", "/user");
// A run that failed leaves the add-on installed.
const leftover =
  existsSync(store) &&
  rows().some(([table]) => table === "clockify_installations");

const startedAt = new Date().toISOString();
const requests = [];
/** Waits for a lifecycle event of Clockify. A request with a wrong signature (verified false) is not one. */
const lifecycle = (path) =>
  until(() => {
    const request = requests.find(
      (one) => one.path === path && one.verified !== false,
    );
    if (request?.status >= 300)
      throw new Error(`The add-on answered ${request.status} to ${path}.`);
    return request;
  }, 15 * MINUTE);
const tunnel = await startAddonTunnel({
  directory,
  hostname,
  onRequest: (request) => requests.push(request),
});
let project;
let entry;
const removeEntry = async () => {
  if (!entry) return;
  await inWorkspace("DELETE", `time-entries/${entry.id}`);
  entry = undefined;
};
const removeProject = async () => {
  if (!project) return;
  const { id, name: called } = project;
  await inWorkspace("PUT", `projects/${id}`, { name: called, archived: true });
  await inWorkspace("DELETE", `projects/${id}`);
  project = undefined;
};
try {
  if (leftover) {
    console.log(
      `\nAn earlier run left ${spec.name} installed. Uninstall it: Settings > Integrations & add-ons, in the menu of its row.\nIf it is not in that list, stop this script and delete ${store}.\n`,
    );
    await lifecycle("/lifecycle/deleted");
    requests.length = 0;
  }
  console.log(
    `\nInstall ${spec.name} in the developer workspace: Settings > Integrations & add-ons > Link:\n${tunnel.manifestUrl}\n`,
  );
  await step("Clockify installs the add-on", () =>
    lifecycle("/lifecycle/installed"),
  );
  const { authToken, backendUrl } = await installation();
  if (new URL(backendUrl).origin !== new URL(api).origin)
    throw new Error(`The installation belongs to ${new URL(backendUrl).host}.`);
  const token = await step(
    "Clockify signs a token for the person who opens the page",
    async () => {
      const response = await fetch(
        `${backendUrl}/addon/user/${person.id}/token`,
        {
          method: "POST",
          headers: { "x-addon-token": authToken },
        },
      );
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return (await response.text()).trim();
    },
  );

  project = await inWorkspace("POST", "projects", {
    name: `${name} ${Date.now().toString(36)}`,
    isPublic: true,
  });
  const start = scenario.start();
  const at = (seconds) =>
    new Date(start + seconds * 1000).toISOString().replace(/\.\d+Z$/, "Z");
  const span = (seconds) => ({
    start: at(0),
    end: at(seconds),
    description: name,
    projectId: project.id,
  });
  const event = (type, change) =>
    step(`${type} arrives and the add-on takes it`, async () => {
      const before = requests.length;
      await change();
      await until(
        () =>
          requests
            .slice(before)
            .some((request) => request.event === type && request.verified),
        30_000,
      );
    });
  await scenario.run({
    person,
    entry: {
      create: (seconds) =>
        event("NEW_TIME_ENTRY", async () => {
          entry = await inWorkspace("POST", "time-entries", span(seconds));
        }),
      change: (seconds) =>
        event("TIME_ENTRY_UPDATED", () =>
          inWorkspace("PUT", `time-entries/${entry.id}`, span(seconds)),
        ),
    },
    shows: (what, holds) =>
      step(`The page shows ${what}`, () =>
        until(async () => {
          const response = await fetch(
            `${tunnel.url}${scenario.page}?auth_token=${token}`,
          );
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const html = await response.text();
          const text = html
            .replaceAll(/<(script|style)[\s\S]*?<\/\1>/g, "")
            .replaceAll(/<[^>]+>/g, " ")
            .replaceAll(/\s+/g, " ");
          return holds(text) && { html, text };
        }, 3 * MINUTE),
      ),
    press: (path, body) =>
      step(`POST ${path} is accepted`, async () => {
        const response = await fetch(`${tunnel.url}${path}`, {
          method: "POST",
          // As the browser does: the add-on refuses an action from another origin.
          headers: {
            "x-addon-token": token,
            origin: tunnel.url,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        });
        const text = await response.text();
        if (!response.ok || /"status":"(refused|failed)"/.test(text))
          throw new Error(`HTTP ${response.status}: ${text.slice(0, 200)}`);
      }),
  });
  await event("TIME_ENTRY_DELETED", removeEntry);

  console.log(
    `\nUninstall ${spec.name}: Settings > Integrations & add-ons, in the menu of its row.\n`,
  );
  await step("Clockify uninstalls the add-on", () =>
    lifecycle("/lifecycle/deleted"),
  );
  await step(
    "The add-on's database holds no row of the workspace",
    async () => {
      const left = rows();
      if (left.length)
        throw new Error(left.map(([table, n]) => `${table}: ${n}`).join(", "));
    },
  );
} finally {
  // Each by itself: one that fails must not stop the others.
  for (const [what, remove] of [
    [`the time entry "${name}"`, removeEntry],
    [`the project "${project?.name}"`, removeProject],
    ["the tunnel", () => tunnel.close()],
  ])
    try {
      await remove();
    } catch (error) {
      console.error(`Still there: ${what}. ${error.message}`);
      process.exitCode = 1;
    }
}
if (process.exitCode) process.exit();
const refused = requests.filter((request) => request.verified === false).length;
const result = {
  example,
  startedAt,
  finishedAt: new Date().toISOString(),
  environment: "developer.clockify.me",
  workspaceSha256: createHash("sha256").update(workspaceId).digest("hex"),
  steps,
  refusedDeliveries: refused,
};
if (receipt) await writeFile(receipt, `${JSON.stringify(result, null, 2)}\n`);
console.log(
  `\n${steps.length} steps passed, ${refused} signed deliveries refused.`,
);
