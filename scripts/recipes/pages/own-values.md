# Change a value that people change too

Use this when the add-on writes a field that a person can also edit in Clockify, such as the rate of a project, a tag or a custom field. Clockify does not say who wrote a value, so the add-on knows only what it stored itself. For time entries that follow a calendar, `import-in-step.md` already does this.

For each record and field, store a row before the first write:

- `before`: the value that Clockify showed then. An undo needs it.
- `written`: the last value of the add-on that Clockify showed. Empty at first.
- `sending`: the value of a write whose outcome is not known yet. Store it before you call `writeOnce`, so that a run that stops after the send leaves it behind.

Read the record directly before each write, in `read` of `writeOnce`. Clockify has no write that only applies to an unchanged record. Then compare:

| Clockify shows                                  | Whose value it is                                              | The add-on                                                |
| ----------------------------------------------- | -------------------------------------------------------------- | --------------------------------------------------------- |
| `sending`                                       | The add-on's: the write arrived, although its answer was lost. | sets `written` to it, clears `sending` and decides again. |
| `written`, or `before` while `written` is empty | Nobody changed it since.                                       | may write.                                                |
| Anything else                                   | A person's.                                                    | writes nothing, and shows both values on a page.          |

The answer of `writeOnce` settles `sending`:

| Status                                              | What to store                                               |
| --------------------------------------------------- | ----------------------------------------------------------- |
| `applied`                                           | `written` gets the value, `sending` is empty.               |
| `refused`, `rate-limited`, `not-sent`, `not-needed` | Nothing was applied: only clear `sending`.                  |
| `unresolved`                                        | Keep `sending`. The next run compares again and settles it. |

- Settle `sending` before anything else writes the same record. When two imports each believe that they wrote the value, the undo of both takes it back twice.
- A person can allow the add-on to replace their value. The value stays the person's until Clockify shows the new one: the action that answered 200 only started the change, and Clockify can still refuse the write.
- A value that was there before the first write is a person's, also when it is equal to the one that the add-on wants. Ask in the proposal whether the add-on may replace such values.
- An uninstall deletes the rows. After a new installation, the add-on finds its old values as values of a person.

To undo, write `before` where Clockify still shows `written`, and leave every other value alone. Not every value can go back to nothing. On a project, `null` as the person's rate in the member list takes the own rate away, and logged time keeps the rate that it has. Send the whole list, each other member with their hourly rate and cost rate as read, and the user groups in `userGroups`: Clockify removes a member that the list leaves out, and clears a rate that a listed member is sent without. `projectMembershipsBody` from `@apet97/clockify115-sdk/updates` carries the members and their rates. For a person's rate in the workspace, no recording shows a way to clear it: write the rate of the workspace instead, and say so on the page.

Test these cases:

- a person changes the value, and then the add-on wants another one
- a write whose answer is lost (`disconnect-after-write` in the emulator), and the next run
- a write that Clockify refuses after a person allowed it
- two imports of the same value, one of them with a lost answer, and the undo of both
- an undo of a value that a person changed
