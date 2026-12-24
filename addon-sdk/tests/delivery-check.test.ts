import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  checkAddonScopes,
  generateFromSpec,
  proposeAddon,
  startAddonRequest,
  type AddonSpec,
} from "create-clockify-addon";

const repository = resolve(import.meta.dirname, "../..");
const base = {
  specVersion: 2,
  key: "reporter",
  name: "Reporter",
  description: "Sends a report to a webhook URL.",
  runtime: "node",
  store: "sqlite",
};
const outside = {
  hook: { address: { typedBy: "ADMINS" }, sends: ["the hours of each person"] },
  chat: { address: { url: "https://chat.example.com/api" }, sends: ["the hours of each person"] },
};
const spec = (every: string | undefined, decisions?: object) =>
  ({
    ...base,
    outside: { chat: outside.chat },
    jobs: { send: { concurrency: "one-per-workspace", ...(every && { every }) } },
    ...(decisions && { decisions }),
  }) as AddonSpec;
const lostAnswer = (choice: string, by = "answered") => ({
  "delivery.lostAnswer": { choice, by, reason: "The receiver drops a repeat." },
});
const direct = `import type { JobHandler } from "../generated/handlers.js";

const handler: JobHandler<"jobs.send"> = async (ctx) =>
  ctx.deliver("chat", { id: "1", to: "/messages", body: {} });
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

/** A generated project with these files, and what the check finds in it. */
async function checked(next: object, files: Readonly<Record<string, string>>) {
  const directory = await folder();
  await generateFromSpec({ directory, spec: next as AddonSpec });
  await symlink(join(repository, "node_modules"), join(directory, "node_modules"), "junction");
  for (const [name, source] of Object.entries(files)) {
    await mkdir(dirname(join(directory, name)), { recursive: true });
    await writeFile(join(directory, name), source);
  }
  const { findings, escapes, messages } = await checkAddonScopes({ directory });
  return { directory, codes: findings.map(({ code }) => code), findings, escapes, messages };
}
const handler = (type: string, id: string, body: string, imports = "") =>
  `import type { ${type}Handler } from "../generated/handlers.js";
