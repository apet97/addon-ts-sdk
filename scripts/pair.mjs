// This repository and the clockify-ts-sdk checkout it builds against. scripts/sdk-pin.mjs says
// which checkout that is.
//
//   node scripts/pair.mjs setup    (npm run local:setup) make the SDK and testkit importable
//   node scripts/pair.mjs linked   (npm run build) fail early when they are not
//   node scripts/pair.mjs build    (npm run pair:build) rebuild the paired checkout and record it;
//                                  in the fetched mode, do what setup does
//   node scripts/pair.mjs check    (npm run pair:check) check the checkout, the links and the
//                                  build record without a repair
//
// setup, build and check print the mode.
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  openSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, normalize, relative } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse } from "yaml";
import {
  PIN_FILE,
  checkPairedPin,
  installMergeDriver,
  locateSdk,
  readPin,
} from "./sdk-pin.mjs";

const root = process.cwd();
const SDK_URL = "https://github.com/apet97/clockify-ts-sdk";
const PACKAGES = {
  "@apet97/clockify115-sdk": "wrapper",
  "@apet97/clockify115-testkit": "testkit",
};
// A build record holds the commit and a hash of each of these folders.
const TREES = [
  "wrapper/src",
  "wrapper/generated",
  "wrapper/dist",
  "testkit/dist",
];

const run = (cwd, command, ...args) => {
  console.log(
    `\n> (${relative(root, cwd) || "."}) ${command} ${args.join(" ")}`,
  );
  execFileSync(command, args, { cwd, stdio: "inherit" });
};
// A check must not change the checkout: git status would otherwise refresh the index file.
const git = (cwd, ...args) =>
  execFileSync("git", ["--no-optional-locks", ...args], {
    cwd,
    encoding: "utf8",
  }).trim();

const environmentFile = /GITHUB_ENV|github\s*(?:\.\s*env\b|\[\s*'env'\s*\])/i;

// A CI job gets the SDK as a fresh clone does. It restores .sdk/ from a cache keyed on the
// runner OS and the pin, runs local:setup, and saves the cache when the key was new.
const CACHE = "addon-ts-sdk/.sdk";
const RESTORE = {
  id: "sdk-cache",
  uses: "actions/cache/restore",
  with: {
    path: CACHE,
    key: `clockify-sdk-\${{ runner.os }}-\${{ hashFiles('addon-ts-sdk/${PIN_FILE}') }}`,
  },
};
const SAVE = {
  if: "steps.sdk-cache.outputs.cache-hit != 'true'",
  uses: "actions/cache/save",
  with: {
    path: CACHE,
    key: "${{ steps.sdk-cache.outputs.cache-primary-key }}",
  },
};
const SETUP = /^\s*npm run local:setup\s*$/m;

/** Whether the step is `wanted`, under any name and at any version of its action. */
function isStep(step, { uses: action, ...fields }) {
  const { name, uses, ...rest } = step;
  return (
    (name === undefined || typeof name === "string") &&
    typeof uses === "string" &&
    uses.split("@")[0] === action &&
    isDeepStrictEqual(rest, fields)
  );
}

function usesLocalSetup(workflow) {
  // The pin and the place of the checkout have one source each: the pin file and locateSdk().
  if (/CLOCKIFY_TS_SDK_(REF|DIR)/i.test(JSON.stringify(workflow ?? null)))
    return false;
  const jobs = Object.values(workflow?.jobs ?? {});
  return (
    jobs.length > 0 &&
    jobs.every((job) => {
      if (!job || !Array.isArray(job.steps)) return false;
      // The steps of a job seen so far: 1 after the restore, 2 after the setup, 3 after the save.
      let seen = 0;
      for (const step of job.steps) {
        if (!step || typeof step !== "object") return false;
        const { repository = "", path = "" } = step.with ?? {};
        if (typeof repository !== "string") return false;
        // A checkout beside this one would switch the setup to the paired mode, off the pin.
        if (
          repository.toLowerCase() === "apet97/clockify-ts-sdk" ||
          (typeof step.uses === "string" &&
            step.uses.toLowerCase().startsWith("actions/checkout@") &&
            (typeof path !== "string" ||
              normalize(path).replace(/\/$/, "") === "clockify-ts-sdk"))
        )
          return false;
        const order = [
          isStep(step, RESTORE),
          SETUP.test(step.run),
          isStep(step, SAVE),
        ].indexOf(true);
        if (order === seen) seen++;
        else if (order !== -1) return false;
        // Before the setup, a write to the environment file could name another checkout.
        else if (seen < 2 && environmentFile.test(step.run)) return false;
      }
      return seen === 3;
    })
  );
}

