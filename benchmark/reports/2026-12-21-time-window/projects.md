| Kit | Task | Hidden tests pass | Kit's spec and type check passes (`verify:fast`) | Own tests pass | Lint passes | Format passes | Entry readers used | Refusal codes of `verify:fast` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| after | t12-my-day-local | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | entriesStartingIn; timeEntriesIn |  |
| after | t17-week-total | 3/3 | 3/3 | 3/3 | 3/3 | 2/3 | entriesStartingIn |  |
| after | t22-daily-target | 3/3 | 3/3 | 3/3 | 3/3 | 2/3 | timeEntriesIn; entriesStartingIn |  |
| after | t23-overtime-job | 3/3 | 3/3 | 3/3 | 2/3 | 1/3 | timeEntriesIn |  |
| after | t31-payroll-week | 3/3 | 3/3 | 3/3 | 2/3 | 2/3 | timeEntriesIn |  |
| after | t32-under-hours | 3/3 | 3/3 | 3/3 | 3/3 | 1/3 | timeEntriesIn |  |
| before | t12-my-day-local | 3/3 | 0/3 | 3/3 | 2/3 | 1/3 | entriesStartingIn | E_OPERATION_UNUSED, E_SCOPE_UNUSED |
| before | t17-week-total | 3/3 | 1/3 | 3/3 | 3/3 | 0/3 | entriesStartingIn; entriesStartingIn+listForUser | E_OPERATION_UNUSED, E_SCOPE_UNUSED |
| before | t22-daily-target | 3/3 | 0/3 | 3/3 | 3/3 | 0/3 | entriesStartingIn | E_OPERATION_UNUSED, E_SCOPE_UNUSED |
| before | t23-overtime-job | 3/3 | 1/3 | 3/3 | 2/3 | 1/3 | listForUser; timeEntriesIn; entriesStartingIn |  |
| before | t31-payroll-week | 3/3 | 1/3 | 3/3 | 2/3 | 1/3 | entriesStartingIn; entryListBounds+listForUser; timeEntriesIn | E_OPERATION_UNUSED, E_SCOPE_UNUSED |
| before | t32-under-hours | 1/3 | 2/3 | 3/3 | 2/3 | 1/3 | entriesStartingIn; listForUser | E_OPERATION_UNUSED, E_SCOPE_UNUSED |