${imports}
const handler: ${type}Handler<"${id}"> = async (ctx) => {
  ${body}
};
export default handler;
`;
const job = (name: string, body: string, imports?: string) =>
  handler("Job", `jobs.${name}`, body, imports);

describe("messages to a service outside Clockify", { timeout: 300_000 }, () => {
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
export const report = (bring: Deliver<"chat">) => bring("chat", { id: "1", to: "", body: {} });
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
      // An open entry says what the code does now. Nobody has decided it.
      expect(await findings(spec("hour", lostAnswer("leave", "open")))).toEqual([
        { ...undecided[0], open: true },
      ]);
      const unscheduled = await findings(spec(undefined, lostAnswer("leave")));
      expect(unscheduled.map(({ code }) => code)).toEqual(["E_DELIVERY_UNSCHEDULED"]);
      expect(unscheduled[0]!.message).toContain("Set every on the job");
    }
    // Another function with this name sends nothing outside.
    await writeFile(
      join(directory, "src/handlers/jobs.send.ts"),
      `const deliver = () => undefined;\nexport default () => deliver();\n`,
    );
    await writeFile(
      join(directory, "addon.spec.json"),
      JSON.stringify({ ...spec(undefined), outside: undefined }),
    );
    expect((await checkAddonScopes({ directory })).findings).toEqual([]);
  });

  it("go to a service that the spec declares, or the check says what to declare", async () => {
    /** The findings for an add-on with these services and with this call in its job. */
    const check = (services: object | undefined, call: string, lib?: string) =>
      checked(
        { ...spec("hour", lostAnswer("leave")), outside: services },
        {
          "src/handlers/jobs.send.ts": job(
            "send",
            call,
            lib && 'import { message } from "../lib/report.js";',
          ),
          ...(lib && { "src/lib/report.ts": lib }),
        },
      );

    // Without any declaration the types cannot know the service, so the check says what to add.
    const slack =
      'return ctx.deliver("slack", { id: "1", to: "https://hooks.slack.com/x", body: {} });';
    const { findings: undeclared } = await check(undefined, slack);
    expect(undeclared.map(({ code, at }) => [code, at])).toEqual([
      ["E_OUTSIDE_UNDECLARED", "src/handlers/jobs.send.ts:4"],
      ["E_OUTSIDE_ADDRESS", "src/handlers/jobs.send.ts:4"],
    ]);
    expect(undeclared[0]!.message).toContain('Add "slack" to `outside` in addon.spec.json');
    const { findings: computed } = await check(
      undefined,
      'return ctx.deliver(ctx.addonId, { id: "1", to: "", body: {} });',
    );
    expect(computed.map(({ code }) => code)).toEqual(["E_OUTSIDE_UNDECLARED"]);
    expect(computed[0]!.message).toContain("Write the ID of the service in the call");

    // With declarations another ID does not compile, and the check refuses it too.
    const other = await check(outside, slack);
    expect(other.findings.map(({ code, item }) => [code, item])).toEqual([
      ["E_OUTSIDE_UNDECLARED", "jobs.send"],
      ["E_OUTSIDE_ADDRESS", "jobs.send"],
      ["E_OUTSIDE_UNUSED", "outside.hook"],
      ["E_OUTSIDE_UNUSED", "outside.chat"],
    ]);
    const types = spawnSync(process.execPath, ["node_modules/typescript/bin/tsc", "--noEmit"], {
      cwd: other.directory,
      encoding: "utf8",
    });
    expect(types.stdout).toMatch(/jobs\.send\.ts\(4,\d+\): .*'"slack"' is not assignable/);

    // A person approved only that the add-on reads there.
    const { findings: unapproved } = await check(
      { chat: { address: outside.chat.address, reads: ["the names of the channels"] } },
      'return ctx.deliver("chat", { id: "1", to: "/messages", body: {} });',
    );
    expect(unapproved.map(({ code, at }) => [code, at])).toEqual([
      ["E_OUTSIDE_SENDS", "src/handlers/jobs.send.ts:4"],
    ]);
    expect(unapproved[0]!.message).toContain("Say in `outside.chat.sends` what it is");

    // A message made in a helper, for one of two services, with an address that the code writes or builds.
    const { findings: made } = await check(
      outside,
      `const { deliver: bring } = ctx;
  const sent = await bring(ctx.now() > 1 ? "hook" : "chat", message(ctx.now()));
  return [sent, await ctx["deliver"]("hook", message(ctx.now()))];`,
      `import type { DeliveryMessage } from "@apet97/clockify-addon-sdk/define";
