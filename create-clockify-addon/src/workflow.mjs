import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, join, relative, resolve } from "node:path";
import { format } from "prettier";
import { compileSpec, peer } from "./compile.mjs";
import { project } from "./project.mjs";
import { blocked, checkAddonReadiness, placeholderKey } from "./ready.mjs";
import { runLocalHost } from "./host.mjs";
import { AddonSpecError, refuse } from "./schema.mjs";
import { generateFromSpec } from "./spec.mjs";

const client = "@apet97/clockify115-sdk";

/** The workflow's own files. The generator leaves the `workflow/` folder alone. */
export const workflowFiles = Object.freeze({
  request: "workflow/request.md",
  spec: "addon.spec.json",
  invariants: "workflow/invariants.ts",
  proposal: "workflow/PROPOSAL.md",
  approval: "workflow/approval.json",
  verified: "workflow/verified.json",
});

/** The steps in order. `run` stops at the first one that is not done. */
export const workflowSteps = Object.freeze([
  "request",
  "proposal",
  "approval",
  "generate",
  "install",
  "complete",
  "verify",
  "audit",
  "preview",
]);

const invariantsTest = "tests/invariants.test.ts";
const previewFolder = "dist/preview";
/** Handler kinds whose generated stub does nothing useful, so the request cannot be met by it. */
const logicSlots = new Set(["Webhook", "Job", "Action", "LinkSubmit"]);
const outputTail = 40;

/** JSON with sorted keys, so two spellings of the same spec hash alike. */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  return `{${Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
    .join(",")}}`;
}

const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const code = (value) => "`" + value + "`";

