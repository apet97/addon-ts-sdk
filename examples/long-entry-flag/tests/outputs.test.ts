import assert from "node:assert/strict";
import { test } from "node:test";
import { validateClockifyManifest } from "@apet97/clockify-addon-sdk";
import type { CompiledAddon } from "@apet97/clockify-addon-sdk/define";
import { refusalLog } from "@apet97/clockify-addon-sdk/testing";
import { createSqliteDatabase } from "@apet97/clockify-addon-sdk/stores/sqlite";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import expected from "../manifest.json" with { type: "json" };
import { addon as shipped } from "../src/generated/addon.js";
import { tokenCodec } from "../src/generated/codec.js";
import { remember, rename } from "../src/lib/flags.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const validated = validateClockifyManifest(expected);
if (!validated.ok) throw new Error("The manifest is invalid.");
const manifest = validated.value;

/** Monday 00:00 UTC of this week, computed here rather than by the add-on. */
function monday(now: number) {
  const day = new Date(now);
  return Date.UTC(
    day.getUTCFullYear(),
    day.getUTCMonth(),
    day.getUTCDate() - ((day.getUTCDay() + 6) % 7),
  );
}

type Clock = ReturnType<typeof emulateAddon>;
type Seed = NonNullable<Parameters<typeof emulateAddon>[0]["seed"]>;

/**
 * Run the add-on against the twin with its own SQLite database, installed with the default threshold. With `now`,
 * the add-on's clock stands at that instant instead of the real time.
 */
async function withAddon(
  addon: CompiledAddon,
  seed: Seed,
  use: (
    clock: Clock,
    db: ReturnType<typeof createSqliteDatabase>,
    errors: readonly string[],
  ) => Promise<void>,
  now?: number,
) {
  const db = createSqliteDatabase(":memory:");
  const errors: string[] = [];
  const clock = emulateAddon({
    manifest,
    role: "owner",
    // As checkInvariants does: answer what no recording covers from the behaviour model.
    decisions: "model",
    seed,
    handler: (request) => app.fetchHandler(request),
  });
  const app = await addon.instantiate({
    parentOrigin: "https://app.clockify.me",
    publicKey: clock.publicKeyPem,
    fetch: refusalLog().watch(clock.fetch),
    db,
    onError: (error: unknown) => errors.push(String(error)),
    ...(now !== undefined && { now: () => now }),
    codec: tokenCodec(
      Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
        "base64",
      ),
    ),
  } as Parameters<CompiledAddon["instantiate"]>[0]);
  try {
    assert.ok((await clock.sendLifecycle("INSTALLED")).ok);
    await use(clock, db, errors);
  } finally {
    await app.shutdown();
    await clock.close();
    await db.close();
  }
}

/**
 * Store flagged rows in and around this week, render the admin page and compare every field it shows with the
 * entries behind the rows: the threshold, the week, each entry's person, start and length, and the order. "This week"
 * is the week of the real time, or of `now` when the add-on's clock stands there.
 */
function checkPage(addon: CompiledAddon, now?: number) {
  return withAddon(
    addon,
    {},
    async (clock, db) => {
      const week = monday(now ?? Date.now());
      const entry = (
        id: string,
        userId: string,
        start: number,
        ms: number,
      ) => ({
        id,
        userId,
        timeInterval: {
          start: new Date(start).toISOString(),
          end: new Date(start + ms).toISOString(),
        },
      });
      const shown = [
        entry(
          "e-2",
          "u-ana",
          week + 9 * HOUR + 30 * 60_000,
          13 * HOUR + 5 * 60_000,
        ),
        entry(
          "e-1",
          "u-bo",
          week + 6 * DAY + 23 * HOUR,
          11 * HOUR + 59 * 60_000 + 59_000,
        ),
      ];
      const hidden = [
        entry("e-last-week", "u-ana", week - 1, 20 * HOUR),
        entry("e-next-week", "u-bo", week + 7 * DAY, 20 * HOUR),
      ];
      for (const item of [...shown, ...hidden])
        await remember(db, clock.workspaceId, item);
      const names = new Map([
        ["u-ana", "Ana Day"],
        ["u-bo", "Bo Fay"],
      ]);
      for (const [userId, name] of names)
        await rename(db, clock.workspaceId, userId, name);
      const html = (
        await (await clock.sendComponent("/components/flagged")).text()
      ).replace(/\s+/g, " ");
      const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
      assert.match(
        text,
        new RegExp(
          `Entries longer than 10 hours, tagged long-entry, that start in the week of ${new Date(week).toISOString().slice(0, 10)} \\(UTC\\)\\.`,
        ),
      );
      // Longest first; each row has the person's name, the start minute, and the length in whole hours and minutes.
      const rows = [
        ...html.matchAll(
          /<li>(.*?) ?· (\d{4}-\d\d-\d\d \d\d:\d\d) UTC · (\d+) h (\d+) min<\/li>/g,
        ),
      ].map(([, name, start, h, min]) => [name, start, Number(h), Number(min)]);
      assert.deepEqual(
        rows,
        shown.map(({ userId, timeInterval: { start, end } }) => {
          const ms = Date.parse(end) - Date.parse(start);
          return [
            names.get(userId),
            start.slice(0, 16).replace("T", " "),
            Math.floor(ms / HOUR),
            Math.floor((ms % HOUR) / 60_000),
          ];
        }),
      );
    },
    now,
  );
}

