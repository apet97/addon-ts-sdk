# Client approval

This add-on lets a person at a client approve or reject a submitted timesheet. That person needs no Clockify
account. `create-clockify-addon` generated it from [`addon.spec.json`](addon.spec.json).

## Flow

1. A user submits a timesheet in Clockify.
2. For each client in that timesheet, the add-on prepares a link for the approver that the settings name for that
   client.
3. A manager opens the **Client approval** tab, copies the link and sends it to the approver. The add-on sends no
   messages.
4. The approver opens the link. The page shows the entries of that period for the projects of that client only.
   The approver approves or rejects, with a note.
5. The add-on approves or rejects the request in Clockify, or shows on the tab why it did not.
6. The audit trail on the tab records each step.

The add-on reads clients and approval requests, and changes the status of approval requests. Only workspace admins
see the tab and the settings.

## Decisions in Clockify

The add-on applies a decision with `approvals.updateStatus` and the `APPROVAL_WRITE` scope. It applies a decision
only when the decision covers the whole timesheet, that is, all entries are on projects of the approver's client.
When the request already has the decided state, the decision counts as applied. Clockify does not list rejected
requests, so only an approval can match.

The tab shows each decision that the add-on did not apply as "Decision recorded, not applied", with the reason:

- the timesheet has time for other clients or for no client
- the add-on has no permission to change approval requests (HTTP 401 or 403)
- the request no longer exists (HTTP 404)
- the request is no longer pending, after a newer submission or another decision
- Clockify refused it
- Clockify did not confirm it

## When a link stops working

A link works once. It stops working when:

- the approver sends a decision
- it expires, 7 days after the add-on prepared it
- a manager renews it
- the user submits the timesheet again
- the request is approved, rejected or withdrawn in Clockify, also when no webhook arrives
- an admin removes the add-on from the workspace

**Renew expired and changed links** on the tab makes a new link for each expired link and for each decision whose
entries changed after the decision.

## Security

- The link holds its credential in the URL fragment. Browsers do not send the fragment to servers, so the
  credential does not go into server or proxy logs. The page script sends it in a request header.
- The SDK encrypts the credential, binds it to the installation and to its expiry, and refuses it after removal.
- The add-on keeps a random subject for each link. A decision, a renewal or a newer submission ends the subject.
  A replayed link gets 401.
- One conditional database update records a decision. It records the decision only for an open review, and only
  when the approver saw the same entries. When two decisions arrive at the same time, it records one.
- When an entry changes before the decision, the page tells the approver to reload. When an entry changes after
  the decision, the tab shows it.
- Link page responses have `Cache-Control: no-store` and `Referrer-Policy: no-referrer`.

## Reconciliation and duplicates

Approval webhooks, time-entry webhooks and each request from a link read the pending requests from Clockify again.
Thus a duplicate, repeated or late delivery changes nothing twice. The time-entry webhooks use `once` delivery.

## Bounds

| Bound                 | Value                                         |
| --------------------- | --------------------------------------------- |
| `PAGE_SIZE`           | 50 items on each Clockify page                |
| `MAX_PAGES`           | 20 pages of pending approval requests         |
| `MAX_CLIENT_PAGES`    | 4 pages of clients on the settings page       |
| `LINK_SECONDS`        | 7 days                                        |
| `MAX_ROWS`            | 500 reviews and 500 audit events on the tab   |
| `MAX_RECHECKS`        | 10 decided requests for each time-entry event |
| `MAX_NOTE_LENGTH`     | 2,000 characters                              |
| `MAX_APPROVER_LENGTH` | 100 characters                                |

## Test

```bash
CLOCKIFY_TEST_POSTGRES_URL=postgres://localhost:5432/test npm run verify -w client-approval
```

The tests run each case on SQLite and on PostgreSQL. The Clockify emulator does not answer the approval request
list or the status change for add-on tokens. [`tests/approvals-stand-in.ts`](tests/approvals-stand-in.ts) sends
each of these requests to the emulator first, for its token and scope checks, and then answers from the emulator
state. A check against live Clockify is pending.
