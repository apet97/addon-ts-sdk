import assert from "node:assert/strict";
import { createRequire } from "node:module";
import {
  buildInstalledPayload,
  createTestWebhookRequest,
  generateTestKeys,
  signTestToken,
} from "@apet97/clockify-addon-sdk/testing";

const require = createRequire(import.meta.url);
const common = {
  core: require("@apet97/clockify-addon-sdk"),
  adapters: require("@apet97/clockify-addon-sdk/adapters"),
  bridge: require("@apet97/clockify-addon-sdk/clockify115"),
  define: require("@apet97/clockify-addon-sdk/define"),
  jobs: require("@apet97/clockify-addon-sdk/jobs"),
  node: require("@apet97/clockify-addon-sdk/runtime/node"),
  sqlite: require("@apet97/clockify-addon-sdk/stores/sqlite"),
  peer: require("@apet97/clockify115-sdk/errors"),
};
const esm = {
  core: await import("@apet97/clockify-addon-sdk"),
  adapters: await import("@apet97/clockify-addon-sdk/adapters"),
  bridge: await import("@apet97/clockify-addon-sdk/clockify115"),
  define: await import("@apet97/clockify-addon-sdk/define"),
  jobs: await import("@apet97/clockify-addon-sdk/jobs"),
  node: await import("@apet97/clockify-addon-sdk/runtime/node"),
  sqlite: await import("@apet97/clockify-addon-sdk/stores/sqlite"),
  peer: await import("@apet97/clockify115-sdk/errors"),
};

const definition = { key: "mixed", name: "Mixed runtime" };
const ids = { workspaceId: "a12345678901234567890123", addonId: "addon" };
const keys = await generateTestKeys();
const options = {
  publicKey: keys.publicKey,
  publicOrigin: "https://addon.example",
  parentOrigin: "https://app.clockify.me",
};
const token = await signTestToken(keys.privateKey, definition.key, {
  ...ids,
  user: "viewer",
  backendUrl: "https://api.clockify.me/api",
  reportsUrl: "https://reports.api.clockify.me",
});
const installation = { ...buildInstalledPayload(ids), installedAt: 1 };

async function admission(source, target) {
  const compiled = source.define.defineAddon({
    ...definition,
    jobs: { sync: { run: () => assert.fail("unexpected job dispatch") } },
  });
  const app = await target.node.serve(compiled, {
    ...options,
    env: {},
    listener: false,
    allowEphemeralStorage: true,
    jobOptions: { shutdownWaitMs: 20 },
  });
  const { stores, jobs } = app.addon;
  const { db } = stores;
  const { atomic } = db;
  const probe = target.sqlite.sql("SELECT 1 AS ok");
  const paused = Promise.withResolvers();
  const resume = Promise.withResolvers();
  await stores.installations.save(installation);
  db.atomic = async (batch) => {
    if (batch.some((q) => q.sql.includes("INSERT INTO clockify_job_receipts"))) {
      paused.resolve();
      await resume.promise;
    }
    return atomic(batch);
  };
  const service = jobs.forInstallation(ids, () => assert.fail("unexpected binding"));
  const start = service.start("sync", { subjectId: "task" });
  try {
    await Promise.race([paused.promise, start]);
    const error = await app.close().catch((error) => error);
    assert(error instanceof target.jobs.JobAdmissionTimeoutError);
    assert(error instanceof source.jobs.JobAdmissionTimeoutError);
    assert.equal((await db.run(probe))[0].ok, 1);
    resume.resolve();
    assert.equal((await start).reason, "shutting-down");
    await error.settled;
    await assert.rejects(db.run(probe), /not open/);
  } finally {
    resume.resolve();
    await Promise.allSettled([start, app.close()]);
  }
}

