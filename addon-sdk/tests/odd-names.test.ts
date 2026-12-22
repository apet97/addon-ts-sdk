import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { expect, it, onTestFinished } from "vitest";
import { giveOddNames, showsMarkup } from "../../create-clockify-addon/src/odd-names.mjs";
import { html } from "../src/ui/blocks";

const world = { clients: [{ name: "Mock Client" }] };
giveOddNames(world);
const [{ name }] = world.clients as [{ name: string }];

it("gives a client a name that Clockify also takes for a tag", async () => {
  const clock = emulateAddon({
    manifest: { key: "names-test", baseUrl: "https://addon.example", scopes: ["TAG_WRITE"] },
    decisions: "model",
    handler: () => new Response(),
  });
  onTestFinished(() => clock.close());
  const response = await clock.fetch(`${clock.backendUrl}/workspaces/${clock.workspaceId}/tags`, {
    method: "POST",
    headers: { "x-addon-token": clock.authToken, "content-type": "application/json" },
    body: JSON.stringify({ name: `client: ${name}` }),
  });
  expect(response.status, await response.text()).toBe(201);
});

it.each([
  ["a text", html`<p>${name}</p>`, `<p>${name}</p>`],
  ["the title", html`<title>${name}</title>`, `<title>${name}</title>`],
  ["an attribute", html`<p title="${name}"></p>`, `<p title="${name}"></p>`],
  ["single quotes", html`<p title="${name}"></p>`, `<p title='${name}'></p>`],
  [
    "an attribute whose quotes stay",
    html`<p title="${name}"></p>`,
    `<p title="${name.replaceAll("&", "&amp;")}"></p>`,
  ],
])("tells a name that is escaped in %s from one that is not", (_, right, wrong) => {
  expect(showsMarkup(right.value)).toBe(false);
  expect(showsMarkup(wrong)).toBe(true);
});
