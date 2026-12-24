import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "@apet97/clockify-addon-sdk/stores/sql";
import {
  csv,
  entriesNamed,
  isEntryWrite,
  lab,
  onEachStore,
  previewed,
  validRows,
  type Lab,
} from "./lab.js";

/** The job waits this long before it looks for a lost entry, and again after each look. policy.lag.uncertainCreate says so. */
const LOOK_EVERY_MS = 5_000;

/** What Clockify does with the first create of row 1, and what the add-on hears. */
type Fault =
  | "429 before store"
  | "proxy 429 before store"
  | "502 after store"
  | "lost after store";

const ANSWERS: Record<Fault, () => Response> = {
  "429 before store": () =>
    Response.json(
      { code: 429, message: "Too many requests" },
      { status: 429, headers: { "retry-after": "0" } },
    ),
  "proxy 429 before store": () =>
    Response.json({ message: "Rate exceeded" }, { status: 429 }),
  "502 after store": () =>
    Response.json({ message: "unavailable" }, { status: 502 }),
  "lost after store": () => {
    throw new TypeError("fetch failed");
  },
};

interface Probe {
  sends: number;
  lookups: number;
  /** When each lookup came, in virtual time. */
  lookedAt?: number[];
  /** Lookups that still see no entry for row 1. */
  hide: number;
  /** Extra creates that the test itself makes, as a second client would. */
  extra: "none" | "duplicate" | "billable";
  /** A person renames the entry before the add-on hears of it. */
  rename?: string;
  /** The create that Clockify did not store, to apply later. */
  unapplied?: Request;
  /** Clockify stopped refusing: it takes every create from now on. */
  open?: boolean;
}

function transport(fault: Fault, probe: Probe) {
  return (clock: Lab["clock"]) =>
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      if (isEntryWrite(request)) {
        probe.sends++;
        if (probe.open) return clock.fetch(request);
        if (fault.endsWith("before store")) {
          probe.unapplied = request.clone();
          return ANSWERS[fault]();
        }
        const stored = await clock.fetch(request.clone());
        assert.ok(stored.ok);
        if (probe.rename)
          for (const entry of entriesNamed(clock, "Row 1"))
            Object.assign(entry, { description: probe.rename });
        if (probe.extra === "duplicate") await clock.fetch(request.clone());
        if (probe.extra === "billable")
          for (const entry of entriesNamed(clock, "Row 1"))
            Object.assign(entry, { billable: !entry.billable });
        return ANSWERS[fault]();
      }
      const answer = await clock.fetch(request);
      if (
        probe.sends &&
        request.method === "GET" &&
        /\/time-entries$/.test(new URL(request.url).pathname)
      ) {
        probe.lookups++;
        probe.lookedAt?.push(clock.now());
        if (probe.hide > 0) {
          probe.hide--;
          const list = (await answer.json()) as { description?: string }[];
          return Response.json(list.filter((e) => e.description !== "Row 1"));
        }
      }
      return answer;
    };
}

async function row(run: Lab, importId: string) {
  const [stored] = await run.db.run(
    sql(
      "SELECT outcome, entry_id, attempt FROM csv_import_rows WHERE import_id = ?",
      [importId],
    ),
  );
  assert.ok(stored);
  return stored;
}

async function message(run: Lab, importId: string) {
  const [stored] = await run.db.run(
    sql("SELECT message FROM csv_imports WHERE import_id = ?", [importId]),
  );
  assert.ok(stored);
  return String(stored.message);
}

