#!/usr/bin/env node
import { parseArgs } from "node:util";
import { appendFileSync, existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { constants } from "node:os";
import { dirname, join, resolve } from "node:path";

import { nodeNotice } from "../src/node-version.mjs";

const notice = nodeNotice(process.versions.node);
if (notice?.stop) {
  console.error(notice.message);
  process.exit(1);
}

// Loaded after the version check, because an older Node cannot load the creator and names another reason.
const { approvalFinding, workflowRunsInvariants } =
  await import("../src/approval.mjs");
const {
  AddonSpecError,
  approveAddon,
  auditAddon,
  buildPreview,
  checkAddonReadiness,
  checkAddonScopes,
  checkGeneratedAddon,
  checkPlantedBugs,
  createFromShape,
  deployAddon,
  doctorAddonSpec,
  findAddonImpact,
  generateApprovedAddon,
  generateFromSpec,
  plantedLines,
  proposeAddon,
  runWorkflow,
  startAddonRequest,
  startAddonStudio,
  runLocalHost,
  startAddonTunnel,
  verifyAddon,
} = await import("../src/index.mjs");
const { impactLines } = await import("../src/impact.mjs");
const { nextSteps } = await import("../src/next-steps.mjs");
const { neverAsked, openLine, openQuestions, whoAnswers } =
  await import("../src/open-questions.mjs");
const { shownFile, verifyProject } = await import("../src/last-verify.mjs");
const { lookAlikeCheck } = await import("../src/look-alikes.mjs");
const { recordAnswers } = await import("../src/planted/record.mjs");
const { complete, plantedCheck, provesMiss, waitsForAnswers } =
  await import("../src/planted/report.mjs");
const { stopSignals } = await import("../src/project-tools.mjs");
const { shapes } = await import("../src/shapes.mjs");
const { planRule } = await import("../src/spec-rules.mjs");
const { counted } = await import("../src/text.mjs");
const { shapeStart, waysToStart } = await import("../src/ways-to-start.mjs");

const HELP = `Usage: create-clockify-addon <directory> --request <text|@file> [--key <key>] [--name <name>]
       create-clockify-addon <directory> --shape <shape> [--request <text|@file>] [--key <key>] [--name <name>]
       create-clockify-addon [directory] --spec <file> [--regenerate | --check [--strict] | --doctor]
       create-clockify-addon [directory] --regenerate | --check [--strict] | --doctor
       create-clockify-addon [directory] --ready [--plan PLAN] [--json]
       create-clockify-addon [directory] --impact <operation[,operation]|@drift-report.json> [--json]
       create-clockify-addon [directory] --verify
       create-clockify-addon [directory] --planted [--within <seconds>] [--part <number>/<of>] [--json]
       create-clockify-addon [directory] --deploy [--config <file>] [--force]
       create-clockify-addon [directory] --studio [--port <port>]
       create-clockify-addon [directory] --tunnel <hostname> [--tunnel-name <name>] [--port <port>]
       create-clockify-addon [directory] --host [--offline] [--screenshots <dir>] [--trigger <event>]... [--role <role>] [--plan <plan>] [--currency <code>] [--time-zone <zone>]
       create-clockify-addon [directory] --workflow <start|propose|approve|generate|verify|audit|preview|run> [--by <name>] [--unattended] [--dry-run] [--no-offline] [--json]

Options:
  --shape <shape>              Create a working add-on of one kind, with its spec, handlers, page, invariants and
                               planted bugs. Change it for your request. The questions that a request must answer
                               are open in the spec: --ready and --deploy refuse until each has an answer.
                               The shapes:
${shapes.map(({ name, take }) => `                               ${name}: ${take}`).join("\n")}
  --spec <file>                Generate from a v2 spec. Defaults to the spec directory.
  --regenerate                 Rebuild generated files and add missing handlers. It replaces a file that still
                               holds the text of an older generator, keeps a file that you edited, and prints a
                               kept line when the generator now writes that file differently.
  --check                      Check the spec, handlers and generated files without writing (a file that you
                               edited passes, a file that an older generator wrote fails),
                               and compare the Clockify calls in src with the declared uses and scopes.
  --strict                     With --check: fail on a handler that is still the generated stub, instead of
                               listing it as pending. npm run verify uses it.
  --doctor                     Check the spec and handler list without writing.
  --ready                      Check Marketplace readiness, with the add-on running in the emulator.
  --plan PLAN                  With --ready, check the operations against PLAN instead of minimalSubscriptionPlan.
  --impact <operations|@file>  List each handler and file line that uses the Clockify operations, such as
                               projects.create,tags.list, directly or through a helper. With @ and the
                               drift-report.json of clockify-ts-sdk, take the drifted operations from it. The
                               directory is one project or a folder of projects.
  --verify                     Run npm run verify:steps, all checks of the project, and keep the result in dist. While
                               no file and no package changes, --ready does not run the same rules and bugs again.
  --planted                    Break a copy of the add-on on purpose, one bug at a time, run the project's tests
                               against each copy and name each bug that no test notices. Exit code 1 when a run
                               proved that the tests miss a bug. npm run verify, --ready and --workflow verify use it.
  --within <seconds>           With --planted: end at this time and say how many of the bugs were tried.
  --part <number>/<of>         With --planted: try one part of the bugs, such as 1/2. All parts try each bug once.
  --json                       With --ready, --impact, --planted or --workflow: print the report as JSON.
  --deploy                     Worker projects: run npm run verify, build, create the D1 database on the
                               first deploy, deploy with wrangler as the Worker named in wrangler.toml,
                               then check that the deployed /manifest answers 200 and validates.
  --config <file>              With --deploy: deploy a test Worker with its own database, from a copy of
                               wrangler.toml with other names, such as wrangler.test.toml. It refuses a file
                               that shares a name, a database or an address with wrangler.toml.
  --force                      With --deploy: deploy even when npm run verify fails.
  --studio                     Run the add-on in the emulator with page previews, events and checks.
  --host                       Install the add-on in a simulated workspace, open each page (in Chrome with --screenshots),
                               deliver each declared webhook from a twin change, uninstall it and check
                               that no data remains. Prints a JSON report. Refuses non-loopback fetch
                               and Chrome traffic; other sockets need --offline.
  --tunnel <hostname>          Serve the add-on from this machine at a named Cloudflare Tunnel's hostname, in
                               developer mode, and print each lifecycle call and webhook that arrives. Install
                               it by link from <hostname>/manifest in a Clockify developer workspace.
  --tunnel-name <name>         With --tunnel: the named tunnel. Default: the hostname's first label.
  --trigger <event>            With --host: make the twin send only this declared webhook event (repeatable).
                               By default the host triggers every declared event, as a user's change in
                               Clockify would, and fails if a handler errors or did not run.
  --offline                    With --host on macOS, also deny all outbound network access at the OS level.
  --no-offline                 With --workflow verify or run: skip the OS-level sandbox, which is the default on
                               macOS. Use it when the command already runs inside a sandbox that sandbox-exec
                               cannot nest in; the host still refuses non-loopback fetches.
  --workflow <step>            The request-to-add-on workflow, one step at a time, or run for all steps in order:
                               start     write workflow/request.md, a starter addon.spec.json and workflow/invariants.ts
                               propose   write workflow/PROPOSAL.md: the questions the request leaves open, spec,
                                         plan of API effects, invariants and risks. It refuses, with
                                         one list, what a later step would refuse without the code.
                                         After an approval it also lists what changed since then
                               approve   record a person's approval of the current proposal (needs --by); it shows
                                         the proposal digest and asks for a one-time code at an interactive terminal.
                                         It refuses while a question has no answer in decisions in addon.spec.json
                               generate  generate the approved project and its invariants test
                               verify    npm run verify, the approved invariants run by the workflow itself, then
                                         the offline local host
                               audit     the readiness audit, including the static scope check, and the approval mode
                               preview   build the deployable bundle in dist/preview and print the deploy command;
                                         --dry-run also starts it offline. It fails until verify and audit have passed
                                         for the current code. It never deploys.
                               run       run the steps in order and report where it stopped (never approves or deploys)
  --request <text|@file>       The feature request in plain language, or @ and a file. Alone it is --workflow start.
  --by <name>                  With --workflow approve: the person who reviewed the proposal.
  --unattended                 With --workflow approve: record the approval without the terminal confirmation, only
                               when the person says so or nobody can answer. The record says unattended; audit and preview report it.
  --dry-run                    With --workflow preview: check the bundle offline.
  --port <port>                Studio port on 127.0.0.1. Default: 4747. With --tunnel, the local port the
                               tunnel serves (default 8788); the add-on listens on the next one.
  --key <key>                  Manifest key assigned to your add-on.
  --name <name>                Add-on display name.
  -h, --help                   Show this help.`;

/** The options that generate, check or run a spec project, whose tests need the newer Node version. */
const projectOptions = [
  "request",
  "shape",
  "spec",
  "regenerate",
  "check",
  "doctor",
  "ready",
  "deploy",
  "studio",
  "tunnel",
  "host",
  "workflow",
];

function studioLine(event) {
  switch (event.type) {
    case "restarting":
      return `Restarting after ${event.file} changed.`;
    case "failed":
      return `The add-on did not start:\n${event.message}`;
    case "stopped":
      return `The add-on process stopped: ${event.message}`;
    case "unwatched":
      return `The Studio stopped watching for changes: ${event.message} Restart it to pick up changes.`;
    case "readiness": {
      const failed = event.report.checks.filter(
        ({ status }) => status === "fail",
      );
      return [
        `Readiness: ${failed.length ? `${failed.length} failed` : "no check failed"}.`,
        ...failed.map(({ id, message }) => `  fail  ${id}: ${message}`),
      ].join("\n");
    }
  }
}

const keptLine = ({ item, message }) => `kept ${item}: ${message}`;

/** The folder of a project, with how many handlers and scopes it has. */
const sizeOf = ({ directory, handlers, scopes }) =>
  `${directory} (${counted(handlers.length, "handler")}, ${counted(scopes.length, "scope")})`;

/** The request text of --request: the text itself, or the content of the file after @. */
const requestOf = (request) =>
  request?.startsWith("@") ? readFile(request.slice(1), "utf8") : request;

const workflowOptions = {
  start: ["request", "key", "name", "json"],
  propose: ["json"],
  approve: ["by", "unattended", "json"],
  generate: ["json"],
  verify: ["offline", "json"],
  audit: ["json"],
  preview: ["dry-run", "json"],
  run: ["offline", "json"],
};

async function workflow(values, positionals) {
  const step = values.workflow;
  const allowed = workflowOptions[step];
  if (!allowed)
    throw new Error(
      `--workflow must be one of: ${Object.keys(workflowOptions).join(", ")}.`,
    );
  const extra = Object.keys(values).filter(
    (key) => key !== "workflow" && !allowed.includes(key),
  );
  if (positionals.length > 1 || extra.length)
    throw new Error(
      `Use --workflow ${step} with at most one directory${allowed.length ? ` and ${allowed.map((key) => "--" + key).join(", ")}` : ""}.`,
    );
  const directory = positionals[0] ?? ".";
  const print = (result, lines) =>
    console.log(
      values.json ? JSON.stringify(result, null, 2) : lines.join("\n"),
    );
  if (step === "start") {
    const result = await startAddonRequest({
      directory,
      request: await requestOf(values.request),
      key: values.key,
      name: values.name,
    });
    print(result, [
      `Started ${result.directory}: ${result.files.join(", ")}.`,
      "Choose the shape that fits the request, or start without one:",
      ...result.shapes.map(
        ({ name, take, leave }) => `  ${name}: ${take} ${leave}`,
      ),
      shapeStart(result.directory),
      "Next, without a shape: write addon.spec.json and workflow/invariants.ts for the request, then run --workflow propose.",
    ]);
  } else if (step === "propose") {
    const result = await proposeAddon({ directory });
    const { approval } = result;
    if (approval?.current) {
      print(result, [
        `Nothing changed since ${approval.approvedBy} approved this proposal on ${approval.approvedAt} (digest ${result.digest}).`,
      ]);
      return;
    }
    const open = result.decisions.filter((decision) => decision.open);
    print(result, [
      `Wrote ${result.proposal} (digest ${result.digest}).`,
      `${result.effects.length} Clockify operations, ${result.invariants.length} invariants, ${result.decisions.length} decisions.`,
      ...(approval?.changes ?? []),
      ...(result.notAsked.length
        ? [
            `Not asked, because the request has no word for them: ${result.notAsked.map(({ id }) => id).join(", ")}. If the add-on does one of these things, record the answer too.`,
          ]
        : []),
      ...(result.untested.length
        ? [
            `No rule and no step tries ${result.untested.map(({ id, needs }) => `${id} (it needs ${needs})`).join(", ")}. Add it to workflow/invariants.ts before the approval, or to a test later.`,
          ]
        : []),
      ...(open.length
        ? [
            ...whoAnswers(open),
            "The proposal is long. This command shows one question, with its example and the spec edit that answers it. Run it for each ID:",
            `  awk '/^##/ { p = /^### .${open[0].id}.:/ } p' '${result.proposal.replaceAll("'", `'\\''`)}'`,
            "Write the answers in addon.spec.json, then propose again. The approval is refused until then.",
          ]
        : [
            "Stop here: a person reviews the proposal and approves it with --workflow approve --by <name>.",
          ]),
    ]);
  } else if (step === "approve") {
    const result = await approveAddon({
      directory,
      by: values.by,
      unattended: values.unattended,
    });
    print(result, [
      result.mode === "attended"
        ? `Approved ${result.digest} by ${result.approvedBy}. Next: --workflow generate.`
        : `Recorded an UNATTENDED approval of ${result.digest} by ${result.approvedBy}: no person confirmed it at a terminal. The audit and the preview report it. Next: --workflow generate.`,
    ]);
  } else if (step === "generate") {
    const result = await generateApprovedAddon({ directory });
    print(result, [
      `Generated ${sizeOf(result)}.`,
      ...result.kept.map(keptLine),
      result.stubs.length
        ? `Write the logic of: ${result.stubs.join(", ")}. Then run --workflow verify.`
        : "Next: --workflow verify.",
    ]);
  } else if (step === "verify") {
    const result = await verifyAddon({ directory, offline: values.offline });
    print(
      result,
      result.checks.map(
        ({ id, ok, message }) => `${ok ? "pass" : "fail"}  ${id}: ${message}`,
      ),
    );
    if (!result.ok) process.exitCode = 1;
  } else if (step === "audit") {
    const result = await auditAddon({ directory });
    print(
      result,
      result.checks.map(
        ({ status, id, message }) =>
          `${status.padEnd(4)}  ${id.padEnd(19)} ${message}`,
      ),
    );
    if (!result.ready) process.exitCode = 1;
  } else if (step === "preview") {
    const result = await buildPreview({ directory, dryRun: values["dry-run"] });
    print(result, [
      `Built ${result.folder}/${result.bundle.file} (sha256 ${result.bundle.sha256}).`,
      ...(result.dryRun ? [`Dry run: ${result.dryRun.message}`] : []),
      ...result.blockers.map((line) => `Before deploying: ${line}`),
      "Deploy command (not run):",
      ...result.deploy.map((line) => `  ${line}`),
    ]);
    if (!result.ok) process.exitCode = 1;
  } else {
    const result = await runWorkflow({ directory, offline: values.offline });
    print(result, [
      ...result.steps.map(
        ({ step: name, status, message }) =>
          `${status.padEnd(7)}  ${name.padEnd(8)} ${message}`,
      ),
      result.ok
        ? "The workflow is complete. Deploying the preview is a separate decision; the commands are in dist/preview/preview.json."
        : `Stopped at ${result.stoppedAt}. Next: ${result.next}`,
    ]);
    if (!result.ok) process.exitCode = 1;
  }
}

/** The options for a new project. The creator before 2.0 had more, and the answer to them names their new place. */
const newProjectOptions = ["request", "key", "name"];

try {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      shape: { type: "string" },
      spec: { type: "string", multiple: true },
      check: { type: "boolean" },
      strict: { type: "boolean" },
      doctor: { type: "boolean" },
      ready: { type: "boolean" },
      impact: { type: "string" },
      deploy: { type: "boolean" },
      planted: { type: "boolean" },
      verify: { type: "boolean" },
      within: { type: "string" },
      part: { type: "string" },
      force: { type: "boolean" },
      config: { type: "string" },
      json: { type: "boolean" },
      studio: { type: "boolean" },
      host: { type: "boolean" },
      offline: { type: "boolean" },
      "no-offline": { type: "boolean" },
      workflow: { type: "string" },
      request: { type: "string" },
      by: { type: "string" },
      unattended: { type: "boolean" },
      "dry-run": { type: "boolean" },
      screenshots: { type: "string" },
      trigger: { type: "string", multiple: true },
      tunnel: { type: "string" },
      "tunnel-name": { type: "string" },
      role: { type: "string" },
      currency: { type: "string" },
      "time-zone": { type: "string" },
      port: { type: "string" },
      regenerate: { type: "boolean" },
      runtime: { type: "string" },
      features: { type: "string" },
      "schema-version": { type: "string" },
      key: { type: "string" },
      name: { type: "string" },
      plan: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
    strict: true,
  });
  if (notice && projectOptions.some((name) => values[name] !== undefined))
    console.error(notice.message);
  if (values["no-offline"]) {
    if (values.offline)
      throw new Error("Use either --offline or --no-offline, not both.");
    delete values["no-offline"];
    values.offline = false;
  }

  // In a checkout, an older build refuses what this creator writes, and nothing in that error names the build.
  const record = new URL(
    "../../addon-sdk/scripts/build-record.mjs",
    import.meta.url,
  );
  const writes =
    values.regenerate || ["generate", "run"].includes(values.workflow);
  const stale =
    writes && existsSync(record) && (await import(record.href)).staleBuild();

  if (stale) {
    console.error(stale);
    process.exitCode = 1;
  } else if (values.help) {
    console.log(HELP);
  } else if (values.workflow !== undefined) {
    await workflow(values, positionals);
  } else if (values.shape !== undefined) {
    const allowed = ["shape", "request", "key", "name"];
    if (
      positionals.length !== 1 ||
      Object.keys(values).some((key) => !allowed.includes(key))
    )
      throw new Error(
        "Use --shape with one new directory, --request, --key and --name. Set the runtime and the plan in addon.spec.json.",
      );
    const [directory] = positionals;
    const result = await createFromShape({
      directory,
      shape: values.shape,
      key: values.key,
      name: values.name,
      request: await requestOf(values.request),
    });
    console.log(
      [
        `Created ${result.directory} from the shape ${result.shape}. It passes npm run verify as it is. npm run ready and --deploy refuse until each question below has an answer.`,
        openQuestions(
          JSON.parse(
            await readFile(join(result.directory, "addon.spec.json"), "utf8"),
          ),
        ),
        neverAsked(result.decisions),
        ...(await nextSteps(result.directory)),
      ]
        .filter((line) => line !== undefined)
        .join("\n"),
    );
  } else if (values.studio) {
    const port = values.port === undefined ? undefined : Number(values.port);
    if (
      positionals.length > 1 ||
      Object.keys(values).some((key) => !["studio", "port"].includes(key)) ||
      (port !== undefined &&
        !(Number.isInteger(port) && port >= 0 && port <= 65535))
    )
      throw new Error(
        "Use --studio with at most one directory and a --port from 0 to 65535.",
      );
    const studio = await startAddonStudio({
      directory: positionals[0],
      port,
      onEvent: (event) => console.log(studioLine(event)),
    });
    console.log(`Add-on Studio: ${studio.url}\nPress Ctrl+C to stop.`);
    process.once("SIGINT", () => studio.close());
  } else if (values.tunnel !== undefined) {
    const port = values.port === undefined ? undefined : Number(values.port);
    if (
      positionals.length > 1 ||
      Object.keys(values).some(
        (key) => !["tunnel", "tunnel-name", "port"].includes(key),
      )
    )
      throw new Error(
        "Use --tunnel with at most one directory, --tunnel-name and --port.",
      );
    // A signal stops the add-on and cloudflared too, also while they start. A second one ends this process at once.
    const stop = new AbortController();
    let stoppedBy;
    for (const signal of stopSignals)
      process.once(signal, () => {
        stoppedBy ??= signal;
        stop.abort();
      });
    const served = await startAddonTunnel({
      directory: positionals[0],
      hostname: values.tunnel,
      tunnel: values["tunnel-name"],
      port,
      onRequest: (line) => console.log(JSON.stringify(line)),
      signal: stop.signal,
    }).catch((error) => {
      if (!stoppedBy) throw error;
      process.exit(128 + constants.signals[stoppedBy]);
    });
    console.log(
      `Add-on ${served.key} is live at ${served.url} through tunnel ${served.tunnel}.\n` +
        `Install it by link in the developer workspace: ${served.manifestUrl}\nPress Ctrl+C to stop.`,
    );
    const ended = await served.stopped;
    await served.close();
    // Ctrl+C reaches the add-on and cloudflared too; only an exit on its own is an error.
    if (stoppedBy) process.exit(0);
    throw new Error(
      `The ${ended.child} stopped (${ended.code ?? ended.signal}).`,
    );
  } else if (values.host) {
    const allowed = [
      "host",
      "offline",
      "screenshots",
      "trigger",
      "role",
      "plan",
      "currency",
      "time-zone",
    ];
    if (
      positionals.length > 1 ||
      Object.keys(values).some((key) => !allowed.includes(key))
    )
      throw new Error(
        "Use --host with at most one directory, --offline, --screenshots, --trigger, --role, --plan, --currency and --time-zone.",
      );
    const report = await runLocalHost({
      directory: positionals[0],
      screenshots: values.screenshots,
      triggers: values.trigger,
      offline: values.offline,
      role: values.role,
      plan: values.plan,
      currency: values.currency,
      timeZone: values["time-zone"],
    });
    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) process.exitCode = 1;
  } else if (values.deploy) {
    if (
      positionals.length > 1 ||
      Object.keys(values).some(
        (key) => !["deploy", "force", "config"].includes(key),
      )
    )
      throw new Error(
        "Use --deploy with at most one directory, --config and --force.",
      );
    const result = await deployAddon({
      directory: positionals[0],
      force: values.force,
      config: values.config,
      log: (line) => console.log(line),
    });
    if (!result.ok) process.exitCode = 1;
  } else if (values.impact !== undefined) {
    if (
      positionals.length > 1 ||
      Object.keys(values).some((key) => !["impact", "json"].includes(key))
    )
      throw new Error("Use --impact with at most one directory and --json.");
    const impact = await findAddonImpact({
      directory: positionals[0],
      ...(values.impact.startsWith("@")
        ? { report: values.impact.slice(1) }
        : {
            operations: values.impact
              .split(",")
              .map((name) => name.trim())
              .filter(Boolean),
          }),
    });
    console.log(
      values.json
        ? JSON.stringify(impact, null, 2)
        : impactLines(impact).join("\n"),
    );
    if (!impact.ok) process.exitCode = 1;
  } else if (values.planted) {
    if (
      positionals.length > 1 ||
      Object.keys(values).some(
        (key) => !["planted", "within", "part", "json"].includes(key),
      )
    )
      throw new Error(
        "Use --planted with at most one directory, --within, --part and --json.",
      );
    const within = values.within && Number(values.within);
    if (within !== undefined && !(within > 0))
      throw new Error("Give --within a number of seconds above 0.");
    const [, number, of] = /^(\d+)\/(\d+)$/.exec(values.part ?? "1/1") ?? [];
    if (!(number >= 1 && Number(number) <= Number(of)))
      throw new Error(
        "Give --part a part and how many there are, such as 1/2.",
      );
    const report = await checkPlantedBugs({
      directory: positionals[0],
      // The workflow would try every bug again after a run that the limit ended.
      within: workflowRunsInvariants in process.env ? undefined : within,
      ...(values.part && { part: { number: Number(number), of: Number(of) } }),
    });
    // The workflow approves the files of a project, so there the command writes none.
    const recorded =
      waitsForAnswers(report) &&
      !values.json &&
      !(workflowRunsInvariants in process.env) &&
      (await recordAnswers(report.directory));
    console.log(
      values.json
        ? JSON.stringify(report, null, 2)
        : plantedLines({ ...report, ...(recorded && { recorded }) }).join("\n"),
    );
    if (process.env[shownFile] && complete(report) && !report.part)
      appendFileSync(
        process.env[shownFile],
        JSON.stringify({ planted: plantedCheck(report) }) + "\n",
      );
    // The workflow gives its own verdict about the bugs, beside that about the other checks of npm run verify.
    if (provesMiss(report) && !(workflowRunsInvariants in process.env))
      process.exitCode = 1;
  } else if (values.verify) {
    if (positionals.length > 1 || Object.keys(values).length > 1)
      throw new Error("Use --verify with at most one directory.");
    process.exitCode = await verifyProject(resolve(positionals[0] ?? "."));
  } else if (values.ready) {
    if (
      positionals.length > 1 ||
      Object.keys(values).some(
        (key) => !["ready", "json", "plan"].includes(key),
      )
    )
      throw new Error(
        "Use --ready with at most one directory, --plan and --json.",
      );
    const report = await checkAddonReadiness({
      directory: positionals[0],
      ...(values.plan && { plan: values.plan }),
      // All of them take minutes, and the first failure can be there after seconds.
      ...(!values.json && {
        onCheck({ status, id, message, guidance }) {
          console.log(`${status.padEnd(4)}  ${id.padEnd(19)} ${message}`);
          if (status === "fail" && guidance)
            console.log(`${" ".repeat(26)}Guidance: ${guidance}`);
        },
      }),
    });
    if (values.json) console.log(JSON.stringify(report, null, 2));
    else
      console.log(
        report.ready
          ? "\nNo check failed. This did not run npm run verify, which checks the types, the lint rules and all tests. In the Developer Portal, add the descriptions, privacy policy, screenshots and pricing yourself."
          : "\nFix each fail line, then run --ready again.",
      );
    if (!report.ready) process.exitCode = 1;
  } else if (
    values.spec !== undefined ||
    values.check ||
    values.doctor ||
    values.regenerate
  ) {
    const [spec, ...extra] = values.spec ?? [];
    if (
      positionals.length > 1 ||
      extra.length ||
      spec === "" ||
      [values.check, values.doctor, values.regenerate].filter(Boolean).length >
        1 ||
      (values.strict && !values.check) ||
      Object.keys(values).some(
        (key) =>
          !["spec", "check", "strict", "doctor", "regenerate"].includes(key),
      )
    ) {
      throw new Error(
        "Use one spec file, one spec command and at most one directory. Use --strict only with --check. Set runtime and features in the spec.",
      );
    }
    const directory = positionals[0] ?? (spec ? dirname(spec) : ".");
    const run = values.check
      ? checkGeneratedAddon
      : values.doctor
        ? doctorAddonSpec
        : generateFromSpec;
    const result = await run({ directory, spec });
    const scopes =
      values.check &&
      (await checkAddonScopes({ directory: result.directory, optional: true }));
    // An open question is counted in one line below. Only --ready and --deploy refuse it.
    const findings = scopes ? scopes.findings.filter(({ open }) => !open) : [];
    const stale = values.check && (await approvalFinding(result.directory));
    // An unwritten handler is pending while the work goes on. The strict check, which npm run verify runs, fails on it.
    const pending = values.strict ? [] : findings.filter(({ stub }) => stub);
    const failed = findings.filter((finding) => !pending.includes(finding));
    if (values.strict) {
      const file = spec ?? join(result.directory, "addon.spec.json");
      const plan = planRule(
        result.directory,
        result.manifest,
        JSON.parse(await readFile(file, "utf8")),
      );
      // A warning about the records of other people is a question for --ready.
      if (plan.status === "fail")
        failed.push({ code: "E_NOT_READY", message: `plan: ${plan.message}` });
      // It runs the add-on, so the code must pass the other checks first.
      if (scopes && !failed.length)
        for (const { id, status, message } of await lookAlikeCheck({
          directory: result.directory,
          unkeyed: scopes.unkeyed,
        }))
          if (status === "fail")
            failed.push({ code: "E_NOT_READY", message: `${id}: ${message}` });
          else if (status === "warn") console.log(`note ${id}: ${message}`);
    }
    for (const { code, message } of pending)
      console.log(`pending ${code} ${message}`);
    // It waits for a person, so it does not fail the check. --ready and --deploy refuse it.
    if (stale) console.log(`pending ${stale.code} ${stale.message}`);
    for (const { code, message } of scopes ? scopes.escapes : [])
      console.log(`accepted ${code} ${message}`);
    if (failed.length) {
      for (const { code, message } of failed)
        console.error(`${code} ${message}`);
      process.exitCode = 1;
    } else {
      for (const line of (result.kept ?? []).map(keptLine)) console.log(line);
      const open = values.check && openLine(result.decisions);
      if (open) console.log(open);
      if (values.check || values.doctor)
        console.log(`Checked ${sizeOf(result)}`);
      else
        console.log(
          [
            `Generated ${sizeOf(result)}`,
            ...(await nextSteps(result.directory)),
          ].join("\n"),
        );
    }
  } else if (
    values.request !== undefined &&
    Object.keys(values).every((name) => newProjectOptions.includes(name))
  ) {
    await workflow({ ...values, workflow: "start" }, positionals);
  } else {
    console.error(
      waysToStart(positionals[0] ?? "<directory>", Object.keys(values)),
    );
    process.exitCode = 1;
  }
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  // The help answers a wrong command. Behind another error it would only hide the reason.
  const wrongCommand =
    error?.code?.startsWith("ERR_PARSE_ARGS") ??
    Object.getPrototypeOf(Object(error)) === Error.prototype;
  if (error instanceof AddonSpecError) console.error(message);
  else if (wrongCommand) console.error(`${message}\n\n${HELP}`);
  else console.error(error?.stack ?? message);
  process.exitCode = 1;
}