const KEEP = "0000000000000000000000a1";
const PROJECT = "0000000000000000000000b1";
const LONG_TAG = "0000000000000000000000a2";

/**
 * Deliver a long and a short entry and compare every field of each entry in Clockify before and after: flagging
 * adds or removes only the long-entry tag and writes nothing else.
 */
function checkWrites(addon: CompiledAddon) {
  const base = (id: string, hours: number, tagIds: string[]) => ({
    id,
    userId: "000000000000000000000002",
    description: "Night shift",
    billable: true,
    projectId: PROJECT,
    taskId: null,
    tagIds,
    customFieldValues: [],
    type: "REGULAR",
    timeInterval: {
      start: "2026-12-14T08:00:00Z",
      end: new Date(
        Date.parse("2026-12-14T08:00:00Z") + hours * HOUR,
      ).toISOString(),
    },
  });
  return withAddon(
    addon,
    {
      projects: [
        {
          id: PROJECT,
          name: "Support",
          archived: false,
          public: true,
          billable: true,
          clientId: null,
          memberships: [],
          color: "#000000",
        },
      ],
      tags: [
        { id: KEEP, name: "keep" },
        { id: LONG_TAG, name: "long-entry" },
      ],
      entries: [
        base("0000000000000000000000e1", 11, [KEEP]),
        base("0000000000000000000000e2", 9, [KEEP, LONG_TAG]),
      ],
    } as Seed,
    async (clock, _db, errors) => {
      const entries = () =>
        (clock.state as unknown as { entries: Record<string, unknown>[] })
          .entries;
      // The twin seeds two short entries of its own; they are delivered too and must not change.
      const before = structuredClone(entries());
      for (const entry of before) {
        const response = await clock.sendWebhook("TIME_ENTRY_UPDATED", {
          ...entry,
          workspaceId: clock.workspaceId,
          isLocked: false,
          hourlyRate: null,
          costRate: null,
          customFieldValues: [],
        });
        assert.ok(
          response.ok,
          `delivery returned ${response.status}: ${errors.join("; ")}`,
        );
      }
      const after = new Map(entries().map((entry) => [entry.id, entry]));
      // The twin may give seeded records its own IDs: find the tags by name.
      const tagId = (name: string) =>
        (
          clock.state as unknown as { tags: { id: string; name: string }[] }
        ).tags.find((tag) => tag.name === name)?.id;
      const keep = tagId("keep");
      const long = tagId("long-entry");
      assert.ok(keep && long);
      // The 11 h entry gains the tag and the 9 h entry loses it; the twin's own entries keep theirs.
      const tags: Record<string, string[]> = {
        "0000000000000000000000e1": [keep, long],
        "0000000000000000000000e2": [keep],
      };
      for (const old of before) {
        const now = after.get(old.id);
        assert.ok(now, `${String(old.id)} is still in Clockify`);
        const { tagIds, ...rest } = now;
        assert.deepEqual(
          [...(tagIds as string[])].sort(),
          (tags[old.id as string] ?? (old.tagIds as string[])).sort(),
          `tags of ${String(old.id)}`,
        );
        // Every other field is what the user saved.
        for (const [field, value] of Object.entries(old)) {
          if (field === "tagIds") continue;
          if (field !== "timeInterval") {
            assert.deepEqual(rest[field], value, `${String(old.id)} ${field}`);
            continue;
          }
          // The same instants; a write may spell them differently and stamp the zone.
          const a = rest[field] as Record<string, string>;
          const b = value as Record<string, string>;
          for (const key of ["start", "end"])
            assert.equal(
              Date.parse(a[key]!),
              Date.parse(b[key]!),
              `${String(old.id)} ${key}`,
            );
          assert.equal(a.duration, b.duration, `${String(old.id)} duration`);
        }
      }
    },
  );
}

test("flagging adds or removes only the long-entry tag and leaves every other field as saved", () =>
  checkWrites(shipped));

test("the admin page shows this week's flagged entries with their user, start and length, longest first", () =>
  checkPage(shipped));

/** 2026-12-16 is a Wednesday and 2026-12-20 a Sunday of a week without a clock change. */
for (const [day, now] of [
  ["a Wednesday", "2026-12-16T12:00:00Z"],
  ["a Sunday", "2026-12-20T12:00:00Z"],
] as const)
  test(`the admin page shows the entries of the current week on ${day}`, () =>
    checkPage(shipped, Date.parse(now)));
