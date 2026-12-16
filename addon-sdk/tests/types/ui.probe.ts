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
const load = view({ handler: async () => json({ count: 2 }) });

defineAddon({ key: "typed-panel", name: "Panel", actions: { save }, views: { load } });

async function _calls() {
  const app = mountClockifyComponent();
  const saved = await callAction<typeof save>("/actions/save", { days: 2 }, "token");
  const days: number | undefined = saved?.days;
  const view = await callView<typeof load>("/views/current", "token");
  const count: number | undefined = view?.count;
  // @ts-expect-error The action parses a numeric field.
  app.callAction<typeof save>("/actions/save", { days: "two" });
  // @ts-expect-error The view has no such field.
  void (await app.callView<typeof load>("/views/current"))?.total;
  // @ts-expect-error A declared action cannot accept an unrelated body.
  callAction<typeof save>("/actions/save", { save: true }, "token");
  // @ts-expect-error Results follow the handler return type.
  void saved?.title;
  return { days, count };
}