/** The HEAD of a clean checkout that has its own Git metadata. */
function cleanHead(dir) {
  const dirty =
    existsSync(join(dir, ".git")) &&
    git(dir, "rev-parse", "--show-toplevel") === realpathSync(dir)
      ? git(dir, "status", "--porcelain", "--untracked-files=all")
      : "no Git checkout";
  if (dirty)
    throw new Error(
      `Use a clean clockify-ts-sdk checkout with Git metadata at ${dir} (found: ${dirty.split("\n").slice(0, 3).join("; ")}).`,
    );
  return git(dir, "rev-parse", "HEAD");
}

/** The HEAD of the checkout, when its commit, the workflows and the links are as its mode requires. */
function source(sdk) {
  const head = cleanHead(sdk.dir);
  // A paired checkout may be ahead of the pin. A fetched one is the pin.
  if (sdk.mode === "paired") checkPairedPin(head, sdk.dir, root);
  else if (head !== readPin(root))
    throw new Error(
      `The fetched clockify-ts-sdk is at ${head}, not at the pin ${readPin(root)}.`,
    );
  for (const name of ["ci", "workers-compat"]) {
    const text = readFileSync(
      join(root, `.github/workflows/${name}.yml`),
      "utf8",
    );
    if (!usesLocalSetup(parse(text)))
      throw new Error(
        `In each job of ${name}.yml, restore the SDK cache (id sdk-cache, keyed on the runner OS and ${PIN_FILE}), run npm run local:setup and save the cache, as scripts/pair.mjs expects. Remove a checkout of clockify-ts-sdk, CLOCKIFY_TS_SDK_DIR and an earlier write to the environment file.`,
      );
  }
  for (const [name, folder] of Object.entries(PACKAGES)) {
    const linked = join(root, "node_modules", name);
    const target = join(sdk.dir, folder);
    if (
      !existsSync(linked) ||
      realpathSync(linked) !== realpathSync(target) ||
      JSON.parse(readFileSync(join(linked, "package.json"), "utf8")).name !==
        name
    )
      throw new Error(
        `node_modules/${name} is not a link to ${target}. Run npm run local:setup.`,
      );
  }
  return head;
}

function digest(dir, tree) {
  const folder = join(dir, tree);
  if (!existsSync(folder) || !lstatSync(folder).isDirectory())
    throw new Error(`Missing tree ${tree}`);
  const hash = createHash("sha256");
  let files = 0;
  for (const name of readdirSync(folder, { recursive: true }).sort()) {
    const file = join(folder, name);
    const info = lstatSync(file);
    if (info.isDirectory()) continue;
    if (!info.isFile())
      throw new Error(`Unexpected build entry in ${tree}: ${name}`);
    hash.update(name + "\0" + info.size + "\0").update(readFileSync(file));
    files++;
  }
  if (!files) throw new Error(`Empty build tree ${tree}`);
  return hash.digest("hex");
}

/** What a build record holds: the commit, and the sources and outputs built from it. */
const proofOf = (dir, head) =>
  JSON.stringify({
    head,
    trees: Object.fromEntries(TREES.map((tree) => [tree, digest(dir, tree)])),
  });

