import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { AddonSpecError } from "./schema.mjs";
import { checkAddonScopes } from "./scopes.mjs";
import { checkGeneratedAddon } from "./spec.mjs";

const sdkPackage = "@apet97/clockify-addon-sdk";
const probeTimeoutMs = 120_000;
const auditTimeoutMs = 60_000;
const invariantsTimeoutMs = 600_000;
const placeholderDatabase = "00000000-0000-0000-0000-000000000000";
/** The manifest key that a project made without --key has until the developer sets the key from the Developer Portal. */
export const placeholderKey = "replace-with-your-unique-addon-key";
const sourceFile = /\.(?:[cm]?[jt]s|html|css)$/;
const jwt = /eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/g;
const nodeWarning =
  /^\(node:\d+\) (?:\[[^\]]+\] )?\w*Warning:|^\(Use `[^`]+ --trace-[\w-]+ \.\.\.` to show where /;
const internalFrame = /\(node:|^at node:/;
const minimumNode = /^>=\s*(\d+)\.(\d+)\.(\d+)$/;
const shownLines = 2;
const projectFailures = new Set([
  "E_GENERATED_DRIFT",
  "E_MISSING_HANDLER",
  "E_UNUSED_HANDLER",
]);
const bootstrap =
  "const [probe, output] = process.argv.slice(1); import(probe).then(({ main }) => main((name) => import(name), output));";
const rules = [
  {
    id: "source.hosts",
    status: "fail",
    pattern: /https?:\/\/[\w.-]*clockify\.me\b/,
    passed: "No fixed Clockify hosts in src.",
    failed: "Use the API URLs from the token claims. Fixed Clockify hosts in",
  },
  {
    id: "source.secrets",
    status: "fail",
    pattern:
      /eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    passed: "No tokens or private keys in src.",
    failed: "Move tokens and keys to the host secret store. Found in",
  },
  {
    id: "source.logging",
    status: "fail",
    pattern:
      /console\.\w+\([^)]*(?:token|authorization|secret|password|api.?key)/i,
    passed: "No log call names a token or credential.",
    failed: "Do not log tokens or credentials. Check",
  },
  {
    id: "source.ids",
    status: "warn",
    pattern: /["'`][0-9a-f]{24}["'`]/,
    passed: "No fixed Clockify IDs in src.",
    failed:
      "Read workspace, user and entity IDs from the request. Fixed IDs in",
  },
];

const docs = "https://dev-docs.marketplace.cake.com/clockify/";
const checklist = docs + "publish/development-checklist.html";
const publishing = docs + "publish/publishing-and-guidelines.html";
const manifestDocs = docs + "build/manifest/index.html";
/** The invariant test that the generator writes and the examples keep under the same name. */
const invariantsTest = "tests/invariants.test.ts";
/** The published Marketplace guidance that each check enforces. A local budget is marked as local. */
export const readinessGuidance = {
  spec: manifestDocs,
  scopes:
    publishing +
    "#data-protection (least privilege) and " +
    manifestDocs +
    "#scopes",
  "source.hosts": checklist + "#configurations",
  "source.secrets": publishing + "#data-protection",
  "source.logging": checklist + "#installation-token",
  "source.ids": checklist + "#configurations",
  plan: manifestDocs + "#subscription-plan",
  storage: checklist + "#lifecycle",
  deployment: publishing + "#data-protection",
  key: manifestDocs + "#top-level-properties",
  listing: publishing + "#how-to-create-add-on",
  runtime: checklist + "#configurations",
  manifest: manifestDocs,
  hsts: publishing + "#data-protection",
  "auth.unsigned": publishing + "#authentication-authorization",
  "auth.foreign": checklist + "#token-verification",
  "lifecycle.installed": checklist + "#lifecycle",
  "tokens.stored": publishing + "#data-protection",
  "components.render": docs + "build/manifest/components.html",
  "components.headers": publishing + "#application-security",
  "components.access": checklist + "#testing-on-multiple-environments",
  webhooks: checklist + "#webhooks",
  "jobs.schedules": "local check: scheduled jobs start and succeed",
  "lifecycle.deleted": checklist + "#lifecycle",
  "lifecycle.cleanup": checklist + "#lifecycle",
  performance:
    "local budget; the guidance is qualitative: " +
    checklist +
    "#loading-time and " +
    checklist +
    "#webhooks",
  "logs.redacted": checklist + "#installation-token",
  errors: "local check: the add-on reports no errors",
  invariants:
    "local check: the add-on's own rules hold in seeded random workspaces",
  "twin.refusals":
    "local check: the Clockify emulator has a measured answer for each request the add-on sends",
  dependencies: publishing + "#application-security",
};

