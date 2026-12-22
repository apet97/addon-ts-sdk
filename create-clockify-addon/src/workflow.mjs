import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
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
import { join, relative, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import {
  canonical,
  read,
  sha256,
  specContent,
  workflowFiles,
  workflowRunsInvariants,
} from "./approval.mjs";
import { compileSpec, locate, peer, sdk } from "./compile.mjs";
import {
  decisionRisks,
  decisionsOf,
  describeOpenDecision,
  renderDecisions,
  summarizeDecisions,
  unaskedDecisions,
} from "./decisions.mjs";
import { untestedDecisions, untestedRisks } from "./decision-proofs.mjs";
import { invariantHarness, projectionTest } from "./e2e.mjs";
import { returningEvents } from "./events.mjs";
import { lateDeletionRisks } from "./late-deletions.mjs";
import {
  isWorkerSecret,
  operatorVariables,
  outsideLines,
  outsideRisks,
  variableLines,
} from "./outside.mjs";
import { plantedCheck, plantedVerdict } from "./planted/report.mjs";
import { checkPlantedBugs } from "./planted/run.mjs";
import { project, reachedScripts } from "./project.mjs";
import { installAdvice } from "./install-advice.mjs";
import { invariantFindings } from "./invariants-check.mjs";
import {
  addonLines,
  overwriteRisks,
  planRisks,
  settingLines,
  tableRisks,
} from "./proposal-parts.mjs";
import {
  blocked,
  checkAddonReadiness,
  checkEnvironment,
  refusalLines,
  refusalMessage,
} from "./ready.mjs";
import { runLocalHost } from "./host.mjs";
import { AddonSpecError, refuse } from "./schema.mjs";
import { changeLines, reviewChanges } from "./spec-diff.mjs";
import { identityOf, requestText, requireEmpty, shapeRows } from "./shapes.mjs";
import { generateFromSpec } from "./spec.mjs";
import {
  keyRule,
  listingRule,
  placeholderKey,
  planRule,
  storageRule,
} from "./spec-rules.mjs";
import { storedTables } from "./stored-tables.mjs";
import { handlerStubs } from "./stubs.mjs";
import { formatted } from "./text.mjs";
import {
  unnamedOperations,
  unnamedRepeat,
  unnamedRisk,
} from "./unnamed-records.mjs";
import { recordRisks } from "./webhook-records.mjs";

const client = "@apet97/clockify115-sdk";

export { workflowFiles };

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

export const invariantsTest = "tests/invariants.test.ts";
const previewFolder = "dist/preview";
const outputTail = 40;

const code = (value) => "`" + value + "`";

async function put(directory, name, text) {
  await mkdir(join(directory, name, ".."), { recursive: true });
  await writeFile(join(directory, name), await formatted(name, text));
}

function command(directory, step, extra = "") {
  const where = relative(process.cwd(), directory) || ".";
  return `create-clockify-addon ${where.includes(" ") ? JSON.stringify(where) : where} --workflow ${step}${extra}`;
}

const starterInvariants = `import {
  defineInvariants,
  type InvariantWorld,
} from "@apet97/clockify-addon-sdk/testing";

/**
 * The business rules of this add-on, as the reviewer approves them in workflow/PROPOSAL.md.
 * Each check returns a message (or false) when the rule is broken, and says with world.compared how many records it
 * looked at: a rule that never had one fails the run. Steps are what users, Clockify and the schedule do to the
 * add-on; the twin injects the faults between them. The harness adds steps, records and faults of its own.
 * A twin fault such as { kind: "clockify-429" } hits only the add-on's own requests, so a step
 * that calls world.userFetch may treat any error as a broken test.
 * See node_modules/create-clockify-addon/skill/references/request-workflow.md, and
 * examples/long-entry-flag/workflow/invariants.ts in the repository for a complete suite.
 */

const HOUR = 3_600_000;

/** A time entry as the twin stores it. */
interface TwinEntry {
  readonly id: string;
  readonly userId: string;
  readonly workspaceId: string;
  readonly projectId?: string | null;
  readonly description?: string | null;
  readonly tagIds?: readonly string[] | null;
  readonly timeInterval: { readonly start: string; readonly end?: string | null };
}

/** The twin's entries in this workspace, by ID. Checks read Clockify's state from here. */
const twinEntries = (world: InvariantWorld) =>
  new Map(
    (world.clock.state.entries as TwinEntry[])
      .filter((entry) => entry.workspaceId === world.workspaceId)
      .map((entry) => [entry.id, entry]),
  );

/** What the steps did in one run. Keyed by world.clock, so each seeded run starts empty. */
const runs = new WeakMap<object, { saved: Set<string> }>();
const run = (world: InvariantWorld) => {
  let state = runs.get(world.clock);
  if (!state) runs.set(world.clock, (state = { saved: new Set() }));
  return state;
};

/** Send a request to the twin as a user would, and fail the run with the twin's answer on an error. */
async function asUser(
  world: InvariantWorld,
  userId: string,
  method: string,
  path: string,
  body?: unknown,
) {
  const response = await world.userFetch(userId)(
    new Request(\`\${world.clock.url}/workspaces/\${world.workspaceId}\${path}\`, {
      method,
      headers: { "x-api-key": "local", "content-type": "application/json" },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    }),
  );
  if (!response.ok)
    throw new Error(
      \`\${method} \${path} returned \${response.status}: \${await response.text()}\`,
    );
  return response;
}

export const invariants = defineInvariants({
  // The twin answers a request no recording covers from the behaviour model (decisions: "model", the default).
  // emulator: { decisions: "recorded" } allows only recorded answers.
  invariants: [
    // Write the rules the request implies. For example:
    // {
    //   name: "every saved entry carries the tag",
    //   check(world) {
    //     const entries = twinEntries(world);
    //     world.compared(run(world).saved.size, "a saved entry");
    //     for (const id of run(world).saved) {
    //       const entry = entries.get(id);
    //       if (entry && !(entry.tagIds ?? []).length) return \`Entry \${id} has no tag.\`;
    //     }
    //   },
    // },
  ],
  steps: [
    {
      name: "a user saves a finished entry",
      async run(world) {
        const userId = world.random.pick(world.people())!;
        // One slot per entry, so entries never overlap.
        const start = Date.UTC(2026, 0, 1) + run(world).saved.size * 2 * HOUR;
        // The twin answers a create only with a description, as its recordings have one.
        const response = await asUser(world, userId, "POST", "/time-entries", {
          start: new Date(start).toISOString(),
          end: new Date(start + HOUR).toISOString(),
          description: "Support",
        });
        const created = (await response.json()) as TwinEntry;
        run(world).saved.add(created.id);
        world.note(\`\${userId} saved \${created.id}\`);
      },
    },
    // A step for each setting. Clockify stores an emptied number field as 0, so draw 0 for a number too:
    // {
    //   name: "an admin changes the threshold",
    //   async run(world) {
    //     const value = world.random.pick([0, 8, 12])!;
    //     const response = await world.clock.sendLifecycle("SETTINGS_UPDATED", {
    //       settings: [{ id: "threshold", name: "Threshold, in hours", value }],
    //     });
    //     if (!response.ok) throw new Error(\`SETTINGS_UPDATED returned \${response.status}.\`);
    //     world.note(\`threshold \${value}\`);
    //   },
    // },
    {
      name: "a delivery arrives twice",
      async run(world) {
        world.repeatWebhooks();
      },
    },
  ],
});
`;

/** Start a request: write the request text, a starter spec and a starter invariants file. */
export async function startAddonRequest({ directory, request, key, name }) {
  const text = requestText(request);
  const target = resolve(directory);
  await requireEmpty(
    target,
    "E_WORKFLOW",
    "Start a request in a new or empty directory.",
  );
  const identity = identityOf(target);
  const spec = {
    $schema: "./node_modules/create-clockify-addon/addon.spec.schema.json",
    specVersion: 2,
    key: key ?? identity.key,
    name: name ?? identity.name,
    description: "",
    runtime: "node",
    store: "sqlite",
  };
  await put(target, workflowFiles.request, text);
  await put(target, workflowFiles.spec, JSON.stringify(spec));
  await put(target, workflowFiles.invariants, starterInvariants);
  return {
    directory: target,
    files: Object.values(workflowFiles).slice(0, 3),
    shapes: shapeRows,
  };
}

/** TypeScript, from the project, beside the creator or from the current folder. */
function typescriptFor(directory) {
  const found = locate("typescript", directory);
  if (found) return found.load(found.file);
  refuse(
    "E_WORKFLOW",
    workflowFiles.invariants,
    installAdvice("typescript", directory),
  );
}

/** The objects in the invariants file, by the list that holds them, read with the TypeScript parser. */
function invariantOutline(text, directory) {
  const ts = typescriptFor(directory);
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
    removed: [],
    steps: [],
    faults: [],
    /** What the author says about the steps, faults and records that the harness adds. */
    defaults: [],
    /** Each named object with its code, for the comparison with the approved invariants. */
    items: [],
  };
  const named = new Set();
  /**
   * The code of a node as its tokens and comments, without the nodes in `left`. Prettier lays a list out again when an
   * item comes or goes, so white space, a comma before a closing bracket and the comma of a left item are no code.
   */
  const codeOf = (root, left) => {
    const found = [];
    let end = root.getStart(source);
    let afterLeft = false;
    const add = (node) => {
      // A comment is the text before the next token.
      if (ts.isJSDoc(node)) return;
      if (!left.has(node) && !ts.isToken(node))
        return node.getChildren(source).forEach(add);
      const comment = text.slice(end, node.getStart(source)).trim();
      if (comment) found.push(comment.replace(/\s*\n\s*/g, "\n"));
      end = node.getEnd();
      if (left.has(node)) {
        afterLeft = true;
        return;
      }
      const word = node.getText(source);
      if (word === "," && afterLeft) return;
      afterLeft = false;
      if (/^[)\]}]$/.test(word) && found.at(-1) === ",") found.pop();
      found.push(word);
    };
    add(root);
    return JSON.stringify(found);
  };
  const keep = (list, name, node) => {
    named.add(node);
    const about = property(node, "description");
    const description = string(value(node, "description"));
    outline.items.push({
      list,
      name,
      description,
      // The comparison reports a description by its text, so the code leaves it out.
      code: codeOf(node, new Set(description ? [about] : [])),
    });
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
  const imported = new Set(
    source.statements.flatMap((node) => {
      if (!ts.isImportDeclaration(node)) return [];
      const names = node.importClause?.namedBindings?.elements ?? [];
      return node.moduleSpecifier.text === sdk + "/testing"
        ? names.map(({ name }) => name.text)
        : [];
    }),
  );
  /** The list that a name of the SDK fills, such as timeEntrySteps, as the whole list or spread into it. */
  const filled = (node) => {
    const { parent } = node;
    if (!ts.isIdentifier(node) || !imported.has(node.text)) return;
    if (ts.isSpreadElement(parent)) return listOf(parent);
    if (ts.isPropertyAssignment(parent) && parent.initializer === node)
      return parent.name.text;
  };
  source.forEachChild(function visit(node) {
    const list = filled(node);
    if (list === "steps")
      outline.steps.push({ name: `every step of ${node.text}` });
    if (list === "faults") outline.faults.push(`every fault of ${node.text}`);
    if (
      ts.isVariableStatement(node) &&
      node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) &&
      node.declarationList.declarations.some(
        (d) => ts.isIdentifier(d.name) && d.name.text === "invariants",
      )
    )
      outline.exported = true;
    if (
      ts.isPropertyAssignment(node) &&
      node.name.text === "defaults" &&
      ts.isObjectLiteralExpression(node.initializer)
    )
      for (const { name, initializer } of node.initializer.properties)
        if (name && initializer && ts.isObjectLiteralExpression(initializer))
          outline.defaults.push({
            name: name.text,
            leaveOut: string(value(initializer, "leaveOut")),
            weight: value(initializer, "weight")?.getText(source),
          });
    if (ts.isObjectLiteralExpression(node)) {
      const list = listOf(node);
      const name = string(value(node, "name"));
      const description = string(value(node, "description"));
      if (list === "faults") {
        const kind = string(value(node, "kind"));
        const operation = string(value(node, "operation"));
        if (kind) {
          const fault = operation ? `${kind} on ${operation}` : kind;
          outline.faults.push(fault);
          keep(list, fault, node);
        }
      } else if (
        name &&
        list &&
        ["invariants", "settled", "upgrade", "removed", "steps"].includes(list)
      ) {
        outline[list].push({ name, ...(description && { description }) });
        keep(list, name, node);
      }
    }
    node.forEachChild(visit);
  });
  outline.rest = codeOf(source, named);
  return outline;
}

