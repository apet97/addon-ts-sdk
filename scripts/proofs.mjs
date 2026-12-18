import { readFileSync } from "node:fs";

const { proofs, scripts } = JSON.parse(readFileSync("package.json", "utf8"));
if (!proofs || !Object.keys(proofs).length) {
  console.error("No proofs declared in package.json");
  process.exitCode = 1;
}
for (const [name, purpose] of Object.entries(proofs ?? {})) {
  if (typeof scripts?.[name] !== "string" || !scripts[name].trim()) {
    console.error(`Missing npm script: ${name}`);
    process.exitCode = 1;
  } else if (typeof purpose !== "string" || !purpose.trim()) {
    console.error(`Missing purpose: ${name}`);
    process.exitCode = 1;
  } else {
    console.log(`npm run ${name}  ${purpose}`);
  }
}
