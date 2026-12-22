import { describe, expect, it } from "vitest";
import { compileSpec } from "../../create-clockify-addon/src/compile.mjs";
import { decisionsOf, renderDecisions } from "../../create-clockify-addon/src/decisions.mjs";

/** Questions that a part of the spec asks, or such a part and a word of the request. */
const base = {
  specVersion: 2,
  key: "draft",
  name: "Draft",
  description: "The first draft of an add-on.",
  runtime: "node",
  store: "sqlite",
  // The plan that has each operation, so no draft here fails for its plan.
  minimalSubscriptionPlan: "ENTERPRISE",
};
const job = (uses: readonly string[]) => ({ jobs: { check: { every: "hour", uses } } });
const service = (parts: object) => ({
  outside: { mail: { address: { typedBy: "ADMINS" }, ...parts } },
});
const sends = service({ sends: ["the name of a project and its hours"] });

const states = (request: string, spec: object) =>
  decisionsOf({ ...base, ...spec }, compileSpec({ ...base, ...spec }), request);
const asked = (request: string, spec: object) =>
  states(request, spec)
    .filter(({ open }) => open)
    .map(({ point }) => point.id);

type Draft = readonly [request: string, spec: object];
const cases: readonly (readonly [
  id: string,
  raises: readonly (readonly [...draft: Draft, because: string])[],
  silent: readonly Draft[],
])[] = [
  [
    "delivery.lostAnswer",
    [
      // The request has no word for a message.
      [
        "Warn the manager before a project passes its limit.",
        { ...job(["reports.summary"]), ...sends },
        "`jobs.check` runs; the add-on sends data to `outside.mail`.",
      ],
      [
        "Send the hours of each week by e-mail.",
        job(["reports.summary"]),
        '`jobs.check` runs; the request says "e-mail".',
      ],
    ],
    [
      ["Warn the manager before a project passes its limit.", job(["reports.summary"])],
      // This service gets the login for a read, and no message.
      [
        "Copy the time of another tool into Clockify.",
        {
          ...job(["timeEntries.createForUser"]),
          ...service({ sends: ["the login of the admin"], reads: ["the time of each person"] }),
        },
      ],
    ],
  ],
];

describe("the questions that change the result", () => {
  it.each(cases)(
    "asks %s where the request leaves it open, and nowhere else",
    (id, raises, silent) => {
      for (const [request, spec, because] of raises) {
        const state = states(request, spec).find(({ point }) => point.id === id)!;
        expect(state.open, request).toBe(true);
        // What a person reads: the question, why it is asked, the example and what each option does to it.
        const text = renderDecisions([state]);
        expect(text).toContain(`### \`${id}\`: ${state.point.question}`);
        expect(text).toContain(`Asked because ${because}`);
        expect(text).toContain(`Example: ${state.point.scene}`);
        for (const option of state.point.options)
          expect(text).toContain(`- \`${option.id}\`: ${option.label} ${option.example}`);
      }
      for (const [request, spec] of silent) expect(asked(request, spec), request).not.toContain(id);
    },
  );
});
