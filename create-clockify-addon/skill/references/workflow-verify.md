# Verify, audit and package, and change an approved add-on

`--workflow verify` does these steps in order:

1. It checks that `package.json` still holds the generated verify scripts.
2. It runs `npm run verify`. Its last step, `npm run planted -- --within 60`, changes one thing in a copy of the project and runs the tests on it: the period one week early, the last entry lost, a length that is always 0. A bug that no test notices fails the `planted` check of the workflow, which tries the bugs that the time limit left out. Write the check that the message names, with expected values that the test works out itself. Do not weaken a test. List bugs of your own in `tests/planted.json` as `{ bug, file, from, to }`.
3. It runs the approved `workflow/invariants.ts` from a runner that it writes from the generator template. So an edited `tests/invariants.test.ts` cannot hide a broken rule. The hash of the file must still match the approval.
4. It runs the local host with `--offline`.

In an outer sandbox where `sandbox-exec` cannot nest (`sandbox_apply: Operation not permitted`), add `--no-offline`. When an invariant fails, the report shows the steps, faults and seed that broke it. Fix the code. If the invariant itself is wrong, change it and get a new approval. Never weaken an approved invariant to make a run pass.

`--workflow audit` runs the readiness audit. Fix each `fail` line (see `readiness.md`). A passing verify records `workflow/verified.json`, and a passing audit after it adds to the file.

`--workflow preview --dry-run` builds `dist/preview`. It holds a self-contained Node bundle with a Dockerfile, or a Worker bundle with its `wrangler.toml`. It also holds `preview.json`, with the approval digest, the bundle hash, the deploy commands and the blockers. Blockers include a placeholder key or D1 ID, an unattended approval, and code that has not passed `--workflow verify` and then `--workflow audit` since the approval. The preview fails until verify and the audit pass for the current code. The dry run starts a Node bundle offline with throwaway settings and compares the manifest that it serves with `manifest.json`. The workflow never deploys. A person runs the deploy commands, then installs the preview from `<preview-url>/manifest` in a developer workspace.

| It stops at | Because | Do this |
| --- | --- | --- |
| proposal | A file is missing, or the invariants name no rule or no step | Write the file the message names, then propose. |
| proposal | A question has no answer (`E_WORKFLOW_UNDECIDED`) | Ask the person, write the answers in `decisions`, then propose. |
| proposal | A later step would refuse the spec or the invariants (`E_WORKFLOW_FINDINGS`) | Correct each finding in the list, then propose. |
| approval | No approval, or the files changed since it | Show `workflow/PROPOSAL.md` to the person and wait for their approval. |
| install | The SDK, client or testkit does not load | `npm install`. |
| complete | A handler is still the generated stub | Write it. |
| verify | `npm run verify`, the approved invariants or the local host failed | Fix the code; the message has the output. Never edit the invariants test or the verify scripts to pass. |
| verify | `planted`: no test notices a planted bug | Write the check that the message names. An invariant that you change needs a new approval. |
| verify | `scripts`: package.json changes the generated verify scripts | Restore the scripts the message names. |
| verify | The host says `sandbox-exec could not apply the offline profile` | Run again with `--no-offline`. |
| verify | The trace says `twin has no recording for <operation>` | Neither a recording nor the behaviour model decides that request (or the invariants set `decisions: "recorded"`). Use a request the twin answers if one does the job; otherwise keep the invariant, test that path with a wrapped `fetch`, and report the gap. |
| audit | A readiness check failed | Fix each failed check. |
| preview | The bundle did not build or serve its manifest | Fix the build or the startup error it shows. |
| preview | Verify or the audit has not passed for the current code | Run `--workflow verify`, then `--workflow audit`. |

## Change an approved add-on

Edit the spec, the invariants or the request, then run `--workflow propose` again. "Changes since the approval" in `workflow/PROPOSAL.md` lists each new, dropped and changed scope, operation, webhook, handler, job state, migration, invariant, decision and spec field. Show this list to the person first. `Migration needed` marks stored data that the change would break: write that migration, then propose again. The old approval does not cover the new proposal, so stop for a new approval. When nothing changed, the command prints one line that starts with `Nothing changed since`, and the approval stays valid.

When Clockify changes an operation, find the code that uses it: `create-clockify-addon <dir> --impact projects.create`, or `--impact @drift-report.json` for the drifted operations of a drift report. `<dir>` is one project or a folder of projects. It prints each handler, what runs it, and the file and line of each call, also when a helper such as `timeEntriesIn` makes the call. When a line says that no call was found, read that handler: the command does not see a call on a client typed as `any`. Add `--json` for a tool.
