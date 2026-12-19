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
`summaryGroup` names the report grouping. A money line's `unit` is `money`, its value in minor units of its currency.
[`src/lib/measure.ts`](src/lib/measure.ts) answers a feed's query from the summary report, and
[`src/lib/serialize.ts`](src/lib/serialize.ts) writes the same lines as JSON or CSV.

## What a feed guarantees

- **Money always carries its currency.** Amounts come only from Clockify's per-currency lists. Each money value is one
  line per currency, and no total adds two currencies together. Amounts are in minor units, rounded once.
- **Unknown stays unknown.** A value Clockify hides from the caller (`hidden`), does not report (`not-reported`) or
  reports without a currency (`missing-currency`) has status `unknown`, `null` in JSON and an empty cell in CSV, with
  the reason. It is never `0`.
- **Totals are Clockify's totals.** The total lines come from the report's totals, not from adding rows, so they match
  a direct report for the same period, filters and time zone.
- **The admin's access, checked at every pull.** A pull first reads the workspace roster. If the admin who defined
  the feed is no longer an active admin or owner, the feed answers 403 and serves nothing. A revoked or replaced URL
  answers 401. Uninstall deletes every definition and credential.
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
   every metric (each money metric from the report run with its own `amountShown`), grouped by nothing, by project,
   or by project then user, with each row's names from the report's groups, and every CSV column equal to the JSON
   field. The twin has no summary recording for the other groupings, so they aren't compared.
2. currencies never mix in a total or a row (every second currency is checked in each row as well as in the totals)
3. an unknown value is never served as a number
4. a revoked feed or an owner without admin access serves nothing
5. uninstall leaves no rows and no working feed

[`tests/planted.test.ts`](tests/planted.test.ts) plants bugs in a copy of `src` and shows that each breaks an
invariant: skipping the owner's access check, serving hidden amounts as 0, labelling every amount with one currency,
a report range that drops the last day, rows that read money from the time report's group instead of their own
measure's, and seven changes to the JSON envelope, the columns, the units and the reasons.
[`tests/feeds.test.ts`](tests/feeds.test.ts) checks the page and the action answers, with six planted changes.

## Output coverage

| Output                   | Field                                                      | Compared with                                                                                                                                                  | Where                                 | Planted                                                                        |
| ------------------------ | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------ |
| Feed JSON                | field set                                                  | exactly `feed, layout, query, metrics, columns, lines`                                                                                                         | same-answer invariant                 | —                                                                              |
|                          | `feed.id`, `feed.name`                                     | the feed the admin created and its name                                                                                                                        | same-answer invariant                 | ID as name                                                                     |
|                          | `layout`                                                   | 2                                                                                                                                                              | same-answer invariant                 | old layout                                                                     |
|                          | `query`                                                    | the scenario's metrics, grouping, period and project filter                                                                                                    | same-answer invariant                 | grouping dropped                                                               |
|                          | `metrics`                                                  | `SEMANTIC_CATALOG` of the SDK                                                                                                                                  | same-answer invariant                 | metric relabelled                                                              |
|                          | `columns`, CSV header                                      | the README's column order for the grouping                                                                                                                     | same-answer invariant                 | value before currency                                                          |
| Feed line (JSON and CSV) | field set                                                  | the columns                                                                                                                                                    | same-answer invariant                 | —                                                                              |
|                          | `level`, dimension IDs and `_name`                         | the direct report's groups and names                                                                                                                           | same-answer invariant                 | —                                                                              |
|                          | `metric`, `currency`, `value`, `status`                    | the direct report's totals and groups, per measure and currency, in the feed's zone; entries sit either side of local midnight at both range ends in each zone | same-answer and currencies invariants | one currency; money from the time report; last day dropped; report read in UTC |
|                          | `unit`                                                     | the SDK catalog's unit                                                                                                                                         | same-answer invariant                 | duration in hours                                                              |
|                          | `reasons`                                                  | empty when known; `hidden` or `missing-currency` when unknown                                                                                                  | same-answer and unknown invariants    | reasons dropped; hidden as 0                                                   |
|                          | every CSV cell                                             | the JSON field, as CSV writes it                                                                                                                               | same-answer invariant                 | —                                                                              |
| Access                   | status of each pull                                        | revoked, rotated, owner's role                                                                                                                                 | access invariant                      | access check skipped                                                           |
| Feeds page               | ID, name, metrics, grouping, period, time zone, defined by | the definition the admin sent                                                                                                                                  | `feeds.test.ts`                       | period, definer, grouping                                                      |
| Create, rotate, revoke   | `message`, `feed`, `url`, `rotated`, `revoked`             | the URL that serves, and the old one that answers 401                                                                                                          | `feeds.test.ts`                       | other URL; rotation not done; revoke of nothing                                |

```sh
npm run verify   # types, spec, lint, format and all tests
npm run ready    # Marketplace readiness audit
npx create-clockify-addon --host --offline --screenshots shots
```
