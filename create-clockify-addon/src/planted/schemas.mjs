import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const schemaDrop = fileURLToPath(new URL("./schema-drop.mjs", import.meta.url));
/** How long the end of a run waits for PostgreSQL. */
const DROP_MS = 15_000;

/** The names in lines of JSON. A process that was stopped can leave a line without its end. */
const namesIn = (lines) =>
  lines
    .split("\n")
    .slice(0, -1)
    .map((line) => JSON.parse(line));

/**
 * Drop the schemas in `file`, which the tests that were killed left, and say on stderr which ones stay. Nobody can wait
 * for a promise after a signal, so this blocks.
 */
export function dropSchemas(directory, file) {
  if (!existsSync(file)) return;
  const names = [...new Set(namesIn(readFileSync(file, "utf8")))];
  const { stdout, stderr, error } = spawnSync(
    process.execPath,
    [schemaDrop, directory, JSON.stringify(names)],
    { timeout: DROP_MS, encoding: "utf8" },
  );
  const gone = new Set(namesIn(stdout ?? ""));
  const left = names.filter((name) => !gone.has(name));
  if (!left.length) return;
  const drops = left.map(
    (name) => `DROP SCHEMA "${name.replaceAll('"', '""')}" CASCADE;`,
  );
  const why =
    error?.code === "ETIMEDOUT"
      ? `PostgreSQL did not end this in ${DROP_MS / 1000} s.`
      : stderr?.trim().replaceAll("\n", " ") || error?.message;
  console.error(
    `warn The planted bugs left schemas in the database of CLOCKIFY_TEST_POSTGRES_URL. Remove them yourself: ${drops.join(" ")} The reason: ${why}`,
  );
}
