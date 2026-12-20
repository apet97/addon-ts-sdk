const fs = require("fs");
const path = require("path");

// Each build folder needs its own package.json so Node reads its files in the right module format.
for (const [folder, type] of [
  ["cjs", "commonjs"],
  ["esm", "module"],
]) {
  const dir = path.join(__dirname, "..", "dist", folder);
  if (!fs.existsSync(dir)) continue;
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ type }, null, 2), "utf-8");
  console.log(`Wrote type: ${type} to dist/${folder}/package.json`);
}
