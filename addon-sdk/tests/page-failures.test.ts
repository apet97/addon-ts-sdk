import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { expect, it, onTestFinished, vi } from "vitest";
import { createClockifyAesGcmTokenCodec } from "../src";
import { defineAddon, HttpError, type CompiledAddon } from "../src/define";
import { createSqliteDatabase } from "../src/stores/sqlite";
import { html } from "../src/ui/blocks";
import { defineComponent } from "../src/ui/component";

const baseUrl = "https://pages.example";
const parentOrigin = "https://app.clockify.me";
const page = defineComponent({ title: "Ready" });

const addon = defineAddon({
  key: "pages",
  name: "Pages",
  baseUrl,
  store: "sqlite",
  components: (component) => ({
    team: component.sidebar({ label: "Team", accessLevel: "ADMINS", handler: page }),
    bug: component.reportsTab({
      label: "Bug",
      handler() {
        throw new TypeError("Cannot read properties of undefined (reading 'secret')");
      },
    }),
    own: component.projectsTab({
      label: "Own",
      handler() {
        throw new HttpError(403, "Only a <manager> can open this page.");
      },
    }),
    tags: component.activityTab({
      label: "Tags",
      uses: ["tags.list"],
      async handler(ctx) {
        await ctx.clockify.tags.list();
        return page(ctx);
      },
    }),
  }),
});

async function start(role: "owner" | "member" = "owner", served: CompiledAddon = addon) {
  const onError = vi.fn();
  const { manifest } = await served.compile();
  const emulator = emulateAddon({
    manifest,
    role,
    handler: (request) => app.fetchHandler(request),
  });
  const app = await served.ready({
    db: createSqliteDatabase(":memory:"),
    codec: createClockifyAesGcmTokenCodec(
      await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
        "encrypt",
        "decrypt",
      ]),
    ),
    parentOrigin,
    publicKey: emulator.publicKeyPem,
    onError,
    fetch: async () => new Response("busy", { status: 503 }),
  });
  onTestFinished(async () => {
    await app.shutdown();
    await emulator.close();
  });
  return { app, emulator, onError };
}

/** What a person sees in the frame: the title and the text of a page in Clockify's frame. */
async function seen(response: Response) {
  const body = await response.text();
  expect(response.headers.get("content-type")).toMatch(/^text\/html/);
  expect(response.headers.get("content-security-policy")).toContain(
    `frame-ancestors ${parentOrigin}`,
  );
  return [response.status, /<h1>(.*)<\/h1>/.exec(body)?.[1], /<p>(.*)<\/p>/.exec(body)?.[1]];
}

it("tells a person who opens a page why it does not show", async () => {
  const { app, emulator, onError } = await start();
  expect(await seen(await emulator.sendComponent("/components/own"))).toEqual([
    403,
    "Own",
    "The add-on is not active in this workspace. Ask a workspace admin.",
  ]);
  await emulator.sendLifecycle("INSTALLED");
  expect(await seen(await app.fetchHandler(new Request(`${baseUrl}/components/own`)))).toEqual([
    401,
    "Own",
    "Your session expired or could not be checked. Open the page again in Clockify.",
  ]);
  expect(await seen(await emulator.sendComponent("/components/own"))).toEqual([
    403,
    "Own",
    "Only a &lt;manager&gt; can open this page.",
  ]);
  expect(onError).not.toHaveBeenCalled();
  expect(await seen(await emulator.sendComponent("/components/bug"))).toEqual([
    500,
    "Bug",
    "The add-on could not show this page. Open it again later. If it fails again, tell the add-on developer.",
  ]);
  expect(onError).toHaveBeenCalledOnce();

  const member = await start("member");
  await member.emulator.sendLifecycle("INSTALLED");
  expect(await seen(await member.emulator.sendComponent("/components/team"))).toEqual([
    403,
    "Team",
    "Only an owner or admin of the workspace can use this.",
  ]);
});

it("gives the page script the reason when the page cannot be drawn again", async () => {
  const { emulator } = await start();
  await emulator.sendLifecycle("INSTALLED");
  const reply = await emulator.sendFromComponent("/components/tags");
  expect([reply.status, await reply.json()]).toEqual([
    503,
    { error: "Clockify did not answer this request. Try again in 30 seconds." },
  ]);
  expect((await emulator.sendFromComponent("/components/bug")).status).toBe(500);
});

it("lets Clockify frame a page that returns markup without defineComponent", async () => {
  const handler = () => html`<h1>Hello</h1>`;
  const { emulator } = await start(
    "owner",
    defineAddon({
      key: "markup",
      name: "Markup",
      baseUrl,
      store: "sqlite",
      components: (component) => ({ home: component.sidebar({ label: "Home", handler }) }),
      settings: { kind: "hosted", handler },
    }),
  );
  await emulator.sendLifecycle("INSTALLED");
  for (const path of ["/components/home", "/settings"])
    expect(await seen(await emulator.sendComponent(path))).toEqual([200, "Hello", undefined]);
});
