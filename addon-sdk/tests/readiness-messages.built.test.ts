import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { describe, expect, it } from "vitest";
import { checkAddonReadiness } from "../../create-clockify-addon/src/index.mjs";
import { generated, handlerFile, ready, readinessTimeoutMs } from "./readiness-projects";

type At = (name: string) => string;
const uses = ["users.list"];
const base = {
  specVersion: 2,
  key: "reminders",
  name: "Reminders",
  runtime: "node",
  store: "sqlite",
  jobs: { remind: { concurrency: "one-per-workspace", every: "day", uses } },
  decisions: {
    "delivery.lostAnswer": {
      choice: "send-again",
      by: "answered",
      reason: "The receiver drops a repeat.",
    },
  },
} as const;
const sends = ["a reminder for each person"];
const chat = { chat: { address: { url: "https://chat.example.com/api" }, sends } };
/** What a job does with the result of a message that the service refused. */
const stop = 'if (result.status === "refused") throw new Error("The chat refused a reminder.");';
const goOn = 'if (result.status === "refused") refused++;';
/** A message for each person in each day. */
const remind = (service: string, to: string, then: string, more = "") => `let refused = 0;
  const day = new Date(ctx.now()).toISOString().slice(0, 10);
  for (const { id } of await ctx.clockify.users.list({})) {
    const result = await ctx.deliver("${service}", { id: \`\${id}-\${day}\`, to: ${to}, body: { id, day }${more} });
    ${then}
  }
  return { refused };`;
const job = (body: string) => handlerFile("Job", "jobs.remind", body);
const write = (files: Record<string, string>) => async (at: At) => {
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(at(name)), { recursive: true });
    await writeFile(at(name), text);
  }
};
const messagesOf = async (spec: object, files: Record<string, string>) =>
  (await ready(spec, write(files))).found("jobs.messages");

describe("the messages of a job, when the service refuses the first one", () => {
  it(
    "fails a job that stops there, with the name of the job and of the message",
    async () => {
      const found = await messagesOf(
        { ...base, outside: chat },
        { "src/handlers/jobs.remind.ts": job(remind("chat", '"messages"', stop)) },
      );
      expect(found?.message).toMatch(
        /^When chat refused the message "\w{24}-[\d-]{10}" of the job remind with HTTP 422, the job did not send (\d+) of the \1 other messages that it had for chat\./,
      );
      expect(found?.status).toBe("fail");
    },
    readinessTimeoutMs,
  );

  it.each([
    ["and warns that nobody can send one again", "", "warn"],
    ["and is content when a person can raise the attempt", ", attempt: 1", undefined],
  ])(
    "passes a job that goes on, %s",
    async (_what, more, again) => {
      const { found } = await ready(
        { ...base, outside: chat },
        write({ "src/handlers/jobs.remind.ts": job(remind("chat", '"messages"', goOn, more)) }),
      );
      expect(found("jobs.messages")).toMatchObject({
        status: "pass",
        message: "These jobs go on when a service refuses one of their messages: remind to chat.",
      });
      expect(found("messages.again")?.status).toBe(again);
    },
    readinessTimeoutMs,
  );

  it(
    "saves an address in the add-on's form first, so that a job with a typed address sends",
    async () => {
      const fields = `import { link } from "@apet97/clockify-addon-sdk/define";
export const fields = [link({ id: "url", name: "Webhook URL", value: "", required: true })];
`;
      const settings = `import { form } from "@apet97/clockify-addon-sdk/ui/blocks";
import { defineComponent } from "@apet97/clockify-addon-sdk/ui/component";
import type { ComponentHandler } from "../generated/handlers.js";
import { page } from "../generated/pages.js";
import { fields } from "../lib/fields.js";

const handler: ComponentHandler<"settings"> = (ctx) =>
  defineComponent({
    ...page("settings"),
    body: form({ id: "save", action: "/actions/save", fields, submit: "Save" }),
  })(ctx);
export default handler;
`;
      const save = handlerFile(
        "Action",
        "actions.save",
        `await ctx.storage.put("settings", "url", parseForm(fields, ctx.body).url);
  return { message: "Saved." };`,
        `import { parseForm } from "@apet97/clockify-addon-sdk/ui/blocks";
import { fields } from "../lib/fields.js";
`,
      );
      const found = await messagesOf(
        {
          ...base,
          outside: { hook: { address: { typedBy: "ADMINS" }, sends } },
          settings: { kind: "hosted" },
          actions: { save: { accessLevel: "ADMINS" } },
        },
        {
          "src/lib/fields.ts": fields,
          "src/handlers/settings.ts": settings,
          "src/handlers/actions.save.ts": save,
          "src/handlers/jobs.remind.ts":
            job(`const url = (await ctx.storage.get("settings", "url"))?.value;
  if (typeof url !== "string") return;
  ${remind("hook", "url", stop)}`),
        },
      );
      expect(found?.message).toMatch(/^When hook refused the message .* of the job remind with /);
      expect(found?.status).toBe("fail");
    },
    readinessTimeoutMs,
  );
});

it(
  "says that no run led to the messages of a job, until the project's own rules show them",
  async () => {
    const { directory, at } = await generated({
      ...base,
      outside: chat,
      actions: { ask: { calledBy: "A script of the team calls it.", accessLevel: "ADMINS" } },
    });
    await write({
      "src/handlers/actions.ask.ts": handlerFile(
        "Action",
        "actions.ask",
        `if ((ctx.body as { all?: boolean } | null)?.all) await ctx.storage.put("asked", "all", true);
  return { message: "Asked." };`,
      ),
      "src/handlers/jobs.remind.ts": job(`if (!(await ctx.storage.get("asked", "all"))) return;
  ${remind("chat", '"messages"', goOn)}`),
    })(at);
    const found = async () =>
      (await checkAddonReadiness({ directory, audit: false, planted: false })).checks.find(
        ({ id }) => id === "jobs.messages",
      );
    expect(await found()).toMatchObject({
      status: "warn",
      message: expect.stringContaining(": remind to chat. Let a step of tests/invariants.test.ts "),
    });
    await write({
      "tests/invariants.test.ts": `import assert from "node:assert/strict";
import { test } from "node:test";
import { checkInvariants, formatInvariantReport } from "@apet97/clockify-addon-sdk/testing";
import { addon } from "../src/generated/addon.js";

test("the reminders arrive", async () => {
  const report = await checkInvariants({
    addon,
    invariants: [{ name: "a planted rule", check: (world) => world.compared(1, "a day") }],
    steps: [
      {
        name: "an admin asks, and a day passes",
        async run(world) {
          await world.action("/actions/ask", { all: true });
          await world.advance(24 * 3_600_000);
          await world.runSchedules();
        },
      },
    ],
    runs: 1,
    length: 1,
  });
  assert.ok(report.ok, formatInvariantReport(report));
});
`,
    })(at);
    expect(await found()).toMatchObject({
      status: "pass",
      message: "These jobs go on when a service refuses one of their messages: remind to chat.",
    });
  },
  readinessTimeoutMs,
);
