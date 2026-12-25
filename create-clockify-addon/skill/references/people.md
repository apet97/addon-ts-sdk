# Find people: who works here, who left, who manages

| Question | Read |
| --- | --- |
| Who works here now? | `listAll(ctx.clockify.users.list, { status: "ACTIVE", "include-roles": false })` |
| Does this one person work here now? | Look for the ID in that list. Do not compare `status` in the row of the person: Clockify leaves it at `ACTIVE` after somebody deactivated them (measured), so `--check` refuses that (`E_PERSON_STATUS`). |
| Whose time counts? | Everyone who has entries, people who left included. `timeEntriesIn(ctx.clockify, window, { types })` reads them without `userId`. |
| What is the person called? | `userNames(ctx.clockify)`, people who left included. |
| Who is the owner or an admin? | `isWorkspaceAdmin(user)` for a person of `users.list` with `"include-roles": true`. The list calls the owner `WORKSPACE_OWN`. For the person who uses the page, `isAdmin(ctx)`. |
| Who manages this project? | `projectManagers(ctx.clockify)`, then `managersOf(projectId)`. |
| Who manages this person? | `teamManagers(ctx.clockify)`, then `await managersOf(userId)`. |
| On which days does this person work? | `workingDays` of `ctx.clockify.memberProfiles.get({ userId })`, such as `["MONDAY", "TUESDAY"]`. |
| Is the viewer a team manager? | The roles of `ctx.userId` in `users.list` with `"include-roles": true`. The token does not say it. |

Do not use `userNames` as the list of employees: a reminder to people without entries then also goes to people who left. Do not use the list of active people for a total: it misses the hours of a person who left in the middle of the month. The answer to `people.inactiveUsers` in `decisions` tells which list the request means.

Before you assign a task to a person, send them a message or save time for them, ask whether they still work here:

```ts
const people = await listAll(ctx.clockify.users.list, {
  status: "ACTIVE",
  "include-roles": false,
});
if (!people.some(({ id }) => id === userId))
  throw new HttpError(400, "This person does not work here any more.");
```

A reminder on a working day needs `workingDays`: without it, a person who works part time gets a message on a free day. Each person takes one request, so read the profile only of those who would get the message. Clockify refuses this read to team managers and members, also for their own profile (measured). For a page that they open, read it in a job and store it. When a scheduled job sends reminders and no handler reads the profile, the proposal asks `delivery.freeDays`.

`dayOff(day, person, { timeOff, holidays, groups })` from `@apet97/clockify-addon-sdk/define` says why this person does not work on a day, or `undefined`:

```ts
const workspace = await ctx.clockify.workspaces.get();
// The SDK does not type all of these settings.
const settings: { workingDays?: readonly string[]; workCapacity?: string } =
  workspace.workspaceSettings ?? {};
const profile = await ctx.clockify.memberProfiles.get({ userId });
const off = dayOff(
  day,
  {
    id: userId,
    timeZone,
    // A person who never chose these has the ones of the workspace.
    workingDays: profile.workingDays ?? settings.workingDays ?? [],
    workCapacity: profile.workCapacity ?? settings.workCapacity ?? "PT8H",
  },
  { timeOff, holidays, groups },
);
```

`timeOff` holds the rows of `timeOff.list` from a day before to a day after, `holidays` those of `holidays.list` and `groups` those of `userGroups.list`. Each operation that you read for this belongs in `uses`, `memberProfiles.get` and `workspaces.get` too. Do not write these rules again. A half day gives its hours in `halfDayHours`, and its `period` is the whole day. Two requests can hold the same hours. A night off is two requests, until midnight and from midnight, and it counts for the day on which it begins. A pending request is no day off.

Two people can have the same name. Group and join by user ID, and use the name only as a label. `userNames` adds the email address to a shared name, so that a table shows two different rows. `distinctNames(people)` does the same for a list of people that the handler has read already. `projectNames` adds the client to the name of two projects in the same way.

