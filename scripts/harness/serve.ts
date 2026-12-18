import { randomUUID } from "node:crypto";
import { renameSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  CLOCKIFY_PLATFORM_PUBLIC_KEY_SHA256,
  createClockifySignatureParser,
} from "@apet97/clockify-addon-sdk";
import { observation } from "./observation.ts";
import { manifest } from "./manifest.ts";
import { openVault } from "./vault.ts";
import { listen, type Observed } from "./server.ts";
import {
  type Receipt,
  type Blocker,
  original,
  receiptPath,
  receiptStatus,
  revision,
  sha256,
  workspaceSha256,
} from "./receipt.ts";

const workspace = process.env.CLOCKIFY_DEV_WORKSPACE_ID;
if (!workspace || sha256(workspace) !== workspaceSha256) {
  console.error("Developer workspace mismatch");
  process.exit(1);
}

const pin = {
  mode: "live",
  workspaceSha256,
  platformKeySha256: CLOCKIFY_PLATFORM_PUBLIC_KEY_SHA256,
} as const;
function save(
  data:
    | Receipt
    | (typeof pin & {
        workspaceMatch: null;
        status: "blocked";
        at: number;
        reason: Blocker;
      }),
) {
  const text = JSON.stringify(data);
  const code = receiptStatus(text);
  if (code !== (data.status === "verified" ? 0 : 2))
    throw new Error("Invalid evidence");
  const path = fileURLToPath(receiptPath);
  const tmp = path + "." + randomUUID();
  try {
    writeFileSync(tmp, text + "\n", { mode: 0o600, flag: "wx", flush: true });
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
  console.log("Receipt", data.status);
}

async function main(expectedWorkspaceId: string) {
  process.umask(0o077);
  const vault = await openVault(
    fileURLToPath(new URL("../../../.local/harness/", import.meta.url)),
  );
  const policy = {
    expectedWorkspaceId,
    parser: createClockifySignatureParser(manifest("original").key),
  };
  const fetches: Receipt["fetches"] = [],
    lifecycle: Receipt["lifecycle"] = [],
    components: Receipt["components"] = [],
    webhooks: Receipt["webhooks"] = [];
  const capture = observation(vault);
  let startedAt = Date.now(),
    initialLabelVisibleAt = 0,
    start = 0,
    reload = 0;
  let changed: ReturnType<typeof vault.watchCredential> | undefined;
  let headHash = "";
  function log(event: Observed) {
    const at = Date.now();
    if (event.kind === "manifest") {
      if (event.method === "HEAD") {
        headHash = event.hash;
        return;
      }
      fetches.push({ at, hash: event.hash });
      console.log(
        "Manifest",
        event.hash === original ? "original" : "revision",
        at,
      );
      return;
    }
    capture.record(event);
    if (event.addonId !== capture.id) return;
    if (event.kind === "component") components.push({ at, build: event.build });
    else if (event.kind === "webhook") webhooks.push({ at });
    else lifecycle.push({ at, type: event.kind });
    console.log("Verified", event.kind, event.build, at);
  }
  const server = await listen(vault, policy, log, 48137);
  const { selection } = server;
  async function selectRevision(value: typeof selection.revision) {
    // A GET logged before this transition must be strictly earlier in the receipt.
    const last = () => fetches.at(-1)?.at ?? 0;
    while (last() === Date.now()) await delay(1);
    const at = Date.now();
    if (at < last()) throw new Error("Clock moved backwards");
    selection.revision = value;
    return at;
  }
  async function served() {
    headHash = "";
    const response = await fetch(
      "http://127.0.0.1:" + server.port + "/manifest",
      { method: "HEAD" },
    );
    if (response.status !== 200 || !headHash)
      throw new Error("Manifest read failed");
    return headHash;
  }
  const read = async () => {
    const record = await vault.installations.load(
      expectedWorkspaceId,
      capture.id,
    );
    if (!record) throw new Error("Missing installation");
    return record.authToken;
  };
  const commands = createInterface({ input: process.stdin });
  console.log("Listening on loopback", server.port, "at", startedAt);
  console.log(
    "Commands: arm, A, B, status, observe, reloaded, unchanged, updated, restore, quit",
  );
  try {
    for await (const command of commands) {
      try {
        if (command === "quit") break;
        if (command === "arm" && !capture.id && capture.complete) {
          fetches.length = 0;
          startedAt = Date.now();
        } else if (command === "A" || command === "B")
          selection.build = command;
        else if (
          command === "observe" &&
          capture.complete &&
          capture.id &&
          components.length &&
          !changed &&
          fetches.length
        ) {
          initialLabelVisibleAt = Date.now();
          changed = vault.watchCredential(await read());
          start = await selectRevision("revision");
          reload = 0;
          if ((await served()) !== revision)
            throw new Error("Unconfirmed revision");
        } else if (command === "reloaded" && changed) reload = Date.now();
        else if (command === "restore") {
          await selectRevision("original");
          changed = undefined;
        } else if (
          (command === "updated" || command === "unchanged") &&
          changed &&
          reload &&
          Date.now() - start >= 60000
        ) {
          const checkedAt = Date.now();
          const credentialChanged = changed(await read());
          const end = Date.now();
          const restoredAt = await selectRevision("original");
          const restoredHash = await served();
          if (!capture.complete) throw new Error("Interrupted observation");
          save({
            ...pin,
            workspaceMatch: true,
            status: "verified",
            signedInstall: true,
            encryptedReadback: true,
            signedComponent: true,
            startedAt,
            completedAt: Date.now(),
            installedHash: original,
            fetches,
            lifecycle,
            components,
            webhooks,
            counts: {
              lifecycle: lifecycle.length,
              components: components.length,
              webhooks: webhooks.length,
            },
            observation: {
              oldLabel: "Platform checks",
              newLabel: "Platform checks B",
              revisionHash: revision,
              initialLabelVisibleAt,
              start,
              reload,
              checkedAt,
              end,
              newLabelVisible: command === "updated",
              manualAction: "reload",
              credentialChanged,
              restoredAt,
              restoredHash,
            },
          });
          changed = undefined;
        } else if (command.startsWith("blocked ") && !existsSync(receiptPath)) {
          const reason = capture.blocker(command.slice(8));
          if (!reason) {
            console.log(
              "Cannot record blocker with prior storage, conflicting events or an invalid reason",
            );
            continue;
          }
          save({
            ...pin,
            status: "blocked",
            reason,
            workspaceMatch: null,
            at: Date.now(),
          });
        } else if (command !== "status") {
          console.log("Command unavailable for the current observation");
          continue;
        }
        console.log(
          "State",
          selection.build,
          selection.revision,
          Date.now(),
          "fetches",
          fetches.length,
          "lifecycle",
          lifecycle.length,
          "components",
          components.length,
          "webhooks",
          webhooks.length,
        );
      } catch {
        console.error(
          "Observation incomplete. Check the state and restore the original revision.",
        );
      }
    }
  } finally {
    commands.close();
    await server.close();
    vault.close();
  }
}
main(workspace).catch(() => {
  console.error(
    "Harness unavailable. Check loopback port and private storage.",
  );
  process.exitCode = 1;
});
