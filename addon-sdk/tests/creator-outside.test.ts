import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  approveAddon,
  buildPreview,
  checkAddonReadiness,
  checkAddonScopes,
  generateApprovedAddon,
  generateFromSpec,
  proposeAddon,
  startAddonRequest,
  type AddonSpec,
} from "create-clockify-addon";
import { noWorker } from "./node-needs";

// Each test type-checks or runs a generated project, which a loaded machine slows several times over.
const timeoutMs = 300_000;
const slot = "components.panel.actions.share";
const outside = {
  mail: {
    address: { variable: "MAIL_API_URL" },
    sends: ["the name of each person", "their hours"],
    variables: {
      MAIL_API_KEY: { type: "secret", description: "The API key of the mail service." },
      MAIL_FROM: { type: "email", description: "The sender of each mail." },
    },
  },
  hook: { address: { typedBy: "ADMINS" }, sends: ["their hours"] },
} as const;
const base = {
  specVersion: 2,
  key: "share-hours",
  name: "Share hours",
  description: "Shares hours.",
  runtime: "node",
  store: "sqlite",
  // A page of its own, because the check refuses an action that nothing calls.
  components: { panel: { type: "sidebar", actions: { share: {} } } },
} as const;
const handler = (body: string, imports = "") => `${imports}
import type { ActionHandler } from "../generated/handlers.js";
const handler: ActionHandler<"${slot}"> = async (ctx) => {
${body}
  return { ok: true };
};
export default handler;
`;
const both = handler(`  const { mail } = ctx.outside;
  await mail.fetch("/messages", { method: "POST", headers: { authorization: mail.variables.MAIL_API_KEY }, body: mail.variables.MAIL_FROM });
  const hook = await ctx.storage.get<string>("settings", "hook");
  if (hook) await ctx.outside.hook.fetch(hook.value);`);

async function folder() {
  const directory = await mkdtemp(join(tmpdir(), "creator-outside-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  return directory;
}
const link = (directory: string) =>
  symlink(
    resolve(import.meta.dirname, "../../node_modules"),
    join(directory, "node_modules"),
    "junction",
  );
async function project(source: string, fields: object = {}, lib?: string) {
  const directory = await folder();
  await generateFromSpec({ directory, spec: { ...base, ...fields } as AddonSpec });
  await link(directory);
  await writeFile(join(directory, `src/handlers/${slot}.ts`), source);
  if (lib) {
    await mkdir(join(directory, "src/lib"));
    await writeFile(join(directory, "src/lib/send.ts"), lib);
  }
  return directory;
}
const codes = async (directory: string) =>
  (await checkAddonScopes({ directory })).findings.map(({ code, at }) => [code, at]);
const run = (directory: string, ...args: string[]) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, args, {
    cwd: directory,
    encoding: "utf8",
  });
  return { status, output: stdout + stderr };
};

