import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { AddonSpecError, deployAddon } from "create-clockify-addon";
import { withWorkerVar } from "../../create-clockify-addon/src/wrangler-toml.mjs";
import { migrate, sql } from "../src/stores/sql";
import { createSqliteDatabase } from "../src/stores/sqlite";

const creatorBin = resolve(
  import.meta.dirname,
  "../../create-clockify-addon/bin/create-clockify-addon.mjs",
);
const placeholder = "00000000-0000-0000-0000-000000000000";
const databaseId = "11111111-2222-3333-4444-555555555555";

/**
 * A stand-in wrangler on the project's PATH. It logs each call, knows the D1 database, finds no
 * Worker, and fails the deploy after echoing the secrets file, so the test can see what leaks.
 */
const fakeWrangler = `#!/bin/sh
dir=$(cd "$(dirname "$0")/../.." && pwd)
echo "$*" >> "$dir/wrangler.log"
case "$1 $2" in
  "d1 info") echo '{"uuid":"${databaseId}","name":"deploy-test"}' ;;
  "d1 execute") cat "$dir/remote.json" 2>/dev/null || { echo "no such table: clockify_migration_digests" >&2; exit 1; } ;;
  "secret list") echo "workers.api.error.script_not_found [code: 10007]" >&2; exit 1 ;;
  deploy*)
    while [ $# -gt 0 ]; do
      if [ "$1" = --secrets-file ]; then cat "$2" | tee "$dir/secret.seen"; fi
      shift
    done
    echo "deploy refused by the fake" >&2; exit 1 ;;
esac
`;

