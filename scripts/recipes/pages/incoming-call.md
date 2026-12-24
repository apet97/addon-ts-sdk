# Take a call from another system

Use this when a service outside Clockify must tell the add-on something at once: the webhook of a CRM, a shop, Stripe or GitHub, a form service, or a Slack command. The service posts to a URL that an admin copies into its settings. When the service cannot call a URL, read it from a job: `outside-service.md`.

Declare a link with `feed` and `submit`. An action makes the URL with `ctx.links.url("deals", { subject: "crm" })` and shows it once, as `actions.connect` here must do.

{{json incoming}}

`src/handlers/links.<id>.submit.ts` gets the call:

{{handler incoming links.deals.submit}}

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
