# Client rates

An admin sets hourly rates for a client, for everybody or for single people. The add-on puts them on all projects of
this client, and asks before it replaces a rate that a person set. The request workflow made it from
[`workflow/request.md`](workflow/request.md); its rules are in [`workflow/invariants.ts`](workflow/invariants.ts), and
its decisions are in [`addon.spec.json`](addon.spec.json).

## What it writes

- The rate for everybody goes on the project. The rate for one person goes on the person's membership of the project,
  where it comes before the one for everybody. Clockify's amounts are whole numbers in hundredths: 60 is 6000.
- It writes when an admin saves, removes or allows a rate, when Clockify reports a change of a project or a client,
  and every hour. Each run reads all projects as they are then, so a late, repeated or lost event leaves no wrong rate
  for longer than an hour. The hourly run also finds changes that Clockify does not report, such as a new member.
- One run works at a time. It reads the project again directly before each write and sends everything else back as it is.
  A write that Clockify refuses for its rate limit goes out again only after another read.
- A new rate counts from the day that the admin types, from midnight in the time zone of this admin. The day can be in
  the past. The add-on sends it to Clockify as `since`. Clockify then puts the rate on all billable time of the project
  that starts at this moment or later, also on time that is invoiced or waits for approval, and on a running timer.
  Logged time that starts earlier keeps its rate. Time that somebody logs after the change gets the new rate, also for
  an earlier day.
- A person's own rate comes before the one for everybody. A new rate for everybody leaves time alone that has a person's
  own rate. When it counts from a day in the past, the other time of this person from that day on gets the own rate too,
  also when an admin meant the own rate only from a later day.
- A new day with the same amount is sent too.
- On a project that leaves a client, the next client's rates count from the moment when the add-on saw that. This is
  also so for a day that an admin types later, and when the project comes back to the first client. The log on the page
  has the moment. A project that had no client before gets the rate from the typed day.
- When a project leaves the client, or an admin removes a rate, the add-on takes its own rate off: it sets 0, from that
  moment. Rates that people set stay.
- Clockify refuses a rate that counts from the future, and the clock of the add-on's server can be ahead. So no rate
  counts from a later moment than the `Date` header of Clockify's last answer. All five answers in a recording had this
  header, and that does not prove that each answer has it. Without it, a rate that counts from now counts from one
  minute before the time of the add-on's own clock.
- A rate of 0 is no rate, because Clockify reads it as unset. The add-on fills such a field, and the form refuses 0.

## Whose rate it is

| The rate on the project                                         | Counts as                                           |
| --------------------------------------------------------------- | --------------------------------------------------- |
| The add-on wrote it, and Clockify showed it                     | The add-on's. It follows the client's rate.         |
| It appeared or changed, and the add-on did not write it         | A person's, also while it equals the client's rate. |
| It stood there at the first comparison, and differs             | Unknown. The page lists it, and an admin decides.   |
| It stood there at the first comparison, and equals the client's | The add-on's, also when it becomes equal later.     |

The first comparison comes when an admin saves the first rate, also when the workspace has no project yet. A project
that somebody creates later with a rate has a person's rate. That is also so for a project made from a template,
although Clockify takes the template's rates over to it, also those that the add-on wrote there. The page lists such a
rate as set by hand when it differs from the rate of the new project's client, and an admin decides. When this client
has no rate, the page does not list it, and the project keeps the price of the template's client. So keep a template
without a client, or look at the rate of each project that you make from it.

The last two rows are for a new installation. The removal deletes everything that the add-on knew, and its old rates
stay in Clockify. When an admin saves the same rates again, they are the add-on's again, and the day goes to Clockify.
When an admin saves another amount, the old rates stay until an admin decides. The add-on cannot tell them from a rate
that a person typed before the first comparison.

The add-on notes each write before it sends it. When the answer gets lost, the next run finds the amount and knows that
it is its own. When the write did not arrive, the run sends it again. A write that did not arrive within an hour is
lost, and the same amount is a person's when it appears later. Within that hour, the add-on takes it for its own.

