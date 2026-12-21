// For each kept benchmark project: how it reads time entries, and whether the kit's own checks pass on it.
// Usage: node analyse.mjs <name>=<results folder>=<work root> ...   (work root: $TMPDIR/clockify-bench/<run id>)
// Writes analysis.json beside this script and prints a Markdown table (projects.md here).
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const READERS = ["timeEntriesIn", "entriesInPeriod", "entriesStartingIn", "entryListBounds", "listForUser"];
const STAGES = ["verify:fast", "test", "lint", "format:check"];

/** The entry readers a project's own source names, most specific first, tests and generated code apart. */
function readers(project) {
    const src = join(project, "src");
    if (!existsSync(src)) return [];
    const files = execFileSync("find", [src, "-name", "*.ts", "-not", "-path", "*/generated/*"], { encoding: "utf8" }).split("\n").filter(Boolean);
    const text = files.map((file) => readFileSync(file, "utf8")).join("\n");
    return READERS.filter((name) => new RegExp(`\\b${name}\\b`).test(text));
}

function stage(project, name) {
    const run = spawnSync("npm", ["run", "-s", name], { cwd: project, encoding: "utf8", timeout: 300_000, env: { ...process.env, npm_config_offline: "true" } });
    const output = `${run.stdout ?? ""}\n${run.stderr ?? ""}`;
    return { ok: run.status === 0, codes: [...new Set(output.match(/\bE_[A-Z_]+\b/g) ?? [])] };
}

const rows = [];
for (const spec of process.argv.slice(2)) {
    const [name, results, workRoot] = spec.split("=");
    for (const key of readdirSync(join(results, "runs")).sort()) {
        if (!existsSync(join(results, "runs", key, "result.json"))) continue; // still running
        const result = JSON.parse(readFileSync(join(results, "runs", key, "result.json"), "utf8"));
        const [task, , repeat] = key.split("__");
        const project = join(workRoot, "scratch", key, "addon");
        const row = { kit: name, task, repeat, status: result.status, hidden: `${(result.tests ?? []).filter((t) => t.passed).length}/${(result.tests ?? []).length}`, project: existsSync(project) };
        if (row.project) {
            row.readers = readers(project);
            row.stages = {};
            for (const s of STAGES) row.stages[s] = stage(project, s);
        }
        rows.push(row);
        console.error(name, key, row.status, row.readers?.join("+"), STAGES.map((s) => (row.stages?.[s]?.ok ? "ok" : "FAIL")).join(" "), row.stages?.["verify:fast"]?.codes.join(",") ?? "");
    }
}
writeFileSync(join(import.meta.dirname, "analysis.json"), JSON.stringify(rows, null, 2) + "\n");

const cell = (list, pick) => `${list.filter(pick).length}/${list.length}`;
console.log("| Kit | Task | Hidden tests pass | Kit's spec and type check passes (`verify:fast`) | Own tests pass | Lint passes | Format passes | Entry readers used | Refusal codes of `verify:fast` |");
console.log("| --- | --- | --- | --- | --- | --- | --- | --- | --- |");
const groups = new Map();
for (const row of rows) groups.set(`${row.kit}|${row.task}`, [...(groups.get(`${row.kit}|${row.task}`) ?? []), row]);
for (const [key, list] of groups) {
    const [kit, task] = key.split("|");
    const built = list.filter((row) => row.project);
    const used = [...new Set(built.map((row) => row.readers.join("+") || "none"))].join("; ");
    const codes = [...new Set(built.flatMap((row) => row.stages["verify:fast"].codes))].join(", ");
    console.log(`| ${kit} | ${task} | ${cell(list, (r) => r.status === "passed")} | ${cell(built, (r) => r.stages["verify:fast"].ok)} | ${cell(built, (r) => r.stages.test.ok)} | ${cell(built, (r) => r.stages.lint.ok)} | ${cell(built, (r) => r.stages["format:check"].ok)} | ${used} | ${codes} |`);
}
