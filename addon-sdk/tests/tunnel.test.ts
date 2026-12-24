// startAddonTunnel with a stand-in for cloudflared: no tunnel opens and nothing leaves this machine.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { startAddonTunnel, type TunnelRequest } from "create-clockify-addon";

const repository = resolve(import.meta.dirname, "../..");
const publicUrl = "https://addons.example.com";
const cleanup: (() => unknown)[] = [];
vi.setConfig({ testTimeout: 120_000 });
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

/** A cloudflared that lists `tunnels` and then runs until it is stopped. It writes its process ID to cloudflared.pid. */
async function cloudflared(directory: string, tunnels = '[{"id":"id-1","name":"addons"}]') {
  const home = join(directory, "home");
  const bin = join(directory, "bin");
  await mkdir(join(home, ".cloudflared"), { recursive: true });
  await writeFile(join(home, ".cloudflared", "id-1.json"), "{}");
  await mkdir(bin);
  await writeFile(
    join(bin, "cloudflared"),
    `#!/bin/sh\n[ "$2" = list ] && { echo '${tunnels}'; exit; }\necho $$ > '${join(directory, "cloudflared.pid")}'\nexec sleep 60\n`,
  );
  await chmod(join(bin, "cloudflared"), 0o755);
  vi.stubEnv("HOME", home);
  vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
}

const listening = `import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
writeFileSync("add-on.pid", String(process.pid));
createServer((_, answer) => answer.end(JSON.stringify({ key: "tunnel-test" })))
  .listen(Number(process.env.PORT), "127.0.0.1");
`;

/** A project whose add-on is the program `source`, with a stand-in for cloudflared and its route. */
async function nodeProject(source: string) {
  const directory = await project("node");
  await cloudflared(directory);
  await symlink(join(repository, "node_modules"), join(directory, "node_modules"), "dir");
  await mkdir(join(directory, "src"));
  await writeFile(join(directory, "src/index.ts"), source);
  const port = await freePort();
  const real = fetch;
  vi.stubGlobal("fetch", (input: string | Request, init?: RequestInit) =>
    real(
      typeof input === "string" ? input.replace(publicUrl, `http://127.0.0.1:${port}`) : input,
      init,
    ),
  );
  const written = (name: "add-on" | "cloudflared") => existsSync(join(directory, `${name}.pid`));
  /** The process ID that a program writes when it starts. */
  const pid = (name: "add-on" | "cloudflared") =>
    vi.waitFor(
      async () => {
        const id = Number(await readFile(join(directory, `${name}.pid`), "utf8"));
        expect(id).toBeGreaterThan(0);
        return id;
      },
      { timeout: 60_000, interval: 50 },
    );
  return {
    directory,
    port,
    pid,
    written,
    options: { hostname: "addons.example.com", directory, port },
  };
}

const runs = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

const listen = (port: number) =>
  new Promise<Server>((done, fail) => {
    const server = createServer();
    server.once("error", fail).listen(port, "127.0.0.1", () => done(server));
  });

/**
 * A port whose next one is free too: the tunnel serves the first, and the add-on listens on the second. Both lie below
 * the ports that the system gives to outgoing connections, or a request of the test itself could take one of them.
 */
async function freePort(): Promise<number> {
  const port = 20_000 + Math.floor(Math.random() * 10_000);
  const servers = await Promise.allSettled([listen(port), listen(port + 1)]);
  for (const result of servers)
    if (result.status === "fulfilled") await new Promise((done) => result.value.close(done));
  return servers.every(({ status }) => status === "fulfilled") ? port : freePort();
}

it("refuses an add-on for Workers before it touches the tunnel, and says what serves one", async () => {
  await expect(
    startAddonTunnel({ hostname: "addons.example.com", directory: await project("worker") }),
  ).rejects.toThrow(/runs on Cloudflare Workers.*--deploy/s);
});

it("serves the add-on that serveAddon starts, with the environment of its own process", async () => {
  const directory = await project("worker");
  await cloudflared(directory);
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

it("says how to create a tunnel when the account has none", async () => {
  const directory = await project("node");
  // What cloudflared 2026 prints for an empty list.
  await cloudflared(directory, "null");
  await expect(startAddonTunnel({ hostname: "addons.example.com", directory })).rejects.toThrow(
    "No single named tunnel addons. Create it with cloudflared tunnel create addons",
  );
});

it("refuses a port on which another process already answers as this add-on", async () => {
  const { options, port, written } = await nodeProject(listening);
  const old = await listen(port + 1);
  cleanup.push(() => new Promise((done) => old.close(done)));
  await expect(startAddonTunnel(options)).rejects.toThrow(
    `Port ${port + 1}, on which the add-on listens, is in use`,
  );
  expect(written("add-on")).toBe(false);
});

it("stops at once when the add-on ends while it starts", async () => {
  const { options, written } = await nodeProject("process.exit(3);\n");
  await expect(startAddonTunnel(options)).rejects.toThrow("The add-on stopped (3).");
  expect(written("cloudflared")).toBe(false);
});

it.each(["add-on", "cloudflared"] as const)(
  "reports a signal that ends the %s, and then closes",
  async (child) => {
    const { options, pid } = await nodeProject(listening);
    const tunnel = await startAddonTunnel(options);
    cleanup.push(() => tunnel.close());
    const pids = { "add-on": await pid("add-on"), cloudflared: await pid("cloudflared") };
    process.kill(pids[child], "SIGKILL");
    expect(await tunnel.stopped).toEqual({ child, code: null, signal: "SIGKILL" });
    await tunnel.close();
    expect(Object.values(pids).map(runs)).toEqual([false, false]);
  },
);

it("stops the add-on and cloudflared when SIGTERM ends the command while it starts", async () => {
  const { directory, port, pid } = await nodeProject(listening);
  const offline = `globalThis.fetch = ((real) => (url, init) => String(url).startsWith("${publicUrl}") ? Promise.reject(new Error("no route yet")) : real(url, init))(fetch);`;
  const command = spawn(
    process.execPath,
    [
      "--import",
      `data:text/javascript,${encodeURIComponent(offline)}`,
      join(repository, "create-clockify-addon/bin/create-clockify-addon.mjs"),
      directory,
      "--tunnel",
      "addons.example.com",
      "--port",
      String(port),
    ],
    { stdio: "ignore" },
  );
  const ended = new Promise((done) => command.once("exit", done));
  cleanup.push(() => command.kill("SIGKILL"));
  const children = [await pid("add-on"), await pid("cloudflared")];
  expect(children.map(runs)).toEqual([true, true]);
  command.kill("SIGTERM");
  expect(await ended).toBe(143);
  expect(children.map(runs)).toEqual([false, false]);
});
