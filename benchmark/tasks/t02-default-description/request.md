# Replace placeholder descriptions

Half of our team types a placeholder such as `-` or `todo` instead of a description, which makes invoices look bad. When a time entry is created with a placeholder description, replace it with a default text.

- A placeholder is, after trimming spaces and ignoring letter case, one of `-`, `.`, `todo`, `tbd` or `n/a`.
- The default text is a workspace setting with ID `defaultDescription` (text, default `General work`).
- Leave entries with any other description unchanged.
