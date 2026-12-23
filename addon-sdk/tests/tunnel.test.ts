// startAddonTunnel with a stand-in for cloudflared: no tunnel opens and nothing leaves this machine.
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { startAddonTunnel, type TunnelRequest } from "create-clockify-addon";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  for (const undo of cleanup.splice(0).reverse()) await undo();
});

async function project(runtime: "node" | "worker") {
  const directory = await mkdtemp(join(tmpdir(), "tunnel-test-"));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const store = runtime === "worker" ? "d1" : "sqlite";
  await writeFile(
    join(directory, "package.json"),
    JSON.stringify({ clockifyAddon: { runtime, store } }),
  );
  await writeFile(join(directory, "addon.spec.json"), JSON.stringify({ key: "tunnel-test" }));
  return directory;
}

/** A port whose next one is free too, most likely. */
async function freePort() {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  await new Promise((done) => server.close(done));
  return port;
}

it("refuses an add-on for Workers before it touches the tunnel, and says what serves one", async () => {
  await expect(
    startAddonTunnel({ hostname: "addons.example.com", directory: await project("worker") }),
  ).rejects.toThrow(/runs on Cloudflare Workers.*--deploy/s);
});

it("serves the add-on that serveAddon starts, with the environment of its own process", async () => {
  const directory = await project("worker");
  const home = join(directory, "home");
  const bin = join(directory, "bin");
  await mkdir(join(home, ".cloudflared"), { recursive: true });
  await writeFile(join(home, ".cloudflared", "id-1.json"), "{}");
  await mkdir(bin);
  await writeFile(
    join(bin, "cloudflared"),
    `#!/bin/sh\n[ "$2" = list ] && { echo '[{"id":"id-1","name":"addons"}]'; exit; }\nexec sleep 60\n`,
  );
  await chmod(join(bin, "cloudflared"), 0o755);
  vi.stubEnv("HOME", home);
  vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
  const port = await freePort();
  const real = fetch;
  vi.stubGlobal("fetch", (input: string, init?: RequestInit) =>
    real(String(input).replace("https://addons.example.com", `http://127.0.0.1:${port}`), init),
  );
  const close = vi.fn(async () => undefined);
  const seen: TunnelRequest[] = [];
  let given: Record<string, string | undefined> = {};
  const tunnel = await startAddonTunnel({
    hostname: "addons.example.com",
    directory,
    port,
    onRequest: (request) => seen.push(request),
    serveAddon: async (env) => {
      given = env;
      const headers = [
        ["set-cookie", "session=1"],
        ["set-cookie", "csrf=2"],
      ] satisfies [string, string][];
      return {
        handle: async ({ url }) => Response.json({ key: "tunnel-test", url }, { headers }),
        close,
      };
    },
  });
  cleanup.push(() => tunnel.close());
  expect(given).toMatchObject({
    PUBLIC_BASE_URL: "https://addons.example.com",
    DEVELOPER_MODE: "true",
    ADDON_KEY: expect.stringMatching(/^[\w+/]{43}=$/),
  });
  const answer = await real(`http://127.0.0.1:${port}/webhooks/x?a=1`);
  expect(await answer.json()).toMatchObject({ url: "https://addons.example.com/webhooks/x?a=1" });
  expect(answer.headers.getSetCookie()).toEqual(["session=1", "csrf=2"]);
  expect(seen.at(-1)).toMatchObject({ path: "/webhooks/x", status: 200 });
  await tunnel.close();
  expect(close).toHaveBeenCalledOnce();
});
