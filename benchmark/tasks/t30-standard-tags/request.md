# Set up our standard tags in every workspace

We roll Clockify out team by team, and every team's workspace needs the tags our reporting relies on.
People keep creating near-duplicates ("overtime", "Over time", "OVERTIME"), which breaks our reports. We
want an add-on that sets the tags up for us and keeps them tidy.

- When the add-on is installed, make sure the workspace has these tags: `Billable-Review`, `Overtime`,
  `On-call` and `Travel`.
- Admins can list more tags in the add-on's settings: one text setting with the id `extra-tags`, the
  names separated by commas, empty by default. Whenever they save the settings, make sure the tags listed
  there exist too (and the standard ones still do).
- "Make sure a tag exists" means: if the workspace already has a tag with that name, ignoring upper/lower
  case and spaces around it, keep using that one and never create a second. If that tag is archived,
  unarchive it. Only if there is none, create it with the name exactly as we wrote it.
- Our workspaces have hundreds of tags already.
- Nothing is ever deleted: not when a name is removed from the settings, and not when the add-on is
  uninstalled.
- Installing the add-on again later, or Clockify sending the same event twice, must not create duplicates.
- Clockify limits how fast we may create things; the setup must still complete.
