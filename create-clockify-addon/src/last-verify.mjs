import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, realpathSync, statSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { workflowRunsInvariants } from "./approval.mjs";
import { invariantsTest } from "./e2e.mjs";

/**
 * What the last green `npm run verify` showed, so that `--ready` does not run the same rules and planted bugs again.
 * The record lies in dist, which Git and the formatter leave out. It counts only for the same bytes in every file of
 * the project and in the packages that decide about the result, the same Node and the same day. It saves time and
 * protects nothing: a person who writes the file by hand can also write a rule that is always true.
 */
const recordFile = "dist/verified.json";
const validMs = 24 * 60 * 60 * 1000;
/** Where the processes of a run write what they showed, and the file whose output counts. */
export const shownFile = "CLOCKIFY_VERIFY_SHOWN";
export const shownTest = "CLOCKIFY_VERIFY_TEST";
const keepOutput = new URL("./keep-output.mjs", import.meta.url).href;
/** Their code decides what a rule meets. Another version can have another answer, and so can a new build of this one. */
const packages = [
  "@apet97/clockify-addon-sdk",
  "@apet97/clockify115-sdk",
  "@apet97/clockify115-testkit",
  "create-clockify-addon",
];
/**
 * What a run leaves behind. A build in dist counts, because a test can read it. Only the folder coverage at the top is a
 * report: src/coverage is code.
 */
const leftovers =
  /^coverage$|(?:^|\/)(?:node_modules|\.git|\.wrangler[^/]*|\.planted-[^/]*|\.workflow-invariants-[^/]*|[^/]*\.sqlite[^/]*)$/;
/** This record and the one of the workflow. No test reads them. */
const records = [recordFile, "workflow/verified.json"];

/** The files below a folder, sorted, without the parts that `leftOut` names. */
async function filesBelow(root, leftOut, folder = "") {
  const entries = await readdir(join(root, folder), { withFileTypes: true });
  const found = [];
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const name = folder ? `${folder}/${entry.name}` : entry.name;
    if (leftOut.test(name)) continue;
    if (entry.isDirectory())
      found.push(...(await filesBelow(root, leftOut, name)));
    else if (statSync(join(root, name)).isDirectory())
      throw new Error(`${name} links to a folder.`);
    else found.push(name);
  }
  return found;
}

/** Where a package lies that the project imports, as Node looks it up. */
function packageFolder(name, directory) {
  for (let folder = directory; ; folder = dirname(folder)) {
    const place = join(folder, "node_modules", name);
    if (existsSync(place)) return realpathSync(place);
    if (folder === dirname(folder)) return undefined;
  }
}

/**
 * A digest of all that decides how the tests of the project end. Undefined when a file cannot be read or a folder is a
 * link, so in doubt there is no record.
 */
const stateOf = (directory) => digestOf(directory).catch(() => undefined);

async function digestOf(directory) {
  const hash = createHash("sha256");
  const add = (...parts) => {
    // The length keeps apart where one part ends and the next one starts.
    for (const part of parts) hash.update(`${part.length}:`).update(part);
  };
  add(
    realpathSync(directory),
    process.version,
    process.env.TZ ?? "",
    process.env.CLOCKIFY_TEST_POSTGRES_URL ?? "",
  );
  // npm writes it at each install, so it stands for the versions of all other packages.
  add(
    await readFile(
      join(directory, "node_modules/.package-lock.json"),
      "utf8",
    ).catch(() => ""),
  );
  for (const name of await filesBelow(directory, leftovers))
    if (!records.includes(name))
      add(name, await readFile(join(directory, name)));
  for (const name of packages) {
    const folder = packageFolder(name, directory);
    add(name, folder ?? "");
    if (folder)
      for (const file of await filesBelow(
        folder,
        // A hidden folder is no code of a package: in a checkout of the kit, other tests write there.
        /(?:^|\/)(?:node_modules|\.[^/]+)$/,
      ))
        add(file, await readFile(join(folder, file)));
  }
  return hash.digest("hex");
}

/** The last line of a red run. Agents read the output through `tail`, and the first error stands far above it. */
const notDone = (step) =>
  `The add-on is not done: npm run verify failed${step ? ` at ${step}, and no check after it ran` : ""}. Repair the first error${step ? ` of ${step}` : ""}, then run npm run format and npm run verify, until it passes.`;

/**
 * Run the checks of `npm run verify` and keep what they showed when all passed and no file changed meanwhile. Returns
 * the exit code.
 */
export async function verifyProject(directory) {
  const record = join(directory, recordFile);
  await rm(record, { force: true });
  const scratch = await mkdtemp(join(tmpdir(), "clockify-verify-"));
  try {
    const shown = join(scratch, "shown.jsonl");
    const before = await stateOf(directory);
    const code = await new Promise((done, failed) => {
      const child = spawn("npm", ["run", "verify:steps"], {
        cwd: directory,
        stdio: "inherit",
        env: {
          ...process.env,
          NODE_TEST_CONTEXT: undefined,
          CLOCKIFY_VERIFY_STEP: undefined,
          // The script that this process belongs to is no check.
          npm_lifecycle_event: undefined,
          [shownFile]: shown,
          [shownTest]: join(realpathSync(directory), invariantsTest),
          NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${keepOutput}`]
            .filter(Boolean)
            .join(" "),
        },
      });
      child.once("error", failed);
      child.once("close", (status) => done(status ?? 1));
    });
    const lines = await readFile(shown, "utf8").catch(() => "");
    const { step, ...parts } = Object.assign(
      {},
      ...lines
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
    );
    if (code !== 0) {
      console.error(notDone(step));
      return code;
    }
    // In the workflow the invariants test skips, because the workflow runs the approved rules itself.
    if (workflowRunsInvariants in process.env) return 0;
    if (before && before === (await stateOf(directory))) {
      await mkdir(dirname(record), { recursive: true });
      await writeFile(
        record,
        JSON.stringify(
          { state: before, at: new Date().toISOString(), ...parts },
          null,
          2,
        ) + "\n",
      );
    }
    return 0;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/**
 * What the last green `npm run verify` showed about the project as it is now: `rules`, the output of the invariants
 * test, and `planted`, the verdict when the run tried every bug. Undefined when anything is different or in doubt.
 */
export async function lastVerify(directory) {
  let record;
  try {
    record = JSON.parse(await readFile(join(directory, recordFile), "utf8"));
  } catch {
    return undefined;
  }
  const age = Date.now() - Date.parse(record?.at);
  if (!(age >= 0 && age < validMs)) return undefined;
  if (!record.state || record.state !== (await stateOf(directory)))
    return undefined;
  const { rules, planted } = record;
  return {
    ...(typeof rules === "string" && { rules }),
    ...(planted?.ok === true &&
      typeof planted.message === "string" && { planted }),
  };
}
