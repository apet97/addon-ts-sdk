import {
  forEachRecord,
  listAll,
  type DeliveryResult,
} from "@apet97/clockify-addon-sdk/define";
import type { JobHandler } from "../generated/handlers.js";

/** One record for each message. `result` is what ctx.deliver said last: show its reason on a page. */
type Message = {
  service: "mail" | "hook";
  text: string;
  result?: DeliveryResult;
};
const DAY_MS = 86_400_000;

const handler: JobHandler<"jobs.summary"> = async (ctx) => {
  const day = new Date(ctx.now()).toISOString().slice(0, 10);
  // The first run of a day stores its messages, and the mail last: when it is there, all are.
  if (!(await ctx.storage.get("messages", day + "-mail"))) {
    const people = (await listAll(ctx.clockify.users.list)).length;
    const text = `${people} people on ${day}`;
    if (await ctx.secrets.get("hook"))
      await ctx.storage.put("messages", day + "-hook", {
        service: "hook",
        text,
      });
    await ctx.storage.put("messages", day + "-mail", { service: "mail", text });
  }
  // Every run goes through the messages that are not final, so one that had to wait still arrives.
  const open: string[] = [];
  let after = new Date(ctx.now() - 30 * DAY_MS).toISOString().slice(0, 10);
  // list gives 100 messages at a time, so read until no more follow.
  for (;;) {
    const page = await ctx.storage.list<Message>("messages", { after });
    for (const { key, value } of page.items)
      if (!value.result || value.result.status === "waiting") open.push(key);
    if (!page.next) break;
    after = page.next;
  }
  // An error at one message does not stop the others.
  await forEachRecord(open, async (key) => {
    // A person can change the message or the address while the job sends, so each send reads both again.
    const message = await ctx.storage.get<Message>("messages", key);
    if (!message) return;
    const { service, text } = message.value;
    const id = "summary-" + key;
    const { MAIL_API_KEY, MAIL_TO } = ctx.outside.mail.variables;
    const address = await ctx.secrets.get("hook");
    let sent: DeliveryResult | undefined;
    if (service === "mail")
      // A path continues the declared address: MAIL_API_URL + "/messages". "" adds nothing.
      sent = await ctx.deliver("mail", {
        id,
        to: "/messages",
        headers: { authorization: `Bearer ${MAIL_API_KEY}` },
        body: { to: MAIL_TO, text },
      });
    else if (address)
      // A typed address is given whole, as it is saved now.
      sent = await ctx.deliver("hook", { id, to: address, body: { text } });
    if (sent)
      await ctx.storage.put(
        "messages",
        key,
        { ...message.value, result: sent },
        { expectedRevision: message.revision },
      );
  });
};
export default handler;
