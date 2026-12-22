# Find people: who works here, who left, who manages

| Question                   | Read                                                                                                                              |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Who works here now?        | `listAll(ctx.clockify.users.list, { status: "ACTIVE", "include-roles": false })`                                                  |
| Whose time counts?         | Everyone who has entries, people who left included. `timeEntriesIn(ctx.clockify, window, { types })` reads them without `userId`. |
| What is the person called? | `userNames(ctx.clockify)`, people who left included.                                                                              |
| Who manages this project?  | `projectManagers(ctx.clockify)`, then `managersOf(projectId)`.                                                                    |
| Who manages this person?   | `teamManagers(ctx.clockify, userId)`. It needs the STANDARD plan.                                                                 |

Do not use `userNames` as a list of employees: a reminder for people without entries then goes to those who left. Do not use the active people as the list for a total: the hours of a person who left in the middle of the month are then missing. The answer to `people.inactiveUsers` in `decisions` says which one the request means.

Two people can have the same name. Group and join by user ID, and use the name only as a label. `userNames` adds the email address to a name that two people share, so that a table shows two rows.

Clockify documents that the list leaves out limited and deleted accounts, also with `status: "ALL"`. An entry of such a person has a `userId` that no list names: show it with `names.get(id) ?? id`, and do not drop the row. To read their entries, pass their `userIds` to `timeEntriesIn`.

## The manager of a project or of a person

```json
{
  "webhooks": {
    "timers": {
      "events": ["NEW_TIMER_STARTED"],
      "uses": ["timeEntries.get", "users.list", "users.findUserTeamManagers"]
    }
  },
  "minimalSubscriptionPlan": "STANDARD"
}
```

```ts
import {
  deliveredEntry,
  projectManagers,
  teamManagers,
} from "@apet97/clockify-addon-sdk/define";
import type { WebhookHandler } from "../generated/handlers.js";

const handler: WebhookHandler<"webhooks.timers"> = async (ctx) => {
  const entry = await deliveredEntry(ctx.clockify, ctx);
  if (!entry) return;
  const managersOf = await projectManagers(ctx.clockify);
  const { people, standIn } = entry.projectId
    ? managersOf(entry.projectId)
    : await teamManagers(ctx.clockify, ctx.payload.userId);
  // Send the message to each person here. A project can have several managers.
  await ctx.storage.put("told", ctx.payload.id, {
    people: people.map(({ id }) => id),
    // The owner and the admins got it, because nobody manages this project or person. Say so in the message.
    standIn,
  });
};
export default handler;
```

`people` is never empty. The official API text says that the role list has the projects of each project manager. No recording shows their form, so check it in a developer workspace first. `projectManagers` reads `entities: [{ id }]`, the form of the emulator, and throws when a project manager has no such list. A project without an active manager gets the owner and the admins, and `standIn` is true, so the message can say why they got it. If the request wants no message in this case, test `standIn`. A workspace admin is not a manager of each project: the admins stand in only when nobody has the role.

In a test, give the people their roles before the add-on reads them. The emulator starts without a manager:

```ts
const { clock } = await startTwin(t);
const other = clock.state.users.find((user) => user.id !== clock.userId);
Object.assign(other!, {
  roles: [
    { role: "PROJECT_MANAGER", entities: [{ id: projectId, name: "Website" }] },
    { role: "TEAM_MANAGER", entities: [{ id: userId, name: "Ivan" }] },
  ],
});
```

Test a project with two managers, one without a manager, and one whose manager was deactivated.
