# CSV export for payroll

Payroll imports a CSV every month. Add a CSV download of all users' finished time entries for a date range.

- `GET /api/export.csv?start=YYYY-MM-DD&end=YYYY-MM-DD` (inclusive, UTC, entries that start in the range), answered with content type `text/csv`.
- First line: `date,user,project,description,hours`. Then one line per entry, oldest start first: the UTC date of its start, the user's name, the project's name (empty without a project), the description and the hours with exactly 2 decimals.
- Quote fields as RFC 4180 requires: a field with a comma, a double quote or a line break goes in double quotes, with inner quotes doubled. Separate lines with `\n` or `\r\n`.