onEachStore("a create without a clear answer", (store) => {
  test(`${store}: a create Clockify refuses for its own rate limit on every send was not applied, and a later run sends it`, async () => {
    const probe: Probe = { sends: 0, lookups: 0, hide: 0, extra: "none" };
    await using run = await lab({
      store,
      transport: transport("429 before store", probe),
      emulator: { rateLimit: false },
    });
    const preview = await previewed(run, csv(validRows(1)));
    assert.equal((await run.action("/actions/start")).status, "started");
    assert.equal(await run.settled(preview.importId), "failed");
    assert.equal(probe.sends, 11, "One send and the SDK's 10 resends.");
    assert.equal(entriesNamed(run.clock, "Row 1").length, 0);
    assert.equal((await row(run, preview.importId)).outcome, "pending");
    assert.match(
      await message(run, preview.importId),
      /Clockify received too many requests/,
    );

    probe.open = true;
    assert.equal((await run.action("/actions/start")).status, "started");
    assert.equal(await run.settled(preview.importId), "completed");
    assert.equal(probe.sends, 12);
    const [entry] = entriesNamed(run.clock, "Row 1");
    const stored = await row(run, preview.importId);
    assert.equal(stored.outcome, "created");
    assert.equal(stored.entry_id, entry?.id);
    assert.equal(entriesNamed(run.clock, "Row 1").length, 1);
  });

  test(`${store}: a row whose answer was lost is not sent again after a person edits its entry, and the page names it`, async () => {
    const rename = "Row 1 with Ann";
    const probe: Probe = {
      sends: 0,
      lookups: 0,
      hide: 0,
      extra: "none",
      rename,
    };
    await using run = await lab({
      store,
      transport: transport("lost after store", probe),
    });
    const preview = await previewed(run, csv(validRows(1)));
    for (let start = 0; start < 2; start++) {
      assert.equal((await run.action("/actions/start")).status, "started");
      assert.equal(await run.settled(preview.importId), "failed");
      assert.equal((await row(run, preview.importId)).outcome, "uncertain");
      assert.match(
        await message(run, preview.importId),
        /^Clockify may have added row \d+, but .* Check the entries in Clockify/,
      );
    }
    assert.equal(probe.sends, 1);
    assert.equal(entriesNamed(run.clock, "Row 1").length, 0);
    assert.equal(entriesNamed(run.clock, rename).length, 1);
  });

  for (const fault of ["proxy 429 before store"] as const)
    test(`${store}: a create with a ${fault} is sent once and stays unresolved until its entry appears`, async () => {
      const lookedAt: number[] = [];
      const probe: Probe = {
        sends: 0,
        lookups: 0,
        lookedAt,
        hide: 0,
        extra: "none",
      };
      await using run = await lab({
        store,
        transport: transport(fault, probe),
        emulator: { rateLimit: false },
      });
      const preview = await previewed(run, csv(validRows(1)));
      assert.equal((await run.action("/actions/start")).status, "started");
      assert.equal(await run.settled(preview.importId), "failed");
      assert.equal(probe.sends, 1);
      assert.ok(probe.lookups > 1, "The job looked for the entry again.");
      const waits = lookedAt.slice(1).map((at, i) => at - lookedAt[i]!);
      assert.ok(
        waits.every((wait) => wait >= LOOK_EVERY_MS),
        `The job asked Clockify again after ${waits.join(", ")} ms.`,
      );
      assert.equal(entriesNamed(run.clock, "Row 1").length, 0);
      assert.equal((await row(run, preview.importId)).outcome, "uncertain");
      assert.match(
        await message(run, preview.importId),
        /Clockify may have added row 2\b.*does not send this row again/,
      );

      // A fresh attempt key for the same row cannot evade the fence.
      await run.db.run(
        sql(
          "UPDATE csv_import_rows SET attempt = attempt + 1 WHERE import_id = ?",
          [preview.importId],
        ),
      );
      assert.equal((await run.action("/actions/start")).status, "started");
      assert.equal(await run.settled(preview.importId), "failed");
      assert.equal(probe.sends, 1, "Start looks again and sends nothing.");

      // The entry appears later, for example because Clockify applied the request: one exact match resolves the row.
      assert.ok(probe.unapplied);
      const later = await run.clock.fetch(probe.unapplied);
      assert.ok(later.ok, String(later.status));
      const [entry] = entriesNamed(run.clock, "Row 1");
      assert.equal((await run.action("/actions/start")).status, "started");
      assert.equal(await run.settled(preview.importId), "completed");
      assert.equal(probe.sends, 1);
      const recovered = await row(run, preview.importId);
      assert.equal(recovered.outcome, "created");
      assert.equal(recovered.entry_id, entry?.id);
      assert.equal(entriesNamed(run.clock, "Row 1").length, 1);
    });

  for (const fault of ["502 after store", "lost after store"] as const)
    for (const hide of [0, 2])
      test(`${store}: a create with a ${fault} hidden from ${hide} lookups binds the original entry without a second send`, async () => {
        const probe: Probe = { sends: 0, lookups: 0, hide, extra: "none" };
        await using run = await lab({
          store,
          transport: transport(fault, probe),
          emulator: { rateLimit: false },
        });
        const preview = await previewed(run, csv(validRows(1)));
        assert.equal((await run.action("/actions/start")).status, "started");
        assert.equal(await run.settled(preview.importId), "completed");
        assert.equal(probe.sends, 1);
        assert.ok(probe.lookups > hide);
        const entries = entriesNamed(run.clock, "Row 1");
        assert.equal(entries.length, 1);
        const stored = await row(run, preview.importId);
        assert.equal(stored.outcome, "created");
        assert.equal(stored.entry_id, entries[0]?.id);
      });

  for (const extra of ["duplicate", "billable"] as const)
    test(`${store}: a lost create whose lookup finds ${extra === "duplicate" ? "two matching entries" : "an entry with another billable flag"} stays unresolved`, async () => {
      const probe: Probe = { sends: 0, lookups: 0, hide: 0, extra };
      await using run = await lab({
        store,
        transport: transport("lost after store", probe),
        emulator: { rateLimit: false },
      });
      const preview = await previewed(run, csv(validRows(1)));
      assert.equal((await run.action("/actions/start")).status, "started");
      assert.equal(await run.settled(preview.importId), "failed");
      assert.equal(probe.sends, 1);
      const stored = await row(run, preview.importId);
      assert.equal(stored.outcome, "uncertain");
      assert.equal(stored.entry_id, null);
      assert.equal(
        entriesNamed(run.clock, "Row 1").length,
        extra === "duplicate" ? 2 : 1,
      );
    });
});
