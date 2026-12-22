import { describe, expect, it } from "vitest";
import { createFetchBasicAddon, handleFetchBasicRequest } from "../snippets/fetch-basic";
import { createClockifySignatureParser } from "../src";
import { generateTestKeys, signTestToken } from "../src/testing";

describe("fetch-basic example", () => {
  it("serves the manifest through the framework-free Fetch adapter", async () => {
    const response = await handleFetchBasicRequest(
      createFetchBasicAddon(),
      new Request("https://example.com/manifest"),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json");
    await expect(response.json()).resolves.toMatchObject({
      key: "fetch-basic-addon",
      schemaVersion: "1.5",
    });
  });

  it("serves framed HTML only to a verified workspace administrator", async () => {
    const { publicKey, privateKey } = await generateTestKeys();
    const key = "fetch-basic-addon";
    const parentOrigin = "https://parent.example";
    const addon = createFetchBasicAddon(
      parentOrigin,
      createClockifySignatureParser(key, { publicKey }),
    );
    const component = (token: string) =>
      handleFetchBasicRequest(
        addon,
        new Request("https://example.com/component?auth_token=" + token),
      );
    expect((await component("")).status).toBe(401);
    const member = await signTestToken(privateKey, key, { workspaceRole: "REGULAR_USER" });
    expect((await component(member)).status).toBe(403);
    const response = await component(
      await signTestToken(privateKey, key, { workspaceRole: "ADMIN" }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-security-policy")).toContain(
      "frame-ancestors " + parentOrigin,
    );
  });
});
