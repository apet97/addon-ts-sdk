# Send to a service that answers 200 for a failure

Some services answer 200 for a failure too and name it in the body: the Slack Web API with `"ok": false`, a GraphQL API with `errors`. Without `readAnswer`, such an answer counts as `delivered`: nobody gets the message, and nothing says so. `npm run verify` rejects a message to the Slack Web API without it (`E_ANSWER_UNREAD`). For another service, read in its documentation how it answers a failure.

A direct message in Slack goes only through this API. Declare `"slack": { "address": { "url": "https://slack.com/api" }, "sends": ["…"] }`, and keep the token of the Slack app in `ctx.secrets`. This function says what an answer means:

{{handler slack jobs.greet answer}}

In the loop of the job in `send-message.md`, the message to Slack is:

{{handler slack jobs.greet message}}

Slack documents no way to drop a repeated message, so with `send-again` a lost answer can bring it twice. An action that calls such a service with `ctx.outside.<id>.fetch()` reads the body itself, because `ok` of a `Response` is true for each 2xx answer.
