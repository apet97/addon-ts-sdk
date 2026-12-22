import assert from "node:assert/strict";
import { test } from "node:test";
import { startTwin } from "./twin.js";

interface Board {
  people: { userId: string; entries: number; seconds: number }[];
}

test("the board fills after the installation and follows an entry until it is deleted", async (t) => {
  const twin = await startTwin(t);
  const read = async () => {
    const { status, body } = await twin.call("/api/team-hours");
    assert.equal(status, 200, JSON.stringify(body));
    return (body as Board).people;
  };
  const eventually = async (check: (board: Board["people"]) => boolean) => {
    for (let poll = 0; poll < 100; poll++) {
      const board = await read();
      if (check(board)) return board;
      await new Promise((done) => setTimeout(done, 20));
    }
    throw new Error(`The board stayed at ${JSON.stringify(await read())}.`);
  };
  const before = await eventually((board) => board.length > 0);
  const { body: entry } = await twin.user("POST", "/time-entries", {
    start: "2026-11-02T09:00:00Z",
    end: "2026-11-02T10:30:00Z",
    description: "Work",
  });
  const total = (board: Board["people"]) =>
    board.reduce((sum, { seconds }) => sum + seconds, 0);
  await eventually((board) => total(board) === total(before) + 5400);
  await twin.user("DELETE", "/time-entries/" + entry.id);
  await eventually((board) => total(board) === total(before));
  assert.equal((await twin.anonymous("/api/team-hours")).status, 401);
});
