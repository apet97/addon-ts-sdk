# Approval nudges

This add-on writes to people in Slack: on Monday morning to everybody who has not submitted the timesheet of last week,
and on Wednesday morning to the managers who still have timesheets to approve. Nobody gets a reminder on a day off, and
an admin can switch single people off. A tab on the time-off page shows who gets no reminder this week, and why. It runs
as a Cloudflare Worker with a D1 database. The request workflow made it from
[`workflow/request.md`](workflow/request.md); its rules are in [`workflow/invariants.ts`](workflow/invariants.ts).

## Who gets a reminder

**Morning** is 9:00 to 12:00 in the time zone of each person's own profile. A reminder that could not go out by 12:00 is
not sent later. The tab then says why, also when the job did not run in that morning.

**Last week** is the week of Clockify's approval request: the last full week of this person, from midnight to midnight
in the person's zone, from the week start in the member profile. The list of people names another week start for some of
them, so the add-on reads each profile. Where a profile names none, the week start of the workspace counts.

**Submitted** is a timesheet that waits for approval or is approved. A rejected or withdrawn one is not submitted, and a
request for expenses alone is no timesheet, also when Clockify calls it one for time and expenses. Clockify's list of
people has no joining date, so a person who began this week gets a reminder too. Clockify takes no timesheet without
time or expenses, so a person who never tracks time gets one each Monday. An admin can switch such people off.

**A day off** is a holiday of the person, a day that is no working day in the profile, or approved time off for the
whole working day. The two halves are a day; half a day or some hours are not. The same hours in two requests count
once. A pending request is no day off. A person who was off on every day of last week gets no reminder for it. For a
person whom an admin switched off, under **Single people** in the tab, each day is one without a reminder.

**Managers** are the team managers of the person and the project managers of the projects in the timesheet, if the
approval settings of the workspace let them approve. When there is none, or each of them has a day off or is switched
off on this Wednesday, the owner and the admins get the message. They do not get it in place of a manager who has no
Slack account: the tab names this manager. A manager whose profile the add-on has not read yet is not away: the
timesheet waits for the next run. It also waits when Clockify does not say who manages the person. The managers of the
others get their message, and the tab says that the run failed.

A workspace that approves time by the month or by half a month has no timesheet of last week. Then nobody gets a
reminder on Monday, and the tab says so. The one on Wednesday works for each period.

## How the list stays right

The add-on stores no list of who gets a reminder. The tab, each event about time off and each run of the job read what
Clockify says now, and work the reasons out again. So an event that comes late, twice or never leaves nothing wrong
behind. An event has one effect: it takes back a reminder that waits for its turn when the person is off now. A tab that
stays open shows the moment when somebody opened it.

Managers decide while a run reads the open timesheets. Each decision moves the rest of the list up, and a timesheet can
move to a page that was read already. So a run reads the pages again from the last one to the first.

Clockify sends no event for a holiday or for a change of a member profile. A new holiday counts when somebody opens the
tab and in the next run of the job. Clockify gives profiles one by one. So each run and each opening reads 20 of them:
of the people whose morning is still to come, those that the add-on read longest ago. In a workspace with 300 people, a
change of a profile can thus take 75 minutes to count on a Monday. After the installation the tab says for some people
that the add-on has not read their profile yet.

## How a message goes out

The job runs every five minutes, and does nothing when it is no Monday and no Wednesday morning anywhere. It finds the
person in Slack by the email address in Clockify, and sends a direct message from your Slack app with `ctx.deliver`:

- When Slack does not take the message, a later run sends it again: after 5 minutes, then after 10, 20, 40 and 80. So a
  short fault of Slack costs nobody the reminder. The tab shows Slack's answer, and the other people get their messages.
  After an admin saves a new token, the next run tries again at once.
- Slack names a failure with a code. The add-on treats each code in this way, also one that it does not know: Slack then
  does not have the message, so a repeat brings nobody two. The two exceptions are `internal_error` and `fatal_error`,
  because Slack can answer them after it posted the message.
- After these two, and when the answer is lost, nobody knows whether Slack has the message. The add-on does not send it
  again, and the tab says so (`delivery.lostAnswer` in the spec).
- When Slack answers 429, or not within 10 seconds, all messages wait for a later run.

The message to a person names the week, and the one to a manager names nobody. Slack also gets the email address.

