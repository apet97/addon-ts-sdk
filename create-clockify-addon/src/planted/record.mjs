import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { recordedAnswers } from "../e2e.mjs";
import { run } from "../project-tools.mjs";

/** The tests of one page or event take seconds. */
const timeoutMs = 120_000;
/** A longer text would hide the bugs that stand above it. */
const maxShown = 6_000;

/** Record the answers of the add-on, as `npm run answers` does. Returns the text to read, or why there is none. */
export async function recordAnswers(directory) {
  const { code, output } = await run(
    "npm",
    ["run", "--silent", "answers"],
    directory,
    { timeout: timeoutMs },
  );
  if (code !== 0) return { failed: output.trim().slice(-1_000) };
  const text = (
    await readFile(join(directory, recordedAnswers), "utf8")
  ).trim();
  return {
    shown:
      text.length > maxShown
        ? `${text.slice(0, maxShown)}\n… ${recordedAnswers} holds the rest.`
        : text,
  };
}
