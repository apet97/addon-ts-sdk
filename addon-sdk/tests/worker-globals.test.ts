import { spawnSync } from "node:child_process";
import { builtinModules } from "node:module";
import { appendFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { checkAddonScopes } from "create-clockify-addon";
import { older, projectNode } from "../../create-clockify-addon/src/node-version.mjs";
import { generateFromSpec } from "../../create-clockify-addon/src/spec.mjs";
import {
  missingInWorkers,
  missingWithNodejsCompat,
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
  // miniflare does not load on the oldest Node of the packages.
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

describe("the globals of a Worker project", { timeout: 120_000 }, () => {
  it.skipIf(older(process.versions.node, projectNode))(
    "lists what workerd does not have",
    async () => {
      const [plain, compat] = await Promise.all([measure([]), measure(["nodejs_compat"])]);
      // The list is for each supported Node, and an older one does not have every name.
      const inThisNode = new Set<string>(JSON.parse(names) as string[]);
      const here = (list: string[]) => list.filter((name) => inThisNode.has(name)).sort();
      expect(here(Object.keys(missingInWorkers))).toEqual(plain);
      expect(here(missingWithNodejsCompat)).toEqual(compat);
    },
  );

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
