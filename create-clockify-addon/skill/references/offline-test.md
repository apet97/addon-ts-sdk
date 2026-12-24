# Write an offline test

`npm test` runs the tests offline, with no Clockify account, API key or server. A project with a page, a view or an action gets `tests/routes.test.ts`, one test for each of them. Fill in each test: seed, call, then check the exact reply, the workspace and the failure cases.

When the handlers are written, run `npm run answers`. The generated `tests/answers.test.ts` asks each page, view and action, as the owner and as a member, and writes the answers to `tests/answers.test.ts.snapshot`. For an add-on without them, it plays the events and the jobs and writes what the add-on sends, also after a write that failed. It asks at 18:30 and at 08:30 of one local day. At 08:30 it is still the day before in UTC, so compare the figures of "today" in both. Read each answer: the file shows what the code does, not what is right. Correct the code where an answer is wrong, record again and commit the file. From then on `npm test` fails when an answer changes. When a change is right, record again and read what changed. The workspace of this test (`edgeWorkspace`) has an entry at the first instant of each day, a running timer, a break, time off (for days, for half days and for hours, twice on one day), a second person and a time zone 14 hours ahead of UTC.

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

A view is a GET: `twin.call("/api/budget?projectId=" + project.id)`. The seeded workspace already holds users, projects, clients, tags and entries (`twin.user("GET", "/projects")` lists them). A handler that throws prints a `[clockify-addon]` line with the cause, and the reply is 500.

A project with pages, views, actions, webhooks or jobs gets `tests/twin.ts`, on every runtime and store. `startTwin(t)` starts the add-on in the test process against the local Clockify emulator, with a fresh database of the project's store (SQLite in memory, a local D1 or a new schema of `CLOCKIFY_TEST_POSTGRES_URL`), installs it and returns:

- `call(path, { method, body, role })`: calls the route as the add-on's page does, with a fresh signed viewer token in `x-addon-token` and the same-origin headers. `role: "member"` or `"admin"` signs it for another role.
- `user(method, path, body)`: acts as the workspace owner on the emulated Clockify API, under `/workspaces/{id}`, to seed what the handler reads and to read back what it changed. The emulator sends the webhooks of a change to the add-on before it answers, so the next line can check what a webhook handler did.
- `anonymous(path)`: calls without a token or page headers. Expect 401.
- `open(link, form)`: opens a [link page](link-page.md) or a feed as a person without an account does. With `form`, it sends the form of the page.
- `addPerson({ name, manages, role, left })`: adds a person and returns the ID, for `user` of `call`. `manages` lists IDs of people and projects. It sends no webhook: `twin.clock.act("workspaces.joinUser", { userId })` sends `USER_JOINED_WORKSPACE` for this ID.
- `runSchedules({ at })`: lets time pass until `at`, an ISO instant, then starts the scheduled jobs that are due, and a set-up that has not finished, and waits for each to end. It returns each job's `status`, `result` or `error`. Without `at`, one hour passes.
- `advance(ms)` and `now()`: let time pass, and read the time that a handler gets from `ctx.now()`.
- `finished(subjectId)`: waits for a job to end and returns its final state. It fails when the job takes more than 2 hours on the add-on's clock.
- `app`, `db` and `errors`: the running add-on, its database and the errors that it reported.
- `outside`: stands in for the add-on's [outside services](outside-service.md). `outside.calls` lists what the add-on sent, and a test replaces `outside.answer`. Each variable has an example value; the option `env: { variables }` sets another one.
- `clock`: the emulator, with `clock.state` and the calls of `emulateAddon` (`emulator.md`).

`startTwin(t, options)` takes the options of `emulateAddon` (`now`, `timeZone`, `role`, `seed`, `decisions`) and `transport(request, next)`, which stands between the add-on and Clockify: count the requests, change an answer, or never call `next`. A write that it answers itself never reaches the emulator, so `npm run ready` names that write in `twin.refusals`. An unknown option is an error. A job that the installation starts runs after `startTwin` has returned. Wait for it before the test adds records: `await twin.finished("setup")`. The defaults are those of `checkInvariants`: `decisions` is `"model"`, a fault hits the requests of the add-on, and one clock serves the add-on and the emulator.

A test of a Worker with D1 starts a local D1 each time and takes about twice as long as one on SQLite. `redefineAddon` from `@apet97/clockify-addon-sdk/define` gives the same add-on on SQLite. Give it to `checkInvariants`, or to `openTwin` in a test of your own:

```ts
const onSqlite = redefineAddon(addon, { runtime: "node", store: "sqlite" });
```

Give both options: a Worker cannot use SQLite. Keep some runs on D1 too, because the add-on runs there. Do not write `defineAddon({ ...addon.definition })`, which adds the webhooks and the job of a projection twice.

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

The clock does not run by itself. When the add-on waits (`ctx.sleep`, a pause after a 429, `writeOnce`, `setTimeout`), all other work runs first, then the clock goes to the end of the wait. So a test can check a pause of an hour. Do not wait in a test for time to pass on that clock: call `advance`. A file, a hash, a compressor, a child process or a request to a local server keeps its real time, and a deadline next to it does not come early. A page, action or hook that waits longer than Clockify does fails the test, and the error names the path, the wait and the missing answer of Clockify.

The add-on runs in Node here on every runtime. For a Worker, `tests/addon.e2e.test.ts` runs it in workerd, and `npm run verify` refuses a global or a module of Node that Workers do not have, such as `Buffer` or `node:crypto` (`E_WORKER_GLOBAL`).

A scheduled job of a Worker with D1 runs there every three hours for a week. The test fails when one of these runs fails, and it prints what the job returned and when, such as `56 × {"sent":0}`. A job that returned the same each time had nothing to do in the seeded workspace, so nobody has seen it work in the built Worker. Then write a test of your own with the records that the job needs: `clockedWorker` and `scheduledWeek` from `@apet97/clockify-addon-sdk/testing` are the two parts of the generated one.

For the generated end-to-end test, the records and clock of the emulator, faults and HTTP 501 answers, read `emulator.md`. For rules that must hold whatever people do, read `invariants.md`.
