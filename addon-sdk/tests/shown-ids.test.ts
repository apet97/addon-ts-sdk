import { describe, expect, it } from "vitest";
import { component, defineAddon, listAll } from "../src/define";
import { checkInvariants, formatInvariantReport, INVARIANT_NAMES } from "../src/testing";
import { checkShowsIds, pageWithIds, shownIds } from "../src/testing/shown-ids";

const ANA = "5ee000000000000000000001";
const SITE = "5ee00000000000000000a001";
const ENTRY = "5ee00000000000000000e001";
const state = {
  users: [{ id: ANA, name: "Ana" }],
  projects: [
    { id: SITE, name: "Site" },
    { id: "5ee00000000000000000a002", name: "" },
    { id: "5ee00000000000000000a003", name: "Depot" },
    { id: "5ee00000000000000000a004", name: "Depot" },
    { id: "5ee00000000000000000a005", name: "Ana" },
  ],
  entries: [{ id: ENTRY, description: "Call" }],
};

describe("the IDs that a page shows", () => {
  it.each([
    ["in a cell", `<td>${SITE}</td>`, ["project Site"]],
    ["in a sentence", `<p>Made by user ${ANA}, for ${SITE}.</p>`, ["person Ana", "project Site"]],
    ["behind a tag whose attribute has a >", `<p title="a > b">${ANA}</p>`, ["person Ana"]],
  ])("finds one %s", (_where, html, found) => {
    expect(shownIds(html, state)).toEqual(found);
  });

  it.each([
    ["the value of an option", `<option value="${SITE}">Site</option>`],
    ["the value of a field", `<input name="id" value="${SITE}">`],
    ["what a person typed", `<textarea name="projects">${SITE}</textarea>`],
    ["the address of a link", `<a href='/projects/${SITE}'>Site</a>`],
    ["the page's script", `<script>const id = "${SITE}";</script>`],
    ["a comment", `<!-- The project's ID is ${SITE}. -->`],
    ["the ID of an entry, which has no name", `<td>${ENTRY}</td>`],
    ["the ID of a record without a name", `<td>5ee00000000000000000a002</td>`],
    ["the ID that tells two with one name apart", "<td>Depot (5ee00000000000000000a004)</td>"],
    ["a longer number that contains the ID", `<td>${SITE}ff</td>`],
    ["an email address that holds the ID", `<td>Ana (${ANA}@example.com)</td>`],
  ])("leaves out %s", (_what, html) => {
    expect(shownIds(html, state)).toEqual([]);
  });

  it("names the page, three of the records and what helps", () => {
    const users = ["Ana", "Ben", "Cem", "Dia", "Eva"].map((name, i) => ({
      id: `${ANA.slice(0, -1)}${i}`,
      name,
    }));
    const page = (count: number) =>
      pageWithIds(
        new Map([
          ["/", "<p>Welcome</p>"],
          [
            "/people",
            users
              .slice(0, count)
              .map(({ id }) => `<td>${id}</td>`)
              .join(""),
          ],
        ]),
        { users },
      );
    expect(page(0)).toBeUndefined();
    expect(page(1)).toBe(
      "The page /people shows the ID of person Ana. Show the name, or give the reason for the ID in showsIds.",
    );
    expect(page(3)).toMatch(/of person Ana, person Ben, person Cem\. Show/);
    expect(page(5)).toMatch(/of person Ana, person Ben, person Cem and 2 more\. Show/);
  });

  it("refuses a reason for a path that is no page, and one without words", () => {
    expect(() =>
      checkShowsIds({ "/setting": "The form asks for an ID." }, ["/settings", "/people"]),
    ).toThrow(
      "showsIds names /setting, which is no page of the add-on. Its pages: /settings, /people.",
    );
    expect(() => checkShowsIds({ "/settings": "The form asks for an ID." }, [])).toThrow(
      "Its pages: none.",
    );
    expect(() => checkShowsIds({ "/settings": " " }, ["/settings"])).toThrow(
      "showsIds needs a reason in words for /settings.",
    );
    expect(() =>
      checkShowsIds({ "/settings": "The form asks for an ID." }, ["/settings"]),
    ).not.toThrow();
  });
});

/** An add-on whose page lists everybody. It reads the names of the people with this status. */
const board = (status: "ALL" | "ACTIVE") =>
  defineAddon({
    key: "board",
    name: "Board",
    baseUrl: "https://board.example",
    store: "sqlite",
    components: {
      people: component.sidebar({
        label: "People",
        uses: ["users.list"],
        async handler(ctx) {
          const read = (which: "ALL" | "ACTIVE") =>
            listAll(ctx.clockify.users.list, { status: which, "include-roles": false });
          const names = new Map((await read(status)).map(({ id, name }) => [id, name]));
          const rows = (await read("ALL")).map(({ id }) => `<p>${names.get(id) ?? id}</p>`);
          return new Response(rows.join(""), { headers: { "content-type": "text/html" } });
        },
      }),
    },
  });

describe("the rule of checkInvariants about shown IDs", { timeout: 120_000 }, () => {
  const suite = {
    invariants: [],
    steps: [{ name: "nothing happens", run() {} }],
    length: 1,
    runs: 3,
  };

  it("fails a page with the ID of a person who left, and passes one with the name", async () => {
    const report = await checkInvariants({ addon: board("ACTIVE"), ...suite });
    expect(report.failures[0]?.invariant, formatInvariantReport(report)).toBe(INVARIANT_NAMES);
    expect(report.failures[0]?.message).toContain(
      "The page /components/people shows the ID of person ",
    );
    const named = await checkInvariants({ addon: board("ALL"), ...suite });
    expect(named.ok, formatInvariantReport(named)).toBe(true);
  });

  it("passes a page that shows IDs for a reason, and reports the reason", async () => {
    const reason = "Only the ID tells two people with one name apart";
    const report = await checkInvariants({
      addon: board("ACTIVE"),
      ...suite,
      showsIds: { "/components/people": reason },
    });
    expect(report.ok, formatInvariantReport(report)).toBe(true);
    expect(report.leftOut).toContainEqual({ name: "names on /components/people", reason });
  });
});
