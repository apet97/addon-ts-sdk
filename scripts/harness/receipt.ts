import { createHash, randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CLOCKIFY_PLATFORM_PUBLIC_KEY_SHA256 } from "@apet97/clockify-addon-sdk";
import { z } from "zod";
import { manifest } from "./manifest.ts";

/** The private folder beside the checkout, outside the repository. openVault() makes it before the server listens. */
export const storageFolder = new URL(
  "../../../.local/harness/",
  import.meta.url,
);
export const receiptPath = new URL("receipt.json", storageFolder);
export const sha256 = (s: string) =>
  createHash("sha256").update(s).digest("hex");
export const original = sha256(JSON.stringify(manifest("original")));
export const revision = sha256(JSON.stringify(manifest("revision")));
export const workspaceSha256 =
  "5c6c23d8e43014286aa8df936a528671be1a5be92e5315a51a752bf432f7a4a1";

export const streamLimit = 1024;
const at = z.int().positive();
export const pin = {
  mode: "live",
  workspaceSha256,
  platformKeySha256: CLOCKIFY_PLATFORM_PUBLIC_KEY_SHA256,
} as const;
const identity = {
  mode: z.literal(pin.mode),
  workspaceSha256: z.literal(pin.workspaceSha256),
  platformKeySha256: z.literal(pin.platformKeySha256),
};
const blocked = z.strictObject({
  ...identity,
  status: z.literal("blocked"),
  workspaceMatch: z.null(),
  at,
  reason: z.enum([
    "sign-in-required",
    "developer-signature-rejected",
    "installation-declined",
    "no-signed-component",
  ]),
});
const observation = z.strictObject({
  oldLabel: z.literal("Platform checks"),
  newLabel: z.literal("Platform checks B"),
  revisionHash: z.literal(revision),
  initialLabelVisibleAt: at,
  start: at,
  reload: at,
  checkedAt: at,
  end: at,
  newLabelVisible: z.boolean(),
  manualAction: z.literal("reload"),
  credentialChanged: z.boolean(),
  restoredHash: z.literal(original),
  restoredAt: at,
});
const verified = z
  .strictObject({
    ...identity,
    status: z.literal("verified"),
    workspaceMatch: z.literal(true),
    startedAt: at,
    completedAt: at,
    signedInstall: z.literal(true),
    signedComponent: z.literal(true),
    encryptedReadback: z.literal(true),
    installedHash: z.literal(original),
    observation,
    counts: z.strictObject({
      lifecycle: z.int().positive(),
      components: z.int().positive(),
      webhooks: z.int().nonnegative(),
    }),
    lifecycle: z
      .array(
        z.strictObject({
          at,
          type: z.enum([
            "INSTALLED",
            "DELETED",
            "STATUS_CHANGED",
            "SETTINGS_UPDATED",
          ]),
        }),
      )
      .max(streamLimit),
    webhooks: z.array(z.strictObject({ at })).max(streamLimit),
    components: z
      .array(z.strictObject({ at, build: z.enum(["A", "B"]) }))
      .max(streamLimit),
    fetches: z
      .array(
        z.strictObject({
          at,
          hash: z.union([z.literal(original), z.literal(revision)]),
        }),
      )
      .max(streamLimit),
  })
  .refine((d) => {
    const {
      observation: o,
      startedAt,
      completedAt,
      lifecycle,
      components,
      fetches,
      counts,
    } = d;
    const install = lifecycle.find((event) => event.type === "INSTALLED");
    if (
      !install ||
      lifecycle.some((event) => event.type === "DELETED") ||
      lifecycle.length !== counts.lifecycle ||
      components.length !== counts.components ||
      d.webhooks.length !== counts.webhooks
    )
      return false;
    const furtherInstalls = lifecycle
      .filter((event) => event.type === "INSTALLED")
      .slice(1);
    if (
      furtherInstalls.some((event) => event.at < o.start || event.at > o.end) ||
      furtherInstalls.length > 0 !== o.credentialChanged
    )
      return false;
    if (
      o.newLabelVisible &&
      !fetches.some(
        (f) => f.at >= o.start && f.at <= o.checkedAt && f.hash === revision,
      )
    )
      return false;
    const ordered = [
      startedAt,
      install.at,
      o.initialLabelVisibleAt,
      o.start,
      o.reload,
      o.checkedAt,
      o.end,
      o.restoredAt,
      completedAt,
    ];
    if (
      ordered.some((time, i) => i > 0 && time < ordered[i - 1]) ||
      o.checkedAt - o.start < 60_000
    )
      return false;
    if (
      !components.some((c) => c.at >= install.at && c.at <= o.start) ||
      !fetches.some((f) => f.at <= install.at && f.hash === original)
    )
      return false;
    if (
      fetches.some(
        (f) =>
          f.hash !==
          (f.at >= o.start && f.at < o.restoredAt ? revision : original),
      )
    )
      return false;
    return [lifecycle, components, fetches, d.webhooks].every((stream) =>
      stream.every(
        ({ at }, i) =>
          at >= startedAt &&
          at <= completedAt &&
          (!i || at >= stream[i - 1].at),
      ),
    );
  });
export type Receipt = z.infer<typeof verified>;
export type Blocker = z.infer<typeof blocked>["reason"];

export function blockerFor(
  reason: string,
  installed: boolean,
  components: number,
): Blocker | undefined {
  const result = blocked.shape.reason.safeParse(reason);
  if (!result.success || components !== 0) return;
  if ((result.data === "no-signed-component") !== installed) return;
  return result.data;
}

export function receiptStatus(text: string): 0 | 1 | 2 {
  try {
    if (/auth_token\s*=|eyJ[\w-]+\.[\w-]+\.[\w-]+/i.test(text)) return 1;
    const raw: unknown = JSON.parse(text);
    // The service writes compact JSON. Refuse reformatting, including duplicate or shadowed properties.
    if (JSON.stringify(raw) !== text.trim()) return 1;
    const result = z
      .discriminatedUnion("status", [verified, blocked])
      .safeParse(raw);
    if (!result.success) return 1;
    return result.data.status === "verified" ? 0 : 2;
  } catch {
    return 1;
  }
}

export function saveReceipt(data: Receipt | z.infer<typeof blocked>) {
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

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  let code: 0 | 1 | 2 = 1;
  try {
    code = receiptStatus(readFileSync(receiptPath, "utf8"));
  } catch {
    /* Fail closed on missing evidence. */
  }
  console.log(
    [
      "Verified developer observation",
      "Missing or invalid observation",
      "Developer observation blocked",
    ][code],
  );
  process.exitCode = code;
}
