import type { TestContext } from "node:test";
import { validateClockifyManifest } from "@apet97/clockify-addon-sdk";
import { refusalLog } from "@apet97/clockify-addon-sdk/testing";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import expected from "../manifest.json" with { type: "json" };
import { serve } from "@apet97/clockify-addon-sdk/runtime/node";
import { addon } from "../src/generated/addon.js";
import { Pool } from "pg";
import { createPostgresDatabase } from "@apet97/clockify-addon-sdk/stores/postgres";
import { tokenCodec } from "../src/generated/codec.js";

type Emulator = ReturnType<typeof emulateAddon>;
type CallOptions = NonNullable<Parameters<Emulator["sendFromComponent"]>[1]>;
export interface Reply {
  status: number;
  // A test reads the reply's fields freely; a wrong guess fails the test, which is what it is for.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
}

async function reply(response: Response): Promise<Reply> {
  const text = await response.text();
  let body: unknown = text;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    /* not JSON */
  }
  return { status: response.status, body };
}

/**
 * Start the add-on in this process against the local Clockify emulator (one workspace with seeded
 * users, projects, clients, tags and entries) and install it. The emulator signs every token, so
 * no Clockify account or API key is needed. Options pass to emulateAddon, such as role or now.
 */
export async function startTwin(
  t: TestContext,
  {
    transport,
    ...options
  }: Partial<Parameters<typeof emulateAddon>[0]> & {
    /** Wrap the add-on's Clockify transport, such as to let something happen while a read is in flight. */
    transport?: (clock: Emulator) => typeof fetch;
  } = {},
) {
  const validated = validateClockifyManifest(expected);
  if (!validated.ok)
    throw new Error("manifest.json is invalid: run npm run regenerate.");
  const manifest = validated.value;
  const parentOrigin = "https://app.clockify.me";
  const clock = emulateAddon({
    manifest,
    role: "owner",
    decisions: "model",
    handler: (request) => dispatch(request),
    ...options,
  });
  t.after(() => clock.close());
  const secret = Buffer.from(
    crypto.getRandomValues(new Uint8Array(32)),
  ).toString("base64");
  // Each test gets its own schema in the test database, dropped again afterwards.
  const connectionString = process.env.CLOCKIFY_TEST_POSTGRES_URL;
  if (!connectionString)
    throw new Error("Set CLOCKIFY_TEST_POSTGRES_URL to a test database.");
  const pool = new Pool({ connectionString, connectionTimeoutMillis: 5000 });
  const schema = "addon_" + crypto.randomUUID().replaceAll("-", "");
  await pool.query("CREATE SCHEMA " + schema);
  const db = createPostgresDatabase(pool, { schema });
  const server = await serve(addon, {
    env: {},
    port: 0,
    publicOrigin: manifest.baseUrl,
    parentOrigin,
    publicKey: clock.publicKeyPem,
    fetch: refusalLog().watch(transport ? transport(clock) : clock.fetch),
    db,
    codec: tokenCodec(secret),
    schedule: "manual",
  });
  t.after(async () => {
    await server.close();
    await pool.query("DROP SCHEMA " + schema + " CASCADE");
    await pool.end();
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
    /** The running add-on server. */
    server,
    /**
     * Call a view (GET) or action (POST) as the add-on's page script does: a fresh signed viewer
     * token in x-addon-token and same-origin headers. options.role signs it for another role,
     * such as "member" or "admin".
     */
    call: async (path: string, options: CallOptions = {}) =>
      reply(await clock.sendFromComponent(path, options)),
    /** Call the add-on with no token and no page headers, as a stranger does: expect 401. */
    anonymous: async (path: string, init: RequestInit = {}) =>
      reply(await dispatch(new Request(manifest.baseUrl + path, init))),
    /**
     * Act as the workspace owner on the emulated Clockify REST API, to seed or read back what the
     * handler uses: user("POST", "/tags", {name:"Old"}), user("GET", "/projects"). The emulator sends
     * the webhooks of a change to the add-on before it answers, so the next line can check what a
     * webhook handler did.
     */
    user: async (method: string, path: string, body?: unknown) =>
      reply(
        await clock.fetch(workspace + path, {
          method,
          headers: { "content-type": "application/json" },
          ...(body !== undefined && { body: JSON.stringify(body) }),
        }),
      ),
  };
}
