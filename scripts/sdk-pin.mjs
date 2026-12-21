// The clockify-ts-sdk commit this repository is built against lives in one file,
// .clockify-ts-sdk-ref. Both CI workflows read it, pair:build and pair:check read it,
// and `npm run pin:sdk` writes it from the paired checkout.
//
// Merge rule: locally the pin must be an ancestor of, or equal to, the paired
// clockify-ts-sdk HEAD; CI checks out exactly the pin. A branch that did not move the
// pin therefore stays valid after the SDK merges ahead of it. When two branches both
// moved it, the merge driver below resolves the pin without an edit: to the newer of
// the two when one contains the other, else to the paired HEAD when it contains both
// (the SDK branches were merged first). Otherwise it leaves a conflict. `merge=ours`
// was rejected: it can keep the older commit and silently drop the other branch's SDK.
//
//   node scripts/sdk-pin.mjs set                  (npm run pin:sdk)
//   node scripts/sdk-pin.mjs merge %O %A %B       (git merge driver, installed by pin:sdk and pair:build)
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const PIN_FILE = ".clockify-ts-sdk-ref";
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const clientRoot = resolve(repoRoot, "../clockify-ts-sdk");
const COMMIT = /^[0-9a-f]{40}$/;
const DRIVER = "clockify-ts-sdk-ref";

/** Read one 40-character commit from pin text. */
export function parsePin(text) {
  const ref = String(text ?? "").trim();
  if (!COMMIT.test(ref))
    throw new Error(
      `${PIN_FILE} must hold one 40-character clockify-ts-sdk commit. Run npm run pin:sdk.`,
    );
  return ref;
}

export function readPin(root = repoRoot) {
  const file = join(root, PIN_FILE);
  if (!existsSync(file))
    throw new Error(`Missing ${PIN_FILE}. Run npm run pin:sdk.`);
  return parsePin(readFileSync(file, "utf8"));
}

const git = (cwd, ...args) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

/** Whether `ancestor` is an ancestor of, or equal to, `commit` in the clockify-ts-sdk checkout. */
export function contains(client, commit, ancestor) {
  try {
    git(client, "merge-base", "--is-ancestor", ancestor, commit);
    return true;
  } catch (error) {
    if (error.status === 1) return false;
    throw new Error(
      `clockify-ts-sdk does not know commit ${ancestor}. Fetch it, or run npm run pin:sdk.`,
      { cause: error },
    );
  }
}

/** The pin must be the paired HEAD or one of its ancestors. */
export function checkPairedPin(head, client = clientRoot, root = repoRoot) {
  const pin = readPin(root);
  if (pin !== head && !contains(client, head, pin))
    throw new Error(
      `${PIN_FILE} names clockify-ts-sdk ${pin}, which is not ${head} or one of its ancestors. ` +
        "Check out a clockify-ts-sdk commit that contains the pin, or run npm run pin:sdk.",
    );
  return pin;
}

/** Register the merge driver for the pin file in this clone's Git config. */
export function installMergeDriver(root = repoRoot) {
  const want = `node scripts/sdk-pin.mjs merge %O %A %B`;
  let have = "";
  try {
    have = git(root, "config", "--get", `merge.${DRIVER}.driver`);
  } catch {
    // Not configured yet.
  }
  if (have === want) return false;
  git(
    root,
    "config",
    `merge.${DRIVER}.name`,
    "clockify-ts-sdk pin: newest commit contained by the paired checkout",
  );
  git(root, "config", `merge.${DRIVER}.driver`, want);
  return true;
}

/** Resolve two pins that both moved. Returns the merged pin, or undefined for a conflict. */
export function mergePins(ours, theirs, client = clientRoot) {
  if (ours === theirs) return ours;
  if (contains(client, theirs, ours)) return theirs;
  if (contains(client, ours, theirs)) return ours;
  const head = git(client, "rev-parse", "HEAD");
  if (contains(client, head, ours) && contains(client, head, theirs))
    return head;
}

function main([command, ...args]) {
  if (command === "set") {
    if (!existsSync(join(clientRoot, ".git")))
      throw new Error(`No clockify-ts-sdk checkout at ${clientRoot}.`);
    if (git(clientRoot, "status", "--porcelain", "--untracked-files=all"))
      throw new Error(
        "Commit the clockify-ts-sdk changes first: the pin names a commit.",
      );
    const head = git(clientRoot, "rev-parse", "HEAD");
    const file = join(repoRoot, PIN_FILE);
    const before = existsSync(file)
      ? readFileSync(file, "utf8").trim()
      : "(none)";
    writeFileSync(file, head + "\n");
    installMergeDriver();
    console.log(`${PIN_FILE}: ${before} -> ${head}`);
    return;
  }
  if (command === "merge" && args.length === 3) {
    const [, ours, theirs] = args;
    const merged = mergePins(
      parsePin(readFileSync(ours, "utf8")),
      parsePin(readFileSync(theirs, "utf8")),
    );
    if (!merged) {
      console.error(
        `${PIN_FILE}: neither pin contains the other and the paired clockify-ts-sdk HEAD does not contain both. ` +
          "Merge clockify-ts-sdk first, then run npm run pin:sdk.",
      );
      process.exitCode = 1;
      return;
    }
    writeFileSync(ours, merged + "\n");
    return;
  }
  console.error(
    "Usage: node scripts/sdk-pin.mjs set | merge <base> <ours> <theirs>",
  );
  process.exitCode = 2;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
