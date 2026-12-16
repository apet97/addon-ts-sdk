import { source, deferred, schedules } from "./harness.mjs";
import { forEachStore, ids, installation as row } from "./databases.mjs";
const {
  InMemoryClockifyInstallationStore: MemoryStore,
  createClockifyAesGcmTokenCodec: aes,
  createRotatingClockifyTokenCodec: rotate,
  createClockifyInstallationWebhookTokenLookup: tokenLookup,
  wrapClockifyInstallationStoreWithEncryption: wrap,
} = source("clockify/clockify-installation-store");

const labelCodec = {
  encode: async (value) => "encoded-" + value,
  decode: async (value) => value.slice(8),
};

async function generationHistory(r, schedule, generationB, qualification) {
  const rows = { A: row("A", 1), B: row("B", generationB) };
  const pending = new Map(),
    saves = {};
  const backing = new MemoryStore();
  const encrypted = wrap(backing, {
    ...labelCodec,
    encode(value) {
      const gate = deferred();
      pending.set(value, gate);
      return gate.promise.then(() => labelCodec.encode(value));
    },
  });
  let latest = null;
  const steps = [];
  for (const action of schedule) {
    if (action === "delete") {
      steps.push("delete(" + (qualification ?? "unconditional") + ")");
      const expected = !latest
        ? "missing"
        : qualification === undefined || latest.installedAt === qualification
          ? "deleted"
          : "stale";
      const result = await encrypted.delete(
        qualification === undefined
          ? ids
          : { ...ids, installedAt: qualification },
      );
      r.equal("generation-qualified delete", steps, result, expected);
      if (expected === "deleted") latest = null;
    } else {
      const [who, stage] = action.split(" ");
      steps.push(who + " generation " + rows[who].installedAt + " " + stage);
      if (stage === "save") saves[who] = encrypted.save(rows[who]);
      if (stage === "installation-encoded") {
        pending.get(who).resolve();
        await new Promise((resolve) => setImmediate(resolve));
      }
      if (stage === "webhook-encoded") {
        pending.get(who + "-hook").resolve();
        await saves[who];
        if (!latest || latest.installedAt <= rows[who].installedAt)
          latest = rows[who];
      }
    }
    const actual = await backing.load(ids.workspaceId, ids.addonId);
    r.equal(
      "stored generation and credentials",
      steps,
      actual && [
        actual.installedAt,
        actual.authToken,
        actual.webhooks?.[0]?.authToken,
      ],
      latest && [
        latest.installedAt,
        "encoded-" + latest.authToken,
        "encoded-" + latest.webhooks[0].authToken,
      ],
    );
  }
  r.count("generation histories");
}