async function read(directory, name) {
  try {
    return await readFile(join(directory, name), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}

async function formatted(name, text) {
  return format(text, { filepath: name });
}

async function put(directory, name, text) {
  await mkdir(join(directory, name, ".."), { recursive: true });
  await writeFile(join(directory, name), await formatted(name, text));
}

function command(directory, step, extra = "") {
  const where = relative(process.cwd(), directory) || ".";
  return `create-clockify-addon ${where.includes(" ") ? JSON.stringify(where) : where} --workflow ${step}${extra}`;
}

const starterInvariants = `import { defineInvariants } from "@apet97/clockify-addon-sdk/testing";

/**
 * The business rules of this add-on, as the reviewer approves them in workflow/PROPOSAL.md.
 * Each check returns a message (or false) when the rule is broken. Steps are what users,
 * Clockify and the schedule do to the add-on; the twin injects the faults between them.
 * A twin fault such as { kind: "clockify-429" } hits only the add-on's own requests, so a step
 * that calls world.userFetch may treat any error as a broken test.
 * See node_modules/create-clockify-addon/skill/references/request-workflow.md.
 */
export const invariants = defineInvariants({
  // The twin answers a request no recording covers from the behaviour model (decisions: "model", the default).
  // emulator: { decisions: "recorded" } allows only recorded answers.
  invariants: [
    // { name: "a source entry is counted once", async check(world) { ... } },
  ],
  steps: [
    // { name: "a user adds an entry", async run(world) { ... } },
  ],
});
`;

/** Start a request: write the request text, a starter spec and a starter invariants file. */
export async function startAddonRequest({ directory, request, key, name }) {
  if (typeof request !== "string" || !request.trim())
    refuse("E_WORKFLOW", "request", "Give the feature request as text.");
  const target = resolve(directory);
  const present = (await readdir(target).catch(() => [])).filter(
    (entry) => entry !== "node_modules" && entry !== ".git",
  );
  if (present.length)
    refuse(
      "E_WORKFLOW",
      target,
      "Start a request in a new or empty directory.",
    );
  // A manifest key has 2 to 50 characters, so a short directory name such as "1" gets the default.
  const slug = basename(target)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 50)
    .replace(/^-|-$/g, "");
  const base = slug.length >= 2 ? slug : "clockify-addon";
  const spec = {
    $schema: "./node_modules/create-clockify-addon/addon.spec.schema.json",
    specVersion: 2,
    key: key ?? base,
    name:
      name ??
      base.replace(/-/g, " ").replace(/^./, (letter) => letter.toUpperCase()),
    description: "",
    runtime: "node",
    store: "sqlite",
  };
  await put(target, workflowFiles.request, `# Request\n\n${request.trim()}\n`);
  await put(target, workflowFiles.spec, JSON.stringify(spec));
  await put(target, workflowFiles.invariants, starterInvariants);
  return { directory: target, files: Object.values(workflowFiles).slice(0, 3) };
}

/** The objects in the invariants file, by the list that holds them, read with the TypeScript parser. */
function invariantOutline(text, directory) {
  let ts;
  for (const base of [join(directory, "package.json"), import.meta.url]) {
    try {
      ts = createRequire(base)("typescript");
      break;
    } catch (error) {
      if (error.code !== "MODULE_NOT_FOUND") throw error;
    }
  }
  if (!ts)
    refuse(
      "E_WORKFLOW",
      workflowFiles.invariants,
      "Install typescript to read the invariants.",
    );
  const source = ts.createSourceFile(
    "invariants.ts",
    text,
    ts.ScriptTarget.Latest,
    true,
  );
  const outline = {
    exported: false,
    invariants: [],
    settled: [],
    upgrade: [],
    steps: [],
    faults: [],
  };
  const string = (node) =>
    node &&
    (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
      ? node.text
      : undefined;
  const property = (object, key) =>
    object.properties.find(
      (item) =>
        item.name &&
        (ts.isIdentifier(item.name) || ts.isStringLiteral(item.name)) &&
        item.name.text === key,
    );
  const value = (object, key) => {
    const item = property(object, key);
    return item && ts.isPropertyAssignment(item) ? item.initializer : undefined;
  };
  /** The name of the list property an object literal sits in, and whether that list is upgrade.invariants. */
  const listOf = (node) => {
    const array = node.parent;
    if (!array || !ts.isArrayLiteralExpression(array)) return;
    const owner = array.parent;
    if (!owner || !ts.isPropertyAssignment(owner)) return;
    const key = owner.name.text;
    const container = owner.parent?.parent;
    const upgrade =
      container &&
      ts.isPropertyAssignment(container) &&
      container.name.text === "upgrade";
    return upgrade && key === "invariants" ? "upgrade" : key;
  };
  source.forEachChild(function visit(node) {
    if (
      ts.isVariableStatement(node) &&
      node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) &&
      node.declarationList.declarations.some(
        (d) => ts.isIdentifier(d.name) && d.name.text === "invariants",
      )
    )
      outline.exported = true;
    if (ts.isObjectLiteralExpression(node)) {
      const list = listOf(node);
      const name = string(value(node, "name"));
      const description = string(value(node, "description"));
      if (list === "faults") {
        const kind = string(value(node, "kind"));
        const operation = string(value(node, "operation"));
        if (kind)
          outline.faults.push(operation ? `${kind} on ${operation}` : kind);
      } else if (
        name &&
        list &&
        Object.hasOwn(outline, list) &&
        list !== "exported"
      )
        outline[list].push({ name, ...(description && { description }) });
    }
    node.forEachChild(visit);
  });
  return outline;
}

function catalogFor(directory) {
  const operations = peer(
    client + "/addon-scopes",
    directory,
  ).ADDON_SCOPE_OPERATIONS;
  let behavior;
  try {
    behavior = peer(client + "/behavior", directory).behavior;
  } catch (error) {
    if (!(error instanceof AddonSpecError)) throw error;
  }
  return { operations, behavior };
}

/** One row per Clockify operation that the spec's handlers call, with the behaviour model's claims. */
function effectRows(plan, { operations, behavior }) {
  const rows = new Map(operations.map((row) => [row.operation, row]));
  const callers = new Map();
  for (const slot of plan.slots)
    for (const operation of slot.uses)
      callers.set(operation, [...(callers.get(operation) ?? []), slot.id]);
  return [...callers.keys()].sort().map((operation) => {
    const row = rows.get(operation);
    let model;
    try {
      model = behavior?.(operation);
    } catch {
      model = undefined;
    }
    const effectClaim = model?.effect.find(({ id }) => id.endsWith(".effect"));
    const kind =
      effectClaim?.value?.kind ?? (row?.method === "GET" ? "read" : "write");
    const repeat = model?.repeatSafe[0];
    const scope = row?.addonScope;
    return {
      operation,
      request: row ? `${row.method} ${row.path}` : "unknown",
      effect: kind,
      write: kind !== "read",
      evidence: effectClaim ? effectClaim.label : "inferred from the method",
      scope: scope?.scope ?? "none",
      scopeEvidence: scope?.status ?? "unknown",
      repeat: repeat?.value?.repeat ?? "unknown",
      repeatEvidence: repeat?.label ?? "unknown",
      callers: callers.get(operation),
    };
  });
}

function tablesOf(spec) {
  const tables = new Set();
  for (const migration of spec.migrations ?? [])
    for (const statement of migration.statements) {
      const text =
        typeof statement === "string"
          ? statement
          : (statement.sql ?? Object.values(statement).join(" "));
      for (const match of text.matchAll(
        /\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`]?([A-Za-z_]\w*)/gi,
      ))
        tables.add(match[1]);
    }
  return [...tables];
}

function risks(spec, effects, outline) {
  const found = [];
  for (const row of effects) {
    if (row.write && row.repeat !== "safe")
      found.push(
        `${code(row.operation)} writes to Clockify and the behaviour model does not show a repeat as safe (${row.repeat}, ${row.repeatEvidence}). A retry after a lost reply could apply it twice, so ${row.callers.map(code).join(", ")} must make it idempotent.`,
      );
    if (row.scopeEvidence === "unverified")
      found.push(
        `${code(row.operation)} has no evidence that an add-on token may call it. It needs acceptUnverifiedOperations and a live check in the developer workspace.`,
      );
  }
  for (const [id, hook] of Object.entries(spec.webhooks ?? {}))
    if ((hook.mode ?? "reconcile") === "reconcile" && !hook.uses?.length)
      found.push(
        `${code("webhooks." + id)} uses reconcile mode but calls no operation to read the current state. Use mode once if the payload is enough.`,
      );
  if (spec.key === placeholderKey || !spec.description)
    found.push(
      "The spec has no description or keeps the placeholder key, so the audit will fail until both are set.",
    );
  if (!outline.faults.length)
    found.push(
      "The invariants declare no faults, so they are checked only on the happy path.",
    );
  return found;
}

function section(title, lines) {
  return `## ${title}\n\n${lines.filter((line) => typeof line === "string").join("\n")}\n`;
}

function renderProposal({ request, spec, plan, effects, outline }) {
  const { manifest } = plan;
  const slotsOf = (prefix) =>
    plan.slots.filter((slot) => slot.id.startsWith(prefix) && !slot.start);
  // A page's own actions and views (components.<id>.views.<view>) are routes, not pages.
  const nested = (slot) => slot.id.split(".").length > 2;
  const usesOf = (slot) =>
    slot.uses.length ? `, calls ${slot.uses.map(code).join(", ")}` : "";
  const settings = spec.settings
    ? spec.settings.kind === "managed"
      ? spec.settings.tabs.flatMap((tab) =>
          tab.settings.map(
            (field) =>
              `- ${code(field.id)} "${field.name}" (${field.type}, default ${JSON.stringify(field.value ?? null)})`,
          ),
        )
      : ["- A settings page that the add-on serves (hosted)."]
    : ["- None."];
  const reads = effects.filter((row) => !row.write);
  const writes = effects.filter((row) => row.write);
  const rule = ({ name, description }) =>
    `- ${name}${description ? `: ${description}` : ""}`;
  const found = risks(spec, effects, outline);
  return [
    `# Proposal: ${spec.name} (${code(spec.key)})`,
    `Generated by ${code("create-clockify-addon . --workflow propose")} from ${code(workflowFiles.request)}, ${code(workflowFiles.spec)} and ${code(workflowFiles.invariants)}. Do not edit it; change those files and propose again.`,
    `Review the request, the spec, the plan of API effects and the invariants below. To approve exactly this proposal, run ${code('create-clockify-addon . --workflow approve --by "<your name>"')} in the project directory. Any later change to these files needs a new proposal and a new approval before code is generated or verified.`,
    section("Request", [request.replace(/^# Request\s*/, "").trim()]),
    section("Add-on", [
      `- Runtime ${code(spec.runtime)}, store ${code(spec.store)}, manifest schema ${manifest.schemaVersion}, lowest plan ${manifest.minimalSubscriptionPlan}.`,
      `- Description: ${spec.description || "(none)"}`,
      `- Manifest scopes: ${manifest.scopes.length ? manifest.scopes.map(code).join(", ") : "none"}.`,
      ...slotsOf("components.")
        .filter((slot) => !nested(slot))
        .map(
          (slot) =>
            `- Page ${code(slot.id)}: ${slot.descriptor.type} "${slot.descriptor.label ?? spec.name}", ${slot.descriptor.accessLevel ?? "EVERYONE"}${usesOf(slot)}.`,
        ),
      ...[
        ...slotsOf("components.").filter(nested),
        ...slotsOf("settings."),
        ...slotsOf("actions."),
        ...slotsOf("views."),
        ...slotsOf("links."),
      ].map(
        (slot) =>
          `- Route ${code(slot.id)}${slot.descriptor?.accessLevel ? `, ${slot.descriptor.accessLevel}` : ""}${usesOf(slot)}.`,
      ),
      ...Object.entries(spec.webhooks ?? {}).map(
        ([id, hook]) =>
          `- Webhook ${code("webhooks." + id)} on ${[hook.events].flat().join(", ")}, mode ${hook.mode ?? "reconcile"}${hook.uses?.length ? `, calls ${hook.uses.map(code).join(", ")}` : ""}.`,
      ),
      ...Object.entries(spec.jobs ?? {}).map(
        ([id, job]) =>
          `- Job ${code("jobs." + id)}${job.every ? `, every ${job.every}` : ", started on demand"}${job.concurrency ? `, ${job.concurrency}` : ""}${job.uses?.length ? `, calls ${job.uses.map(code).join(", ")}` : ""}.`,
      ),
      ...slotsOf("lifecycle.").map(
        (slot) => `- Lifecycle ${code(slot.id)}${usesOf(slot)}.`,
      ),
      tablesOf(spec).length
        ? `- Stored tables: ${tablesOf(spec).map(code).join(", ")}. Uninstall deletes the workspace's rows from each.`
        : "- Stored tables: none.",
    ]),
    section("Settings", settings),
    section("Plan of API effects", [
      effects.length
        ? `Clockify operations the add-on calls: ${effects.length} (${reads.length} read, ${writes.length} write). Effects and retry safety come from the behaviour model in ${code(client + "/behavior")}, with its evidence label.`
        : "The add-on calls no Clockify operation. It only reads webhook payloads and its own storage.",
      effects.length ? "" : undefined,
      effects.length
        ? "| Operation | Request | Effect | Scope | Repeat on retry | Called by |\n| --- | --- | --- | --- | --- | --- |"
        : undefined,
      ...effects.map(
        (row) =>
          `| ${code(row.operation)} | ${code(row.request)} | ${row.effect} (${row.evidence}) | ${row.scope} (${row.scopeEvidence}) | ${row.repeat} (${row.repeatEvidence}) | ${row.callers.map(code).join(", ")} |`,
      ),
      "",
      `Clockify sends: ${(manifest.webhooks ?? []).map(({ event }) => event).join(", ") || "no webhook events"}.`,
    ]),
    section("Invariants", [
      `Checked by ${code(invariantsTest)} against the Clockify twin with seeded random steps, injected faults, an upgrade with data (if declared) and removal.`,
      "",
      "After every step:",
      ...outline.invariants.map(rule),
      ...(outline.settled.length
        ? ["", "When no work is pending:", ...outline.settled.map(rule)]
        : []),
      ...(outline.upgrade.length
        ? ["", "After an upgrade:", ...outline.upgrade.map(rule)]
        : []),
      "",
      `Steps: ${outline.steps.map(({ name }) => name).join("; ") || "none"}.`,
      `Faults: ${outline.faults.join("; ") || "none"}.`,
      "Built in: uninstall removes the installation and every row of the add-on's tables.",
    ]),
    section(
      "Risks to review",
      found.length ? found.map((text) => `- ${text}`) : ["- None found."],
    ),
  ].join("\n\n");
}

/** Read the request, spec and invariants and render the proposal, without writing. */
async function draft(directory) {
  const [request, specText, invariantsText] = await Promise.all(
    [workflowFiles.request, workflowFiles.spec, workflowFiles.invariants].map(
      (name) => read(directory, name),
    ),
  );
  const missing = [
    [workflowFiles.request, request],
    [workflowFiles.spec, specText],
    [workflowFiles.invariants, invariantsText],
  ].filter(([, text]) => !text?.trim());
  if (missing.length)
    return {
      missing: missing.map(([name]) => name),
    };
  let spec;
  try {
    spec = JSON.parse(specText);
  } catch {
    refuse("E_SPEC_SCHEMA", workflowFiles.spec, "Invalid JSON.");
  }
  const catalog = catalogFor(directory);
  const plan = compileSpec(spec, {
    directory,
    source: directory,
    operations: catalog.operations,
  });
  const outline = invariantOutline(invariantsText, directory);
  if (!outline.exported)
    refuse(
      "E_WORKFLOW",
      workflowFiles.invariants,
      "Export the suite as `export const invariants = defineInvariants({...})`.",
    );
  if (!outline.invariants.length && !outline.settled.length)
    refuse(
      "E_WORKFLOW",
      workflowFiles.invariants,
      "Declare at least one business invariant, with a name, that the request implies.",
    );
  if (!outline.steps.length)
    refuse(
      "E_WORKFLOW",
      workflowFiles.invariants,
      "Declare at least one step that exercises the add-on.",
    );
  const effects = effectRows(plan, catalog);
  const proposal = await formatted(
    workflowFiles.proposal,
    renderProposal({
      request,
      spec,
      plan,
      effects,
      outline,
    }),
  );
  const inputs = {
    [workflowFiles.request]: request,
    [workflowFiles.spec]: specText,
    [workflowFiles.invariants]: invariantsText,
    [workflowFiles.proposal]: proposal,
  };
  // The generator rewrites addon.spec.json in its own key order and adds $schema, so the spec is hashed by content.
  const { $schema: _schema, ...content } = spec;
  inputs[workflowFiles.spec] = canonical(content);
  const hashes = Object.fromEntries(
    Object.entries(inputs).map(([name, text]) => [name, sha256(text)]),
  );
  return {
    proposal,
    hashes,
    digest: sha256(JSON.stringify(hashes)),
    effects,
    outline,
    spec,
  };
}

/** Write workflow/PROPOSAL.md from the request, the spec and the invariants. Returns the digest an approval binds. */
export async function proposeAddon({ directory = "." } = {}) {
  const target = resolve(directory);
  // Format the invariants first, so the project's format check never changes an approved file.
  const invariants = await read(target, workflowFiles.invariants);
  if (invariants?.trim())
    await writeFile(
      join(target, workflowFiles.invariants),
      await formatted(workflowFiles.invariants, invariants),
    );
  const result = await draft(target);
  if (result.missing)
    refuse(
      "E_WORKFLOW",
      result.missing.join(", "),
      "Write these files first. Start with --workflow start.",
    );
  await writeFile(join(target, workflowFiles.proposal), result.proposal);
  return {
    directory: target,
    proposal: join(target, workflowFiles.proposal),
    digest: result.digest,
    effects: result.effects,
    invariants: [
      ...result.outline.invariants,
      ...result.outline.settled,
      ...result.outline.upgrade,
    ].map(({ name }) => name),
  };
}

/** Where the proposal and approval stand: the current digest, and why an approval does not cover it. */
async function approvalState(directory) {
  const current = await draft(directory);
  if (current.missing) return { current };
  const written = await read(directory, workflowFiles.proposal);
  const approvalText = await read(directory, workflowFiles.approval);
  let approval;
  try {
    approval = approvalText && JSON.parse(approvalText);
  } catch {
    approval = undefined;
  }
  const changed = approval
    ? Object.keys(current.hashes).filter(
        (name) => approval.files?.[name] !== current.hashes[name],
      )
    : [];
  return {
    current,
    proposalCurrent: written === current.proposal,
    approval,
    approved: Boolean(approval) && approval.digest === current.digest,
    changed,
  };
}

/** Record a person's approval of the current proposal, bound to the digest of what they reviewed. */
export async function approveAddon({ directory = ".", by } = {}) {
  const target = resolve(directory);
  if (typeof by !== "string" || !by.trim())
    refuse("E_WORKFLOW", "--by", "Name the person who reviewed the proposal.");
  const state = await approvalState(target);
  if (state.current.missing)
    refuse(
      "E_WORKFLOW",
      state.current.missing.join(", "),
      "Write these files, then propose.",
    );
  if (!state.proposalCurrent)
    refuse(
      "E_WORKFLOW",
      workflowFiles.proposal,
      `The proposal is missing or out of date. Run ${command(target, "propose")} and review it again.`,
    );
  const approval = {
    approvedBy: by.trim(),
    approvedAt: new Date().toISOString(),
    digest: state.current.digest,
    files: state.current.hashes,
  };
  await put(target, workflowFiles.approval, JSON.stringify(approval));
  return { directory: target, ...approval };
}

function invariantsTestSource(store) {
  const sql = store !== "memory";
  // The harness defaults to SQLite in memory, which a D1 add-on refuses; give it a local D1 per run.
  const d1 = store === "d1";
  return `import assert from "node:assert/strict";
import { test } from "node:test";
import { checkInvariants, formatInvariantReport } from "@apet97/clockify-addon-sdk/testing";
${d1 ? 'import { createD1Database } from "@apet97/clockify-addon-sdk/stores/d1";\nimport { Miniflare, convertV4MiniflareOptions } from "miniflare";\n' : ""}import { addon } from "../src/generated/addon.js";
${sql ? 'import { tokenCodec } from "../src/generated/codec.js";\n' : ""}import { invariants } from "../workflow/invariants.js";

test("the approved invariants hold across seeded runs with faults and removal", async () => {
  const report = await checkInvariants({
    addon,
${sql ? '    env: { codec: tokenCodec(Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64")) },\n' : ""}${d1 ? '    async database() {\n      const runtime = new Miniflare(convertV4MiniflareOptions({ modules: true, script: "export default {}", d1Databases: ["DB"] }));\n      return { db: createD1Database(await runtime.getD1Database("DB")), close: () => runtime.dispose() };\n    },\n' : ""}    ...invariants,
  });
  assert.ok(report.ok, formatInvariantReport(report));
});
`;
}

async function requireApproval(directory) {
  const state = await approvalState(directory);
  if (!state.approved)
    refuse(
      "E_WORKFLOW_UNAPPROVED",
      workflowFiles.approval,
      state.approval
        ? `The approval does not cover the current files (${state.changed.join(", ") || "digest"} changed). Run --workflow propose, have the proposal reviewed and approved again.`
        : "No approval yet. A person reviews workflow/PROPOSAL.md and runs --workflow approve --by <name>.",
    );
  return state;
}

/** Generate the project from the approved spec and add the invariants test. Refuses without a current approval. */
export async function generateApprovedAddon({ directory = "." } = {}) {
  const target = resolve(directory);
  const state = await requireApproval(target);
  const result = await generateFromSpec({ directory: target });
  if (!(await read(target, invariantsTest)))
    await put(
      target,
      invariantsTest,
      invariantsTestSource(state.current.spec.store),
    );
  return { ...result, stubs: await stubHandlers(target) };
}

/** Handlers that still hold the generated stub although their kind needs logic or they declare Clockify calls. */
async function stubHandlers(directory) {
  const spec = JSON.parse(await read(directory, workflowFiles.spec));
  const plan = compileSpec(spec, {
    directory,
    source: directory,
    operations: catalogFor(directory).operations,
  });
  const stubs = project(plan, {});
  const found = [];
  for (const slot of plan.slots) {
    if (slot.start) continue;
    const file = `src/handlers/${slot.id}.ts`;
    const text = await read(directory, file);
    if (
      text !== undefined &&
      text === (await formatted(file, stubs[file])) &&
      (slot.uses.length || logicSlots.has(slot.type))
    )
      found.push(file);
  }
  return found;
}

function run(cmd, args, cwd, env = {}) {
  return new Promise((done) => {
    const child = spawn(cmd, args, {
      cwd,
      env: { ...process.env, NO_COLOR: "1", ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("error", (error) => done({ code: -1, output: error.message }));
    child.on("close", (status) => done({ code: status, output }));
  });
}

const tail = (text) => text.trim().split("\n").slice(-outputTail).join("\n");

/** Run the project's checks and tests (including the invariants) and the offline local host. */
/** A digest of the code that verification ran: every file under src/ and tests/, by path and content. */
async function codeDigest(directory) {
  const hash = createHash("sha256");
  for (const folder of ["src", "tests"]) {
    const names = await readdir(join(directory, folder), {
      recursive: true,
    }).catch((error) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    for (const name of names.map(String).sort()) {
      const path = join(directory, folder, name);
      let text;
      try {
        text = await readFile(path);
      } catch (error) {
        if (error.code === "EISDIR") continue;
        throw error;
      }
      hash.update(`${folder}/${name}\0`).update(text).update("\0");
    }
  }
  return hash.digest("hex");
}

/** Whether the last passing verification covers the approved files and the current code. */
async function verifiedNow(directory, digest) {
  try {
    const record = JSON.parse(await read(directory, workflowFiles.verified));
    return (
      record?.approval === digest &&
      record.code === (await codeDigest(directory))
    );
  } catch {
    return false;
  }
}

export async function verifyAddon({ directory = ".", offline } = {}) {
  const target = resolve(directory);
  const state = await requireApproval(target);
  const code = await codeDigest(target);
  const checks = [];
  const verify = await run("npm", ["run", "--silent", "verify"], target);
  checks.push({
    id: "verify",
    ok: verify.code === 0,
    message:
      verify.code === 0
        ? "npm run verify passed: types, spec, scope declarations, lint, format, the signed offline test and the invariants."
        : `npm run verify failed:\n${tail(verify.output)}`,
  });
  const sandbox = offline ?? process.platform === "darwin";
  try {
    const report = await runLocalHost({ directory: target, offline: sandbox });
    checks.push({
      id: "host",
      ok: report.ok,
      message: report.ok
        ? `The local host installed the add-on, opened ${report.pages?.length ?? 0} pages, uninstalled it and found no data left (${report.isolation}).`
        : `The local host failed: ${JSON.stringify(report.failures ?? report, null, 1).slice(0, 2000)}`,
      report,
    });
  } catch (error) {
    checks.push({
      id: "host",
      ok: false,
      message: `The local host did not run: ${error.message}`,
    });
  }
  const ok = checks.every(({ ok }) => ok);
  // Record what passed, so the preview can tell an unverified bundle from a verified one.
  if (ok)
    await writeFile(
      join(target, workflowFiles.verified),
      JSON.stringify(
        {
          approval: state.current.digest,
          code,
          at: new Date().toISOString(),
        },
        null,
        2,
      ) + "\n",
    );
  else await rm(join(target, workflowFiles.verified), { force: true });
  return { directory: target, ok, checks };
}

/** Run the Marketplace readiness audit, which includes the static scope check. */
export async function auditAddon({ directory = ".", signal } = {}) {
  const target = resolve(directory);
  await requireApproval(target);
  return checkAddonReadiness({ directory: target, signal });
}

function loadEsbuild(directory) {
  for (const base of [join(directory, "package.json"), import.meta.url]) {
    try {
      return createRequire(base)("esbuild");
    } catch (error) {
      if (error.code !== "MODULE_NOT_FOUND") throw error;
    }
  }
  refuse(
    "E_WORKFLOW",
    "esbuild",
    "Install esbuild in the project (npm install -D esbuild) to build the preview bundle.",
  );
}

function freePort() {
  return new Promise((done, fail) => {
    const server = createServer();
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
}

const placeholderD1 = "00000000-0000-0000-0000-000000000000";

/** Start the Node bundle offline with throwaway settings and compare its served manifest with manifest.json. */
async function tryNodeBundle(bundle, manifest, store) {
  const scratch = await mkdtemp(join(tmpdir(), "clockify-preview-"));
  const port = await freePort();
  const env = {
    PORT: String(port),
    PUBLIC_BASE_URL: manifest.baseUrl,
    CLOCKIFY_PARENT_ORIGIN: "https://developer.clockify.me",
    DEVELOPER_MODE: "true",
    ADDON_KEY: randomBytes(32).toString("base64"),
    ...(store === "memory" && { ALLOW_EPHEMERAL_STORAGE: "true" }),
    ...(store === "sqlite" && {
      DATABASE_PATH: join(scratch, "preview.sqlite"),
    }),
    ...(store === "postgres" && {
      DATABASE_URL: process.env.CLOCKIFY_TEST_POSTGRES_URL ?? "",
    }),
  };
  if (store === "postgres" && !env.DATABASE_URL)
    return {
      ok: true,
      skipped: true,
      message:
        "The bundle was not started: set CLOCKIFY_TEST_POSTGRES_URL to start a PostgreSQL bundle offline.",
    };
  const child = spawn(process.execPath, [bundle], {
    cwd: scratch,
    env: { PATH: process.env.PATH, NODE_ENV: "production", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  try {
    const until = Date.now() + 15_000;
    while (Date.now() < until) {
      if (child.exitCode !== null) break;
      try {
        const reply = await fetch(`http://127.0.0.1:${port}/manifest`);
        const served = await reply.json();
        const same = JSON.stringify(served) === JSON.stringify(manifest);
        return {
          ok: reply.ok && same,
          message: same
            ? "The bundle started offline and served the generated manifest."
            : "The bundle served a manifest that differs from manifest.json.",
        };
      } catch {
        await new Promise((next) => setTimeout(next, 200));
      }
    }
    return {
      ok: false,
      message: `The bundle did not serve /manifest: ${tail(output).replaceAll(env.ADDON_KEY, "[key]")}`,
    };
  } finally {
    child.kill();
    await rm(scratch, { recursive: true, force: true });
  }
}

/**
 * Build the deployable preview bundle in dist/preview and return the exact deploy command.
 * It never deploys. With dryRun it also starts the bundle offline and checks what it serves.
 */
export async function buildPreview({ directory = ".", dryRun = false } = {}) {
  const target = resolve(directory);
  const state = await requireApproval(target);
  const { spec } = state.current;
  const manifest = JSON.parse(await read(target, "manifest.json"));
  const out = join(target, previewFolder);
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  const esbuild = loadEsbuild(target);
  const worker = spec.runtime === "worker";
  const entry = worker ? "worker.js" : "server.mjs";
  await esbuild.build({
    entryPoints: [join(target, "src/index.ts")],
    outfile: join(out, entry),
    bundle: true,
    format: "esm",
    logLevel: "silent",
    ...(worker
      ? {
          platform: "browser",
          conditions: ["workerd", "worker", "browser"],
          external: ["cloudflare:*", "node:*"],
        }
      : {
          platform: "node",
          target: "node22",
          external: spec.store === "postgres" ? [] : ["pg", "pg-native"],
          banner: {
            js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);',
          },
        }),
  });
  const bundleHash = sha256(await readFile(join(out, entry)));
  const blockers = [];
  if (spec.key === placeholderKey)
    blockers.push("Set key in addon.spec.json to the Developer Portal key.");
  if (!(await verifiedNow(target, state.current.digest)))
    blockers.push(
      "Verification has not passed for the approved files and the current code. Run --workflow verify until it passes.",
    );
  let deploy;
  const files = [entry, "manifest.json"];
  await writeFile(
    join(out, "manifest.json"),
    JSON.stringify(manifest, null, 2),
  );
  if (worker) {
    const wrangler = (await read(target, "wrangler.toml")) ?? "";
    if (wrangler.includes(placeholderD1))
      blockers.push(
        "Replace the placeholder D1 database_id in wrangler.toml with the preview database.",
      );
    // The Worker serves its manifest only with an https PUBLIC_BASE_URL, which is the preview URL.
    if (!/^PUBLIC_BASE_URL\s*=\s*"https:\/\//m.test(wrangler))
      blockers.push(
        'Set PUBLIC_BASE_URL = "https://<preview URL>" under [vars] in wrangler.toml. The preview URL is https://preview-<name>.<workers.dev subdomain>.workers.dev.',
      );
    const vars =
      'CLOCKIFY_PARENT_ORIGIN = "https://developer.clockify.me"\nDEVELOPER_MODE = "true"\n';
    // Top-level keys must come before the first table, so no_bundle goes right after main.
    const bundled = wrangler.replace(
      /^main = .*$/m,
      `main = "${entry}"\n# The bundle is already built; deploy it as is.\nno_bundle = true`,
    );
    // TOML allows one [vars] table, so join the project's own when it has one.
    await writeFile(
      join(out, "wrangler.toml"),
      /^\[vars\][ \t]*$/m.test(bundled)
        ? bundled.replace(/^\[vars\][ \t]*$/m, `[vars]\n${vars.trimEnd()}`)
        : `${bundled}\n[vars]\n${vars}`,
    );
    files.push("wrangler.toml");
    deploy = [
      `npx wrangler secret put ADDON_KEY --config ${previewFolder}/wrangler.toml`,
      `npx wrangler versions upload --config ${previewFolder}/wrangler.toml --preview-alias preview`,
    ];
  } else {
    await writeFile(
      join(out, "Dockerfile"),
      `FROM node:24-slim
WORKDIR /app
COPY ${entry} manifest.json ./
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
# Set PUBLIC_BASE_URL, CLOCKIFY_PARENT_ORIGIN, DEVELOPER_MODE, ADDON_KEY and ${spec.store === "postgres" ? "DATABASE_URL" : spec.store === "sqlite" ? "DATABASE_PATH (on a volume)" : "ALLOW_EPHEMERAL_STORAGE"} at run time.
CMD ["node", "${entry}"]
`,
    );
    files.push("Dockerfile");
    const image = `${manifest.key}-preview`;
    deploy = [
      `docker build -t ${image} ${previewFolder}`,
      `docker run --rm -p 8080:8080 -e PUBLIC_BASE_URL=https://<preview-host> -e CLOCKIFY_PARENT_ORIGIN=https://developer.clockify.me -e DEVELOPER_MODE=true -e ADDON_KEY ${spec.store === "sqlite" ? "-v addon-data:/data -e DATABASE_PATH=/data/addon.sqlite " : spec.store === "postgres" ? "-e DATABASE_URL " : "-e ALLOW_EPHEMERAL_STORAGE=true "}${image}`,
      "Then add https://<preview-host>/manifest in the developer workspace's Developer Portal.",
    ];
  }
  const record = {
    key: manifest.key,
    runtime: spec.runtime,
    store: spec.store,
    approval: state.current.digest,
    bundle: { file: entry, sha256: bundleHash },
    files,
    deploy,
    blockers,
  };
  await writeFile(
    join(out, "preview.json"),
    JSON.stringify(record, null, 2) + "\n",
  );
  let check;
  if (dryRun)
    check = worker
      ? {
          ok: (await readFile(join(out, entry), "utf8")).includes("export"),
          message:
            "The Worker bundle was built. Run it with wrangler dev to try it; the dry run does not start workerd.",
        }
      : await tryNodeBundle(join(out, entry), manifest, spec.store);
  return {
    directory: target,
    folder: out,
    ...record,
    ...(check && { dryRun: check }),
    ok: check ? check.ok : true,
  };
}

/** Say whether dependencies resolve from the project, or how to install them. */
async function installState(directory, store) {
  if (!existsSync(join(directory, "package.json")))
    return "The project is not generated yet.";
  return blocked(directory, store);
}

/**
 * Run the workflow in order and stop at the first step that is not done.
 * It proposes, generates, verifies, audits and builds the preview with a dry run; it never approves or deploys.
 */
export async function runWorkflow({ directory = ".", offline } = {}) {
  const target = resolve(directory);
  const steps = [];
  const done = (step, message, extra) =>
    steps.push({ step, status: "done", message, ...extra });
  const stop = (step, message, next) => {
    steps.push({ step, status: "stopped", message, next });
    return { directory: target, ok: false, stoppedAt: step, next, steps };
  };
  try {
    const request = await read(target, workflowFiles.request);
    if (!request?.trim())
      return stop(
        "request",
        "There is no request.",
        `create-clockify-addon <dir> --workflow start --request "<what the add-on should do>"`,
      );
    done("request", "The request is written.");
    let state = await approvalState(target);
    if (state.current.missing)
      return stop(
        "proposal",
        `Write ${state.current.missing.join(", ")}.`,
        command(target, "propose"),
      );
    if (!state.proposalCurrent && !state.approved) {
      await proposeAddon({ directory: target });
      state = await approvalState(target);
    }
    if (!state.proposalCurrent)
      return stop(
        "proposal",
        "The proposal file differs from what the approved inputs produce.",
        command(target, "propose"),
      );
    done("proposal", `${workflowFiles.proposal} is current.`, {
      digest: state.current.digest,
    });
    if (!state.approved)
      return stop(
        "approval",
        state.approval
          ? `The approval does not cover the current files: ${state.changed.join(", ")} changed. A person must review ${workflowFiles.proposal} again.`
          : `Waiting for a person to review ${workflowFiles.proposal}.`,
        command(target, "approve", ' --by "<reviewer name>"'),
      );
    done(
      "approval",
      `Approved by ${state.approval.approvedBy} at ${state.approval.approvedAt}.`,
    );
    const generated = await generateApprovedAddon({ directory: target });
    done(
      "generate",
      `Generated ${generated.handlers.length} handlers and ${generated.scopes.length} scopes.`,
    );
    const install = await installState(target, state.current.spec.store);
    if (install) return stop("install", install, "npm install");
    done("install", "The SDK, client and testkit load from the project.");
    if (generated.stubs.length)
      return stop(
        "complete",
        `Write the logic of ${generated.stubs.join(", ")}; they still hold the generated stub.`,
        "Edit the handlers, then run the workflow again.",
      );
    done("complete", "Every handler that needs logic has it.");
    const verified = await verifyAddon({ directory: target, offline });
    if (!verified.ok)
      return stop(
        "verify",
        verified.checks
          .filter(({ ok }) => !ok)
          .map(({ message }) => message)
          .join("\n"),
        "Fix the failures (never by weakening an approved invariant), then run the workflow again.",
      );
    done("verify", verified.checks.map(({ message }) => message).join(" "));
    const audit = await auditAddon({ directory: target });
    if (!audit.ready)
      return stop(
        "audit",
        audit.checks
          .filter(({ status }) => status === "fail")
          .map(({ id, message }) => `${id}: ${message}`)
          .join("\n"),
        "Fix each failed readiness check, then run the workflow again.",
      );
    done(
      "audit",
      `No readiness check failed (${audit.checks.length} checks, ${audit.checks.filter(({ status }) => status === "warn").length} warnings).`,
    );
    const preview = await buildPreview({ directory: target, dryRun: true });
    if (!preview.ok)
      return stop(
        "preview",
        preview.dryRun.message,
        command(target, "preview", " --dry-run"),
      );
    done(
      "preview",
      `Bundle ${relative(target, preview.folder)}/${preview.bundle.file} built and checked offline. ${preview.blockers.length ? `Before deploying: ${preview.blockers.join(" ")}` : ""}`.trim(),
      { deploy: preview.deploy },
    );
    return { directory: target, ok: true, steps };
  } catch (error) {
    if (!(error instanceof AddonSpecError)) throw error;
    const step = workflowSteps[steps.length] ?? "preview";
    return stop(
      step,
      error.message,
      "Fix the reported item and run the workflow again.",
    );
  }
}
