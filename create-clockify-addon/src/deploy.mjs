import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { approvalFinding, read, unapproved } from "./approval.mjs";
import { peer } from "./compile.mjs";
import { hideSecrets } from "./host.mjs";
import { openQuestions } from "./open-questions.mjs";
import { workerVariables } from "./outside.mjs";
import { run } from "./project-tools.mjs";
import { placeholderKey } from "./spec-rules.mjs";
import { refuse } from "./schema.mjs";
import { ownMigrations } from "./stored-tables.mjs";
import { bundleAddon, placeholderD1, tail, workerConfig } from "./workflow.mjs";

const deployFolder = "dist/deploy";
const developerOrigin = "https://developer.clockify.me";
const nodeRecipe =
  "npm run deploy deploys Cloudflare Workers projects. For a Node project, follow the Node recipe in docs/guides/deployment-and-operations.md.";

const fail = (reason) => refuse("E_DEPLOY", "deploy", reason);

/** The value of `name = "value"` in wrangler.toml, if set. */
function tomlValue(text, name) {
  return new RegExp(`^${name}\\s*=\\s*"([^"]*)"`, "m").exec(text)?.[1];
}

/** Add or replace one line in the [vars] table of wrangler.toml. */
function setVar(text, name, value) {
  const line = `${name} = ${JSON.stringify(value)}`;
  const existing = new RegExp(`^${name}\\s*=.*$`, "m");
  if (existing.test(text)) return text.replace(existing, line);
  return /^\[vars\][ \t]*$/m.test(text)
    ? text.replace(/^\[vars\][ \t]*$/m, `[vars]\n${line}`)
    : `${text.trimEnd()}\n\n[vars]\n${line}\n`;
}

/** The rows in the output of `wrangler d1 execute --json`, which can start with other lines. */
function readRows(output) {
  try {
    const [{ results }] = JSON.parse(output.slice(output.search(/^\[/m)));
    return Array.isArray(results) ? results : [];
  } catch {
    return [];
  }
}

async function hasMigrations(target) {
  const names = await readdir(join(target, "migrations")).catch(() => []);
  return names.some((name) => name.endsWith(".sql"));
}

/**
 * Why the add-on would not start on its database: a migration that ran there has other statements now. `rows` holds the
 * version and the digest of each one that ran. The SDK itself compares them, in a database in memory.
 */
async function changedMigration({ key, spec, rows, target }) {
  const { migrate, sql } = peer(
    "@apet97/clockify-addon-sdk/stores/sql",
    target,
  );
  const { createSqliteDatabase } = peer(
    "@apet97/clockify-addon-sdk/stores/sqlite",
    target,
  );
  const namespace = `addon:${key}`;
  const ran = new Set(rows.map(({ version }) => version));
  const migrations = ownMigrations(spec).filter(({ version }) =>
    ran.has(version),
  );
  if (!migrations.length) return;
  const db = createSqliteDatabase(":memory:");
  try {
    // The first call makes the two tables and stores what is there now. Then they get what the real database has.
    await migrate(db, {
      namespace,
      migrations: migrations.map(({ version }) => ({
        version,
        statements: ["SELECT 1"],
      })),
    });
    for (const { version, digest } of rows)
      await db.run(
        sql(
          "UPDATE clockify_migration_digests SET digest = ? WHERE version = ?",
          [digest, version],
        ),
      );
    await migrate(db, { namespace, migrations });
  } catch (error) {
    return error.message;
  } finally {
    db.close();
  }
}

async function checkManifest(url, expected, sdk, { attempts = 20 } = {}) {
  const manifestUrl = `${url}/manifest`;
  let last = "no answer";
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt) await new Promise((next) => setTimeout(next, 3000));
    try {
      const reply = await fetch(manifestUrl, {
        cache: "no-store",
        signal: AbortSignal.timeout(10_000),
      });
      if (!reply.ok) {
        last = `HTTP ${reply.status}`;
        continue;
      }
      const served = await reply.json();
      const validated = sdk.validateClockifyManifest(served);
      const problems = [
        !validated.ok && "it does not validate",
        served.key !== expected.key &&
          `its key is ${served.key}, not ${expected.key}`,
        served.baseUrl !== url &&
          `its baseUrl is ${served.baseUrl}, not ${url}`,
      ].filter(Boolean);
      return {
        ok: !problems.length,
        status: reply.status,
        manifestUrl,
        message: problems.length
          ? `GET ${manifestUrl} answered ${reply.status}, but ${problems.join(" and ")}.`
          : `GET ${manifestUrl} answered ${reply.status} with a valid schema ${served.schemaVersion} manifest for ${served.key}.`,
      };
    } catch (error) {
      last = error.message;
    }
  }
  return {
    ok: false,
    manifestUrl,
    message: `GET ${manifestUrl} did not answer 200 (${last}). Read the Worker's logs with wrangler tail.`,
  };
}

