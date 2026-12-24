import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, delimiter, join, relative, resolve } from "node:path";
import { approvalFinding, read, unapproved } from "./approval.mjs";
import { peer } from "./compile.mjs";
import { hideSecrets } from "./host.mjs";
import { openQuestions } from "./open-questions.mjs";
import { workerVariables } from "./outside.mjs";
import { run } from "./project-tools.mjs";
import { placeholderKey } from "./spec-rules.mjs";
import { refuse } from "./schema.mjs";
import { ownMigrations } from "./stored-tables.mjs";
import { counted } from "./text.mjs";
import { bundleAddon, tail, workerConfig } from "./workflow.mjs";
import {
  liveConfig,
  placeholderD1,
  sharedWithLive,
  testConfigSteps,
  tomlText,
  withWorkerVar,
  workerVar,
} from "./wrangler-toml.mjs";

const deployFolder = "dist/deploy";
const developerOrigin = "https://developer.clockify.me";
const nodeRecipe =
  "npm run deploy deploys Cloudflare Workers projects. For a Node project, follow the Node recipe in docs/guides/deployment-and-operations.md.";
const encryptionGuide =
  "https://github.com/apet97/addon-ts-sdk/blob/main/docs/guides/installation-and-storage.md#encryption";

const fail = (reason) => refuse("E_DEPLOY", "deploy", reason);

