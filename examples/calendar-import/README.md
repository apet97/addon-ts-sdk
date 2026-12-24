# Calendar import

This add-on brings the calendar of each person into Clockify. Rules with keywords choose the project and the tags of an
event. A person checks a day or a week and accepts it with one button. `create-clockify-addon` built it from
[`addon.spec.json`](addon.spec.json) and [the request](workflow/request.md).

## What it does

Every member can open the page **Calendar import**. It has four parts:

1. **The plan** of a day or of a week. It has one line for each event, with the entry now, the entry after the accept,
   and what happens. The first opening shows the current week.
2. **Accept this week (3 changes)** or **Accept this day**. It writes the lines of the plan, and nothing else.
3. **Rules.** Each rule has a keyword, a project, an optional task and tags. The same keyword again replaces the rule.
4. **Your calendar.** The private iCal address, such as the secret address of a Google calendar. `webcal://` is read as
   `https://`.

The accept writes with the token of the person who presses it, so Clockify checks their own rights. No job writes to
Clockify. Opening the page changes nothing in Clockify.

## Which entry an event gets

| Event                            | Entry                                                                                                 |
| -------------------------------- | ----------------------------------------------------------------------------------------------------- |
| With times, up to 24 hours       | One entry with the same start and end, in whole seconds. Over midnight it is on the day of its start. |
| All day, or longer than 24 hours | One entry for each working day: from the start of the day of the person, for their daily capacity.    |
| All day, on a day without work   | None. The page says "You do not work on this day, so it gets no entry."                               |
| Without a length                 | None. The page says "It has no length, so it gets no entry."                                          |
| Without a matching rule          | None. The page says "No rule matches, so it stays out of Clockify."                                   |
| Cancelled in the calendar        | None, as for a deleted event.                                                                         |

- The description is the title in one line, or "(No title)". It has at most 3,000 characters.
- The entry is billable when its project is.
- Days, weeks and times are in the time zone of the person. A week starts on the day in their profile.
- **The working day.** The start of the day comes from the settings of the person, or is 09:00. An hourly job reads the
  capacity and the working days from the member profile, because Clockify shows it to admins only. A profile without a
  capacity takes the one of the workspace, or 8 hours. A profile without working days takes Monday to Friday. The
  profile has no break, so the entry has none: with 8 hours it is 09:00 to 17:00. Until the first read, the page says
  "The add-on reads your working day now. Open the page again in a minute.", and an all-day event waits.
- **The rule.** A rule matches when the title has its keyword as whole words, in any case. "call" matches "Call: Ann"
  and not "recall". Of two rules, the longer keyword wins. Of two with one length, the first in the alphabet wins.
- An entry that is there keeps its project, task and tags when no rule matches a new title. When such an event gets
  another day, this day takes those of the day before.
- When the person has an equal entry already, with the same start, end, title, project, task and tags, there is no
  second one. The add-on never changes or deletes theirs.

## When the calendar changes

The next accept of the old or of the new week changes the one entry of the event:

- Moved, longer, shorter or renamed: the entry changes. "The entry moves from 2026-12-07 to 2026-12-09."
- Deleted: the entry is deleted. The plan shows "Deleted" first.
- You stop working on a weekday, or the event has no length any more: the entry of this day is deleted, also on a past
  day, and it does not move to another day. The plan says "The event is still there, but you do not work on this day
  now." first.
- A series that moves as a whole, or from one event on: each entry moves with it inside its week. For a monthly or
  yearly series it moves inside its month or year.

The plan can show a day outside the opened week, for an entry that moves there or comes from there. It creates entries
only on the opened days.

**An edit in Clockify wins.** When a person changed the times, the title, the project, the task or the tags of an entry,
the page says "You changed this entry in Clockify, so it stays as it is.", and no later change of the event touches it.
When they deleted it, it does not come back. The billable flag and custom fields are different: what the person set
there stays, and the entry still moves with its event. Only a rule with another project sets the billable flag again.

**An entry of your own.** When you have an equal entry already, the event gets no second one, also after the event
moves or you correct your entry. The add-on does not change your entry. The page then says "You had an entry of your own
for this event, so it gets no second one.", and **Bring in** offers the event as a new entry.

