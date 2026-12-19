# Local Clockify host

Run an add-on inside a simulated Clockify workspace, backed by the testkit emulator, with its
`fetch` and Chrome kept on loopback (on macOS, `--offline` denies all outbound network). Add-on Studio uses the same engine; the host is its headless form, for agents and
tests.

## From a spec project

```sh
npx create-clockify-addon . --host --screenshots shots --role admin --plan PRO --currency EUR --time-zone Europe/Belgrade
```

This installs the add-on, opens and screenshots every component and settings page in headless
Chrome, uninstalls it and prints a JSON report. `ok` is true only when install and uninstall
succeeded, every page answered as expected without reaching outside the host, no row of any
table still holds the workspace's ID and nothing tried to reach the network. A page answers 200,
except that an admin-only component and the settings page must answer 403 when the role is neither
owner nor admin, since Clockify shows them only to those two. On macOS, `--offline` also denies all
outbound connections at the operating-system level, including raw sockets and `node:http(s)`.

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

`page`, `call`, `webhook`, `runSchedules`, `setStatus` and `updateSettings` drive the add-on as
Clockify would. `switch({ role, plan, currency, timeZone })` starts a fresh workspace. `state()`
summarises the installation, the Clockify requests, metrics and refused network attempts, without
secrets.

While the host runs it refuses every non-loopback `fetch` in the process and records the origin in
`host.blocked`. Chrome resolves only loopback names and sends everything else to a closed proxy.
This guard covers the global `fetch` only: without `--offline`, a raw socket or `node:https`
request still reaches the network.
Screenshots need Chrome or Chromium; set `CHROME_PATH` if it is not in a usual location.

The emulator answers each call from recorded Clockify behaviour for the chosen role and plan. Like
`checkInvariants`, the host runs it with `decisions: "model"`: a request no recording covers, such as
adding a tag to an entry, is answered from the behaviour model's observed outcomes for that role and
plan. A combination without any evidence answers 501, so pick a role and plan that the operations you
use were recorded with, or treat the 501 as a gap to record. `openHostSession({ decisions: "recorded" })`
allows only recorded answers.