describe("a call outside Clockify that the spec does not declare", () => {
  it(
    "fails the check with the advice, however the code reaches the network",
    async () => {
      const directory = await project(
        handler(
          `  await fetch("https://hooks.slack.com/services/x");
  await globalThis.fetch("https://hooks.slack.com/services/x");
  get("https://example.com");
  await send("https://example.com");
  const key = process.env.MAIL_API_KEY;
  const ip = isIP(String(key));
  if (ip) await import("node:net");`,
          'import { get } from "node:https";\nimport { isIP } from "node:net";\nimport { send } from "../lib/send.js";',
        ),
        {},
        'import { boundedFetch } from "@apet97/clockify115-sdk/bounded-fetch";\nexport const send = boundedFetch({ deadlineMs: 1000 });\nexport type Send = typeof fetch;\n',
      );
      const { findings } = await checkAddonScopes({ directory });
      const file = `src/handlers/${slot}.ts`;
      expect(findings.map(({ code, at }) => `${code} ${at}`).sort()).toEqual(
        [
          `E_OUTSIDE_UNDECLARED ${file}:6`,
          `E_OUTSIDE_UNDECLARED ${file}:7`,
          `E_OUTSIDE_UNDECLARED ${file}:8`,
          `E_OUTSIDE_UNDECLARED ${file}:12`,
          "E_OUTSIDE_UNDECLARED src/lib/send.ts:2",
          `E_VARIABLE_UNDECLARED ${file}:10`,
        ].sort(),
      );
      const call = findings.find(({ code }) => code === "E_OUTSIDE_UNDECLARED");
      expect(call?.message).toContain("`outside` in addon.spec.json");
      expect(call?.message).toContain("ctx.outside.<id>.fetch");
      expect(findings.find(({ code }) => code === "E_VARIABLE_UNDECLARED")?.message).toContain(
        "MAIL_API_KEY",
      );
    },
    timeoutMs,
  );

  it(
    "says where data belongs when the file that reads an undeclared variable also writes files",
    async () => {
      const directory = await project(
        handler(
          `  await send("https://example.com");\n  save("a");\n  if (process.env.MAIL_KEY) return;`,
          'import { save, send } from "../lib/send.js";',
        ),
        {},
        `import { writeFileSync } from "node:fs";
export const save = (text: string) => writeFileSync(\`\${process.env.STATE_FOLDER}/state.json\`, text);
export const send = (to: string) => Promise.resolve(to + String(process.env.BOARD_API_KEY));
`,
      );
      const { findings } = await checkAddonScopes({ directory });
      const called = await project(
        handler('  await fetch("https://example.com/" + String(process.env.MAIL_KEY));'),
      );
      const about = (name: string) =>
        findings.find(
          ({ code, message }) => code === "E_VARIABLE_UNDECLARED" && message.includes(name),
        )!.message;
      expect(about("STATE_FOLDER")).toContain("ctx.storage.put");
      expect(about("STATE_FOLDER")).toContain("ctx.db");
      expect(about("STATE_FOLDER")).toContain("`variables`");
      expect(about("MAIL_KEY")).not.toContain("ctx.storage");
      // Authors kept their own read, because a declared variable without a value stops the start.
      for (const code of ["E_VARIABLE_UNDECLARED", "E_OUTSIDE_UNDECLARED"])
        for (const { message } of (await checkAddonScopes({ directory: called })).findings.filter(
          (finding) => finding.code === code && !finding.message.includes("node:fs"),
        ))
          expect(message).toContain("put an example value in .env");
      // The key of a service in the same file.
      expect(about("BOARD_API_KEY")).not.toContain("ctx.storage");
      expect(about("BOARD_API_KEY")).toContain("`outside.<id>.variables`");
    },
    timeoutMs,
  );

  it(
    "accepts the declared services, and refuses an address in the code and a service that nothing uses",
    async () => {
      expect(await codes(await project(both, { outside }))).toEqual([]);
      const written = await project(
        handler(`  const at = "https://hooks.example.com/a";
  await ctx.outside.hook.fetch(at);`),
        { outside },
      );
      const { findings } = await checkAddonScopes({ directory: written });
      expect(findings.map(({ code, item }) => [code, item])).toEqual([
        ["E_OUTSIDE_ADDRESS", slot],
        ["E_OUTSIDE_UNUSED", "outside.mail"],
      ]);
      expect(findings[0]?.message).toContain("a person types the address");
      expect(findings[1]?.message).toContain("no handler uses it");
      const hidden = await project(
        handler(`  const own = (ctx as unknown as { outside: { mail: any } }).outside.mail;
  await own.fetch("/x");
  await ctx.outside.hook.fetch(String(await ctx.storage.get("hook")));`),
        { outside },
      );
      const unseen = (await checkAddonScopes({ directory: hidden })).findings;
      expect(unseen.map(({ code, item }) => [code, item])).toEqual([
        ["E_OUTSIDE_UNUSED", "outside.mail"],
      ]);
      expect(unseen[0]?.message).toContain("names mail");
      expect(unseen[0]?.message).toContain("the type of the handler's ctx");
      expect(unseen[0]?.message).not.toContain("no handler uses it");
      const fixed = await project(
        handler('  await ctx.outside.mail.fetch("https://mail.example.com/x");'),
        { outside: { mail: outside.mail } },
      );
      expect((await checkAddonScopes({ directory: fixed })).findings).toEqual([
        expect.objectContaining({
          code: "E_OUTSIDE_ADDRESS",
          message: expect.stringContaining("Pass only the path that continues it."),
        }),
      ]);
    },
    timeoutMs,
  );
});

