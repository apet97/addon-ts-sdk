import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

/** The workflow's own files. The generator leaves the `workflow/` folder alone. */
export const workflowFiles = Object.freeze({
  request: "workflow/request.md",
  spec: "addon.spec.json",
  invariants: "workflow/invariants.ts",
  proposal: "workflow/PROPOSAL.md",
  approval: "workflow/approval.json",
  /** Written by a passing verify, and given an `audit` entry by a passing audit after it. */
  verified: "workflow/verified.json",
});

/**
 * Set while the workflow runs `npm run verify`. It runs the approved invariants itself, so their test skips, and it
 * needs the verdict on every planted bug, so `--within` does not end that run.
 */
export const workflowRunsInvariants = "CLOCKIFY_WORKFLOW_RUNS_INVARIANTS";

/** JSON with sorted keys, so two spellings of the same spec hash alike. */
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  return `{${Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
    .join(",")}}`;
}

export const sha256 = (text) => createHash("sha256").update(text).digest("hex");

/** The generator rewrites addon.spec.json in its own key order and adds $schema, so the spec is hashed by content. */
export function specContent({ $schema: _schema, ...content }) {
  return content;
}

export async function read(directory, name) {
  try {
    return await readFile(join(directory, name), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}

/** What to say about a proposal without an approval, or undefined. Only a person can approve, so it stops nothing. */
export async function unapproved(directory) {
  const [proposal, approval] = await Promise.all([
    read(directory, workflowFiles.proposal),
    read(directory, workflowFiles.approval),
  ]);
  if (proposal === undefined || approval !== undefined) return undefined;
  return `Nobody has approved ${workflowFiles.proposal}. A person reviews it and runs create-clockify-addon . --workflow approve --by "<name>" at a terminal. An agent never approves its own proposal.`;
}

/**
 * What the approval of a project does not cover, as one finding, or undefined when it covers the files or there is
 * none. It compares the files that the author writes. The text of the proposal also changes with the creator.
 */
export async function approvalFinding(directory) {
  const text = await read(directory, workflowFiles.approval);
  if (text === undefined) return undefined;
  let approval;
  try {
    approval = JSON.parse(text);
  } catch {
    // Without a record that can be read, each file below counts as changed.
  }
  const changed = [];
  for (const name of [
    workflowFiles.request,
    workflowFiles.spec,
    workflowFiles.invariants,
  ]) {
    const current = await read(directory, name);
    const hashed =
      name === workflowFiles.spec && current !== undefined
        ? canonical(specContent(JSON.parse(current)))
        : current;
    if (hashed === undefined || approval?.files?.[name] !== sha256(hashed))
      changed.push(name);
  }
  return changed.length
    ? {
        code: "E_APPROVAL_STALE",
        message: `The approval in ${workflowFiles.approval} is out of date. It does not cover ${changed.join(", ")}, which changed since. Run create-clockify-addon --workflow propose. Then a person reviews ${workflowFiles.proposal} and runs --workflow approve at a terminal.`,
      }
    : undefined;
}
