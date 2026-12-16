import {
  ADDON_SCOPE_OPERATIONS as operations,
  operationsForScopes,
} from "@apet97/clockify115-sdk/addon-scopes";
import {
  parsePaymentId,
  parseReceiptFileId,
  parseId,
} from "@apet97/clockify115-sdk/domain";
import { findOperation } from "@apet97/clockify115-sdk/operations";
import { source } from "./harness.mjs";

const {
  BridgeGuardError,
  compileManifestScopeGuard,
  createBridgeGuard,
  createClockifyBridgeClient,
  serviceOrigins,
} = source("clockify115/index");
const { generateTestKeys, signTestToken } = source("testing/index");
const { ClockifySignatureParser } = source(
  "clockify/clockify-signature-parser",
);

const workspaceId = "a12345678901234567890123";
const entityId = parseId("project", "b12345678901234567890123");
const paymentId = parsePaymentId("Z12345678901234567890123");
const receiptKey = parseReceiptFileId("abcdef.ghijklmnop_-" + "x".repeat(20));
const parentOrigin = "https://app.clockify.me";
const globalServices = {
  workspaceId,
  parentOrigin,
  backendUrl: "https://api.clockify.me/api",
  reportsUrl: "https://reports.api.clockify.me",
  ptoUrl: "https://pto.api.clockify.me",
};
const origins = serviceOrigins(globalServices);

function originMatrix(r) {
  const regional = ["euc1", "use2", "euw2", "apse2"];
  const shared = (origin, parent = parentOrigin) => ({
    workspaceId,
    parentOrigin: parent,
    backendUrl: origin + "/api",
    reportsUrl: origin + "/report",
    ptoUrl: origin + "/pto",
  });
  const profiles = [
    { kind: "global", input: globalServices },
    ...regional.map((region) => ({
      kind: "regional",
      region,
      input: shared("https://" + region + ".clockify.me"),
    })),
    ...[
      "https://developer.clockify.me",
      "http://localhost:8100",
      "http://127.0.0.1:8100",
    ].map((origin) => ({
      kind: "developer",
      input: shared(origin, origin),
      options: {
        developer: true,
        developerWorkspaceId: workspaceId,
        ...(origin.startsWith("http:") && { localEmulatorOrigin: origin }),
      },
    })),
  ];
  for (const { kind, region, input, options } of profiles) {
    const expected = {
      kind,
      ...(region && { region }),
      parent: input.parentOrigin,
      api: input.backendUrl + "/v1",
      reports: input.reportsUrl + "/v1",
      pto: input.ptoUrl + "/v1",
    };
    const steps = [input.backendUrl];
    r.equal(
      "normalized service origins",
      steps,
      serviceOrigins(input, options),
      expected,
    );
    for (const { input: reports } of profiles)
      for (const { input: pto } of profiles) {
        const reportsUrl = reports.reportsUrl,
          ptoUrl = pto.ptoUrl;
        const allowed =
          reports === input &&
          (pto === input || (kind === "regional" && pto === globalServices));
        let accepted = false;
        try {
          serviceOrigins({ ...input, reportsUrl, ptoUrl }, options);
          accepted = true;
        } catch (error) {
          if (!(error instanceof TypeError)) throw error;
        }
        r.equal(
          "service region and developer pin",
          [...steps, reportsUrl, ptoUrl],
          accepted,
          allowed,
        );
        r.count("origin combinations");
      }
    for (const field of [
      "backendUrl",
      "reportsUrl",
      "ptoUrl",
      "parentOrigin",
    ]) {
      for (const suffix of ["?", "#", "/../other"]) {
        let accepted = true;
        try {
          serviceOrigins({ ...input, [field]: input[field] + suffix }, options);
        } catch (error) {
          if (!(error instanceof TypeError)) throw error;
          accepted = false;
        }
        r.equal(
          "service address is canonical",
          [...steps, field + suffix],
          accepted,
          false,
        );
      }
    }
    if (options) {
      for (const pin of [
        { ...options, developer: false },
        { ...options, developerWorkspaceId: "other" },
      ]) {
        let accepted = true;
        try {
          serviceOrigins(input, pin);
        } catch (error) {
          if (!(error instanceof TypeError)) throw error;
          accepted = false;
        }
        r.equal(
          "developer mode and workspace required",
          [...steps, JSON.stringify(pin)],
          accepted,
          false,
        );
      }
    }
  }
}

