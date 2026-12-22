// A backfill that starts where a stopped one ended.
import assert from "node:assert/strict";
import { test } from "node:test";
import { validateClockifyManifest } from "@apet97/clockify-addon-sdk";
import type { CompiledAddon } from "@apet97/clockify-addon-sdk/define";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import { createSqliteDatabase } from "@apet97/clockify-addon-sdk/stores/sqlite";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { createClockifyEmulator } from "@apet97/clockify115-testkit/emulator";
import expected from "../manifest.json" with { type: "json" };
import { addon } from "../src/generated/addon.js";
import { tokenCodec } from "../src/generated/codec.js";

test("a resumed backfill reads every user after the ones it finished, and none of those again", async () => {
  const validated = validateClockifyManifest(expected);
  assert.ok(validated.ok);
  const users = createClockifyEmulator().state.users.map(({ id }) =>
    String(id),
  );
  const db = createSqliteDatabase(":memory:");
  const clock = emulateAddon({
    manifest: validated.value,
    role: "owner",
    seed: {
      entries: users.map((userId, n) => ({
        id: String(1601 + n).padStart(24, "0"),
        userId,
        description: "",
        projectId: null,
        timeInterval: {
          start: "2026-12-01T09:00:00Z",
          end: `2026-12-01T${10 + n}:00:00Z`,
        },
      })),
    },
    handler: (request) => app.fetchHandler(request),
  });
  const app = await addon.instantiate({
    parentOrigin: "https://app.clockify.me",
    publicKey: clock.publicKeyPem,
    fetch: clock.fetch,
    db,
    codec: tokenCodec(
      Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
        "base64",
      ),
    ),
  } as Parameters<CompiledAddon["instantiate"]>[0]);
  try {
    assert.ok((await clock.sendLifecycle("INSTALLED")).ok);
    await db.run(sql("UPDATE ledger_workspaces SET backfilled_users = 1"));
    const started = await clock.sendFromComponent("/actions/backfill", {
      method: "POST",
    });
    const { subjectId } = (await started.json()) as { subjectId: string };
    const jobs = app.jobs.forInstallation(
      { workspaceId: clock.workspaceId, addonId: clock.addonId },
      () => Promise.reject(new Error("A status read needs no client.")),
    );
    let job = await jobs.status(subjectId);
    for (let poll = 0; poll < 500 && job?.status !== "unowned"; poll++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      job = await jobs.status(subjectId);
    }
    assert.equal(job?.state, "succeeded");
    const listed = clock.requests
      .filter(({ action }) => action === "timeEntries.listForUser")
      .map(({ path }) => users.findIndex((id) => path.includes(id)));
    assert.deepEqual(
      listed.filter((n) => n >= 0),
      users.map((_, n) => n).slice(1),
    );
    // The entries of this test; the twin seeds others.
    const rows = await db.run(
      sql(
        "SELECT user_id, seconds FROM ledger_entries WHERE entry_id LIKE '%16__' ORDER BY seconds",
      ),
    );
    assert.deepEqual(
      rows.map((row) => [row.user_id, Number(row.seconds)]),
      users.map((id, n) => [id, (n + 1) * 3600]).slice(1),
    );
  } finally {
    await app.shutdown();
    await clock.close();
    await db.close();
  }
});
