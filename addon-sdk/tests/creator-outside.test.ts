import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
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
  await ctx.outside.hook.fetch(String(ctx.workspaceId ? "https:" + "//hooks.example.com/a" : ""));`);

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
    },
    timeoutMs,
  );
});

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
      const { checks } = await checkAddonReadiness({ directory, audit: false });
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
      const plain = await text("tests/twin.ts");
      await writeFile(join(directory, "AGENTS.md"), "# Mine\n");
      await regenerate({ outside });
      expect(await text("tests/twin.ts")).toContain("outsideReceiver");
      expect(await text("tests/addon.e2e.test.ts")).toContain("outsideReceiver");
      expect(await text("AGENTS.md")).toBe("# Mine\n");
      expect(plain).not.toContain("outside");
      await regenerate({});
      await expect(text(".env.example")).rejects.toThrow();
    },
    timeoutMs,
  );
});

const invariants = `import { defineInvariants } from "@apet97/clockify-addon-sdk/testing";
export const invariants = defineInvariants({
  invariants: [{ name: "it answers", check: () => undefined }],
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
      // The bundle starts only with valid variables, so the dry run gives it examples.
      expect(preview.dryRun).toMatchObject({ ok: true });
    },
    timeoutMs,
  );
});
