import { spawnSync } from "node:child_process";
import { builtinModules } from "node:module";
import { appendFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { checkAddonScopes } from "create-clockify-addon";
import { noWorker } from "./node-needs";
import { generateFromSpec } from "../../create-clockify-addon/src/spec.mjs";
import {
  missingInWorkers,
  missingWithNodejsCompat,
  modulesInWorkers,
} from "../../create-clockify-addon/src/worker-globals.mjs";
import { WRANGLER_COMPATIBILITY_DATE } from "../../create-clockify-addon/src/wrangler-date.mjs";

const creatorBin = resolve(
  import.meta.dirname,
  "../../create-clockify-addon/bin/create-clockify-addon.mjs",
);

/** The globals of the Node that runs this test. */
const names = spawnSync(
  process.execPath,
  [
    "--input-type=module",
    "-e",
    "console.log(JSON.stringify(Object.getOwnPropertyNames(globalThis)))",
  ],
  { encoding: "utf8" },
).stdout;

/** Those that workerd does not have. */
async function measure(compatibilityFlags: string[]): Promise<string[]> {
  const { convertV4MiniflareOptions, Miniflare } = await import("miniflare");
  const runtime = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      compatibilityDate: WRANGLER_COMPATIBILITY_DATE,
      compatibilityFlags,
      script: `export default { fetch: () => Response.json(${names}.filter((name) => !(name in globalThis))) };`,
    }),
  );
  try {
    const response = await runtime.dispatchFetch("http://localhost/");
    // An inline script also gets each module of Node as a global. `process` is one in every script.
    const missing = (await response.json()) as string[];
    return missing.filter((name) => name === "process" || !builtinModules.includes(name)).sort();
  } finally {
    await runtime.dispose();
  }
}

/** A Worker project whose action has this body, after these lines. */
async function project(body: string, before = "") {
  const directory = await mkdtemp(join(tmpdir(), "worker-globals-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await generateFromSpec({
    directory,
    spec: {
      specVersion: 2,
      key: "worker-globals",
      name: "Worker globals",
      runtime: "worker",
      store: "memory",
      actions: { token: { calledBy: "A script of the company asks for a token." } },
    } as never,
  });
  await symlink(
    resolve(import.meta.dirname, "../../node_modules"),
    join(directory, "node_modules"),
    "junction",
  );
  await mkdir(join(directory, "src/lib"));
  await writeFile(
    join(directory, "src/handlers/actions.token.ts"),
    `import { json } from "@apet97/clockify-addon-sdk/define";
import type { ActionHandler } from "../generated/contexts.js";
${before}
const handler: ActionHandler<"actions.token"> = (ctx) => {
  const text = String(ctx.body);
${body}
};
export default handler;
`,
  );
  return directory;
}

