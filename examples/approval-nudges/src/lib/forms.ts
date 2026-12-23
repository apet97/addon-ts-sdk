import { dropdown } from "@apet97/clockify-addon-sdk/define";
import { secret } from "@apet97/clockify-addon-sdk/ui/blocks";
import { SCOPES } from "./slack.js";

/** The form that switches the reminders of one person off or on. `people` has a name for each ID. */
export const switchFields = (people: ReadonlyMap<string, string>) =>
  [
    {
      ...dropdown({
        id: "person",
        name: "Person",
        value: "",
        required: true,
        allowedValues: [...people.keys()],
      }),
      labels: Object.fromEntries(people),
    },
    dropdown({
      id: "reminders",
      name: "Reminders",
      value: "off",
      required: true,
      allowedValues: ["off", "on"],
    }),
  ] as const;

export const slackFields = (set: boolean) =>
  [
    secret({
      id: "token",
      name: "Bot token of your Slack app",
      description: `It begins with xoxb-. The app needs the bot scopes ${SCOPES.slice(0, -1).join(", ")} and ${SCOPES.at(-1)}.`,
      set,
    }),
  ] as const;
