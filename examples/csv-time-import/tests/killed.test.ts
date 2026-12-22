import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { firstRow, sql } from "@apet97/clockify-addon-sdk/stores/sql";
import {
  emulateAddon,
  type AddonEmulator,
} from "@apet97/clockify115-testkit/addon";
import { PAGE_SIZE } from "../src/lib/rows.js";
import {
  csv,
  entriesNamed,
  manifest,
  openDatabase,
  outcomes,
  reached,
  secret,
  storage,
  stores,
  validRows,
  type Preview,
} from "./lab.js";
import type { ServerConfig, ServerMessage } from "./server.js";

const SERVER = fileURLToPath(new URL("./server.ts", import.meta.url));
const HELD_WRITE = 3;
const RESTART_AFTER_MS = 2 * 3_600_000;
const POLLS = 500;
const POLL_MS = 20;

interface Server {
  readonly url: string;
  /** The description of the held write. */
  readonly held: Promise<string>;
  kill(): Promise<void>;
}

async function startServer(config: ServerConfig): Promise<Server> {
  const child = spawn(process.execPath, ["--import", "tsx", SERVER], {
    env: { ...process.env, LAB_SERVER: JSON.stringify(config) },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const exited = once(child, "exit");
  let listening: (url: string) => void = () => undefined;
  let held: (description: string) => void = () => undefined;
  const url = new Promise<string>((resolve) => (listening = resolve));
  const heldWrite = new Promise<string>((resolve) => (held = resolve));
  createInterface({ input: child.stdout }).on("line", (line) => {
    if (!line.startsWith('{"lab":')) return;
    const message = JSON.parse(line) as ServerMessage;
    if (message.lab === "listening") listening(message.url);
    else held(message.description);
  });
  return {
    url: await Promise.race([
      url,
      exited.then(() => assert.fail("The add-on process exited early.")),
    ]),
    held: heldWrite,
    async kill() {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
        await exited;
      }
    },
  };
}

async function post(clock: AddonEmulator, path: string, body: object) {
  const response = await clock.sendFromComponent(path, {
    method: "POST",
    body,
    role: "admin",
  });
  assert.equal(response.status, 200, path);
  return response.json() as Promise<{ readonly status: string }>;
}

for (const store of stores) {
  test(`${store}: a killed import continues when the add-on starts again, and writes each row once`, async () => {
    await using stack = new AsyncDisposableStack();
    const location = stack.use(await storage(store));
    let server: Server | undefined;
    const clock = emulateAddon({
      manifest,
      role: "owner",
      now: new Date().toISOString(),
      rateLimit: false,
      handler: (request) => {
        assert.ok(server, "The add-on is running.");
        return fetch(
          server.url + request.url.slice(manifest.baseUrl.length),
          request,
        );
      },
    });
    stack.defer(() => clock.close());
    stack.defer(() => server?.kill());
    const config: ServerConfig = {
      store,
      location: location.location,
      secret: secret(),
      publicKey: clock.publicKeyPem,
      origin: new URL(await clock.listen()).origin,
      laterMs: 0,
    };
    const db = openDatabase(store, location.location);
    stack.defer(() => db.close());

    server = await startServer({ ...config, holdWrite: HELD_WRITE });
    assert.ok((await clock.sendLifecycle("INSTALLED")).ok);
    const rows = PAGE_SIZE + 5;
    const preview = (await post(clock, "/actions/preview", {
      csv: csv(validRows(rows)),
    })) as Preview;
    assert.equal(preview.status, "previewed");
    const { importId } = preview;
    assert.equal(
      (await post(clock, "/actions/start", { importId })).status,
      "started",
    );
    const held = await reached(
      server.held,
      `time entry write ${HELD_WRITE} of the first process`,
    );
    await server.kill();
    assert.equal(entriesNamed(clock, held).length, 1, held);
    for (let row = PAGE_SIZE + 1; row <= rows; row++)
      assert.equal(entriesNamed(clock, `Row ${row}`).length, 0);

    server = await startServer({ ...config, laterMs: RESTART_AFTER_MS });
    let status: unknown = "importing";
    for (let poll = 0; poll < POLLS && status === "importing"; poll++) {
      await delay(POLL_MS);
      status = (
        await firstRow(
          db,
          sql("SELECT status FROM csv_imports WHERE import_id = ?", [
            preview.importId,
          ]),
        )
      )?.status;
    }
    // A row that the killed process marked as sent may or may not have left it. The new process never sends such a
    // row again: it binds the entry when it finds exactly one, as for the held write, and otherwise leaves the row
    // unresolved.
    assert.match(String(status), /^(completed|failed)$/);
    const stored = await outcomes(db, preview.importId);
    let created = 0;
    for (let row = 1; row <= rows; row++) {
      const found = entriesNamed(clock, `Row ${row}`).length;
      assert.ok(found <= 1, `Row ${row}`);
      assert.equal(stored.get(row + 1), found ? "created" : "uncertain");
      created += found;
    }
    assert.equal(stored.get(Number(held.slice(4)) + 1), "created", held);
    assert.equal(
      clock.requests.filter(
        ({ action }) => action === "timeEntries.createForUser",
      ).length,
      created,
      "One send for each stored entry.",
    );
  });
}