/** Whether the build record holds the present commit, sources and outputs. */
function isRecorded(sdk) {
  try {
    const proof = proofOf(sdk.dir, git(sdk.dir, "rev-parse", "HEAD"));
    return readFileSync(sdk.record, "utf8") === proof;
  } catch {
    return false;
  }
}

/** Install and build both packages with the commands of the SDK repository. */
function buildSdk(dir) {
  if (!existsSync(join(dir, "node_modules"))) run(dir, "npm", "ci");
  run(dir, "make", "sdk-wrapper-build");
  run(dir, "npm", "run", "build", "-w", "@apet97/clockify115-testkit");
}

/** Why the fetched SDK must be fetched and built again. Undefined when it is current. */
function staleFetch(sdk, pin) {
  if (!existsSync(dirname(sdk.record))) return "it is not there";
  try {
    if (cleanHead(sdk.dir) !== pin) return "its checkout is not at the pin";
    if (readFileSync(sdk.record, "utf8") !== proofOf(sdk.dir, pin))
      return "its files do not match its build record";
  } catch (error) {
    return error.message;
  }
}

/**
 * Fetch exactly the pin and build it in a temporary folder, then rename the folder. So
 * .sdk/<pin>/ exists only with a complete build and its record, wherever a run stops.
 */
function fetchSdk(sdk, pin) {
  const home = dirname(sdk.record);
  const temporary = join(dirname(home), "tmp-" + randomUUID());
  const checkout = join(temporary, basename(sdk.dir));
  rmSync(home, { recursive: true, force: true });
  mkdirSync(checkout, { recursive: true });
  try {
    run(checkout, "git", "init", "-q");
    run(checkout, "git", "fetch", "-q", "--depth", "1", SDK_URL, pin);
    run(checkout, "git", "checkout", "-q", "--detach", "FETCH_HEAD");
    buildSdk(checkout);
    writeFileSync(
      join(temporary, basename(sdk.record)),
      proofOf(checkout, cleanHead(checkout)),
    );
    renameSync(temporary, home);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

/** Point node_modules at both packages of the checkout. A link that resolves there stays. */
function link(sdk) {
  for (const [name, folder] of Object.entries(PACKAGES)) {
    const path = join(root, "node_modules", name);
    const target = join(sdk.dir, folder);
    if (existsSync(path) && realpathSync(path) === realpathSync(target))
      continue;
    rmSync(path, { recursive: true, force: true });
    mkdirSync(dirname(path), { recursive: true });
    symlinkSync(relative(dirname(path), target), path);
    console.log(`Linked node_modules/${name} -> ${relative(root, target)}`);
  }
}

/**
 * Make both packages importable from the checkout. Change only what is not current. False when it links a build that no
 * record knows: a build takes minutes, and npm ci removes the record, so it does not build again by itself.
 */
function setup(sdk) {
  let known = true;
  if (!existsSync(join(root, "node_modules")))
    throw new Error(
      "Run npm ci first: local:setup links the Clockify SDK into node_modules.",
    );
  if (sdk.mode === "fetched") {
    const pin = readPin(root);
    const store = join(root, ".sdk");
    // Only the build of the pin belongs here. The rest is the build of an earlier pin, or a run that stopped.
    for (const name of existsSync(store) ? readdirSync(store) : []) {
      if (name === pin) continue;
      rmSync(join(store, name), { recursive: true, force: true });
      console.log(`Removed the stale .sdk/${name}`);
    }
    const stale = staleFetch(sdk, pin);
    if (stale) {
      console.log(`Fetching and building ${SDK_URL} at ${pin}: ${stale}.`);
      fetchSdk(sdk, pin);
    } else console.log("Its build is current.");
  } else {
    checkPairedPin(git(sdk.dir, "rev-parse", "HEAD"), sdk.dir, root);
    if (
      Object.values(PACKAGES).some(
        (folder) => !existsSync(join(sdk.dir, folder, "dist")),
      )
    )
      buildSdk(sdk.dir);
    else known = isRecorded(sdk);
  }
  link(sdk);
  return known;
}

/** `npm run build` needs both packages. Say how to get them when they are missing. */
function linked() {
  const missing = Object.keys(PACKAGES).filter(
    (name) => !existsSync(join(root, "node_modules", name, "package.json")),
  );
  if (missing.length)
    throw new Error(
      `Missing from node_modules: ${missing.join(", ")}. Run npm ci, then npm run local:setup: it fetches, builds and links the Clockify SDK and testkit (README, "Build your first add-on").`,
    );
}

/** Check the checkout against its build record. With `build`, rebuild it and write the record first. */
function attest(sdk, build) {
  const head = source(sdk);
  const versions = join(sdk.dir, "wrapper/generated");
  const committed = new Set(
    git(sdk.dir, "ls-files", "--", "wrapper/generated")
      .split("\n")
      .filter(Boolean)
      .map((file) => file.slice("wrapper/generated/".length)),
  );
  if (
    existsSync(versions) &&
    (!lstatSync(versions).isDirectory() ||
      readdirSync(versions, { withFileTypes: true }).some(
        (file) =>
          !file.isFile() ||
          (file.name !== "version.ts" && !committed.has(file.name)),
      ))
  )
    throw new Error(
      "Unexpected generated source under wrapper/generated. Inspect it before rebuilding.",
    );
  const prior = lstatSync(sdk.record, { throwIfNoEntry: false });
  if (prior && !prior.isFile())
    throw new Error(
      `Expected an attestation file at ${relative(root, sdk.record)}. Inspect it before rebuilding.`,
    );
  if (build) {
    if (existsSync(join(root, ".git"))) installMergeDriver(root);
    rmSync(sdk.record, { force: true });
    buildSdk(sdk.dir);
  }
  const proof = proofOf(sdk.dir, head);
  if (source(sdk) !== head)
    throw new Error("Clockify source changed during verification.");
  if (build) {
    const tmp = sdk.record + "." + randomUUID();
    const fd = openSync(tmp, "wx");
    try {
      try {
        writeFileSync(fd, proof);
      } finally {
        closeSync(fd);
      }
      renameSync(tmp, sdk.record);
    } finally {
      rmSync(tmp, { force: true });
    }
  } else if (!existsSync(sdk.record))
    throw new Error("No build attestation found for this checkout.");
  else if (readFileSync(sdk.record, "utf8") !== proof)
    throw new Error(
      "The build does not match the recorded sources and outputs.",
    );
  console.log(`Verified SDK and testkit at ${head}`);
}

const command = process.argv[2];
const attesting = command === "build" || command === "check";
try {
  if (command === "linked") linked();
  else if (command !== "setup" && !attesting)
    throw new Error("Usage: node scripts/pair.mjs setup|linked|build|check");
  else {
    const sdk = locateSdk(root);
    console.log(
      `Clockify SDK: ${sdk.mode} mode, because ${sdk.why}. Its checkout is ${relative(root, sdk.dir)}.`,
    );
    // The fetched checkout is built only by the setup, so there pair:build repairs as the setup does.
    const fetched = sdk.mode === "fetched";
    const known =
      command === "setup" || (command === "build" && fetched)
        ? setup(sdk)
        : undefined;
    if (attesting) attest(sdk, command === "build" && !fetched);
    else
      console.log(
        (known
          ? "Ready. Run npm run build."
          : "Not ready: no record says that the build of clockify-ts-sdk is current. Run npm run pair:build, then npm run build. Skip pair:build only when clockify-ts-sdk did not change since you built it.") +
          ' Then create an add-on next to this checkout (its node_modules links to this one, so skip npm install):\n  npm run local:new -- ../my-addon --request "<what the add-on should do>"',
      );
  }
} catch (error) {
  console.error(
    error.message,
    ...(attesting
      ? ["Correct the sources and links, then run npm run pair:build."]
      : []),
  );
  process.exitCode = 1;
}