export async function run(r) {
  const lanes = ["A", "B"].map((who) =>
    ["save", "installation-encoded", "webhook-encoded"].map(
      (stage) => who + " " + stage,
    ),
  );
  for (const order of schedules(...lanes, ["delete"])) {
    for (const gen of [1, 2])
      for (const qualification of [undefined, 0, 1, 2]) {
        await generationHistory(r, order, gen, qualification);
      }
  }

  const backing = new MemoryStore();
  const gate = deferred();
  const issued = new Set();
  const input = row("sample", 1);
  const writer = wrap(
    {
      save(record) {
        r.equal(
          "every persisted webhook value was encoded",
          [
            "start encrypted save",
            "unset caller's webhooks while encoding",
            "observe backing save",
          ],
          [
            record.webhooks?.map((hook) => hook.authToken),
            issued.has(record.webhooks?.[0]?.authToken),
          ],
          [["encoded-sample-hook"], true],
        );
        return backing.save(record);
      },
    },
    {
      async encode(value) {
        await gate.promise;
        const encoded = await labelCodec.encode(value);
        issued.add(encoded);
        return encoded;
      },
    },
  );
  const saving = writer.save(input);
  input.webhooks[0].authToken = "changed";
  input.webhooks = undefined;
  gate.resolve();
  await saving;

  const stored = new MemoryStore();
  const valid = wrap(stored, labelCodec);
  await valid.save(row("sample", 1));
  const intact = await stored.load("W", "X");
  const reader = wrap({ load: async () => intact }, labelCodec);
  for (const [workspace, addon] of [
    ["W", "X"],
    ["other", "X"],
    ["W", "other"],
  ]) {
    const matched = workspace === "W" && addon === "X";
    r.equal(
      matched
        ? "matching row loads"
        : "loaded row matches requested " +
            (workspace !== "W" ? "workspace" : "add-on"),
      [
        "load(" + workspace + ", " + addon + ")",
        "backing store returns intact W/X row",
      ],
      (await reader.load(workspace, addon)) !== null,
      matched,
    );
  }

  const key = (
    length = 256,
    usages = ["encrypt", "decrypt"],
    name = "AES-GCM",
  ) => crypto.subtle.generateKey({ name, length }, false, usages);
  for (const length of [128, 192, 256]) {
    const codec = aes(await key(length));
    r.equal(
      "supported AES key round trip",
      ["key length " + length],
      await codec
        .decode(await codec.encode("fixture", "key check"), "key check")
        .catch((error) => error.message),
      "fixture",
    );
  }
  for (const invalid of [
    await key(128, ["encrypt"]),
    await key(128, ["decrypt"]),
    await key(256, ["encrypt", "decrypt"], "AES-CBC"),
  ]) {
    let rejected = false;
    try {
      aes(invalid);
    } catch {
      rejected = true;
    }
    r.equal(
      "invalid AES key rejected at setup",
      [invalid.algorithm.name + " " + invalid.usages],
      rejected,
      true,
    );
  }
  const oldKey = await key();
  const current = aes(await key(), { keyId: "current" }),
    old = aes(oldKey, { keyId: "old" });
  await forEachStore(r, async (pair) => {
    await installationOrders(r, pair, current);
    await settingsRaces(r, pair);
    if (pair.first.db) await migrationBoundaries(r, pair);
  });
  const attempts = [];
  const observe = (codec, name) => ({
    ...codec,
    decode(value, context) {
      attempts.push(name);
      return codec.decode(value, context);
    },
  });
  const rotating = rotate(observe(current, "new"), observe(old, "old"));
  for (const [property, encoder, decoder, order] of [
    ["writes use new AES key", rotating, current, []],
    ["new envelopes decode", current, rotating, ["new"]],
    ["old envelopes decode", old, rotating, ["new", "old"]],
  ]) {
    attempts.length = 0;
    const value = await decoder
      .decode(await encoder.encode("fixture", "context"), "context")
      .catch(() => null);
    r.equal(
      property,
      ["encode fixture", "decode envelope"],
      [value, [...attempts]],
      ["fixture", order],
    );
  }
  const fixture = row("fixture", 1);
  const sealed = new MemoryStore();
  const encrypted = wrap(sealed, rotating);
  await encrypted.save(fixture);
  const original = await sealed.load("W", "X");
  r.equal(
    "intact v2 row decodes",
    ["save and reload W/X"],
    [
      original.authToken.startsWith("enc:v2:current:"),
      original.webhooks[0].authToken.startsWith("enc:v2:current:"),
      await encrypted.load("W", "X"),
    ],
    [true, true, fixture],
  );
  for (const [field, value] of [
    ["installedAt", 2],
    ["backendUrl", "https://other.invalid"],
    ["backendUrl", undefined],
  ]) {
    const reader = wrap(
      { load: async () => ({ ...original, [field]: value }) },
      rotating,
    );
    r.equal(
      "v2 authenticates " + field,
      ["edit " + field + " to " + value, "load W/X"],
      await reader.load("W", "X"),
      null,
    );
  }
  const parts = original.authToken.split(":");
  const bytes = Buffer.from(parts.at(-1), "base64");
  bytes[0] ^= 1;
  parts[parts.length - 1] = bytes.toString("base64");
  const corrupted = wrap(
    { load: async () => ({ ...original, authToken: parts.join(":") }) },
    rotating,
    () => {
      throw Error("fixture observer");
    },
  );
  r.equal(
    "corrupt envelope fails closed",
    ["flip ciphertext bit", "load damaged row"],
    await corrupted.load("W", "X"),
    null,
  );

  const legacy = row("legacy", 0);
  delete legacy.backendUrl;
  async function legacyToken(token) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const bytes = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      oldKey,
      new TextEncoder().encode(token),
    );
    return [
      "enc",
      "v1",
      Buffer.from(iv).toString("base64"),
      Buffer.from(bytes).toString("base64"),
    ].join(":");
  }
  const legacyRow = structuredClone(legacy);
  legacyRow.authToken = await legacyToken(legacy.authToken);
  legacyRow.webhooks[0].authToken = await legacyToken(
    legacy.webhooks[0].authToken,
  );
  r.equal(
    "pre-v2 installation and webhook decode",
    ["read legacy row through rotating wrapper"],
    await wrap({ load: async () => legacyRow }, rotating).load("W", "X"),
    legacy,
  );

  const baseUrl = "https://mount.invalid/app/";
  for (const [route, storedPath, match] of [
    ["item", "/app//item/", true],
    ["/app/item/", "https://mount.invalid/app/item?query=1", true],
    ["/", "/app", true],
    ["/app/item", "/application/item", false],
    ["/item", "/other", false],
  ]) {
    const record = {
      ...fixture,
      webhooks: [{ ...fixture.webhooks[0], path: storedPath }],
    };
    for (const identity of [
      ids,
      { ...ids, workspaceId: "other" },
      { ...ids, addonId: "other" },
    ]) {
      const loads = [];
      const lookup = tokenLookup(
        {
          load: async (...pair) => {
            loads.push(pair);
            return record;
          },
        },
        route,
        { baseUrl },
      );
      r.equal(
        "installation lookup normalizes scoped route",
        [route, storedPath, JSON.stringify(identity)],
        [await lookup(identity), loads],
        [
          match && identity === ids ? "fixture-hook" : undefined,
          [[identity.workspaceId, identity.addonId]],
        ],
      );
    }
  }
}

