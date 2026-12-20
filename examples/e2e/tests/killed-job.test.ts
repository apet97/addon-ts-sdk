import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { INTERRUPTED_JOB_MESSAGE } from "@apet97/clockify-addon-sdk/jobs";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import {
  database,
  missingSeeded,
  openDatabase,
  projects,
  receipts,
  secret,
  seededLacks,
  startBackfill,
  stores,
  workspace,
} from "../src/harness.js";
import type { ServerConfig, ServerMessage } from "../src/server.js";

const SERVER = fileURLToPath(new URL("../src/server.ts", import.meta.url));
// A loaded machine can stall a process for a second; this lease survives that and still expires soon after the kill.
const LEASE = { leaseMs: 3_000, renewIntervalMs: 250 };
const HELD_PAGE = 2;
const POLLS = 1_500;
const POLL_MS = 20;

interface Server {
  readonly url: string;
  readonly held: Promise<void>;
  kill(): Promise<void>;
}

async function startServer(config: ServerConfig): Promise<Server> {
  const child = spawn(process.execPath, ["--import", "tsx", SERVER], {
    env: { ...process.env, LAB_SERVER: JSON.stringify(config) },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const exited = once(child, "exit");
  const listening = Promise.withResolvers<string>();
  const held = Promise.withResolvers<void>();
  createInterface({ input: child.stdout }).on("line", (line) => {
    if (!line.startsWith('{"lab":')) return;
    const message = JSON.parse(line) as ServerMessage;
    if (message.lab === "listening") listening.resolve(message.url);
    else held.resolve();
  });
  const url = await Promise.race([
    listening.promise,
    exited.then(() => assert.fail("The add-on process exited early.")),
  ]);
  return {
    url,
    held: held.promise,
    async kill() {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
        await exited;
      }
    },
  };
}

async function until<T>(read: () => Promise<T | undefined>, what: string) {
  for (let poll = 0; poll < POLLS; poll++) {
    const value = await read();
    if (value !== undefined) return value;
    await delay(POLL_MS);
  }
  assert.fail(`${what} did not happen in ${POLLS} polls.`);
}

for (const store of stores) {
  test(`${store}: a killed backfill is repaired and a second run completes`, async () => {
    await using stack = new AsyncDisposableStack();
    const storage = stack.use(await database(store));
    const { manifest } = projects[store];
    let server: Server | undefined;
    const clock = emulateAddon({
      manifest,
      role: "owner",
      ...workspace(),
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
      location: storage.location,
      secret: secret(),
      publicKey: clock.publicKeyPem,
      origin: new URL(await clock.listen()).origin,
      ...LEASE,
    };

    server = await startServer({ ...config, holdAtPage: HELD_PAGE });
    assert.ok((await clock.sendLifecycle("INSTALLED")).ok);
    const started = await startBackfill(clock);
    assert.equal(started.status, "started");
    const db = openDatabase(store, storage.location);
    stack.defer(() => db.close());
    // If the first run ends before it reaches the held page (a lost lease, a failure), say so instead of
    // waiting for the hold forever.
    let held = false;
    const ended = until(async () => {
      if (held) return true;
      const first = (await receipts(db, clock, started.subjectId)).at(0);
      if (first && first.status !== "running")
        assert.fail(
          `The first run ended (${first.status}: ${first.error}) before page ${HELD_PAGE}.`,
        );
    }, `Page ${HELD_PAGE} of the first run`);
    await Promise.race([server.held, ended]);
    held = true;
    await ended;
    await server.kill();

    const stored = await missingSeeded(db, clock.workspaceId);
    assert.ok(
      stored.size > 0 && stored.size < seededLacks.size,
      "The killed run stored its first page only.",
    );
    assert.deepEqual(await receipts(db, clock, started.subjectId), [
      { status: "running", error: null },
    ]);

    server = await startServer(config);
    const rerun = await until(async () => {
      const again = await startBackfill(clock);
      if (again.status === "started") return again;
      assert.equal(again.reason, "open-subject-exists");
    }, "A start after the killed run's lease expired");
    assert.deepEqual(await receipts(db, clock, started.subjectId), [
      { status: "interrupted", error: INTERRUPTED_JOB_MESSAGE },
    ]);
    await until(async () => {
      const last = (await receipts(db, clock, rerun.subjectId)).at(0);
      return last?.status === "succeeded" ? last : undefined;
    }, "The second run");
    assert.deepEqual(await missingSeeded(db, clock.workspaceId), seededLacks);
  });
}