const forms = {
  // Calls that go around ctx.outside.
  globalFetch: ['await global.fetch("https://a.example.com");', ["E_OUTSIDE_UNDECLARED"]],
  aliasedGlobal: ["const g = globalThis;\n  await g.fetch(to);", ["E_OUTSIDE_UNDECLARED"]],
  boundGlobal: ["const { fetch } = globalThis;\n  await fetch(to);", ["E_OUTSIDE_UNDECLARED"]],
  renamedGlobal: ["const { fetch: go } = globalThis;\n  await go(to);", ["E_OUTSIDE_UNDECLARED"]],
  indexedGlobal: ['await globalThis["fetch"](to);', ["E_OUTSIDE_UNDECLARED"]],
  socket: ["new WebSocket(to);", ["E_OUTSIDE_UNDECLARED"]],
  events: ["new EventSource(to);", ["E_OUTSIDE_UNDECLARED"]],
  request: ["new XMLHttpRequest().open('GET', to);", ["E_OUTSIDE_UNDECLARED"]],
  namespaceClient: ["await bf.boundedFetch({})(to);", ["E_OUTSIDE_UNDECLARED"]],
  boundClient: ["const { boundedFetch: go } = bf;\n  await go({})(to);", ["E_OUTSIDE_UNDECLARED"]],
  reexport: ["request(to);", ["E_OUTSIDE_UNDECLARED"]],
  namespaceModule: ["https.get(to);", ["E_OUTSIDE_UNDECLARED"]],
  boundModule: ["const { get } = https;\n  get(to);", ["E_OUTSIDE_UNDECLARED"]],
  program: ['execFileSync("curl", [to]);', ["E_OUTSIDE_UNDECLARED"]],
  namespaceProgram: ['programs.spawn("curl", [to]);', ["E_OUTSIDE_UNDECLARED"]],
  lateProgram: [
    'const { exec } = await import("node:child_process");\n  exec("curl " + to);',
    ["E_OUTSIDE_UNDECLARED"],
  ],
  requiredProgram: [
    'const { createRequire } = await import("node:module");\n  createRequire(import.meta.url)("node:child_process").execFileSync("curl", [to]);',
    ["E_OUTSIDE_UNDECLARED"],
  ],
  builtinProgram: [
    'process.getBuiltinModule("node:child_process").execFileSync("curl", [to]);',
    ["E_OUTSIDE_UNDECLARED"],
  ],
  builtinModule: ['process.getBuiltinModule("node:https").get(to);', ["E_OUTSIDE_UNDECLARED"]],
  silentProgram: ['// raw-program:\n  execFileSync("pdftotext", [to]);', ["E_OUTSIDE_UNDECLARED"]],
  acceptedProgram: [
    '// raw-program: it reads a local file and sends nothing\n  execFileSync("pdftotext", [to]);',
    [],
  ],
  offline: ["if (http.STATUS_CODES[404]) return { ok: false };", []],
  // Reads of the environment.
  boundProcess: [
    "const { env } = process;\n  const { MAIL_KEY } = env;\n  if (MAIL_KEY) return { ok: false };",
    ["E_VARIABLE_UNDECLARED MAIL_KEY"],
  ],
  nestedProcess: [
    "const { env: { MAIL_KEY } } = process;\n  if (MAIL_KEY) return { ok: false };",
    ["E_VARIABLE_UNDECLARED MAIL_KEY"],
  ],
  usedProcess: [
    "const { env } = process;\n  if (env.MAIL_KEY) return { ok: false };",
    ["E_VARIABLE_UNDECLARED MAIL_KEY"],
  ],
  globalProcess: [
    "if (globalThis.process.env.MAIL_KEY) return { ok: false };",
    ["E_VARIABLE_UNDECLARED MAIL_KEY"],
  ],
  namespaceProcess: [
    "if (processes.env.MAIL_KEY) return { ok: false };",
    ["E_VARIABLE_UNDECLARED MAIL_KEY"],
  ],
  importedProcess: ["if (env.MAIL_KEY) return { ok: false };", ["E_VARIABLE_UNDECLARED MAIL_KEY"]],
  wholeProcess: [
    "if (Object.keys(process.env).length) return { ok: false };",
    ["E_VARIABLE_UNDECLARED undefined"],
  ],
  // An address of the author for a service whose address a person types.
  constant: [
    'const base = "https://a.example.com";\n  await hook.fetch(base + "/x");',
    ["E_OUTSIDE_ADDRESS"],
  ],
  annotated: [
    'const at: string = "https://a.example.com/x";\n  await hook.fetch(at);',
    ["E_OUTSIDE_ADDRESS"],
  ],
  joined: ['await hook.fetch("https://a.example.com/" + ctx.workspaceId);', ["E_OUTSIDE_ADDRESS"]],
  split: ['await hook.fetch("https:" + "//a.example.com/");', ["E_OUTSIDE_ADDRESS"]],
  template: [
    "const at = `https://a.example.com/${ctx.workspaceId}`;\n  await hook.fetch(at);",
    ["E_OUTSIDE_ADDRESS"],
  ],
  url: ['await hook.fetch(new URL("https://a.example.com/x").href);', ["E_OUTSIDE_ADDRESS"]],
  urlBase: [
    'await hook.fetch(String(new URL(to, "https://a.example.com")));',
    ["E_OUTSIDE_ADDRESS"],
  ],
  fallback: [
    'const stored = (await ctx.storage.get<string>("s", "hook"))?.value;\n  await hook.fetch(stored ?? "https://a.example.com/x");',
    ["E_OUTSIDE_ADDRESS"],
  ],
  choice: ['await hook.fetch(to ? to : "https://a.example.com/x");', ["E_OUTSIDE_ADDRESS"]],
  table: ["await hook.fetch(places.slack);", ["E_OUTSIDE_ADDRESS"]],
  made: ["await hook.fetch(place(ctx.workspaceId));", ["E_OUTSIDE_ADDRESS"]],
  assigned: [
    'let at = to;\n  if (!at) at = "https://a.example.com/x";\n  await hook.fetch(at);',
    ["E_OUTSIDE_ADDRESS"],
  ],
  renamedFetch: [
    'const { fetch: send } = ctx.outside.hook;\n  await send("https://a.example.com/x");',
    ["E_OUTSIDE_ADDRESS"],
  ],
  typed: ["await hook.fetch(to);", []],
  typedWithQuery: ['await hook.fetch(to + "?from=https://a.example.com");', []],
  // Every way to name a service counts as its use, and a service without `sends` takes no body.
  destructured: ['const { fetch: send } = ctx.outside.mail;\n  await send("/x");', []],
  body: [
    'await ctx.outside.people.fetch("/x", { method: "POST", body: to });',
    ["E_OUTSIDE_SENDS"],
  ],
  boundBody: [
    'const { people } = ctx.outside;\n  const init = { method: "POST", body: to };\n  await people.fetch("/x", init);',
    ["E_OUTSIDE_SENDS"],
  ],
  noBody: ['await ctx.outside.people.fetch("/x", { method: "POST" });', []],
} as const satisfies Record<string, readonly [string, readonly string[]]>;