async function installationOrders(r, { dialect, first, second }, codec) {
  const a = wrap(first.installations, codec);
  const b = wrap(second.installations, codec);
  for (const order of schedules(["A"], ["B"], ["delete"])) {
    for (const generation of [1, 2]) {
      for (const installedAt of [undefined, 0, 1, 2]) {
        const steps = [
          dialect,
          "B generation " + generation,
          "delete generation " + (installedAt ?? "any"),
        ];
        let expected = null;
        for (const action of order) {
          steps.push(action);
          if (action === "delete") {
            const result = !expected
              ? "missing"
              : installedAt === undefined ||
                  installedAt === expected.installedAt
                ? "deleted"
                : "stale";
            r.equal(
              "conditional and unconditional deletion",
              steps,
              await b.delete({ ...ids, installedAt }),
              result,
            );
            if (result === "deleted") expected = null;
          } else {
            const record = row(action, action === "A" ? 1 : generation);
            await (action === "A" ? a : b).save(record);
            if (!expected || expected.installedAt <= record.installedAt)
              expected = record;
          }
          const raw = await second.installations.load("W", "X");
          if (expected) {
            r.equal(
              "both credentials sealed at rest",
              steps,
              [raw?.authToken, raw?.webhooks?.[0]?.authToken].map((value) =>
                value?.startsWith("enc:v2:current:"),
              ),
              [true, true],
            );
          }
          r.equal(
            "encrypted generation visible on peer",
            steps,
            await (action === "A" ? b : a).load("W", "X"),
            expected,
          );
        }
        await a.delete(ids);
        r.count("encrypted store histories");
      }
    }
  }
}

