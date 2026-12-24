# Short entries

Lists the finished time entries shorter than an admin-set minimum (default 5 minutes) on an admin sidebar page. The
request workflow made it from [`workflow/request.md`](workflow/request.md); its invariants are in
[`workflow/invariants.ts`](workflow/invariants.ts).

## What it does

- The add-on keeps the length of an entry when Clockify reports that it was saved, edited, split or restored, or that
  its timer was stopped. A running timer is not listed. An entry of exactly the minimum is not listed.
- An entry leaves the page when it is long enough or deleted. A repeated, late or overlapping webhook does not change
  that: the add-on handles the webhooks of an entry one after another, and reads the entry for each.
- A new minimum applies at once to every entry that the add-on knows. It can be a fraction, such as 2.5.
- The page shows the person's name and the length, shortest first.

## What it does not do

- It does not list entries that were saved before it was installed. Such an entry can join when it is next saved.
- The name is the one in the last webhook of the entry. After a person changes their name, the old one stays until the
  entry is next saved. When no webhook had a name, the page shows the user ID.
- Clockify can answer "not found" for an entry that was just created. The add-on asks again for up to 4 seconds, and once
  more when Clockify sends the webhook again. An entry that is not there by then counts as deleted. So does an edited
  entry that Clockify does not find for 4 seconds. The entry comes back when it is next saved.
- It does not tell two people with the same name apart: both rows show only the name and the length.
- The page lists at most 1000 entries, the shortest ones, and says how many there are.

## Tests

- [`tests/independent.test.ts`](tests/independent.test.ts) checks the promises above as an admin sees them, with two
  people.
- [`tests/overlap.test.ts`](tests/overlap.test.ts) changes an entry while the add-on still handles its last webhook, and
  refuses the add-on's reads.
- [`tests/page.test.ts`](tests/page.test.ts) checks the page with more than 1000 entries.
- [`tests/invariants.test.ts`](tests/invariants.test.ts) runs the invariants against the Clockify twin with repeated
  deliveries.
- [`tests/planted.json`](tests/planted.json) lists mistakes, such as a rounded minimum. `npm run planted` makes each
  in a copy of the add-on and fails when no test notices it.