const result = (id, failures, passed, failed, status = "fail") =>
  failures.length
    ? { id, status, message: `${failed} ${failures.join(", ")}.` }
    : { id, status: "pass", message: passed };

async function sources(directory, prefix = "src/") {
  const entries = await readdir(join(directory, prefix), {
    withFileTypes: true,
  }).catch(() => []);
  const found = [];
  for (const entry of entries) {
    const name = prefix + entry.name;
    if (entry.isDirectory()) {
      if (name !== "src/generated")
        found.push(...(await sources(directory, name + "/")));
    } else if (sourceFile.test(name))
      found.push([name, await readFile(join(directory, name), "utf8")]);
  }
  return found;
}

/** The operations listed in each uses array of a spec. */
export function uses(value) {
  if (Array.isArray(value)) return value.flatMap(uses);
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, item]) =>
    key === "uses" && Array.isArray(item) ? item : uses(item),
  );
}

function capabilities(directory) {
  for (const base of [join(directory, "package.json"), import.meta.url]) {
    try {
      return createRequire(base)("@apet97/clockify115-sdk/capabilities");
    } catch (error) {
      if (error.code !== "MODULE_NOT_FOUND") throw error;
    }
  }
}

function plan(directory, manifest, spec, chosen) {
  const sdk = capabilities(directory);
  if (!sdk)
    return {
      id: "plan",
      status: "skip",
      message: "Run npm install to check plan requirements.",
    };
  // A plan switch audits against another plan; the add-on's own minimum is the default.
  const target = chosen ?? manifest.minimalSubscriptionPlan;
  const gaps = [];
  for (const operation of new Set(uses(spec))) {
    const capability = sdk.canPerform(operation, {
      plan: target,
      tokenType: "addonToken",
    });
    if (capability.reason === "plan_feature_unavailable")
      gaps.push(
        `${operation} needs ${capability.requiredPlan} (${capability.requiredFeatures.join(", ")})`,
      );
  }
  return result(
    "plan",
    gaps,
    `Every operation is available on the ${target} plan.`,
    chosen
      ? `These operations are unavailable on the ${target} plan:`
      : "Raise minimalSubscriptionPlan in addon.spec.json or remove the operation:",
  );
}

function deployment(target, files, schedules) {
  const { wrangler = "", ignore = "" } = files;
  const config = [];
  if (target.store === "d1") {
    if (wrangler.includes(placeholderDatabase))
      config.push("replace the D1 database ID in wrangler.toml");
    if (schedules.length && !/^crons\s*=/m.test(wrangler))
      config.push("add the cron trigger to wrangler.toml");
    if (/^ADDON_KEY\s*=/m.test(wrangler))
      config.push("store ADDON_KEY with wrangler secret put");
  }
  for (const name of [".env", ".dev.vars"])
    if (!ignore.split("\n").some((line) => line.startsWith(name)))
      config.push(`ignore ${name} files in .gitignore`);
  return [
    target.store === "memory"
      ? {
          id: "storage",
          status: "fail",
          message:
            "Memory storage loses installations on restart. Choose sqlite, postgres or d1 in addon.spec.json.",
        }
      : {
          id: "storage",
          status: "pass",
          message: `Installations persist in ${target.store}.`,
        },
    result(
      "deployment",
      config,
      "The deployment files keep secrets out of the repository.",
      "Before deployment,",
    ),
  ];
}

function listing(manifest) {
  const missing = ["description", "iconPath"].filter(
    (field) => !manifest[field],
  );
  return result(
    "listing",
    missing,
    "The manifest has a description and an icon.",
    "Add to addon.spec.json:",
    "warn",
  );
}