describe("the globals of a Worker project", { timeout: 300_000 }, () => {
  it("lists what workerd does not have", async ({ skip }) => {
    if (noWorker) return skip(noWorker);
    const [plain, compat] = await Promise.all([measure([]), measure(["nodejs_compat"])]);
    // The list is for each supported Node, and an older one does not have every name.
    const inThisNode = new Set<string>(JSON.parse(names) as string[]);
    const here = (list: string[]) => list.filter((name) => inThisNode.has(name)).sort();
    expect(here(Object.keys(missingInWorkers))).toEqual(plain);
    expect(here(missingWithNodejsCompat)).toEqual(compat);
  });

  it("knows the modules of Node that workerd has", async ({ skip }) => {
    if (noWorker) return skip(noWorker);
    const { convertV4MiniflareOptions, Miniflare } = await import("miniflare");
    const runtime = new Miniflare(
      convertV4MiniflareOptions({
        modules: true,
        compatibilityDate: WRANGLER_COMPATIBILITY_DATE,
        script: `export default { fetch: async () => Response.json((await Promise.all(
          ${JSON.stringify(builtinModules)}.map((name) => import("node:" + name).then(() => name, () => undefined))
        )).filter(Boolean)) };`,
      }),
    );
    try {
      const response = await runtime.dispatchFetch("http://localhost/");
      expect(await response.json()).toEqual(modulesInWorkers);
    } finally {
      await runtime.dispose();
    }
  });

  it("refuses an import of a Node module, unless it is one of types alone", async () => {
    const directory = await project(
      `  const bytes: Uint8Array | Buffer = new Uint8Array(1);
  const stats: Stats | undefined = undefined;
  return json({ size: bytes.length, stats, wait: typeof wait, text });`,
      `import type { Buffer } from "node:buffer";
import { type Stats } from "node:fs";
import { wait } from "../lib/wait.js";`,
    );
    const library = join(directory, "src/lib/wait.ts");
    await writeFile(
      library,
      'import { setTimeout as delay } from "node:timers/promises";\nexport const wait = () => delay(20);\n',
    );
    const { findings } = await checkAddonScopes({ directory });
    expect(findings.map(({ code, at }) => [code, at])).toEqual([
      ["E_WORKER_GLOBAL", "src/lib/wait.ts:1"],
    ]);
    expect(findings[0]!.message).toContain("imports node:timers/promises");
    expect(findings[0]!.message).toContain("setTimeout(done, ms)");
    await writeFile(
      library,
      "export const wait = () => new Promise((done) => setTimeout(done, 20));\n",
    );
    expect((await checkAddonScopes({ directory })).findings).toEqual([]);
    // The older name of a module, and a Worker for which the project turned Node's modules on.
    await writeFile(library, 'export { setTimeout as wait } from "timers/promises";\n');
    expect((await checkAddonScopes({ directory })).ok).toBe(false);
    const wrangler = join(directory, "wrangler.toml");
    const flags = 'compatibility_flags = ["nodejs_compat"]\n';
    await writeFile(wrangler, flags + (await readFile(wrangler, "utf8")));
    expect((await checkAddonScopes({ directory })).findings).toEqual([]);
  });

  it("takes an npm package that has the name of a Node module, because the bundler takes it too", async () => {
    const directory = await project(
      "  return json({ wait: typeof wait, text });",
      'import { wait } from "../lib/wait.js";',
    );
    const library = join(directory, "src/lib/wait.ts");
    await writeFile(library, 'export { setTimeout as wait } from "timers";\n');
    expect((await checkAddonScopes({ directory })).ok).toBe(false);
    const installed = join(directory, "src/node_modules/timers");
    await mkdir(installed, { recursive: true });
    // Its exports do not name package.json.
    const pkg = { name: "timers", version: "1.0.0", exports: "./index.js" };
    await writeFile(join(installed, "package.json"), JSON.stringify(pkg));
    await writeFile(join(installed, "index.js"), "module.exports = { setTimeout };\n");
    expect((await checkAddonScopes({ directory })).findings).toEqual([]);
    await writeFile(library, 'export { setTimeout as wait } from "node:timers";\n');
    expect((await checkAddonScopes({ directory })).ok).toBe(false);
  });

  it("refuses code that only Node can run, in a handler and in its library", async () => {
    const directory = await project(
      `  return json({ token: text ? Buffer.from(text).toString("base64") : "", id: id() });`,
      'import { id } from "../lib/id.js";',
    );
    await writeFile(
      join(directory, "src/lib/id.ts"),
      "export const id = () => globalThis.process.pid;\n",
    );
    const { ok, findings } = await checkAddonScopes({ directory });
    expect(ok).toBe(false);
    expect(findings.map(({ code, at }) => [code, at])).toEqual([
      ["E_WORKER_GLOBAL", "src/lib/id.ts:1"],
      ["E_WORKER_GLOBAL", "src/handlers/actions.token.ts:6"],
    ]);
    expect(findings[1]!.message).toContain("Use Uint8Array, TextEncoder");
    const check = spawnSync(process.execPath, [creatorBin, directory, "--check", "--strict"], {
      encoding: "utf8",
    });
    expect(check.status).toBe(1);
    expect(check.stderr).toContain("E_WORKER_GLOBAL src/handlers/actions.token.ts:6 uses Buffer");

    // The project turned Node's globals on for the deployed Worker.
    const wrangler = join(directory, "wrangler.toml");
    const text = await readFile(wrangler, "utf8");
    await writeFile(wrangler, `compatibility_flags = ["nodejs_compat"]\n${text}`);
    expect((await checkAddonScopes({ directory })).findings).toEqual([]);
    await writeFile(wrangler, text);
    await appendFile(wrangler, '# compatibility_flags = ["nodejs_compat"]\n');
    expect((await checkAddonScopes({ directory })).ok).toBe(false);
  });

  it("accepts an own name, a type and a use behind typeof", async () => {
    const directory = await project(
      `  const process = (value: string | Buffer) => ({ global: /a/g.global, value });
  const later = typeof setImmediate === "function" ? setImmediate : setTimeout;
  return json({ ...process(text), later: typeof later });`,
    );
    expect((await checkAddonScopes({ directory })).findings).toEqual([]);
  });
});
