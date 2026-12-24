# Stop a running timer

Use this when the add-on ends a timer that a person forgot, such as one that has run for 12 hours.

{{json timers}}

Choose the end with care, because it decides how much time counts. The job sees a forgotten timer only after the night. So the end is the start plus the limit, as below, and not `ctx.now()`. The period of the job decides how late it acts, not which end it stores.

{{handler timers jobs.overdue}}

`timeEntries.updateForUser` stops a timer and names a person, not an entry. Clockify ends whichever timer of that person runs when the request arrives. When the person starts another timer between your read and your write, that one ends. `stopTimer` takes the entry that you decided on, reads the running timer directly before each send, and compares the ID and the start in the answer. The race can still end the other timer: the answer is then `other-stopped`, with that timer in `stopped.entry`. Tell the person. `npm run verify` rejects a direct call with `E_RECORD_UNNAMED`, and code that never looks for `other-stopped` with `E_OTHER_STOPPED`.

Clockify does not stop a timer that lacks a field which the workspace requires: a project, a task, a tag, a description or a custom field. The same holds when the project was archived after the start and the workspace requires a project. The answer is then `refused`, at each run again, and the time counts on. Show the stored reason while the entry with that ID still runs: the person completes the entry, and the next run stops it.

`timeEntries.listInProgress` lists every timer that runs now, for all users at once, also one that started weeks ago. A read of a period can miss that one.
