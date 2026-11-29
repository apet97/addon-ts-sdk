import { source } from "./harness.mjs";
const { createValidatedClockifyAddon: build, finalizeClockifyAddon: finalize } =
  source("clockify/clockify-addon");
const base = {
  schemaVersion: "1.4",
  key: "fixture",
  name: "Fixture",
  baseUrl: "https://example.invalid",
  minimalSubscriptionPlan: "BASIC",
};
const kinds = [
  [
    "registerWebhook",
    "webhooks",
    "POST",
    { path: "/item", event: "NEW_PROJECT" },
  ],
  [
    "registerLifecycleEvent",
    "lifecycle",
    "POST",
    { path: "/item", type: "INSTALLED" },
  ],
  [
    "registerComponent",
    "components",
    "GET",
    { path: "/item", type: "sidebar", accessLevel: "EVERYONE", label: "Item" },
  ],
  ["registerCustomSettings", "settings", "GET", "/item"],
];
const respond = (status) => () => ({ status });
const request = (method, path = "/item") => ({ method, path, headers: {} });
function throws(work) {
  try {
    work();
    return false;
  } catch {
    return true;
  }
}

function limits(r) {
  for (const [register, field, , descriptor] of [kinds[0], kinds[2]]) {
    const limit = field === "webhooks" ? 20 : 1;
    const addon = build({ ...base });
    for (let count = 1; count <= limit + 1; count++) {
      addon[register]({ ...descriptor, path: "/item-" + count }, respond(200));
      if (count < limit) continue;
      let outcome;
      try {
        outcome =
          finalize(addon) === addon.getManifest()
            ? "accepted"
            : "different manifest";
      } catch (error) {
        outcome =
          error.issues?.map((issue) => [
            issue.instancePath,
            issue.schemaPath,
          ]) ?? error.message;
      }
      r.equal(
        "Marketplace " + field + " limit",
        ["register " + count + " " + field, "finalize"],
        outcome,
        count === limit
          ? "accepted"
          : [["/" + field, "#/marketplace/maxItems"]],
      );
    }
  }
}

async function verifiedRoutes(r) {
  const parser = {
    parseClaims: async () => ({
      workspaceId: "W",
      addonId: "X",
      exp: 2000000000,
    }),
  };
  for (const [register, [, field, method, descriptor], options] of [
    [
      "registerVerifiedWebhook",
      kinds[0],
      { parser, expectedWebhookAuthToken: "fixture" },
    ],
    ["registerVerifiedComponent", kinds[2], { parser }],
  ]) {
    for (const fault of [
      "frozen manifest",
      "partial append",
      "manual collision",
    ]) {
      const manifest = { ...base };
      const addon = build(manifest);
      if (fault === "frozen manifest") Object.freeze(manifest);
      if (fault === "partial append") {
        manifest[field] = [];
        Object.defineProperty(manifest[field], "push", {
          configurable: true,
          value(item) {
            Array.prototype.push.call(this, item);
            throw Error("fixture append failed");
          },
        });
      }
      if (fault === "manual collision")
        addon.registerHandler("/item", method, respond(201));
      const before = structuredClone(manifest);
      const routes = addon.getRegisteredRequests();
      const rejected = throws(() =>
        addon[register](descriptor, options, respond(203)),
      );
      r.equal(
        register + " rejection is atomic",
        [fault, register, "dispatch"],
        [
          rejected,
          structuredClone(manifest),
          addon.getRegisteredRequests(),
          (await addon.handle(request(method))).status,
        ],
        [true, before, routes, fault === "manual collision" ? 201 : 404],
      );
      if (fault === "partial append") {
        delete manifest[field].push;
        const retryFailed = throws(() => {
          addon[register](descriptor, options, respond(203));
          addon[register]({ ...descriptor }, options, respond(204));
        });
        const signed = {
          ...request(method),
          query: new URLSearchParams("auth_token=fixture"),
          headers: {
            "clockify-signature": "fixture",
            "clockify-webhook-event-type": "NEW_PROJECT",
          },
        };
        r.equal(
          register + " retry preserves first binding",
          ["repair append", "register twice", "dispatch"],
          [retryFailed, manifest[field], (await addon.handle(signed)).status],
          [false, [descriptor], 203],
        );
      }
    }
  }
}