async function settingsRaces(r, { dialect, first, second }) {
  const { installations, settings } = first;
  const other = second.installations;
  const read = () => second.settings.load("W", "X");
  const input = {
    ...ids,
    expectedGeneration: crypto.randomUUID(),
    expectedRevision: 0,
    values: { items: ["A"] },
  };
  const missing = { ok: false, reason: "missing-installation" };
  const conflict = { ok: false, reason: "revision-conflict" };
  r.equal(
    "settings require installation",
    [dialect, "save before install"],
    await settings.save(input),
    missing,
  );
  await installations.save(row("A", 2));
  const initial = await read();
  input.expectedGeneration = initial.generation;
  r.equal(
    "an installed workspace has a generation before its first save",
    [dialect, "install"],
    [
      initial.revision,
      initial.values,
      /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(
        initial.generation,
      ),
    ],
    [0, {}, true],
  );
  await other.setStatus("W", "X", "INACTIVE");
  for (const generation of [1, 2, 3]) {
    await installations.save(row("B", generation));
    r.equal(
      "only newer generation reactivates",
      [dialect, "inactive at 2", "save " + generation],
      await other.getStatus("W", "X"),
      generation === 3 ? "ACTIVE" : "INACTIVE",
    );
  }
  for (const expectedRevision of [0, 1, 2]) {
    const attempts = [first, second].map(({ settings }, index) => ({
      settings,
      values: { items: [index, expectedRevision] },
    }));
    const results = await Promise.all(
      attempts.map(({ settings, values }) =>
        settings.save({
          ...ids,
          expectedGeneration: initial.generation,
          expectedRevision,
          values,
        }),
      ),
    );
    const winners = results.flatMap((result, i) => (result.ok ? [i] : []));
    const revision = expectedRevision + 1;
    const steps = [dialect, "two writers at revision " + expectedRevision];
    r.equal("exactly one settings CAS succeeds", steps, winners.length, 1);
    const winner = winners[0] ?? 0;
    r.equal(
      "loser sees revision conflict",
      steps,
      [results[winner], results[1 - winner]],
      [{ ok: true, revision }, conflict],
    );
    attempts[winner].values.items[0] = -1;
    const copy = await read();
    if (copy) copy.values.items[0] = -2;
    r.equal("settings CAS stores an isolated snapshot", steps, await read(), {
      generation: initial.generation,
      revision,
      values: { items: [winner, expectedRevision] },
    });
    r.equal(
      "stale settings CAS fails",
      steps,
      await settings.save(input),
      conflict,
    );
    r.count("settings races");
  }
  await other.delete(ids);
  r.equal(
    "installation deletion clears settings",
    [dialect, "delete", "load", "CAS"],
    [await read(), await settings.save({ ...input, expectedRevision: 3 })],
    [null, missing],
  );
  await installations.save(row("new", 3));
  const next = await read();
  const write = { ...input, expectedGeneration: next.generation };
  r.equal(
    "reinstall rejects stale first writes and stale matching revisions",
    [
      dialect,
      "reinstall at same timestamp",
      "old initial save",
      "new initial save",
      "old revision one",
    ],
    [
      next.generation !== initial.generation,
      await settings.save(input),
      await settings.save(write),
      await second.settings.save({
        ...input,
        expectedRevision: 1,
        values: { items: ["old"] },
      }),
      await read(),
    ],
    [
      true,
      conflict,
      { ok: true, revision: 1 },
      conflict,
      { generation: next.generation, revision: 1, values: input.values },
    ],
  );
}

async function migrationBoundaries(r, { dialect, first: { db }, second }) {
  const { sql, migrate, sqlInt } = source("stores/sql");
  const namespace = "single_statement";
  const bad = {
    sql: "CREATE TABLE checks (k TEXT); /* ; */ CREATE INDEX checks_k ON checks(k)",
    params: [],
  };
  const plan = (statement) => ({
    namespace,
    migrations: [{ version: 1, statements: [statement] }],
  });
  for (const op of [
    () => migrate(db, plan(bad.sql)),
    () => migrate(db, plan(bad)),
    () => db.run(bad),
    () => db.atomic([bad]),
  ]) {
    const result = await op().then(
      () => "accepted",
      (error) =>
        /one SQL statement/.test(error.message) ? "refused" : error.message,
    );
    r.equal(
      "one statement per SQL element",
      [dialect, "reject trailing DDL"],
      result,
      "refused",
    );
    r.count("multi-statement refusals");
  }
  const versions = await migrate(
    second.db,
    plan("CREATE TABLE checks (k TEXT DEFAULT 'a;''b' /* ; */);"),
  );
  const rows = await db.run(
    sql("INSERT INTO checks DEFAULT VALUES RETURNING k"),
  );
  r.equal(
    "rejected SQL cannot mark a migration applied",
    [dialect, "retry valid version"],
    [versions, rows[0]?.k],
    [[1], "a;'b"],
  );
  for (const n of [-1n, 0n, 9007199254740991n, 9007199254740992n]) {
    let actual;
    try {
      actual = sqlInt(n, "n");
    } catch {
      actual = "refused";
    }
    r.equal(
      "database integers stay in the safe range",
      [dialect, String(n)],
      actual,
      n > 9007199254740991n ? "refused" : Number(n),
    );
  }
}
