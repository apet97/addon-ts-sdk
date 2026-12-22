# Count work over midnight, and rest

A shift from 22:00 to 06:00 has two right answers. The rule that you check decides:

- For the time worked on a day, use `workedDays`. It splits the shift at local midnight: 2 hours and 6 hours.
- For a whole shift, such as pay for a night shift, use `workShifts`. It keeps the shift in one piece on the day of its start: `dayIn(shift.start, timeZone)`.

Both count overlapping entries once and join entries that touch. Both count the hours that passed, so a night shift has 9 hours when the clocks go back and 7 when they go forward.

`restBefore` is the rest between the end of one shift and the start of the next. `longestPause` tells a pause from a rest. Set it well below the rest that the rule asks for, so that a short rest does not pass as a long pause. Read the entries of one person from some days before the first day that you show: the read finds an entry by its start.

{{handler local views.rest}}
