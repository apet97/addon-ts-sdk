# Data feeds

An admin defines a data set in a Reports tab and gets a URL that Excel, Power BI or another tool can refresh on a
schedule. The URL serves JSON or CSV, can be rotated or revoked, and serves only while the admin who defined it is still
an admin. Pull only: the add-on never sends data anywhere. `create-clockify-addon` generated it from
[`addon.spec.json`](addon.spec.json).

## How it is built

Everything that is infrastructure comes from the SDKs; the add-on holds only the feed's business rules.

| Need                                                                  | Where it comes from                                                                                                 |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Revocable pull URL with a credential, routing, no-store headers       | `"feed": true` link in the spec (`@apet97/clockify-addon-sdk/define` links): `ctx.links.url` and `ctx.links.revoke` |
| Feed definitions confined to the installation, deleted at uninstall   | `ctx.storage`                                                                                                       |
| Request pacing and 429 handling                                       | the SDK's per-workspace request budget                                                                              |
| Report requests, currency-safe amount parsing, rounding, paging users | `@apet97/clockify115-sdk` `reports`, `report-query` (`reportAmounts`), `domain` (`roundMinorUnits`), `iter`         |
| Twin, faults, signed requests                                         | `@apet97/clockify115-testkit`                                                                                       |

The metrics are the SDK's semantic data layer: `SEMANTIC_CATALOG` of `@apet97/clockify115-sdk/semantic` (`entries`,
`duration`, `billableDuration`, `earned`, `cost`, `profit`), with the same names, units, currency and unknown rules as
report queries, sync mirrors and other add-ons. The app keeps no catalog of its own: each metric's `summary` descriptor
says which summary report (`amountShown`) and which field of its totals and groups carry it, and each dimension's
`summaryGroup` names the report grouping. The catalog's unit `money` becomes `hundredths` in the lines.
[`src/lib/measure.ts`](src/lib/measure.ts) answers a feed's query from the summary report, and
[`src/lib/serialize.ts`](src/lib/serialize.ts) writes the same lines as JSON or CSV.

## What a feed guarantees

- **BASIC is the lowest plan of the add-on**, because a feed can cover up to 366 days. Measured: a FREE workspace refuses
  a report over 40 days. The exact limit, 31 days, is from Clockify's documentation.
- **Money always carries its currency.** Amounts come only from Clockify's per-currency lists. Each money value is one
  line per currency, and no total adds two currencies together. The `unit` of a money line is `hundredths`: `20000` with
  the currency `USD` is 200.00 USD. Divide by 100 to get the amount. Each amount is rounded once.
- **Unknown stays unknown.** A value Clockify hides from the caller (`hidden`), does not report (`not-reported`) or
  reports without a currency (`missing-currency`) has status `unknown`, `null` in JSON and an empty cell in CSV, with
  the reason. It is never `0`.
- **Totals are Clockify's totals.** The total lines come from the report's totals, not from adding rows, so they match
  a direct report for the same period, filters and time zone.
- **An entry belongs to the period in which it starts**, with its whole duration, also when it ends after the period.
- **What Clockify's summary report leaves out.** It gives no number of entries and no billable time per group, so
  `entries` and `billableDuration` have a number in the total lines and are `not-reported` in every row. The create
  form says so, and in the JSON `metrics.<name>.summary.groupInstead` names the source that has the number per group. A
  period without entries has no totals at all, so its total lines are `unknown` too, not `0`. A money value that
  Clockify reports as an empty list has status `none`.
- **All or nothing.** When Clockify fails or limits one of a feed's reports, the pull answers 503 without any data, not
  a part of it. `Retry-After` names the pause that Clockify asked for, or 30 seconds. A pull that comes earlier first
  waits for that pause.
- **The admin's access, checked at every pull.** A pull first reads the workspace roster. If the admin who defined
  the feed is no longer an active admin or owner, the feed answers 403 and serves nothing. A revoked or replaced URL
  answers 401. Uninstall deletes every definition and credential.
- **An admin chooses by name.** The form lists every project, client and person, also archived projects and people who
  left, because their time is in the reports. Of two projects with one name it adds the client, and of two people the
  email address. The feed keeps the IDs, so a new name changes nothing.
- **The add-on asks for read scopes only.** `REPORTS_READ` is for the data and `USER_READ` for the admin's access and the
  names of people. `PROJECT_READ` and `CLIENT_READ` are only for the lists in the form.