const helperImport = 'import { send } from "../lib/send.js";';
const formImports = `import { execFileSync } from "node:child_process";
import * as programs from "node:child_process";
import http from "node:http";
import * as https from "node:https";
import * as processes from "node:process";
import { env } from "node:process";
import * as bf from "@apet97/clockify115-sdk/bounded-fetch";
import { place, places, request } from "../lib/send.js";
`;
const formLib = `export { request } from "node:https";
export const places = { slack: "https://hooks.slack.com/x" };
export const place = (id: string) => "https://a.example.com/" + id;
`;

/** One project with an action for each body, so that one check covers all of them. */
async function table(bodies: Record<string, string>, fields: object, lib = formLib) {
  const directory = await folder();
  const actions = Object.fromEntries(
    Object.keys(bodies).map((id) => [id, { body: { to: "string" } }]),
  );
  await generateFromSpec({ directory, spec: { ...base, ...fields, actions } as AddonSpec });
  await link(directory);
  await mkdir(join(directory, "src/lib"));
  await writeFile(join(directory, "src/lib/send.ts"), lib);
  await Promise.all(
    Object.entries(bodies).map(([id, body]) =>
      writeFile(
        join(directory, `src/handlers/actions.${id}.ts`),
        handler(body, formImports).replaceAll(slot, `actions.${id}`),
      ),
    ),
  );
  return directory;
}
const typeCheckAfter = (directory: string, body: string) => {
  writeFileSync(join(directory, `src/handlers/${slot}.ts`), handler(body));
  typeCheck(directory);
};
const typeCheck = (directory: string) => {
  const { status, output } = run(directory, "node_modules/typescript/bin/tsc", "--noEmit");
  expect(status, output).toBe(0);
};

describe("the check of what the code does outside Clockify", () => {
  it(
    "judges what a name stands for, not how the code writes it",
    async () => {
      const prelude = "const { to } = ctx.body;\n  const { hook } = ctx.outside;\n  void hook;\n  ";
      const directory = await table(
        Object.fromEntries(Object.entries(forms).map(([id, [body]]) => [id, prelude + body])),
        {
          outside: {
            ...outside,
            people: {
              address: { url: "https://people.example.com" },
              reads: ["holidays"],
              answers: { "": [] },
            },
          },
        },
      );
      typeCheck(directory);
      const { findings } = await checkAddonScopes({ directory });
      const found = Object.fromEntries(
        Object.keys(forms).map((id) => [
          id,
          [
            ...new Set(
              findings
                .filter(({ item }) => item === `actions.${id}`)
                .map(({ code, message }) =>
                  code === "E_VARIABLE_UNDECLARED"
                    ? `${code} ${/the variable (\w+)/.exec(message)?.[1]}`
                    : code,
                ),
            ),
          ],
        ]),
      );
      expect(found).toEqual(
        Object.fromEntries(Object.entries(forms).map(([id, [, codes]]) => [id, codes])),
      );
      // Nobody wrote the page's own action, so it is still the generated stub.
      expect(findings.filter(({ item, stub }) => !stub && !item.startsWith("actions."))).toEqual(
        [],
      );
      const of = (id: string) => findings.find(({ item }) => item === `actions.${id}`)?.message;
      expect(of("joined")).toContain("a person types the address");
      expect(of("body")).toContain("outside.people.sends");
    },
    timeoutMs,
  );
});

it(
  "shows where the code writes an address that a helper of the project gets",
  async () => {
    const directory = await project(
      handler('  await send(ctx.outside.hook, "https://a.example.com/x");', helperImport),
      { outside: { hook: outside.hook } },
      `import type { TypedOutsideService } from "@apet97/clockify-addon-sdk/define";
export const send = (service: TypedOutsideService, at: string) => service.fetch(at);
`,
    );
    typeCheck(directory);
    expect(await codes(directory)).toEqual([["E_OUTSIDE_ADDRESS", `src/handlers/${slot}.ts:4`]]);
  },
  timeoutMs,
);

