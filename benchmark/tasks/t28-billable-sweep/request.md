# Make a period's work billable in one go

Our consultants' time is billable, but people keep forgetting to tick the billable box, and our admins
spend the end of every month fixing entries one by one. We'd like a button that does it for them.

An owner or admin picks a date range and some people. Every time entry of those people that started in
that range becomes billable, except internal work: an entry whose description contains `#internal`
(in any upper/lower case) must end up non-billable instead. Nothing else about an entry may change, and
entries outside the range or of other people must not be touched.

- Only owners and admins may run it or check on it. Anyone else gets 403.
- The dates are calendar days, both inclusive, in the time zone of the admin who runs it. Our admins work
  from Tokyo.
- Some people have thousands of entries, so the work happens in the background:
  - `POST /api/billable-sweep` with `{ "from": "YYYY-MM-DD", "to": "YYYY-MM-DD", "userIds": ["<user id>", ...] }`
    starts it and answers right away with `202` and `{ "jobId": "<id>" }`.
  - `GET /api/billable-sweep/<jobId>` answers `{ "status": "running" | "done" | "failed", "changed": <number> }`,
    where `changed` counts the entries whose billable flag this run actually changed.
- Clockify limits how fast we may write and sometimes has a hiccup. A run must still finish with every
  entry right.
- Running the same sweep again must be harmless: it changes nothing and reports `changed: 0`.
