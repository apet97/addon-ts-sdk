import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { validateClockifyManifest } from "@apet97/clockify-addon-sdk";
import { LINK_HEADER, defineAddon } from "@apet97/clockify-addon-sdk/define";
import { serve } from "@apet97/clockify-addon-sdk/runtime/node";
import { createPostgresDatabase } from "@apet97/clockify-addon-sdk/stores/postgres";
import { createSqliteDatabase } from "@apet97/clockify-addon-sdk/stores/sqlite";
import { sql, type SqlDatabase } from "@apet97/clockify-addon-sdk/stores/sql";
import { refusalLog } from "@apet97/clockify-addon-sdk/testing";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { Pool } from "pg";
import expected from "../manifest.json" with { type: "json" };
import { addon } from "../src/generated/addon.js";
import { tokenCodec } from "../src/generated/codec.js";
import { approvalsStandIn } from "./approvals-stand-in.js";

export const stores = ["sqlite", "postgres"] as const;
export const ACME = "00000000000000000000c001";
export const BETA = "00000000000000000000c002";
const SITE = "00000000000000000000a001";
const APP = "00000000000000000000a002";
const INTERNAL = "00000000000000000000a003";
const OWNER = "0000000000000000000000b2";
const HOUR = 3_600_000;
const MONDAY = Date.parse("2026-12-07T00:00:00Z");

const validated = validateClockifyManifest(expected);
assert.ok(validated.ok);
const manifest = validated.value;

/** An approval request as Clockify lists it. */
export interface Approval {
  readonly id: string;
  readonly dateRange: { readonly start: string; readonly end: string };
  readonly owner: {
    readonly userId: string;
    readonly userName: string;
    readonly timeZone: string;
    readonly startOfWeek: string;
  };
  status: { state: string; updatedBy: string; updatedAt: string; note: string };
}

function entry(
  id: string,
  projectId: string,
  day: number,
  hours: number | null,
  description: string | null,
) {
  const start = MONDAY + day * 24 * HOUR + 9 * HOUR;
  return {
    id,
    description,
    userId: OWNER,
    projectId,
    billable: true,
    timeInterval: {
      start: new Date(start).toISOString(),
      end: hours === null ? null : new Date(start + hours * HOUR).toISOString(),
      duration: hours === null ? null : `PT${hours}H`,
    },
  };
}

function project(
  id: string,
  name: string,
  clientId: string,
  clientName: string,
) {
  return {
    id,
    name,
    clientId,
    clientName,
    color: "#03a9f4",
    archived: false,
    public: true,
  };
}

async function open(store: (typeof stores)[number]): Promise<{
  readonly db: SqlDatabase;
  readonly close: () => Promise<void>;
}> {
  if (store === "sqlite")
    return {
      db: createSqliteDatabase(":memory:"),
      close: () => Promise.resolve(),
    };
  const url = process.env.CLOCKIFY_TEST_POSTGRES_URL;
  assert.ok(url, "Set CLOCKIFY_TEST_POSTGRES_URL to a test database.");
  const pool = new Pool({ connectionString: url });
  const schema = "client_approval_" + crypto.randomUUID().replaceAll("-", "");
  await pool.query("CREATE SCHEMA " + schema);
  return {
    db: createPostgresDatabase(pool, { schema }),
    close: async () => {
      await pool.query("DROP SCHEMA " + schema + " CASCADE");
      await pool.end();
    },
  };
}

/**
 * Run the add-on in one store against an emulated workspace. Other User submitted the week of 7 December with
 * time for Acme, for Beta and for an internal project without a client. Acme's approver is Jane Doe, and beta
 * names the approver of Beta. without leaves out the time for Beta or for the internal project. now pins the
 * clock of the emulated Clockify, which seeds the submission at the start of that UTC day for the week before.
 * withoutScope installs the add-on without one scope of its manifest.
 */