## The page

Only the owner and the admins open it. All days and times are in the time zone of the viewer. Each amount has the
currency of the client, or that of the workspace when the client has none.

- **The form** takes a client that is not archived, everybody or an active person, an amount from 0.01 to 21474836.47
  with at most two decimals, and a day up to today. It says at the field what is wrong, and at the day which time gets
  the rate.
- **Rates of the clients** has one row for each saved rate, with a button to remove it.
- **Rates set by hand** lists each rate of a person that differs from the client's rate, with both amounts. For somebody
  without a rate of their own, the client's rate is the one for everybody, and the row says "(for everybody)".
  "Use the client's rate" allows one row. With more than one row, a button below allows all of them. In the row of a
  person without a rate of their own, it takes the person's rate off, so that the one for everybody counts.
- **Rates from before the first comparison** has the same columns and buttons, for rates that stood on a project already
  when the add-on compared the projects for the first time. The page shows this list only while it has a row. The button
  below both lists allows all rows of both.
- A permission is for these two amounts on this project of this client. When one of them changes, the project moves or
  somebody archives it, the permission ends. Until the rate is written, its row says "The client's rate comes within an
  hour." The own rate of a person who left waits until they are active again, and the row says that. A press on an old
  page answers "The rates have changed since this page was drawn. Refresh the page and look again."
- **Rates that are missing on a project** names each project that Clockify refused or did not answer for, and each
  person who gets no own rate because they reach a private project only through a user group. One such project stops no
  other one. The next run tries again.
- This list and the next one have a column "Client now", because two clients can have projects with the same name.
- **What the add-on changed in Clockify** lists each write, the newest first, with the rate before and after. It says
  "(is now a member of the project)" when the add-on made the person a member, in a line of its own.
- The lists show 25 rows at a time. "Refresh" draws the page again. The first line says when the last run ended, and
  whether it reached every project.

## Members

Clockify keeps a person's rate only in a membership. So the add-on makes an active person with a rate a member of each
public project of the client, where everybody can log time anyway. The rate follows in a request of its own: Clockify
changes no logged time for a rate that comes with the list of members, so the typed day would count for nothing. When
Clockify does not take the rate, the person stays a member, as the log says. When somebody takes this person out
again, the add-on puts them back while they have a rate. It makes nobody a member of a private project. When a public
project becomes private later, the person stays a member.

## What it does not do

- It does not touch an archived project and lists none of its rates. When the project is active again, the add-on
  compares it.
- It changes no cost rate, no task rate and no rate of the workspace. While the workspace has task rates switched on, a
  task's own rate comes before the client's, so time on such a task does not get the client's price.
- It does not put amounts back. A day in the past changes time that a client may have paid already. The log on the page
  has the old rate of the project, not the old rate of each entry.
- No recording shows whether Clockify changes logged time when only the day is new and the amount stays.
- A person can change a rate in the moment between the last read and the write. Clockify has no write that notices
  this, so the add-on then writes over that change. The log shows the amount that it had read.
- A rate of a person who left stays on the page and waits until they are back.
- No recording shows what Clockify does with a rate of a user group on a project. The add-on does not touch such a rate.

## Tests

- [`tests/rates.test.ts`](tests/rates.test.ts): whose rate it is, after lost answers, refusals, moves and permissions.
- [`tests/projects.test.ts`](tests/projects.test.ts): what stays on the project, members, groups, currencies, a new
  installation, long lists and the removal.
- [`tests/independent.test.ts`](tests/independent.test.ts) checks this page from outside. Its author did not read the
  code of the add-on.
- [`tests/invariants.test.ts`](tests/invariants.test.ts) runs the rules of the workflow against the Clockify twin.
- [`tests/planted.json`](tests/planted.json) lists mistakes. `npm run planted` makes each in a copy of the add-on and
  warns when no test notices it.

These tests use the offline Clockify. The add-on has not run in a real workspace.
