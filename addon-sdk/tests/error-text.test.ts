import { describe, expect, it } from "vitest";
import { reportedText } from "../src/testing/error-text";

describe("the text of an error that the add-on reported", () => {
  it.each([
    ["no cause", new Error("boom"), "boom"],
    ["a cause", new Error("outer", { cause: new Error("inner") }), "outer Caused by: inner"],
    ["null as its cause", new Error("boom", { cause: null }), "boom"],
    [
      "a cause with null as its cause",
      new Error("outer", { cause: new Error("inner", { cause: null }) }),
      "outer Caused by: inner",
    ],
  ])("comes for one with %s", (_what, error, expected) => {
    expect(reportedText(error)).toBe(expected);
  });
});
