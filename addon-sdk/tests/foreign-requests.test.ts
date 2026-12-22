import { verify } from "node:crypto";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import { expect, it, onTestFinished } from "vitest";
import { acceptedForeign } from "../../create-clockify-addon/src/foreign-requests.mjs";

const key = "goals";
const manifest = {
  key,
  baseUrl: "https://goals.example",
  scopes: [],
  lifecycle: [{ type: "INSTALLED", path: "/lifecycle/installed" }],
  webhooks: [{ event: "NEW_TAG", path: "/webhooks/tags" }],
  components: [{ type: "sidebar", path: "/page", label: "Goals", accessLevel: "EVERYONE" }],
} as const;

interface Claims {
  readonly sub: string;
  readonly workspaceId: string;
}

/** The token that a request of Clockify or of the page carries. */
const tokenOf = ({ url, headers }: Request) =>
  headers.get("x-addon-lifecycle-token") ??
  headers.get("clockify-signature") ??
  headers.get("x-addon-token") ??
  new URL(url).searchParams.get("auth_token");

/** Whether the payload of a webhook names the workspace of its token. */
const sameWorkspace = async ({ workspaceId }: Claims, request: Request) =>
  !request.headers.has("clockify-signature") ||
  ((await request.json()) as Claims).workspaceId === workspaceId;

/** What is accepted by an add-on that answers a request when `trusts` accepts the claims of its token. */
async function accepted(
  trusts: (claims: Claims, request: Request) => boolean | Promise<boolean>,
  { checksSignature = true } = {},
) {
  // Clockify signs the tokens of all add-ons with one key. The emulators of a process can have a pair each.
  const clockify = new Set<string>();
  const clockifySigned = (token: string) => {
    const end = token.lastIndexOf(".");
    const signature = Buffer.from(token.slice(end + 1), "base64url");
    return [...clockify].some((publicKeyPem) =>
      verify("RSA-SHA256", Buffer.from(token.slice(0, end)), publicKeyPem, signature),
    );
  };
  const handler = async (request: Request) => {
    const token = tokenOf(request)!;
    const claims = JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString()) as Claims;
    const signed = !checksSignature || clockifySigned(token);
    return new Response(null, { status: signed && (await trusts(claims, request)) ? 204 : 401 });
  };
  const clock = emulateAddon({ manifest, handler });
  clockify.add(clock.publicKeyPem);
  onTestFinished(() => clock.close());
  return acceptedForeign({
    clock,
    manifest,
    handler,
    now: undefined,
    emulateAddon(options: Parameters<typeof emulateAddon>[0]) {
      const sender = emulateAddon(options);
      if (options.manifest.key !== key) clockify.add(sender.publicKeyPem);
      return sender;
    },
    pages: manifest.components,
    routes: [
      { method: "GET", path: "/api/goals" },
      { method: "POST", path: "/actions/save" },
    ],
    webhookExamples: [{ event: "NEW_TAG", path: "/webhooks/tags", payload: { id: "1" } }],
  });
}

const every = (sender: string) =>
  ["INSTALLED", "/page", "GET /api/goals", "POST /actions/save", "/webhooks/tags"].map(
    (what) => `${what} (${sender})`,
  );

it("finds nothing in an add-on that checks the signature, the add-on and the workspace", async () => {
  expect(
    await accepted((claims, request) => claims.sub === key && sameWorkspace(claims, request)),
  ).toEqual([]);
});

it("names every route of an add-on that does not check for which add-on Clockify signed", async () => {
  expect(await accepted(sameWorkspace)).toEqual(every("another add-on"));
});

it("names every route of an add-on that does not check the signature", async () => {
  expect(
    await accepted((claims, request) => claims.sub === key && sameWorkspace(claims, request), {
      checksSignature: false,
    }),
  ).toEqual(every("another key"));
});

it("names a webhook that does not compare the workspace of the payload with the one of the token", async () => {
  expect(await accepted(({ sub }) => sub === key)).toEqual(["/webhooks/tags (another workspace)"]);
});
