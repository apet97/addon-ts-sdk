# What the harness adds to the invariants

`checkInvariants({ addon, invariants, steps, faults, upgrade })` runs seeded random steps against the emulator, with faults, an upgrade from an earlier migration with stored data, and removal. It reports the first broken invariant and the seed that replays it. A misspelled option of the suite, a rule, a step or a call is an error.

Each seed also chooses the world:

- the time zone of the installing user (UTC, America/New_York, America/Los_Angeles, Europe/Belgrade, Asia/Kolkata or Pacific/Chatham)
- a twin clock near a Monday 00:00 UTC or a daylight-saving change of that zone, so a time window sent as UTC instants fails on some seeds
- the role of the installing user (owner or admin), the plan (at or above `minimalSubscriptionPlan`) and the currency (USD, EUR or JPY)
- the first day of the week of the user and of the workspace, and the time zone of the process

A rule reads these from `world.setting`. On a plan that refuses a value, the add-on must say so and must not show a wrong number. The report ends with the plan limits that no run reached, also in `report.unreachedPlanLimits`: when the add-on can send such a request, write a step that sends it on the lower plan. A failure names the simplest world that still fails and the parts it needs.

To hold a part at one value, set `setting: { plan: "PRO" }`. To pin the zone or the clock, set `emulator: { timeZone, now }` in `defineInvariants`, or give a function `(seed, drawn) => options` that dates the seeded records around `Date.parse(drawn.now)`. A pause of the add-on moves the twin clock and takes no real time.

The harness adds to every suite what people, Clockify and the network do. It takes only what fits the operations, events, jobs and settings of the add-on:

- Records: the ordinary records of a workspace, and one big workspace. They hold two people and two projects with one name, a person who left, a running timer, a break, entries over midnight and over the end of a week, and an archived project with time. When the add-on reads `memberProfiles.get`, or a scheduled job sends messages, one of them works only from Monday to Wednesday: `clock.state.memberProfiles` says so. This person is missing when the add-on also calls an operation that counts working days, such as `scheduling.createRecurring` or `timeOff.submit`, and `report.leftOut` says why. The big one has 300 people and 5,000 entries, 500 of them alike.
- Steps and faults: a person logs an entry; a person starts a timer and stops it; a person deletes an entry and restores it; a person splits an entry; a person edits an entry to nothing and back; a person duplicates an entry; a person moves an entry to another project and day; a person logs an entry over midnight; an admin sets a project's rate to 0 or back; an admin saves the settings without a change; a project loses its client, its task and its members; a new member joins and logs time; the installing user changes the time zone and the week start; a week passes; a month passes; a year passes; the add-on is down for three weeks; the add-on is down for ten weeks; one operation fails while the others work; the requests of one record fail; Clockify refuses a write; Clockify limits the rate of writes for a second; Clockify hangs on a read; a delivery comes late; a delivery comes twice; a delivery never comes; two deliveries come in the wrong order; two deliveries come at the same time; a new entry is not found at first; a person edits the entry while its delivery is on the way; a person edits the entry while a 429 is waited out; a person edits the entry after a write whose answer got lost; a record goes while a list is read; a record goes while a list is read, and the second look fails; the process stops in the middle of a job; an outside service refuses a message; an outside service is down; an outside service asks to wait; the answer of an outside service gets lost; a person changes an entry while an outside service answers; an admin decides on a request while an outside service answers; an outside service refuses the first of several messages.

Each run has three default steps in its second half, every second one with a default fault. They change only records that the harness made. So a step of yours picks from its own records: `world.everyday(id)` tells which records the harness made. It lets a person from `world.people()` act, because `clock.state.users` also holds a person who left. A rule reads the state of Clockify, whoever changed it.

Six things of this world break a rule or a step that looks right:

