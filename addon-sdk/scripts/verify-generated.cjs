const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const rootDir = path.join(__dirname, "..");
const committedDir = path.join(rootDir, "src", "clockify", "generated");
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "clockify-addon-generated-"));
const tempGeneratedDir = path.join(tempRoot, "generated");

function listFiles(dir) {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        return listFiles(fullPath).map((child) => path.join(entry.name, child));
      }
      return [entry.name];
    })
    .sort();
}

function sameList(a, b) {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

try {
  const generator = path.join(__dirname, "generate-clockify-manifest.ts");
  const generated = spawnSync(
    process.execPath,
    ["--import", "tsx", generator, "--out-dir", tempGeneratedDir],
    {
      cwd: rootDir,
      encoding: "utf8",
      stdio: "inherit",
    },
  );

  if (generated.status !== 0) {
    throw (
      generated.error ?? new Error(`Generator failed (${generated.signal ?? generated.status}).`)
    );
  }

  const committedFiles = listFiles(committedDir);
  const generatedFiles = listFiles(tempGeneratedDir);
  let drift = false;

  if (!sameList(committedFiles, generatedFiles)) {
    console.error("Generated file set is out of sync with the schemas.");
    console.error(`Committed: ${committedFiles.join(", ")}`);
    console.error(`Fresh: ${generatedFiles.join(", ")}`);
    drift = true;
  }

  const generatedSet = new Set(generatedFiles);
  for (const file of committedFiles) {
    if (!generatedSet.has(file)) continue;
    const committed = fs.readFileSync(path.join(committedDir, file), "utf8");
    const fresh = fs.readFileSync(path.join(tempGeneratedDir, file), "utf8");
    if (committed !== fresh) {
      console.error(`DRIFT: ${file} differs from a fresh generation`);
      drift = true;
    }
  }

  if (drift) {
    throw new Error(
      "Generated models are out of sync with the schemas. Run `npm run generate` and commit the result.",
    );
  }

  console.log("OK: generated models are in sync with the schemas.");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
