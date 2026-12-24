import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_APPROVER_LENGTH } from "../src/lib/approvers.js";
import { MAX_NOTE_LENGTH } from "../src/lib/link.js";
import { MAX_PAGES, PAGE_SIZE } from "../src/lib/requests.js";
import { DEFAULT_LINK_EXPIRY_SECONDS } from "@apet97/clockify-addon-sdk/define";
import { sql, sqlText } from "@apet97/clockify-addon-sdk/stores/sql";
import { bySubject, decide, settle, waiting } from "../src/lib/reviews.js";
import manifest from "../manifest.json" with { type: "json" };
import type { ApprovalsStandIn } from "./approvals-stand-in.js";
import { ACME, BETA, lab, stores } from "./lab.js";

const KICK_OFF = "00000000000000000000e001";
const BETA_WORK = "00000000000000000000e003";

async function only(links: Promise<ReadonlyMap<string, string>>) {
  const values = [...(await links).values()];
  assert.equal(values.length, 1);
  return values[0] ?? "";
}

async function opened(it: Awaited<ReturnType<typeof lab>>, clientId: string) {
  const row = (
    await it.db.run(
      sql(
        "SELECT subject FROM reviews WHERE client_id = ? AND phase = 'open'",
        [clientId],
      ),
    )
  ).at(0);
  const review = await bySubject(
    it.db,
    it.clock.workspaceId,
    sqlText(row?.subject, "subject"),
  );
  assert.ok(review?.phase === "open" && review.viewed);
  return { review, digest: review.viewed };
}