**Leave out** keeps a new event out of Clockify, also after it or its series moved. **Bring in** takes this back, and it
also brings back an event whose entry was deleted. An event of several days has a line and a button for each day.

## When something fails

- **The plan is old.** The button carries a digest of the plan. When the calendar or Clockify changed since then, nothing
  is written. The answer is "The calendar or Clockify changed since you opened this plan. Nothing was written. Check the
  new plan and accept it.", and the page shows the new plan.
- **The calendar cannot be read.** The service has 10 seconds. An error status, a sign-in page or a part of a file is no
  empty calendar. The page says "Your calendar cannot be read now." with the reason. There is no plan, and no entry
  changes.
- **An event cannot be read.** The page names it with the reason under "Events that the add-on cannot read". Its entries
  stay as they are. This counts for the whole series, also when only one part of a split series cannot be read.
- **Clockify refuses a write**, for example in a locked period. The other lines are written. The line stays in the plan
  with "Last time:" and the reason, until the next accept.
- **Clockify does not say whether it made an entry.** The add-on looks for it. When it finds no equal entry, it does not
  create a second one: the page asks the person to look in Clockify, and to bring the event in only when it is not there.
- **The workspace requires a field**, such as a task. The page names it before the accept: "Not written. This workspace
  requires a task. Add the rule acme again with it."

## Who sees what

- The address is in `ctx.secrets`, with one secret for each person. The page shows only that it is saved.
- A page shows the calendar and the rules of the person who opens it. An admin sees no other calendar.
- The database holds the IDs and days of the imported events, a hash of what was written and a hash of the address. It
  holds no title. An accepted entry is an entry like any other, and an admin can read it in Clockify.
- **Clear the saved secret** disconnects the calendar. The entries stay. A new address of the same calendar goes on with
  the events that it lists. Another calendar leaves the entries of the first one alone. They are in the plan again when
  the person saves the first address again.

## Limits

- It reads daily, weekly, monthly and yearly repeats with `INTERVAL`, `COUNT`, `UNTIL`, `BYDAY`, `BYMONTHDAY`, `BYMONTH`
  and `BYSETPOS`, with moved, added and deleted occurrences. It names an event with another rule, and one with an added
  occurrence in another time zone, with a length of its own, or without a time.
- A series that moves into other weeks counts as new: its old entries go and new ones come. The same holds when a
  calendar gives the later part of a split series an ID that does not name the first part, as Google does.
- When Clockify did not say whether it made an entry, the event waits for you, also after its series moved into other
  weeks. It gets a second entry only with **Bring in**.
- It does not compare events with each other. An all-day event and a meeting on the same day both get an entry, so
  Clockify counts these hours twice. **Leave out** one of them.
- It does not read holidays and time off of Clockify. An all-day event on such a day gets a working day.
- It cannot tell an event that the person declined from an accepted one. A rule or **Leave out** decides.
- An event that the calendar service does not list counts as deleted. Some services list only the last months, so look at
  the lines with "Deleted" before you accept an old week.
- The page names a task as the rule did when you saved it. It keeps the old name of a task that somebody renamed, and
  the entries still get the right task. Save the rule again with the new name.
- An event of more than a year is not read. A person can have 200 rules.
- It goes one way, and only when the person accepts. An edit in Clockify does not change the calendar.
- A very large calendar is not read, with more than about 50,000 events, or with 5,000 that repeat each week. The page
  says "It has more events than the add-on can read." Reading it would make everybody else wait.

The reader is [`src/lib/ics.ts`](src/lib/ics.ts). It has no package from outside: `ical.js` 2.2.1 never returns from a rule
such as "the 30th day of each February", and anybody can put that into a calendar.

## Test

```bash
npm run verify -w calendar-import
```

[`tests/moved.test.ts`](tests/moved.test.ts) has the changes of a calendar, [`tests/page.test.ts`](tests/page.test.ts) the
page and its messages, and [`tests/ics.test.ts`](tests/ics.test.ts) the reader.
[`workflow/invariants.ts`](workflow/invariants.ts) changes calendars at random while Clockify fails. The offline Clockify
answers every request of this add-on.
Its calendars are written for the tests. The add-on has not run with a calendar of Google, Outlook or Apple. It ran in a real
workspace on 2026-12-23 ([receipt](../../docs/maintainers/live-smoke/calendar-import.json)), before the last changes of its code.
