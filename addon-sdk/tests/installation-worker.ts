import { defineAddon, job } from "../src/define";

/** An add-on on Workers and D1 whose installation starts a job that calls Clockify. */
export const setupAddon = defineAddon({
  key: "setup-worker",
  name: "Setup on a Worker",
  baseUrl: "https://setup.example",
  runtime: "worker",
  store: "d1",
  onInstalled: { start: "setup" },
  onStatusChanged: () => undefined,
  jobs: {
    setup: job({
      uses: ["workspaces.get"],
      run: async (ctx) => (await ctx.clockify.workspaces.get()).id,
    }),
  },
});