for (const store of stores) {
  test(`${store}: the approver sees the week of one client and approves it once`, async (t) => {
    const it = await lab(t, store);
    await it.deliver();
    assert.deepEqual(await it.phases(), [`${ACME}:open`]);
    const links = await it.links();
    assert.deepEqual([...links.keys()], ["Acme: Jane Doe"]);
    const link = links.get("Acme: Jane Doe") ?? "";
    const shell = await fetch(it.server.url + "/links/review");
    assert.equal(shell.status, 200);
    assert.match(await shell.text(), /data-addon-link/);
    const viewed = await it.view(link);
    assert.equal(viewed.status, 200);
    assert.equal(viewed.headers.get("cache-control"), "no-store");
    const content = await viewed.text();
    assert.match(content, /Kick-off &lt;b&gt;call&lt;\/b&gt;/);
    assert.match(content, /Acme &lt;site&gt;/);
    assert.match(content, /\(no description\)/);
    assert.match(content, /Total: 5:00/);
    // Clockify leaves the timer that runs on Site review out of the request.
    assert.doesNotMatch(content, /Beta work|Internal work|Site review|<b>call/);
    const decisions = await Promise.all([
      it.decide(link, { decision: "Approve", note: "Looks right." }),
      it.decide(link, { decision: "Approve", note: "Looks right." }),
    ]);
    assert.deepEqual(decisions.map(({ status }) => status).sort(), [200, 401]);
    assert.equal(
      (await it.decide(link, { decision: "Reject", note: "No." })).status,
      401,
    );
    assert.equal((await it.view(link)).status, 401);
    assert.deepEqual(it.standIn.patches, []);
    assert.equal(it.request.status.state, "PENDING");
    assert.deepEqual(await it.phases(), [`${ACME}:decided`]);
    assert.equal((await it.links()).size, 0);
    assert.match(
      await it.page("/components/reviews"),
      /Approved by Jane Doe on [^<]+\. Decision recorded, not applied: the timesheet has time that no approver checks: time for no client or for a client without an approver\. Or it has expenses, which no approver sees\. Approve or reject the request in Clockify\. Note: Looks right\./,
    );
    assert.deepEqual(await it.trail(), {
      prepared: 1,
      viewed: 1,
      approved: 1,
      "not-applied": 1,
    });
  });

  test(`${store}: the page lists the links as its table does, and what came of a decision above the decision`, async (t) => {
    const it = await lab(t, store, { beta: "Ben Roe", without: ["internal"] });
    await it.deliver();
    // The IDs are random. Give Beta the first one, and later all events one time and IDs in the order of their names.
    const first = sql(
      "SELECT review_id FROM reviews ORDER BY client_name DESC LIMIT 1",
    );
    const [beta] = await it.db.run(first);
    await it.db.run(
      sql("UPDATE audit SET review_id = '0' WHERE review_id = ?", [
        sqlText(beta?.review_id, "review_id"),
      ]),
    );
    await it.db.run(
      sql("UPDATE reviews SET review_id = '0' WHERE review_id = ?", [
        sqlText(beta?.review_id, "review_id"),
      ]),
    );
    const approvers = ["Acme: Jane Doe", "Beta: Ben Roe"];
    assert.deepEqual([...(await it.links()).keys()], approvers);
    for (const approver of approvers)
      assert.equal((await it.answer(approver, "Approve")).status, 200);
    await it.db.run(
      sql("UPDATE audit SET at = 0, audit_id = event || review_id"),
    );
    const page = await it.page("/components/reviews");
    assert.deepEqual(
      [...page.matchAll(/<li>[^<]+?: (Acme|Beta), [^<]+?: ([^<]+)<\/li>/g)].map(
        ([, client, said]) => `${client}: ${said}`,
      ),
      [
        "Acme: the decision is applied in Clockify.",
        "Beta: the decision is applied in Clockify.",
        "Acme: Approved by 1 of 2 clients; waiting for: Beta.",
        "Acme: Jane Doe approved.",
        "Beta: Ben Roe approved.",
        "Acme: Jane Doe opened the link.",
        "Beta: Ben Roe opened the link.",
        "Acme: prepared a link for Jane Doe.",
        "Beta: prepared a link for Ben Roe.",
      ],
    );
  });

  test(`${store}: two decisions that pass the page checks at the same time record one`, async (t) => {
    const it = await lab(t, store);
    await it.deliver();
    assert.equal((await it.view(await only(it.links()))).status, 200);
    const { review, digest } = await opened(it, ACME);
    const recorded = await Promise.all([
      decide(it.db, it.clock.workspaceId, Date.now(), review, {
        decision: "approved",
        note: "",
        digest,
      }),
      decide(it.db, it.clock.workspaceId, Date.now(), review, {
        decision: "rejected",
        note: "No.",
        digest,
      }),
    ]);
    assert.deepEqual([...recorded].sort(), ["complete", "gone"]);
    await settle(
      it.db,
      it.clock.workspaceId,
      Date.now(),
      review.requestId,
      "APPROVED",
      "forbidden",
    );
    const late = { decision: "approved", note: "", digest } as const;
    assert.equal(
      await decide(it.db, it.clock.workspaceId, Date.now(), review, late),
      "gone",
    );
    const outcomes = await it.db.run(sql("SELECT outcome FROM reviews"));
    assert.deepEqual(
      outcomes.map(({ outcome }) => outcome),
      ["forbidden"],
    );
    const { viewed, approved = 0, rejected = 0 } = await it.trail();
    assert.deepEqual(
      { viewed, decisions: approved + rejected },
      { viewed: 1, decisions: 1 },
    );
  });

  test(`${store}: with two clients, an approval waits for the other, a newer submission resets both, and the last approval applies APPROVED once`, async (t) => {
    const it = await lab(t, store, { beta: "Ben Roe", without: ["internal"] });
    await it.deliver();
    assert.equal((await it.answer("Acme: Jane Doe", "Approve")).status, 200);
    assert.deepEqual(it.standIn.patches, []);
    assert.deepEqual(await it.phases(), [`${ACME}:decided`, `${BETA}:open`]);
    const waiting = await it.page("/components/reviews");
    assert.match(
      waiting,
      /Approved by Jane Doe on [^<]+\. Approved by 1 of 2 clients; waiting for: Beta\./,
    );
    assert.match(
      waiting,
      /Acme, Other User, [^:<]+: Approved by 1 of 2 clients; waiting for: Beta\./,
    );
    await it.resubmit();
    assert.deepEqual(await it.phases(), [
      `${ACME}:superseded`,
      `${ACME}:open`,
      `${BETA}:superseded`,
      `${BETA}:open`,
    ]);
    assert.equal((await it.answer("Beta: Ben Roe", "Approve")).status, 200);
    assert.match(
      await it.page("/components/reviews"),
      /Approved by Ben Roe on [^<]+\. Approved by 1 of 2 clients; waiting for: Acme\./,
    );
    assert.deepEqual(it.standIn.patches, []);
    assert.equal(
      (await it.answer("Acme: Jane Doe", "Approve", "Fine.")).status,
      200,
    );
    assert.deepEqual(
      it.standIn.patches.map(({ body }) => body),
      [{ state: "APPROVED", note: "Fine." }],
    );
    assert.equal(it.request.status.state, "APPROVED");
    assert.deepEqual(await it.phases(), [
      `${ACME}:superseded`,
      `${ACME}:closed`,
      `${BETA}:superseded`,
      `${BETA}:closed`,
    ]);
    assert.deepEqual(await it.trail(), {
      prepared: 4,
      viewed: 3,
      approved: 3,
      waiting: 2,
      superseded: 2,
      applied: 2,
    });
  });

  test(`${store}: a rejection by either client applies REJECTED with its note and ends the other review`, async (t) => {
    for (const [approver, rejecter, ended] of [
      [undefined, "Acme: Jane Doe", BETA],
      ["Acme: Jane Doe", "Beta: Ben Roe", ACME],
    ] as const) {
      const it = await lab(t, store, {
        beta: "Ben Roe",
        without: ["internal"],
      });
      await it.deliver();
      const links = [...(await it.links()).values()];
      if (approver)
        assert.equal((await it.answer(approver, "Approve")).status, 200);
      assert.equal(
        (await it.answer(rejecter, "Reject", "Wrong project.")).status,
        200,
      );
      assert.deepEqual(
        it.standIn.patches.map(({ body }) => body),
        [{ state: "REJECTED", note: "Wrong project." }],
        rejecter,
      );
      assert.equal(it.request.status.state, "REJECTED");
      for (const link of links)
        assert.equal((await it.view(link)).status, 401, rejecter);
      assert.deepEqual(
        (await it.phases()).filter((phase) => phase.startsWith(ended)),
        [`${ended}:stopped`],
      );
      assert.match(
        await it.page("/components/reviews"),
        /: the review ended because (Acme|Beta) rejected the timesheet\./,
      );
      const { stopped, rejected, applied } = await it.trail();
      assert.deepEqual(
        { stopped, rejected, applied },
        {
          stopped: 1,
          rejected: 1,
          applied: 1,
        },
      );
    }
  });

  test(`${store}: time for no client leaves the decision to a manager, and a rejection stays after a change`, async (t) => {
    for (const decision of ["Approve", "Reject"] as const) {
      const it = await lab(t, store, { beta: "Ben Roe" });
      await it.deliver();
      const read: string[] = [];
      for (const label of decision === "Approve"
        ? ["Acme: Jane Doe", "Beta: Ben Roe"]
        : ["Acme: Jane Doe"]) {
        const answer = await it.answer(label, decision, "Checked.");
        assert.equal(answer.status, 200);
        read.push(((await answer.json()) as { message: string }).message);
      }
      // The first approval waits for the other client. The page does not say so, because it names no other client.
      if (decision === "Approve")
        assert.equal(
          read.shift(),
          "You approved the timesheet. You can close this page.",
        );
      assert.deepEqual(read, [
        `Your ${decision === "Approve" ? "approval" : "rejection"} is recorded, but it is not applied in Clockify. The managers of the workspace see this. You can close this page.`,
      ]);
      assert.deepEqual(it.standIn.patches, [], decision);
      assert.deepEqual(await it.phases(), [
        `${ACME}:decided`,
        `${BETA}:${decision === "Approve" ? "decided" : "stopped"}`,
      ]);
      const kickOff = it.state.entries.find(({ id }) => id === KICK_OFF);
      assert.ok(kickOff);
      kickOff.description = "Changed";
      assert.ok((await it.touch("TIME_ENTRY_UPDATED", KICK_OFF)).ok);
      assert.deepEqual(await it.phases(), [
        `${ACME}:${decision === "Approve" ? "changed" : "decided"}`,
        `${BETA}:${decision === "Approve" ? "decided" : "stopped"}`,
      ]);
      if (decision === "Reject")
        assert.match(
          await it.page("/components/reviews"),
          /Decision recorded, not applied: the timesheet has time that no approver checks/,
        );
    }
  });

  test(`${store}: two clients that decide at the same time complete the request once`, async (t) => {
    for (const acme of ["approved", "rejected"] as const) {
      const it = await lab(t, store, {
        beta: "Ben Roe",
        without: ["internal"],
      });
      await it.deliver();
      for (const link of (await it.links()).values())
        assert.equal((await it.view(link)).status, 200);
      const [first, second] = await Promise.all([
        opened(it, ACME),
        opened(it, BETA),
      ]);
      const results = await Promise.all([
        decide(it.db, it.clock.workspaceId, Date.now(), first.review, {
          decision: acme,
          note: "No.",
          digest: first.digest,
        }),
        decide(it.db, it.clock.workspaceId, Date.now(), second.review, {
          decision: "approved",
          note: "",
          digest: second.digest,
        }),
      ]);
      if (acme === "approved") {
        assert.deepEqual([...results].sort(), ["complete", "waiting"]);
        for (const { review } of [first, second])
          await waiting(it.db, it.clock.workspaceId, Date.now(), review);
        assert.equal((await it.trail()).waiting, undefined);
        const stale = {
          decision: "rejected",
          note: "No.",
          digest: first.digest,
        } as const;
        assert.equal(
          await decide(
            it.db,
            it.clock.workspaceId,
            Date.now(),
            first.review,
            stale,
          ),
          "gone",
        );
      } else
        assert.ok(
          results[0] === "complete" && results[1] !== "complete",
          results.join(),
        );
      assert.deepEqual(await it.phases(), [
        `${ACME}:decided`,
        `${BETA}:${acme === "approved" ? "decided" : "stopped"}`,
      ]);
    }
  });

  for (const cause of ["is longer than the search bound", "comes in part"])
    test(`${store}: a pending list that ${cause} records and closes nothing`, async (t) => {
      const it = await lab(t, store, { without: ["beta", "internal"] });
      await it.deliver();
      const link = await only(it.links());
      assert.equal((await it.view(link)).status, 200);
      if (cause === "comes in part") it.standIn.cut = "/approval-requests";
      else
        it.state.approvals.unshift(
          ...Array.from({ length: MAX_PAGES * PAGE_SIZE }, (_, index) => ({
            ...it.request,
            id: "f" + index.toString(16).padStart(23, "0"),
            status: {
              ...it.request.status,
              updatedAt: "2027-01-01T00:00:00Z",
            },
          })),
        );
      const logged = t.mock.method(console, "error", () => {});
      const decided = await it.decide(link, { decision: "Approve", note: "" });
      assert.equal(decided.status, 500);
      await assert.rejects(
        it.deliver("APPROVAL_REQUEST_STATUS_UPDATED", undefined, {
          state: "APPROVED",
        }),
        /returned 5\d\d/,
      );
      const unknown = `Clockify did not list every pending approval request. The add-on reads at most ${MAX_PAGES * PAGE_SIZE}.`;
      assert.equal(
        logged.mock.calls.filter(({ arguments: [line] }) =>
          String(line).includes(unknown),
        ).length,
        2,
      );
      assert.deepEqual(await it.phases(), [`${ACME}:open`]);
      assert.deepEqual(it.standIn.patches, []);
      assert.deepEqual(await it.trail(), { prepared: 1, viewed: 1 });
    });

  test(`${store}: with 2,000 people who submit a week, a new timesheet is on the first page and an old one is found`, async (t) => {
    const it = await lab(t, store, { without: ["beta", "internal"] });
    const others = (updatedAt: string) =>
      Array.from({ length: 1_999 }, (_, index) => ({
        ...it.request,
        id: "f" + index.toString(16).padStart(23, "0"),
        status: { ...it.request.status, updatedAt },
      }));
    it.state.approvals.unshift(...others("2026-01-01T00:00:00Z"));
    await it.deliver();
    assert.equal(it.standIn.reads, 1);
    it.state.approvals.splice(0, 1_999, ...others("2027-01-01T00:00:00Z"));
    it.standIn.reads = 0;
    assert.equal((await it.view(await only(it.links()))).status, 200);
    assert.equal(it.standIn.reads, 10);
  });

  test(`${store}: a request that moves to an earlier page while the add-on reads the list keeps its review`, async (t) => {
    const it = await lab(t, store, { without: ["beta", "internal"] });
    await it.deliver();
    const link = await only(it.links());
    // The request is the first one of the second page until somebody decides one of the first page.
    const newer = Array.from({ length: PAGE_SIZE }, (_, index) => ({
      ...it.request,
      id: "f" + index.toString(16).padStart(23, "0"),
      status: { ...it.request.status, updatedAt: "2027-01-01T00:00:00Z" },
    }));
    it.state.approvals.unshift(...newer);
    it.standIn.turned = () => {
      it.standIn.turned = undefined;
      const [decided] = newer;
      assert.ok(decided);
      decided.status.state = "APPROVED";
    };
    assert.equal((await it.view(link)).status, 200);
    assert.deepEqual(await it.phases(), [`${ACME}:open`]);
  });

  test(`${store}: a rejection needs a note, and a decision covers the entries that the approver saw`, async (t) => {
    const it = await lab(t, store, { without: ["beta", "internal"] });
    await it.deliver();
    const link = await only(it.links());
    assert.equal((await it.view(link)).status, 200);
    for (const [body, errors] of [
      [{ note: "" }, { decision: "Select one option." }],
      [
        { decision: "Reject", note: "  " },
        { note: "Enter the reason for the rejection." },
      ],
      [
        { decision: "Reject", note: "x".repeat(MAX_NOTE_LENGTH + 1) },
        { note: `Enter at most ${MAX_NOTE_LENGTH} characters.` },
      ],
    ] as const) {
      const refused = await it.decide(link, body);
      assert.equal(refused.status, 400);
      assert.deepEqual(await refused.json(), { errors });
    }
    const kickOff = it.state.entries.find(({ id }) => id === KICK_OFF);
    assert.ok(kickOff);
    kickOff.description = "Kick-off call and notes";
    const stale = await it.decide(link, {
      decision: "Reject",
      note: "Too many hours.",
    });
    assert.equal(stale.status, 400);
    assert.deepEqual(await stale.json(), {
      errors: {
        decision:
          "The entries changed after you opened this page. Reload the page and check them again.",
      },
    });
    assert.match(await (await it.view(link)).text(), /Kick-off call and notes/);
    const rejected = await it.decide(link, {
      decision: "Reject",
      note: "Too many hours.",
    });
    assert.equal(rejected.status, 200);
    assert.deepEqual(await rejected.json(), {
      message: "You rejected the timesheet. You can close this page.",
    });
    assert.ok(manifest.scopes.includes("APPROVAL_WRITE"));
    assert.deepEqual(it.standIn.patches, [
      {
        path: `${new URL(it.clock.backendUrl).pathname}/workspaces/${it.clock.workspaceId}/approval-requests/${it.request.id}`,
        body: { state: "REJECTED", note: "Too many hours." },
      },
    ]);
    assert.deepEqual(await it.phases(), [`${ACME}:closed`]);
    assert.deepEqual(
      { state: it.request.status.state, note: it.request.status.note },
      { state: "REJECTED", note: "Too many hours." },
    );
    const page = await it.page("/components/reviews");
    assert.match(page, /Jane Doe rejected: Too many hours\./);
    assert.match(page, /the decision is applied in Clockify\./);
    assert.deepEqual(await it.trail(), {
      prepared: 1,
      viewed: 2,
      rejected: 1,
      applied: 1,
    });
  });

  for (const now of ["2026-12-17T23:59:30Z", "2026-12-18T00:00:30Z"])
    test(`${store}: a link stops working after expiry, renewal, a newer submission, an end in Clockify and removal, at ${now}`, async (t) => {
      const it = await lab(t, store, { now });
      await it.deliver();
      const first = await only(it.links());
      t.mock.timers.enable({
        apis: ["Date"],
        now: Date.now() + (DEFAULT_LINK_EXPIRY_SECONDS + 60) * 1000,
      });
      assert.equal((await it.view(first)).status, 401);
      assert.match(
        await it.page("/components/reviews"),
        /The link expired on /,
      );
      const renewed = await it.action("/actions/renew");
      assert.deepEqual(renewed.body, {
        message: "Made 1 new link. Copy it from the page.",
      });
      t.mock.timers.reset();
      const second = await only(it.links());
      assert.equal((await it.view(first)).status, 401);
      assert.equal((await it.view(second)).status, 200);
      await it.resubmit();
      assert.equal((await it.view(second)).status, 401);
      assert.deepEqual(await it.phases(), [
        `${ACME}:superseded`,
        `${ACME}:open`,
      ]);
      const third = await only(it.links());
      it.request.status.state = "APPROVED";
      assert.equal((await it.view(third)).status, 401);
      assert.deepEqual(await it.phases(), [
        `${ACME}:superseded`,
        `${ACME}:closed`,
      ]);
      assert.match(
        await it.page("/components/reviews"),
        /no longer pending in Clockify/,
      );
      await it.resubmit();
      const fourth = await only(it.links());
      assert.ok((await it.clock.sendLifecycle("DELETED")).ok);
      assert.equal((await it.view(fourth)).status, 401);
      for (const table of ["approvers", "reviews", "audit"] as const)
        assert.equal(await it.count(table), 0, table);
    });

  test(`${store}: the audit trail names the manager who made a new link`, async (t) => {
    const it = await lab(t, store);
    await it.deliver();
    await it.db.run(sql("UPDATE reviews SET expires_at = 0"));
    const renewed = await it.clock.sendFromComponent("/actions/renew", {
      method: "POST",
      body: {},
      role: "admin",
    });
    assert.equal(renewed.status, 200);
    const { users } = it.clock.state as unknown as {
      users: { name: string; email: string }[];
    };
    const manager = users.find(({ name }) => name === "Local admin")!;
    // Clockify lists the users by email. This is the last one, so a list without its end would not name the manager.
    manager.email = "zoe@example.com";
    assert.match(
      await it.page("/components/reviews"),
      /: Local admin made a new link\./,
    );
    users.splice(users.indexOf(manager), 1);
    assert.match(
      await it.page("/components/reviews"),
      /: Someone who left the workspace made a new link\./,
    );
  });

  test(`${store}: duplicate, repeated and late deliveries change nothing twice`, async (t) => {
    const it = await lab(t, store);
    await it.deliver("NEW_APPROVAL_REQUEST", "first");
    await it.deliver("NEW_APPROVAL_REQUEST", "first");
    await it.deliver("APPROVAL_REQUEST_STATUS_UPDATED");
    assert.deepEqual(await it.phases(), [`${ACME}:open`]);
    it.request.status.state = "WITHDRAWN_SUBMISSION";
    await it.deliver("APPROVAL_REQUEST_STATUS_UPDATED");
    await it.deliver("NEW_APPROVAL_REQUEST", "late", { state: "PENDING" });
    assert.deepEqual(await it.phases(), [`${ACME}:closed`]);
    assert.deepEqual(await it.trail(), { prepared: 1, closed: 1 });
    assert.match(
      await it.page("/components/reviews"),
      /The request is withdrawn by its owner in Clockify\./,
    );
  });

  test(`${store}: a change to decided entries asks the approver again`, async (t) => {
    const it = await lab(t, store);
    await it.deliver();
    const link = await only(it.links());
    assert.equal((await it.view(link)).status, 200);
    assert.equal(
      (await it.decide(link, { decision: "Approve", note: "" })).status,
      200,
    );
    assert.ok((await it.touch("TIME_ENTRY_UPDATED", KICK_OFF)).ok);
    assert.deepEqual(await it.phases(), [`${ACME}:decided`]);
    const kickOff = it.state.entries.find(({ id }) => id === KICK_OFF);
    assert.ok(kickOff);
    kickOff.description = null;
    assert.ok((await it.touch("TIME_ENTRY_UPDATED", KICK_OFF)).ok);
    assert.ok((await it.touch("TIME_ENTRY_UPDATED", KICK_OFF)).ok);
    assert.deepEqual(await it.phases(), [`${ACME}:changed`]);
    assert.match(
      await it.page("/components/reviews"),
      /the entries changed after that/,
    );
    assert.equal((await it.action("/actions/renew")).status, 200);
    const again = await only(it.links());
    assert.notEqual(again, link);
    assert.equal((await it.view(again)).status, 200);
    assert.equal(
      (await it.decide(again, { decision: "Approve", note: "" })).status,
      200,
    );
    assert.deepEqual(await it.phases(), [`${ACME}:decided`]);
    assert.deepEqual(await it.trail(), {
      prepared: 1,
      viewed: 2,
      approved: 2,
      "not-applied": 2,
      changed: 1,
      renewed: 1,
    });
  });

  test(`${store}: a review ends while its client has no time, opens again with it, and the last one completes the request`, async (t) => {
    const it = await lab(t, store, { beta: "Ben Roe", without: ["internal"] });
    await it.deliver();
    const beta = it.state.entries.find(({ id }) => id === BETA_WORK);
    const site = it.state.entries.find(({ id }) => id === KICK_OFF);
    assert.ok(beta && site);
    const { projectId } = beta;
    beta.projectId = site.projectId;
    assert.ok((await it.touch("TIME_ENTRY_UPDATED", BETA_WORK)).ok);
    assert.deepEqual(await it.phases(), [`${ACME}:open`, `${BETA}:stopped`]);
    beta.projectId = projectId;
    assert.ok((await it.touch("TIME_ENTRY_UPDATED", BETA_WORK)).ok);
    assert.deepEqual(await it.phases(), [`${ACME}:open`, `${BETA}:open`]);
    assert.equal((await it.answer("Acme: Jane Doe", "Approve")).status, 200);
    assert.deepEqual(it.standIn.patches, []);
    it.state.entries.splice(it.state.entries.indexOf(beta), 1);
    await Promise.all(
      Array.from({ length: 3 }, () => it.touch("TIME_ENTRY_UPDATED", KICK_OFF)),
    );
    assert.deepEqual(
      it.standIn.patches.map(({ body }) => body),
      [{ state: "APPROVED", note: "" }],
    );
    assert.deepEqual(await it.phases(), [`${ACME}:closed`, `${BETA}:stopped`]);
    const { prepared, removed, applied } = await it.trail();
    assert.deepEqual(
      { prepared, removed, applied },
      { prepared: 3, removed: 2, applied: 1 },
    );
  });

  test(`${store}: a decision that Clockify does not take stays recorded with the reason`, async (t) => {
    const cases: readonly [
      string,
      { readonly withoutScope?: string },
      ApprovalsStandIn["interrupt"],
      string,
      RegExp,
    ][] = [
      [
        "applied",
        {},
        undefined,
        "closed",
        /the decision is applied in Clockify\./,
      ],
      [
        "no scope",
        { withoutScope: "APPROVAL_WRITE" },
        undefined,
        "decided",
        /Decision recorded, not applied: the add-on has no permission to change approval requests\./,
      ],
      [
        "no role",
        {},
        () => 403,
        "decided",
        /Decision recorded, not applied: the add-on has no permission/,
      ],
      [
        "gone",
        {},
        () => 404,
        "decided",
        /Decision recorded, not applied: the request no longer exists in Clockify\./,
      ],
      [
        "withdrawn meanwhile",
        {},
        (approval) => {
          approval.status.state = "WITHDRAWN_SUBMISSION";
          return undefined;
        },
        "decided",
        /Decision recorded, not applied: the request is no longer pending in Clockify/,
      ],
      [
        "refused",
        {},
        () => 409,
        "decided",
        /Decision recorded, not applied: Clockify refused it\./,
      ],
      [
        "no answer",
        {},
        () => 503,
        "decided",
        /Decision recorded, not applied: Clockify did not confirm it\./,
      ],
      [
        "approved meanwhile",
        {},
        (approval) => {
          approval.status.state = "APPROVED";
          return undefined;
        },
        "closed",
        /the decision is applied in Clockify\./,
      ],
    ];
    for (const [name, options, interrupt, phase, shown] of cases) {
      const it = await lab(t, store, {
        without: ["beta", "internal"],
        ...options,
      });
      await it.deliver();
      const link = await only(it.links());
      assert.equal((await it.view(link)).status, 200, name);
      it.standIn.interrupt = interrupt;
      const decided = await it.decide(link, { decision: "Approve", note: "" });
      assert.equal(decided.status, 200, name);
      const recorded = (but: string) =>
        `Your approval is recorded, but ${but}. The managers of the workspace see this. You can close this page.`;
      assert.deepEqual(
        await decided.json(),
        {
          message:
            phase === "closed"
              ? "You approved the timesheet. You can close this page."
              : name === "no answer"
                ? recorded("Clockify has not confirmed it")
                : recorded("it is not applied in Clockify"),
        },
        name,
      );
      assert.deepEqual(await it.phases(), [`${ACME}:${phase}`], name);
      assert.match(await it.page("/components/reviews"), shown, name);
      if (phase === "decided") continue;
      // The event of the change comes before the answer in the emulator. After the answer, or again, it adds nothing.
      await it.deliver("APPROVAL_REQUEST_STATUS_UPDATED");
      assert.deepEqual(
        await it.trail(),
        { prepared: 1, viewed: 1, approved: 1, applied: 1 },
        name,
      );
    }
  });

  test(`${store}: an approver gets an answer when Clockify asks for a longer pause than a person waits`, async (t) => {
    const it = await lab(t, store, { without: ["beta", "internal"] });
    await it.deliver();
    it.clock.inject({
      kind: "clockify-429",
      operation: "approvals.updateStatus",
      retryAfter: 30,
      remaining: 1,
    });
    const began = performance.now();
    const decided = await it.answer("Acme: Jane Doe", "Approve");
    assert.deepEqual(await decided.json(), {
      message:
        "Your approval is recorded, but Clockify has not confirmed it. The managers of the workspace see this. You can close this page.",
    });
    assert.ok(performance.now() - began < 10_000);
    assert.equal(it.request.status.state, "PENDING");
  });

  test(`${store}: an approver whose rejection comes after a manager's approval reads that it is not applied`, async (t) => {
    const it = await lab(t, store, { without: ["beta", "internal"] });
    await it.deliver();
    it.standIn.interrupt = (approval) => {
      approval.status.state = "APPROVED";
      return undefined;
    };
    const rejected = await it.answer("Acme: Jane Doe", "Reject", "Too long.");
    assert.equal(rejected.status, 200);
    assert.deepEqual(await rejected.json(), {
      message:
        "Your rejection is recorded, but it is not applied in Clockify. The managers of the workspace see this. You can close this page.",
    });
    assert.equal(it.request.status.state, "APPROVED");
    assert.match(
      await it.page("/components/reviews"),
      /Decision recorded, not applied: the request is no longer pending in Clockify/,
    );
  });

  test(`${store}: without an answer, the event of the request confirms the decision when it names the decided state and the entries did not change`, async (t) => {
    for (const [state, changed, event] of [
      ["APPROVED", false, "applied"],
      ["APPROVED", true, "closed"],
      ["REJECTED", false, "closed"],
    ] as const) {
      const it = await lab(t, store, { without: ["beta", "internal"] });
      await it.deliver();
      it.standIn.interrupt = () => 503;
      assert.equal((await it.answer("Acme: Jane Doe", "Approve")).status, 200);
      if (changed) {
        const kickOff = it.state.entries.find(({ id }) => id === KICK_OFF);
        assert.ok(kickOff);
        kickOff.description = "Changed";
        assert.ok((await it.touch("TIME_ENTRY_UPDATED", KICK_OFF)).ok);
      }
      const name = `${state}, ${changed ? "changed" : "decided"}`;
      assert.deepEqual(
        await it.phases(),
        [`${ACME}:${changed ? "changed" : "decided"}`],
        name,
      );
      it.request.status.state = state;
      await it.deliver("APPROVAL_REQUEST_STATUS_UPDATED");
      assert.deepEqual(await it.phases(), [`${ACME}:closed`], name);
      assert.deepEqual(
        await it.trail(),
        {
          prepared: 1,
          viewed: 1,
          approved: 1,
          "not-applied": 1,
          ...(changed && { changed: 1 }),
          [event]: 1,
        },
        name,
      );
    }
  });

  test(`${store}: a new timesheet is read once, and again only when the clients of a request changed`, async (t) => {
    const it = await lab(t, store, { beta: "Ben Roe", without: ["beta"] });
    await it.deliver();
    assert.deepEqual(await it.phases(), [`${ACME}:open`]);
    assert.equal(it.standIn.reads, 1);
  });

  test(`${store}: the reviews page shows its times in the profile's zone when the token names none, and names the zone`, async (t) => {
    const it = await lab(t, store);
    await it.deliver();
    const { users } = it.clock.state as unknown as {
      users: { settings: { timeZone: string } }[];
    };
    for (const [timeZone, shown] of [
      ["Asia/Tokyo", /The link works until [^.<]* GMT\+9\./],
      ["UTC", /The link works until [^.<]* UTC\./],
    ] as const) {
      for (const user of users) user.settings.timeZone = timeZone;
      assert.match(await it.page("/components/reviews"), shown, timeZone);
    }
  });

  test(`${store}: the settings page names one approver for each client`, async (t) => {
    const it = await lab(t, store);
    const html = await it.page("/settings");
    const { clients } = it.clock.state as unknown as {
      clients: { id: string }[];
    };
    assert.deepEqual(
      [...html.matchAll(/id="approvers-client-(\w+)"/g)]
        .map(([, id]) => id)
        .toSorted(),
      clients.map(({ id }) => id).toSorted(),
    );
    assert.match(
      html,
      new RegExp(`<label for="approvers-client-${ACME}">Acme</label>`),
    );
    assert.match(
      html,
      new RegExp(`id="approvers-client-${ACME}"[^>]* value="Jane Doe"`),
    );
    assert.match(
      html,
      new RegExp(`id="approvers-client-${BETA}"[^>]* value=""`),
    );
    const long = await it.action("/actions/save", {
      [`client-${ACME}`]: "x".repeat(MAX_APPROVER_LENGTH + 1),
    });
    assert.equal(long.status, 400);
    assert.deepEqual(long.body, {
      errors: {
        [`client-${ACME}`]: `Enter at most ${MAX_APPROVER_LENGTH} characters.`,
      },
    });
    const cleared = await it.action("/actions/save", {
      [`client-${ACME}`]: "",
      [`client-${BETA}`]: "Ben Roe",
    });
    assert.deepEqual(cleared.body, { message: "Saved 1 approver." });
    await it.deliver();
    assert.deepEqual(await it.phases(), [`${BETA}:open`]);
  });

  test(`${store}: each of 1,000 clients can get an approver`, async (t) => {
    const it = await lab(t, store);
    const { clients } = it.clock.state as unknown as {
      clients: { id: string; name: string }[];
    };
    const [client] = clients;
    assert.ok(client);
    for (let index = clients.length; index < 1_000; index++)
      clients.push({
        ...client,
        id: "f" + index.toString(16).padStart(23, "0"),
        name: `Client ${index}`,
      });
    const fields = [
      ...(await it.page("/settings")).matchAll(/id="approvers-(client-\w+)"/g),
    ].map(([, id = ""]) => [id, "Jane Doe"]);
    assert.equal(fields.length, 1_000);
    const saved = await it.action("/actions/save", Object.fromEntries(fields));
    assert.deepEqual(saved.body, { message: "Saved 1000 approvers." });
  });

  test(`${store}: the settings page never shows a list of clients that comes in part as the whole list`, async (t) => {
    const it = await lab(t, store);
    t.mock.method(console, "error", () => {});
    it.standIn.cut = "/clients";
    assert.equal((await it.clock.sendComponent("/settings")).status, 500);
    delete it.standIn.cut;
    assert.match(await it.page("/settings"), /value="Jane Doe"/);
  });
}