async function tokenMatrix(r) {
  const key = "formal-bridge";
  const keys = await generateTestKeys();
  const parser = new ClockifySignatureParser(key, keys.publicKey);
  const claims = { ...globalServices, addonId: "addon", user: "viewer" };
  for (const kind of ["installation", "viewer"]) {
    for (const expiry of ["valid", "expired", "omitted"]) {
      for (const variant of [
        "valid",
        "missing user",
        "wrong workspace",
        "wrong add-on",
        "wrong subject",
        "missing reports",
        "wrong service",
      ]) {
        const payload = { ...claims };
        if (variant === "missing user") delete payload.user;
        if (variant === "missing reports") delete payload.reportsUrl;
        if (variant === "wrong service")
          payload.backendUrl = "https://elsewhere.invalid/api";
        const token = await signTestToken(
          keys.privateKey,
          variant === "wrong subject" ? "other" : key,
          payload,
          {
            includeExpiration: expiry !== "omitted",
            expiresIn: expiry === "expired" ? "-1h" : "1h",
          },
        );
        const record = {
          workspaceId,
          addonId: claims.addonId,
          addonUserId: claims.user,
          authToken: token,
          installedAt: 1,
          asUser: "owner",
          apiUrl: "https://ignored.invalid",
          backendUrl: "https://ignored.invalid/api",
        };
        const tokenSource =
          kind === "viewer"
            ? { kind, componentToken: token }
            : { kind, record };
        const allowed =
          (expiry === "valid" ||
            (expiry === "omitted" && kind === "installation")) &&
          (variant === "valid" ||
            (variant === "missing user" && kind === "installation"));
        const calls = [];
        const client = await createClockifyBridgeClient({
          parser,
          tokenSource,
          parentOrigin,
          scopes: ["WORKSPACE_READ"],
          allowedOperations: ["workspaces.get"],
          expectedWorkspaceId:
            variant === "wrong workspace" ? "other" : workspaceId,
          expectedAddonId:
            variant === "wrong add-on" ? "other" : claims.addonId,
          fetch: async (req) => {
            calls.push([
              req.url,
              req.headers.get("x-addon-token") === token,
              req.headers.has("authorization"),
              req.headers.has("x-api-key"),
            ]);
            return Response.json({ id: workspaceId });
          },
        }).catch(() => null);
        const steps = [kind, expiry, variant];
        r.equal("TokenSource verification profile", steps, !!client, allowed);
        if (client) {
          r.equal(
            "verified identity and signed origins",
            steps,
            [client.userId, client.addonId, client.workspaceId, client.origins],
            [claims.user, claims.addonId, workspaceId, origins],
          );
          await client.workspace.workspaces.get();
        }
        r.equal(
          "only selected credential reaches transport",
          steps,
          calls,
          allowed
            ? [[origins.api + "/workspaces/" + workspaceId, true, false, false]]
            : [],
        );
        r.count("signed source cases");
      }
    }
  }
}

function concretePaths(row) {
  const schema = findOperation(row.operation).input.properties.path?.properties;
  let paths = [row.path];
  for (const [placeholder, name] of row.path.matchAll(/\{(\w+)\}/g)) {
    const field = schema?.[name];
    const values = field?.enum ??
      {
        workspaceId: [workspaceId],
        paymentId: [entityId, paymentId],
        fileId: [receiptKey, parseReceiptFileId("a.".repeat(19) + "Z")],
        order: [field?.minimum, 1000000000000000, Number.MAX_SAFE_INTEGER],
      }[name] ?? [entityId];
    paths = paths.flatMap((path) =>
      values.map((value) => path.replace(placeholder, value)),
    );
  }
  return paths;
}

