import type { ClockifyInstallationRecord, ClockifyTokenCodec } from "./clockify-installation-store";

/** The two keys of each rotating codec, for the start that saves the stored values with the new one. */
export const rotations = new WeakMap<
  ClockifyTokenCodec,
  { readonly newCodec: ClockifyTokenCodec; readonly oldCodec: ClockifyTokenCodec }
>();

/** Change each token of a stored installation. Its context binds the token to the row and to its place there. */
export async function transformTokens(
  record: ClockifyInstallationRecord,
  transform: (token: string, context: string) => Promise<string>,
): Promise<ClockifyInstallationRecord> {
  const metadata = [
    record.workspaceId,
    record.addonId,
    record.installedAt,
    record.apiUrl,
    record.backendUrl ?? "",
    record.asUser,
    record.addonUserId,
  ];
  const paths = record.webhooks?.map((hook) => hook.path) ?? [];
  const authToken = await transform(
    record.authToken,
    JSON.stringify([...metadata, "authToken", paths]),
  );
  if (!record.webhooks) return { ...record, authToken };
  const webhooks = await Promise.all(
    record.webhooks.map(async (hook, index) => ({
      ...hook,
      authToken: await transform(
        hook.authToken,
        JSON.stringify([...metadata, "webhook", index, hook.path]),
      ),
    })),
  );
  return { ...record, authToken, webhooks };
}
