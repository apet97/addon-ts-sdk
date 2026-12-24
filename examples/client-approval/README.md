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
   The approver approves or rejects, with a note. A timer that runs at the submission is not on the page: Clockify
   adds its time to the request when the user stops it and submits the timesheet again.
5. When the approvers of all clients approve, or one approver rejects, the add-on approves or rejects the request
   in Clockify, or shows on the tab why it did not.
6. The audit trail on the tab records each step.

The add-on reads clients and approval requests, and changes the status of approval requests. Only workspace admins
see the tab and the settings. Clockify has approvals from the STANDARD plan, so that is the lowest plan of the
manifest.

## Decisions in Clockify

The add-on keeps one decision for each client of a timesheet, and applies them with `approvals.updateStatus` and
the `APPROVAL_WRITE` scope:

- It approves the request when the approvers of all clients in the timesheet approve. Until then, the tab and the
  audit trail show how many clients approved and which clients it waits for, for example "Approved by 1 of 2
  clients; waiting for: Beta".
- It rejects the request at the first rejection, with the note of that approver. The reviews of the other clients
  end, and their links stop working.
- A timesheet with time for no client, or for a client without an approver, has time that no approver checks. The
  add-on records the decisions, and a manager approves or rejects the request in Clockify.
- The same holds for a request with expenses. A person can submit time and expenses in one request, Clockify approves
  them together, and the link page shows only time.
- A link keeps its approver when an admin changes or clears the name in the settings, and the approval still counts.
  When an admin names an approver for a client that had none, a timesheet that is already submitted also gets a link for
  that client, the next time that the add-on reads it.
- A newer submission ends all links and decisions of the older one. When the user submits a timesheet again that is
  still pending, Clockify keeps the request and adds the new time to it. The links stay, and an approval of less time
  counts as changed.
- When an entry moves to another client, the add-on prepares a link for that client too.
- When a timesheet has no time left for a client, the review of that client ends, also after its approval. When time
  for the client comes back, the add-on prepares a new link.
- When a change to the entries leaves only time that its approvers approved, the add-on approves the request at once.
  When no client is left in the timesheet, a manager decides in Clockify.
- After a rejection, the add-on prepares no more links for that submission.
- The add-on follows a timesheet from the first link that it prepares. When a submitted timesheet has no time for a
  client with an approver, a later change to an entry prepares no link. The user withdraws it and submits it again.

The add-on sends one status change for each complete decision and does not repeat it. When the request already has
the decided state, the decision counts as applied. Clockify does not list rejected requests, so only an approval
can match there. An event from Clockify that names the decided state also confirms a decision, before the answer or
without one, unless the entries changed after the approval. The tab shows each complete decision that the add-on did not apply as "Decision recorded, not applied",
with the reason:

- the request has expenses, or time that no approver checks
- the add-on has no permission to change approval requests (HTTP 401 or 403)
- the request no longer exists (HTTP 404)
- the request is no longer pending, after a newer submission or another decision
- Clockify refused it
- Clockify did not confirm it

The approver then reads on the link page that the decision is recorded but not applied, without the reason. An approval
that waits for other clients is no such case: the page does not say that the timesheet has other clients.

## When a link stops working

A link works once. It stops working when:

- the approver sends a decision
- the approver of another client in the timesheet rejects it
- the timesheet has no time left for the client
- it expires, 7 days after the add-on prepared it
- a manager renews it
- the request is approved, rejected or withdrawn in Clockify, also when no webhook arrives
- an admin removes the add-on from the workspace

**Renew expired and changed links** on the tab makes a new link for each expired link and for each approval whose
entries changed after the approval. A rejection stays until the request ends in Clockify or the user submits again.

## Security

- The link holds its credential in the URL fragment. Browsers do not send the fragment to servers, so the
  credential does not go into server or proxy logs. The page script sends it in a request header.
- The SDK encrypts the credential, binds it to the installation and to its expiry, and refuses it after removal.
- The add-on keeps a random subject for each link. A decision, a renewal or a newer submission ends the subject.
  A replayed link gets 401.
- One transaction records a decision. It records the decision only for an open review, and only when the approver
  saw the same entries. It first locks the reviews of the request, so decisions on one request run one at a time:
  of two decisions on one link, it records one, and of two last approvals, exactly one completes the request.
- When an entry changes before the decision, the page tells the approver to reload. When an entry changes after
  the decision, the tab shows it.
- Link page responses have `Cache-Control: no-store` and `Referrer-Policy: no-referrer`.

## Reconciliation and duplicates

Approval webhooks, time-entry webhooks and each request from a link read the pending requests from Clockify again.
Thus a duplicate, repeated or late delivery changes nothing twice. All webhooks use `reconcile` delivery. `once` would
drop an edit back to an earlier value, because its payload equals the payload of the earlier edit.

A time-entry event reads the pending requests once for all requests of its owner. It reads nothing when no request of
that person has a decision and the entry starts outside the period of each open review. When such an entry left the
period, a link shows the change when it opens.

An overlapping delivery can read a newer timesheet. So the add-on reads the pending requests again before a change to
an entry ends a review, marks an approval as changed or approves a request, and it acts on the second read. Clockify
has no condition on a status change: a change to an entry after the last read and before the status change does not
stop the approval. The same holds for the read before a decision from a link.

When Clockify lists more pending requests than the bound below, the add-on cannot find a request that is not on the
pages it reads. It then prepares and records nothing for that request, and the webhook answers 500.

## Bounds

| Bound                               | Value                                           |
| ----------------------------------- | ----------------------------------------------- |
| `PAGE_SIZE`                         | 200 items on each Clockify page                 |
| `MAX_PAGES`                         | 50 pages of approval requests                   |
| `DEFAULT_LINK_EXPIRY_SECONDS` (SDK) | 7 days                                          |
| `MAX_ROWS` (SDK blocks)             | 1,000 reviews and 1,000 audit events on the tab |
| `MAX_RECHECKS`                      | 10 newest requests for each time-entry event    |
| `MAX_NOTE_LENGTH`                   | 2,000 characters                                |
| `MAX_APPROVER_LENGTH`               | 100 characters                                  |

## Test

```bash
CLOCKIFY_TEST_POSTGRES_URL=postgres://localhost:5432/test npm run verify -w client-approval
```

The tests in `approval.test.ts` run each case on SQLite and on PostgreSQL. In them,
[`tests/approvals-stand-in.ts`](tests/approvals-stand-in.ts) stands between the add-on and the Clockify emulator. It
keeps each status change that the add-on sends, and it lets a test act as another person just before one. It also
refuses three decisions that nobody can measure in Clockify: a second approval, a rejection after an approval, and an
approval after the user withdrew the request. The emulator does not answer them, so `npm run verify` prints
`warning E_TWIN_REFUSAL approvals.updateStatus`. It answers every other status change as Clockify did in the recordings
of the SDK. [`tests/independent.test.ts`](tests/independent.test.ts) runs on SQLite only. It has its own answers for the
list and the status change, which check the token but not the scopes. It ran in the real
Clockify on 2026-12-23 ([receipt](../../docs/maintainers/live-smoke/client-approval.json)), before the last changes of its code.
