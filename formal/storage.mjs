import { source, deferred, schedules } from "./harness.mjs";
const {
  InMemoryClockifyInstallationStore: MemoryStore,
  createClockifyAesGcmTokenCodec: aes,
  createRotatingClockifyTokenCodec: rotate,
  createClockifyInstallationWebhookTokenLookup: tokenLookup,
  wrapClockifyInstallationStoreWithEncryption: wrap,
} = source("clockify/clockify-installation-store");

const ids = { workspaceId: "W", addonId: "X" };
function row(who, installedAt) {
  return {
    ...ids,
    installedAt,
    asUser: "fixture",
    addonUserId: "fixture",
    apiUrl: "https://example.invalid",
    backendUrl: "https://backend.example.invalid",
    authToken: who,
    webhooks: [
      { path: "/item", webhookType: "ADDON", authToken: who + "-hook" },
    ],
  };
}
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
