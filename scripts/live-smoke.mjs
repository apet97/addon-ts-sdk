#!/usr/bin/env node
// Usage: node scripts/live-smoke.mjs <example> --hostname <public hostname> [--receipt <file>]
//        node scripts/live-smoke.mjs <example> --twin
//
// Runs an example against the real Clockify, in a developer workspace: installation, a webhook after a real change, the
// add-on's page and its actions as a signed-in person, uninstallation, and a check that nothing stays behind. You install
// and uninstall the add-on by hand in the workspace's settings, when the script asks for it. It does the rest.
// `--twin` runs the same scenario against the testkit's twin of Clockify, which installs and uninstalls by itself.
//
// It needs a built kit. A live run also needs the named Cloudflare Tunnel of `create-clockify-addon --tunnel`, and in the
// environment CLOCKIFY_DEV_WORKSPACE_ID and CLOCKIFY_DEV_API_KEY (the key of an admin). It calls developer.clockify.me
// only, names its records `zz-live-smoke` and deletes them. Neither its output nor the receipt holds a key, a token or
// an ID.
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { liveStage } from "./live-smoke/live.mjs";
import { runScenario } from "./live-smoke/run.mjs";
import { scenarios } from "./live-smoke/scenarios.mjs";
import { twinStage } from "./live-smoke/twin.mjs";

const {
  positionals: [example],
  values: { hostname, receipt, twin },
} = parseArgs({
  allowPositionals: true,
  options: {
    hostname: { type: "string" },
    receipt: { type: "string" },
    twin: { type: "boolean" },
  },
});
const scenario = Object.hasOwn(scenarios, example ?? "") && scenarios[example];
const { CLOCKIFY_DEV_WORKSPACE_ID: workspaceId, CLOCKIFY_DEV_API_KEY: key } =
  process.env;
if (!scenario || !(twin || (hostname && workspaceId && key))) {
  console.error(
    `Usage: node scripts/live-smoke.mjs <example> --hostname <public hostname> [--receipt <file>]\n` +
      `       node scripts/live-smoke.mjs <example> --twin\n` +
      `Examples: ${Object.keys(scenarios).join(", ")}.\n` +
      "For a live run, set CLOCKIFY_DEV_WORKSPACE_ID and CLOCKIFY_DEV_API_KEY.",
  );
  process.exit(2);
}

const startedAt = new Date().toISOString();
const requests = [];
const onRequest = (request) => requests.push(request);
const stage = twin
  ? await twinStage(example, { ...scenario, onRequest })
  : await liveStage(example, {
      ...scenario,
      hostname,
      workspaceId,
      key,
      onRequest,
    });
// Ctrl+C ends the run, and the run then deletes its records.
const stopped = new Promise((_, reject) => {
  for (const signal of ["SIGINT", "SIGTERM"])
    process.on(signal, () => reject(new Error("Stopped by hand.")));
});
let steps;
try {
  steps = await runScenario(scenario, stage, { requests, stopped });
} finally {
  await stage.close();
}
if (process.exitCode) process.exit();
const refused = requests.filter((request) => request.verified === false).length;
const result = {
  example,
  startedAt,
  finishedAt: new Date().toISOString(),
  environment: stage.environment,
  workspaceSha256: createHash("sha256").update(stage.workspaceId).digest("hex"),
  steps,
  refusedDeliveries: refused,
};
if (receipt) await writeFile(receipt, `${JSON.stringify(result, null, 2)}\n`);
console.log(
  `\n${steps.length} steps passed, ${refused} signed deliveries refused.`,
);
