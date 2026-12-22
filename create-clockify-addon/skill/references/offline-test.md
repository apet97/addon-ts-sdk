# Write an offline test

For the generated end-to-end test, the records and the clock of the emulator, faults, and an answer with HTTP 501, read `emulator.md`. For rules that must hold whatever people do, read `invariants.md`.

A project with a page, a view or an action gets `tests/routes.test.ts`, one test for each of them. That project, and a project that has only webhooks or jobs, gets `tests/twin.ts`, on every runtime and store. `startTwin(t)` starts the add-on in the test process against the local Clockify emulator, with a fresh database of the project's store (SQLite in memory, a local D1, or a new schema of `CLOCKIFY_TEST_POSTGRES_URL`), installs it and returns:

- `call(path, { method, body, role })`: calls the route as the add-on's page does, with a fresh signed viewer token in `x-addon-token` and the same-origin headers. `role: "member"` or `"admin"` signs it for another role.
- `user(method, path, body)`: acts as the workspace owner on the emulated Clockify API, under `/workspaces/{id}`, to seed what the handler reads and to read back what it changed. The emulator sends the webhooks of a change to the add-on before it answers, so the next line can check what a webhook handler did.
- `anonymous(path)`: calls without a token or page headers. Expect 401.
- `open(link, form)`: opens a [link page](link-page.md) or a feed as a person without an account does. With `form`, it sends the form of the page.
- `addPerson({ name, manages, role, left })`: adds a person and returns the ID, for `user` of `call`. `manages` lists IDs of people and projects.
- `runSchedules({ at })`: lets time pass until `at`, an ISO instant, then starts the scheduled jobs that are due, and a set-up that has not finished, and waits for each to end. It returns each job's `status`, `result` or `error`. Without `at`, one hour passes.
- `advance(ms)` and `now()`: let time pass, and read the time that a handler gets from `ctx.now()`.
- `finished(subjectId)`: waits for a job to end and returns its final state. It fails when the job takes more than 2 hours on the add-on's clock.
- `app`, `db` and `errors`: the running add-on, its database and the errors that it reported.
- `outside`: stands in for the add-on's [outside services](outside-service.md). `outside.calls` lists what the add-on sent, and a test replaces `outside.answer`. Each variable has an example value; the option `env: { variables }` sets another one.
- `clock`: the emulator, with `clock.state` and the calls of `emulateAddon` below.

`startTwin(t, options)` takes the options of `emulateAddon`, such as `now`, `timeZone`, `role`, `seed` or `decisions`, and `transport(request, next)`, which stands between the add-on and Clockify: count the requests, change an answer, or never call `next`. A write that it answers itself never comes to the emulator, so `npm run ready` names that write in `twin.refusals`. An option that it does not know is an error. The defaults are those of `checkInvariants`: `decisions` is `"model"`, a fault hits the add-on's own requests, and one clock serves the add-on and the emulator.

On every runtime the add-on runs in Node here. For a Worker, `tests/addon.e2e.test.ts` runs it in workerd, and `npm run verify` refuses a global of Node that Workers do not have, such as `Buffer` (`E_WORKER_GLOBAL`).

That clock does not run by itself. When the add-on waits (`ctx.sleep`, a pause after a 429, `writeOnce`, `setTimeout`), the test does not: all other work runs first, then the clock goes to the end of the wait. A file, a hash, a compressor, a child process or a request to a local server keeps its real time, and a deadline next to it does not come early. So a test can check a pause of an hour. A page, an action or a hook that waits longer than Clockify does fails the test, and the error names the path, the wait and the answer of Clockify that was missing. Do not wait in a test for time to pass on that clock; call `advance`.

No Clockify account, API key or running server is needed, and `npm test` runs it. Fill in each test: seed, call, then check the exact reply, the workspace and the failure cases.

```ts
test("POST /api/archive-tag", async (t) => {
  const twin = await startTwin(t);
  const tag = (await twin.user("POST", "/tags", { name: "Old" })).body;
  const { status, body } = await twin.call("/api/archive-tag", {
    method: "POST",
    body: { name: "Old" },
  });
  assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual(body, { archived: true, tagId: tag.id });
  assert.equal((await twin.user("GET", "/tags/" + tag.id)).body.archived, true);
  const missing = await twin.call("/api/archive-tag", {
    method: "POST",
    body: { name: "No such tag" },
  });
  assert.equal(missing.status, 404);
});
```

```ts
test("the nightly job waits out a rate limit", async (t) => {
  let requests = 0;
  const twin = await startTwin(t, {
    now: "2026-11-02T08:00:00Z",
    transport: (request, next) => {
      requests++;
      return next(request);
    },
  });
  twin.clock.inject({ kind: "clockify-429", retryAfter: 30, remaining: 1 });
  const [run] = await twin.runSchedules({ at: "2026-11-03T02:00:00Z" });
  assert.equal(run?.status, "succeeded", run?.error);
  assert.ok(requests > 1);
});
```

A view is a GET: `twin.call("/api/budget?projectId=" + project.id)`. The emulator's workspace already holds users, projects, clients, tags and entries; `twin.user("GET", "/projects")` lists them. A handler that throws prints a `[clockify-addon]` line with the cause, and the reply is 500.
