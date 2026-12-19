# Billable status from hashtags

Let people set the billable flag by typing a hashtag. When a time entry is created:

- if its description contains `#internal`, make the entry non-billable;
- if it contains `#billable`, make it billable;
- otherwise leave it as it is.

Match the hashtags without regard to letter case. Keep the description as it is.
