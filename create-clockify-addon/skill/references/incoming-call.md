# Take a call from another system

Use this when a service outside Clockify must tell the add-on something at once: the webhook of a CRM, a shop, Stripe or GitHub, a form service, or a Slack command. The service posts to a URL that an admin copies into its settings. When the service cannot call a URL, read it from a job: `outside-service.md`.

Declare a link with `feed` and `submit`. An action makes the URL with `ctx.links.url("deals", { subject: "crm" })` and shows it once, as `actions.connect` here must do.

```json
{
  "links": {
    "deals": {
      "feed": true,
      "submit": true
    }
  },
  "components": {
    "crm": {
      "type": "sidebar",
      "accessLevel": "ADMINS",
      "actions": {
        "connect": {}
      }
    }
  },
  "jobs": {
    "project": {
      "uses": ["projects.list", "projects.create"]
    }
  }
}
```

`src/handlers/links.<id>.submit.ts` gets the call:

```ts
import { HttpError } from "@apet97/clockify-addon-sdk/define";
import type { LinkSubmitHandler } from "../generated/handlers.js";

/** The parts of the call that the add-on uses, or undefined for a call that is not about a won deal. */
function wonDeal(body: unknown) {
  if (typeof body !== "object" || body === null) return;
  const { id, name, stage } = body as Record<string, unknown>;
  if (stage !== "won") return;
  if (typeof id !== "number" || typeof name !== "string" || !name.trim())
    throw new HttpError(400, "A won deal needs an id and a name.");
  return { id, name: name.trim() };
}

const handler: LinkSubmitHandler<"links.deals.submit"> = async (ctx) => {
  const deal = wonDeal(ctx.body);
  if (!deal) return { ok: true };
  // The ID of the deal names the run, so a call that comes twice does not start two runs at a time.
  const started = await ctx.jobs.start("project", {
    subjectId: `deal-${deal.id}`,
    data: deal,
  });
  // Without a 2xx the sender calls again later.
  if (started.status === "refused" && started.reason !== "already-running")
    throw new HttpError(503, "The add-on is busy. Send this again.");
  return { ok: true };
};
export default handler;
```

## Rules

- **The URL is the credential.** Only a call with the `key` in it, or with `Authorization: Bearer <key>`, reaches the handler. Every other call answers 401. The URL has no end. A new URL for the same `subject` replaces it, and `ctx.links.revoke` stops it. Use one `subject` for each sender. Do not store the URL or log it.
- **Answer fast, and work in a job.** A sender waits a few seconds, for Slack 3, and calls again when it gets no 2xx. It can also send the same call twice. So make the job safe to repeat for the same record (`background-job.md`). `--check` refuses a create in the submit handler itself (`E_BARE_WRITE`). A run that has ended starts again with the data of its first start.
- **Check the body.** `ctx.body` is the parsed JSON, or the text of any other body. A Slack command and many forms send fields: `new URLSearchParams(String(ctx.body)).get("text")`.
- **The answer** goes back to the sender as JSON, so a Slack command shows `{ text: "Timer started." }`.
- **A GET** goes to `src/handlers/links.<id>.ts`. Return `json({ ok: true })` there, or what the service wants to see when it checks the URL.
- **Not for people.** A person fills in a form on a page link: `link-page.md`. The sign-in page of a service (OAuth) cannot send a person back to the add-on. Let the admin paste a token of the service into a `secret` field: `outside-service.md`.

## Test it

`twin.open(url, body)` sends JSON to the URL. For another body or header, use `twin.anonymous`:

```ts
const url = new URL(link);
const { status } = await twin.anonymous(url.pathname + url.search, {
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ command: "/clock", text: "in" }).toString(),
});
```
