import { mkdir, writeFile } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import { compileSpec } from "../../create-clockify-addon/src/compile.mjs";
import { decisionsOf } from "../../create-clockify-addon/src/decisions.mjs";
import { checkAddonReadiness } from "../../create-clockify-addon/src/index.mjs";
import { generated, project, readinessTimeoutMs } from "./readiness-projects";

// Each test here leaves the planted bugs out, except the one about a check that breaks.
vi.mock("../../create-clockify-addon/src/planted/run.mjs", () => ({
  checkPlantedBugs: () =>
    Promise.reject(
      Object.assign(new Error("ENOTEMPTY: directory not empty, rmdir 'copy'"), {
        code: "ENOTEMPTY",
      }),
    ),
}));

/** Rounds each stopped timer up to a step that the admins set. */
const spec = {
  specVersion: 2,
  key: "round-up",
  name: "Round up",
  runtime: "node",
  store: "sqlite",
  settings: {
    kind: "managed",
    tabs: [
      {
        id: "main",
        name: "Main",
        settings: [{ id: "step", name: "Step in minutes", type: "NUMBER", value: 15 }],
      },
    ],
  },
  webhooks: {
    stopped: { events: ["TIMER_STOPPED", "TIME_ENTRY_UPDATED"], uses: ["timeEntries.update"] },
  },
} as const;

/** What the check says, and the questions that the proposal asks for the same spec. */
async function questions({
  request = "",
  ...extra
}: { request?: string; decisions?: object } = {}) {
  const whole = { ...spec, ...extra };
  const { directory, at } = await generated(whole);
  if (request) {
    await mkdir(at("workflow"));
    await writeFile(at("workflow/request.md"), `# Request\n\n${request}\n`);
  }
  const { checks } = await checkAddonReadiness({
    directory,
    audit: false,
    invariants: false,
    planted: false,
  });
  const plan = compileSpec(whole);
  const proposed = decisionsOf(plan.spec, plan, request).filter(({ open }) => open);
  const { status, message } = checks.find(({ id }) => id === "decisions")!;
  return {
    status,
    message,
    named: [...message.matchAll(/^- ([\w.]+): /gm)].map(([, id]) => id),
    proposed: proposed.map(({ point }) => point),
  };
}

it(
  "names the questions that the spec raises and nobody answered, as the proposal asks them",
  async () => {
    // Without a request the spec alone speaks. A word of the request raises the question about edits by hand.
    const request = "Round each stopped timer up to a step, and overwrite its end.";
    const [bare, asked] = await Promise.all([questions(), questions({ request })]);
    for (const { status, message, named, proposed } of [bare, asked]) {
      expect(status).toBe("warn");
      expect(message).toContain("without an answer");
      expect(named).toEqual(proposed.map(({ id }) => id));
      expect([...message.matchAll(/ "choice" is (.+)\.$/gm)].map(([, values]) => values)).toEqual(
        proposed.map(({ options }) => options.map(({ id }: { id: string }) => id).join(" | ")),
      );
    }
    expect(bare.named).toEqual(["period.runningTimers", "settings.zero"]);
    expect(asked.named).toEqual([...bare.named, "records.handEdits"]);

    const decisions = Object.fromEntries(
      asked.proposed.map(({ id, options }) => [id, { choice: options[0]!.id, by: "answered" }]),
    );
    expect(await questions({ request, decisions })).toMatchObject({
      status: "pass",
      message: "No question of the spec is open.",
      proposed: [],
    });
  },
  readinessTimeoutMs,
);

it(
  "names a check that ended with an error of its own as a failed one, and keeps the others",
  async () => {
    const { directory } = await generated(project);
    const { ready, checks } = await checkAddonReadiness({
      directory,
      audit: false,
      invariants: false,
    });
    expect(ready).toBe(false);
    expect(checks.find(({ id }) => id === "planted")).toMatchObject({
      status: "fail",
      message: expect.stringContaining("The error: ENOTEMPTY: directory not empty, rmdir 'copy'"),
    });
    expect(checks.find(({ id }) => id === "spec")?.status).toBe("pass");
  },
  readinessTimeoutMs,
);
