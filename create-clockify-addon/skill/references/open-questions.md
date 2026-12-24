# Answer the open questions

A request such as "Show managers who logged under their expected hours last week" has more than one valid reading. Whose time zone? Which day starts the week? Do running timers count? Who is a manager? What if somebody logs time for last week tomorrow? An add-on built on the wrong reading passes its own tests.

Run `--workflow propose` as soon as the spec names its operations, also before you write the invariants. It prints the open questions. The proposal shows each one with example data and with what each option does to it.

1. Look for the answer in the request. When the request states it, record it as `answered`, with the words of the request as the `reason`.
2. The proposal offers a usual value for `period.runningTimers`, `period.entryTypes`, `period.rounding`, `records.deletedEntries` and `limits.budget`. When the request says nothing about one of them, you may take that value: record it as `defaulted` with its `reason`. Ask the person every other question, in one message, with the example and the options of the proposal.
3. Record what they say as `answered`. Some choices, such as `custom`, need a `reason` that states the rule. When they tell you to choose, or nobody can answer, record your choice as `defaulted` with a `reason`. The proposal shows the reviewer which answers are yours. Never record a guess as `answered`.
4. Read "Not asked" in the proposal (`propose` prints it too). Those questions miss only a word in the request. The words are English, so read the list with care for a request in another language. Record an answer when the add-on does one of those things.
5. Look for words that need a figure, such as "far below", "forgotten" or "a normal working day". `request.measure` asks about the common ones when no number setting of the spec gives the figure. Ask about each other one yourself.

Write the answers in `addon.spec.json`:

```json
{
  "decisions": {
    "period.timeZone": { "choice": "viewer", "by": "answered" },
    "period.runningTimers": {
      "choice": "skipped",
      "by": "defaulted",
      "reason": "Last week is over, and a timer that still runs has no length."
    }
  }
}
```

While a question has no entry, the approval refuses with `E_WORKFLOW_UNDECIDED`. An answer is part of the spec, so a changed answer needs a new approval. The generator writes the choices to `src/generated/decisions.ts`. Read them there (`decisions["period.timeZone"]`), and do not write a choice again. `npm run spec:check` reports `E_DECISION_CONTRADICTED` when the code shows another answer. It compares:

- `period.timeZone` with the time zone of `ctx.days`, `dayWindow`, `startOfDayIn`, `localPeriod` and a report request. The day must not be the date that UTC has now, such as `new Date(ctx.now()).toISOString().slice(0, 10)`: write `dayIn(ctx.now(), timeZone)`. For `user`, it also accepts the time zone of the viewer, which is right only when the viewer reads their own entries.
- `period.weekStart` with `weekStart` of `localPeriod` (without it, Monday) and of a report request.
- `period.runningTimers` with the timers that the code reads, and with the clock in place of the end that a timer lacks. It accepts code that skips each timer before it counts, and a `// running-timers: <reason>` comment, as above a warning about a long timer.
- `period.entryTypes` with the `types` of `timeEntriesIn`. For `work`, code that reads the rows of a detailed report must look at their `type`.
- `period.rounding` and `records.archivedProjects` with `rounding` and `archived` of a report request.

It judges what the code writes out, not a value that the code gets later. It cannot check the other answers, so write an invariant for each one that changes a result. Its steps need the record that tells the answers apart: an entry that still runs for `period.runningTimers`, an archived project for `records.archivedProjects`, an entry for an ended period for `period.lateTime`, new settings while a message waits for `settings.change`. `propose` prints the answers that no rule and no step tries, with the record that is missing. `npm run ready` warns while no test has it either. Both say nothing about an answer whose record depends on the add-on, such as `period.lateTime` and `settings.change`: check these yourself.
