import { generateKeyPair, exportSPKI, SignJWT } from "jose";
import { source, requireSource, deferred } from "./harness.mjs";

async function pendingImport(r, Parser, pem, token) {
  const subtle = crypto.subtle;
  const original = subtle.importKey;
  const saved = Object.getOwnPropertyDescriptor(subtle, "importKey");
  let attempts = 0;
  const first = deferred();
  const entered = deferred();
  subtle.importKey = async function (...args) {
    if (args[0] === "spki" && ++attempts === 1) {
      entered.resolve();
      return first.promise;
    }
    return original.apply(this, args);
  };
  try {
    const parse = () =>
      new Parser("fixture", pem).parseClaims(token).then(
        () => "verified",
        () => "rejected",
      );
    const pending = Promise.all([parse(), parse()]);
    await entered.promise;
    await new Promise((resolve) => setImmediate(resolve));
    first.reject(Error("fixture import failure"));
    const results = await pending;
    r.equal(
      "pending PEM import shared across parsers",
      ["parse twice", "fail pending import"],
      [attempts, results],
      [1, ["rejected", "rejected"]],
    );
    const retry = await parse();
    const cached = await parse();
    r.equal(
      "failed PEM import permits retry",
      ["retry import", "reuse resolved key"],
      [attempts, retry, cached],
      [2, "verified", "verified"],
    );
  } finally {
    if (saved) Object.defineProperty(subtle, "importKey", saved);
    else delete subtle.importKey;
  }
}

