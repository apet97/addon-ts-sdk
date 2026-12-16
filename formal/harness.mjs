import { register } from "tsx/cjs/api";
import { createRequire } from "node:module";
import { isDeepStrictEqual } from "node:util";

register();
export const requireSource = createRequire(import.meta.url);

export function source(path) {
  return requireSource("../addon-sdk/src/" + path + ".ts");
}

export function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

export function* schedules(...lanes) {
  if (lanes.every((lane) => !lane.length)) {
    yield [];
    return;
  }
  for (const [index, lane] of lanes.entries()) {
    if (!lane.length) continue;
    const remaining = lanes.with(index, lane.slice(1));
    for (const suffix of schedules(...remaining)) yield [lane[0], ...suffix];
  }
}

export class Report {
  properties = new Map();
  bounds = {};
  count(name) {
    this.bounds[name] = (this.bounds[name] ?? 0) + 1;
  }

  observe(name) {
    const row = this.properties.get(name) ?? {
      name,
      status: "pass",
      observations: 0,
    };
    this.properties.set(name, row);
    row.observations++;
    return row;
  }

  equal(name, steps, actual, expected) {
    const row = this.observe(name);
    if (isDeepStrictEqual(actual, expected)) return;
    if (!row.steps || steps.length < row.steps.length) {
      Object.assign(row, {
        status: "fail",
        steps: [...steps],
        actual,
        expected,
      });
    }
  }
}
