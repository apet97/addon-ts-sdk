import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  checkAddonScopes,
  generateFromSpec,
  proposeAddon,
  startAddonRequest,
} from "../../create-clockify-addon/src/index.mjs";
import { secretForms, submissions } from "../../create-clockify-addon/src/secret-fields.mjs";
import { text, link, checkbox, number } from "../src/define";
import { form, secret } from "../src/ui/blocks";

const repository = resolve(import.meta.dirname, "../..");
const base = {
  specVersion: 2,
  key: "reporter",
  name: "Reporter",
  description: "Sends a report to a webhook URL.",
  runtime: "node",
  store: "sqlite",
};
const spec = (every: string | undefined, decisions?: object) => ({
  ...base,
  jobs: { send: { concurrency: "one-per-workspace", ...(every && { every }) } },
  ...(decisions && { decisions }),
});
const lostAnswer = (choice: string) => ({
  "delivery.lostAnswer": { choice, by: "answered", reason: "The receiver drops a repeat." },
});
const direct = `import type { JobHandler } from "../generated/handlers.js";

const handler: JobHandler<"jobs.send"> = async (ctx) =>
  ctx.deliver({ id: "1", url: "https://example.com/hook", body: {} });
export default handler;
`;
const helper = `import type { JobHandler } from "../generated/handlers.js";
import { report } from "../lib/report.js";

const handler: JobHandler<"jobs.send"> = ({ deliver: bring }) => report(bring);
export default handler;
`;

async function folder() {
  const directory = await mkdtemp(join(tmpdir(), "delivery-check-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

describe("messages to an address outside Clockify", { timeout: 120_000 }, () => {
  it("need a decision for a lost answer and a schedule, and the generated add-on carries the decision", async () => {
    const directory = await folder();
    await generateFromSpec({ directory, spec: spec("hour", lostAnswer("send-again")) });
    await symlink(join(repository, "node_modules"), join(directory, "node_modules"), "junction");
    const addon = await readFile(join(directory, "src/generated/addon.ts"), "utf8");
    expect(addon).toContain('delivery: { lostAnswer: "send-again" }');
    await mkdir(join(directory, "src/lib"));
    await writeFile(
      join(directory, "src/lib/report.ts"),
      `import type { Deliver } from "@apet97/clockify-addon-sdk/define";
export const report = (bring: Deliver) => bring({ id: "1", url: "https://example.com", body: {} });
`,
    );
    for (const source of [direct, helper]) {
      await writeFile(join(directory, "src/handlers/jobs.send.ts"), source);
      const findings = async (next: object) => {
        await writeFile(join(directory, "addon.spec.json"), JSON.stringify(next));
        return (await checkAddonScopes({ directory })).findings;
      };
      expect(await findings(spec("hour", lostAnswer("leave")))).toEqual([]);
      const undecided = await findings(spec("hour"));
      expect(undecided).toEqual([
        expect.objectContaining({
          code: "E_DELIVERY_UNDECIDED",
          at: expect.stringMatching(/^src\/handlers\/jobs\.send\.ts:\d$/),
        }),
      ]);
      expect(undecided[0]!.message).toContain("`send-again`");
      const unscheduled = await findings(spec(undefined, lostAnswer("leave")));
      expect(unscheduled.map(({ code }) => code)).toEqual(["E_DELIVERY_UNSCHEDULED"]);
      expect(unscheduled[0]!.message).toContain("Set every on the job");
    }
    // Another function with this name sends nothing outside.
    await writeFile(
      join(directory, "src/handlers/jobs.send.ts"),
      `const deliver = () => undefined;\nexport default () => deliver();\n`,
    );
    await writeFile(join(directory, "addon.spec.json"), JSON.stringify(spec(undefined)));
    expect((await checkAddonScopes({ directory })).findings).toEqual([]);
  });

  it("are a question of the proposal, which shows the choice and its reason", async () => {
    const directory = await folder();
    await startAddonRequest({
      directory,
      request: "Every Monday, post the hours of the week to Slack.",
    });
    await writeFile(
      join(directory, "workflow/invariants.ts"),
      `import { defineInvariants } from "@apet97/clockify-addon-sdk/testing";
export const invariants = defineInvariants({
  invariants: [{ name: "a report is posted once", check: () => undefined }],
  steps: [{ name: "the schedule runs", run: () => undefined }],
});
`,
    );
    const propose = async (decisions: object) => {
      await writeFile(join(directory, "addon.spec.json"), JSON.stringify(spec("day", decisions)));
      const { decisions: found } = await proposeAddon({ directory });
      return {
        open: found.filter(({ open }) => open).map(({ id }) => id),
        proposal: await readFile(join(directory, "workflow/PROPOSAL.md"), "utf8"),
      };
    };
    const asked = await propose({});
    expect(asked.open).toContain("delivery.lostAnswer");
    expect(asked.proposal).toContain("Does it send the message again?");
    const answered = await propose(lostAnswer("send-again"));
    expect(answered.open).not.toContain("delivery.lostAnswer");
    expect(answered.proposal).toContain(
      "**Answer: `send-again`, given by the requester.** The receiver",
    );
  });
});

describe("the readiness check of typed secrets", () => {
  it("fills a form of the kit as its page shows it, with the secret in each secret field", () => {
    const { value: html } = form({
      id: "save",
      action: "/actions/save",
      fields: [
        link({ id: "url", name: "URL", value: "" }),
        number({ id: "hour", name: "Hour", value: 9 }),
        checkbox({ id: "on", name: "On", value: true }),
        checkbox({ id: "off", name: "Off", value: false }),
        { ...text({ id: "note", name: "Note", value: 'a "b" & <c>' }), multiline: true },
        secret({ id: "signing", name: "Signing secret", set: true }),
      ],
      submit: "Save",
    });
    const [found, ...more] = secretForms(`<form id="plain"></form>${html}`);
    expect(more).toEqual([]);
    expect(found).toMatchObject({ action: "/actions/save", secrets: ["signing"] });
    const shown = { url: "", hour: "9", on: "true", note: 'a "b" & <c>', signing: "typed" };
    expect(submissions(found!, "typed")).toEqual([
      shown,
      { ...shown, url: "https://receiver.invalid/" },
      { ...shown, url: "https://receiver.invalid/", signing: "https://receiver.invalid/typed" },
    ]);
  });
});
