import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  ADDON_SCOPE_OPERATIONS as operations,
  operationsForScopes,
  type AddonScopeOperation,
} from "@apet97/clockify115-sdk/addon-scopes";
import {
  AddonTokenRestrictionError,
  PartialOperationError,
  UnauthorizedError,
} from "@apet97/clockify115-sdk/errors";
import { IncompletePagesError } from "@apet97/clockify115-sdk/iter";
import { parseReceiptFileId, parsePaymentId } from "@apet97/clockify115-sdk/domain";
import { findOperation } from "@apet97/clockify115-sdk/operations";
import { resendRefusedWrite, runWrite } from "@apet97/clockify115-sdk/write-outcome";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { redactClockifyError } from "../src/clockify/clockify-observability";
import { ClockifySignatureParser } from "../src/clockify/clockify-signature-parser";
import {
  BridgeGuardError,
  classifyClockifyFailure,
  compileManifestScopeGuard,
  createBridgeGuard,
  createClockifyBridgeClient,
  serviceOrigins,
  type ClockifyBridgeClient,
  type ClockifyBridgeOptions,
  type TokenSource,
} from "../src/clockify115";
import { inputRefusalOf, listAll, writeOnce } from "../src/define";
import { JobFenceError, jobFenceErrorOf } from "../src/jobs";
import { generateTestKeys, signTestToken } from "../src/testing";
import { collectGarbage } from "./garbage";

const workspaceId = "a12345678901234567890123";
const entityId = "B12345678901234567890123";
const receiptId = parseReceiptFileId("abc_DEF-" + "a".repeat(27) + ".png");
const paymentId = parsePaymentId("z12345678901234567890123");
const parentOrigin = "https://app.clockify.me";
const globalInput = {
  backendUrl: "https://api.clockify.me/api",
  reportsUrl: "https://reports.api.clockify.me",
  ptoUrl: "https://pto.api.clockify.me",
  workspaceId,
  parentOrigin,
};
const origins = serviceOrigins(globalInput);
const scopedPath = "/workspaces/" + workspaceId;
const workspaceApi = origins.api + scopedPath;
const developer = "https://developer.clockify.me";

function shared(origin: string) {
  return {
    workspaceId,
    backendUrl: origin + "/api/v1/",
    reportsUrl: origin + "/report/",
    ptoUrl: origin + "/pto",
    parentOrigin: origin,
  };
}

describe("verified service addresses", () => {
  it("normalizes global URLs and accepts the configured parent for reports", () => {
    expect(origins).toEqual({
      kind: "global",
      api: "https://api.clockify.me/api/v1",
      reports: "https://reports.api.clockify.me/v1",
      pto: "https://pto.api.clockify.me/v1",
      parent: parentOrigin,
    });
    expect(
      serviceOrigins({
        ...globalInput,
        backendUrl: origins.api,
        reportsUrl: origins.reports,
        ptoUrl: origins.pto,
      }),
    ).toEqual(origins);
    const parentReports = serviceOrigins({
      ...globalInput,
      reportsUrl: parentOrigin + "/report/v1/",
      ptoUrl: undefined,
    });
    expect(parentReports.reports).toBe(parentOrigin + "/report/v1");
    expect(parentReports).not.toHaveProperty("pto");
  });

  it.each(["euc1", "use2", "euw2", "apse2"])(
    "keeps all regional services together in %s",
    (region) => {
      const origin = "https://" + region + ".clockify.me";
      const input = { ...shared(origin), parentOrigin };
      expect(serviceOrigins(input)).toEqual({
        kind: "regional",
        region,
        api: origin + "/api/v1",
        reports: origin + "/report/v1",
        pto: origin + "/pto/v1",
        parent: parentOrigin,
      });
      expect(
        serviceOrigins({
          ...input,
          reportsUrl: parentOrigin + "/report",
          ptoUrl: globalInput.ptoUrl + "/pto/v1/",
        }),
      ).toMatchObject({
        reports: parentOrigin + "/report/v1",
        pto: globalInput.ptoUrl + "/pto/v1",
      });
      const other = region === "use2" ? "https://euc1.clockify.me" : "https://use2.clockify.me";
      for (const mismatch of [
        { reportsUrl: other + "/report" },
        { reportsUrl: other + "/report", parentOrigin: other },
        { reportsUrl: globalInput.reportsUrl },
        { ptoUrl: other + "/pto" },
      ])
        expect(() => serviceOrigins({ ...input, ...mismatch })).toThrow();
    },
  );

  it("requires developer mode and applies the workspace pin only if configured", () => {
    const input = shared(developer);
    expect(() => serviceOrigins(input)).toThrow();
    expect(serviceOrigins(input, { developer: true })).toMatchObject({
      kind: "developer",
      parent: developer,
    });
    expect(
      serviceOrigins({ ...input, developer: true, developerWorkspaceId: workspaceId }).kind,
    ).toBe("developer");
    expect(() =>
      serviceOrigins(input, { developer: true, developerWorkspaceId: "other" }),
    ).toThrow();
    for (const field of ["backendUrl", "reportsUrl", "ptoUrl", "parentOrigin"] as const) {
      expect(() =>
        serviceOrigins({ ...input, [field]: globalInput[field], developer: true }),
      ).toThrow();
    }
    expect(() => serviceOrigins({ ...globalInput, parentOrigin: developer })).toThrow();
  });

  it("binds all emulator services to an exact, explicitly enabled loopback origin", () => {
    for (const origin of ["http://localhost:8181", "http://127.0.0.1:49200"]) {
      const input = shared(origin);
      const options = { developer: true, localEmulatorOrigin: origin };
      expect(serviceOrigins(input, options).api).toBe(origin + "/api/v1");
      expect(() => serviceOrigins(input, { developer: true })).toThrow();
      expect(() => serviceOrigins(input, { localEmulatorOrigin: origin })).toThrow();
      expect(() =>
        serviceOrigins({ ...input, ptoUrl: "http://localhost:4100/pto" }, options),
      ).toThrow();
    }
    for (const origin of [
      "http://127.1",
      "http://example.org",
      "https://example.org",
      "http://localhost.attacker.test",
      "http://localhost:80",
    ]) {
      expect(() =>
        serviceOrigins(shared(origin), { developer: true, localEmulatorOrigin: origin }),
      ).toThrow();
    }
  });

  it("checks the original text of every address, including default ports and empty separators", () => {
    for (const [field, value] of Object.entries(globalInput)) {
      if (field === "workspaceId") continue;
      const url = new URL(value);
      for (const bad of [
        value + "?",
        value + "#",
        value + "?x",
        value + "#x",
        value + "\n",
        "not a URL",
        value.replace("https:", "http:"),
        value.replace("//", "//user:pass@"),
        value.replace("//", "//@"),
        value.replace(url.host, url.host + ":443"),
        value.replace(url.host, url.host + ":9443"),
      ]) {
        expect(() => serviceOrigins({ ...globalInput, [field]: bad })).toThrow();
      }
    }
  });

  it("rejects unrelated services, dot segments, unexpected paths and non-bare parents", () => {
    for (const input of [
      { workspaceId: " " },
      { backendUrl: "https://elsewhere.clockify.me/api" },
      { backendUrl: globalInput.backendUrl + "/v2" },
      { backendUrl: globalInput.backendUrl + "//" },
      { backendUrl: "https://api.clockify.me/old/../api" },
      { reportsUrl: globalInput.reportsUrl + "/report" },
      { reportsUrl: parentOrigin },
      { reportsUrl: "https://wrong.clockify.me/report" },
      { ptoUrl: parentOrigin + "/pto" },
      { ptoUrl: globalInput.ptoUrl + "/api" },
      { parentOrigin: parentOrigin + "/" },
      { parentOrigin: parentOrigin + "/path" },
      { parentOrigin: "https://two.labels.clockify.me" },
      { parentOrigin: "https://clockify.me" },
    ])
      expect(() => serviceOrigins({ ...globalInput, ...input })).toThrow();
  });
});

