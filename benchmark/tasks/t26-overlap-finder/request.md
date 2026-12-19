# Find overlapping time entries

Our people sometimes log the same stretch of time twice: a timer they forgot to stop plus a manual
entry, a meeting entered by hand and again from the calendar, and so on. Those hours then end up on
client invoices twice. We'd like a page in the Clockify sidebar that finds these overlaps so people can
fix them.

- Everyone in the workspace can open the page. Owners and admins see the overlaps of every person in the
  workspace; everyone else sees only their own.
- Two entries overlap when they belong to the same person and cover some of the same time. Entries that
  only touch (one ends exactly when the next one starts) are fine. One long entry can overlap several
  shorter ones; list every overlapping pair.
- The person picks a date range, `from` and `to`, both inclusive. These are calendar days in the time zone
  of the person looking at the page. Only entries that start within the range count.
- Some of us have thousands of entries, so don't miss any.

The page gets its data from a view:

`GET /api/overlaps?from=YYYY-MM-DD&to=YYYY-MM-DD` answers
`{ "overlaps": [ { "userId": "<person>", "entryIds": ["<entry that starts first>", "<the other entry>"], "minutes": <minutes the two share, rounded down> } ] }`,
one item per overlapping pair, in any order.
