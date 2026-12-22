import { FormError, parseForm } from "@apet97/clockify-addon-sdk/ui/blocks";
import { startOfDayIn } from "@apet97/clockify115-sdk/dates";
import type { ActionHandler } from "../generated/handlers.js";
import {
  FEEDS,
  feeds,
  MAX_DAYS,
  MAX_FEEDS,
  type FeedDefinition,
} from "../lib/feeds.js";
import { definitionFields } from "../lib/forms.js";

const MAX_NAME = 100;

const handler: ActionHandler<"actions.create"> = async (ctx) => {
  const values = parseForm(definitionFields, ctx.body);
  const name = values.name.trim();
  const { days, timeZone } = values;
  const errors: Record<string, string> = {};
  if (!name || name.length > MAX_NAME)
    errors.name = `Enter 1 to ${MAX_NAME} characters.`;
  if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS)
    errors.days = `Enter 1 to ${MAX_DAYS} days.`;
  try {
    startOfDayIn("2000-01-01", timeZone);
  } catch {
    errors.timeZone = "Enter a time zone such as Europe/Berlin.";
  }
  if ((await feeds(ctx.storage)).length >= MAX_FEEDS)
    errors.name = `Remove an export first. The limit is ${MAX_FEEDS}.`;
  if (Object.keys(errors).length) throw new FormError(errors);
  const feed: FeedDefinition = {
    id: crypto.randomUUID(),
    name,
    owner: ctx.userId,
    createdAt: ctx.now(),
    days,
    timeZone,
  };
  await ctx.storage.put(FEEDS, feed.id, { ...feed });
  const url = await ctx.links.url("feed", { subject: feed.id });
  return {
    message: `The export is ready. Its address, shown only now: ${url}`,
    feed: feed.id,
    url,
  };
};
export default handler;