/** The JSON list that a `wrangler` command with --json prints, which can start with other lines, or undefined. */
function readList({ code, stdout }) {
  if (code !== 0) return undefined;
  try {
    return JSON.parse(stdout.slice(stdout.search(/^\[/m)));
  } catch {
    return undefined;
  }
}

/** The rows of `wrangler d1 execute --json`, or undefined without a readable answer. */
function readRows(result) {
  const rows = readList(result)?.[0]?.results;
  return Array.isArray(rows) ? rows : undefined;
}

async function hasMigrations(target) {
  const names = await readdir(join(target, "migrations")).catch(() => []);
  return names.some((name) => name.endsWith(".sql"));
}

/**
 * Refuses a new random ADDON_KEY while the database has installations: their tokens are encrypted with the key of
 * another Worker, or of this one before somebody deleted it, and a new key opens none of them.
 */
async function requireNoInstallations({ name, database, file, query }) {
  // A test Worker has a copy of the live rows, or rows of its own that nobody misses. With the live key it would run the
  // jobs of the copy in the workspaces of the customers.
  const way = `Nothing was deployed. ${
    file === liveConfig
      ? `If ADDON_KEY is in a Worker with another name, put that name back in ${file}. Otherwise give the present key in the environment variable ADDON_KEY.`
      : "For this test deployment, give a new key in the environment variable ADDON_KEY, such as one from openssl rand -base64 32. Never give the live key: a copy of the live database must reach no workspace."
  }`;
  if (!database)
    fail(
      `The Worker ${name} has no ADDON_KEY, and this command finds no database_name in ${file}, so it cannot tell whether installations use another key. ${way}`,
    );
  const found = await query(
    "SELECT COUNT(*) AS installations FROM clockify_installations",
  );
  // The first request of a new add-on makes the table.
  if (
    found.code !== 0 &&
    /no such table: clockify_installations/.test(found.output)
  )
    return;
  const count = readRows(found)?.[0]?.installations;
  if (!Number.isInteger(count))
    found.failed(
      `, so nobody knows whether the D1 database ${database} has installations that use another ADDON_KEY. ${way}`,
    );
  if (count)
    fail(
      `The D1 database ${database} has ${counted(count, "installation")}, but the Worker ${name} has no ADDON_KEY. A new key cannot open their stored tokens. ${way}`,
    );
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
 * named in wrangler.toml, or in `config`, the file of a test deployment, which must share no name, database or address
 * with it. It refuses a spec with an open question, runs `npm run verify` and refuses an
 * approval that does not cover the files (these two skipped only with `force`), says when nobody has
 * approved the proposal, creates the D1 database
 * on the first deploy and writes its ID to wrangler.toml, applies migrations/ when the project has one,
 * sets ADDON_KEY as a Worker secret when the Worker has none, deploys the bundle and checks that the
 * deployed /manifest answers 200 and validates. It never prints a secret.
 */
export async function deployAddon({
  directory = ".",
  force = false,
  config = liveConfig,
  log = () => {},
} = {}) {
  const target = resolve(directory);
  const file = relative(target, resolve(target, config));
  const pkg = JSON.parse((await read(target, "package.json")) ?? "null");
  if (!pkg?.clockifyAddon) fail(`No spec project in ${target}. ${nodeRecipe}`);
  const { runtime, store } = pkg.clockifyAddon;
  if (runtime !== "worker") fail(nodeRecipe);
  const manifest = JSON.parse((await read(target, "manifest.json")) ?? "{}");
  if (!manifest.key || manifest.key === placeholderKey)
    fail(
      "Set key in addon.spec.json to the add-on's own key and run npm run regenerate. Clockify tells add-ons apart by key.",
    );
  let wrangler = await read(target, file);
  if (file !== liveConfig) {
    if (basename(file) !== file)
      fail(`--config ${config} must be a file beside ${liveConfig}.`);
    const live = (await read(target, liveConfig)) ?? "";
    if (wrangler === undefined) fail(testConfigSteps(file, live));
    const shared = sharedWithLive(live, wrangler);
    if (shared.length)
      fail(
        `${file} has ${shared.join(" and ")} of ${liveConfig}, so this deploy would change the live add-on. Nothing was deployed. ${testConfigSteps(file, live)}`,
      );
  }
  const name = wrangler && tomlText(wrangler, "name");
  if (!name) fail(`${file} must name the Worker (name = ...).`);

  const variable = (key) =>
    workerVar(wrangler, key, () =>
      fail(
        `${file} sets ${key} in a form that this command cannot read. Nothing was deployed. Write it on a line of its own under [vars]: ${key} = "<value>".`,
      ),
    );
  // Read before the first change: a value that counts as missing would deploy the add-on for another Clockify.
  const parentOrigin = variable("CLOCKIFY_PARENT_ORIGIN");
  let url = variable("PUBLIC_BASE_URL")?.replace(/\/+$/, "");
  // The add-on does not start with a path, a query or a fragment.
  if (url && !/^https:\/\/[^/?#]+$/.test(url))
    fail(`PUBLIC_BASE_URL in ${file} must be an https URL without a path.`);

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
  // Wrangler reads wrangler.toml by itself. The account and the ID of the database can be other ones in another file.
  const own = file === liveConfig ? [] : ["--config", file];
  const wranglerRun = async (args, what, from = own) => {
    const result = await run("wrangler", [...args, ...from], target, { env });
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

  // D1: reuse the database named in the file, or create it, and keep its ID there.
  const database = wrangler && tomlText(wrangler, "database_name");
  const query = (sql) =>
    wranglerRun(
      ["d1", "execute", database, "--remote", "--json", "--command", sql],
      "wrangler d1 execute",
    );
  if (database && spec.migrations && !wrangler.includes(placeholderD1)) {
    const found = await query(
      `SELECT version, digest FROM clockify_migration_digests WHERE namespace = 'addon:${manifest.key.replaceAll("'", "''")}'`,
    );
    // Without an answer, as before the first request, the add-on still checks them when it starts.
    const rows = readRows(found) ?? [];
    const changed = await changedMigration({
      key: manifest.key,
      spec,
      rows,
      target,
    });
    if (changed) fail(`${changed} Nothing was deployed.`);
  }
  if (database && wrangler.includes(placeholderD1)) {
    // d1 info would take the placeholder in the file for the ID of the database, and find nothing.
    const listed = await wranglerRun(
      ["d1", "list", "--json"],
      "wrangler d1 list",
    );
    const databases = readList(listed) ?? listed.failed();
    let id = databases.find((item) => item.name === database)?.uuid;
    if (!id) {
      const created = await wranglerRun(
        ["d1", "create", database],
        `wrangler d1 create ${database}`,
      );
      id =
        created.code === 0 &&
        /database_id["\s=:]+"([0-9a-f-]{36})"/.exec(created.output)?.[1];
      if (!id) created.failed();
      log(
        `Created the D1 database ${database} (${id}). It has no jurisdiction, such as the EU, and Cloudflare cannot add one later.`,
      );
    } else log(`Using the D1 database ${database} (${id}).`);
    wrangler = wrangler.replace(placeholderD1, id);
    await writeFile(join(target, file), wrangler);
    log(`Wrote its database_id to ${file}.`);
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
  const built = join(deployFolder, "wrangler.toml");
  await writeFile(join(target, built), workerConfig(wrangler, entry));
  log(`Built ${deployFolder}/${entry}.`);

  // Without a parent origin in wrangler.toml, the add-on is for a developer workspace.
  const vars = [];
  if (!parentOrigin) {
    vars.push(
      `CLOCKIFY_PARENT_ORIGIN:${developerOrigin}`,
      "DEVELOPER_MODE:true",
    );
    log(
      `Deploying for a developer workspace (${developerOrigin}), because ${file} sets no CLOCKIFY_PARENT_ORIGIN under [vars].`,
    );
  }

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
        file,
        vars: variable,
        env: process.env,
        stored,
        fail,
      });
      if (store !== "memory" && !stored("ADDON_KEY")) {
        const given = process.env.ADDON_KEY;
        if (!given)
          await requireNoInstallations({ name, database, file, query });
        const key = given || randomBytes(32).toString("base64");
        if (Buffer.from(key, "base64").length !== 32)
          fail("ADDON_KEY must be 32 random bytes in base64.");
        values.ADDON_KEY = key;
        log(
          `Setting ADDON_KEY as a Worker secret (${given ? "from the environment" : "new random key"}; never printed or saved here).`,
        );
        if (!given)
          log(
            `This key exists only in the Worker ${name}, and nobody can read it there. To hold a copy, change to a key of your own: ${encryptionGuide}`,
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
          built,
          ...extra,
          ...vars.flatMap((pair) => ["--var", pair]),
        ],
        "wrangler deploy",
        [],
      );
      if (result.code !== 0) result.failed();
      return result.output;
    };
    const output = await deploy(secretArgs);
    if (!url) {
      // The first deploy tells the workers.dev URL; deploy again with it and keep it in the file.
      url = new RegExp(`https://${name}\\.[a-z0-9-]+\\.workers\\.dev`).exec(
        output,
      )?.[0];
      if (!url)
        fail(
          `wrangler deploy printed no workers.dev URL for ${name}. Set PUBLIC_BASE_URL under [vars] in ${file} and deploy again.`,
        );
      wrangler = withWorkerVar(wrangler, "PUBLIC_BASE_URL", url);
      await writeFile(join(target, file), wrangler);
      await writeFile(join(target, built), workerConfig(wrangler, entry));
      log(`Wrote PUBLIC_BASE_URL = "${url}" to ${file}.`);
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
