import assert from "node:assert/strict";
import { cp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import type {
  CompiledAddon,
  TypedOutsideService,
} from "@apet97/clockify-addon-sdk/define";
import {
  checkInvariants,
  formatInvariantReport,
  type InvariantReport,
} from "@apet97/clockify-addon-sdk/testing";
import { validateWebhookUrl } from "@apet97/clockify115-sdk/webhooks";
import { payrollInvariants } from "./invariants.js";
import {
  checkReapprovalByAnotherManager,
  lab,
  payrollSink,
  WEEKS,
} from "./lab.js";
import type * as Settings from "../src/lib/settings.js";
import { fromForm } from "../src/lib/settings.js";
import { checkPage } from "./page.js";

const root = join(import.meta.dirname, "..");

/** Copy src beside the project so packages still resolve, plant one source change, and run `use` on the copy. */
async function plant<T>(
  file: string,
  original: string,
  replacement: string,
  use: (addon: CompiledAddon) => Promise<T>,
): Promise<T> {
  const copy = join(root, `.planted-${crypto.randomUUID()}`);
  try {
    await cp(join(root, "src"), join(copy, "src"), { recursive: true });
    const path = join(copy, "src", file);
    const source = await readFile(path, "utf8");
    assert.equal(
      source.split(original).length,
      2,
      `${file} must contain the planted line once.`,
    );
    await writeFile(path, source.replace(original, replacement));
    const { addon } = (await import(
      pathToFileURL(join(copy, "src/generated/addon.ts")).href
    )) as {
      addon: CompiledAddon;
    };
    return await use(addon);
  } finally {
    await rm(copy, { recursive: true, force: true });
  }
}

/** Run `use` on one module of a copy of src with one planted change. */
async function plantModule<M>(
  file: string,
  original: string,
  replacement: string,
  use: (module: M) => Promise<void>,
) {
  const copy = join(root, `.planted-${crypto.randomUUID()}`);
  try {
    await cp(join(root, "src"), join(copy, "src"), { recursive: true });
    const path = join(copy, "src", file);
    const source = await readFile(path, "utf8");
    assert.equal(source.split(original).length, 2, `${file}: ${original}`);
    await writeFile(path, source.replace(original, replacement));
    await use((await import(pathToFileURL(path).href)) as M);
  } finally {
    await rm(copy, { recursive: true, force: true });
  }
}

/** `ctx.outside.payroll` as the settings form uses it: the client's own rule for an address. */
const payroll: TypedOutsideService<never> = {
  variables: {},
  problem(address) {
    const checked = validateWebhookUrl(address);
    return checked.ok ? undefined : checked.reason;
  },
  fetch: () => Promise.reject(new Error("The settings form sends nothing.")),
};

/** The settings form keeps the ticked people and refuses an export address that is not https on a public host. */
async function checkSettingsForm(parse: typeof fromForm) {
  const read = (values: Readonly<Record<string, unknown>>) =>
    parse(values, payroll);
  for (const address of [
    "http://payroll.example.com/batches",
    "https://10.0.0.1/batches",
  ])
    assert.ok("error" in read({ destination: address }), address);
  assert.deepEqual(
    read({
      destination: " https://payroll.example.com/batches ",
      "manager-m": true,
      "payroll-p": true,
      "payroll-q": false,
    }),
    {
      managers: ["m"],
      payroll: ["p"],
      destination: "https://payroll.example.com/batches",
    },
  );
}

test("the settings form refuses an export address that is not https on a public host", () =>
  checkSettingsForm(fromForm));

test("a settings form that accepts any export address fails the settings check", () =>
  assert.rejects(
    plantModule<typeof Settings>(
      "lib/settings.ts",
      "  if (problem) return { error: problem };",
      "  if (problem && false) return { error: problem };",
      (planted) => checkSettingsForm(planted.fromForm),
    ),
    assert.AssertionError,
  ));

/** Check the invariants against a copy of src with one planted change. */
function planted(
  file: string,
  original: string,
  replacement: string,
): Promise<InvariantReport> {
  return plant(file, original, replacement, async (addon) => {
    const sink = await payrollSink();
    try {
      return await checkInvariants({
        ...payrollInvariants(sink),
        addon,
        runs: 12,
      });
    } finally {
      await sink.close();
    }
  });
}

/** The page check fails on a copy of src with one planted change. */
async function pageBreaks(file: string, original: string, replacement: string) {
  await plant(file, original, replacement, async (addon) => {
    await using world = await lab({ addon });
    await assert.rejects(checkPage(world), assert.AssertionError);
  });
}

function broke(report: InvariantReport, ...invariants: string[]) {
  assert.equal(report.ok, false, "The planted bug went unnoticed.");
  assert.ok(
    invariants.includes(report.failures[0]?.invariant ?? ""),
    formatInvariantReport(report),
  );
}

test("ignoring a change to approved time breaks the approved-value invariant", async () => {
  broke(
    await planted(
      "lib/periods.ts",
      '  if (!changed.length) return "unchanged";',
      '  return "unchanged";',
    ),
    "an approved value never changes silently",
  );
});

test("an export that takes a new ID in each run and never asks the payroll system sends a week twice", async () => {
  broke(
    await planted(
      "lib/destination.ts",
      '    id: body.batchId,\n    to: destination,\n    body,\n    readBack: `${destination.replace(/\\/$/, "")}/${body.batchId}`,\n',
      "    id: crypto.randomUUID(),\n    to: destination,\n    body,\n",
    ),
    "an export is sent once per period",
    "an export carries exactly the lines a manager approved and payroll confirmed",
  );
});

test("letting the approver confirm their own approval breaks the authorised-person invariant", async () => {
  broke(
    await planted(
      "lib/people.ts",
      "      return userId === approvedBy\n",
      "      return userId === approvedBy && false\n",
    ),
    "every stage transition is by an authorised person",
  );
});

test("a batch that drops the first approved line breaks the export invariant", async () => {
  broke(
    await planted(
      "lib/destination.ts",
      "    lines: period.lines.map(",
      "    lines: period.lines.slice(1).map(",
    ),
    "an export carries exactly the lines a manager approved and payroll confirmed",
  );
});

const EXPORT =
  "an export carries exactly the lines a manager approved and payroll confirmed";

test("a batch that names the payroll officer as approver and the manager as confirmer breaks the export invariant", async () => {
  broke(
    await planted(
      "lib/destination.ts",
      "    approvedBy: period.approval?.by,\n    confirmedBy: period.confirmation?.by,",
      "    approvedBy: period.confirmation?.by,\n    confirmedBy: period.approval?.by,",
    ),
    EXPORT,
  );
});

test("a batch whose week runs Monday to Monday breaks the export invariant", async () => {
  broke(
    await planted(
      "lib/destination.ts",
      "      end: new Date(to - 1).toISOString().slice(0, 10),",
      "      end: new Date(to).toISOString().slice(0, 10),",
    ),
    EXPORT,
  );
});

test("a pay week that drops Sunday breaks an invariant whose week the add-on does not compute", async () => {
  broke(
    await planted(
      "lib/periods.ts",
      "export const PERIOD_MS = 7 * DAY_MS;",
      "export const PERIOD_MS = 6 * DAY_MS;",
    ),
    EXPORT,
    "an approved value never changes silently",
  );
});

test("a line that pays only billable time breaks an invariant whose seconds count every entry", async () => {
  broke(
    await planted(
      "lib/time.ts",
      "    if (end) seconds +=",
      "    if (end && entry.billable) seconds +=",
    ),
    EXPORT,
    "an approved value never changes silently",
  );
});

test("a line that counts a running timer up to now breaks an invariant whose seconds skip it", async () => {
  broke(
    await planted(
      "lib/time.ts",
      "    if (end) seconds += Math.round((Date.parse(end) - began) / 1000);",
      "    seconds += Math.round(((end ? Date.parse(end) : Date.now()) - began) / 1000);",
    ),
    EXPORT,
    "an approved value never changes silently",
  );
});

test("a line that sends the week's two instants to the entry list as they are breaks the approved-value invariant outside UTC", async () => {
  // Clockify reads those bounds in the installing user's time zone. The line still keeps only work that starts in the
  // week, as it did before it used timeEntriesIn, so in UTC nothing shows.
  const report = await planted(
    "lib/time.ts",
    '  for await (const entry of timeEntriesIn(\n    clockify,\n    { start: new Date(from).toISOString(), end: new Date(to).toISOString() },\n    { userId: user.id, running: true, types: ["REGULAR"] },\n  )) {',
    "  for (const entry of (await clockify.timeEntries.listForUser({ userId: user.id, start: new Date(from).toISOString(), end: new Date(to).toISOString(), 'page-size': 200 })).filter((item) => (item.type ?? 'REGULAR') === 'REGULAR' && Date.parse(item.timeInterval.start) >= from && Date.parse(item.timeInterval.start) < to)) {",
  );
  broke(report, "an approved value never changes silently");
  // The user lives in another zone from the start, or a default step moved them there.
  const { setting, trace } = report.failures[0]!;
  assert.ok(
    setting.timeZone !== "UTC" ||
      trace.some((line) => line.startsWith("the installing user lives in")),
    trace.join("\n"),
  );
});

const FIRST_APPROVER = [
  "lib/destination.ts",
  "    approvedBy: period.approval?.by,",
  '    approvedBy: period.history.find((h) => h.event === "approved")?.by,',
] as const;

test("a batch that names the week's first approver after a re-approval breaks the export invariant", async () => {
  broke(await planted(...FIRST_APPROVER), EXPORT);
});

test("a batch that names the week's first approver after a re-approval fails the fixed re-approval check", () =>
  plant(...FIRST_APPROVER, async (addon) => {
    await using world = await lab({ addon });
    await world.configure();
    await assert.rejects(
      checkReapprovalByAnotherManager(world, WEEKS[0]),
      assert.AssertionError,
    );
  }));

test("a page whose hours leave out a person fails the page check", () =>
  pageBreaks(
    "handlers/components.payroll.ts",
    "hours(period.lines.reduce(",
    "hours(period.lines.slice(1).reduce(",
  ));

test("a page that names the wrong approver fails the page check", () =>
  pageBreaks(
    "handlers/components.payroll.ts",
    "Approved by ${nameOf(config, period.approval?.by",
    "Approved by ${nameOf(config, period.confirmation?.by",
  ));

test("a page that shows the ID of who did what fails the page check", () =>
  pageBreaks(
    "handlers/components.payroll.ts",
    "nameOf(config, item.by)",
    "item.by",
  ));

test("a confirm form that carries another digest fails the page check", () =>
  pageBreaks(
    "handlers/components.payroll.ts",
    'hidden({ id: "digest", value: period.digest })',
    'hidden({ id: "digest", value: period.lines[0]?.digest ?? "" })',
  ));

test("a prepare form that suggests the week still running fails the page check", () =>
  pageBreaks(
    "handlers/components.payroll.ts",
    "periodOf(ctx.now() - PERIOD_MS)",
    "periodOf(ctx.now())",
  ));

test("a history listed oldest first fails the page check", () =>
  pageBreaks(
    "handlers/components.payroll.ts",
    "order: (a, b) => b.at - a.at,",
    "order: (a, b) => a.at - b.at,",
  ));

test("an approval answer that reports another stage fails the page check", () =>
  pageBreaks(
    "lib/workflow.ts",
    'return { ok: true, stage: result.stage, message: "Approved." };',
    'return { ok: true, stage: "open", message: "Approved." };',
  ));
