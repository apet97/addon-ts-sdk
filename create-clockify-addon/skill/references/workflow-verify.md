# Verify, audit and package, and change an approved add-on

`--workflow verify` does these steps in order:

1. It checks that `package.json` still holds the generated verify scripts.
2. It runs `npm run verify` (types, spec, scopes, lint, format, the tests). Its last step, `npm run planted -- --within 60`, changes one thing in a copy of the project and runs the tests on it: the period one week early, the last entry lost, a length that is always 0. The `planted` check of the workflow also tries the bugs that the time limit left out, and fails for a bug that no test notices. When nobody recorded the answers yet, `npm run verify` records and shows them: read each one, then run it again. For a bug that stays, write the check that the message names, with expected values that the test works out itself. Do not weaken a test. List your own bugs in `tests/planted.json` as `{ bug, file, from, to }`.
3. It runs the approved `workflow/invariants.ts` against the twin with faults, from its own runner, so an edited `tests/invariants.test.ts` cannot hide a broken rule. The hash of the file must match the approval.
4. It runs the local host, on macOS with `--offline`: it installs, requests each page, delivers each declared webhook, uninstalls and must find no data left. It opens no browser: for that, run `--host --screenshots <directory>`.

The `twin` check fails when the twin refused a request of the add-on with 501. When an invariant fails, the report shows the steps, faults and seed that broke it. Fix the code. When the invariant itself is wrong, change it and get a new approval. Never weaken an approved invariant to make a run pass. In an outer sandbox where `sandbox-exec` cannot nest (`sandbox_apply: Operation not permitted`), add `--no-offline`.

`--workflow audit` runs the readiness audit, with the static scope check and the invariants of the project. Fix each `fail` line (see `readiness.md`). Its `approval` check warns about an unattended approval. A passing verify records `workflow/verified.json`, and a passing audit after it adds to the file.

`--workflow preview --dry-run` builds `dist/preview`: a self-contained Node bundle with a Dockerfile, or a Worker bundle, and `preview.json` with the approval digest, bundle hash, deploy commands and blockers. For a Worker, the command deploys a test Worker with its own database (`deploy.md`). A blocker is a placeholder key, a missing `wrangler.test.toml`, an unattended approval, or code that has not passed verify and then audit since the approval. The preview fails until both pass for the current code. The dry run starts a Node bundle offline with throwaway settings and compares its manifest with `manifest.json`. The workflow never deploys. A person runs the deploy commands, then installs the preview from `<preview-url>/manifest` in a developer workspace.

| It stops at | Because | Do this |
| --- | --- | --- |
| proposal | A file is missing, or the invariants name no rule or no step | Write the file that the message names, then propose. |
| proposal | `E_WORKFLOW_UNDECIDED` or `E_WORKFLOW_FINDINGS` | Answer each question in `decisions` and correct each finding, then propose. |
| approval | No approval, or the files changed since it | Show `workflow/PROPOSAL.md` to the person and wait. |
| install | The SDK, client or testkit does not load | `npm install` |
| complete | A handler is still the generated stub | Write it. |
| verify | `npm run verify`, the approved invariants or the local host failed | Fix the code: the message has the output. Never edit the invariants test or the verify scripts to pass. |
| verify | `planted` | Write the check that the message names. A changed invariant needs a new approval. |
| verify | `scripts`: `package.json` changes the generated verify scripts | Restore the scripts that the message names. |
| verify | `sandbox-exec could not apply the offline profile` | Run again with `--no-offline`. |
| verify | `twin has no recording for <operation>` | Neither a recording nor the behaviour model decides that request, or the invariants set `decisions: "recorded"`. Use a request that the twin answers. When none does the job, keep the invariant, test that path with a wrapped `fetch` and report the gap. |
| audit | A readiness check failed | Fix each failed check. |
| preview | The bundle did not build or serve its manifest | Fix the error that it shows. |
| preview | Verify or the audit has not passed for the current code | Run `--workflow verify`, then `--workflow audit`. |

## Change an approved add-on

Edit the spec, the invariants or the request, then run `--workflow propose` again. "Changes since the approval" in `workflow/PROPOSAL.md` lists each new, dropped and changed scope, operation, webhook, handler, job state, migration, invariant, decision and spec field. Show this list to the person first. `Migration needed` marks stored data that the change would break: write that migration, then propose again. The new proposal needs a new approval. When nothing changed, the command prints a line that starts with `Nothing changed since`, and the approval stays valid.

When Clockify changes an operation, find the code that uses it: `create-clockify-addon <dir> --impact projects.create`, or `--impact @drift-report.json` for the drifted operations of a drift report. `<dir>` is one project or a folder of projects. It prints each handler, what runs it, and the file and line of each call, also through a helper such as `timeEntriesIn`. When a line says that no call was found, read that handler: the command does not see a call on a client typed as `any`. Add `--json` for a tool.