export function catalogFor(directory) {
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
  return { operations, behavior, unnamed: unnamedOperations(directory) };
}

/** What one Clockify operation does, the scope it needs and whether a repeat is safe, with the behaviour model's claims. */
export function operationFacts(operation, { operations, behavior }) {
  const row = operations.find((item) => item.operation === operation);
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
  };
}

/** One row per Clockify operation that the spec's handlers call. */
function effectRows(plan, catalog) {
  const callers = new Map();
  for (const slot of [...plan.slots, ...plan.kept])
    for (const operation of slot.uses)
      callers.set(operation, [...(callers.get(operation) ?? []), slot.id]);
  return [...callers.keys()].sort().map((operation) => ({
    ...operationFacts(operation, catalog),
    unnamed: catalog.unnamed.has(operation),
    callers: callers.get(operation),
  }));
}

function risks(parts) {
  const { spec, plan, effects, outline, decisions, directory, tables } = parts;
  const found = [
    ...decisionRisks(decisions, spec),
    ...untestedRisks(parts.untested),
    ...recordRisks(spec),
    ...outsideRisks(spec.outside),
    ...overwriteRisks(spec, plan, effects),
    ...planRisks(directory, plan, effects),
    ...tableRisks(spec, tables),
  ];
  for (const row of effects) {
    if (row.unnamed)
      found.push(
        unnamedRisk(code(row.operation), row.callers.map(code).join(", ")),
      );
    else if (row.write && row.repeat !== "safe")
      found.push(
        `${code(row.operation)} writes to Clockify and the behaviour model does not show a repeat as safe (${row.repeat}, ${row.repeatEvidence}). A retry after a lost reply could apply it twice, so ${row.callers.map(code).join(", ")} must make it idempotent.`,
      );
    if (row.scopeEvidence === "unverified")
      found.push(
        `${code(row.operation)} has no evidence that an add-on token may call it. It needs acceptUnverifiedOperations and a live check in the developer workspace.`,
      );
  }
  // A webhook without operations can start a job that reads. The spec does not say which webhook starts which job.
  const jobReads = effects.some(
    ({ write, callers }) =>
      !write && callers.some((caller) => caller.startsWith("jobs.")),
  );
  for (const [id, hook] of Object.entries(spec.webhooks ?? {}))
    if (
      (hook.mode ?? "reconcile") === "reconcile" &&
      !hook.uses?.length &&
      !jobReads
    )
      found.push(
        `${code("webhooks." + id)} calls no operation to read the current state, so it can only use the payload, which can be late or out of order. ${returningEvents(hook).length ? "Add an operation that reads the record to its uses." : "Use mode once if the payload is enough."}`,
      );
  found.push(...lateDeletionRisks(spec));
  const listing = listingRule(plan.manifest);
  if (listing.status !== "pass")
    found.push(
      `The audit will warn about the Marketplace listing. ${listing.message}`,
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

function renderProposal(parts) {
  const { request, spec, plan, effects, outline, decisions, changes, tables } =
    parts;
  const { manifest } = plan;
  const reads = effects.filter((row) => !row.write);
  const writes = effects.filter((row) => row.write);
  const rule = ({ name, description }) =>
    `- ${name}${description ? `: ${description}` : ""}`;
  const found = risks(parts);
  return [
    `# Proposal: ${spec.name} (${code(spec.key)})`,
    `Generated by ${code("create-clockify-addon . --workflow propose")} from ${code(workflowFiles.request)}, ${code(workflowFiles.spec)} and ${code(workflowFiles.invariants)}. Do not edit it; change those files and propose again.`,
    `Review the request, the spec, the plan of API effects and the invariants below. To approve exactly this proposal, run ${code('create-clockify-addon . --workflow approve --by "<your name>"')} in the project directory. Any later change to these files needs a new proposal and a new approval before code is generated or verified.`,
    ...(changes ? [section("Changes since the approval", changes)] : []),
    section("Request", [request]),
    section("Decisions", renderDecisions(decisions)),
    section("Add-on", addonLines(spec, plan, tables)),
    section("Settings", settingLines(spec.settings, plan.bindings.settings)),
    section("Outside services", outsideLines(spec.outside)),
    ...(spec.variables
      ? [section("Operator variables", variableLines(spec.variables))]
      : []),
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
          `| ${code(row.operation)} | ${code(row.request)} | ${row.effect} (${row.evidence}) | ${row.scope} (${row.scopeEvidence}) | ${row.unnamed ? unnamedRepeat : `${row.repeat} (${row.repeatEvidence})`} | ${row.callers.map(code).join(", ")} |`,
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
      ...(outline.removed.length
        ? ["", "After removal:", ...outline.removed.map(rule)]
        : []),
      "",
      `Steps: ${outline.steps.map(({ name }) => name).join("; ") || "none"}.`,
      `Faults: ${outline.faults.join("; ") || "none"}.`,
      ...Object.keys(spec.projections ?? {}).map(
        (name) =>
          `Built in: ${code(name)} equals Clockify's time entries after each run of its hourly job.`,
      ),
      "The harness adds the records of an ordinary workspace, one big workspace, and the steps and faults that follow from the operations, events and jobs of the add-on.",
      ...outline.defaults.map(({ name, leaveOut, weight }) =>
        weight === undefined
          ? `- Left out: ${name}. Reason: ${leaveOut ?? "see the file"}`
          : `- ${name}: ${weight} times as often.`,
      ),
      outline.defaults.length ? "" : undefined,
      "Built in: every page answers, one record that fails stops no other record, the add-on keeps what a person changed meanwhile, and uninstall removes the installation and every row of the add-on's tables.",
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
  const asked = request.replace(/^# Request\s*/, "").trim();
  const decisions = decisionsOf(spec, plan, asked);
  // The answers belong in the rules, so the questions come before the rules exist.
  const unwritten =
    !outline.invariants.length && !outline.settled.length
      ? "Declare at least one business invariant, with a name, that the request implies."
      : !outline.steps.length &&
        "Declare at least one step that exercises the add-on.";
  if (unwritten)
    refuse(
      "E_WORKFLOW",
      workflowFiles.invariants,
      [unwritten, unanswered(decisions)].filter(Boolean).join(" "),
    );
  const effects = effectRows(plan, catalog);
  const tables = storedTables(
    spec,
    peer(sdk + "/stores/sql", directory).CLOCKIFY_INSTALLATIONS_TABLE_SQL,
    plan.kept,
  );
  const untested = untestedDecisions(typescriptFor(directory), spec, [
    invariantsText,
    // The generator writes this test for a projection, so the approval need not wait for one.
    ...(spec.projections ? [projectionTest(spec)] : []),
  ]);
  const content = specContent(spec);
  /** The proposal with this list of changes, and the digest that covers both. */
  const propose = async (changes) => {
    const proposal = await formatted(
      workflowFiles.proposal,
      renderProposal({
        request: asked,
        spec,
        plan,
        effects,
        outline,
        decisions,
        untested,
        changes,
        directory,
        tables,
      }),
    );
    const hashes = Object.fromEntries(
      Object.entries({
        [workflowFiles.request]: request,
        [workflowFiles.spec]: canonical(content),
        [workflowFiles.invariants]: invariantsText,
        [workflowFiles.proposal]: proposal,
      }).map(([name, text]) => [name, sha256(text)]),
    );
    return {
      proposal,
      hashes,
      changes,
      digest: digestOf(hashes),
    };
  };
  /** What an approval keeps of this proposal, so that the next proposal can say what changed. */
  const reviewed = {
    spec: content,
    invariants: invariantsText,
    effects,
    handlers: plan.slots.filter(({ start }) => !start).map(({ id }) => id),
  };
  const approval = await readApproval(directory);
  // An approved proposal keeps the list of changes that the approval covered.
  let result = await propose(approval?.changes);
  if (approval && result.digest !== approval.digest)
    result = await propose(
      changesSince(approval, {
        reviewed,
        hashes: result.hashes,
        outline,
        directory,
      }),
    );
  return {
    ...result,
    approval,
    reviewed,
    effects,
    outline,
    spec,
    plan,
    decisions,
    untested,
  };
}

/** The digest that an approval binds: the hash of the hashes of the files that the reviewer saw. */
const digestOf = (hashes) => sha256(JSON.stringify(hashes));

/**
 * The hash of what an approval record keeps, so that an edited or half-merged record never explains a change. It is
 * no signature: a person who writes the whole record again can write this hash again too.
 */
export const sealOf = ({ digest, files, changes, approved }) =>
  sha256(
    canonical(JSON.parse(JSON.stringify({ digest, files, changes, approved }))),
  );

/**
 * The approval record, or undefined when there is none or the file does not hold one. A record keeps its list of
 * changes and its copy of the approved files only when both are as the approval wrote them.
 */
async function readApproval(directory) {
  try {
    const approval = JSON.parse(await read(directory, workflowFiles.approval));
    if (typeof approval?.digest !== "string") return undefined;
    const { changes, approved, ...record } = approval;
    return approved &&
      approval.seal === sealOf(approval) &&
      approval.digest === digestOf(approval.files) &&
      sha256(canonical(approved.spec)) === approval.files[workflowFiles.spec] &&
      sha256(approved.invariants) === approval.files[workflowFiles.invariants]
      ? { ...record, changes, approved }
      : record;
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

/** What differs between the files that an approval covers and the current ones, as the lines of the proposal. */
function changesSince(approval, { reviewed, hashes, outline, directory }) {
  const { approved, files } = approval;
  const by = `The approval by ${approval.approvedBy} on ${approval.approvedAt}`;
  if (!approved)
    return [
      `${by} keeps no intact copy of what it approved, so the changes are unknown. Review the whole proposal.`,
    ];
  const changes = reviewChanges(
    {
      ...approved,
      request: files[workflowFiles.request],
      outline: invariantOutline(approved.invariants, directory),
    },
    { ...reviewed, request: hashes[workflowFiles.request], outline },
  );
  return [
    `${by} does not cover this proposal. These parts changed since then:`,
    "",
    ...changeLines(changes),
  ];
}

/**
 * Everything that a later step would refuse and that shows without generated code, as one list. A change to the
 * spec or the invariants after the approval costs the person a second one, so the proposal waits for these.
 */
async function findingsOf(directory, { spec, plan, outline }) {
  const rules = [
    planRule(directory, plan.manifest, spec),
    storageRule(spec.store),
    keyRule(plan.manifest.key),
  ];
  return [
    ...rules
      .filter(({ status }) => status === "fail")
      .map(({ id, message }) => ({
        code: "E_NOT_READY",
        message: `${id}: ${message}`,
      })),
    ...(await invariantFindings(
      typescriptFor(directory),
      directory,
      plan,
      outline.defaults,
    )),
  ];
}

/** Refuse files with findings, before a person reads the proposal and again before the approval is recorded. */
async function requireNoFindings(directory, result) {
  const findings = await findingsOf(directory, result);
  if (!findings.length) return;
  const open = result.decisions
    .filter((state) => state.open)
    .map(({ point }) => point.id);
  refuse(
    "E_WORKFLOW_FINDINGS",
    `${findings.length} finding${findings.length === 1 ? "" : "s"}`,
    `A later step refuses this, and each correction then needs a new approval. Correct it, then propose again. ${workflowFiles.proposal} was not updated.\n\n${findings.map(({ code, message }) => `- ${code} ${message}`).join("\n")}${open.length ? `\n\nThe proposal will also ask: ${open.join(", ")}.` : ""}`,
  );
}

/** Each question without an answer, with its options and the edit of the spec. Undefined when all have one. */
function unanswered(decisions) {
  const open = decisions.filter((state) => state.open);
  if (open.length)
    return `The request leaves ${open.length === 1 ? "this question" : `these ${open.length} questions`} open. Ask the requester, write each answer in addon.spec.json, then propose again.\n\n${open.map(describeOpenDecision).join("\n\n")}`;
}

/** Refuse while a question that the spec raises has no entry in its `decisions` block. */
function requireDecisions(decisions) {
  const questions = unanswered(decisions);
  if (questions)
    refuse(
      "E_WORKFLOW_UNDECIDED",
      decisions
        .filter((state) => state.open)
        .map(({ point }) => point.id)
        .join(", "),
      questions,
    );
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
  await requireNoFindings(target, result);
  await writeFile(join(target, workflowFiles.proposal), result.proposal);
  return {
    directory: target,
    proposal: join(target, workflowFiles.proposal),
    digest: result.digest,
    ...(result.approval && {
      approval: {
        approvedBy: result.approval.approvedBy,
        approvedAt: result.approval.approvedAt,
        ...(result.approval.digest === result.digest
          ? { current: true }
          : { current: false, changes: result.changes }),
      },
    }),
    effects: result.effects,
    decisions: summarizeDecisions(result.decisions),
    notAsked: unaskedDecisions(result.decisions),
    untested: result.untested,
    invariants: [
      ...result.outline.invariants,
      ...result.outline.settled,
      ...result.outline.upgrade,
      ...result.outline.removed,
    ].map(({ name }) => name),
  };
}

/** Where the proposal and approval stand: the current digest, and why an approval does not cover it. */
async function approvalState(directory) {
  const current = await draft(directory);
  if (current.missing) return { current };
  const written = await read(directory, workflowFiles.proposal);
  const { approval } = current;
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

/**
 * Environment variables that coding agents and CI set. An attended approval refuses to run
 * when one is present, so an agent following the steps cannot record a person's approval.
 */
const agentMarkers = Object.freeze([
  "CLAUDECODE",
  "CLAUDE_CODE_ENTRYPOINT",
  "CODEX_SANDBOX",
  "CODEX_SANDBOX_NETWORK_DISABLED",
  "CODEX_THREAD_ID",
  "OPENCODE",
  "AI_AGENT",
  "CI",
]);

/** How an approval was recorded. A record without the field predates attended approvals. */
const approvalMode = (approval) =>
  approval?.mode === "attended" ? "attended" : "unattended";

const unattendedNote = (approval) =>
  `The approval by ${approval.approvedBy} was recorded unattended (--unattended), so no person confirmed it at a terminal.`;

/** Show the digest and the questions that were not asked at the terminal, and ask the person to type a one-time code back. */
async function confirmAtTerminal({ by, digest, notAsked, target }) {
  const marker = agentMarkers.find((name) => process.env[name]);
  if (marker)
    refuse(
      "E_WORKFLOW_APPROVAL",
      "--workflow approve",
      `${marker} is set, so this is an agent or CI run. The reviewer runs --workflow approve in their own terminal; a run without a person records an unattended approval only with --unattended.`,
    );
  if (!process.stdin.isTTY || !process.stderr.isTTY)
    refuse(
      "E_WORKFLOW_APPROVAL",
      "--workflow approve",
      "Approval needs a person at an interactive terminal (stdin and stderr must be a TTY). A run without a person records an unattended approval only with --unattended.",
    );
  const challenge = randomBytes(3).toString("hex");
  const terminal = createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  try {
    const where = relative(process.cwd(), join(target, workflowFiles.proposal));
    process.stderr.write(
      `Approve ${where.startsWith("..") ? join(target, workflowFiles.proposal) : where} as ${by}.\nProposal digest: ${digest}\n`,
    );
    if (notAsked.length)
      process.stderr.write(
        `Not asked, because the request has no word for them:\n${notAsked.map(({ id, question }) => `- ${id}: ${question}\n`).join("")}If the add-on does one of these things, stop here and have the answer recorded.\n`,
      );
    const answer = await terminal.question(
      `Type ${challenge} to approve exactly this proposal: `,
    );
    if (answer.trim() !== challenge)
      refuse(
        "E_WORKFLOW_APPROVAL",
        "--workflow approve",
        "The confirmation code did not match. Nothing was approved.",
      );
  } finally {
    terminal.close();
  }
}

/**
 * Record a person's approval of the current proposal, bound to the digest of what they reviewed.
 * It asks for a one-time code at an interactive terminal; `unattended: true` skips that and marks
 * the record unattended, which the audit and the preview report.
 */
export async function approveAddon({
  directory = ".",
  by,
  unattended = false,
} = {}) {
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
  requireDecisions(state.current.decisions);
  if (!state.proposalCurrent)
    refuse(
      "E_WORKFLOW",
      workflowFiles.proposal,
      `The proposal is missing or out of date. Run ${command(target, "propose")} and review it again.`,
    );
  // The text of the proposal does not show every change to the invariants or to a migration.
  await requireNoFindings(target, state.current);
  if (unattended !== true)
    await confirmAtTerminal({
      by: by.trim(),
      digest: state.current.digest,
      notAsked: unaskedDecisions(state.current.decisions),
      target,
    });
  const approval = {
    approvedBy: by.trim(),
    approvedAt: new Date().toISOString(),
    mode: unattended === true ? "unattended" : "attended",
    digest: state.current.digest,
    files: state.current.hashes,
  };
  const record = {
    ...approval,
    changes: state.current.changes,
    approved: state.current.reviewed,
  };
  await put(
    target,
    workflowFiles.approval,
    JSON.stringify({ ...record, seal: sealOf(record) }),
  );
  return { directory: target, ...approval };
}

export function invariantsTestSource(store) {
  const harness = invariantHarness(store);
  return `import assert from "node:assert/strict";
import { test } from "node:test";
import { checkInvariants, formatInvariantReport${harness.testing} } from "@apet97/clockify-addon-sdk/testing";
${harness.imports}
import { addon } from "../src/generated/addon.js";
import { invariants } from "../workflow/invariants.js";

${harness.open}

// --workflow verify runs these invariants itself, from the approved file, so they do not run twice.
const skip = process.env.${workflowRunsInvariants} !== undefined;

test("the approved invariants hold across seeded runs with faults and removal", { skip }, async (t) => {
  const report = await checkInvariants({
    addon,
    ${harness.options}
    ...invariants,
  });
  const text = formatInvariantReport(report);
  t.diagnostic(text);
  assert.ok(report.ok, text);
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
        : "No approval yet. A person reviews workflow/PROPOSAL.md and runs --workflow approve --by <name> at a terminal.",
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

/** The files of the handlers that nobody wrote yet. */
async function stubHandlers(directory) {
  const spec = JSON.parse(await read(directory, workflowFiles.spec));
  const plan = compileSpec(spec, {
    directory,
    source: directory,
    operations: catalogFor(directory).operations,
  });
  const { hollow } = await handlerStubs(directory, plan);
  return hollow.map(({ file }) => file);
}

export function run(cmd, args, cwd, env = {}) {
  return new Promise((done) => {
    const child = spawn(cmd, args, {
      cwd,
      env: checkEnvironment(env),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("error", (error) => done({ code: -1, output: error.message }));
    child.on("close", (status) => done({ code: status, output }));
  });
}

export const tail = (text) =>
  text.trim().split("\n").slice(-outputTail).join("\n");

/** A digest of the code that verification ran: package.json and every file under src/ and tests/, by path and content. */
async function codeDigest(directory) {
  const hash = createHash("sha256");
  hash
    .update("package.json\0")
    .update((await read(directory, "package.json")) ?? "")
    .update("\0");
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

/** The verification record, when it covers the approved files and the current code. */
async function verifiedRecord(directory, digest) {
  try {
    const record = JSON.parse(await read(directory, workflowFiles.verified));
    return record?.approval === digest &&
      record.code === (await codeDigest(directory))
      ? record
      : undefined;
  } catch {
    return undefined;
  }
}

/** Check that package.json still runs the generated verify chain, so a script cannot skip a check. */
async function pinnedScripts(directory, spec) {
  const plan = compileSpec(spec, {
    directory,
    source: directory,
    operations: catalogFor(directory).operations,
  });
  // The npm scripts that `npm run verify` reaches, as the generator writes them for this spec.
  const expected = reachedScripts(
    JSON.parse(project(plan, {})["package.json"]).scripts,
    "npm run verify",
  );
  const scripts =
    JSON.parse((await read(directory, "package.json")) ?? "{}").scripts ?? {};
  const changed = [...expected].filter(
    ([name, value]) => scripts[name] !== value,
  );
  return {
    id: "scripts",
    ok: !changed.length,
    message: changed.length
      ? `package.json changes the generated verify scripts (${changed.map(([name]) => name).join(", ")}). Restore ${changed.map(([name, value]) => `"${name}": ${JSON.stringify(value)}`).join(", ")}.`
      : `package.json runs the generated verify scripts (${[...expected.keys()].join(", ")}).`,
  };
}

/**
 * Run the approved invariants from the workflow, not from the project's tests: the runner is
 * written fresh from the generator's template and imports the approved workflow/invariants.ts,
 * whose hash must still match the approval. It takes no Node options from outside, because an .npmrc
 * or the environment could filter the test away.
 */
async function approvedInvariants(directory, state) {
  const name = workflowFiles.invariants;
  const text = await read(directory, name);
  if (text === undefined || sha256(text) !== state.approval.files?.[name])
    return {
      id: "invariants",
      ok: false,
      message: `${name} changed since the approval. Restore the approved file, or propose again and get a new approval.`,
    };
  // A signal ends the process before the finally block runs, so remove the folder when one arrives. The listeners come
  // first and the folder appears at once: a signal between the two would leave it behind.
  let folder;
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
  const interrupted = (signal) => {
    if (folder) rmSync(folder, { recursive: true, force: true });
    if (!process.listenerCount(signal)) process.kill(process.pid, signal);
  };
  for (const signal of signals) process.once(signal, interrupted);
  try {
    // One level below the project, like tests/, so the template's ../src and ../workflow imports resolve.
    folder = mkdtempSync(join(directory, ".workflow-invariants-"));
    const file = join(folder, "approved.invariants.ts");
    await writeFile(file, invariantsTestSource(state.current.spec.store));
    const result = await run(
      process.execPath,
      ["--import", "tsx", file],
      directory,
      { NODE_OPTIONS: undefined, [workflowRunsInvariants]: undefined },
    );
    return {
      id: "invariants",
      ok: result.code === 0,
      refusals: refusalLines(result.output),
      message:
        result.code === 0
          ? `The approved invariants in ${name} (sha256 ${state.approval.files[name].slice(0, 12)}) hold, run by the workflow itself across seeded runs with removal and faults.`
          : `The approved invariants in ${name} failed, run by the workflow itself:\n${tail(result.output)}`,
    };
  } finally {
    if (folder) await rm(folder, { recursive: true, force: true });
    for (const signal of signals) process.off(signal, interrupted);
  }
}

async function everyPlantedBug(directory) {
  try {
    return plantedCheck(await checkPlantedBugs({ directory }));
  } catch (error) {
    if (!(error instanceof AddonSpecError)) throw error;
    return { ok: false, message: error.reason };
  }
}

/**
 * Run the project's checks and tests, the approved invariants and the offline local host.
 * The invariants run from the approved file, so an edited tests/invariants.test.ts or verify
 * script cannot hide a broken rule. The generated test skips itself here, so they run once.
 */
export async function verifyAddon({ directory = ".", offline } = {}) {
  const target = resolve(directory);
  const state = await requireApproval(target);
  const code = await codeDigest(target);
  const checks = [await pinnedScripts(target, state.current.spec)];
  const verify = await run("npm", ["run", "--silent", "verify"], target, {
    [workflowRunsInvariants]: "1",
  });
  checks.push({
    id: "verify",
    ok: verify.code === 0,
    message:
      verify.code === 0
        ? [
            "npm run verify passed: types, spec, scope declarations, lint, format and the project's tests.",
            // The spec check prints each finding that a comment in the code accepts. A reviewer must see them.
            ...verify.output
              .split("\n")
              .filter((line) => /^accepted E_\w+ /.test(line)),
          ].join("\n")
        : `npm run verify failed:\n${tail(verify.output)}`,
  });
  // npm run verify only warns about a bug that no check notices. Here it has no time limit, so its verdict covers every
  // bug. A script that the project changed may print none.
  if (verify.code === 0)
    checks.push({
      id: "planted",
      ...(plantedVerdict(verify.output) ?? (await everyPlantedBug(target))),
    });
  // npm scripts run project code, so read the approval again before trusting the files it covers.
  const after = await approvalState(target);
  const { refusals = [], ...rules } =
    after.approved && after.current.digest === state.current.digest
      ? await approvedInvariants(target, after)
      : {
          id: "invariants",
          ok: false,
          message: `The approved files changed during verification (${after.changed?.join(", ") || "digest"}).`,
        };
  checks.push(rules);
  const refused = new Set([...refusalLines(verify.output), ...refusals]);
  const sandbox = offline ?? process.platform === "darwin";
  try {
    const report = await runLocalHost({ directory: target, offline: sandbox });
    checks.push({
      id: "host",
      ok: report.ok,
      message: report.ok
        ? `The local host installed the add-on, opened ${report.pages?.length ?? 0} pages, uninstalled it and found no data left (${report.isolation}).`
        : `The local host found a problem. ${report.failures.join(" ")}`,
      report,
    });
    for (const line of (report.refusals ?? []).flatMap(refusalLines))
      refused.add(line);
  } catch (error) {
    checks.push({
      id: "host",
      ok: false,
      message: `The local host did not run: ${error.message}`,
    });
  }
  // A rule that holds on a refused request proves nothing: the add-on never met Clockify's answer.
  checks.push({
    id: "twin",
    ok: !refused.size,
    message: refused.size
      ? refusalMessage([...refused])
      : "The Clockify emulator had a measured answer for each request of the add-on.",
  });
  if (code !== (await codeDigest(target)))
    checks.push({
      id: "code",
      ok: false,
      message:
        "package.json, src/ or tests/ changed while verification ran. Run --workflow verify again.",
    });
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

/**
 * Run the Marketplace readiness audit, which includes the static scope check, and report how the
 * approval was recorded. A passing audit of verified code is added to workflow/verified.json,
 * which the preview requires.
 */
export async function auditAddon({ directory = ".", signal } = {}) {
  const target = resolve(directory);
  const state = await requireApproval(target);
  const record = await verifiedRecord(target, state.current.digest);
  const report = await checkAddonReadiness({
    directory: target,
    signal,
    // A passing verify of this code tried the planted bugs.
    planted: !record,
  });
  const attended = approvalMode(state.approval) === "attended";
  const checks = [
    ...report.checks,
    {
      id: "approval",
      status: attended ? "pass" : "warn",
      message: attended
        ? `${state.approval.approvedBy} approved the proposal at a terminal.`
        : `${unattendedNote(state.approval)} A person must approve at a terminal before a deploy.`,
    },
  ];
  if (record) {
    const { audit: _previous, ...verified } = record;
    await writeFile(
      join(target, workflowFiles.verified),
      JSON.stringify(
        report.ready
          ? {
              ...verified,
              audit: { at: new Date().toISOString(), checks: checks.length },
            }
          : verified,
        null,
        2,
      ) + "\n",
    );
  }
  return { ...report, checks };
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

export const placeholderD1 = "00000000-0000-0000-0000-000000000000";

/** Start the Node bundle offline with throwaway settings and compare its served manifest with manifest.json. */
async function tryNodeBundle(bundle, manifest, { store, outside, variables }) {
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
  const receiver = await peer(
    "@apet97/clockify-addon-sdk/testing",
    join(bundle, ".."),
  ).outsideReceiver(outside, variables);
  const child = spawn(process.execPath, [bundle], {
    cwd: scratch,
    env: {
      PATH: process.env.PATH,
      NODE_ENV: "production",
      ...receiver.variables,
      ...env,
    },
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
    await receiver.close();
    await rm(scratch, { recursive: true, force: true });
  }
}

/**
 * Bundle src/index.ts into one file in `out` for the runtime and store of `spec`, and return its name.
 * The preview and `--deploy` both deploy this bundle.
 */
export async function bundleAddon(target, out, spec) {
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
  return entry;
}

/**
 * The project's wrangler.toml, pointed at the built bundle, with `vars` added to its one [vars] table.
 */
export function workerConfig(wrangler, entry, vars = {}) {
  const lines = Object.entries(vars)
    .map(([name, value]) => `${name} = ${JSON.stringify(value)}\n`)
    .join("");
  // Top-level keys must come before the first table, so no_bundle goes right after main.
  const bundled = wrangler.replace(
    /^main = .*$/m,
    `main = "${entry}"\n# The bundle is already built; deploy it as is.\nno_bundle = true`,
  );
  if (!lines) return bundled;
  // TOML allows one [vars] table, so join the project's own when it has one.
  return /^\[vars\][ \t]*$/m.test(bundled)
    ? bundled.replace(/^\[vars\][ \t]*$/m, `[vars]\n${lines.trimEnd()}`)
    : `${bundled}\n[vars]\n${lines}`;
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
  const worker = spec.runtime === "worker";
  const entry = await bundleAddon(target, out, spec);
  const bundleHash = sha256(await readFile(join(out, entry)));
  const blockers = [];
  if (spec.key === placeholderKey)
    blockers.push("Set key in addon.spec.json to the Developer Portal key.");
  const verified = await verifiedRecord(target, state.current.digest);
  if (!verified)
    blockers.push(
      "Verification has not passed for the approved files and the current code. Run --workflow verify until it passes.",
    );
  else if (!verified.audit)
    blockers.push(
      "The readiness audit has not passed since the last verification. Run --workflow audit until it passes.",
    );
  if (approvalMode(state.approval) !== "attended")
    blockers.push(
      `${unattendedNote(state.approval)} Have a person run --workflow approve at a terminal before deploying.`,
    );
  const variables = operatorVariables(spec, target);
  let deploy;
  const files = [entry, "manifest.json"];
  await writeFile(
    join(out, "manifest.json"),
    JSON.stringify(manifest, null, 2),
  );
  if (worker) {
    const wrangler = (await read(target, "wrangler.toml")) ?? "";
    if (wrangler.includes(placeholderD1)) {
      const name = /^database_name\s*=\s*"([^"]+)"/m.exec(wrangler)?.[1];
      blockers.push(
        `wrangler.toml has the placeholder of the D1 database ID. Run npx wrangler d1 create ${name ?? "<name>"} and write the ID that it prints there. This is the database for the preview.`,
      );
    }
    // The Worker serves its manifest only with an https PUBLIC_BASE_URL, which is the preview URL.
    if (!/^PUBLIC_BASE_URL\s*=\s*"https:\/\//m.test(wrangler))
      blockers.push(
        'Set PUBLIC_BASE_URL = "https://<preview URL>" under [vars] in wrangler.toml. The preview URL is https://preview-<name>.<workers.dev subdomain>.workers.dev.',
      );
    for (const { name } of variables.filter((item) => !isWorkerSecret(item)))
      if (!new RegExp(`^${name}\\s*=`, "m").test(wrangler))
        blockers.push(`Set ${name} under [vars] in wrangler.toml.`);
    await writeFile(
      join(out, "wrangler.toml"),
      workerConfig(wrangler, entry, {
        CLOCKIFY_PARENT_ORIGIN: "https://developer.clockify.me",
        DEVELOPER_MODE: "true",
      }),
    );
    files.push("wrangler.toml");
    deploy = [
      ...[
        "ADDON_KEY",
        ...variables.filter(isWorkerSecret).map(({ name }) => name),
      ].map(
        (name) =>
          `npx wrangler secret put ${name} --config ${previewFolder}/wrangler.toml`,
      ),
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
# Set PUBLIC_BASE_URL, CLOCKIFY_PARENT_ORIGIN, DEVELOPER_MODE, ADDON_KEY${variables.map(({ name }) => `, ${name}`).join("")} and ${spec.store === "postgres" ? "DATABASE_URL" : spec.store === "sqlite" ? "DATABASE_PATH (on a volume)" : "ALLOW_EPHEMERAL_STORAGE"} at run time.
CMD ["node", "${entry}"]
`,
    );
    files.push("Dockerfile");
    const image = `${manifest.key}-preview`;
    deploy = [
      `docker build -t ${image} ${previewFolder}`,
      `docker run --rm -p 8080:8080 -e PUBLIC_BASE_URL=https://<preview-host> -e CLOCKIFY_PARENT_ORIGIN=https://developer.clockify.me -e DEVELOPER_MODE=true -e ADDON_KEY ${variables.map(({ name }) => `-e ${name} `).join("")}${spec.store === "sqlite" ? "-v addon-data:/data -e DATABASE_PATH=/data/addon.sqlite " : spec.store === "postgres" ? "-e DATABASE_URL " : "-e ALLOW_EPHEMERAL_STORAGE=true "}${image}`,
      "Then add https://<preview-host>/manifest in the developer workspace's Developer Portal.",
    ];
  }
  const record = {
    key: manifest.key,
    runtime: spec.runtime,
    store: spec.store,
    approval: state.current.digest,
    approvedBy: state.approval.approvedBy,
    approvalMode: approvalMode(state.approval),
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
      : await tryNodeBundle(join(out, entry), manifest, spec);
  return {
    directory: target,
    folder: out,
    ...record,
    ...(check && { dryRun: check }),
    // The bundle is built either way, but a preview needs a passing verify and audit of this code.
    ok: (check ? check.ok : true) && Boolean(verified?.audit),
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
    const proposed = !state.proposalCurrent && !state.approved;
    if (proposed) {
      await proposeAddon({ directory: target });
      state = await approvalState(target);
    }
    if (!state.proposalCurrent)
      return stop(
        "proposal",
        "The proposal file differs from what the approved inputs produce.",
        command(target, "propose"),
      );
    requireDecisions(state.current.decisions);
    if (!state.approved && !proposed)
      await requireNoFindings(target, state.current);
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
      approvalMode(state.approval) === "attended"
        ? `Approved by ${state.approval.approvedBy} at ${state.approval.approvedAt}, at a terminal.`
        : `${unattendedNote(state.approval)} The audit and the preview report it.`,
      { mode: approvalMode(state.approval) },
    );
    const generated = await generateApprovedAddon({ directory: target });
    done(
      "generate",
      [
        `Generated ${generated.handlers.length} handlers and ${generated.scopes.length} scopes.`,
        ...generated.kept.map(
          ({ item, message }) => `Kept ${item}: ${message}`,
        ),
      ].join(" "),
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
        preview.dryRun?.ok === false
          ? preview.dryRun.message
          : preview.blockers.join(" "),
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