/**
 * Deploy a Workers spec project to the Cloudflare account wrangler is logged in to, as the Worker
 * named in wrangler.toml. It refuses a spec with an open question, runs `npm run verify` and refuses an
 * approval that does not cover the files (these two skipped only with `force`), says when nobody has
 * approved the proposal, creates the D1 database
 * on the first deploy and writes its ID to wrangler.toml, applies migrations/ when the project has one,
 * sets ADDON_KEY as a Worker secret when the Worker has none, deploys the bundle and checks that the
 * deployed /manifest answers 200 and validates. It never prints a secret.
 */
export async function deployAddon({
  directory = ".",
  force = false,
  log = () => {},
} = {}) {
  const target = resolve(directory);
  const pkg = JSON.parse((await read(target, "package.json")) ?? "null");
  if (!pkg?.clockifyAddon) fail(`No spec project in ${target}. ${nodeRecipe}`);
  const { runtime, store } = pkg.clockifyAddon;
  if (runtime !== "worker") fail(nodeRecipe);
  const manifest = JSON.parse((await read(target, "manifest.json")) ?? "{}");
  if (!manifest.key || manifest.key === placeholderKey)
    fail(
      "Set key in addon.spec.json to the add-on's own key and run npm run regenerate. Clockify tells add-ons apart by key.",
    );
  let wrangler = await read(target, "wrangler.toml");
  const name = wrangler && tomlValue(wrangler, "name");
  if (!name) fail("wrangler.toml must name the Worker (name = ...).");

  const spec = JSON.parse((await read(target, "addon.spec.json")) ?? "{}");
  const open = openQuestions(spec);
  if (open) fail(open);

  if (force)
    log(
      "--force: deploying without npm run verify. Run it before the next deploy.",
    );
  else {
    const verify = await run("npm", ["run", "--silent", "verify"], target);
    if (verify.code !== 0)
      fail(
        `npm run verify failed, so nothing was deployed. Fix it, or pass --force to deploy anyway:\n${hideSecrets(tail(verify.output))}`,
      );
    log("npm run verify passed.");
    const stale = await approvalFinding(target);
    if (stale)
      fail(
        `${stale.message} Nothing was deployed. Pass --force to deploy without the approval.`,
      );
  }

  const waiting = await unapproved(target);
  if (waiting) log(`Warning: ${waiting}`);

  const secrets = [];
  const env = {
    PATH: [join(target, "node_modules/.bin"), process.env.PATH].join(delimiter),
  };
  const wranglerRun = async (args, what) => {
    const result = await run("wrangler", args, target, { env });
    if (result.code === -1)
      fail(
        "wrangler is not installed. Run npm install in the project, then wrangler login.",
      );
    return {
      ...result,
      output: hideSecrets(result.output, secrets),
      failed: (reason = "") =>
        fail(
          `${what} failed${reason}:\n${hideSecrets(tail(result.output), secrets)}`,
        ),
    };
  };

  // D1: reuse the database named in wrangler.toml, or create it, and keep its ID in wrangler.toml.
  const database = wrangler && tomlValue(wrangler, "database_name");
  if (database && spec.migrations && !wrangler.includes(placeholderD1)) {
    const found = await wranglerRun(
      [
        "d1",
        "execute",
        database,
        "--remote",
        "--json",
        "--command",
        `SELECT version, digest FROM clockify_migration_digests WHERE namespace = 'addon:${manifest.key.replaceAll("'", "''")}'`,
      ],
      "wrangler d1 execute",
    );
    // Without an answer, as before the first request, the add-on still checks them when it starts.
    const rows = found.code === 0 ? readRows(found.output) : [];
    const changed = await changedMigration({
      key: manifest.key,
      spec,
      rows,
      target,
    });
    if (changed) fail(`${changed} Nothing was deployed.`);
  }
  if (database && wrangler.includes(placeholderD1)) {
    const info = await wranglerRun(
      ["d1", "info", database, "--json"],
      `wrangler d1 info ${database}`,
    );
    let id =
      info.code === 0 &&
      /"uuid"\s*:\s*"([0-9a-f-]{36})"/.exec(info.output)?.[1];
    if (!id) {
      const created = await wranglerRun(
        ["d1", "create", database],
        `wrangler d1 create ${database}`,
      );
      id =
        created.code === 0 &&
        /database_id["\s=:]+"([0-9a-f-]{36})"/.exec(created.output)?.[1];
      if (!id) created.failed();
      log(`Created the D1 database ${database} (${id}).`);
    } else log(`Using the D1 database ${database} (${id}).`);
    wrangler = wrangler.replace(placeholderD1, id);
    await writeFile(join(target, "wrangler.toml"), wrangler);
    log("Wrote its database_id to wrangler.toml.");
  }
  if (database && (await hasMigrations(target))) {
    const applied = await wranglerRun(
      ["d1", "migrations", "apply", database, "--remote"],
      "wrangler d1 migrations apply",
    );
    if (applied.code !== 0) applied.failed();
    log(`Applied the migrations in migrations/ to ${database}.`);
  }

  const out = join(target, deployFolder);
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  const entry = await bundleAddon(target, out, { runtime, store });
  const config = join(deployFolder, "wrangler.toml");
  await writeFile(join(target, config), workerConfig(wrangler, entry));
  log(`Built ${deployFolder}/${entry}.`);

  // Without a parent origin in wrangler.toml, the add-on is for a developer workspace.
  const vars = [];
  if (!tomlValue(wrangler, "CLOCKIFY_PARENT_ORIGIN"))
    vars.push(
      `CLOCKIFY_PARENT_ORIGIN:${developerOrigin}`,
      "DEVELOPER_MODE:true",
    );

  // ADDON_KEY encrypts stored tokens. Set it only when the Worker has none, so a redeploy keeps it.
  const scratch = await mkdtemp(join(tmpdir(), "clockify-deploy-"));
  try {
    const secretArgs = [];
    if (store !== "memory" || spec.outside || spec.variables) {
      const listed = await wranglerRun(
        ["secret", "list", "--name", name, "--format", "json"],
        "wrangler secret list",
      );
      // A Worker that does not exist yet has no secrets; any other failure must not replace the key.
      if (listed.code !== 0 && !/not found|10007/i.test(listed.output))
        listed.failed();
      const stored = (secret) =>
        listed.code === 0 &&
        new RegExp(`"name"\\s*:\\s*"${secret}"`).test(listed.output);
      const values = workerVariables({
        spec,
        directory: target,
        vars: (variable) => tomlValue(wrangler, variable),
        env: process.env,
        stored,
        fail,
      });
      if (store !== "memory" && !stored("ADDON_KEY")) {
        const key = process.env.ADDON_KEY || randomBytes(32).toString("base64");
        if (Buffer.from(key, "base64").length !== 32)
          fail("ADDON_KEY must be 32 random bytes in base64.");
        values.ADDON_KEY = key;
        log(
          `Setting ADDON_KEY as a Worker secret (${process.env.ADDON_KEY ? "from the environment" : "new random key"}; never printed or saved here).`,
        );
      }
      if (Object.keys(values).length) {
        secrets.push(...Object.values(values));
        const file = join(scratch, "secrets.json");
        await writeFile(file, JSON.stringify(values), { mode: 0o600 });
        secretArgs.push("--secrets-file", file);
      }
    }
    const deploy = async (extra) => {
      const result = await wranglerRun(
        [
          "deploy",
          "--config",
          config,
          ...extra,
          ...vars.flatMap((pair) => ["--var", pair]),
        ],
        "wrangler deploy",
      );
      if (result.code !== 0) result.failed();
      return result.output;
    };
    let url = tomlValue(wrangler, "PUBLIC_BASE_URL")?.replace(/\/+$/, "");
    // The add-on does not start with a path, a query or a fragment.
    if (url && !/^https:\/\/[^/?#]+$/.test(url))
      fail(
        "PUBLIC_BASE_URL in wrangler.toml must be an https URL without a path.",
      );
    const output = await deploy(secretArgs);
    if (!url) {
      // The first deploy tells the workers.dev URL; deploy again with it and keep it in wrangler.toml.
      url = new RegExp(`https://${name}\\.[a-z0-9-]+\\.workers\\.dev`).exec(
        output,
      )?.[0];
      if (!url)
        fail(
          `wrangler deploy printed no workers.dev URL for ${name}. Set PUBLIC_BASE_URL under [vars] in wrangler.toml and deploy again.`,
        );
      wrangler = setVar(wrangler, "PUBLIC_BASE_URL", url);
      await writeFile(join(target, "wrangler.toml"), wrangler);
      await writeFile(join(target, config), workerConfig(wrangler, entry));
      log(`Wrote PUBLIC_BASE_URL = "${url}" to wrangler.toml.`);
      await deploy([]);
    }
    log(`Deployed the Worker ${name} to ${url}.`);
    // The first request starts the add-on, which applies the SDK's and the spec's migrations to D1.
    const check = await checkManifest(
      url,
      manifest,
      peer("@apet97/clockify-addon-sdk", target),
    );
    log(check.message);
    if (check.ok) log(`Install it in Clockify by URL: ${check.manifestUrl}`);
    return { directory: target, worker: name, url, database, ...check };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