export async function lab(
  t: TestContext,
  store: (typeof stores)[number],
  {
    beta = "",
    without = [],
    now = "2026-12-17T12:00:00Z",
    withoutScope,
  }: {
    readonly beta?: string;
    readonly without?: readonly ("beta" | "internal")[];
    readonly now?: string;
    readonly withoutScope?: string;
  } = {},
) {
  const { db, close } = await open(store);
  const clock = emulateAddon({
    manifest: {
      ...manifest,
      scopes: manifest.scopes?.filter((scope) => scope !== withoutScope),
    },
    role: "owner",
    now,
    seed: {
      clients: [
        { id: ACME, name: "Acme" },
        { id: BETA, name: "Beta" },
      ],
      projects: [
        project(SITE, "Acme <site>", ACME, "Acme"),
        project(APP, "Beta app", BETA, "Beta"),
        project(INTERNAL, "Internal", "", ""),
      ],
      entries: [
        entry("00000000000000000000e001", SITE, 0, 2, "Kick-off <b>call</b>"),
        entry("00000000000000000000e002", SITE, 1, 3, null),
        entry("00000000000000000000e005", SITE, 4, null, "Site review"),
        ...(without.includes("beta")
          ? []
          : [entry("00000000000000000000e003", APP, 2, 1, "Beta work")]),
        ...(without.includes("internal")
          ? []
          : [
              entry(
                "00000000000000000000e004",
                INTERNAL,
                3,
                4,
                "Internal work",
              ),
            ]),
      ],
    },
    handler: (request) =>
      fetch(server.url + request.url.slice(manifest.baseUrl.length), request),
  });
  t.after(() => clock.close());
  // Every request of the add-on passes here, also one of a transport: a request that the twin refuses gets a warning.
  Object.assign(clock, { fetch: refusalLog().watch(clock.fetch) });
  const standIn = approvalsStandIn(clock);
  const server = await serve(
    store === "sqlite"
      ? addon
      : // @ts-expect-error The spec fixes the store type to SQLite. The test runs the same handlers on PostgreSQL.
        defineAddon({ ...addon.definition, store }),
    {
      env: {},
      port: 0,
      publicOrigin: manifest.baseUrl,
      parentOrigin: "https://app.clockify.me",
      publicKey: clock.publicKeyPem,
      fetch: standIn.fetch,
      db,
      codec: tokenCodec(
        Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
          "base64",
        ),
      ),
      schedule: "manual",
      now: () => Date.now(),
    },
  );
  t.after(() => server.close());
  t.after(close);
  assert.ok((await clock.sendLifecycle("INSTALLED")).ok);
  const state = clock.state as unknown as {
    approvals: Approval[];
    entries: { id: string; description: string | null; projectId: string }[];
  };
  const request = state.approvals.at(0);
  assert.ok(request && request.owner.userId === OWNER);
  assert.equal(Date.parse(request.dateRange.start), MONDAY);

  async function action(path: string, body: unknown = {}) {
    const response = await clock.sendFromComponent(path, {
      method: "POST",
      body,
    });
    return {
      status: response.status,
      body: (await response.json()) as Record<string, unknown>,
    };
  }

  async function page(path: string) {
    const response = await clock.sendComponent(path);
    assert.equal(response.status, 200, path);
    return response.text();
  }

  function credential(link: string) {
    const url = new URL(link);
    assert.equal(url.origin + url.pathname, manifest.baseUrl + "/links/review");
    assert.equal(url.search, "");
    return new URLSearchParams(url.hash.slice(1)).get("link") ?? "";
  }

  const saved = await action("/actions/save", {
    [`client-${ACME}`]: "Jane Doe",
    [`client-${BETA}`]: beta,
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));

  return {
    clock,
    server,
    db,
    standIn,
    state,
    request,
    action,
    page,
    /** Send an approval event with the request as Clockify lists it now, or with an older status. */
    async deliver(
      event = "NEW_APPROVAL_REQUEST",
      key?: string,
      status: Partial<Approval["status"]> = {},
    ) {
      const { owner } = request;
      const response = await clock.sendWebhook(
        event,
        {
          id: request.id,
          workspaceId: clock.workspaceId,
          dateRange: request.dateRange,
          owner: {
            userId: owner.userId,
            userName: owner.userName,
            timezone: owner.timeZone,
            startOfWeek: owner.startOfWeek,
          },
          status: { ...request.status, ...status },
        },
        key === undefined ? {} : { idempotencyKey: key },
      );
      assert.ok(response.ok, `${event} returned ${response.status}`);
    },
    /** Submit the timesheet again, an hour after its last status change, and send the status event. */
    async resubmit() {
      request.status.state = "PENDING";
      request.status.updatedAt = new Date(
        Date.parse(request.status.updatedAt) + HOUR,
      ).toISOString();
      await this.deliver("APPROVAL_REQUEST_STATUS_UPDATED");
    },
    /** Send a time entry event about one of the submitted entries. */
    async touch(event: string, entryId: string, key?: string) {
      const changed = state.entries.find(({ id }) => id === entryId);
      assert.ok(changed);
      return clock.sendWebhook(
        event,
        {
          ...changed,
          isLocked: false,
          hourlyRate: null,
          costRate: null,
          customFieldValues: [],
        },
        key === undefined ? {} : { idempotencyKey: key },
      );
    },
    /** The links that the add-on page shows, by field label. */
    async links() {
      const html = await page("/components/reviews");
      return new Map(
        [
          ...html.matchAll(
            /<label for="(links-[^"]+)">([^<]+)<\/label>.*?<input id="\1"[^>]* value="([^"]+)"/g,
          ),
        ].map(([, , label = "", value = ""]) => [label, value]),
      );
    },
    /** Open a link as the link page script does. */
    async view(link: string) {
      return fetch(server.url + "/links/review", {
        headers: { [LINK_HEADER]: credential(link) },
      });
    },
    /** Open the link of one approver, by field label, and send a decision on it. */
    async answer(label: string, decision: string, note = "") {
      const link = (await this.links()).get(label) ?? "";
      assert.equal((await this.view(link)).status, 200, label);
      return this.decide(link, { decision, note });
    },
    /** Send a decision as the link page script does. */
    async decide(link: string, body: Readonly<Record<string, string>>) {
      return fetch(server.url + "/links/review", {
        method: "POST",
        headers: {
          [LINK_HEADER]: credential(link),
          origin: manifest.baseUrl,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });
    },
    /** The phase of each review, by client ID. */
    async phases() {
      const rows = await db.run(
        sql(
          "SELECT client_id, phase FROM reviews ORDER BY client_id, submitted_at",
        ),
      );
      return rows.map(
        ({ client_id, phase }) => `${String(client_id)}:${String(phase)}`,
      );
    },
    /** How often each event is in the audit trail. */
    async trail() {
      const rows = await db.run(
        sql("SELECT event, COUNT(*) AS n FROM audit GROUP BY event"),
      );
      return Object.fromEntries(
        rows.map(({ event, n }) => [String(event), Number(n)]),
      );
    },
    async count(table: "approvers" | "reviews" | "audit") {
      const rows = await db.run(sql(`SELECT COUNT(*) AS n FROM ${table}`));
      return Number(rows.at(0)?.n);
    },
  };
}
