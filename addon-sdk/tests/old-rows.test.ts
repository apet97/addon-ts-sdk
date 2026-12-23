import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { compileSpec } from "../../create-clockify-addon/src/compile.mjs";

const NOTES =
  "CREATE TABLE notes (workspace_id TEXT NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('a', 'b')), body TEXT, PRIMARY KEY (workspace_id, id))";
const stores = [
  ["node", "sqlite"],
  ["worker", "d1"],
  ["node", "postgres"],
] as const;
const compile = (
  [runtime, store]: readonly [string, string],
  ...versions: readonly (readonly string[])[]
) =>
  compileSpec({
    specVersion: 2,
    key: "old-rows",
    name: "Old rows",
    description: "Keeps notes.",
    runtime,
    store,
    migrations: versions.map((statements, index) => ({ version: index + 1, statements })),
  } as never);

describe("a migration of a table that holds rows in the installations of the last release", () => {
  it.each(stores)("%s with %s: a new required column needs a value for them", (...target) => {
    expect(() =>
      compile(target, [NOTES], ["ALTER TABLE notes ADD COLUMN lang TEXT NOT NULL"]),
    ).toThrow(
      /migrations\.2\.statements\[0\].*notes that has rows.*Give the new column lang a DEFAULT/,
    );
    // A later release than the one that made the table, after a change without a fault.
    expect(() =>
      compile(
        target,
        [NOTES],
        ["ALTER TABLE notes ADD COLUMN a INTEGER"],
        ["UPDATE notes SET a = 1", 'ALTER TABLE "notes" ADD "lang" TEXT NOT NULL'],
      ),
    ).toThrow(/migrations\.3\.statements\[1\]/);
  });

  it.each(stores)("%s with %s: takes each change that gives them one", (...target) => {
    for (const statements of [
      ["ALTER TABLE notes ADD COLUMN lang TEXT NOT NULL DEFAULT 'en'"],
      ["ALTER TABLE notes ADD COLUMN lang TEXT", "UPDATE notes SET lang = 'en'"],
      ["DELETE FROM notes", "ALTER TABLE notes ADD COLUMN lang TEXT NOT NULL"],
      [
        "CREATE TABLE extra (workspace_id TEXT NOT NULL)",
        "ALTER TABLE extra ADD COLUMN lang TEXT NOT NULL",
      ],
      [
        "ALTER TABLE notes RENAME TO notes_before",
        NOTES.replace("body TEXT", "body TEXT, lang TEXT NOT NULL"),
        "INSERT INTO notes (workspace_id, id, kind, lang) SELECT workspace_id, id, kind, 'en' FROM notes_before",
        "DROP TABLE notes_before",
      ],
      // The value comes from the row, so only the rows of the add-on tell whether each has one.
      [
        "CREATE TABLE languages (workspace_id TEXT NOT NULL, lang TEXT NOT NULL)",
        "INSERT INTO languages (workspace_id, lang) SELECT workspace_id, NULLIF(body, 'x') FROM notes",
      ],
    ])
      expect(() => compile(target, [NOTES], statements), statements.join("; ")).not.toThrow();
  });

  it.each(stores.slice(0, 2))("%s with %s: a copy names each required column", (...target) => {
    expect(() =>
      compile(
        target,
        [NOTES],
        [
          "ALTER TABLE notes RENAME TO notes_before",
          NOTES.replace("body TEXT", "body TEXT, lang TEXT NOT NULL"),
          "INSERT INTO notes (workspace_id, id, kind, body) SELECT workspace_id, id, kind, body FROM notes_before",
          "DROP TABLE notes_before",
        ],
      ),
    ).toThrow(/migrations\.2\.statements\[2\].*lang/);
  });

  it("takes the migrations of every example", () => {
    const examples = resolve(import.meta.dirname, "../../examples");
    const judged = readdirSync(examples).filter((name) => {
      let spec;
      try {
        spec = JSON.parse(readFileSync(resolve(examples, name, "addon.spec.json"), "utf8"));
      } catch {
        return false;
      }
      if (!(spec.migrations?.length > 1)) return false;
      compileSpec(spec, { directory: resolve(examples, name) });
      return true;
    });
    expect(judged).toContain("weekly-report");
    expect(judged.length).toBeGreaterThan(6);
  });
});
