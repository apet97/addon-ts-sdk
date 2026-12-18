import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  openSync,
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { parse } from "yaml";
import { pinnedClockifyRef } from "./verify-registry-consumer.mjs";

const client = resolve("../clockify-ts-sdk");
const attestation = "node_modules/.clockify-pair.json";
const packages = { sdk: "wrapper", testkit: "testkit" };
const run = (command, args) =>
  execFileSync(command, args, { cwd: client, stdio: "inherit" });
const git = (...args) =>
  execFileSync("git", args, { cwd: client, encoding: "utf8" }).trim();

function source() {
  if (
    git("rev-parse", "--show-toplevel") !== client ||
    git("status", "--porcelain", "--untracked-files=all")
  )
    throw new Error(
      "Use a clean sibling clockify-ts-sdk checkout with Git metadata.",
    );
  const head = git("rev-parse", "HEAD");
  const workflows = ["ci", "workers-compat"].map((name) =>
    readFileSync(`.github/workflows/${name}.yml`, "utf8"),
  );
  const ref = pinnedClockifyRef(workflows);
  if (head !== ref)
    throw new Error(`Pin both workflow checkouts to clockify-ts-sdk ${head}.`);
  for (const text of workflows) {
    const workflow = parse(text);
    const checkouts = Object.values(workflow.jobs ?? {}).flatMap((job) =>
      (job.steps ?? [])
        .filter(
          (step) =>
            step.with?.repository?.toLowerCase() === "apet97/clockify-ts-sdk",
        )
        .map((step) => ({ job, step })),
    );
    if (
      workflow.env?.CLOCKIFY_TS_SDK_REF !== head ||
      !checkouts.length ||
      checkouts.some(
        ({ job, step }) =>
          !step.uses?.startsWith("actions/checkout@") ||
          step.with.ref !== "${{ env.CLOCKIFY_TS_SDK_REF }}" ||
          Object.hasOwn(job.env ?? {}, "CLOCKIFY_TS_SDK_REF") ||
          Object.hasOwn(step.env ?? {}, "CLOCKIFY_TS_SDK_REF"),
      )
    )
      throw new Error(
        "Use CLOCKIFY_TS_SDK_REF in both checkout steps and every additional Clockify checkout. Remove job or step overrides.",
      );
  }
  for (const [pkg, dir] of Object.entries(packages)) {
    const name = "@apet97/clockify115-" + pkg;
    const linked = join("node_modules", name);
    if (
      !existsSync(linked) ||
      realpathSync(linked) !== join(client, dir) ||
      JSON.parse(readFileSync(join(linked, "package.json"), "utf8")).name !==
        name
    )
      throw new Error(
        `Link ${linked} to ${join(client, dir)} as in the CI workflow.`,
      );
  }
  return head;
}

function digest(tree) {
  const root = join(client, tree);
  if (!existsSync(root) || !lstatSync(root).isDirectory())
    throw new Error(`Missing tree ${tree}`);
  const hash = createHash("sha256");
  let files = 0;
  for (const name of readdirSync(root, { recursive: true }).sort()) {
    const file = join(root, name);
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

try {
  const build = process.argv[2] === "build";
  const head = source();
  const versions = join(client, "wrapper/generated");
  if (
    existsSync(versions) &&
    (!lstatSync(versions).isDirectory() ||
      readdirSync(versions, { withFileTypes: true }).some(
        (file) => !file.isFile() || file.name !== "version.ts",
      ))
  )
    throw new Error(
      "Unexpected generated source under wrapper/generated. Inspect it before rebuilding.",
    );
  if (existsSync(attestation) && !lstatSync(attestation).isFile())
    throw new Error(
      "Expected an attestation file at " +
        attestation +
        ". Inspect it before rebuilding.",
    );
  if (build) {
    rmSync(attestation, { force: true });
    run("make", ["sdk-wrapper-build"]);
    run("npm", ["run", "build", "-w", "@apet97/clockify115-testkit"]);
  }
  const trees = [
    "wrapper/src",
    "wrapper/generated",
    "wrapper/dist",
    "testkit/dist",
  ];
  const proof = JSON.stringify({
    head,
    trees: Object.fromEntries(trees.map((tree) => [tree, digest(tree)])),
  });
  if (source() !== head)
    throw new Error("Clockify source changed during verification.");
  if (build) {
    const tmp = attestation + "." + randomUUID();
    const fd = openSync(tmp, "wx");
    try {
      try {
        writeFileSync(fd, proof);
      } finally {
        closeSync(fd);
      }
      renameSync(tmp, attestation);
    } finally {
      rmSync(tmp, { force: true });
    }
  } else if (!existsSync(attestation))
    throw new Error("No build attestation found for this checkout.");
  else if (readFileSync(attestation, "utf8") !== proof)
    throw new Error(
      "The build does not match the recorded sources and outputs.",
    );
  console.log(`Verified SDK and testkit at ${head}`);
} catch (error) {
  console.error(
    error.message,
    "Correct the sources and links, then run npm run pair:build.",
  );
  process.exitCode = 1;
}
