import assert from "node:assert/strict";
import { test } from "node:test";
import { fromForm } from "../src/lib/settings.js";

/** The settings form keeps the ticked people and refuses an export address that is not https on a public host. */
async function checkSettingsForm(read: typeof fromForm) {
  for (const address of [
    "http://payroll.example.com/batches",
    "https://10.0.0.1/batches",
  ])
    assert.ok("error" in read({ destination: address }), address);
  assert.deepEqual(
    read({
      destination: " https://payroll.example.com/batches ",
      "manager-m": true,
      "payroll-p": true,
      "payroll-q": false,
    }),
    {
      managers: ["m"],
      payroll: ["p"],
      destination: "https://payroll.example.com/batches",
    },
  );
}

test("the settings form refuses an export address that is not https on a public host", () =>
  checkSettingsForm(fromForm));
