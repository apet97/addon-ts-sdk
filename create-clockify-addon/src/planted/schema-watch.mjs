// Loaded into each test process of a planted-bug run of a PostgreSQL project. It writes down each schema that a test
// makes. The run kills a test that has noticed its bug or takes too long, and such a test drops nothing.
import { appendFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const file = process.env.CLOCKIFY_PLANTED_SCHEMAS;
/** Only a schema that was not there before: this statement fails for another one. */
const creates = /^\s*CREATE\s+SCHEMA\s+(?:"([^"]+)"|([a-z_][\w$]*))\s*;?\s*$/i;

function clientOf() {
  try {
    return createRequire(join(process.cwd(), "package.json"))("pg").Client;
  } catch (error) {
    if (error.code !== "MODULE_NOT_FOUND") throw error;
  }
}

const Client = file && clientOf();
if (Client) {
  const { query } = Client.prototype;
  Client.prototype.query = function (statement, ...rest) {
    const text = typeof statement === "string" ? statement : statement?.text;
    const [, quoted, plain] = creates.exec(text ?? "") ?? [];
    const name = quoted ?? plain?.toLowerCase();
    if (!name) return query.call(this, statement, ...rest);
    const made = () => appendFileSync(file, JSON.stringify(name) + "\n");
    // A pool gives a function, and a client that a test holds itself gives a promise.
    const done = rest.at(-1);
    if (typeof done !== "function")
      return query.call(this, statement, ...rest).then((result) => {
        made();
        return result;
      });
    return query.call(
      this,
      statement,
      ...rest.slice(0, -1),
      (error, result) => {
        if (!error) made();
        done(error, result);
      },
    );
  };
}
