// The specs of the recipes about records and people. scripts/agent-docs.mjs prints them with their handlers in
// scripts/recipes/handlers, and addon-sdk/tests/recipes.test.ts runs them against the emulator.

/** The spec fields of each recipe, without the ones that every recipe shares. */
export const recordSpecs = {
  webhook: {
    webhooks: {
      entries: {
        events: [
          "NEW_TIME_ENTRY",
          "TIMER_STOPPED",
          "TIME_ENTRY_UPDATED",
          "TIME_ENTRY_DELETED",
        ],
        uses: ["timeEntries.get"],
      },
    },
    migrations: [
      {
        version: 1,
        statements: [
          "CREATE TABLE seen_entries (workspace_id TEXT NOT NULL, entry_id TEXT NOT NULL, start_at TEXT NOT NULL, end_at TEXT, PRIMARY KEY (workspace_id, entry_id))",
        ],
      },
    ],
  },
  sync: {
    // On FREE an add-on cannot add or change the time of another person.
    minimalSubscriptionPlan: "BASIC",
    jobs: {
      sync: {
        every: "hour",
        uses: [
          "timeEntries.listForUser",
          "timeEntries.get",
          "timeEntries.createForUser",
          "timeEntries.update",
          "timeEntries.delete",
        ],
      },
    },
    migrations: [
      {
        version: 1,
        statements: [
          "CREATE TABLE imported_pieces (workspace_id TEXT NOT NULL, occurrence TEXT NOT NULL, piece_day TEXT NOT NULL, entry_id TEXT NOT NULL, written TEXT NOT NULL, sending TEXT, PRIMARY KEY (workspace_id, occurrence, piece_day))",
        ],
      },
    ],
  },
  link: {
    links: {
      decide: { title: "Decision", submit: true },
    },
    components: {
      clients: {
        type: "sidebar",
        accessLevel: "ADMINS",
        actions: { renew: { body: { client: "string" } } },
      },
    },
  },
  incoming: {
    links: { deals: { feed: true, submit: true } },
    components: {
      crm: { type: "sidebar", accessLevel: "ADMINS", actions: { connect: {} } },
    },
    jobs: { project: { uses: ["projects.list", "projects.create"] } },
  },
  managers: {
    webhooks: {
      timers: {
        events: ["NEW_TIMER_STARTED"],
        uses: ["timeEntries.get", "users.list", "users.findUserTeamManagers"],
      },
    },
  },
  team: {
    views: {
      people: {
        path: "/api/team",
        accessLevel: "EVERYONE",
        uses: ["users.list"],
      },
    },
  },
};