Clockify documents that the user list omits limited and deleted accounts, also with `status: "ALL"`. `listAll(ctx.clockify.users.list, { "account-statuses": "LIMITED", "include-roles": false })` asks for the limited ones; no recording has such an account. No list has the deleted ones: Clockify refuses that status (measured). Show an unknown `userId` with `names.get(id) ?? id`, and do not drop the row. To read the entries of such a person, give the ID in `userIds` to `timeEntriesIn`.

## The manager of a project or of a person

`projectManagers` and `teamManagers` read the list of people once: two requests for 300 people. Call the helper once, before a loop, and then `managersOf` for each project or person.

```json
{
  "webhooks": {
    "timers": {
      "events": ["NEW_TIMER_STARTED"],
      "uses": ["timeEntries.get", "users.list", "users.findUserTeamManagers"]
    }
  }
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
  // Both read the people once. Then ask managersOf for as many projects or people as you like.
  const managersOf = entry.projectId
    ? await projectManagers(ctx.clockify)
    : await teamManagers(ctx.clockify);
  const { people, standIn } = await managersOf(
    entry.projectId ?? ctx.payload.userId,
  );
  // Send the message to each person here. A project can have several managers.
  await ctx.storage.put("told", ctx.payload.id, {
    people: people.map(({ id }) => id),
    // The owner and the admins got it, because nobody manages this project or person. Say so in the message.
    standIn,
  });
};
export default handler;
```

`people` is never empty. For a project or person without an active manager, it holds the owner and the admins, and `standIn` is true. Say this in the message. If the request wants no message in this case, test `standIn`. A workspace admin is not a manager of each project: the admins stand in only when no active manager exists.

`projectManagers` reads the projects in `entities` of the role. Clockify gives the projects of a project manager and the people of a team manager in this form (measured). The helper throws when a project manager comes without this list.

The emulator starts with two people, the owner and a member, and without a manager. In a test, add the people that the rule needs:

```ts
const twin = await startTwin(t);
const [project] = (await twin.user("GET", "/projects")).body;
const ivan = twin.addPerson({ name: "Ivan" });
const lea = twin.addPerson({ name: "Lea", manages: [ivan, project.id] });
twin.addPerson({ name: "Former lead", manages: [ivan], left: true });
twin.addPerson({ name: "Ada", role: "admin" });
// Each call returns the ID. Call the add-on as this person:
const page = await twin.call("/api/team", { user: lea });
```

Test a project with two managers, a project without a manager and a project whose manager is deactivated. To deactivate somebody in a test, set `membershipStatus: "INACTIVE"` in the `memberships` of the person and leave `status` at `ACTIVE`, as Clockify does (measured).

## A view for team managers

`ctx.claims.workspaceRole` is `OWNER`, `ADMIN` or `REGULAR_USER`. The token of a team manager says `REGULAR_USER`, like the token of a plain member (measured). So give the view or action `accessLevel: "EVERYONE"` and ask Clockify for the roles of the viewer. `entities` names the people of the team. The owner and the admins see everyone here:

```json
{
  "views": {
    "people": {
      "path": "/api/team",
      "accessLevel": "EVERYONE",
      "uses": ["users.list"]
    }
  }
}
```

```ts
import {
  HttpError,
  isAdmin,
  json,
  listAll,
} from "@apet97/clockify-addon-sdk/define";
import type { ViewHandler } from "../generated/handlers.js";

const handler: ViewHandler<"views.people"> = async (ctx) => {
  const users = await listAll(ctx.clockify.users.list, {
    status: "ACTIVE",
    "include-roles": true,
  });
  const people = users.map(({ id, name }) => ({ id, name }));
  if (isAdmin(ctx)) return json({ people });
  const viewer = users.find(({ id }) => id === ctx.userId);
  const team = viewer?.roles?.find(
    ({ role }) => role === "TEAM_MANAGER",
  )?.entities;
  if (!Array.isArray(team))
    throw new HttpError(403, "This list is for team managers.");
  const ids = new Set(team.map(({ id }) => id));
  return json({ people: people.filter(({ id }) => ids.has(id)) });
};
export default handler;
```

In a test, call it as a person: `call("/api/team", { user: userId })`. The emulator signs the role that this person has.
