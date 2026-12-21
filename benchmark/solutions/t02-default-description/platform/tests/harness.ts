import type { TestContext } from "node:test";
import { validateClockifyManifest } from "@apet97/clockify-addon-sdk";
import { serve } from "@apet97/clockify-addon-sdk/runtime/node";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import expected from "../manifest.json" with { type: "json" };
import { addon } from "../src/generated/addon.js";
import { tokenCodec } from "../src/generated/codec.js";

export interface Reply {
  status: number;
  // A test reads the reply's fields freely; a wrong guess fails the test, which is what it is for.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
}

/**
 * Start the add-on in this process against the local Clockify emulator and install it. The generator
 * writes tests/twin.ts only for a project with a view or an action, so this project has its own.
 */
export async function startTwin(t: TestContext) {
  const validated = validateClockifyManifest(expected);
  if (!validated.ok)
    throw new Error("manifest.json is invalid: run npm run regenerate.");
  const manifest = validated.value;
  const clock = emulateAddon({
    manifest,
    role: "owner",
    handler: (request) => dispatch(request),
  });
  t.after(() => clock.close());
  const server = await serve(addon, {
    env: {},
    port: 0,
    publicOrigin: manifest.baseUrl,
    parentOrigin: "https://app.clockify.me",
    publicKey: clock.publicKeyPem,
    fetch: clock.fetch,
    databasePath: ":memory:",
    allowEphemeralStorage: true,
    codec: tokenCodec(
      Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
        "base64",
      ),
    ),
    schedule: "manual",
  });
  t.after(async () => {
    await server.close();
  });
  function dispatch(request: Request): Promise<Response> {
    return fetch(
      server.url + request.url.slice(manifest.baseUrl.length),
      request,
    );
  }
  const installed = await clock.sendLifecycle("INSTALLED");
  if (!installed.ok) throw new Error("INSTALLED answered " + installed.status);
  const workspace = clock.backendUrl + "/workspaces/" + clock.workspaceId;
  return {
    clock,
    /** Act as the workspace owner on the emulated Clockify API, then deliver the webhooks the change caused. */
    async user(method: string, path: string, body?: unknown): Promise<Reply> {
      const response = await clock.fetch(workspace + path, {
        method,
        headers: { "content-type": "application/json" },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
      const text = await response.text();
      await clock.advance(0);
      return {
        status: response.status,
        body: text ? JSON.parse(text) : undefined,
      };
    },
    /** Save managed settings as an admin does. */
    async settings(values: Record<string, unknown>) {
      const saved = await clock.sendLifecycle("SETTINGS_UPDATED", {
        settings: Object.entries(values).map(([id, value]) => ({
          id,
          name: id,
          value,
        })),
      });
      if (!saved.ok)
        throw new Error("SETTINGS_UPDATED answered " + saved.status);
    },
  };
}