- **Stable columns.** `level, <dimension>, <dimension>_name…, metric, unit, currency, value, status, reasons`. The
  columns depend only on the grouping, so a scheduled refresh does not break when a second currency appears. CSV text
  cells that start with `=`, `+`, `-`, `@`, tab or carriage return get a leading apostrophe.

Add `format=json` or `format=csv` to the URL to override the feed's default format. A client that cannot keep a secret
in the URL can send the `key` value as `Authorization: Bearer <key>` instead.

## Invariants

[`tests/invariants.ts`](tests/invariants.ts) declares the business invariants with `defineInvariants` of
`@apet97/clockify-addon-sdk/testing`, and `checkInvariants` runs them as seeded property tests against the Clockify
twin, with random rotations, revocations and roster changes, and rewritten reports (amounts hidden, currencies
missing, a second currency):

1. the feed and a direct report (`reportQuery` of the SDK) give the same answer: every total, and every row line for
   every metric (each money metric from the report run with its own `amountShown`), in each of the six groupings, with
   each row's names from the report's groups, and every CSV column equal to the JSON field
2. currencies never mix in a total or a row (every second currency is checked in each row as well as in the totals)
3. an unknown value is never served as a number
4. a revoked feed or an owner without admin access serves nothing
5. uninstall leaves no rows and no working feed

[`tests/planted.json`](tests/planted.json) lists bugs. `npm run planted` plants each in a copy of the app and fails when no test
notices it: skipping the owner's access check, serving hidden amounts as 0, labelling every amount with one currency,
a report range that drops the last day, a report read in UTC, rows that read money from the time report's group
instead of their own measure's, a feed that ignores its project, client or user filter, eight changes to the
JSON envelope, the default format, the columns, the units and the reasons, and eight to the page and the action answers.
[`tests/feeds.test.ts`](tests/feeds.test.ts) checks the page and the action answers.
[`tests/independent.test.ts`](tests/independent.test.ts) checks the promises above from the outside, with expected
numbers worked out by hand. It also starts a timer: a feed leaves it out, as Clockify's summary report does (recorded).

## Output coverage

| Output                   | Field                                                      | Compared with                                                                                                                                                  | Where                                 | Planted                                                                        |
| ------------------------ | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------ |
| Feed JSON                | field set                                                  | exactly `feed, layout, query, metrics, columns, lines`                                                                                                         | same-answer invariant                 | —                                                                              |
|                          | `feed.id`, `feed.name`                                     | the feed the admin created and its name                                                                                                                        | same-answer invariant                 | ID as name                                                                     |
|                          | `layout`                                                   | 3                                                                                                                                                              | same-answer invariant                 | old layout                                                                     |
|                          | `query`                                                    | the scenario's metrics, grouping, period and project, client and user filters                                                                                  | same-answer invariant                 | grouping dropped                                                               |
|                          | `metrics`                                                  | `SEMANTIC_CATALOG` of the SDK                                                                                                                                  | same-answer invariant                 | metric relabelled                                                              |
|                          | `columns`, CSV header                                      | the README's column order for the grouping                                                                                                                     | same-answer invariant                 | value before currency                                                          |
| Feed line (JSON and CSV) | field set                                                  | the columns                                                                                                                                                    | same-answer invariant                 | —                                                                              |
|                          | `level`, dimension IDs and `_name`                         | the direct report's groups and names                                                                                                                           | same-answer invariant                 | —                                                                              |
|                          | `metric`, `currency`, `value`, `status`                    | the direct report's totals and groups, per measure and currency, in the feed's zone; entries sit either side of local midnight at both range ends in each zone | same-answer and currencies invariants | one currency; money from the time report; last day dropped; report read in UTC |
|                          | `unit`                                                     | the SDK catalog's unit, `hundredths` for money                                                                                                                 | same-answer invariant                 | duration in hours                                                              |
|                          | `reasons`                                                  | empty when known; `hidden` or `missing-currency` when unknown                                                                                                  | same-answer and unknown invariants    | reasons dropped; hidden as 0                                                   |
|                          | every CSV cell                                             | the JSON field, as CSV writes it                                                                                                                               | same-answer invariant                 | —                                                                              |
| Access                   | status of each pull                                        | revoked, rotated, owner's role                                                                                                                                 | access invariant                      | access check skipped                                                           |
| Feeds page               | ID, name, metrics, grouping, period, time zone, defined by | the definition the admin sent                                                                                                                                  | `feeds.test.ts`                       | period, definer, grouping                                                      |
| Create form              | the projects, clients and people to choose from            | the names in the twin, with the client or the email address where two have one name                                                                            | `feeds.test.ts`                       | —                                                                              |
| Create, rotate, revoke   | `message`, `feed`, `url`, `rotated`, `revoked`             | the URL that serves, and the old one that answers 401                                                                                                          | `feeds.test.ts`                       | other URL; rotation not done; revoke of nothing                                |

