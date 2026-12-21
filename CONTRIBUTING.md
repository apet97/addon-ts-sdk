# Contributing

An AI agent starts with [AGENTS.md](AGENTS.md): the hard limits, the command table, the layout and
the engineering rules. This file owns the setup steps and the detail of the edit-verify loop.

## Prerequisites and setup

The published packages support Node 22.13.0 or newer. The examples and the complete gate need
Node 24.15 or newer. Make changes on a topic branch or isolated worktree. The Clockify client and
the testkit come from a `clockify-ts-sdk` checkout next to this one, so clone it as a sibling
folder and run:

```bash
npm run local:setup
```

It installs the locked workspace, builds both checkouts and links them. The SDK and creator are
separate npm workspaces. Run commands from the repository root unless a guide says otherwise.

## Work in focused loops

Start with the narrowest test that covers the behavior you are changing:

```bash
npm test -w @apet97/clockify-addon-sdk -- tests/<file>.test.ts
```

1. **While you edit:** run `npm run verify:quick`. It reads the changed files: the working tree
   against `HEAD`, plus untracked files. Use `-- --base <ref>` for a branch, or `-- <paths>`. It
   runs only the tests that import those files (directly, through other files, by name, or by a
   spawned file name). It also runs the incremental type-check of each touched package and the
   checks those paths select: `verify:docs` for Markdown, `docs:agents:check` for spec, SDK or
   example sources, and `verify:generated` for schemas. `-- --dry-run` prints the plan.
   `-- --deep` also follows imports through widely imported files such as `src/index.ts`. The full
   suite covers built-output tests (`*.built.test.ts`) and effects across packages.
2. **Before a push:** run `npm run verify:full`. It checks (or builds) the paired client and builds
   the SDK. Then it runs `npm test` (every project), `type-check`, `verify:generated`,
   `verify:docs`, `docs:agents:check`, `verify:formal` and `proofs:check` as concurrent lanes. It
   prints one line per lane and keeps each log in `node_modules/.cache/verify-full/`.
3. **The complete gate:** `npm run ci:verify`. CI runs it. It includes type-checking, generated
   drift, documentation checks, coverage, lint, formatting, builds, package and scaffold proof, and
   audits.

On a busy machine, `VERIFY_MAX_WORKERS=2 npm run verify:quick -- --serial` limits the test workers
and runs one step at a time.

Measured on 2026-12-19 on 8 cores, with other jobs holding the load average at 20-170 (a quiet
machine is faster): a one-file change took about 20 s in an example or the creator, 1.5-2 minutes
for a script whose test builds a checkout, and 1.5-9 minutes in `addon-sdk/src`. Workerd and
PostgreSQL tests take most of the time, and they time out under that load. A change behind
`src/index.ts` or `src/clockify/index.ts` reaches its tests only with `-- --deep`: a planted length
bug in `src/shared/constant-time.ts` passed the default selection.

Run `npm run verify:docs` after authored Markdown changes.

## Generated and public surfaces

- Never edit `addon-sdk/src/clockify/generated/**` directly. Change the vendored schema or generator,
  update provenance deliberately, run `npm run generate -w @apet97/clockify-addon-sdk`, and review
  the generated diff.
- Update `addon-sdk/public-api.snapshot.md` only for an intentional public declaration change by
  building first, then running
  `npm run verify:public-api -w @apet97/clockify-addon-sdk -- --update` and reviewing the snapshot.
- Preserve `addon-sdk/THIRD_PARTY_NOTICES.md` when static validator generation changes. The packed
  consumer gate verifies that the required notices ship.
- Do not edit numbered `MARKETPLACE_DOCS/**` snapshots as if they were authored documentation.

## Documentation ownership

- Builder work belongs in `docs/getting-started.md`, `docs/how-an-addon-works.md`, and
  `docs/guides/**`.
- Package and API reference belongs in `addon-sdk/README.md`, `addon-sdk/docs/**`, and
  `create-clockify-addon/README.md`.
- Architecture, quality, publication, live evidence, migration, and parity records belong in
  `docs/maintainers/**`.
- Generated project README changes belong in the creator template source, not temporary scaffold
  output. Historical and ignored local execution notes are not active repository documentation.

The first line of `CLAUDE.md` is `@AGENTS.md`. Keep that pointer. The docs gate checks it, the
required sections of `AGENTS.md`, local links and anchors, required builder navigation, and
configured stale claims.

## Commit and publication boundaries

Keep commits scoped to one concern and include focused regression coverage plus user-visible docs
when behavior changes. Start the commit title with the area and say the effect, as the titles in
`git log` do (for example `Benchmark: a run leaves no process behind`). In the body, say what was
wrong, what changed and how the test proves it. Do not commit build output, coverage, tarballs, credentials, private keys,
tokens, live Clockify payloads, or unrelated working-tree changes. Run `git diff --check` before
committing.

Contribution verification does not authorize a push or release. The maintainer pushes to `main`
with `scripts/ship.sh`, described under "Delivery" in [AGENTS.md](AGENTS.md). Do not change package versions,
publication settings, release credentials, or run `npm publish` without explicit npm-owner approval
for the exact packages and versions. Do not run `release:verify` against unchanged published
versions; its publish dry-run must enforce npm's immutable-version boundary.
