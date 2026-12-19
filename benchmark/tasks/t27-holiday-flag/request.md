# Flag work logged on company holidays

We pay a premium for work done on public holidays, and we don't bill clients for it. Payroll needs to
spot that time at a glance, so please build an add-on that flags it automatically.

Whenever someone creates or edits a time entry that starts on one of the workspace's holidays (the ones
set up under Time off → Holidays) and that holiday applies to that person:

- put `[Holiday] ` (with the trailing space) in front of the entry's description, and
- make the entry non-billable.

Details that matter to us:

- A holiday applies to a person when it's for everyone or when that person is one of the people it was
  set up for. Holidays that repeat every year count in every year, not just the year they were created.
- "Starts on" means the calendar day in the person's own time zone (from their Clockify profile), not UTC.
  We have people in Europe and in the US.
- Entries on other days, and entries of people a holiday doesn't apply to, must be left exactly as they are.
- An entry must never end up with the prefix twice, even when Clockify sends the same notification more
  than once or the entry is edited again later.
- Only act on genuine notifications from Clockify.