async function deliveries(source, target) {
  let time = 0;
  const stores = await source.sqlite.createSqliteClockifyStores(":memory:", { now: () => time });
  const handlers = ["once", "reconcile"].map((mode) => ({
    mode,
    path: "/hooks/" + mode,
    events: "NEW_TAG",
    key: () => "tag",
    handler: () => assert.fail("expired delivery ran"),
  }));
  const compiled = target.define.defineAddon({ ...definition, webhooks: handlers });
  const app = await compiled.instantiate({ ...options, stores, webhookLeaseMs: 10 });
  try {
    await stores.installations.save({
      ...installation,
      webhooks: handlers.map(({ path }) => ({ path, webhookType: "ADDON", authToken: token })),
    });
    const { run, atomic } = stores.db;
    stores.db.run = async (query) => {
      const rows = await run(query);
      if (query.sql.startsWith("INSERT INTO clockify_installation_webhook_leases")) time += 10;
      return rows;
    };
    stores.db.atomic = async (batch) => {
      const rows = await atomic(batch);
      time += 10;
      return rows;
    };
    for (const { path } of handlers) {
      const request = createTestWebhookRequest(
        token,
        "NEW_TAG",
        {
          id: "tag",
          name: "Audit",
          workspaceId: ids.workspaceId,
          userId: "viewer",
        },
        { path },
      );
      assert.equal((await app.handle(request)).status, 503);
    }
  } finally {
    await app.shutdown();
    stores.close();
  }
}

async function types(source, target) {
  for (const [entry, name, ...args] of [
    ["core", "ValidationException", "test"],
    ["core", "IllegalArgumentException", "test"],
    ["core", "ClockifyManifestValidationError", []],
    ["core", "ClockifyAddonHttpError", 409, ""],
    ["jobs", "JobFenceError", "lost-lease"],
    ["jobs", "JobRepairPendingError"],
    ["sqlite", "WebhookLeaseExpiredError"],
    ["define", "AddonDefinitionError"],
    ["bridge", "BridgeGuardError"],
    ["adapters", "InvalidRequestTargetError", "bad"],
    ["adapters", "InvalidContentLengthError", "bad"],
    ["adapters", "PayloadTooLargeError", 10],
  ]) {
    const from = source[entry][name];
    const to = target[entry][name];
    assert.notEqual(from, to);
    const error = new from(...args);
    assert(error instanceof to, name);
    const tag = Symbol.for("@apet97/clockify-addon-sdk/" + name);
    assert.equal(error[tag], true);
    assert(!({ [tag]: true } instanceof to));
    assert(!(from.prototype instanceof to));
    assert(!(Object.assign(new Error(), { name }) instanceof to));
    class Child extends to {}
    assert(!(error instanceof Child));
    const child = new Child(...args);
    assert(child instanceof Child);
    assert(child instanceof from);
  }
  const parser = new source.core.ClockifySignatureParser(definition.key, keys.publicKey);
  assert(parser instanceof target.core.ClockifySignatureParser);
  const bridge = await target.bridge.createClockifyBridgeClient({
    parser,
    parentOrigin: options.parentOrigin,
    tokenSource: { kind: "viewer", componentToken: token },
    scopes: ["WORKSPACE_READ"],
    allowedOperations: ["workspaces.get"],
    fetch: async () => new Response(null, { status: 206 }),
  });
  const incomplete = await bridge.workspace.workspaces.get().catch((error) => error);
  assert.deepEqual(await source.bridge.classifyClockifyFailure(incomplete), { kind: "incomplete" });
  const partial = new source.peer.PartialOperationError("partial", {
    entity: "tag",
    applied: ["update"],
    failed: "read-back",
  });
  assert(partial instanceof target.peer.PartialOperationError);
  assert.deepEqual(await target.bridge.classifyClockifyFailure(partial), { kind: "incomplete" });
}

for (const [source, target] of [
  [common, esm],
  [esm, common],
]) {
  await admission(source, target);
  await deliveries(source, target);
  await types(source, target);
}