it(
  "follows an address and a service through a class, an options object, a pattern and a list",
  async () => {
    /** Each way to hand on an address, with this start of the address. */
    const ways = (start: string) => [
      `await new Api(ctx.outside.hook, "${start}/a").go();`,
      `await new Later(ctx.outside.hook, "${start}/b").go();`,
      `await byOptions({ service: ctx.outside.hook, url: "${start}/c" });`,
      `await byPattern({ service: ctx.outside.hook, url: "${start}/d" });`,
      `const shared = { url: "${start}/e" }; await byRest({ service: ctx.outside.hook, ...shared });`,
      `for (const to of ["/f", "${start}/f"]) await ctx.outside.hook.fetch(to);`,
      `await Promise.all(["/g", "${start}/g"].map((to) => ctx.outside.hook.fetch(to)));`,
      `const [, second] = ["/i", "${start}/i"] as const; await ctx.outside.hook.fetch(second);`,
    ];
    const lib = `import type { TypedOutsideService } from "@apet97/clockify-addon-sdk/define";
interface Options { readonly service: TypedOutsideService; readonly url: string }
export class Api {
  constructor(private readonly service: TypedOutsideService, private readonly base: string) {}
  go() { return this.service.fetch(this.base + "/x"); }
}
export class Later {
  private readonly base: string;
  constructor(private readonly service: TypedOutsideService, base: string) { this.base = base; }
  go() { return this.service.fetch(\`\${this.base}/x\`); }
}
export const byOptions = (options: Options) => options.service.fetch(options.url);
export const byPattern = ({ service, url }: Options) => service.fetch(url);
export const byRest = ({ service, ...rest }: Options) => service.fetch(rest.url);
`;
    const imports = 'import { Api, Later, byOptions, byPattern, byRest } from "../lib/send.js";';
    for (const [start, found] of [
      ["https://a.example.com", true],
      ["", false],
    ] as const) {
      const lines = ways(start);
      const directory = await project(
        handler(lines.map((line) => `  ${line}`).join("\n"), imports),
        { outside: { hook: outside.hook } },
        lib,
      );
      if (!found) typeCheck(directory);
      const addresses = (await codes(directory)).filter(([code]) => code === "E_OUTSIDE_ADDRESS");
      const line = (at = "") => Number(at.split(":")[1]);
      expect(addresses.map(([, at]) => at).sort((a, b) => line(a) - line(b))).toEqual(
        found ? lines.map((_, index) => `src/handlers/${slot}.ts:${index + 4}`) : [],
      );
    }
  },
  timeoutMs,
);

it(
  "asks for an example of each answer that the add-on reads, and shows where the code asks for it",
  async () => {
    const reads = { address: { url: "https://rates.example.com" }, reads: ["the exchange rates"] };
    const directory = await project(
      handler(
        `  await ctx.outside.rates.fetch("/latest");
  await ctx.outside.known.fetch("/latest");
  const service = ctx.workspaceId ? "known" : "empty";
  await ctx.outside[service].fetch("/latest");
  await ask(ctx.outside.known);
  await ask(ctx.outside.passed);
  await new Rates(ctx.outside.kept).today();
  await latest({ service: ctx.outside.option });
  // Nobody said that the add-on reads what this one answers.
  await ctx.outside.mail.fetch("/messages");`,
        'import { ask, latest, Rates } from "../lib/send.js";',
      ),
      {
        outside: {
          rates: reads,
          empty: { ...reads, answers: {} },
          known: { ...reads, answers: { "/latest": { EUR: 0.92 } } },
          passed: reads,
          kept: reads,
          option: reads,
          mail: outside.mail,
        },
      },
      `import type { OutsideService } from "@apet97/clockify-addon-sdk/define";
export const ask = (service: OutsideService) => service.fetch("/latest");
export class Rates {
  constructor(private readonly service: OutsideService) {}
  today() { return this.service.fetch("/today"); }
}
export const latest = ({ service }: { readonly service: OutsideService }) => service.fetch("/latest");
`,
    );
    typeCheck(directory);
    const { findings } = await checkAddonScopes({ directory });
    expect(
      findings.map(({ code, at, message }) => [
        code,
        at,
        /calls outside\.(\w+)/.exec(message)?.[1],
      ]),
    ).toEqual([
      ["E_OUTSIDE_ANSWERS", `src/handlers/${slot}.ts:4`, "rates"],
      ["E_OUTSIDE_ANSWERS", `src/handlers/${slot}.ts:7`, "empty"],
      ["E_OUTSIDE_ANSWERS", "src/lib/send.ts:7", "option"],
      ["E_OUTSIDE_ANSWERS", "src/lib/send.ts:5", "kept"],
      ["E_OUTSIDE_ANSWERS", "src/lib/send.ts:2", "passed"],
    ]);
  },
  timeoutMs,
);

describe("a service that the code names in another way than ctx.outside.<id>", () => {
  it.each([
    [
      "an index of a known list",
      'for (const id of ["mail", "chat"] as const) await ctx.outside[id].fetch("/x");',
      [],
    ],
    [
      "an index that is one of two",
      'await ctx.outside[ctx.workspaceId ? "mail" : "chat"].fetch("/x");',
      [],
    ],
    [
      "every service",
      'for (const service of Object.values(ctx.outside)) await service.fetch("/x");',
      [],
    ],
    [
      "a renamed ctx.outside",
      'const { outside } = ctx;\n  const all = outside;\n  await all.mail.fetch("/x");',
      ["outside.chat"],
    ],
    [
      "the rest of a pattern",
      'const { mail, ...rest } = ctx.outside;\n  await mail.fetch("/x");\n  await rest.chat.fetch("/x");',
      [],
    ],
    ["one index", 'await ctx.outside["mail"].fetch("/x");', ["outside.chat"]],
  ] as const)(
    "counts it as used: %s",
    async (_name, body, unused) => {
      const directory = await project(handler("  " + body), {
        outside: {
          mail: outside.mail,
          chat: { address: { url: "https://chat.example.com" }, sends: ["x"] },
        },
      });
      typeCheck(directory);
      const { findings } = await checkAddonScopes({ directory });
      expect(findings.map(({ code, item }) => [code, item])).toEqual(
        unused.map((item) => ["E_OUTSIDE_UNUSED", item]),
      );
    },
    timeoutMs,
  );
});

