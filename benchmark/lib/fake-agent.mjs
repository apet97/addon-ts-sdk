// A stand-in agent for proving the runner without model calls: it copies the task's reference
// solution for the current condition into the scratch folder (or does nothing if there is none)
// and prints a result in the shape of `claude -p --output-format json`.
// Use with --sandbox off: node benchmark/run.mjs --sandbox off --agent "node <abs>/benchmark/lib/fake-agent.mjs"
import { cpSync, existsSync } from "node:fs";
import { join } from "node:path";

const { BENCH_TASK: task, BENCH_CONDITION: condition } = process.env;
// raw-twin differs from raw only in its toolkit, so it uses the raw solution.
const kind = condition === "raw-twin" ? "raw" : condition;
const solution = join(import.meta.dirname, "..", "solutions", task, kind);
if (existsSync(solution))
  cpSync(solution, condition === "platform" ? "addon" : ".", {
    recursive: true,
  });
console.log(
  JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    num_turns: 1,
    duration_ms: 1,
    total_cost_usd: 0,
    result: existsSync(solution)
      ? "copied the reference solution"
      : "no reference solution",
    usage: {
      input_tokens: 0,
      output_tokens: 0,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    },
  }),
);