export async function run(r) {
  limits(r);
  await verifiedRoutes(r);
  for (const [register, field, method, descriptor] of kinds) {
    const settings = field === "settings";
    for (const freeze of settings
      ? ["property"]
      : ["array", "property", "property with mutable array"]) {
      const manifest = { ...base };
      if (freeze === "array") manifest[field] = Object.freeze([]);
      else {
        if (freeze === "property with mutable array") manifest[field] = [];
        Object.freeze(manifest);
      }
      const manifestBefore = structuredClone(manifest);
      const addon = build(manifest);
      const before = addon.getRegisteredRequests();
      const rejected = throws(() => addon[register](descriptor, respond(203)));
      const steps = ["freeze manifest " + freeze, register + "(/item)"];
      const status = (await addon.handle(request(method))).status;
      r.equal(
        register + " atomic on frozen " + freeze,
        steps,
        [rejected, addon.getManifest(), addon.getRegisteredRequests(), status],
        [true, manifestBefore, before, 404],
      );
    }

    const declared = settings ? descriptor : [descriptor];
    const addon = build({ ...base, [field]: declared });
    addon.registerHandler("/item", method, respond(201));
    const rejected = throws(() => addon[register](descriptor, respond(203)));
    const observed = (await addon.handle(request(method))).status;
    r.equal(
      register + " recognizes binding ownership",
      [
        "predeclare " + field,
        "bind manual handler",
        register + " with another handler",
        "dispatch /item",
      ],
      [rejected, observed],
      [true, 201],
    );

    const fresh = build({ ...base });
    fresh[register](descriptor, respond(201));
    const failed = throws(() =>
      fresh[register](structuredClone(descriptor), respond(203)),
    );
    r.equal(
      "identical " + register + " reuses handler",
      [register, "repeat registration", "dispatch"],
      [failed, (await fresh.handle(request(method))).status],
      [false, 201],
    );

    const manifest = { ...base, ...(settings ? {} : { [field]: [] }) };
    const collision = build(manifest);
    collision.registerHandler("/item", method, respond(201));
    const initial = structuredClone(manifest);
    const refused = throws(() => collision[register](descriptor, respond(203)));
    r.equal(
      "ordinary " + register + " conflict atomic",
      ["bind manual route", register],
      [refused, manifest, (await collision.handle(request(method))).status],
      [true, initial, 201],
    );
  }
  const addon = build({ ...base });
  addon.registerHealthEndpoint("/health");
  r.equal(
    "health route shares registered path index",
    ["register health", "dispatch", "repeat registration"],
    [
      (await addon.handle(request("GET", "/health"))).status,
      throws(() => addon.registerHealthEndpoint("/health")),
      addon.getManifest(),
    ],
    [200, true, base],
  );
  const steps = [],
    limit = new Set(addon.getRegisteredRequests().map((x) => x.path)).size;
  for (const path of ["/one", "/two", "/three"]) {
    steps.push("GET " + path);
    const response = await addon.handle(request("GET", path));
    r.equal("route miss returns 404", steps, response.status, 404);
    const size = addon.allowedMethodsByPath.size;
    r.equal(
      "path cache bounded by registered paths",
      steps,
      size > limit ? size : "within bound",
      "within bound",
    );
  }
  for (const mode of ["sequential", "overlap"]) {
    let calls = 0,
      refused = false;
    const app = build({ ...base });
    app.registerHandler("/item", "GET", () => {
      calls++;
      return { status: 203 };
    });
    app.use(async (req, next) => {
      const first = next(req);
      if (mode === "sequential") await first;
      try {
        await next(req);
      } catch {
        refused = true;
      }
      return first;
    });
    r.equal(
      "middleware next single-use",
      ["dispatch GET", "middleware calls next twice (" + mode + ")"],
      [(await app.handle(request("GET"))).status, calls, refused],
      [203, 1, true],
    );
  }
}