export async function run(r) {
  const { ClockifySignatureParser } = source(
    "clockify/clockify-signature-parser",
  );
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const other = await generateKeyPair("RS256");
  const parser = new ClockifySignatureParser("fixture", publicKey);
  let trace = [];
  source("shared/constant-time");
  const module =
    requireSource.cache[
      requireSource.resolve("../addon-sdk/src/shared/constant-time.ts")
    ];
  const original = module.exports;
  const imports = [
    "clockify-request-verifiers",
    "clockify-request-handlers",
  ].map((file) =>
    requireSource.resolve(`../addon-sdk/src/clockify/${file}.ts`),
  );
  const cached = imports.map((path) => [path, requireSource.cache[path]]);
  let wire;
  try {
    for (const path of imports) delete requireSource.cache[path];
    module.exports = {
      ...original,
      constantTimeEqual(...args) {
        trace.push("compare");
        return original.constantTimeEqual(...args);
      },
    };
    ({ withClockifyVerifiedWebhookRequest: wire } = source(
      "clockify/clockify-request-handlers",
    ));
  } finally {
    module.exports = original;
    for (const [path, previous] of cached) {
      if (previous) requireSource.cache[path] = previous;
      else delete requireSource.cache[path];
    }
  }

  const observedParser = {
    async parseClaims(value) {
      trace.push("verify");
      const claims = await parser.parseClaims(value);
      trace.push("verified");
      return claims;
    },
  };
  for (const [label, options] of [
    [
      "both",
      {
        expectedWebhookAuthToken: "fixture",
        getExpectedWebhookAuthToken: async () => "fixture",
      },
    ],
    ["neither", {}],
    ["blank fixed", { expectedWebhookAuthToken: " \t " }],
  ]) {
    let rejected = false;
    try {
      wire(parser, { expectedEventType: "event", ...options }, () => ({
        status: 200,
      }));
    } catch {
      rejected = true;
    }
    r.equal(
      "startup rejects " + label,
      ["configure " + label + " source", "construct webhook handler"],
      rejected,
      true,
    );
  }

  const fixtures = [
    ["valid", {}],
    ["other workspace", { workspaceId: "other" }],
    ["other add-on", { addonId: "other" }],
    ["missing workspace", { workspaceId: undefined }],
    ["missing add-on", { addonId: undefined }],
    ["blank workspace", { workspaceId: " " }],
    ["blank add-on", { addonId: " " }],
    ["wrong subject", { sub: "other" }],
    ["wrong issuer", { iss: "other" }],
    ["wrong type", { type: "other" }],
    ["invalid signature", {}],
  ];
  for (const [label, override] of fixtures) {
    const claims = {
      type: "addon",
      iss: "clockify",
      sub: "fixture",
      workspaceId: "W",
      addonId: "X",
      ...override,
    };
    const token = await new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256" })
      .sign(label === "invalid signature" ? other.privateKey : privateKey);
    if (label === "valid") {
      await pendingImport(
        r,
        ClockifySignatureParser,
        await exportSPKI(publicKey),
        token,
      );
      for (const kind of ["fixed", "lookup"]) {
        const headers = {
          "clockify-signature": token,
          "clockify-webhook-event-type": "event",
        };
        const policy = {
          expectedEventType: "event",
          expectedWorkspaceId: "W",
          ...(kind === "fixed"
            ? { expectedWebhookAuthToken: token }
            : { getExpectedWebhookAuthToken: async () => token }),
        };
        const started = deferred(),
          resume = deferred();
        const handler = wire(
          {
            async parseClaims(value) {
              started.resolve();
              await resume.promise;
              return parser.parseClaims(value);
            },
          },
          policy,
          (_req, _claims, context) => ({
            status: 200,
            body: context.eventType,
          }),
        );
        policy.expectedWorkspaceId = "changed";
        const result = handler({ method: "POST", path: "/item", headers });
        await started.promise;
        headers["clockify-signature"] = "changed";
        headers["clockify-webhook-event-type"] = "changed";
        resume.resolve();
        const response = await result;
        r.equal(
          kind + " uses wiring policy and captured envelope",
          [
            "wire W",
            "edit caller policy",
            "start parsing",
            "edit headers",
            "finish parsing",
          ],
          [response.status, response.body],
          [200, "event"],
        );
      }
    }
    const validSignature = ![
      "wrong subject",
      "wrong issuer",
      "wrong type",
      "invalid signature",
    ].includes(label);
    for (const scoped of [true, false])
      for (const sourceKind of ["fixed", "lookup"])
        for (const event of ["event", "different", undefined])
          for (const match of [true, false]) {
            trace = [];
            const expectedWebhookAuthToken = match ? token : "different";
            const options =
              sourceKind === "fixed"
                ? { expectedWebhookAuthToken }
                : {
                    getExpectedWebhookAuthToken: async ({
                      workspaceId,
                      addonId,
                      eventType,
                    }) => {
                      trace.push(
                        "lookup " + [workspaceId, addonId, eventType].join("/"),
                      );
                      return expectedWebhookAuthToken;
                    },
                  };
            const handler = wire(
              observedParser,
              {
                ...options,
                expectedEventType: "event",
                ...(scoped
                  ? { expectedWorkspaceId: "W", expectedAddonId: "X" }
                  : {}),
              },
              () => {
                trace.push("dispatch");
                return { status: 200 };
              },
            );
            const qualified =
              validSignature &&
              Boolean(claims.workspaceId?.trim()) &&
              Boolean(claims.addonId?.trim()) &&
              (!scoped ||
                (claims.workspaceId === "W" && claims.addonId === "X")) &&
              event === "event";
            const expected = ["verify"];
            if (validSignature) expected.push("verified");
            if (qualified) {
              if (sourceKind === "lookup")
                expected.push(
                  "lookup " +
                    [claims.workspaceId, claims.addonId, event].join("/"),
                );
              expected.push("compare");
              if (match) expected.push("dispatch");
            }
            const { status } = await handler({
              method: "POST",
              path: "/item",
              headers: {
                "clockify-signature": token,
                "clockify-webhook-event-type": event,
              },
            });
            const steps = [
              sourceKind +
                (scoped
                  ? " route scoped to W/X"
                  : " route for any installation"),
              label + " JWT",
              (event ?? "missing") + " event header",
              match ? "matching stored value" : "different stored value",
            ];
            r.equal(sourceKind + " verification order", steps, trace, expected);
            r.equal(
              sourceKind + " delivery decision",
              steps,
              status,
              qualified && match ? 200 : 401,
            );
            r.count("signed request cases");
          }
  }
}
