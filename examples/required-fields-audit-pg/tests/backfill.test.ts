// What the admin page reports after a backfill, compared with entries at the edges of the audited window. The add-on
// user's time zone is not UTC, and Clockify reads the bounds of an entry list in that zone.
import assert from "node:assert/strict";
import { test } from "node:test";
import { validateClockifyManifest } from "@apet97/clockify-addon-sdk";
import type { CompiledAddon } from "@apet97/clockify-addon-sdk/define";
import { createPostgresDatabase } from "@apet97/clockify-addon-sdk/stores/postgres";
import { refusalLog } from "@apet97/clockify-addon-sdk/testing";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import {
  createClockifyEmulator,
  emulatorSettings,
} from "@apet97/clockify115-testkit/emulator";
import { Pool } from "pg";
import expected from "../manifest.json" with { type: "json" };
import { addon } from "../src/generated/addon.js";
import { tokenCodec } from "../src/generated/codec.js";
import { webhookExamples } from "../src/generated/fixtures.js";

const NOW = "2026-12-16T15:00:00Z";
/** 30 days before NOW. */
const FROM = "2026-11-16T15:00:00Z";
const [OWNER, MEMBER] = createClockifyEmulator().state.users.map(({ id }) =>
  String(id),
) as [string, string];

const entry = (
  id: number,
  userId: string,
  start: string,
  end: string | null,
  description = "",
) => ({
  id: String(id).padStart(24, "0"),
  userId,
  description,
  projectId: null,
  timeInterval: {
    start,
    end,
    duration: end && `PT${(Date.parse(end) - Date.parse(start)) / 1000}S`,
  },
});

/** The start and the missing fields of each entry on a page. */
const reported = (page: string) =>
  [
    ...page.matchAll(/(\d{4}-\d\d-\d\dT[\d:]+Z) · [^<]*? · missing ([^<]+)/g),
  ].map(([, start, lacks]) => `${start} ${lacks}`);

test("a backfill reports the finished entries of the last 30 days that miss a required field, each for its own user, keeps a newer webhook report, and drops a deleted entry", async () => {
  const validated = validateClockifyManifest(expected);
  assert.ok(validated.ok);
  const connectionString = process.env.CLOCKIFY_TEST_POSTGRES_URL;
  assert.ok(
    connectionString,
    "Set CLOCKIFY_TEST_POSTGRES_URL to a test database.",
  );
  const pool = new Pool({ connectionString });
  const schema = "addon_" + crypto.randomUUID().replaceAll("-", "");
  await pool.query("CREATE SCHEMA " + schema);
  const clock = emulateAddon({
    manifest: validated.value,
    role: "owner",
    now: NOW,
    timeZone: "America/New_York",
    settings: { ...emulatorSettings(), forceDescription: true },
    seed: {
      entries: [
        entry(1, OWNER, "2026-11-16T14:59:59Z", "2026-11-16T15:30:00Z"),
        entry(2, OWNER, FROM, "2026-11-16T15:30:00Z"),
        entry(3, OWNER, "2026-12-01T09:00:00Z", "2026-12-01T10:00:00Z", "Done"),
        entry(4, OWNER, "2026-12-16T14:30:00Z", null),
        entry(5, OWNER, "2026-12-16T14:59:59Z", "2026-12-16T15:30:00Z"),
        entry(6, OWNER, NOW, "2026-12-16T15:30:00Z"),
        entry(7, MEMBER, "2026-12-02T09:00:00Z", "2026-12-02T10:00:00Z"),
        entry(
          8,
          MEMBER,
          "2026-12-03T09:00:00Z",
          "2026-12-03T10:00:00Z",
          "Done",
        ),
        entry(
          9,
          MEMBER,
          "2026-12-04T09:00:00Z",
          "2026-12-04T10:00:00Z",
          "Done",
        ),
      ],
    },
    handler: (request) => app.fetchHandler(request),
  });
  const watched = refusalLog().watch(clock.fetch);
  /** A list can trail a change: this one still shows entries 8 and 9 without their description. */
  const trailing: typeof clock.fetch = async (...sent) => {
    const response = await watched(...sent);
    if (!new Request(...sent).url.includes(`/user/${MEMBER}/time-entries`))
      return response;
    const rows = (await response.json()) as { readonly id: string }[];
    return new Response(
      JSON.stringify(
        rows.map((row) =>
          /[89]$/.test(row.id) ? { ...row, description: "" } : row,
        ),
      ),
      response,
    );
  };
  let now = Date.parse(NOW);
  const app = await addon.instantiate({
    parentOrigin: "https://app.clockify.me",
    publicKey: clock.publicKeyPem,
    fetch: refusalLog().watch(trailing),
    db: createPostgresDatabase(pool, { schema }),
    now: () => now,
    codec: tokenCodec(
      Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
        "base64",
      ),
    ),
  } as Parameters<CompiledAddon["instantiate"]>[0]);
  try {
    assert.ok((await clock.sendLifecycle("INSTALLED")).ok);
    // The report wins over a backfill that starts 30 s after it, and not over one that starts 2 minutes after it.
    for (const [id, day, before] of [
      [9, "2026-12-04", 120_000],
      [8, "2026-12-03", 30_000],
    ] as const) {
      now = Date.parse(NOW) - before;
      const example = webhookExamples.find(
        ({ event }) => event === "TIME_ENTRY_UPDATED",
      );
      assert.ok(example);
      const delivery = await clock.sendWebhook(example.event, {
        ...example.payload,
        ...entry(id, MEMBER, `${day}T09:00:00Z`, `${day}T10:00:00Z`, "Done"),
        workspaceId: clock.workspaceId,
      });
      assert.equal(delivery.status, 204);
    }
    now = Date.parse(NOW);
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
    assert.equal(job?.status, "unowned");
    const page = async (user: string) =>
      reported(
        await (await clock.sendComponent("/components/audit", { user })).text(),
      );
    assert.deepEqual(await page(OWNER), [
      "2026-12-16T14:59:59Z description",
      `${FROM} description`,
    ]);
    assert.deepEqual(await page(MEMBER), [
      "2026-12-04T09:00:00Z description",
      "2026-12-02T09:00:00Z description",
    ]);
    const example = webhookExamples.find(
      ({ event }) => event === "TIME_ENTRY_DELETED",
    );
    assert.ok(example);
    const { entries } = clock.state;
    entries.splice(
      entries.findIndex(({ id }) => String(id).endsWith("7")),
      1,
    );
    const deleted = await clock.sendWebhook(example.event, {
      ...example.payload,
      ...entry(7, MEMBER, "2026-12-02T09:00:00Z", "2026-12-02T10:00:00Z"),
      workspaceId: clock.workspaceId,
    });
    assert.equal(deleted.status, 204);
    assert.deepEqual(await page(MEMBER), ["2026-12-04T09:00:00Z description"]);
  } finally {
    await app.shutdown();
    await clock.close();
    await pool.query("DROP SCHEMA " + schema + " CASCADE");
    await pool.end();
  }
});