function concretePath(row: AddonScopeOperation) {
  const schema = findOperation(row.operation)?.input.properties;
  return row.path.replace(/\{(\w+)\}/g, (_, name: string) => {
    if (name === "workspaceId") return workspaceId;
    if (name === "fileId") return receiptId;
    if (name === "paymentId") return paymentId;
    const parameter = schema?.path.properties?.[name];
    return String(parameter?.enum?.[0] ?? parameter?.minimum ?? entityId);
  });
}

const scopes = [
  ...new Set(
    operations.flatMap(({ addonScope }) => ("scope" in addonScope ? [addonScope.scope] : [])),
  ),
];

describe("manifest and handler guard", () => {
  it("agrees with the SDK for each scope and every catalogued method and path", async () => {
    const guard = await compileManifestScopeGuard({ scopes });
    expect(guard.allowedOperations).toEqual(
      operationsForScopes(scopes).map((row) => row.operation),
    );
    for (const scope of scopes) {
      const single = compileManifestScopeGuard({ scopes: [scope], operations });
      expect(single.allowedOperations).toEqual(
        operationsForScopes([scope]).map((row) => row.operation),
      );
    }
    const fetch = vi.fn(async () => new Response());
    const fence = vi.fn();
    const send = createBridgeGuard({
      workspaceId,
      origins,
      scopeGuard: guard,
      fetch,
      writeFence: fence,
    });
    for (const row of operations) {
      const path = concretePath(row);
      const url = (row.service === "regular" ? origins.api : origins.reports) + path;
      const request = () => send(url, { method: row.method });
      fetch.mockClear();
      fence.mockClear();
      if ("scope" in row.addonScope) {
        if (row.service === "audit") throw new Error("The audit host needs a verified origin.");
        expect(guard.match(row.service, row.method, path, workspaceId).operation).toBe(
          row.operation,
        );
        await request();
        expect(fetch, row.operation).toHaveBeenCalledOnce();
        expect(fence, row.operation).toHaveBeenCalledTimes(
          findOperation(row.operation)?.effect === "read" ? 0 : 1,
        );
      } else {
        expect(request, row.operation).toThrow(BridgeGuardError);
        expect(fetch).not.toHaveBeenCalled();
        expect(fence).not.toHaveBeenCalled();
      }
    }
  });

  it("checks identifier families, positive safe orders and each operation's enum", () => {
    const guard = compileManifestScopeGuard({ scopes, operations });
    const cases = [
      [
        "expenses.downloadReceipt",
        [receiptId, "a.".repeat(19) + "Z"],
        [entityId, "a".repeat(39), "a.".repeat(18) + "..a"],
      ],
      ["invoicePayments.delete", [paymentId, entityId], [receiptId, "a".repeat(23) + "_"]],
      [
        "invoiceItems.delete",
        ["1", "1000000000000000", String(Number.MAX_SAFE_INTEGER)],
        ["0", "-1", "01", "1.1", "9007199254740992", entityId],
      ],
      ["projects.get", [entityId], [paymentId, receiptId, "1234"]],
      ["approvals.submitWithType", ["EXPENSE", "TIMESHEET"], ["TIMESHEET_AND_EXPENSE", entityId]],
      ["approvals.submitForUserWithType", ["TIMESHEET_AND_EXPENSE"], [entityId]],
      ["approvals.updateStatus", [entityId], ["EXPENSE"]],
    ] as const;
    for (const [operation, valid, invalid] of cases) {
      const row = operations.find((item) => item.operation === operation)!;
      const prefix = concretePath(row).split("/").slice(0, -1).join("/") + "/";
      const match = (value: string) =>
        guard.match("regular", row.method, prefix + value, workspaceId);
      for (const value of valid) expect(match(value).operation).toBe(operation);
      for (const value of [
        ...invalid,
        "",
        "/",
        "%2f",
        "%2F",
        "{",
        "..",
        "../x",
        "a/b",
        "\\",
        "{id}",
      ])
        expect(() => match(value), operation + " " + value).toThrow(BridgeGuardError);
    }
  });

  it("fails immediately on missing, unknown, unreachable, and unconfirmed operations", async () => {
    const make = (allowedOperations: NonNullable<ClockifyBridgeOptions["allowedOperations"]>) =>
      compileManifestScopeGuard({ operations, scopes: [], allowedOperations });
    expect(() => make(["webhooks.create"])).toThrow(/unreachable/);
    expect(() => make(["templateDeprecated.update"])).toThrow(/unverified/);
    expect(() => make(["projects.get"])).toThrow(/scope/);
    expect(() => make(["unknown" as never])).toThrow(/Unknown/);
    await expect(
      compileManifestScopeGuard({ scopes, allowedOperations: ["webhooks.list"] }),
    ).rejects.toThrow(BridgeGuardError);
    const policy = {
      operations,
      scopes: [],
      allowedOperations: ["templateDeprecated.update"],
    } as const;
    expect(
      compileManifestScopeGuard({ ...policy, acceptUnverifiedOperations: true }).allowedOperations,
    ).toEqual(policy.allowedOperations);
    expect(() =>
      compileManifestScopeGuard({ ...policy, acceptUnverifiedOperations: ["sharedReports.view"] }),
    ).toThrow(/unverified/);
    expect(() =>
      compileManifestScopeGuard({
        ...policy,
        allowedOperations: ["auditLogReport.search"],
        acceptUnverifiedOperations: true,
      }),
    ).toThrow(/audit/);
    expect(
      compileManifestScopeGuard({ operations, scopes: [], acceptUnverifiedOperations: true })
        .allowedOperations,
    ).toEqual([]);
  });

  it("accepts documented scopes and refuses ambiguous templates", () => {
    const row: AddonScopeOperation = {
      operation: "projects.get",
      method: "GET",
      service: "regular",
      path: "/workspaces/{workspaceId}/projects/{projectId}",
      addonScope: { status: "documented", scope: "PROJECT_READ" },
    };
    const policy = { scopes, operations: [row] };
    expect(compileManifestScopeGuard(policy).allowedOperations).toEqual(["projects.get"]);
    expect(() => compileManifestScopeGuard({ ...policy, operations: [row, row] })).toThrow(
      /Ambiguous/,
    );
    expect(() =>
      compileManifestScopeGuard({
        ...policy,
        operations: [row, { ...row, operation: "tags.get" }],
      }),
    ).toThrow(/Ambiguous/);
    expect(() =>
      compileManifestScopeGuard({
        ...policy,
        operations: [{ ...row, addonScope: { status: "unknown" } as never }],
      }),
    ).toThrow();
  });

  it("does not turn invalid JavaScript policies into unrestricted handlers", () => {
    for (const invalid of [
      { allowedOperations: null },
      { allowedOperations: "" },
      { operations: false },
      { scopes: undefined },
    ]) {
      expect(() => compileManifestScopeGuard({ scopes, operations, ...invalid } as never)).toThrow(
        BridgeGuardError,
      );
    }
  });

  it("binds an experimental opt-in to named operations before loading the table", async () => {
    const accepted: "templateDeprecated.update"[] = ["templateDeprecated.update"];
    const pending = compileManifestScopeGuard({
      scopes: [],
      allowedOperations: [...accepted],
      acceptUnverifiedOperations: accepted,
    });
    accepted.length = 0;
    const policy = await pending;
    expect(policy.allows("templateDeprecated.update")).toBe(true);
    expect(policy.allows("templateDeprecated.delete1")).toBe(false);
    const denied = compileManifestScopeGuard({
      scopes: [],
      allowedOperations: ["templateDeprecated.update"],
      acceptUnverifiedOperations: false,
    });
    await expect(denied).rejects.toThrow(/unverified/);
    expect(() =>
      policy.match("regular", "PATCH", scopedPath + "/templates/{id}", workspaceId),
    ).toThrow(BridgeGuardError);
  });

  it("binds the exact service, workspace, method and handler before network dispatch", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response());
    const scopeGuard = compileManifestScopeGuard({
      operations,
      scopes,
      allowedOperations: ["users.getCurrentUser", "projects.get", "reports.detailed"],
    });
    const send = createBridgeGuard({ workspaceId, origins, scopeGuard, fetch });
    const api = workspaceApi + "/projects/" + entityId;
    const report = origins.reports + scopedPath + "/reports/detailed";
    await send(api + "?page=1", {
      credentials: "include",
      cache: "default",
      redirect: "follow",
      referrerPolicy: "origin",
    });
    await send(new URL(origins.api + "/user"));
    await send(new Request(report, { method: "POST", body: "{}" }));
    expect(fetch).toHaveBeenCalledTimes(3);
    for (const [request, init] of fetch.mock.calls) {
      expect(request).toBeInstanceOf(Request);
      expect(request).toMatchObject(init!);
      expect(init).toEqual({
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        referrerPolicy: "no-referrer",
      });
    }
    for (const url of [
      api + "/",
      api + "/more",
      api.toUpperCase(),
      api.replace("projects", "Projects"),
      api.replace(entityId, "1234"),
      api.replace(entityId, "{id}"),
      api.replace(workspaceId, entityId),
      api.replace(workspaceId, workspaceId.toUpperCase()),
      api.replace(origins.api, origins.reports),
      api.replace("api.clockify.me", "api.clockify.me.invalid"),
      api.replace("projects/", "tags/../projects/"),
      workspaceApi + "/projects",
      origins.api + "/user/",
      workspaceApi + "/users",
      origins.reports + "/user",
      "bad URL",
    ])
      expect(() => send(url)).toThrow(BridgeGuardError);
    for (const method of ["POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"]) {
      expect(() => send(api, { method })).toThrow(BridgeGuardError);
    }
    expect(() => send(report)).toThrow(BridgeGuardError);
    expect(() => send(report.replace(origins.reports, origins.api), { method: "POST" })).toThrow(
      BridgeGuardError,
    );
    expect(() => send(new Request(api), { method: "DELETE" })).toThrow(BridgeGuardError);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("probes redirect support once and rejects manual redirects even if cancellation fails", async () => {
    const probe = vi.fn();
    const cancel = vi.fn(async () => {
      throw new Error("discard failed");
    });
    const responses = [
      new Response(new ReadableStream({ cancel }), { status: 302 }),
      new Response(null, { status: 300 }),
      new Response(null, { status: 399 }),
      Object.defineProperty(new Response(), "type", { value: "opaqueredirect" }),
      new Response(null, { status: 299 }),
      new Response(null, { status: 400 }),
    ];
    const dispatch = vi.fn<typeof fetch>(async () => responses.shift()!);
    class ManualRequest extends Request {
      constructor(input: RequestInfo | URL, init?: RequestInit) {
        if (init?.redirect === "error") {
          probe();
          throw new TypeError("Unsupported redirect mode");
        }
        super(input, init);
      }
    }
    vi.resetModules();
    vi.stubGlobal("Request", ManualRequest);
    try {
      const guard = await import("../src/clockify115/guard.js");
      const scopeGuard = compileManifestScopeGuard({ scopes, operations });
      const send = guard.createBridgeGuard({ workspaceId, origins, scopeGuard, fetch: dispatch });
      const init = Object.assign(Object.create({ method: "DELETE" }), {
        redirect: "follow",
        headers: { "x-test": "own" },
      });
      for (let index = 0; index < 4; index++) {
        await expect(send(origins.api + "/user", init)).rejects.toEqual(
          new guard.BridgeGuardError("The Clockify request must not follow redirects."),
        );
      }
      expect(cancel).toHaveBeenCalledOnce();
      for (const status of [299, 400])
        expect((await send(origins.api + "/user", init)).status).toBe(status);
      expect(probe).toHaveBeenCalledOnce();
      for (const [request, options] of dispatch.mock.calls) {
        expect(request).toMatchObject({ redirect: "manual", method: "GET" });
        expect((request as Request).headers.get("x-test")).toBe("own");
        expect(options?.redirect).toBe("manual");
      }
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it("snapshots the manifest before loading the peer and treats an empty handler list as deny-all", async () => {
    const input = { scopes: [...scopes], allowedOperations: [] as "users.getCurrentUser"[] };
    const loading = compileManifestScopeGuard(input);
    input.allowedOperations.push("users.getCurrentUser");
    const scopeGuard = await loading;
    expect(scopeGuard.allowedOperations).toEqual([]);
    expect(Object.isFrozen(scopeGuard.allowedOperations)).toBe(true);
    expect(() =>
      createBridgeGuard({ workspaceId, origins, scopeGuard })(origins.api + "/user"),
    ).toThrow(BridgeGuardError);
    expect(() => createBridgeGuard({ workspaceId: "a/b", origins, scopeGuard })).toThrow(
      BridgeGuardError,
    );
  });

  it("never sends a cancelled write before or after the fence", async () => {
    const controller = new AbortController();
    const scopeGuard = compileManifestScopeGuard({ scopes: ["TAG_WRITE"], operations });
    const fetch = vi.fn<typeof globalThis.fetch>();
    const writeFence = vi.fn(async () => {});
    const guarded = createBridgeGuard({ workspaceId, origins, scopeGuard, fetch, writeFence });
    const send = () =>
      guarded(workspaceApi + "/tags", { method: "POST", signal: controller.signal });
    const pending = send();
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await expect(send()).rejects.toMatchObject({ name: "AbortError" });
    expect(writeFence).toHaveBeenCalledOnce();
    expect(fetch).not.toHaveBeenCalled();
  });
});

const key = "test-addon";
const identity = { workspaceId, addonId: "addon", user: "user" };
const claims = {
  ...identity,
  backendUrl: globalInput.backendUrl,
  reportsUrl: globalInput.reportsUrl,
  ptoUrl: globalInput.ptoUrl,
};
let keys: Awaited<ReturnType<typeof generateTestKeys>>;
let parser: ClockifySignatureParser;
let token: string;
beforeAll(async () => {
  keys = await generateTestKeys();
  parser = new ClockifySignatureParser(key, keys.publicKey);
  token = await signTestToken(keys.privateKey, key, claims);
});

function installation(authToken = token) {
  return {
    authToken,
    workspaceId,
    addonId: identity.addonId,
    addonUserId: identity.user,
    asUser: "owner",
    installedAt: 1,
    apiUrl: "https://wrong.invalid",
    backendUrl: "https://wrong.invalid/api",
  };
}

function viewer(componentToken = token) {
  return { kind: "viewer", componentToken } as const;
}

function options(tokenSource: TokenSource = viewer()) {
  return { parser, tokenSource, parentOrigin, scopes };
}

const UNNAMED = [
  "timeEntries.create",
  "timeEntries.createForUser",
  "timeEntries.updateForUser",
  "invoiceItems.delete",
] as const;
type UnnamedWrites = ClockifyBridgeClient<(typeof UNNAMED)[number]>;

describe("signed bridge client", () => {
  it("rejects a second policy that could be silently ignored by a precompiled guard", async () => {
    const scopeGuard = compileManifestScopeGuard({ scopes, operations });
    const mixed = { ...options(), scopeGuard, allowedOperations: [] };
    await expect(createClockifyBridgeClient(mixed as never)).rejects.toThrow(BridgeGuardError);
  });

  it("uses only the verified installation token and snapshots the row before verification", async () => {
    const record = installation();
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ id: workspaceId }));
    const creating = createClockifyBridgeClient({
      ...options({ kind: "installation", record }),
      fetch,
      allowedOperations: ["workspaces.get"],
    });
    Object.assign(record, {
      authToken: "changed",
      workspaceId: "changed",
      addonId: "changed",
      addonUserId: "changed",
    });
    const bridge = await creating;
    expect(bridge.origins).toEqual(origins);
    expect(bridge).toMatchObject({
      workspaceId,
      addonId: identity.addonId,
      userId: identity.user,
      allowedOperations: ["workspaces.get"],
    });
    expect(bridge.workspace.workspaceId).toBe(workspaceId);
    expect(JSON.stringify(bridge.workspace)).toBe(JSON.stringify({ workspaceId }));
    expect(JSON.stringify(bridge.workspace.workspaces)).toBe("{}");
    expect(await bridge.run((workspace) => workspace.workspaces.get())).toEqual({
      id: workspaceId,
    });
    const request = fetch.mock.calls[0][0] as Request;
    expect(request.url).toBe(workspaceApi);
    expect(request.headers.get("X-Addon-Token") === token).toBe(true);
    expect(request.headers.has("Authorization")).toBe(false);
    expect(request.headers.has("X-Api-Key")).toBe(false);
  });

  it("spends one repeat budget across the SDK and the job guard, checks the fence before each repeat and never repeats a write (AM-4)", async () => {
    const answer = (statuses: number[]) => {
      const fetch = vi.fn<typeof globalThis.fetch>(async () => {
        const status = statuses.shift() ?? 200;
        return status === 200
          ? Response.json({ id: workspaceId })
          : Response.json(
              { message: "Too many requests" },
              { status, headers: { "Retry-After": "0" } },
            );
      });
      return fetch;
    };
    const bridgeWith = async (fetch: typeof globalThis.fetch, repeatFence: () => Promise<void>) =>
      createClockifyBridgeClient({
        ...options({ kind: "installation", record: installation() }),
        fetch,
        repeatFence,
        allowedOperations: ["workspaces.get", "tags.create"],
      });
    const sends = async (
      statuses: number[],
      call: (bridge: Awaited<ReturnType<typeof bridgeWith>>) => Promise<unknown>,
    ) => {
      const fetch = answer(statuses);
      const fence = vi.fn(async () => undefined);
      await call(await bridgeWith(fetch, fence)).catch(() => undefined);
      return { sends: fetch.mock.calls.length, checks: fence.mock.calls.length };
    };
    const read = (bridge: Awaited<ReturnType<typeof bridgeWith>>) =>
      bridge.workspace.workspaces.get();
    expect(await sends([429], read)).toEqual({ sends: 2, checks: 1 });
    expect(await sends(Array<number>(9).fill(429), read)).toEqual({ sends: 6, checks: 5 });
    // A 503 is repeated by the SDK's loop; the guard checks the fence first.
    expect(await sends([503], read)).toEqual({ sends: 2, checks: 1 });
    // A per-call maxRetries fixes the budget: the guard cannot restart it.
    const capped = (bridge: Awaited<ReturnType<typeof bridgeWith>>) =>
      bridge.client.workspaces.get({ workspaceId }, { maxRetries: 1 });
    expect(await sends(Array<number>(9).fill(429), capped)).toEqual({ sends: 2, checks: 1 });
    const write = (bridge: Awaited<ReturnType<typeof bridgeWith>>) =>
      bridge.workspace.tags.create({ body: { name: "x" } } as never);
    expect(await sends([429], write)).toEqual({ sends: 1, checks: 0 });
    // A failed check ends the call.
    const fetch = answer(Array<number>(9).fill(429));
    const bridge = await bridgeWith(fetch, async () => {
      throw new Error("lost lease");
    });
    await expect(read(bridge)).rejects.toThrow("lost lease");
    expect(fetch).toHaveBeenCalledOnce();
  });

  // Without the kit's cloneOf, this fails on Node 22.13.0.
  it("sends a write whole after the kit read its body and the memory of that was freed", async () => {
    let sent = "";
    const bridge = await createClockifyBridgeClient({
      ...options({ kind: "installation", record: installation() }),
      allowedOperations: ["tags.create"],
      // A job checks here whether it still owns its work, which takes time.
      fetch: async (input, init) => {
        await collectGarbage();
        sent = await new Request(input, init).text();
        return Response.json({ id: entityId, name: "Tag" });
      },
    });
    await bridge.workspace.tags.create({ name: "Tag" });
    expect(JSON.parse(sent)).toEqual({ name: "Tag" });
  });

  it("verifies both token sources and rejects plain claims and incorrect identity", async () => {
    const record = installation();
    for (const invalid of [
      { ...options(), tokenSource: claims },
      { ...options(), tokenSource: undefined },
      { ...options(), parser: undefined },
      { ...options(), parser: claims },
      { ...options(), tokenSource: { kind: "viewer", componentToken: claims } },
      options(viewer("bad")),
      options({ kind: "installation", record: installation("bad") }),
      { ...options(), expectedWorkspaceId: "other" },
      { ...options(), expectedAddonId: "other" },
      ...["workspaceId", "addonId", "addonUserId"].map((field) =>
        options({ kind: "installation", record: { ...record, [field]: "other" } }),
      ),
    ]) {
      await expect(createClockifyBridgeClient(invalid as ClockifyBridgeOptions)).rejects.toThrow();
    }
    for (const field of ["workspaceId", "addonId", "backendUrl", "reportsUrl"]) {
      const incomplete = await signTestToken(keys.privateKey, key, {
        ...claims,
        [field]: undefined,
        apiUrl: globalInput.backendUrl,
      });
      await expect(
        createClockifyBridgeClient(
          options({ kind: "installation", record: installation(incomplete) }),
        ),
      ).rejects.toThrow(/Missing signed/);
    }
    const wrongKey = await signTestToken(keys.privateKey, "different-addon", claims);
    await expect(createClockifyBridgeClient(options(viewer(wrongKey)))).rejects.toThrow(
      /verification/,
    );
    const badService = await signTestToken(keys.privateKey, key, {
      ...claims,
      reportsUrl: "https://elsewhere.invalid/report",
    });
    await expect(
      createClockifyBridgeClient(
        options({ kind: "installation", record: installation(badService) }),
      ),
    ).rejects.toThrow(/region/);
  });

  it("requires interactive expiry, permits an installation without user, and checks supplied expiry", async () => {
    const permanent = await signTestToken(
      keys.privateKey,
      key,
      { ...claims, user: undefined },
      { includeExpiration: false },
    );
    const bridge = await createClockifyBridgeClient(
      options({ kind: "installation", record: installation(permanent) }),
    );
    expect(bridge.userId).toBe(identity.user);
    await expect(createClockifyBridgeClient(options(viewer(permanent)))).rejects.toThrow(
      /verification/,
    );
    const expired = await signTestToken(keys.privateKey, key, claims, "-1h");
    await expect(
      createClockifyBridgeClient(options({ kind: "installation", record: installation(expired) })),
    ).rejects.toThrow(/verification/);
  });

  it("constrains typed calls and raw SDK traffic and routes time off to the regular service", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json([]));
    const writeFence = vi.fn();
    const bridge = await createClockifyBridgeClient({
      ...options(),
      fetch,
      writeFence,
      allowedOperations: ["timeOff.list", "reports.detailed", "users.getCurrentUser"],
    });
    await bridge.workspace.timeOff.list({});
    await bridge.workspace.reports.detailed({
      dateRangeStart: "2026-10-01",
      dateRangeEnd: "2026-10-30",
      detailedFilter: {},
    });
    await bridge.workspace.users.getCurrentUser();
    expect(fetch.mock.calls.map(([input]) => (input as Request).url)).toEqual([
      workspaceApi + "/time-off/requests",
      origins.reports + scopedPath + "/reports/detailed",
      origins.api + "/user",
    ]);
    expect(writeFence).not.toHaveBeenCalled();
    expect(() => bridge.workspace.timeOff.list({ workspaceId: entityId } as never)).toThrow(
      BridgeGuardError,
    );
    // Naming the bound workspace itself is harmless and goes to the same path.
    await bridge.workspace.timeOff.list({ workspaceId } as never);
    expect((fetch.mock.calls[3]?.[0] as Request).url).toBe(workspaceApi + "/time-off/requests");
    const unrestricted = bridge.client.workspace(entityId);
    await expect(unrestricted.timeOff.list({})).rejects.toMatchObject({
      cause: expect.any(BridgeGuardError),
    });
    await expect(bridge.client.projects.list({ workspaceId })).rejects.toMatchObject({
      cause: expect.any(BridgeGuardError),
    });
    expect(() =>
      (bridge.workspace as unknown as typeof unrestricted).users.list({ "include-roles": false }),
    ).toThrow(BridgeGuardError);
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it("reads assignments in the order of their ID, so that no page repeats one and leaves another out", async () => {
    const period = { start: "2026-11-02T00:00:00Z", end: "2026-11-09T00:00:00Z" };
    const alone = { start: "2026-11-16T09:00:00Z", end: "2026-11-16T17:00:00Z" };
    const emulator = emulateAddon({
      manifest: { key, scopes: ["SCHEDULING_READ"] },
      handler: () => new Response(),
    });
    // Two pages of one person's assignments, of which ten or more start at the same hour, and one in a later week.
    const ids = Array.from({ length: 250 }, (_, index) =>
      (index + 1).toString(16).padStart(24, "0"),
    );
    const row = (id: string, start: string, end: string) => ({
      id,
      userId: emulator.userId,
      projectId: entityId,
      period: { start, end },
      hoursPerDay: 1,
      billable: false,
      published: true,
    });
    const hour = (index: number) => String(index % 24).padStart(2, "0");
    emulator.state.assignments.push(
      row("f".repeat(24), alone.start, alone.end),
      ...ids
        .map((id, index) => row(id, `2026-11-02T${hour(index)}:00:00Z`, period.end))
        .toReversed(),
    );
    const sorts: (string | null)[] = [];
    const { workspace } = await createClockifyBridgeClient({
      parser: new ClockifySignatureParser(key, emulator.publicKeyPem),
      tokenSource: {
        kind: "installation",
        record: {
          ...installation(emulator.authToken),
          workspaceId: emulator.workspaceId,
          addonId: emulator.addonId,
          addonUserId: emulator.addonUserId,
        },
      },
      parentOrigin,
      scopes: ["SCHEDULING_READ"],
      allowedOperations: ["scheduling.list"],
      fetch: (input, init) => {
        const request = new Request(input, init);
        sorts.push(new URL(request.url).searchParams.get("sort-column"));
        return emulator.fetch(request);
      },
    });
    expect((await listAll(workspace.scheduling.list, period)).map(({ id }) => id)).toEqual(ids);
    // A column that the author names stays.
    expect(await workspace.scheduling.list({ ...alone, "sort-column": "USER" })).toHaveLength(1);
    expect(sorts).toEqual(["ID", "ID", "USER"]);
  });

  it("waits for the write fence and does not retry or dispatch a refused write", async () => {
    const steps: string[] = [];
    const fetch = vi.fn<typeof globalThis.fetch>(async () => {
      steps.push("fetch");
      return Response.json(
        { message: "private" },
        { status: 429, headers: { "Retry-After": "2" } },
      );
    });
    const writeFence = vi.fn(async () => {
      steps.push("start");
      await Promise.resolve();
      steps.push("finish");
    });
    const bridge = await createClockifyBridgeClient({
      ...options(),
      fetch,
      writeFence,
      allowedOperations: ["tags.create"],
    });
    expect(await bridge.run((workspace) => workspace.tags.create({ name: "safe" }))).toEqual({
      kind: "rate-limited",
      retryAfterMs: 2000,
    });
    expect(steps).toEqual(["start", "finish", "fetch"]);
    writeFence.mockRejectedValueOnce(new Error("lease lost"));
    await expect(bridge.workspace.tags.create({ name: "no" })).rejects.toThrow(/lease lost/);
    expect(writeFence).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("does not send a write that Clockify is known to refuse, and gives Clockify's own error as not sent", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ id: entityId }));
    const bridge = await createClockifyBridgeClient({
      ...options(),
      fetch,
      allowedOperations: ["tags.create"],
    });
    const message = "Tag name cannot be longer than 100.";
    const name = "x".repeat(101);
    for (const send of [
      () => bridge.workspace.tags.create({ name }),
      () => bridge.client.tags.create({ workspaceId, name }),
    ]) {
      // An import can say that nothing was applied, instead of "unknown".
      const outcome = await runWrite(send);
      expect(outcome).toMatchObject({
        status: "refused",
        reason: { kind: "not-sent" },
        error: { statusCode: 400, body: { code: 501, message } },
      });
      expect(inputRefusalOf((outcome as { error: unknown }).error)).toBe(message);
      expect(await writeOnce(send)).toMatchObject({ status: "refused", message });
    }
    expect(fetch).not.toHaveBeenCalled();
    // The longest accepted name is sent.
    await bridge.workspace.tags.create({ name: "x".repeat(100) });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each([
    [
      "the start of a timer",
      ({ workspace }: UnnamedWrites) =>
        workspace.timeEntries.create({ start: "2026-11-02T08:00:00Z" }),
    ],
    [
      "the start of a person's timer",
      ({ workspace }: UnnamedWrites) =>
        workspace.timeEntries.createForUser({ userId: entityId, start: "2026-11-02T08:00:00Z" }),
    ],
    [
      "the stop of a timer",
      ({ workspace }: UnnamedWrites) =>
        workspace.timeEntries.updateForUser({ userId: entityId, end: "2026-11-02T09:00:00Z" }),
    ],
    [
      "the delete of an invoice line",
      ({ workspace }: UnnamedWrites) =>
        workspace.invoiceItems.delete({ invoiceId: entityId, order: 2 }),
    ],
  ])(
    "sends a write that does not name its record once after a rate limit, through every helper: %s",
    async (label, write) => {
      const fetch = vi.fn<typeof globalThis.fetch>(async () =>
        Response.json(
          { code: 429, message: "Too many requests" },
          { status: 429, headers: { "retry-after": "0" } },
        ),
      );
      const bridge = await createClockifyBridgeClient({
        ...options(),
        fetch,
        allowedOperations: UNNAMED,
      });
      const send = () => write(bridge) as Promise<unknown>;
      const record = label.endsWith("invoice line") ? "invoice line" : "running timer";
      const refusal = {
        name: "RateLimitError",
        statusCode: 429,
        message: expect.stringContaining(
          `Nothing was applied. The ${record} can be another one now`,
        ),
      };
      await expect(send()).rejects.toMatchObject(refusal);
      expect(fetch).toHaveBeenCalledTimes(1);
      await expect(resendRefusedWrite(send)).rejects.toMatchObject(refusal);
      expect(fetch).toHaveBeenCalledTimes(2);
      // It is provably not applied, but only the caller can say whether it still fits.
      expect(await runWrite(send)).toMatchObject({
        status: "refused",
        reason: { kind: "not-sent" },
        error: refusal,
      });
      expect(fetch).toHaveBeenCalledTimes(3);
      expect(await writeOnce(send)).toMatchObject({
        status: "rate-limited",
        sends: 1,
        retryAfterMs: 0,
        error: refusal,
      });
      expect(fetch).toHaveBeenCalledTimes(4);
      // A log shows the advice, but not Clockify's answer.
      expect(redactClockifyError(await send().catch((error: unknown) => error)).message).toContain(
        `The ${record} can be another one now: read it before you send the write again`,
      );
    },
  );

  it.each(["fetch", "writeFence"] as const)(
    "reports a write that the job's fence stopped as not sent: %s",
    async (stage) => {
      const denial = new JobFenceError("lost-lease");
      const refuse = async () => {
        throw denial;
      };
      const bridge = await createClockifyBridgeClient({
        ...options(),
        fetch: async () => Response.json([]),
        [stage]: refuse,
        allowedOperations: ["tags.create", "tags.list"],
      });
      // An import sends such a row in its next run, instead of reporting it as unknown.
      const outcome = await runWrite(() => bridge.workspace.tags.create({ name: "safe" }));
      expect(outcome).toMatchObject({ status: "refused", reason: { kind: "not-sent" } });
      const { error } = outcome as { error: unknown };
      expect(jobFenceErrorOf(error)).toMatchObject({ reason: "lost-lease", notSent: true });
      // The refusal of a read says nothing about a write before it.
      const read = await bridge.workspace.tags.list().catch((failure: unknown) => failure);
      expect(jobFenceErrorOf(read)).toMatchObject({ reason: "lost-lease", notSent: false });
    },
  );

  it("checks the fields of a multipart write", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ id: entityId }));
    const guard = createBridgeGuard({
      workspaceId,
      origins,
      scopeGuard: compileManifestScopeGuard({
        scopes: ["EXPENSE_WRITE"],
        allowedOperations: ["expenses.create"],
        operations,
      }),
      fetch,
    });
    const send = (notes: string) => {
      const body = new FormData();
      body.set("notes", notes);
      return guard(`${workspaceApi}/expenses`, { method: "POST", body });
    };
    await expect(send("x".repeat(3001))).rejects.toMatchObject({
      body: { message: "Expense note cannot be longer than 3000 characters" },
    });
    expect(fetch).not.toHaveBeenCalled();
    await send("x".repeat(3000));
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each(["bound", "typed", "raw"] as const)(
    "keeps a refused repeat refused when an outer retry restarts the read: %s",
    async (surface) => {
      const userId = "c12345678901234567890123";
      let sends = 0;
      const fetch = vi.fn<typeof globalThis.fetch>(async () =>
        ++sends > 1
          ? Response.json([])
          : Response.json(
              { message: "Too many requests" },
              { status: 429, headers: { "Retry-After": "0" } },
            ),
      );
      const denial = new JobFenceError("lost-lease");
      const repeatFence = vi.fn(async () => {
        throw denial;
      });
      const bridge = await createClockifyBridgeClient({
        ...options(),
        fetch,
        repeatFence,
        allowedOperations: ["timeEntries.listForUser"],
      });
      // The type of the bound client has no such option, but plain JavaScript can pass it.
      const once: object = { maxRetries: 1 };
      const read =
        surface === "bound"
          ? bridge.workspace.timeEntries.listForUser({ userId }, once)
          : surface === "typed"
            ? bridge.client.timeEntries.listForUser({ workspaceId, userId }, once)
            : bridge.client.fetch(
                `${workspaceApi}/user/${userId}/time-entries`,
                { method: "GET" },
                once,
              );
      const error: unknown = await Promise.resolve(read).then(
        () => undefined,
        (failure: unknown) => failure,
      );
      expect(jobFenceErrorOf(error)).toBe(denial);
      expect(fetch).toHaveBeenCalledOnce();
      expect(repeatFence).toHaveBeenCalledOnce();
      await expect(classifyClockifyFailure(error)).rejects.toBe(denial);
    },
  );

  it("uses a signed emulator viewer in the browser flow and the stored credential on loopback", async () => {
    let componentToken = "";
    const emulator = emulateAddon({
      manifest: { key, scopes: ["WORKSPACE_READ", "USER_READ"] },
      handler(request) {
        componentToken = new URL(request.url).searchParams.get("auth_token") ?? "";
        return new Response();
      },
    });
    try {
      const parser = new ClockifySignatureParser(key, emulator.publicKeyPem);
      const scopeGuard = await compileManifestScopeGuard({
        scopes: ["WORKSPACE_READ", "USER_READ"],
      });
      await emulator.sendComponent();
      const browser = await createClockifyBridgeClient({
        parser,
        tokenSource: viewer(componentToken),
        scopeGuard,
        parentOrigin,
        fetch: emulator.fetch,
      });
      expect((await browser.workspace.users.getCurrentUser()).id).toBe(emulator.userId);
      expect((await browser.workspace.workspaces.get()).id).toBe(emulator.workspaceId);
      const local = new URL(await emulator.listen()).origin;
      const record = {
        ...installation(emulator.authToken),
        workspaceId: emulator.workspaceId,
        addonId: emulator.addonId,
        addonUserId: emulator.addonUserId,
      };
      const server = await createClockifyBridgeClient({
        parser,
        tokenSource: { kind: "installation", record },
        scopeGuard,
        parentOrigin: local,
        developer: true,
        localEmulatorOrigin: local,
      });
      expect(server.origins).toMatchObject({
        kind: "developer",
        api: local + "/api/v1",
        pto: local + "/pto/v1",
      });
      expect((await server.workspace.workspaces.get()).id).toBe(emulator.workspaceId);
    } finally {
      await emulator.close();
    }
  });
});

