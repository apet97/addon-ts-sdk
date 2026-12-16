import { parseArgs } from "node:util";
import { performance } from "node:perf_hooks";
import { Report } from "../formal/harness.mjs";
import { dialects, verifyDialect } from "../formal/databases.mjs";

const groups = [
  "storage",
  "leases",
  ...dialects,
  "client",
  "auth",
  "registration",
  "bridge",
  "jobs",
  "define",
  "generator",
  "tla",
];
async function check(name) {
  const report = new Report();
  try {
    const { run } = dialects.includes(name)
      ? { run: verifyDialect }
      : await import("../formal/" + name + ".mjs");
    const outcome = await run(report, name);
    const properties = [...report.properties.values()];
    let status = outcome?.status ?? "pass";
    if (!["pass", "fail", "blocked", "error"].includes(status))
      throw Error("Unknown verification status: " + status);
    if (status !== "error" && properties.some((p) => p.status === "fail"))
      status = "fail";
    let reason = outcome?.reason;
    if (!properties.length && status === "pass") {
      status = "blocked";
      reason = "No properties checked.";
    }
    return {
      name,
      status,
      reason,
      bounds: report.bounds,
      properties,
    };
  } catch (error) {
    return {
      name,
      status: "error",
      reason: error.message,
      bounds: report.bounds,
      properties: [...report.properties.values()],
    };
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      check: { type: "string", default: "all" },
      json: { type: "boolean", default: false },
      "allow-blocked": { type: "boolean", default: false },
    },
  });
  if (values.check !== "all" && !groups.includes(values.check))
    throw Error("Expected --check " + [...groups, "all"].join("|"));
  const start = performance.now();
  const selected = values.check === "all" ? groups : [values.check];
  const tla = selected.includes("tla") ? check("tla") : null;
  const results = [];
  for (const name of selected)
    if (name !== "tla") results.push(await check(name));
  if (tla) results.push(await tla);
  const elapsedMs = Math.round(performance.now() - start);
  if (values.json) console.log(JSON.stringify({ results, elapsedMs }, null, 2));
  else {
    for (const { name, status, properties, bounds, reason } of results) {
      console.log(name + " — " + status + " " + JSON.stringify(bounds));
      if (reason) console.log("  " + reason);
      for (const property of properties) {
        console.log(
          "  " + property.status.toUpperCase() + "  " + property.name,
        );
        if (property.status === "fail") {
          console.log("    " + property.steps.join(" → "));
          console.log(
            "    observed " +
              JSON.stringify(property.actual) +
              ", expected " +
              JSON.stringify(property.expected),
          );
        }
      }
    }
    console.log("Elapsed " + elapsedMs + " ms");
  }
  if (
    results.some(
      (r) =>
        r.status === "error" ||
        (r.status === "blocked" && !values["allow-blocked"]),
    )
  )
    return 2;
  return results.some((r) => r.status === "fail") ? 1 : 0;
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