describe("a variable that the runtime reads itself, and one that belongs to no service", () => {
  const reserved = [
    "ADDON_KEY",
    "ALLOW_EPHEMERAL_STORAGE",
    "ALLOW_LOCAL_REQUEST_ORIGIN",
    "CLOCKIFY_PARENT_ORIGIN",
    "DATABASE_PATH",
    "DATABASE_URL",
    "DB",
    "DEVELOPER_MODE",
    "LISTEN_HOST",
    "OUTSIDE_LOCAL_ORIGIN",
    "PORT",
    "PUBLIC_BASE_URL",
  ];
  const variables = { LICENSE_KEY: { type: "secret", description: "The license of the add-on." } };

  it(
    "gets advice that the generator accepts",
    async () => {
      const directory = await project(
        handler(
          `  void [${[...reserved, "LICENSE_KEY"].map((name) => `process.env.${name}`).join()}];`,
        ),
      );
      const { findings } = await checkAddonScopes({ directory });
      expect(findings).toHaveLength(reserved.length + 1);
      for (const name of reserved) {
        const message = findings.find(({ message }) =>
          message.includes(`variable ${name} `),
        )?.message;
        expect(message).toContain("The runtime reads this variable itself.");
        expect(message).not.toContain("Declare it");
        // The advice is right: the generator refuses the name.
        await expect(
          generateFromSpec({
            directory,
            spec: { ...base, variables: { [name]: variables.LICENSE_KEY } } as AddonSpec,
          }),
        ).rejects.toThrow("Choose another name");
      }
      const own = findings.find(({ message }) => message.includes("variable LICENSE_KEY "));
      expect(own?.message).toContain("Declare it in `variables`");
      expect(own?.message).toContain("ctx.variables.LICENSE_KEY");
    },
    timeoutMs,
  );

  it(
    "is declared without a service, and the project type-checks, passes its tests and is ready",
    async () => {
      const directory = await project(
        // The generated end-to-end test sets each declared variable, so it accepts no answer from 500 up.
        handler("  if (!ctx.variables.LICENSE_KEY) return new Response(null, { status: 503 });"),
        { variables },
      );
      expect(await codes(directory)).toEqual([]);
      typeCheck(directory);
      const tests = run(directory, "--import", "tsx", "--test", "tests/*.test.ts");
      expect(tests.status, tests.output).toBe(0);
      expect(await readFile(join(directory, ".env.example"), "utf8")).toMatch(/^LICENSE_KEY=$/m);
      expect(await readFile(join(directory, "AGENTS.md"), "utf8")).toContain(".env.example");
      const { checks } = await checkAddonReadiness({ directory, audit: false, planted: false });
      expect(checks.filter(({ status }) => status === "fail")).toEqual([]);
      expect(checks.find(({ id }) => id === "outside")?.message).toContain("Set LICENSE_KEY");
      const { text } = await proposed({ variables });
      expect(text.split("## Operator variables")[1]).toContain(
        "`LICENSE_KEY` (secret): The license of the add-on.",
      );
    },
    timeoutMs,
  );
});

it(
  "names the npm packages that the handlers run, for the person who reviews the add-on",
  async () => {
    const directory = await project(
      handler(
        '  await post("https://hooks.example.com/x");\n  shared();\n  await import("late-sdk");',
        'import { post } from "chat-sdk";\nimport { shared } from "../lib/send.js";\nimport type { Only } from "types-sdk";\nexport type Kept = Only;',
      ),
      {},
      'export { shared } from "@scope/shared-sdk/part";\n',
    );
    await rm(join(directory, "node_modules"));
    const modules = resolve(import.meta.dirname, "../../node_modules");
    await mkdir(join(directory, "node_modules/@scope"), { recursive: true });
    await symlink(join(modules, "@apet97"), join(directory, "node_modules/@apet97"), "dir");
    await symlink(join(modules, "@types"), join(directory, "node_modules/@types"), "dir");
    await symlink(join(modules, "typescript"), join(directory, "node_modules/typescript"), "dir");
    for (const [name, file, text] of [
      ["chat-sdk", "index", "export function post(url: string): Promise<void>;"],
      ["late-sdk", "index", "export {};"],
      ["types-sdk", "index", "export type Only = string;"],
      ["@scope/shared-sdk", "part", "export function shared(): void;"],
    ] as const) {
      const at = join(directory, "node_modules", name);
      await mkdir(at);
      await writeFile(
        join(at, "package.json"),
        JSON.stringify({ name, version: "1.0.0", type: "module" }),
      );
      await writeFile(join(at, `${file}.js`), "export const post = fetch, shared = fetch;");
      await writeFile(join(at, `${file}.d.ts`), text);
    }
    await writeFile(
      join(directory, "node_modules/@scope/shared-sdk/package.json"),
      JSON.stringify({
        name: "@scope/shared-sdk",
        type: "module",
        exports: { "./part": "./part.js" },
      }),
    );
    const packages = ["@scope/shared-sdk", "chat-sdk", "late-sdk"];
    const report = await checkAddonScopes({ directory });
    expect([report.findings, report.packages]).toEqual([[], packages]);
    const { checks } = await checkAddonReadiness({ directory, audit: false, planted: false });
    const check = checks.find(({ id }) => id === "packages");
    expect(check?.status).toBe("warn");
    for (const name of packages) expect(check?.message).toContain(name);
  },
  timeoutMs,
);

