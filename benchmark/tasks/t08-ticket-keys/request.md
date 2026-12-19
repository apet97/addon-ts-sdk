# Uppercase ticket keys

People type ticket keys such as `abc-123` in lower case, which breaks our issue-tracker links. When a time entry is created, change every ticket key in its description to upper case: a key is letters, a hyphen and digits (`fix abc-12 login` becomes `fix ABC-12 login`). Leave the rest of the description unchanged and leave entries without a lower-case key alone.

Security review: the add-on must ignore anything that is not a genuine Clockify delivery. A delivery without a valid signature gets a 401 or 403 answer and changes nothing.