## Input coverage

Every input the app's `src` reads, the values the tests give it, and the planted change that ignores it and must
fail. Each value changes an output: a feed that ignored the input would answer differently from the oracle.

| Input                                                                                                                                  | Values varied                                                                                                                                                                                     | Where                                          | Planted                                                |
| -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------ |
| Form `name`                                                                                                                            | `Feed`, `Billing feed`                                                                                                                                                                            | same-answer invariant, `feeds.test.ts`         | ID as name                                             |
| Form `metrics`                                                                                                                         | a random subset of the six catalog metrics per seed                                                                                                                                               | same-answer invariant                          | money from the time report; metric relabelled          |
| Form `by`                                                                                                                              | each of the six groupings                                                                                                                                                                         | same-answer invariant                          | grouping dropped                                       |
| Form `range`, `days`                                                                                                                   | fixed in the runs; last 7 days                                                                                                                                                                    | invariants; rolling period in `feeds.test.ts`  | —                                                      |
| Form `from`, `through`                                                                                                                 | random 3 to 10 day ranges                                                                                                                                                                         | same-answer invariant                          | last day dropped                                       |
| Form `timeZone`                                                                                                                        | UTC, Europe/Belgrade, America/New_York, entries either side of local midnight                                                                                                                     | same-answer invariant                          | report read in UTC                                     |
| Form `projects`                                                                                                                        | none or a random subset of the three projects                                                                                                                                                     | same-answer invariant                          | project filter ignored                                 |
| Form `clients`                                                                                                                         | one of two clients on seeds 1, 4, 7…                                                                                                                                                              | same-answer invariant                          | client filter ignored; client and user filters ignored |
| Form `users`                                                                                                                           | one of two users on seeds 2, 5, 8…                                                                                                                                                                | same-answer invariant                          | user filter ignored                                    |
| Form `format` (default)                                                                                                                | `json` or `csv` per seed, pulled without `format=`                                                                                                                                                | same-answer invariant                          | one format whatever its default                        |
| URL `format=`                                                                                                                          | `json`, `csv`, `xlsx` (400)                                                                                                                                                                       | invariants, `feeds.test.ts`                    | —                                                      |
| Viewer's `timezone` claim, or the profile's zone without it                                                                            | Asia/Tokyo, or none with Pacific/Auckland in the profile: the create form's suggested zone                                                                                                        | `feeds.test.ts`                                | UTC suggested to every viewer                          |
| Summary report totals and groups (`entriesCount`, `totalTime`, `totalBillableTime`, `duration`, `amounts` per currency, `_id`, `name`) | the twin's report on random entries (billable or not, rates 0 to 123.45/h, cost rates, two users, three projects on two clients); rewritten with a second currency, hidden amounts or no currency | same-answer, currencies and unknown invariants | one currency; hidden as 0; first currency only per row |
| Roster `status`, `roles` of the feed's owner                                                                                           | a second admin who defined the feed: active or not, admin or not                                                                                                                                  | access invariant                               | access check skipped                                   |
| The defining admin (`ctx.userId`)                                                                                                      | the owner, or a second admin                                                                                                                                                                      | access invariant, `feeds.test.ts` (Defined by) | the viewer named as definer                            |
| Lists of projects, clients and people: `id`, `name`, `clientId`, `email`                                                               | three projects with one name, for two clients and for none; an archived project; 302 people, two with one name; no clients                                                                        | `feeds.test.ts`                                | —                                                      |

```sh
npm run verify   # types, spec, lint, format and all tests
npm run ready    # Marketplace readiness audit
npx create-clockify-addon --host --screenshots shots
```