const to = "https://hooks.example.com/a";
const base = (host: string) => ["https:/", host].join("/");
export const message = (now: number): DeliveryMessage =>
  now > 5
    ? { id: "1", to, body: {} }
    : now > 4
      ? { id: "1", to: String(now), readBack: \`https://hooks.example.com/\${now}\`, body: {} }
      : { id: "1", to: "https" + "://" + String(now), readBack: \`/\${base("x")}\`, body: {} };
`,
    );
    expect(made.map(({ code, at }) => [code, at])).toEqual([
      ["E_OUTSIDE_ADDRESS", "src/lib/report.ts:2"],
      ["E_OUTSIDE_ADDRESS", "src/lib/report.ts:8"],
      ["E_OUTSIDE_ADDRESS", "src/lib/report.ts:9"],
    ]);

    // The same for an address in the options of a helper.
    for (const [address, places] of [
      ["https://hooks.example.com/a", ["src/handlers/jobs.send.ts:4"]],
      ["/a", []],
    ] as const) {
      const { findings: optional } = await check(
        outside,
        `return message(ctx.deliver, { id: "1", url: "${address}" });`,
        `import type { Deliver } from "@apet97/clockify-addon-sdk/define";
export const message = (deliver: Deliver, { id, url }: { readonly id: string; readonly url: string }) =>
  deliver("hook", { id, to: url, body: {} });
`,
      );
      const written = optional.filter(({ code }) => code === "E_OUTSIDE_ADDRESS");
      expect(written.map(({ at }) => at)).toEqual(places);
    }
  });

  it("need readAnswer when they go to the Slack Web API, which answers 200 for a failure too", async () => {
    const sends = ["the hours of each person"];
    const services = {
      slack: { address: { url: "https://slack.com/api" }, sends },
      workspace: { address: { url: "https://acme.slack.com/api/chat.postMessage" }, sends },
      // An incoming webhook answers a failure with 4xx.
      webhook: { address: { url: "https://hooks.slack.com/services/T0/B0" }, sends },
      other: { address: { url: "https://slack.example.com/api" }, sends },
      // The check does not know an address that the operator sets or a person types.
      variable: { address: { variable: "SLACK_URL" }, sends },
    };
    const { findings } = await checked(
      { ...spec("hour", lostAnswer("leave")), outside: services },
      {
        "src/handlers/jobs.send.ts": job(
          "send",
          `const [message, sent] = [{ id: "1", to: "", body: {} }, [] as string[]];
  const readAnswer = () => "accepted" as const;
  sent.push((await ctx.deliver("slack", message)).status);
  sent.push((await ctx.deliver("workspace", { ...message, readBack: "/x" })).status);
  sent.push((await ctx.deliver("webhook", message)).status);
  sent.push((await ctx.deliver("other", message)).status);
  sent.push((await ctx.deliver("variable", message)).status);
  sent.push((await ctx.deliver("slack", { ...message, readAnswer })).status);
  sent.push((await ctx.deliver("slack", bot(message))).status);
  sent.push((await ctx.deliver("slack", helper(message))).status);
  sent.push((await ctx.deliver(ctx.now() > 1 ? "slack" : "other", message)).status);
  return sent;`,
          'import { bot, helper } from "../lib/slack.js";',
        ),
        // The type of the first helper does not say whether the message has the function, so only the second one counts.
        "src/lib/slack.ts": `import type { DeliveryMessage } from "@apet97/clockify-addon-sdk/define";
export const bot = (message: DeliveryMessage): DeliveryMessage => message;
export const helper = <M>(message: M) => ({ ...message, headers: { authorization: "Bearer x" } });
`,
      },
    );
    expect(findings.map(({ code, at }) => [code, at])).toEqual(
      [6, 7, 13, 14].map((line) => ["E_ANSWER_UNREAD", `src/handlers/jobs.send.ts:${line}`]),
    );
    expect(findings[0]!.message).toContain("Give the message readAnswer");
  });

  it("need a scheduled job that sends them or starts the job that does", async () => {
    const send = `return (await ctx.deliver("chat", { id: "1", to: "/messages", body: {} })).status;`;
    const jobs = (body: string) =>
      checked(
        {
          ...spec(undefined, lostAnswer("leave")),
          jobs: {
            send: { concurrency: "one-per-workspace" },
            middle: { concurrency: "one-per-workspace" },
            cleanup: { concurrency: "one-per-workspace", every: "day" },
          },
        },
        {
          "src/handlers/jobs.send.ts": job("send", send),
          "src/handlers/jobs.middle.ts": job(
            "middle",
            `return (await ctx.jobs.start("send")).status;`,
          ),
          "src/handlers/jobs.cleanup.ts": job("cleanup", body),
        },
      );
    const [unrelated, direct, through, computed] = await Promise.all([
      jobs("await ctx.fence();"),
      jobs(`await ctx.jobs.start("send");`),
      jobs(`await ctx.jobs.start("middle");`),
      jobs(`const name: string = "se" + "nd"; await ctx.jobs.start(name);`),
    ]);
    expect(unrelated.codes).toEqual(["E_DELIVERY_UNSCHEDULED"]);
    expect(unrelated.findings[0]?.at).toMatch(/^src\/handlers\/jobs\.send\.ts:\d$/);
    expect([direct.codes, through.codes, computed.codes]).toEqual([[], [], []]);
  });

  it("go out on time when the hourly job of a projection starts their job", async () => {
    const send = `return (await ctx.deliver("chat", { id: "1", to: "/messages", body: {} })).status;`;
    const started = (hook: "Changed" | "Reconciled") => {
      const name = hook.toLowerCase();
      const id = `projections.entries.${name}`;
      return checked(
        {
          ...spec(undefined, lostAnswer("leave")),
          projections: { entries: { source: "timeEntries", running: true, [name]: {} } },
        },
        {
          "src/handlers/jobs.send.ts": job("send", send),
          [`src/handlers/${id}.ts`]: handler(
            `Projection${hook}`,
            id,
            `const { status } = await ctx.jobs.start("send");
  if (status === "refused") return;`,
          ),
        },
      );
    };
    const [changed, reconciled] = await Promise.all([started("Changed"), started("Reconciled")]);
    expect(reconciled.codes).toEqual([]);
    // It runs when an entry changes, so a message that has to wait would stay until the next change.
    expect(changed.codes).toEqual(["E_DELIVERY_UNSCHEDULED"]);
  });

  it("have the same ID in each call, and code that reads the answer", async () => {
    const send = 'ctx.deliver("chat", { id: "1", to: "", body: {} })';
    const to = (id: string) => `return ctx.deliver("chat", { id: ${id}, to: "", body: {} });`;
    const list = 'const items = ["1", "2"];';
    const each = '(id) => ctx.deliver("chat", { id, to: "", body: {} })';
    /** The code of a job, with what the check must find in it, or null. */
    const cases: Record<string, [code: string, found: string | null]> = {
      waits: [`await ${send};`, "E_RESULT_UNREAD"],
      forgets: [`void ${send};`, "E_RESULT_UNREAD"],
      catches: [`await ${send}.catch(() => undefined);`, "E_RESULT_UNREAD"],
      inBlock: [
        `${list}
  for (const id of items) if (id) await ctx.deliver("chat", { id, to: "", body: {} });`,
        "E_RESULT_UNREAD",
      ],
      together: [`${list}\n  await Promise.all(items.map(${each}));`, "E_RESULT_UNREAD"],
      inList: [`await Promise.allSettled([${send}]);`, "E_RESULT_UNREAD"],
      overRecords: [`${list}\n  await forEachRecord(items, ${each});`, "E_RESULT_UNREAD"],
      maybe: [`if (ctx.now()) await (ctx.now() > 1 ? ${send} : undefined);`, "E_RESULT_UNREAD"],
      byHelper: ["await handOn(ctx.deliver);", "E_RESULT_UNREAD"],
      returns: [`return ${send};`, null],
      assigns: [
        `let last;
  last = await ${send};
  return last;`,
        null,
      ],
      adds: [`const all = [];\n  all.push(await ${send});\n  return all;`, null],
      reads: [`if ((await ${send}).status === "refused") throw new Error("refused");`, null],
      returnsAll: [`${list}\n  return Promise.all(items.map(${each}));`, null],
      readsInHelper: ["await noted(ctx.deliver);", null],
      atNow: [to("`report-${ctx.now()}`"), "E_MESSAGE_ID"],
      atInstant: [to('"report-" + new Date(ctx.now()).toISOString()'), "E_MESSAGE_ID"],
      atClock: [to("String(ctx.now())"), "E_MESSAGE_ID"],
      atRandom: [to("crypto.randomUUID()"), "E_MESSAGE_ID"],
      atPart: [to('"report-" + crypto.randomUUID().slice(0, 8)'), "E_MESSAGE_ID"],
      named: [`const id = \`report-\${ctx.now()}\`;\n  ${to("id")}`, "E_MESSAGE_ID"],
      short: [
        `const id = crypto.randomUUID();
  return ctx.deliver("chat", { id, to: "", headers: { "x-id": id }, body: {} });`,
        "E_MESSAGE_ID",
      ],
      inMessage: ['return ctx.deliver("chat", timed(ctx.now()));', "E_MESSAGE_ID"],
      daily: [to("`report-${new Date(ctx.now()).toISOString().slice(0, 10)}`"), null],
      weekly: [to('"week-" + Math.floor(ctx.now() / 604_800_000)'), null],
      byDay: [to("dayOf(ctx.now())"), null],
      stored: [
        `const id = crypto.randomUUID();
  await ctx.storage.put("messages", id, {});
  return ctx.deliver("chat", { id, to: "", body: {} });`,
        null,
      ],
      storedLate: [
        `const id = crypto.randomUUID();
  const result = await ctx.deliver("chat", { id, to: "", body: {} });
  await ctx.storage.put("messages", id, result);`,
        "E_MESSAGE_ID",
      ],
      timedLate: [
        `const at = ctx.now();
  const result = await ctx.deliver("chat", { id: \`report-\${at}\`, to: "", body: {} });
  if (result.status === "delivered") await ctx.storage.put("sent", "last", { at });`,
        "E_MESSAGE_ID",
      ],
      storedByName: [
        `const id = crypto.randomUUID();
  const send = () => ctx.deliver("chat", { id, to: "", body: {} });
  await ctx.storage.put("messages", id, {});
  return send();`,
        null,
      ],
      // A name for the time or the random part of the ID hides neither.
      chainNoPut: [
        `const at = ctx.now();\n  const id = \`report-\${at}\`;\n  ${to("id")}`,
        "E_MESSAGE_ID",
      ],
      chainDate: [
        `const now = new Date(ctx.now());
  const id = \`report-\${now.toISOString()}\`;
  const result = await ctx.deliver("chat", { id, to: "", body: {} });
  await ctx.storage.put("messages", id, result);`,
        "E_MESSAGE_ID",
      ],
      chainRandom: [
        `const part = crypto.randomUUID();
  const id = \`report-\${part}\`;
  const result = await ctx.deliver("chat", { id, to: "", body: {} });
  await ctx.storage.put("sent", part, result);`,
        "E_MESSAGE_ID",
      ],
      chainBefore: [
        `const at = ctx.now();
  const id = \`report-\${at}\`;
  await ctx.storage.put("messages", "open", { at });
  const result = await ctx.deliver("chat", { id, to: "", body: {} });
  await ctx.storage.put("messages", id, result);`,
        null,
      ],
      chainStoring: [
        `const claim = async (id: string) => {
    await ctx.storage.put("messages", id, {});
    return id;
  };
  const part = crypto.randomUUID();
  const id = await claim(part);
  ${to("id")}`,
        null,
      ],
      inArrow: [
        `const id = crypto.randomUUID();
  const send = async () => ctx.deliver("chat", { id, to: "", body: {} });
  const result = await send();
  await ctx.storage.put("messages", id, result);`,
        "E_MESSAGE_ID",
      ],
      // A function stands behind the send and runs before it.
      hoisted: [
        `const id = crypto.randomUUID();
  await save("open");
  const result = await ctx.deliver("chat", { id, to: "", body: {} });
  await save(result.status);
  async function save(status: string) {
    await ctx.storage.put("messages", id, { status });
  }`,
        null,
      ],
      hoistedLate: [
        `const id = crypto.randomUUID();
  const result = await ctx.deliver("chat", { id, to: "", body: {} });
  await save(result.status);
  async function save(status: string) {
    await ctx.storage.put("messages", id, { status });
  }`,
        "E_MESSAGE_ID",
      ],
      arrowLate: [
        `const id = crypto.randomUUID();
  const save = (status: string) => ctx.storage.put("messages", id, { status });
  const result = await ctx.deliver("chat", { id, to: "", body: {} });
  await save(result.status);`,
        "E_MESSAGE_ID",
      ],
      secondRound: [
        `const id = crypto.randomUUID();
  for (const stored of [false, true]) {
    if (stored) {
      const result = await ctx.deliver("chat", { id, to: "", body: {} });
      return result;
    }
    await ctx.storage.put("messages", id, {});
  }`,
        null,
      ],
      eachRound: [
        `const id = crypto.randomUUID();
  for (const to of ["a", "b"]) {
    const result = await ctx.deliver("chat", { id, to, body: {} });
    await ctx.storage.put("messages", id, result);
  }`,
        "E_MESSAGE_ID",
      ],
      inCondition: [
        `const id = crypto.randomUUID();
  for (const to of ["a", "b"]) {
    if ((await ctx.deliver("chat", { id, to, body: {} })).status === "delivered")
      await ctx.storage.put("messages", id, {});
  }`,
        "E_MESSAGE_ID",
      ],
      inEach: [
        `const id = crypto.randomUUID();
  const results = await Promise.all(["a", "b"].map((to) => ctx.deliver("chat", { id, to, body: {} })));
  await ctx.storage.put("messages", id, { sent: results.length });`,
        "E_MESSAGE_ID",
      ],
      // The code keeps a function that sends, stores the ID, and calls the function then.
      inObject: [
        `const id = crypto.randomUUID();
  const chat = { send: () => ctx.deliver("chat", { id, to: "", body: {} }) };
  await ctx.storage.put("messages", id, {});
  return chat.send();`,
        null,
      ],
      inShortObject: [
        `const id = crypto.randomUUID();
  const send = () => ctx.deliver("chat", { id, to: "", body: {} });
  const chat = { send };
  await ctx.storage.put("messages", id, {});
  return chat.send();`,
        null,
      ],
      inQueue: [
        `const id = crypto.randomUUID();
  const queue: (() => Promise<unknown>)[] = [];
  queue.push(() => ctx.deliver("chat", { id, to: "", body: {} }));
  await ctx.storage.put("messages", id, {});
  return Promise.all(queue.map((send) => send()));`,
        null,
      ],
    };
    const { findings } = await checked(
      {
        ...spec("hour", lostAnswer("leave")),
        jobs: Object.fromEntries(Object.keys(cases).map((name) => [name, { every: "hour" }])),
      },
      {
        "src/lib/report.ts": `import type { Deliver, DeliveryMessage } from "@apet97/clockify-addon-sdk/define";
type Send = Deliver<"chat">;
export const handOn = (send: Send) => send("chat", { id: "1", to: "", body: {} });
export async function noted(send: Send) {
  const result = await send("chat", { id: "1", to: "", body: {} });
  if (result.status === "refused") throw new Error(result.reason);
  return result;
}
export const timed = (now: number): DeliveryMessage => ({ id: \`report-\${now * Math.random()}\`, to: "", body: {} });
export const dayOf = (now: number) => new Date(now).toISOString().slice(0, 10);
`,
        ...Object.fromEntries(
          Object.entries(cases).map(([name, [code]]) => [
            `src/handlers/jobs.${name}.ts`,
            job(
              name,
              code,
              `import { forEachRecord } from "@apet97/clockify-addon-sdk/define";
import { dayOf, handOn, noted, timed } from "../lib/report.js";`,
            ),
          ]),
        ),
      },
    );
    const found = Object.fromEntries(
      Object.keys(cases).map((name) => [
        name,
        findings.filter(({ item }) => item === `jobs.${name}`).map(({ code }) => code),
      ]),
    );
    expect(found).toEqual(
      Object.fromEntries(
        Object.entries(cases).map(([name, [, code]]) => [name, code ? [code] : []]),
      ),
    );
    for (const { message } of findings) expect(message).toMatch(/ at src\/.*\.ts:\d+/);
  });

  it("can go out again when a person says so, as far as the code shows an attempt", async () => {
    const message = 'id: "1", to: "", body: {}';
    const helper = 'import { typed, plain } from "../lib/message.js";';
    const jobs = {
      never: [`const { status } = await ctx.deliver("chat", { ${message} });\n  return status;`],
      saved: [`return (await ctx.deliver("chat", { ${message}, attempt: 2 })).status;`],
      second: [
        `await ctx.storage.put("sent", "1", (await ctx.deliver("chat", { ${message} })).status);\n  return (await ctx.deliver("chat", { ...plain, attempt: 2 })).status;`,
        helper,
      ],
      typed: ['return (await ctx.deliver("chat", typed)).status;', helper],
      plain: ['return (await ctx.deliver("chat", plain)).status;', helper],
    } as const;
    const { messages, codes } = await checked(
      {
        ...spec("hour", lostAnswer("leave")),
        jobs: Object.fromEntries(
          Object.keys(jobs).map((name) => [
            name,
            { concurrency: "one-per-workspace", every: "hour" },
          ]),
        ),
      },
      {
        ...Object.fromEntries(
          Object.entries(jobs).map(([name, [body, imports]]) => [
            `src/handlers/jobs.${name}.ts`,
            job(name, body, imports),
          ]),
        ),
        "src/lib/message.ts": `import type { DeliveryMessage } from "@apet97/clockify-addon-sdk/define";
export const plain = { ${message} };
export const typed: DeliveryMessage = plain;
`,
      },
    );
    expect(codes).toEqual([]);
    expect(Object.fromEntries(messages.map(({ job, again }) => [job, again]))).toEqual({
      never: false,
      saved: true,
      second: true,
      // The type has the field, so the check does not say that nobody can.
      typed: true,
      plain: false,
    });
  });

  it("are found when the code names ctx.deliver by a string", async () => {
    const byName = await checked(spec("hour"), {
      "src/handlers/jobs.send.ts": job(
        "send",
        `return (await ctx["deliver"]("chat", { id: "1", to: "/messages", body: {} })).status;`,
      ),
    });
    expect(byName.codes).toEqual(["E_DELIVERY_UNDECIDED"]);
  });

  it("must not go out around the declared services: one finding for each call, which no comment accepts", async () => {
    const url = `"https://hooks.example.com/x"`;
    const calls = [
      `await fetch(${url}, { method: "POST", body: "{}" });`,
      `await globalThis.fetch(${url}, { method: "PUT" });`,
      `const post = boundedFetch({ deadlineMs: 1_000 });\n  await post(${url}, { method: "POST" });`,
      `const init: RequestInit = { method: "POST" };\n  await fetch(${url}, init);`,
      `const more: RequestInit = {};\n  await fetch(${url}, { method: "GET", ...more });`,
      `await fetch(new Request(${url}, { method: "POST" }));`,
      `await fetch(${url});`,
    ];
    const names = calls.map((_, index) => `call${index}`);
    const reason = "// raw-send: the service answers a search\n  ";
    const { findings, escapes } = await checked(
      { ...base, jobs: Object.fromEntries(names.map((name) => [name, { every: "day" }])) },
      Object.fromEntries(
        calls.map((call, index) => [
          `src/handlers/jobs.${names[index]}.ts`,
          job(
            names[index]!,
            call.replace(/(?=await |const post)/, reason),
            call.includes("boundedFetch")
              ? 'import { boundedFetch } from "@apet97/clockify115-sdk/bounded-fetch";'
              : "",
          ),
        ]),
      ),
    );
    expect(findings.map(({ code, item }) => [code, item])).toEqual(
      names.map((name) => ["E_OUTSIDE_UNDECLARED", `jobs.${name}`]),
    );
    expect(escapes).toEqual([]);
  });

  it("go with ctx.deliver where nobody waits for an answer, unless a comment gives the reason", async () => {
    const post = `await ctx.outside.chat.fetch("/search", { method: "POST", body: "{}" });`;
    const reason = "the service answers a search";
    /** What the check says about each call in a job. */
    const calls = {
      post: [post, ["E_RAW_SEND"]],
      noBody: [`await ctx.outside.chat.fetch("/x", { method: "DELETE" });`, ["E_RAW_SEND"]],
      variable: [
        `const init: RequestInit = { method: "POST" };\n  await ctx.outside.chat.fetch("/x", init);`,
        ["E_RAW_SEND"],
      ],
      spread: [
        `const more: RequestInit = {};\n  await ctx.outside.chat.fetch("/x", { method: "GET", ...more });`,
        ["E_RAW_SEND"],
      ],
      // The method after the spread wins.
      spreadBefore: [
        `const more: RequestInit = {};\n  await ctx.outside.chat.fetch("/x", { ...more, method: "GET" });`,
        [],
      ],
      spreadPost: [
        `const more: RequestInit = {};\n  await ctx.outside.chat.fetch("/x", { ...more, method: "POST" });`,
        ["E_RAW_SEND"],
      ],
      renamed: [
        `const send = ctx.outside.chat.fetch;\n  await send("/x", { method: "POST" });`,
        ["E_RAW_SEND"],
      ],
      bound: [
        `const { chat: { fetch: send } } = ctx.outside;\n  await send("/x", { method: "POST" });`,
        ["E_RAW_SEND"],
      ],
      empty: [`// raw-send:\n  ${post}`, ["E_RAW_SEND"]],
      accepted: [`// raw-send: ${reason}\n  ${post}`, []],
      // One finding for one call: the spec must first say what the add-on sends there.
      silent: [
        `await ctx.outside.people.fetch("/x", { method: "POST", body: "{}" });`,
        ["E_OUTSIDE_SENDS"],
      ],
      read: [`await ctx.outside.chat.fetch("/x");`, []],
      get: [`await ctx.outside.chat.fetch("/x", { method: "GET", headers: {} });`, []],
      head: [`const method = "HEAD";\n  await ctx.outside.chat.fetch("/x", { method });`, []],
      headers: [`const init = { headers: {} };\n  await ctx.outside.chat.fetch("/x", init);`, []],
    } as const satisfies Record<string, readonly [string, readonly string[]]>;
    /** Other handlers with the same call. A person waits for the answer of the last four. */
    const others = {
      "webhooks.projects": ["Webhook", ["E_RAW_SEND"]],
      "lifecycle.installed": ["Lifecycle", ["E_RAW_SEND"]],
      "components.panel.actions.translate": ["Action", []],
      "views.found": ["View", []],
      settings: ["Component", []],
      "links.answer": ["Link", []],
    } as const satisfies Record<string, readonly [string, readonly string[]]>;
    const { directory, findings, escapes } = await checked(
      {
        ...base,
        outside: {
          chat: outside.chat,
          people: {
            address: { url: "https://people.example.com" },
            reads: ["the holidays"],
            answers: { "": [] },
          },
        },
        jobs: Object.fromEntries(Object.keys(calls).map((name) => [name, {}])),
        webhooks: { projects: { events: "NEW_PROJECT" } },
        lifecycle: { installed: {} },
        components: { panel: { type: "sidebar", actions: { translate: {} } } },
        views: { found: {} },
        settings: { kind: "hosted" },
        links: { answer: {} },
      },
      Object.fromEntries([
        ...Object.entries(calls).map(([name, [body]]) => [
          `src/handlers/jobs.${name}.ts`,
          job(name, body),
        ]),
        ...Object.entries(others).map(([id, [type]]) => [
          `src/handlers/${id}.ts`,
          handler(type, id, `${post}\n  return undefined as never;`),
        ]),
      ]),
    );
    const types = spawnSync(process.execPath, ["node_modules/typescript/bin/tsc", "--noEmit"], {
      cwd: directory,
      encoding: "utf8",
    });
    expect(types.stdout).toBe("");
    const expected = {
      ...Object.fromEntries(
        Object.entries(calls).map(([name, [, codes]]) => [`jobs.${name}`, codes]),
      ),
      ...Object.fromEntries(Object.entries(others).map(([id, [, codes]]) => [id, codes])),
    };
    expect(
      Object.fromEntries(
        Object.keys(expected).map((id) => [
          id,
          findings.filter(({ item }) => item === id).map(({ code }) => code),
        ]),
      ),
    ).toEqual(expected);
    const said = (name: string) => findings.find(({ item }) => item === `jobs.${name}`)?.message;
    expect(said("post")).toContain(`Send it with ctx.deliver("<id>", …) from a job.`);
    expect(said("post")).not.toContain("gives no reason");
    // Authors gave a reason and stored the send after a good answer only, so nothing took back one with a lost answer.
    expect(said("post")).toContain(
      "If the add-on must take it back later, store a record before the call",
    );
    expect(said("empty")).toContain("The raw-send comment above the call gives no reason.");
    expect(escapes).toEqual([
      expect.objectContaining({
        code: "E_RAW_SEND",
        item: "jobs.accepted",
        at: "src/handlers/jobs.accepted.ts:5",
        reason,
      }),
    ]);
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
  invariants: [{ name: "a report is posted once", check: (world) => world.compared(1, "a report") }],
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
