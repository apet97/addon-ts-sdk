# Quick start: from a request to an installed add-on

The shortest path from "I need an add-on that does X" to that add-on installed in a Clockify
developer workspace. Each step names the command that proves it before you move on. To
start from a working add-on, see [Getting started](getting-started.md).

You need Node 24.15 or later to build an add-on: this repository, the creator and every generated project use it. The published packages also run in an application on Node 22.13 or later. You need a Clockify developer workspace
and a public HTTPS URL (a tunnel is fine) for the last step only. Everything before it runs offline.

> **From source, until version 2 is on npm.** The `npx -p ...` commands below fetch 1.3.1, which
> has no `--workflow` or `--spec`. Set up a source checkout as the
> [README](../README.md#build-your-first-add-on) shows instead. Then use
> `npm run local:new -- ../my-addon --request "..."` for step 1
> and `npx create-clockify-addon . <options>` inside the project for every later command. Skip
> `npm install`: the project's `node_modules` links to the checkout.

## 1. Turn the request into a spec

```sh
npx -p create-clockify-addon -p @apet97/clockify-addon-sdk -p @apet97/clockify115-sdk \
  create-clockify-addon ./my-addon --request "<what the add-on should do>"
```

This writes `workflow/request.md`, a starter `addon.spec.json` and `workflow/invariants.ts`. Fill
in the spec: who sees the add-on (`components`), which events change its data (`webhooks`), what
it stores (`store`, `migrations`), what runs in the background (`jobs`) and, for each handler, the
Clockify operations it calls (`uses`). Every field is in the
[spec reference](../create-clockify-addon/skill/references/spec.md), and the example specs listed
in [`llms.txt`](../llms.txt) are complete to start from. Write the business rules the request
implies as invariants, then get the plan approved:

```sh
npx create-clockify-addon ./my-addon --workflow propose
npx create-clockify-addon ./my-addon --workflow approve --by "<reviewer>"
```

`propose` writes `workflow/PROPOSAL.md` with the questions that the request leaves open, the spec, the
plan of API effects from the behaviour model, the invariants and the risks. Ask the requester the open
questions, write the answers in `decisions` in the spec and propose again: `approve` refuses while a
question has no answer. A person reviews it and approves it by running `approve` in
their own terminal and typing the one-time code it shows. An agent cannot complete that step; a run
with no person present can only record an approval marked unattended with `--unattended`. After approval,
`--workflow generate` writes the project and `--workflow run` takes every remaining step (verify,
audit, preview) in order and stops at the first one that is not done. The
[request workflow guide](guides/request-to-addon.md) covers each step. The steps below are the
same checks run by hand, and the path for a spec you already have.

## 2. Generate the project

```sh
npx -p create-clockify-addon -p @apet97/clockify-addon-sdk -p @apet97/clockify115-sdk \
  create-clockify-addon ./my-addon --spec ./addon.spec.json
cd my-addon
npm install
```

The generator writes the manifest, the exact scopes from each `uses` list, typed handler
signatures, a signed offline test and the agent skill. Write the handlers in `src/handlers/`.
`npm run doctor` lists missing or unused handler files.

## 3. Check it offline

```sh
npm run format
npm run verify
```

`npm run format` formats the files you wrote. `npm run verify` type-checks, checks that the spec,
handlers and generated files agree, and runs the signed offline test against the Clockify emulator.
Then it plants bugs in copies of the project and fails when a run proves that no test notices one.
`npm run answers` records the answers of your pages and actions for `tests/answers.test.ts`, which
notices most of them. Read what it recorded.
`npm run verify` also fails while a handler that calls Clockify, or a webhook, job, action, view, link or projection, is
still the generated stub.

## 4. Run it in the local host

```sh
npm run studio
```

The Studio serves the add-on, its pages and the emulator at a local URL: install it, open each
page, send webhook examples and run jobs. For a headless run with screenshots, use
`npx create-clockify-addon . --host --screenshots shots` ([local host](guides/local-host.md)).

## 5. Check readiness

```sh
npm run ready
```

It exits with code 1 if any check fails: scopes, plan, storage, secrets in source, page frame
policy, lifecycle cleanup and response time. Fix each `fail` line and run it again.

## 6. Install it in the developer workspace

Start the add-on with `PUBLIC_BASE_URL` set to its public HTTPS origin and
`CLOCKIFY_PARENT_ORIGIN=https://developer.clockify.me`, then confirm the manifest answers:

```sh
npm start
curl "$PUBLIC_BASE_URL/manifest"
```

In the developer workspace, add `${PUBLIC_BASE_URL}/manifest` as an add-on. Clockify reads the
manifest, sends the signed `INSTALLED` callback and shows the add-on's pages. Use a unique
manifest key for each add-on you install side by side.

## Next

- [Deploy and operate](guides/deployment-and-operations.md)
- [Troubleshoot by boundary](guides/troubleshooting.md)
- [`llms.txt`](../llms.txt): the agent index for this repository
