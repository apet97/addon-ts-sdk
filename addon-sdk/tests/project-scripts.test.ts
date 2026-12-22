import { spawnSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { format } from "prettier";
import { checkAddonReadiness, checkAddonScopes } from "create-clockify-addon";
import {
  addon,
  entryList,
  project,
  script,
  timeoutMs,
  verifyWithoutPlanted,
  view,
  withKitHelper,
} from "./creator-projects";

describe("the format of a generated project", () => {
  it(
    "fails verify on a badly formatted handler, names npm run format, and passes after it",
    async () => {
      // This handler is correct, but Prettier wraps its long import line.
      const source = withKitHelper(', { userId: ctx.userId, types: ["REGULAR"] }');
      const directory = await addon([entryList], source);
      const failed = script(directory, "verify");
      expect(failed.status).not.toBe(0);
      expect(failed.output).toContain(`[warn] src/handlers/${view}.ts`);
      expect(failed.output).toContain("npm run format");

      expect(script(directory, "format")).toMatchObject({ status: 0 });
      expect(await readFile(join(directory, `src/handlers/${view}.ts`), "utf8")).toBe(
        await format(source, { parser: "typescript" }),
      );
      expect(script(directory, "format:check")).toMatchObject({ status: 0 });
      const passed = verifyWithoutPlanted(directory);
      expect(passed.status, passed.output).toBe(0);
    },
    timeoutMs,
  );
});

describe("temporary folders in a generated project", () => {
  it(
    "passes the format check and lint when a killed run left its folder behind",
    async () => {
      const directory = await addon(
        [entryList],
        await format(withKitHelper(', { userId: ctx.userId, types: ["REGULAR"] }'), {
          parser: "typescript",
        }),
      );
      // A killed --workflow verify and a killed planted-bug test each leave a folder of TypeScript files in the
      // project root. Neither Prettier nor ESLint accepts this file.
      for (const folder of [".workflow-invariants-Ab12Cd", `.planted-${crypto.randomUUID()}`]) {
        await mkdir(join(directory, folder, "src"), { recursive: true });
        await writeFile(join(directory, folder, "src/left.ts"), "const   unused = 1\n");
      }
      const checked = script(directory, "format:check");
      expect(checked.status, checked.output).toBe(0);
      const linted = script(directory, "lint");
      expect(linted.status, linted.output).toBe(0);
      const ignored = (await readFile(join(directory, ".gitignore"), "utf8")).split("\n");
      expect(ignored).toEqual(expect.arrayContaining([".workflow-invariants-*/", ".planted-*/"]));
    },
    timeoutMs,
  );
});

describe("the lint rules of a generated project", () => {
  it(
    "accept a guard on a value that the types call never null, and reject a switch that misses a case",
    async () => {
      const directory = await addon(
        [entryList],
        await format(withKitHelper(', { userId: ctx.userId, types: ["REGULAR"] }'), {
          parser: "typescript",
        }),
      );
      const file = join(directory, "src/lib/entries.ts");
      const source = `type Entry = { type: "REGULAR" | "BREAK"; timeInterval: { start: string } };

export const startOf = (entry: Entry) => entry.timeInterval?.start ?? "";

export function label({ type }: Entry) {
  let text = "";
  switch (type) {
    case "REGULAR":
      text = "Work";
      break;
    case "BREAK":
      text = "Break";
      break;
  }
  return text;
}
`;
      await mkdir(join(directory, "src/lib"), { recursive: true });
      await writeFile(file, source);
      const passed = verifyWithoutPlanted(directory);
      expect(passed.status, passed.output).toBe(0);

      await writeFile(file, source.replace(/ {4}case "BREAK":\n.*\n.*\n/, ""));
      const failed = script(directory, "verify");
      expect(failed.status).not.toBe(0);
      expect(failed.output).toContain('Cases not matched: "BREAK"');
      expect(failed.output).toContain("@typescript-eslint/switch-exhaustiveness-check");
    },
    timeoutMs,
  );
});

describe("the start code in the README of the benchmark's platform toolkit", () => {
  // Agents copy it word for word. In benchmark run 2 it was not in the project's format, and correct add-ons failed
  // their own verify only because of it.
  it(
    "passes the format check, lint and the type check of a generated project",
    async () => {
      const file = new URL("../../benchmark/templates/platform/README.md", import.meta.url);
      const [, code] = /^```ts\n(.*?)^```$/ms.exec(await readFile(file, "utf8"))!;
      const directory = await addon([entryList]);
      await writeFile(join(directory, "src/index.ts"), code!);
      for (const name of ["format:check", "lint", "typecheck"]) {
        const { status, output } = script(directory, name);
        expect(status, `${name}\n${output}`).toBe(0);
      }
    },
    timeoutMs,
  );
});

describe("the Stop hook of a generated project", () => {
  it(
    "formats the project, then reports a lint error on stderr with exit code 2",
    async () => {
      // This handler passes the type check. Prettier wraps its long import line, and ESLint rejects the unused variable.
      const source = withKitHelper(', { userId: ctx.userId, types: ["REGULAR"] }').replace(
        "  let hours = 0;\n",
        "  let hours = 0;\n  const unused = 1;\n",
      );
      expect(source).toContain("const unused = 1;");
      const directory = await addon([entryList], source);
      const file = join(directory, `src/handlers/${view}.ts`);
      const settings = JSON.parse(await readFile(join(directory, ".claude/settings.json"), "utf8"));
      const { command } = settings.hooks.Stop[0].hooks[0] as { command: string };
      const stop = () => spawnSync("sh", ["-c", command], { cwd: directory, encoding: "utf8" });

      const blocked = stop();
      expect(blocked.status, blocked.stderr).toBe(2);
      expect(blocked.stdout).toBe("");
      expect(blocked.stderr).toContain(`src/handlers/${view}.ts`);
      expect(blocked.stderr).toContain("@typescript-eslint/no-unused-vars");
      const formatted = await format(source, { parser: "typescript" });
      expect(formatted).not.toBe(source);
      expect(await readFile(file, "utf8")).toBe(formatted);

      await writeFile(file, formatted.replace("  const unused = 1;\n", ""));
      expect(stop()).toMatchObject({ status: 0, stdout: "" });
    },
    timeoutMs,
  );
});

describe("a handler that is still the generated stub", () => {
  it(
    "is pending in verify:fast, fails verify and the readiness check by name, and passes both once written",
    async () => {
      const directory = await addon([entryList]);
      const unwritten = `E_OPERATION_UNUSED ${view} lists ${entryList} in uses, but its handler is still the generated stub.`;
      // The Stop hook runs verify:fast after each step of the work, so an unwritten handler must not block it.
      const fast = script(directory, "verify:fast");
      expect(fast.status, fast.output).toBe(0);
      expect(fast.output).toContain(`pending ${unwritten}`);
      const full = script(directory, "verify");
      expect(full.status).not.toBe(0);
      expect(full.output).toContain(unwritten);
      expect(full.output).not.toContain(`pending ${unwritten}`);
      const ready = await checkAddonReadiness({ directory, audit: false, planted: false });
      expect(ready.ready).toBe(false);
      expect(ready.checks.find(({ id }) => id === "scopes")).toMatchObject({
        status: "fail",
        message: expect.stringContaining(unwritten),
      });

      await writeFile(
        join(directory, `src/handlers/${view}.ts`),
        await format(withKitHelper(', { userId: ctx.userId, types: ["REGULAR"] }'), {
          parser: "typescript",
        }),
      );
      for (const written of [script(directory, "verify:fast"), verifyWithoutPlanted(directory)]) {
        expect(written.status, written.output).toBe(0);
        expect(written.output).not.toContain("pending");
      }
    },
    timeoutMs,
  );

  it(
    "names the view or action that does the work of a page, and otherwise both ways to end",
    async () => {
      const action = (id: string, resource: string) => `
import { json } from "@apet97/clockify-addon-sdk/define";
import type { ActionHandler } from "../generated/handlers.js";

const handler: ActionHandler<"${id}"> = async (ctx) =>
  json(await ctx.clockify.${resource}.list({ "page-size": 1 }));
export default handler;
`;
      const page = (type: string, operation: string, own: object) => ({
        type,
        uses: [operation],
        ...own,
      });
      const week = "components.hours.views.week";
      const archive = "components.tags.actions.archive";
      const directory = await project(
        {
          components: {
            hours: page("sidebar", entryList, { views: { week: { uses: [entryList] } } }),
            tags: page("timeoff.tab", "tags.list", {
              actions: { archive: { uses: ["tags.list"] } },
            }),
            projects: page("approvals.tab", "projects.list", { views: { open: {} } }),
            // Only the view of another page calls it, and that view does not do the work of this page.
            other: page("reports.tab", entryList, { views: { people: { uses: ["users.list"] } } }),
          },
          actions: { close: { uses: ["projects.list"] } },
          lifecycle: { statusChanged: { uses: ["workspaces.get"] } },
        },
        {
          [week]: withKitHelper(', { userId: ctx.userId, types: ["REGULAR"] }').replace(view, week),
          [archive]: action(archive, "tags"),
          "actions.close": action("actions.close", "projects"),
        },
      );
      const { findings } = await checkAddonScopes({ directory });
      const unused = findings.filter(({ code }) => code === "E_OPERATION_UNUSED");
      const both = "Implement it, or remove the operation from uses.";
      expect(
        Object.fromEntries(
          unused.map(({ item, message }) => [item, message.split("the generated stub. ")[1]]),
        ),
      ).toEqual({
        "components.hours": `${week} calls it already. Remove it from the uses of components.hours.`,
        "components.tags": `${archive} calls it already. Remove it from the uses of components.tags.`,
        "components.projects":
          "actions.close calls it already. Remove it from the uses of components.projects.",
        "components.other": both,
        "lifecycle.statusChanged": both,
        // A view does nothing without its code, so another list is no way to end.
        "components.other.views.people": "Implement it.",
      });
    },
    timeoutMs,
  );

  it(
    "is still the stub after a change of its format",
    async () => {
      const directory = await addon([entryList]);
      const file = join(directory, `src/handlers/${view}.ts`);
      const stub = await readFile(file, "utf8");
      const styled = await format(stub, { filepath: file, singleQuote: true, useTabs: true });
      expect(styled).not.toBe(stub);
      await writeFile(file, styled);
      const { findings } = await checkAddonScopes({ directory });
      expect(findings.find(({ item }) => item === view)).toMatchObject({
        code: "E_OPERATION_UNUSED",
        stub: true,
      });
    },
    timeoutMs,
  );
});