describe("sanitized SDK failures", () => {
  it("maps an add-on restriction to a clean peer error without the upstream response", async () => {
    for (const source of [
      new AddonTokenRestrictionError({
        method: "GET",
        path: "/private?secret",
        body: "private",
        cause: Error("private"),
      }),
      new UnauthorizedError({ message: "API is not accessible. private" }),
      { status: 401, body: "API is not accessible. private" },
      { statusCode: 401, body: { error: { message: "API is not accessible. private" } } },
      { statusCode: 401, message: "API is not accessible. private" },
      { name: "AddonTokenRestrictionError", message: "private" },
      { code: "addon_token_restricted", body: "private" },
    ]) {
      const result = await classifyClockifyFailure(source);
      if (result.kind !== "restricted") throw new Error("Expected a restricted operation.");
      expect(result.error).toBeInstanceOf(AddonTokenRestrictionError);
      expect(result.error.message).not.toContain("private");
      expect(result.error.body).toBeUndefined();
      expect(result.error.rawResponse).toBeUndefined();
      expect(result.error.cause).toBeUndefined();
      expect(JSON.stringify(result)).not.toContain("private");
    }
  });

  it("normalizes failures from the real client without returning the response text", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const bridge = await createClockifyBridgeClient({ ...options(), fetch });
    for (const [status, kind] of [
      [401, "expired"],
      [402, "forbidden"],
      [403, "forbidden"],
      [429, "rate-limited"],
      [500, "unavailable"],
    ] as const) {
      fetch.mockResolvedValueOnce(Response.json({ message: "private" }, { status }));
      expect(await bridge.run((workspace) => workspace.workspaces.get())).toEqual({ kind });
    }
    fetch.mockResolvedValueOnce(
      Response.json({ message: "API is not accessible. private" }, { status: 401 }),
    );
    const restricted = await bridge.run((workspace) => workspace.workspaces.get());
    expect(restricted).toMatchObject({
      kind: "restricted",
      error: expect.any(AddonTokenRestrictionError),
    });
    expect(JSON.stringify(restricted)).not.toContain("private");
    expect(fetch).toHaveBeenCalledTimes(6);
  });

  it("keeps plan and permission refusals separate from expiry and rejects partial success in transport", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const bridge = await createClockifyBridgeClient({ ...options(), fetch });
    for (const [status, body, expected] of [
      [401, { message: "Wrong subscription plan" }, { kind: "forbidden", reason: "plan" }],
      [403, { message: "Wrong subscription plan" }, { kind: "forbidden", reason: "plan" }],
      // What a workspace on the plan FREE gets for a report over 31 days (plan-free-20261222.json, row 39 of the SDK's recordings).
      [
        400,
        {
          code: 501,
          message: "Your workspace's subscription plan doesn't support the selected date range.",
        },
        { kind: "forbidden", reason: "plan" },
      ],
      // A setting of the workspace turned this off, not its plan.
      [400, { code: 501, message: "Break feature is not enabled" }, { kind: "unavailable" }],
      [
        401,
        { code: 401, message: "Addon with id <id> does not have permission USER_READ." },
        { kind: "forbidden", reason: "permission" },
      ],
      [401, { code: 4017, message: "Token expired" }, { kind: "expired" }],
      [401, undefined, { kind: "expired" }],
      // The time-off list of a person whom the caller may not see (live-time-off-details.json, row 97).
      [401, { code: 401, message: "Unauthorized" }, { kind: "forbidden", reason: "permission" }],
      // The refusals of a change in an approved week and before the lock date (role-access-matrix.json, live-settings-lock.json).
      [
        403,
        { code: 4005, message: "Can't edit approved time entry." },
        { kind: "forbidden", reason: "approved" },
      ],
      [
        403,
        { code: 1003, message: "Can't edit locked time entry." },
        { kind: "forbidden", reason: "locked" },
      ],
      // A project manager on the plan ENTERPRISE, where only admins see rates (repeats-project-manager-r13.json).
      [
        403,
        { code: 501, message: "Action not allowed. Enable rates in your workspace settings." },
        { kind: "forbidden" },
      ],
      [206, { id: "partial" }, { kind: "incomplete" }],
    ] as const) {
      fetch.mockResolvedValueOnce(
        body ? Response.json(body, { status }) : new Response(null, { status }),
      );
      expect(await bridge.run((ws) => ws.workspaces.get()), JSON.stringify(body)).toEqual(expected);
    }
    fetch.mockRejectedValueOnce(new TypeError("connection failed"));
    expect(await bridge.run((ws) => ws.workspaces.get())).toEqual({ kind: "unavailable" });
  });

  it("propagates application errors and guard refusals including a refusal wrapped by the client", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const bridge = await createClockifyBridgeClient({
      ...options(),
      fetch,
      allowedOperations: ["workspaces.get"],
    });
    for (const failure of [
      new TypeError("bad input"),
      new SyntaxError("bad json"),
      Error("callback"),
      new BridgeGuardError("not allowed"),
    ]) {
      await expect(
        bridge.run(() => {
          throw failure;
        }),
      ).rejects.toBe(failure);
    }
    await expect(
      bridge.run(() => bridge.client.projects.list({ workspaceId })),
    ).rejects.toBeInstanceOf(BridgeGuardError);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("identifies partial reads and multi-step operations and validates retry delays", async () => {
    for (const partial of [
      new IncompletePagesError({ kind: "page-limit", limit: 5 }),
      { name: "IncompletePagesError" },
      { statusCode: 206 },
      new Error("incomplete record"),
      { partial: true },
      { kind: "partial" },
      new PartialOperationError("private", {
        entity: "tag",
        id: entityId,
        applied: ["update"],
        failed: "read-back",
        failedOutcome: "not-applied",
      }),
    ])
      expect(await classifyClockifyFailure(partial)).toEqual({ kind: "incomplete" });
    for (const retryAfterMs of [0, 500]) {
      expect(await classifyClockifyFailure({ statusCode: 429, retryAfterMs })).toEqual({
        kind: "rate-limited",
        retryAfterMs,
      });
    }
    for (const retryAfterMs of [-1, Infinity, NaN, "500"]) {
      expect(await classifyClockifyFailure({ statusCode: 429, retryAfterMs })).toEqual({
        kind: "rate-limited",
      });
    }
    expect(await classifyClockifyFailure(null)).toEqual({ kind: "unavailable" });
    const unreadable = Object.defineProperty({}, "statusCode", {
      get() {
        throw new Error("private");
      },
    });
    expect(await classifyClockifyFailure(unreadable)).toEqual({ kind: "unavailable" });
  });
});
