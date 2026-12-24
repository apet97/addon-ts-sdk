# Local Clockify host

Run an add-on inside a simulated Clockify workspace, backed by the testkit emulator, with its
`fetch` and Chrome kept on loopback (on macOS, `--offline` denies all outbound network). Add-on Studio uses the same engine; the host is its headless form, for agents and
tests.

## From a spec project

```sh
npx create-clockify-addon . --host --screenshots shots --role admin --plan PRO --currency EUR --time-zone Europe/Belgrade
```

This installs the add-on, opens and screenshots every component and settings page in headless
Chrome, delivers each declared webhook, uninstalls it and prints a JSON report. `ok` is true only
when install and uninstall succeeded, every page answered as expected without reaching outside the
host, each declared webhook event that the host can make was delivered, no row of any table still
holds the workspace's ID and nothing tried to reach the network. Otherwise `failures` names each
problem in a sentence, and the command exits 1. A page answers 200, except that an admin-only
component and the settings page must answer 403 when the role is neither owner nor admin, since
Clockify shows them only to those two. On macOS, `--offline` also denies all outbound connections at
the operating-system level, including raw sockets and `node:http(s)`.

The host needs the testkit, `@apet97/clockify115-testkit`. Until version 2 is on npm, use a
project that `npm run local:new` made from a source checkout: its `node_modules` links to the
checkout, where `npm run local:setup` linked the pinned testkit
([README](../../README.md#build-your-first-add-on)).

## Webhooks

For each event the manifest subscribes to, the host changes the twin as a workspace user would in
Clockify: it creates an entry for `NEW_TIME_ENTRY`, creates and deletes one for
`TIME_ENTRY_DELETED`, starts and stops a timer for `TIMER_STOPPED`, and so on for tags, clients,
projects, tasks, rates, user groups, expenses, assignments and invoices. Every event in the manifest
schema has a recipe (`HOST_TRIGGERS` lists them). Changes Clockify's app makes, or that the twin
does not answer over REST, go through the testkit's `act()`: it submits and approves an approval
request, approves, rejects, edits or starts a time-off request (submit, withdraw and the balance
update use the REST API), invites, joins, adds limited, activates, deactivates or removes a user or
changes their email, and splits or restores an entry or an expense. The twin then sends the signed
webhook to every subscribed path, with the payload it builds from its state, exactly as for any
other write. Payloads follow the live deliveries recorded in `clockify-ts-sdk`
(`spec/evidence/webhook-deliveries`) where one exists; the events no public API can drive (invites,
joins, email changes, removals, splits, restores, time-off start and edit) are built to the SDK's
webhook codecs, so check a field your handler depends on against a real delivery through the
tunnel below. Invoice and user deliveries carry no `workspaceId`, as recorded; the SDK codec
accepts that for those events only, on the workspace of the signed token.
`report.webhooks` has one row per event:

```json
{
  "event": "TIME_ENTRY_DELETED",
  "paths": ["/webhooks/time-entry-deleted"],
  "status": "delivered",
  "deliveries": [
    { "event": "NEW_TIME_ENTRY", "status": 200 },
    { "event": "TIME_ENTRY_DELETED", "status": 200 }
  ]
}
```

`failed` means a delivery the change caused answered other than 2xx, or the add-on reported an
error. `not-triggered` means the handler did not run: the chosen plan or role cannot make the change
(for example `NEW_INVOICE` on `FREE` needs `STANDARD`, and only an owner or admin deactivates a
user), or the twin refused it. Its `reason` says which. `--host` exits 1 for both. Choose a role and
a plan that make the change, or pick events: `--trigger NEW_TIME_ENTRY --trigger TIMER_STOPPED`. By
default every declared event runs. `not-covered` means the host has no change that sends the event.
That does not fail the run: test the handler with a payload of your own,
`host.webhook(event, payload)`.

## Real webhooks through a Cloudflare Tunnel

To receive Clockify's own lifecycle calls and webhooks on this machine, serve the add-on at a named
Cloudflare Tunnel's stable hostname:

```sh
npx create-clockify-addon . --tunnel addons.example.com
```

It needs `cloudflared` logged in, a named tunnel (the hostname's first label, or
`--tunnel-name`) with its credentials in `~/.cloudflared` and a DNS route from the hostname to it
(`cloudflared tunnel route dns <name> <hostname>`). It refuses a tunnel that already has a
connector, and a port that another process uses: `--port`, 8788 by default, or the next one, on which
the add-on listens. The add-on runs as `npm start` would, in developer mode for `developer.clockify.me`, with
`PUBLIC_BASE_URL` set to the hostname. Unless `.env` sets them, the token key and a SQLite store
are kept in `~/.clockify-addon-tunnel/<key>/`, so an installation survives restarts.
An add-on for Cloudflare Workers does not run this way. Put it on its own hostname with `--deploy`.

When the public manifest answers, the command prints its URL. Install the add-on by link in the
developer workspace (Settings, Integrations and add-ons, Link). Each signed call then prints one
JSON line without tokens, for example
`{"kind":"webhook","method":"POST","path":"/webhooks/new-time-entry","event":"NEW_TIME_ENTRY","status":200,"verified":true}`.
`verified` is true when the add-on SDK verified the signature and false when it answered 401 or
403; a call to a path the add-on does not serve (404) has no `verified`. Code changes take effect on
restart without reinstalling. A manifest change needs uninstall and install, because Clockify reads
the manifest only at install. Stop with Ctrl+C.

## From code

```ts
import { startLocalHost } from "create-clockify-addon";

const host = await startLocalHost({
  addon,
  db,
  role: "member",
  plan: "PRO",
  currency: "GBP",
  timeZone: "Asia/Tokyo",
});
await host.install();
await host.call("/actions/save", { body: { note: "Hello" } });
const shot = await host.screenshot("/components/notes", {
  file: "notes.png",
  async act(page) {
    await page.fill("[name=note]", "From the browser");
    await page.click("button[type=submit]");
    await page.waitFor("document.body.innerText.includes('Saved')");
  },
});
const { residual } = await host.uninstall(); // {} after a clean uninstall
await host.close();
```

`page`, `call`, `trigger`, `webhook`, `runSchedules`, `setStatus` and `updateSettings` drive the
add-on as Clockify would. A handler's `ctx.now()` is the twin's clock, which moves when
`host.emulator.advance(ms)` passes time. `trigger(event)` makes the twin send a declared webhook from a state change;
`webhook(event, payload)` sends a payload you supply. `switch({ role, plan, currency, timeZone })` starts a fresh workspace. `state()`
summarises the installation, the Clockify requests, metrics and refused network attempts, without
secrets.

`db` and `codec` are those of `addon.ready`. Without a `codec` the host makes a key of its own, so `ctx.secrets` and signed
links work, and nothing can read the stored values after the host ends. `host.errors` holds what the add-on reported,
each with the text of the error and of its causes in `message`. `trigger(event)` waits for the jobs that
the event started, so an error of such a job belongs to this event. `host.settled()` waits for the jobs that something else started.

An add-on that declares outside services talks to a stand-in on this machine, and no call reaches the internet.
`host.outside.calls` holds what the add-on sent. The stand-in answers 200 until `host.outside.answerNext` says otherwise:

```ts
host.outside!.answerNext(500, { status: 429, retryAfter: 60 });
await host.call("/actions/send");
console.log(host.outside!.calls.at(-1)?.body);
```

While the host runs it refuses every non-loopback `fetch` in the process and records the origin in
`host.blocked`. Chrome resolves only loopback names and sends everything else to a closed proxy.
This guard covers the global `fetch` only: without `--offline`, a raw socket or `node:https`
request still reaches the network.
Screenshots need Chrome or Chromium; set `CHROME_PATH` if it is not in a usual location.

The emulator answers each call from recorded Clockify behaviour for the chosen role and plan. Like
`checkInvariants`, the host runs it with `decisions: "model"`: a request no recording covers is
answered from the behaviour model's observed outcomes for that role and plan. A combination without
any evidence answers 501, so pick a role and plan that the operations you use were recorded with, or
treat the 501 as a gap to record. `state().refusals` and the report's `refusals` list each such
request. `openHostSession({ decisions: "recorded" })` allows only recorded answers.

The host has no limit of requests in one second, because the twin's clock moves only with `advance`.
`checkInvariants` tries the add-on against Clockify's 429.