async function checkRoutes(r, guard, scope, allowed, rows) {
  const trace = [];
  const send = createBridgeGuard({
    workspaceId,
    origins,
    scopeGuard: guard,
    writeFence: async () => {
      trace.push("fence");
      await Promise.resolve();
      trace.push("ready");
    },
    fetch: async () => {
      trace.push("dispatch");
      return new Response(null, { status: 204 });
    },
  });
  for (const row of rows) {
    const { service, method, operation } = row;
    const permitted = allowed.has(operation);
    const write = findOperation(operation).effect !== "read";
    r.equal(
      "operation membership",
      [scope, operation],
      guard.allows(operation),
      permitted,
    );
    for (const path of concretePaths(row)) {
      const steps = [scope, operation, method + " " + path];
      const address =
        (service === "regular" ? origins.api : origins.reports) + path;
      trace.length = 0;
      let match = null,
        status = null;
      try {
        match = guard.match(service, method, path, workspaceId);
      } catch (error) {
        if (!(error instanceof BridgeGuardError)) throw error;
      }
      try {
        status = (await send(address, { method })).status;
      } catch (error) {
        if (!(error instanceof BridgeGuardError)) throw error;
      }
      r.equal(
        "route agrees with peer operation and effect",
        steps,
        match,
        permitted ? { operation, write } : null,
      );
      r.equal(
        "fence completes only before permitted writes",
        steps,
        [status, [...trace]],
        permitted
          ? [204, write ? ["fence", "ready", "dispatch"] : ["dispatch"]]
          : [null, []],
      );
      r.count("route cases");
      if (permitted) r.count(write ? "writes" : "reads");
    }
  }
}

async function catalog(r) {
  const scopes = catalogScopes();
  r.bounds.operations = operations.length;
  r.bounds.scopes = scopes.length;
  for (const selection of [[], ...scopes.map((scope) => [scope]), scopes]) {
    const label =
      selection.length > 1 ? "all scopes" : (selection[0] ?? "no scopes");
    const expected = operationsForScopes(selection).map((row) => row.operation);
    const sync = compileManifestScopeGuard({ scopes: selection, operations });
    const lazy = await compileManifestScopeGuard({ scopes: selection });
    for (const guard of [sync, lazy])
      r.equal(
        "operationsForScopes agreement",
        [label],
        guard.allowedOperations,
        expected,
      );
    await checkRoutes(r, lazy, label, new Set(expected), operations);
  }
  for (const row of operations) {
    const { operation, addonScope, service } = row;
    const input = { scopes: [], operations, allowedOperations: [operation] };
    let denied = false;
    try {
      compileManifestScopeGuard(input);
    } catch (error) {
      if (!(error instanceof BridgeGuardError)) throw error;
      denied = true;
    }
    r.equal(
      "named operations require scope or explicit opt-in",
      [operation],
      denied,
      true,
    );
    if (addonScope.status !== "unverified" || service === "audit") continue;
    const guard = compileManifestScopeGuard({
      ...input,
      acceptUnverifiedOperations: [operation],
    });
    await checkRoutes(r, guard, "explicit opt-in", new Set([operation]), [row]);
  }
  const guard = await compileManifestScopeGuard({ scopes });
  let dispatches = 0;
  const refused = new Error("lease lost");
  const send = createBridgeGuard({
    workspaceId,
    origins,
    scopeGuard: guard,
    writeFence: async () => {
      throw refused;
    },
    fetch: async () => {
      dispatches++;
      return new Response();
    },
  });
  for (const row of operationsForScopes(scopes)) {
    if (findOperation(row.operation).effect === "read") continue;
    const base = row.service === "regular" ? origins.api : origins.reports;
    const rejected = await send(base + concretePaths(row)[0], {
      method: row.method,
    }).then(
      () => false,
      (error) => error === refused,
    );
    r.equal(
      "failed write fence prevents dispatch",
      [row.operation],
      [rejected, dispatches],
      [true, 0],
    );
  }
}