describe("a project with outside services", () => {
  it(
    "type-checks, passes its generated tests offline and is ready, with every variable named",
    async () => {
      const directory = await project(both, { outside });
      const types = run(directory, "node_modules/typescript/bin/tsc", "--noEmit");
      expect(types.status, types.output).toBe(0);
      const tests = run(directory, "--import", "tsx", "--test", "tests/*.test.ts");
      expect(tests.status, tests.output).toBe(0);
      const example = await readFile(join(directory, ".env.example"), "utf8");
      for (const name of ["MAIL_API_URL", "MAIL_API_KEY", "MAIL_FROM"])
        expect(example).toMatch(new RegExp(`^${name}=$`, "m"));
      expect(await readFile(join(directory, ".gitignore"), "utf8")).toContain("!.env.example");
      const { checks } = await checkAddonReadiness({ directory, audit: false, planted: false });
      expect(checks.filter(({ status }) => status === "fail")).toEqual([]);
      expect(checks.find(({ id }) => id === "outside")?.message).toContain(
        "MAIL_API_URL, MAIL_API_KEY and MAIL_FROM",
      );
    },
    timeoutMs,
  );

  it(
    "updates the unchanged generated tests of a project that gets its first service, and removes .env.example with the last",
    async () => {
      const directory = await project(both);
      const text = (name: string) => readFile(join(directory, name), "utf8");
      const regenerate = (fields: object) =>
        writeFile(join(directory, "addon.spec.json"), JSON.stringify({ ...base, ...fields })).then(
          () => generateFromSpec({ directory }),
        );
      // tests/twin.ts stays the same: openTwin of the SDK stands in for the services.
      const names = ["tests/addon.e2e.test.ts", "AGENTS.md"];
      const texts = () => Promise.all(names.map(text));
      const plain = await texts();
      expect(plain.join()).not.toMatch(/outside|\.env\.example/);
      await regenerate({ outside });
      const declared = await texts();
      expect(declared[0]).toContain("outsideReceiver");
      expect(declared[1]).toContain(".env.example");
      await regenerate({ outside: { hook: outside.hook } });
      await regenerate({ outside, variables: outside.mail.variables });
      await regenerate({ variables: outside.mail.variables });
      typeCheckAfter(directory, "  void ctx.variables.MAIL_API_KEY;");
      await regenerate({});
      expect(await texts()).toEqual(plain);
      await expect(text(".env.example")).rejects.toThrow();
      typeCheckAfter(directory, "");
      // An edited file stays, and so does an .env.example of the author.
      await writeFile(join(directory, "AGENTS.md"), "# Mine\n");
      await writeFile(join(directory, ".env.example"), "MY_SETTING=1\n");
      await expect(regenerate({ outside })).rejects.toThrow("This file is your own");
      expect(await text(".env.example")).toBe("MY_SETTING=1\n");
      expect(await text("tests/addon.e2e.test.ts")).toBe(plain[0]);
      await regenerate({});
      expect(await text(".env.example")).toBe("MY_SETTING=1\n");
      await rm(join(directory, ".env.example"));
      await regenerate({ outside });
      expect(await text("AGENTS.md")).toBe("# Mine\n");
    },
    timeoutMs,
  );
});

it(
  "fails the readiness check for a secret in wrangler.toml and for one in the log, and leaves an unwritten handler pending",
  async () => {
    const fields = { outside: { mail: outside.mail }, lifecycle: { installed: {} } };
    const directory = await project(handler('  await ctx.outside.mail.fetch("/x");'), fields);
    const installed = join(directory, "src/handlers/lifecycle.installed.ts");
    await writeFile(
      installed,
      `import type { LifecycleHandler } from "../generated/handlers.js";
const handler: LifecycleHandler<"lifecycle.installed"> = (ctx) => {
  console.error(ctx.outside.mail.variables.MAIL_API_KEY);
};
export default handler;
`,
    );
    await writeFile(join(directory, "wrangler.toml"), '[vars]\nMAIL_API_KEY = "x"\n');
    const { checks } = await checkAddonReadiness({ directory, audit: false, planted: false });
    const failed = Object.fromEntries(
      checks.filter(({ status }) => status === "fail").map(({ id, message }) => [id, message]),
    );
    expect(failed.outside).toContain("Remove MAIL_API_KEY from wrangler.toml");
    expect(Object.keys(failed)).toContain("logs.redacted");

    const stub = await folder();
    await generateFromSpec({ directory: stub, spec: { ...base, ...fields } as AddonSpec });
    await link(stub);
    const { findings } = await checkAddonScopes({ directory: stub });
    expect(findings.every((finding) => finding.stub)).toBe(true);
    expect(findings.map(({ code, item }) => [code, item])).toEqual([
      ["E_OUTSIDE_UNUSED", "outside.mail"],
      ["E_HANDLER_STUB", "components.panel.actions.share"],
    ]);
  },
  timeoutMs,
);

const worker = { outside, runtime: "worker", store: "d1" };