## Limits

One run reads at most 20 profiles and sends at most 60 messages, so a morning has room for 2,160 messages.

When somebody is team manager of a user group, Clockify can name the managers of one person only. Then one run asks for
300 people who have an open timesheet, and keeps the answers for this Wednesday. The next runs ask for the others: 2,000
people take seven runs, which is about half an hour. A manager can thus get the message later in the morning, and the
admins after the last of these runs. A team that changes on this Wednesday counts with its old manager.

The kit keeps a run below 1,000 D1 queries, the limit of Cloudflare's free plan. The paid plan allows 10,000 of each.
[`tests/worker.test.ts`](tests/worker.test.ts) counts both in a workspace with 300 people. Rounded up to tens:

| Run                                                     | D1 queries | Subrequests |
| ------------------------------------------------------- | ---------- | ----------- |
| It reads 20 profiles                                    | 50         | 70          |
| It also sends 60 messages on Monday                     | 330        | 440         |
| It finds the managers of 300 open timesheets, Wednesday | 340        | 650         |

The free plan allows 50 requests to Clockify and Slack in a run, which is not enough. One cron run does the job of
every workspace that installed this Worker, so all of them share these limits.

## Deploy

You need a Cloudflare account with the paid Workers plan, a Slack workspace where you can install an app, and a Clockify
workspace on the STANDARD plan or higher that uses approval.

1. In Slack, make an app with the bot scopes `chat:write`, `users:read` and `users:read.email`. Install it, and keep its
   bot token for step 5. The token begins with `xoxb-`.
2. Set this repository up as its [README](../../README.md#build-your-first-add-on) says. Install Wrangler and log in:

   ```bash
   npm install --global wrangler@4
   wrangler login
   ```

3. Without a setting, the Worker serves a developer workspace of Clockify. For `https://app.clockify.me`, add this to
   [`wrangler.toml`](wrangler.toml):

   ```toml
   [vars]
   CLOCKIFY_PARENT_ORIGIN = "https://app.clockify.me"
   ```

4. In this folder, run `npm run deploy`. It runs every check, makes the D1 database `approval-nudges`, gives the Worker
   a random `ADDON_KEY` as a secret, and deploys. It writes the ID of the database and the address of the Worker to
   `wrangler.toml`. Keep that file, because the next deploy needs both. The Worker makes its tables at the first
   request.
5. Install the add-on in Clockify with the manifest URL that the command printed last. Open **Time off**, then
   **Reminders**, type the bot token, and select **Test and save**. When the app lacks a scope, the form names it.

The cron trigger in `wrangler.toml` starts the job. When the job never ran, is late or failed, the tab says so. Then
`wrangler tail approval-nudges` shows the log.

To remove the add-on, uninstall it in Clockify, which deletes everything that it stored. Then run `wrangler delete
--name approval-nudges` and `wrangler d1 delete approval-nudges`.

## Tests

- [`tests/reminders.test.ts`](tests/reminders.test.ts) has what went wrong in earlier add-ons of this kind: many
  holidays, a lost or broken answer, a short fault of Slack, people whose data fails, no token.
- [`tests/days.test.ts`](tests/days.test.ts) has recorded weeks of approval requests, and the table of days off.
- [`tests/independent.test.ts`](tests/independent.test.ts) checks the promises above from the outside. Somebody who knew
  only this page and the spec wrote it.
- [`tests/worker.test.ts`](tests/worker.test.ts) runs the built Worker in workerd on a Monday and a Wednesday with 300
  people, and counts the queries and requests of each run. It also has a Wednesday with 1,000 open timesheets.
- [`tests/invariants.test.ts`](tests/invariants.test.ts) runs the rules against the Clockify emulator with lost events,
  a Slack that fails, and people in four time zones.
- [`tests/planted.json`](tests/planted.json) lists mistakes. `npm run planted` makes each of them in a copy of the app,
  and fails when no test notices it.
- [`tests/addon.e2e.test.ts`](tests/addon.e2e.test.ts), which the creator writes, installs the built Worker in workerd,
  sends each event and removes it.

The Slack of these tests is a stand-in. The add-on has not run with a real Slack. It ran in a real workspace on
2026-12-23 ([receipt](../../docs/maintainers/live-smoke/approval-nudges.json)), before the last changes of its code.
