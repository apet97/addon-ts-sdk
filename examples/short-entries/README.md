# Short entries

Lists the finished time entries shorter than an admin-set minimum (default 5 minutes) on an admin sidebar page. The
request workflow made it from [`workflow/request.md`](workflow/request.md); its invariants are in
[`workflow/invariants.ts`](workflow/invariants.ts).

## What it does

- The add-on keeps the length of an entry when Clockify reports that it was saved, edited, split or restored, or that
  its timer was stopped. A running timer is not listed. An entry of exactly the minimum is not listed.
- An entry leaves the page when it is long enough or deleted. A repeated, late or overlapping webhook does not change
  that: the add-on reads the entry before and after each change that it makes.
- A new minimum applies at once to every entry that the add-on knows. It can be a fraction, such as 2.5.
- The page shows the person's name and the length, shortest first.

## What it does not do

- It does not list entries that were saved before it was installed. Such an entry can join when it is next saved.
- When someone splits an entry, the add-on reads the entry that Clockify names in the event. No recording shows whether
  Clockify also reports the new part, so a short new part can be missing until it is next saved.
- The name is the one in the last webhook of the entry. After a person changes their name, the old one stays until the
  entry is next saved. When no webhook had a name, the page shows the user ID.
- Clockify can answer "not found" for an entry that was just created. The add-on asks again for 1.5 seconds. An entry that
  is not there by then is missing until it is next saved.
- An entry that Clockify shows and then does not find for 1.5 seconds counts as deleted. It comes back when it is next
  saved.
- The page lists at most 1000 entries, the shortest ones, and says when there are more.

## Tests

- [`tests/independent.test.ts`](tests/independent.test.ts) checks the promises above as an admin sees them, with two
  people.
- [`tests/overlap.test.ts`](tests/overlap.test.ts) runs two deliveries of one entry at the same time, and
  deliveries whose reads Clockify refuses.
- [`tests/page.test.ts`](tests/page.test.ts) checks the page with more than 1000 entries.
- [`tests/invariants.test.ts`](tests/invariants.test.ts) runs the invariants against the Clockify twin with repeated
  deliveries.
- [`tests/reverted.test.ts`](tests/reverted.test.ts) changes an entry back to a length that it had before.
