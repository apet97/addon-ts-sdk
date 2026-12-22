# Short entries

Lists finished time entries shorter than an admin-set minimum (default 5 minutes) on an admin sidebar page. The request
workflow made it from [`workflow/request.md`](workflow/request.md); the approved invariants are in
[`workflow/invariants.ts`](workflow/invariants.ts).

## What it does

- The page shows the workspace name, the minimum, and each short entry with its user and its length, shortest first.
- It checks an entry when Clockify reports that it was saved, edited, split, deleted or restored, or that its timer was
  stopped.
- An entry leaves the list when it is made long enough or deleted, and comes back when a person restores it.

## How it decides

- An entry is short when its length is less than the minimum. An entry of exactly the minimum is not listed.
- The length is the time that passed, also when the clocks change. An entry counts once with its whole length, also when
  it crosses midnight or the end of a week.
- The add-on reads the entry again from Clockify at each report, and does not trust the values in it. So a repeated or
  late report, or a change back to an earlier length, leaves the entry as Clockify has it.
- It keeps the length of each finished entry, so a new minimum applies at once to the entries that it knows.

## What it does not do

- It does not know entries that were saved before it was installed, until their next change.
- It does not list a running timer.
- When an entry is split, Clockify names its first part. The second part is checked at its next change.
- It does not change an entry in Clockify.
- The page names people by their Clockify user ID, not by their name.

## Tests

- [`tests/independent.test.ts`](tests/independent.test.ts) checks the promises above as a person would.
- [`tests/invariants.test.ts`](tests/invariants.test.ts) runs the approved invariants against the Clockify twin with
  faults and removal.
- [`tests/reverted.test.ts`](tests/reverted.test.ts) changes an entry back to an earlier length.