function catalogScopes() {
  return [
    ...new Set(
      operations.flatMap(({ addonScope }) =>
        "scope" in addonScope ? [addonScope.scope] : [],
      ),
    ),
  ];
}

function invalidParameters(r) {
  const scopes = catalogScopes();
  const guard = compileManifestScopeGuard({ scopes, operations });
  for (const row of operationsForScopes(scopes)) {
    const { operation, service, method } = row;
    const valid = concretePaths(row)[0].split("/");
    const template = row.path.split("/");
    for (const [index, part] of template.entries()) {
      if (!part.startsWith("{")) continue;
      const field =
        findOperation(operation).input.properties.path?.properties?.[
          part.slice(1, -1)
        ];
      const wrong = [
        "",
        "/",
        "a/b",
        "%2f",
        "%2F",
        "{id}",
        ".",
        "..",
        "../..",
        "x".repeat(23) + "_",
        "a".repeat(37) + "..",
      ];
      if (part === "{order}")
        wrong.push("0", "01", "-1", "1.5", "9007199254740992", entityId);
      else wrong.push("1234");
      if (part !== "{paymentId}") wrong.push(paymentId);
      if (part !== "{fileId}") wrong.push(receiptKey);
      if (part === "{fileId}" || field?.enum) wrong.push(entityId);
      if (field?.enum && !field.enum.includes("TIMESHEET_AND_EXPENSE"))
        wrong.push("TIMESHEET_AND_EXPENSE");
      for (const segment of wrong) {
        const path = valid.with(index, segment).join("/");
        let accepted = true;
        try {
          guard.match(service, method, path, workspaceId);
        } catch (error) {
          if (!(error instanceof BridgeGuardError)) throw error;
          accepted = false;
        }
        r.equal(
          "parameter stays within the peer's identifier family",
          [operation, part, segment],
          accepted,
          false,
        );
        r.count("invalid parameters");
      }
    }
  }
}

async function failureMatrix(r) {
  const key = "bridge-failures";
  const keys = await generateTestKeys();
  const componentToken = await signTestToken(keys.privateKey, key, {
    ...globalServices,
    addonId: "addon",
    user: "viewer",
  });
  let response;
  const client = await createClockifyBridgeClient({
    parentOrigin,
    tokenSource: { kind: "viewer", componentToken },
    parser: new ClockifySignatureParser(key, keys.publicKey),
    scopes: ["WORKSPACE_READ"],
    fetch: async () => response,
  });
  for (const [status, message, expected] of [
    [206, "partial", { kind: "incomplete" }],
    [401, "expired", { kind: "expired" }],
    [
      401,
      "Addon with id <id> does not have permission USER_READ.",
      { kind: "forbidden", reason: "permission" },
    ],
    [401, "Wrong subscription plan", { kind: "forbidden", reason: "plan" }],
    [403, "Wrong subscription plan", { kind: "forbidden", reason: "plan" }],
    [403, "denied", { kind: "forbidden" }],
    [429, "busy", { kind: "rate-limited" }],
    [503, "unavailable", { kind: "unavailable" }],
  ]) {
    response = Response.json({ message }, { status });
    r.equal(
      "provider outcome through peer transport",
      [status, message],
      await client.run((ws) => ws.workspaces.get()),
      expected,
    );
    r.count("provider outcomes");
  }
  for (const error of [
    new TypeError(),
    new SyntaxError(),
    new BridgeGuardError(),
  ]) {
    const caught = await client
      .run(() => {
        throw error;
      })
      .catch((reason) => reason);
    r.equal(
      "local failures propagate unchanged",
      [error.name],
      caught === error,
      true,
    );
    r.count("local failures");
  }
}

export async function run(r) {
  originMatrix(r);
  await tokenMatrix(r);
  await catalog(r);
  invalidParameters(r);
  await failureMatrix(r);
}
