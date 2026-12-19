# Invoice preview per client

Before we send a client an invoice, the account manager wants to check what it will say. Our contracts
bill every time entry rounded up to the next quarter hour, and Clockify's own reports can't show that the
way our contracts word it. Please build a sidebar page that previews it.

- Only owners and admins may see it; amounts are confidential. Anyone else gets 403 from the data.
- The account manager picks a client and a date range (`from`, `to`, both inclusive calendar days in their
  own time zone). Entries that start within the range count.
- Only billable entries on that client's projects count, from everyone in the workspace.
- Each entry is billed for its duration rounded up to the next 15 minutes (an entry of exactly 30 minutes
  stays 30 minutes; one of 31 minutes is billed 45). Its amount is the billed hours times that entry's
  own hourly rate in Clockify (people have different rates).
- One line per project with anything to bill, then the total. Amounts are in the workspace's currency; we
  bill in euros.

The page gets its data from a view:

`GET /api/invoice-preview?clientId=<client id>&from=YYYY-MM-DD&to=YYYY-MM-DD` answers

```json
{
  "currency": "<the workspace currency code, such as EUR>",
  "lines": [
    { "projectId": "...", "projectName": "...", "hours": 2.25, "amount": 240.5 }
  ],
  "total": 240.5
}
```

`hours` are the billed hours; `amount` and `total` are plain numbers in the currency's main unit
(240.5 means 240.50), rounded to the cent.