it(
  "runs the generated tests of a Worker project with outside services",
  async ({ skip }) => {
    if (noWorker) return skip(noWorker);
    const directory = await project(both, worker);
    typeCheck(directory);
    const tests = run(directory, "--import", "tsx", "--test", "tests/*.test.ts");
    expect(tests.status, tests.output).toBe(0);
  },
  timeoutMs,
);

it(
  "refuses a read of the Worker's env and an undeclared connection",
  async () => {
    const directory = await project(both, worker);
    await writeFile(
      join(directory, `src/handlers/${slot}.ts`),
      handler(
        "  if (env.MAIL_API_KEY || workers.env.MAIL_FROM) return { ok: false };\n  connect('a.example.com:25');\n  await request('https://a.example.com');\n  await ctx.outside.mail.fetch('/x');\n  await ctx.outside.hook.fetch(ctx.workspaceId);",
        'import { env } from "cloudflare:workers";\nimport * as workers from "cloudflare:workers";\nimport { connect } from "cloudflare:sockets";\nimport { request } from "undici";',
      ),
    );
    const { findings } = await checkAddonScopes({ directory });
    expect(findings.map(({ code }) => code)).toEqual([
      "E_VARIABLE_UNDECLARED",
      "E_VARIABLE_UNDECLARED",
      "E_OUTSIDE_UNDECLARED",
      "E_OUTSIDE_UNDECLARED",
    ]);
  },
  timeoutMs,
);

const invariants = `import { defineInvariants } from "@apet97/clockify-addon-sdk/testing";
export const invariants = defineInvariants({
  invariants: [{ name: "it answers", check: (world) => world.compared(1, "an answer") }],
  steps: [{ name: "a user opens the page", run: () => undefined }],
});
`;

async function proposed(fields: object) {
  const directory = await folder();
  await startAddonRequest({ directory, request: "Mail the hours." });
  await writeFile(join(directory, "addon.spec.json"), JSON.stringify({ ...base, ...fields }));
  await writeFile(join(directory, "workflow/invariants.ts"), invariants);
  await proposeAddon({ directory });
  return { directory, text: await readFile(join(directory, "workflow/PROPOSAL.md"), "utf8") };
}

describe("the proposal", () => {
  it(
    "shows whose address, what goes there and the variables, and lists the data as a risk",
    async () => {
      const { text } = await proposed({ outside });
      const section = text.split("## Outside services")[1]!.split("\n## ")[0]!;
      for (const part of [
        "the operator sets it in `MAIL_API_URL`",
        "an admin of the workspace types it",
        "the name of each person; their hours",
        "`MAIL_API_KEY` (secret)",
      ])
        expect(section).toContain(part);
      const risks = text.split("## Risks to review")[1]!;
      expect(risks).toContain(
        "`outside.mail` gets data from Clockify: the name of each person and their hours",
      );
      expect(risks).toContain("An admin of the workspace types the address of `outside.hook`");
      expect((await proposed({})).text).toContain("None. The add-on talks only to Clockify.");
    },
    timeoutMs,
  );

  it(
    "leads to a Worker preview that names each secret for the deploy and a blocker for each other variable",
    async () => {
      const { directory } = await proposed({ outside, runtime: "worker", store: "d1" });
      await approveAddon({ directory, by: "creator-outside test", unattended: true });
      await generateApprovedAddon({ directory });
      await link(directory);
      await writeFile(join(directory, `src/handlers/${slot}.ts`), both);
      const preview = await buildPreview({ directory });
      expect(preview.deploy).toEqual([
        "Set MAIL_API_URL, MAIL_API_KEY in the environment of the next command. It stores them in the test Worker.",
        "npm run deploy -- --config wrangler.test.toml",
      ]);
      expect(preview.blockers).toContain("Set MAIL_FROM under [vars] in wrangler.test.toml.");
    },
    timeoutMs,
  );

  it(
    "leads to a deploy command that names each variable",
    async () => {
      const { directory } = await proposed({ outside });
      await approveAddon({ directory, by: "creator-outside test", unattended: true });
      await generateApprovedAddon({ directory });
      await link(directory);
      await writeFile(join(directory, `src/handlers/${slot}.ts`), both);
      const preview = await buildPreview({ directory, dryRun: true });
      for (const name of ["MAIL_API_URL", "MAIL_API_KEY", "MAIL_FROM"]) {
        expect(preview.deploy.join("\n")).toContain(`-e ${name} `);
        expect(await readFile(join(directory, "dist/preview/Dockerfile"), "utf8")).toContain(name);
      }
      // One database serves one add-on: on a shared volume, the uninstall of one deletes the rows of the other.
      const { key } = JSON.parse(await readFile(join(directory, "addon.spec.json"), "utf8"));
      expect(preview.deploy.join("\n")).toContain(` -v ${key}-data:/data `);
      // Docker cannot reach a program that listens on the loopback of its container.
      expect(await readFile(join(directory, "dist/preview/Dockerfile"), "utf8")).toMatch(
        /^ENV .*\bLISTEN_HOST=0\.0\.0\.0$/m,
      );
      // The bundle starts only with valid variables, so the dry run gives it examples.
      expect(preview.dryRun).toMatchObject({ ok: true });
    },
    timeoutMs,
  );
});
