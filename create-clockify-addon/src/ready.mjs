import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { approvalFinding, unapproved, workflowFiles } from "./approval.mjs";
import { cronAdvice } from "./cron.mjs";
import { auditGap } from "./dependency-audit.mjs";
import { older } from "./node-version.mjs";
import { testedRule } from "./decision-proofs.mjs";
import { decisionsRule } from "./open-questions.mjs";
import { invariantsTest } from "./e2e.mjs";
import { againCheck, outsideCheck, packageCheck } from "./outside.mjs";
import { lastVerify } from "./last-verify.mjs";
import { lookAlikeCheck } from "./look-alikes.mjs";
import { watchTests } from "./own-tests.mjs";
import { plantedCheck } from "./planted/report.mjs";
import { checkPlantedBugs } from "./planted/run.mjs";
import { watchedSchemas } from "./planted/schemas.mjs";
import { load, removeFolder, run } from "./project-tools.mjs";
import { AddonSpecError } from "./schema.mjs";
import { checkAddonScopes } from "./scopes.mjs";
import { checkGeneratedAddon } from "./spec.mjs";
import { keyRule, listingRule, planRule, storageRule } from "./spec-rules.mjs";

const sdkPackage = "@apet97/clockify-addon-sdk";
/** Also enough for a job of a Worker that takes all the runs of `jobs.people`. */
const probeTimeoutMs = 240_000;
const auditTimeoutMs = 60_000;
const invariantsTimeoutMs = 600_000;
const placeholderDatabase = "00000000-0000-0000-0000-000000000000";
const sourceFile = /\.(?:[cm]?[jt]s|html|css)$/;
const jwt = /eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/g;
const nodeWarning =
  /^\(node:\d+\) (?:\[[^\]]+\] )?\w*Warning:|^\(Use `[^`]+ --trace-[\w-]+ \.\.\.` to show where /;
const internalFrame = /\(node:|^at node:/;
const minimumNode = /^>=\s*(\d+\.\d+\.\d+)$/;
const shownLines = 2;
const projectFailures = new Set([
  "E_GENERATED_DRIFT",
  "E_MISSING_HANDLER",
  "E_UNUSED_HANDLER",
]);
const bootstrap =
  "const [probe, output, again] = process.argv.slice(1); import(probe).then(({ main }) => main((name) => import(name), output, again && JSON.parse(again)));";
const rules = [
  {
    id: "source.hosts",
    status: "fail",
    // The documentation and the help pages have one address for every customer.
    pattern:
      /https?:\/\/(?!docs\.clockify\.me\b|(?:www\.)?clockify\.me\/help\b)[\w.-]*clockify\.me\b/g,
    passed: "No fixed Clockify hosts in src.",
    failed: "Use the API URLs from the token claims. Fixed Clockify hosts in",
  },
  {
    id: "source.secrets",
    status: "fail",
    pattern:
      /eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/g,
    passed: "No tokens or private keys in src.",
    failed: "Move tokens and keys to the host secret store. Found in",
  },
  {
    id: "source.logging",
    status: "fail",
    pattern:
      /console\.\w+\([^)]*(?:token|authorization|secret|password|api.?key)/gi,
    passed: "No log call names a token or credential.",
    failed: "Do not log tokens or credentials. Check",
  },
  {
    id: "source.ids",
    status: "warn",
    pattern: /["'`][0-9a-f]{24}["'`]/g,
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
/** The published Marketplace guidance that each check enforces. A local budget is marked as local. */
export const readinessGuidance = {
  spec: manifestDocs,
  approval: "local check: the approval covers the request, spec and invariants",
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
  decisions: "local check: each question of the spec has an answer",
  "decisions.tested":
    "local check: a rule, a step or a test tries each recorded answer",
  outside: publishing + "#data-protection",
  packages: publishing + "#data-protection",
  runtime: checklist + "#configurations",
  manifest: manifestDocs,
  hsts: publishing + "#data-protection",
  "auth.unsigned": publishing + "#authentication-authorization",
  "auth.foreign": checklist + "#token-verification",
  "lifecycle.installed": checklist + "#lifecycle",
  "tokens.stored": publishing + "#data-protection",
  "secrets.stored": publishing + "#data-protection",
  "components.render": docs + "build/manifest/components.html",
  "components.headers": publishing + "#application-security",
  "components.access": checklist + "#testing-on-multiple-environments",
  "components.managers":
    "local check: a team manager can open what the owner and a member can",
  "pages.viewers":
    "local check: a member sees no result that the spec keeps for admins",
  "tests.routes": "local check: a written test checks each view and action",
  "routes.success": "local check: each view and action answers with success",
  "pages.buttons":
    "local check: the forms and buttons of the pages work, and the pages still open after them",
  "actions.access": publishing + "#authentication-authorization",
  "links.open": "local check: a link opens for a person without a login",
  "names.escaped": "local check: a name with &lt;b&gt; and quotes stays text",
  "workspaces.apart":
    "local check: two workspaces in one database do not see each other",
  "pages.people":
    "local check: the pages open without a long wait with 300 people",
  "jobs.people":
    "local check: the jobs of a Worker stay below the limits of D1 with 300 people",
  "jobs.requests":
    "local check: a job that starts every few minutes leaves requests for the pages with 300 people",
  webhooks: checklist + "#webhooks",
  "webhooks.bodies":
    "local check: a recording shows the body of each webhook event",
  "jobs.schedules": "local check: scheduled jobs start and succeed",
  "jobs.work": "local check: each job runs and calls Clockify",
  "jobs.messages":
    "local check: a job goes on when an outside service refuses one message",
  "messages.again":
    "local check: a person can send a message again that waits for one",
  "work.seen": "local check: the run saw a write or a job do its work",
  "lists.complete": "local check: lists are read to their last page",
  "input.wrong": "local check: wrong input gets an answer below 500",
  "records.alike":
    "local check: two time entries or expenses that look alike are not taken for one",
  "updates.kept":
    "local check: an update keeps the fields that its body does not name",
  "pages.outage": "local check: pages answer while Clockify fails",
  "settings.limited":
    "local check: a write of the settings event comes again after a rate limit",
  "requests.limited":
    "local check: a request answers in time while Clockify refuses its writes",
  "webhooks.limited":
    "local check: a write of a webhook comes later when a rate limit refused it",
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
    "local check: the Clockify emulator refuses no request of the add-on, and the report names the answers that no recording shows",
  planted: "local check: the tests and invariants notice a broken add-on",
  dependencies: publishing + "#application-security",
};

const result = (id, failures, passed, failed, status = "fail") =>
  failures.length
    ? { id, status, message: `${failed} ${failures.join(", ")}.` }
    : { id, status: "pass", message: passed };

/**
 * The webhook events of the manifest whose body no recording shows. Every offline test of such an event uses a body that
 * the emulator made up, so a test that passes says nothing about the fields that Clockify sends.
 */
function madeUpBodies(directory, manifest) {
  const sdk = load("@apet97/clockify115-sdk/webhook-codecs", directory);
  const events = [
    ...new Set((manifest.webhooks ?? []).map(({ event }) => event)),
  ].filter((event) => sdk?.WEBHOOK_PAYLOAD_EVIDENCE[event] === "unverified");
  return events.length
    ? [
        {
          id: "webhooks.bodies",
          status: "warn",
          message: `No recording holds a body that Clockify sent for ${events.join(", ")}, so every offline test uses one that the emulator made up. Read the record again from Clockify in the handler, and do not rely on the fields of the body. Try the event in a real workspace.`,
        },
      ]
    : [];
}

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

function deployment(target, files, spec) {
  const { wrangler = "", ignore = "" } = files;
  const config = [];
  if (target.store === "d1") {
    const advice = cronAdvice(wrangler, spec);
    if (advice) config.push(advice);
    if (/^ADDON_KEY\s*=/m.test(wrangler))
      config.push("store ADDON_KEY with wrangler secret put");
  }
  for (const name of [".env", ".dev.vars"])
    if (!ignore.split("\n").some((line) => line.startsWith(name)))
      config.push(`ignore ${name} files in .gitignore`);
  // Only npm run deploy knows the ID, and it creates the database only while the placeholder is there.
  const undeployed =
    target.store === "d1" && wrangler.includes(placeholderDatabase);
  return [
    storageRule(target.store),
    undeployed && !config.length
      ? {
          id: "deployment",
          status: "warn",
          message:
            "npm run deploy creates the D1 database and writes its ID to wrangler.toml. Keep the placeholder there until then.",
        }
      : result(
          "deployment",
          config,
          "The deployment files keep secrets out of the repository.",
          "Before deployment,",
        ),
  ];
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
  const floor = minimumNode.exec(range || "")?.[1];
  if (floor && older(process.versions.node, floor))
    return `The D1 checks run miniflare, which needs Node ${floor} or later. This is Node ${process.versions.node}.`;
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

/**
 * The runtime checks and, when the add-on ran, the requests that the Clockify emulator refused it and the messages of
 * its jobs. `again` names a message of an earlier run, which comes once more with this message refused.
 */
async function runtime(directory, store, signal, again) {
  const failed = (message) => ({
    checks: [{ id: "runtime", status: "fail", message }],
  });
  const reason = await blocked(directory, store);
  if (reason) return failed(reason);
  const scratch = await mkdtemp(join(tmpdir(), "clockify-ready-"));
  const output = join(scratch, "checks.json");
  try {
    const probe = new URL("./probe.mjs", import.meta.url).href;
    const { flags, options } = watchedSchemas(directory, scratch);
    const child = await run(
      process.execPath,
      [
        ...[...flags, "--import", "tsx", "-e", bootstrap, probe, output],
        ...(again ? [JSON.stringify(again)] : []),
      ],
      directory,
      { ...options, timeout: probeTimeoutMs, signal },
    );
    const checks = await readFile(output, "utf8").catch(() => undefined);
    if (checks) return JSON.parse(checks);
    return failed(await stopped(child, directory));
  } finally {
    await removeFolder(scratch);
  }
}

/**
 * What the output of tests says about the requests that the Clockify twin did not answer. The SDK writes a line for each
 * operation that the twin refused, and for each write that a transport of the project answered in its place. `inferred`
 * names the operations that the twin answered without a recording in the checks of `--ready`.
 */
export function twinAnswers(output, inferred = []) {
  const linesOf = (code) =>
    [...new Set(output.match(new RegExp(`\\b${code} .*`, "g")) ?? [])].join(
      " ",
    );
  const refused = linesOf("E_TWIN_REFUSAL");
  const replaced = linesOf("E_TWIN_STAND_IN");
  return {
    status: refused ? "fail" : replaced ? "warn" : "pass",
    message: [
      !refused &&
        !replaced &&
        "The Clockify emulator refused no request of the add-on.",
      refused &&
        `The Clockify emulator has no measured answer for some requests of the add-on. Compare each with a real workspace, or have its answer recorded (CLOCKIFY_TWIN_PROBE_QUEUE=<file> collects them). ${refused}`,
      replaced &&
        `The project's tests answer some writes of the add-on in place of the emulator, so they pass whatever Clockify does with such a write. Send each on with next(request), or compare it with a real workspace. ${replaced}`,
      inferred.length &&
        `In the runtime checks, the emulator answered these operations from its behaviour model or by inference, not from a recording: ${inferred.join(", ")}. Try them in a real workspace.`,
    ]
      .filter(Boolean)
      .join(" "),
  };
}

/** The line that checkInvariants writes when at least one rule held in at least one run. */
const rulesHeld = /\bcheckInvariants: [1-9]\d* rules? held in [1-9]\d* runs?\./;

/** Node 22 reports as TAP when no terminal reads it. `failureText` reads the reporter that later versions take. */
export const testArguments = (files) => [
  "--import",
  "tsx",
  "--test",
  "--test-reporter=spec",
  ...files,
];

/** Run test files of the project. */
const projectTests = (directory, files, timeout, signal, env) =>
  run(process.execPath, testArguments(files), directory, {
    timeout,
    signal,
    env,
  });

/** Whether the text of workflow/invariants.ts is still without a rule, as `--request` writes it. In doubt it has one. */
export function withoutRule(text = "") {
  const code = text.replace(/^\s*(?:\/\/|\/?\*).*$/gm, "");
  return /\binvariants:\s*\[\s*\]/.test(code) && !/\bcheck\b/.test(code);
}

/** Added to a verdict that comes from the last green `npm run verify`. */
const fromVerify =
  "The last npm run verify showed it, and nothing has changed since.";

/** Run the project's own rules in random workspaces, from its invariant test. `shown` is the output of a run that passed. */
async function invariants(directory, signal, env, shown) {
  if (!existsSync(join(directory, invariantsTest))) {
    const rules = existsSync(join(directory, workflowFiles.invariants));
    return {
      check: {
        id: "invariants",
        status: "warn",
        message: `The project has no ${invariantsTest}, so no rule of the add-on was checked in other plans, roles, currencies and time zones. ${rules ? "" : `Declare rules with defineInvariants in ${workflowFiles.invariants}. `}Run npm run regenerate, which writes the test for ${workflowFiles.invariants}.`,
      },
      output: "",
    };
  }
  // An output without a rule that held is no verdict, so the test runs again.
  const kept = rulesHeld.test(shown ?? "");
  const child = kept
    ? { stdout: shown, stderr: "", status: "exited with code 0" }
    : await projectTests(
        directory,
        [invariantsTest],
        invariantsTimeoutMs,
        signal,
        env,
      );
  const output = child.stdout + child.stderr;
  const ended = child.status === "exited with code 0";
  // A skipped or empty test also exits with 0.
  const passed = ended && rulesHeld.test(output);
  const none =
    passed &&
    withoutRule(
      await readFile(join(directory, workflowFiles.invariants), "utf8").catch(
        () => undefined,
      ),
    );
  return {
    check: {
      id: "invariants",
      status: none ? "warn" : passed ? "pass" : "fail",
      message: none
        ? `${workflowFiles.invariants} has no rule yet, so only the rules hold that checkInvariants has for every add-on. Write one rule for each promise of the request.`
        : passed
          ? `The rules in ${invariantsTest} hold.${kept ? ` ${fromVerify}` : ""}`
          : ended
            ? `${invariantsTest} ran no rule. Check the rules of the add-on there with checkInvariants, and skip no test.`
            : `${invariantsTest} ${child.status}. ${failureText(output)}`,
    },
    output,
  };
}

/** What checkInvariants writes about each job that had messages for a service. */
const wentOn =
  /\bcheckInvariants: the job (\S+) went on to its other messages when (\S+) refused one\./g;
const single =
  /\bcheckInvariants: the job (\S+) never had two messages for (\S+) in one run\./g;

/**
 * Whether each job that sends messages goes on when a service refuses one. The project's invariants show it. For
 * a job that had several messages in the runtime checks only, `refuse` does these once more with its first one refused.
 */
async function messages(declared, seen, output, refuse) {
  const nameOf = ({ job, service }) => `${job} to ${service}`;
  const named = (pattern) =>
    [...output.matchAll(pattern)].map(([, job, service]) =>
      nameOf({ job, service }),
    );
  const names = new Set([...declared, ...seen].map(nameOf));
  const good = new Set(named(wentOn));
  const alone = new Set(named(single));
  const failures = [];
  for (const { several, first, ...sender } of seen) {
    const name = nameOf(sender);
    if (good.has(name)) continue;
    if (!several) alone.add(name);
    else {
      alone.delete(name);
      const { over, undone } = first ? await refuse(first) : {};
      if (undone) failures.push(undone);
      else if (over) good.add(name);
    }
  }
  const id = "jobs.messages";
  if (!names.size)
    return {
      id,
      status: "skip",
      message: "No job sends a message with ctx.deliver.",
    };
  if (failures.length)
    return { id, status: "fail", message: failures.join(" ") };
  const open = [...names].filter((name) => !good.has(name) && !alone.has(name));
  if (open.length)
    return {
      id,
      status: "warn",
      message: `No run shows what these jobs do when a service refuses one of their messages: ${open.join(", ")}. Let a step of ${invariantsTest} lead to messages for two receivers.`,
    };
  return {
    id,
    status: "pass",
    message: [
      good.size &&
        `These jobs go on when a service refuses one of their messages: ${[...good].join(", ")}.`,
      alone.size &&
        `These jobs never had two messages in one run: ${[...alone].join(", ")}.`,
    ]
      .filter(Boolean)
      .join(" "),
  };
}

/**
 * The part of a test run's output that names the broken rule, or the text of its first error, or its last lines. An
 * error that the add-on logged stands before the report of the failed tests, and is no reason for the failure.
 */
export function failureText(output) {
  const all = output.replace(jwt, "[token]");
  const text = all.slice(Math.max(0, all.lastIndexOf("failing tests:")));
  const rule =
    /Invariant "[^]*?(?=\n\s*Trace:)/.exec(text) ??
    /(?<=\n\s*\w*Error(?: \[\w+\])?: )[^]*?(?=\n\s+at )/.exec(text);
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
    { timeout: auditTimeoutMs, signal },
  );
  const report = parsed(stdout);
  const counts = report?.metadata?.vulnerabilities;
  if (!counts) return auditGap(report, directory);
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

/** The static scope check as readiness checks, and the messages and the records without a key that it saw. A check that cannot run fails, because it proves nothing. */
async function scopes(directory) {
  let report;
  try {
    report = await checkAddonScopes({ directory });
  } catch (error) {
    if (!(error instanceof AddonSpecError)) throw error;
    return {
      messages: [],
      unkeyed: [],
      checks: [
        {
          id: "scopes",
          status: "fail",
          message: `The scope check could not run: ${error.reason}`,
        },
      ],
    };
  }
  const check = report.ok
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
  return {
    messages: report.messages,
    unkeyed: report.unkeyed,
    checks: [
      check,
      ...packageCheck(report.packages),
      ...againCheck(report.messages),
    ],
  };
}

/** The planted bugs as a readiness check. A check that cannot run fails, because it proves nothing. */
async function planted(directory, signal) {
  let report;
  try {
    report = await checkPlantedBugs({ directory, signal });
  } catch (error) {
    if (!(error instanceof AddonSpecError)) throw error;
    return { id: "planted", status: "fail", message: error.reason };
  }
  const { ok, message } = plantedCheck(report);
  return { id: "planted", status: ok ? "pass" : "fail", message };
}

const guided = (check) => ({
  ...check,
  ...(readinessGuidance[check.id] && {
    guidance: readinessGuidance[check.id],
  }),
});

/** Check a spec project against the Marketplace review rules that local code can show. */
export async function checkAddonReadiness(options = {}) {
  const directory = resolve(options.directory ?? ".");
  const checks = [];
  const told = new Set();
  /** Give each check that has its verdict to `onCheck`. One with `found` waits for the tests of the project, until the end. */
  const tell = (ended = false) => {
    for (const check of checks) {
      if (options.signal?.aborted) return;
      if ((check.found && !ended) || told.has(check)) continue;
      told.add(check);
      options.onCheck?.(guided(check));
    }
  };
  /** Do a part of the check. An error of its own is a finding too, so that the report still comes and says why it fails. */
  const part = async (id, work) => {
    try {
      await work();
    } catch (error) {
      options.signal?.throwIfAborted();
      checks.push({
        id,
        status: "fail",
        message: `This check ended with an error, so it says nothing about the add-on. Run it again. The error: ${error?.message ?? error}`,
      });
    }
    tell();
  };
  let decisions;
  try {
    ({ decisions } = await checkGeneratedAddon({ directory }));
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
  const code =
    checks[0].status === "pass" ? await scopes(directory) : undefined;
  if (code) checks.push(...code.checks);
  const stale = await approvalFinding(directory);
  if (stale)
    checks.push({
      id: "approval",
      status: "fail",
      message: `${stale.code} ${stale.message}`,
    });
  const waiting = await unapproved(directory);
  if (waiting)
    checks.push({ id: "approval", status: "warn", message: waiting });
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
  const files = await sources(directory);
  for (const { id, status, pattern, passed, failed } of rules) {
    // A call can go over more than one line, so the pattern reads the whole file.
    const found = files.flatMap(([name, text]) => [
      ...new Set(
        [...text.matchAll(pattern)].map(
          ({ index }) => `${name}:${text.slice(0, index).split("\n").length}`,
        ),
      ),
    ]);
    checks.push(result(id, found, passed, failed, status));
  }
  const target = JSON.parse(pkg).clockifyAddon;
  const compiled = JSON.parse(manifest);
  checks.push(
    planRule(directory, compiled, parsed, options.plan),
    ...deployment(target, { wrangler, ignore }, parsed),
    keyRule(compiled.key, ", then run npm run regenerate"),
    listingRule(compiled),
    ...madeUpBodies(directory, compiled),
    decisionsRule(parsed, decisions),
    ...(await testedRule(directory, parsed)),
    ...outsideCheck(parsed, directory, wrangler),
  );
  tell();
  const running = async () => {
    const probe = await runtime(directory, target.store, options.signal);
    checks.push(...probe.checks);
    tell();
    if (probe.refusals) {
      checks.push(
        ...(await lookAlikeCheck({
          directory,
          unkeyed: code.unkeyed,
          signal: options.signal,
        })),
      );
      tell();
      const own = options.invariants !== false;
      const watch = await watchTests(checks);
      const last = await lastVerify(directory);
      // While a check is open, the tests run again, because the record does not hold what they do.
      const rules = own
        ? await invariants(
            directory,
            options.signal,
            watch.env,
            Object.keys(watch.env).length ? undefined : last?.rules,
          )
        : undefined;
      if (rules) checks.push(rules.check);
      await watch.judge(directory, own && projectTests, options.signal);
      tell();
      const { now, senders } = probe.messages;
      checks.push(
        await messages(
          code.messages,
          senders,
          rules?.output ?? "",
          async (first) => {
            const again = { now, first };
            const { messages: seen } = await runtime(
              directory,
              target.store,
              options.signal,
              again,
            );
            return seen ?? {};
          },
        ),
      );
      checks.push({
        id: "twin.refusals",
        ...twinAnswers(
          [...probe.refusals, rules?.output].join("\n"),
          probe.inferred,
        ),
      });
      tell();
      // An add-on that does not start has no tests to try a bug on.
      if (options.planted !== false)
        await part("planted", async () =>
          checks.push(
            last?.planted
              ? {
                  id: "planted",
                  status: "pass",
                  message: `${last.planted.message}\n${fromVerify}`,
                }
              : await planted(directory, options.signal),
          ),
        );
    }
  };
  if (code) await part("runtime", running);
  if (options.audit !== false)
    await part("dependencies", async () =>
      checks.push(await audit(directory, options.signal)),
    );
  options.signal?.throwIfAborted();
  tell(true);
  return {
    directory,
    ready: checks.every((check) => check.status !== "fail"),
    checks: checks.map(guided),
  };
}
