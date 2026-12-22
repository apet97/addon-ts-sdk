import { expect, it } from "vitest";
import { readyNotes } from "./readiness-notes";
import { readinessTimeoutMs } from "./readiness-projects";

it(
  "fails a page and a mail that show a name from Clockify as markup",
  async () => {
    const [right, page, attribute, mail] = await Promise.all([
      readyNotes(),
      readyNotes(
        ["form, html }", "form, html, unsafeHtml }"],
        [
          "html`<ul>${rows.map((row) => html`<li title=",
          'unsafeHtml(`<b>${String(rows[0]?.client_name ?? "")}</b>`), html`<ul>${rows.map((row) => html`<li title=',
        ],
      ),
      readyNotes(
        ["form, html }", "form, html, unsafeHtml }"],
        [
          'title="${String(row.client_name)}"',
          'title="${unsafeHtml(String(row.client_name).replaceAll("<", "&lt;"))}"',
        ],
      ),
      readyNotes(
        ["html: html`<ul>${rows", "html: `<ul>${rows"],
        ["</ul>`.value", "</ul>`"],
        [
          "=> html`<li>${String(row.client_name)}: ${String(row.text)}</li>`",
          "=> `<li>${String(row.client_name)}: ${String(row.text)}</li>`",
        ],
      ),
    ]);
    expect(right.report.checks.filter(({ status }) => status === "fail")).toEqual([]);
    expect(right.found("names.escaped")?.status).toBe("pass");
    for (const { found } of [page, attribute])
      expect(found("names.escaped")).toMatchObject({
        status: "fail",
        message: expect.stringContaining(
          "each value, and keep unsafeHtml for HTML of your own: GET /components/panel.",
        ),
      });
    expect(mail.found("names.escaped")).toMatchObject({
      status: "fail",
      message: expect.stringContaining("the message to POST /messages."),
    });
  },
  readinessTimeoutMs,
);
