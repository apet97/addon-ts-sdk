import { applyClockifyLanguage, applyClockifyTheme, isClockifyAdminRole } from "../../src/ui";

applyClockifyTheme("DARK", document.documentElement);
applyClockifyLanguage("EN", document.documentElement);
isClockifyAdminRole("ADMIN");

import { action, view, json, defineAddon } from "../../src/define";
import { callAction, callView, mountClockifyComponent } from "../../src/ui/component";

const save = action({
  parseBody(input) {
    if (!input || typeof input !== "object" || !("days" in input) || typeof input.days !== "number")
      throw new TypeError();
    return { days: input.days };
  },
  handler(ctx) {
    return { days: ctx.body.days, saved: true };
  },
});
const load = view({ handler: async () => json({ count: 2, at: new Date() }) });
const statusAction = action({ handler: () => ({ status: 204 }) });
const statusView = view({ handler: () => ({ status: 200 }) });

defineAddon({
  key: "typed-panel",
  name: "Panel",
  actions: { save, statusAction },
  views: { load, statusView },
});

async function _calls() {
  const app = mountClockifyComponent();
  const saved = await callAction<typeof save>("/actions/save", { days: 2 }, "token");
  const days: number | undefined = saved?.days;
  const view = await callView<typeof load>("/views/load", "token");
  const count: number | undefined = view?.count;
  // @ts-expect-error The action parses a numeric field.
  app.callAction<typeof save>("/actions/save", { days: "two" });
  // @ts-expect-error The view has no such field.
  void (await app.callView<typeof load>("/views/load"))?.total;
  // @ts-expect-error A declared action cannot accept an unrelated body.
  callAction<typeof save>("/actions/save", { save: true }, "token");
  // @ts-expect-error Results follow the handler return type.
  void saved?.title;
  const timestamp: string | undefined = view?.at;
  // @ts-expect-error A JSON date arrives as text.
  void view?.at.getTime();
  const fromAction: number | undefined = (
    await app.callAction<typeof statusAction>("/actions/statusAction", {})
  )?.status;
  const fromView: number | undefined = (await app.callView<typeof statusView>("/views/statusView"))
    ?.status;
  return { days, count, timestamp, fromAction, fromView };
}