- Two people have one name. Compare by ID, or expect the label of `userNames`, which adds the email address.
- Some entries are older than the installation. An add-on that only follows deliveries never sees them. Keep their IDs in `setup`, and let the rule skip them until somebody changes them.
- A break is a finished entry too, with `type: "BREAK"`. The request decides whether it counts.
- Not everybody is a member of a private project, and Clockify refuses their entries on it. Choose a project that is `public` or has the person in `memberships`.
- The big workspace has 300 people. A job that takes a part of them in each run needs several runs, so let `settle` run the schedules that often.
- The installing user can move to another time zone and week start, and `world.setting` says where the user is now. When a step saves a time zone in the add-on, keep it for the rule.

After a fault the harness waits for the redeliveries and checks `invariants`. When only a job can repair the damage, or time passed, it first calls `settle`, or runs the scheduled jobs when there is no `settle`, and also checks `settled`. At the end of a run without `settle`, the scheduled jobs run only when a rule in `settled` does not hold yet. Set `delivered: true` on a rule in `settled` that the deliveries alone must keep: it is checked before a job can repair the mistake. Built-in rules: every page answers, a page shows the name of a person, a project, a client, a task, a tag or a group and not the ID (beside a name that two of them have, the ID may stand), a record that fails stops no other record (go over the records of a job with `forEachRecord`), the add-on takes each event that Clockify sends (it does not answer each delivery of one with 4xx), an update after a 429 keeps what a person changed meanwhile, and a change of the add-on does not lead to the next one without end (Clockify reports the add-on's own changes too, so write only when the record is not yet right).

Some things depend on what the request says, so the harness cannot add them. Write a step for each one that fits:

- An admin changes a setting between the end of a period and its message, or after the message.
- A person undoes what the add-on wrote.
- A client or a project is deleted while the add-on holds numbers about it.
- A person removes a receiver while a job sends its messages.

Each write that a handler declares in `uses` must reach Clockify in one run at least. A rule says nothing about a write that never happened, so the check fails and names the handler and the operation. Add the step or the record after which the add-on makes the write. When no run can make it, say why, and the report and the proposal show the reason: `untriedWrites: { "jobs.close timeEntries.update": "The emulator has no answer to it" }`. An outside service that gets data must get a request in one run too: `"outside.mail request"`.

`--ready` asks for less: its check `work.seen` fails only when no write of the whole add-on was seen, neither in its own run nor in a test of the project. It prints the reasons that you give here.

To let one default come more often, set `defaults: { "a year passes": { weight: 3 } }`. To leave one out, give the reason: `defaults: { "a person splits an entry": { leaveOut: "The add-on reads no list" } }`. The report and the proposal show it. A page that shows IDs on purpose gets its reason in the same way: `showsIds: { "/settings": "The form asks for the ID of a project" }`. `report.steps`, `report.faults`, `report.compared` and `report.writes` say how often each step ran, how often a request or a delivery met each fault, how many records each rule compared, and how often Clockify took each write. `formatInvariantReport(report)` names in a few lines what never came, and what the emulator could not answer. Read it after a pass too.

The harness checks the rules after the world settles: after each step, it lets virtual time pass until the twin made each scheduled webhook redelivery. The default gaps are the measured ones: 60 s, 11 min and 31 min after a refused attempt. Clockify stops 24 hours after the first attempt (owner-stated, not measured). The number of attempts in that window is unknown, so the twin repeats the 31-minute gap by its own choice. So a webhook handler can throw on a 429 and rely on the redelivery. A queued 429 fault whose `retryAfter` passed is dropped before the redelivery. A sustained fault, such as `server-error`, is not dropped. A handler that answers 2xx and drops the work still breaks the rules. The trace names each delivery that the twin gave up on.

The harness also fails when a handler asks `jobs.progress` only for IDs that no job reported. It opens each page at the end of a run. When a page shows progress only while a job runs, open it in a step at that time. Set `immediate: true` on a rule that must also hold directly after a step, before a redelivery. The SDK repository has a complete example: `examples/time-ledger/tests/invariants.ts`.