function run(command, args, cwd, timeout, signal) {
  return new Promise((done) => {
    const started = Date.now();
    const child = spawn(command, args, {
      cwd,
      timeout,
      signal,
      env: { ...process.env, NO_COLOR: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", (error) => {
      if (child.pid === undefined)
        done({ status: "did not start", stdout, stderr: error.message });
    });
    child.on("close", (code, signal) =>
      done({
        status:
          signal === null
            ? `exited with code ${code}`
            : Date.now() - started >= timeout
              ? `ran longer than ${timeout / 1000} seconds`
              : `was stopped by ${signal}`,
        stdout,
        stderr,
      }),
    );
  });
}

/** Say why the add-on cannot run locally from this project, or return undefined. */
export async function blocked(directory, store) {
  const project = createRequire(join(directory, "package.json"));
  const file =
    store === "d1" &&
    project.resolve
      .paths("miniflare")
      ?.map((folder) => join(folder, "miniflare", "package.json"))
      .find((path) => existsSync(path));
  const range = file && parsed(await readFile(file, "utf8"))?.engines?.node;
  const floor = minimumNode
    .exec(range || "")
    ?.slice(1)
    .map(Number);
  const node = process.versions.node.split(".").map(Number);
  const at = floor?.findIndex((part, index) => part !== node[index]) ?? -1;
  if (at >= 0 && node[at] < floor[at])
    return `The D1 checks run miniflare, which needs Node ${floor.join(".")} or later. This is Node ${process.versions.node}.`;
  try {
    project.resolve(sdkPackage);
  } catch (error) {
    if (error.code !== "MODULE_NOT_FOUND") throw error;
    return `${sdkPackage} does not load from this project. Run npm install, or npm run build in a linked SDK checkout.`;
  }
}

/** Mask tokens and project paths in a child's stderr, and keep its first error line and project frame. */
export async function excerpt(stderr, directory) {
  let text = stderr.replace(jwt, "[token]");
  const roots = [directory, await realpath(directory)];
  for (const root of roots.sort((a, b) => b.length - a.length))
    text = text.replaceAll(pathToFileURL(root).href, ".").replaceAll(root, ".");
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !nodeWarning.test(line));
  const error = lines.findIndex((line) => /^\w*Error\b/.test(line));
  return error < 0
    ? lines.slice(0, shownLines)
    : [
        lines[error],
        lines
          .slice(error)
          .find((line) => line.startsWith("at ") && !internalFrame.test(line)),
      ].filter(Boolean);
}

async function stopped({ status, stderr }, directory) {
  const shown = await excerpt(stderr, directory);
  return `The add-on process ${status} before the runtime checks finished. Run npm install, then npm run verify. ${shown.length ? `Its stderr: ${shown.join(" ")}` : "It wrote nothing to stderr."}`;
}