async function project({
  runtime = "worker",
  verify = "exit 1",
}: { runtime?: string; verify?: string } = {}) {
  const directory = await mkdtemp(join(tmpdir(), "deploy-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const at = (name: string) => join(directory, name);
  await mkdir(at("src"));
  await mkdir(at("node_modules/.bin"), { recursive: true });
  await writeFile(
    at("package.json"),
    JSON.stringify({
      name: "deploy-test",
      private: true,
      type: "module",
      clockifyAddon: { runtime, store: "d1" },
      scripts: { verify: `echo verify ran; ${verify}` },
    }),
  );
  await writeFile(at("manifest.json"), JSON.stringify({ key: "deploy-test" }));
  await writeFile(
    at("wrangler.toml"),
    `name = "deploy-test"\nmain = "src/index.ts"\ncompatibility_date = "2026-01-01"\n\n[[d1_databases]]\nbinding = "DB"\ndatabase_name = "deploy-test"\ndatabase_id = "${placeholder}"\n`,
  );
  await writeFile(at("src/index.ts"), 'export default { fetch: () => new Response("ok") };\n');
  await writeFile(at("node_modules/.bin/wrangler"), fakeWrangler);
  await chmod(at("node_modules/.bin/wrangler"), 0o755);
  const calls = async () => (await readFile(at("wrangler.log"), "utf8").catch(() => "")).trim();
  return { directory, at, calls };
}

async function refusal(promise: Promise<unknown>) {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(AddonSpecError);
  expect((error as AddonSpecError).code).toBe("E_DEPLOY");
  return (error as AddonSpecError).reason;
}

describe("create-clockify-addon --deploy", { timeout: 300_000 }, () => {
  it("refuses a Node project and points to the Node recipe, before running anything", async () => {
    const { directory, calls } = await project({ runtime: "node", verify: "exit 0" });
    expect(await refusal(deployAddon({ directory }))).toContain("Node recipe");
    expect(await calls()).toBe("");
  });

  it("refuses while nobody has answered a question of the spec, before npm run verify and with --force too", async () => {
    const { directory, at, calls } = await project({ verify: "exit 0" });
    const spec = (by: string) =>
      writeFile(
        at("addon.spec.json"),
        JSON.stringify({
          decisions: { "period.timeZone": { choice: "viewer", by } },
          questions: {
            late: {
              question: "How long?",
              options: { month: "One.", none: "No." },
              choice: "month",
              by,
            },
          },
        }),
      );
    await spec("open");
    for (const force of [false, true]) {
      const lines: string[] = [];
      const reason = await refusal(
        deployAddon({ directory, force, log: (line) => lines.push(line) }),
      );
      expect(reason).toContain("2 questions are open in addon.spec.json");
      expect(reason).toContain('decisions["period.timeZone"]: viewer | ');
      expect(reason).toContain("questions.late: month | none (now month)");
      expect(lines).toEqual([]);
    }
    expect(await calls()).toBe("");
    await spec("answered");
    expect(await refusal(deployAddon({ directory }))).toContain("wrangler deploy failed");
  });

  it("refuses to deploy when npm run verify fails, and never calls wrangler", async () => {
    const { directory, at, calls } = await project();
    const reason = await refusal(deployAddon({ directory }));
    expect(reason).toContain("npm run verify failed, so nothing was deployed");
    expect(reason).toContain("--force");
    expect(reason).toContain("verify ran");
    expect(await calls()).toBe("");
    expect(await readFile(at("wrangler.toml"), "utf8")).toContain(placeholder);

    const cli = spawnSync(process.execPath, [creatorBin, directory, "--deploy"], {
      encoding: "utf8",
    });
    expect(cli.status).toBe(1);
    expect(cli.stderr).toContain("npm run verify failed");
    expect(await calls()).toBe("");
  });

  it("refuses to deploy files that the approval does not cover, and never calls wrangler", async () => {
    const { directory, at, calls } = await project({ verify: "exit 0" });
    await mkdir(at("workflow"));
    await writeFile(at("workflow/request.md"), "# Request\n\nShow a page.\n");
    await writeFile(at("workflow/approval.json"), JSON.stringify({ files: {} }));
    expect(await refusal(deployAddon({ directory }))).toMatch(
      /^The approval in workflow\/approval\.json is out of date\. It does not cover workflow\/request\.md, addon\.spec\.json, workflow\/invariants\.ts, .*Nothing was deployed\. Pass --force/,
    );
    expect(await calls()).toBe("");
  });

  it("says before the first change that nobody has approved the proposal, and goes on", async () => {
    const { directory, at, calls } = await project({ verify: "exit 0" });
    await mkdir(at("workflow"));
    await writeFile(at("workflow/PROPOSAL.md"), "# Proposal\n");
    for (const force of [false, true]) {
      const lines: string[] = [];
      await refusal(deployAddon({ directory, force, log: (line) => lines.push(line) }));
      expect(lines[1]).toMatch(/^Warning: Nobody has approved workflow\/PROPOSAL\.md\. A person /);
    }
    expect(await calls()).toContain("deploy ");
  });

  it("deploys past a failed verify only with --force, and keeps the new ADDON_KEY out of every message", async () => {
    const { directory, at, calls } = await project();
    const lines: string[] = [];
    const reason = await refusal(
      deployAddon({ directory, force: true, log: (line) => lines.push(line) }),
    );
    expect(lines[0]).toContain("--force");
    expect(reason).toContain("wrangler deploy failed");
    // The fake echoed the secrets file; the message shows it redacted.
    const seen = JSON.parse(await readFile(at("secret.seen"), "utf8")) as { ADDON_KEY: string };
    expect(Buffer.from(seen.ADDON_KEY, "base64")).toHaveLength(32);
    expect(reason).toContain("[secret]");
    expect([reason, ...lines].join("\n")).not.toContain(seen.ADDON_KEY);
    // The existing D1 database was found and its ID kept in wrangler.toml.
    expect(await readFile(at("wrangler.toml"), "utf8")).toContain(`database_id = "${databaseId}"`);
    expect((await calls()).split("\n")).toEqual([
      "d1 info deploy-test --json",
      "secret list --name deploy-test --format json",
      expect.stringMatching(
        /^deploy --config dist\/deploy\/wrangler.toml --secrets-file \S+ --var CLOCKIFY_PARENT_ORIGIN:https:\/\/developer.clockify.me --var DEVELOPER_MODE:true$/,
      ),
    ]);
    // The bundle is built and its config points at it.
    expect(await readFile(at("dist/deploy/wrangler.toml"), "utf8")).toContain('main = "worker.js"');
  });

  it("refuses an address that the add-on would not start with, before it deploys", async () => {
    const { directory, at, calls } = await project({ verify: "exit 0" });
    const wrangler = await readFile(at("wrangler.toml"), "utf8");
    for (const [address, accepted] of [
      ["http://addons.example.com", false],
      ["https://example.com/addons/rates", false],
      ["https://example.com/?page=1", false],
      ["https://addons.example.com/", true],
    ] as const) {
      await writeFile(at("wrangler.toml"), `${wrangler}\n[vars]\nPUBLIC_BASE_URL = "${address}"\n`);
      expect(await refusal(deployAddon({ directory })), address).toContain(
        accepted
          ? "wrangler deploy failed"
          : "PUBLIC_BASE_URL in wrangler.toml must be an https URL without a path.",
      );
      expect((await calls()).includes("deploy --config"), address).toBe(accepted);
    }
  });

  it("stops before the deploy when a migration that ran in the database has other statements now", async () => {
    const { directory, at, calls } = await project({ verify: "true" });
    const made = "CREATE TABLE notes (workspace_id TEXT NOT NULL, body TEXT)";
    const spec = (...versions: string[]) =>
      writeFile(
        at("addon.spec.json"),
        JSON.stringify({
          store: "d1",
          migrations: versions.map((text, index) => ({ version: index + 1, statements: [text] })),
        }),
      );
    const text = await readFile(at("wrangler.toml"), "utf8");
    await writeFile(at("wrangler.toml"), text.replace(placeholder, databaseId));
    // What the first release left in D1, in the format of wrangler d1 execute --json.
    const db = createSqliteDatabase(":memory:");
    onTestFinished(() => db.close());
    const migrations = [{ version: 1, statements: [made] }];
    await migrate(db, { namespace: "addon:deploy-test", migrations });
    const results = await db.run(sql("SELECT version, digest FROM clockify_migration_digests"));
    await writeFile(at("remote.json"), JSON.stringify([{ results, success: true, meta: {} }]));

    await spec(made.replace("body TEXT", "body TEXT, lang TEXT"));
    const reason = await refusal(deployAddon({ directory }));
    expect(reason).toContain("Migration 1 of addon:deploy-test ran in this database");
    expect(reason).toContain("Nothing was deployed.");
    expect(await calls()).not.toContain("deploy --config");
    expect(await calls()).toContain("d1 execute deploy-test --remote --json --command SELECT");

    // The next version, and a database that does not tell, do not stop the deploy.
    await spec(made, "ALTER TABLE notes ADD COLUMN lang TEXT");
    expect(await refusal(deployAddon({ directory }))).toContain("wrangler deploy failed");
    await rm(at("remote.json"));
    await spec(made.replace("body TEXT", "body TEXT, lang TEXT"));
    expect(await refusal(deployAddon({ directory }))).toContain("wrangler deploy failed");
  });

  it("names a missing or malformed variable of an outside service, and sends the secret ones as Worker secrets", async () => {
    const { directory, at, calls } = await project({ verify: "true" });
    await writeFile(
      at("addon.spec.json"),
      JSON.stringify({
        outside: {
          mail: {
            address: { variable: "MAIL_API_URL" },
            sends: ["hours"],
            variables: {
              MAIL_FROM: { type: "email", description: "The sender." },
              MAIL_API_KEY: { type: "secret", description: "The key." },
            },
          },
        },
        variables: { LICENSE_KEY: { type: "secret", description: "The license." } },
      }),
    );
    const missing = await deployAddon({ directory }).catch((error: unknown) => error);
    expect((missing as Error).message).toContain("Set MAIL_API_URL");
    expect((missing as Error).message).toContain("Set MAIL_FROM");
    expect((missing as Error).message).toContain("Set LICENSE_KEY");
    expect(await calls()).not.toContain("deploy --config");
    const text = await readFile(at("wrangler.toml"), "utf8");
    await writeFile(at("wrangler.toml"), `${text}\n[vars]\nMAIL_FROM = "a@example.com"\n`);
    const url = "https://mail.example.com/secret-path";
    const secrets = { MAIL_API_URL: url, MAIL_API_KEY: "key-1", LICENSE_KEY: "license-1" };
    Object.assign(process.env, secrets);
    onTestFinished(() => {
      for (const name of Object.keys(secrets)) delete process.env[name];
    });
    const refused = await deployAddon({ directory }).catch((error: unknown) => error);
    expect((refused as Error).message).toContain("deploy refused by the fake");
    expect((refused as Error).message).not.toContain(url);
    expect(JSON.parse(await readFile(at("secret.seen"), "utf8"))).toEqual({
      ...secrets,
      ADDON_KEY: expect.any(String),
    });
  });

  it.each([
    [
      "single quotes",
      "[vars]\nPUBLIC_BASE_URL = 'https://addon.example.com'\nCLOCKIFY_PARENT_ORIGIN = 'https://app.clockify.me'",
    ],
    [
      "indented lines and comments",
      '  [ vars ] # production\n  PUBLIC_BASE_URL = "https://addon.example.com" # ours\n  "CLOCKIFY_PARENT_ORIGIN" = "https://app.clockify.me"',
    ],
  ])("keeps the production values that wrangler.toml gives with %s", async (_form, vars) => {
    const { directory, at, calls } = await project();
    const text = `${await readFile(at("wrangler.toml"), "utf8")}\n${vars}\n`;
    await writeFile(at("wrangler.toml"), text);
    const lines: string[] = [];
    await refusal(deployAddon({ directory, force: true, log: (line) => lines.push(line) }));
    const deployed = (await calls()).split("\n").at(-1);
    expect(deployed).toMatch(/^deploy --config dist\/deploy\/wrangler\.toml --secrets-file \S+$/);
    expect(lines.join("\n")).not.toContain("developer workspace");
    expect(await readFile(at("wrangler.toml"), "utf8")).toContain(`${vars}\n`);
  });

  it("refuses before its first change when it cannot read a value of wrangler.toml, and says when it deploys for developers", async () => {
    const { directory, at, calls } = await project();
    const text = await readFile(at("wrangler.toml"), "utf8");
    const origin = "CLOCKIFY_PARENT_ORIGIN";
    for (const changed of [
      `vars = { ${origin} = "https://app.clockify.me" }\n${text}`,
      `vars.${origin} = "https://app.clockify.me"\n${text}`,
      `${text}\n[vars]\n${origin} = """https://app.clockify.me"""\n`,
    ]) {
      await writeFile(at("wrangler.toml"), changed);
      expect(await refusal(deployAddon({ directory, force: true }))).toContain(
        `wrangler.toml sets ${origin} in a form that this command cannot read`,
      );
    }
    expect(await calls()).toBe("");
    // The variables of an environment are not those of this deploy.
    await writeFile(
      at("wrangler.toml"),
      `${text}\n[env.production.vars]\n${origin} = "https://app.clockify.me"\n`,
    );
    const lines: string[] = [];
    await refusal(deployAddon({ directory, force: true, log: (line) => lines.push(line) }));
    expect(await calls()).toContain("--var DEVELOPER_MODE:true");
    expect(lines.join("\n")).toContain("Deploying for a developer workspace");
  });

  it("writes a variable into the one [vars] table, also when a person wrote the table", () => {
    const set = (toml: string) => withWorkerVar(toml, "URL", "https://a.example");
    const url = 'URL = "https://a.example"';
    expect(set('name = "a"\n')).toBe(`name = "a"\n\n[vars]\n${url}\n`);
    expect(set("[vars] # production\nA = 1\n\n[triggers]\n")).toBe(
      `[vars] # production\n${url}\nA = 1\n\n[triggers]\n`,
    );
    expect(set("[vars]\n  URL = 'https://$&.example' # old\n[env.a.vars]\nURL = \"b\"\n")).toBe(
      `[vars]\n${url}\n[env.a.vars]\nURL = "b"\n`,
    );
  });
});
