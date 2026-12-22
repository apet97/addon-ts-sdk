import { expect, it } from "vitest";
import { pagesCheck } from "../../create-clockify-addon/src/page-load.mjs";

const visit = (name: string, requests: number, broke?: string) => ({
  name,
  // A call to an outside service is no request to Clockify.
  calls: [
    ...Array.from({ length: requests }, () => ({ operation: "timeEntries.listForUser" })),
    { outside: "hooks.example" },
  ],
  ...(broke && { broke }),
});

it("warns about each page that asks Clockify about once for each person", () => {
  const { status, message } = pagesCheck([
    visit("GET /components/report", 361),
    visit("GET /views/half", 150),
    visit("GET /components/panel", 149),
  ]);
  expect(status).toBe("warn");
  expect(message).toMatch(
    /: GET \/components\/report \(361 requests, at least 7 seconds\), GET \/views\/half \(150 requests, at least 3 seconds\)\.$/,
  );
});

it("fails a page that opens with a few people and breaks with 300", () => {
  const reason = "500 too many SQL variables";
  const { status, message } = pagesCheck([
    visit("GET /components/names", 4, reason),
    visit("GET /components/report", 361),
  ]);
  expect(status).toBe("fail");
  expect(message).toContain(`break with 300: GET /components/names (${reason}).`);
  expect(message).toContain("GET /components/report (361 requests, at least 7 seconds)");
});

it("passes pages with few requests, and skips an add-on that has none", () => {
  expect(pagesCheck([visit("GET /components/panel", 12)])).toMatchObject({ status: "pass" });
  expect(pagesCheck([])).toMatchObject({ status: "skip" });
});