/** The runtime checks and, when the add-on ran, the requests that the Clockify emulator refused it. */
async function runtime(directory, store, signal) {
  const failed = (message) => ({
    checks: [{ id: "runtime", status: "fail", message }],
  });
  const reason = await blocked(directory, store);
  if (reason) return failed(reason);
  const scratch = await mkdtemp(join(tmpdir(), "clockify-ready-"));
  const output = join(scratch, "checks.json");
  try {
    const probe = new URL("./probe.mjs", import.meta.url).href;
    const child = await run(
      process.execPath,
      ["--import", "tsx", "-e", bootstrap, probe, output],
      directory,
      probeTimeoutMs,
      signal,
    );
    const checks = await readFile(output, "utf8").catch(() => undefined);
    if (checks) return JSON.parse(checks);
    return failed(await stopped(child, directory));
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** The lines of a test's output that name a request the Clockify twin refused (formatRefusal in the SDK), each once. */
export const refusalLines = (output) => [
  ...new Set(output.match(/\bE_TWIN_REFUSAL .*/g) ?? []),
];

/** What a refusal means, for a person who has not met one. */
export const refusalMessage = (lines) =>
  `The Clockify emulator has no measured answer for some requests of the add-on. Compare each with a real workspace, or have its answer recorded (CLOCKIFY_TWIN_PROBE_QUEUE=<file> collects them). ${lines.join(" ")}`;

/** Run the project's own rules in random workspaces, from its invariant test. */
async function invariants(directory, signal) {
  if (!existsSync(join(directory, invariantsTest)))
    return {
      check: {
        id: "invariants",
        status: "warn",
        message: `The project has no ${invariantsTest}, so no rule of the add-on was checked in other plans, roles, currencies and time zones. Declare rules with defineInvariants and check them there with checkInvariants.`,
      },
      refusals: [],
    };
  const child = await run(
    process.execPath,
    ["--import", "tsx", "--test", invariantsTest],
    directory,
    invariantsTimeoutMs,
    signal,
  );
  const output = child.stdout + child.stderr;
  const passed = child.status === "exited with code 0";
  return {
    check: {
      id: "invariants",
      status: passed ? "pass" : "fail",
      message: passed
        ? `The rules in ${invariantsTest} hold.`
        : `${invariantsTest} ${child.status}. ${failureText(output)}`,
    },
    refusals: refusalLines(output),
  };
}

/** The part of a test run's output that names the broken rule, or its last lines. */
function failureText(output) {
  const text = output.replace(jwt, "[token]");
  const rule = /Invariant "[^]*?(?=\n\s*Trace:)/.exec(text);
  return (
    rule ? rule[0] : text.trim().split("\n").slice(-shownLines).join(" ")
  ).replace(/\s+/g, " ");
}

function parsed(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

async function audit(directory, signal) {
  const { stdout } = await run(
    "npm",
    ["audit", "--omit=dev", "--json"],
    directory,
    auditTimeoutMs,
    signal,
  );
  const counts = parsed(stdout)?.metadata?.vulnerabilities;
  if (!counts)
    return {
      id: "dependencies",
      status: "warn",
      message: "npm audit did not finish. Run it again with network access.",
    };
  const serious = counts.high + counts.critical;
  return serious
    ? {
        id: "dependencies",
        status: "fail",
        message: `npm audit found ${counts.critical} critical and ${counts.high} high vulnerabilities in production dependencies.`,
      }
    : {
        id: "dependencies",
        status: "pass",
        message:
          "No high or critical vulnerabilities in production dependencies.",
      };
}

/** The static scope check as a readiness check. A check that cannot run fails, because it proves nothing. */
async function scopes(directory) {
  let report;
  try {
    report = await checkAddonScopes({ directory });
  } catch (error) {
    if (!(error instanceof AddonSpecError)) throw error;
    return {
      id: "scopes",
      status: "fail",
      message: `The scope check could not run: ${error.reason}`,
    };
  }
  return report.ok
    ? {
        id: "scopes",
        status: "pass",
        message: [
          `The code calls an operation for each requested scope and declares each call: ${report.scopes.declared.join(", ") || "no scopes"}.`,
          ...report.escapes.map(
            ({ code, message }) => `Accepted ${code}: ${message}`,
          ),
        ].join(" "),
      }
    : {
        id: "scopes",
        status: "fail",
        message: report.findings
          .map(({ code, message }) => `${code} ${message}`)
          .join(" "),
      };
}

/** Check a spec project against the Marketplace review rules that local code can show. */
export async function checkAddonReadiness(options = {}) {
  const directory = resolve(options.directory ?? ".");
  const checks = [];
  try {
    await checkGeneratedAddon({ directory });
    checks.push({
      id: "spec",
      status: "pass",
      message: "The spec, handlers and generated files agree.",
    });
  } catch (error) {
    if (!(error instanceof AddonSpecError) || !projectFailures.has(error.code))
      throw error;
    checks.push({ id: "spec", status: "fail", message: error.message });
  }
  if (checks[0].status === "pass") checks.push(await scopes(directory));
  const read = (name) =>
    readFile(join(directory, name), "utf8").catch(() => "");
  const [spec, manifest, pkg, wrangler, ignore] = await Promise.all(
    [
      "addon.spec.json",
      "manifest.json",
      "package.json",
      "wrangler.toml",
      ".gitignore",
    ].map(read),
  );
  const parsed = JSON.parse(spec);
  const schedules = Object.keys(parsed.jobs ?? {}).filter(
    (id) => parsed.jobs[id].every,
  );
  const files = await sources(directory);
  for (const { id, status, pattern, passed, failed } of rules) {
    const found = files.flatMap(([name, text]) =>
      text
        .split("\n")
        .flatMap((line, index) =>
          pattern.test(line) ? [`${name}:${index + 1}`] : [],
        ),
    );
    checks.push(result(id, found, passed, failed, status));
  }
  const target = JSON.parse(pkg).clockifyAddon;
  const compiled = JSON.parse(manifest);
  checks.push(
    plan(directory, compiled, parsed, options.plan),
    ...deployment(target, { wrangler, ignore }, schedules),
    compiled.key === placeholderKey
      ? {
          id: "key",
          status: "fail",
          message: `The manifest key is the placeholder ${placeholderKey}. Set key in addon.spec.json to the key of the add-on in the Developer Portal, then run npm run regenerate.`,
        }
      : {
          id: "key",
          status: "pass",
          message: `The manifest key is ${compiled.key}.`,
        },
    listing(compiled),
  );
  if (checks[0].status === "pass") {
    const probe = await runtime(directory, target.store, options.signal);
    checks.push(...probe.checks);
    if (probe.refusals) {
      const rules =
        options.invariants === false
          ? undefined
          : await invariants(directory, options.signal);
      if (rules) checks.push(rules.check);
      const refusals = refusalLines(
        [...probe.refusals, ...(rules?.refusals ?? [])].join("\n"),
      );
      checks.push({
        id: "twin.refusals",
        status: refusals.length ? "fail" : "pass",
        message: refusals.length
          ? refusalMessage(refusals)
          : "The Clockify emulator had a measured answer for each request of the add-on.",
      });
    }
  }
  if (options.audit !== false)
    checks.push(await audit(directory, options.signal));
  options.signal?.throwIfAborted();
  return {
    directory,
    ready: checks.every((check) => check.status !== "fail"),
    checks: checks.map((check) =>
      readinessGuidance[check.id]
        ? { ...check, guidance: readinessGuidance[check.id] }
        : check,
    ),
  };
}
