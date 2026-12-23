import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { expect, it, onTestFinished } from "vitest";
import { component, defineAddon, json, managedSettings, view, webhook } from "../src/define";
import { openTwin } from "../src/testing";

/** An add-on with a setting that only an admin may change, a stored row and a webhook. */
async function installed() {
  const heard: string[] = [];
  let pageToken = "";
  const addon = defineAddon({
    key: "pay-list",
    name: "Pay list",
    baseUrl: "https://pay.example",
    store: "memory",
    settings: managedSettings({
      tabs: [
        {
          id: "main",
          name: "Main",
          settings: [
            { id: "payee", name: "Payee", type: "TXT", value: "Company", accessLevel: "ADMINS" },
          ],
        },
      ],
    }),
    components: {
      list: component.sidebar({
        path: "/list",
        label: "Pay list",
        accessLevel: "EVERYONE",
        views: {
          state: view({
            path: "/api/state",
            async handler({ settings, storage, request }) {
              pageToken = String(request.headers["x-addon-token"]);
              if (!(await storage.get("rows", "one"))) await storage.put("rows", "one", "first");
              return json(settings);
            },
          }),
        },
        handler: () => "Pay list",
      }),
    },
    webhooks: {
      tags: webhook({
        events: "NEW_TAG",
        path: "/webhooks/tags",
        handler: ({ payload }) => void heard.push(String(payload.name)),
      }),
    },
  });
  const twin = await openTwin({ addon, emulate: emulateAddon });
  onTestFinished(() => twin.close());
  const user = twin.addPerson({ name: "Mel Member" });
  const page = () => twin.call("/api/state", { user });
  expect(await page()).toMatchObject({ status: 200, body: { payee: "Company" } });
  const { workspaceId } = twin.clock as unknown as { workspaceId: string };
  const { addonId } = JSON.parse(Buffer.from(pageToken.split(".")[1]!, "base64url").toString()) as {
    addonId: string;
  };
  /** What the member can send with nothing but the token in the address of the page. */
  const post = async (path: string, body: object, headers: Record<string, string>) =>
    (
      await twin.anonymous(path, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify({ workspaceId, addonId, ...body }),
      })
    ).status;
  const lifecycle = (type: string, body: object) =>
    post("/lifecycle/" + type, body, { "x-addon-lifecycle-token": pageToken });
  return { page, post, lifecycle, user, pageToken, heard };
}

it("a member cannot change a setting of the admins with the token of the page", async () => {
  const { page, lifecycle } = await installed();
  const settings = [{ id: "payee", name: "Payee", value: "Mel" }];
  expect(await lifecycle("settings-updated", { settings })).toBe(401);
  expect(await page()).toMatchObject({ body: { payee: "Company" } });
});

it("a member cannot stop or remove the add-on with the token of the page", async () => {
  const { page, lifecycle, user } = await installed();
  expect(await lifecycle("status-changed", { status: "INACTIVE" })).toBe(401);
  expect(await lifecycle("deleted", { asUser: user })).toBe(401);
  expect(await page()).toMatchObject({ status: 200 });
});

it("a member cannot replace the installation, and then sign webhooks, with the token of the page", async () => {
  const { lifecycle, post, user, pageToken, heard } = await installed();
  const status = await lifecycle("installed", {
    asUser: user,
    addonUserId: user,
    apiUrl: "https://api.clockify.me/api",
    authToken: pageToken,
    webhooks: [{ path: "/webhooks/tags", webhookType: "ADDON", authToken: pageToken }],
  });
  expect(status).toBe(401);
  await post(
    "/webhooks/tags",
    { id: "0123456789abcdef01234567", name: "forged", archived: false },
    { "clockify-signature": pageToken, "clockify-webhook-event-type": "NEW_TAG" },
  );
  expect(heard).toEqual([]);
});
