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
  // As with Clockify, one key signs the tokens of all add-ons: the emulators of a process share it.
  const clockifySigned = (token: string) => {
    const end = token.lastIndexOf(".");
    const signature = Buffer.from(token.slice(end + 1), "base64url");
    return verify("RSA-SHA256", Buffer.from(token.slice(0, end)), clock.publicKeyPem, signature);
  };
  const handler = async (request: Request): Promise<Response> => {
    const token = tokenOf(request)!;
    const claims = JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString()) as Claims;
    const signed = !checksSignature || clockifySigned(token);
    return new Response(null, { status: signed && (await trusts(claims, request)) ? 204 : 401 });
  };
  const clock = emulateAddon({ manifest, handler });
  onTestFinished(() => clock.close());
  return acceptedForeign({
    emulateAddon,
    clock,
    manifest,
    handler,
    now: undefined,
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
