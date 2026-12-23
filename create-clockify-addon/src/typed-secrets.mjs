/** Whether the add-on keeps the secrets that a person types into its forms out of its tables and its pages. */
import { tableTexts } from "./cleanup.mjs";

const id = "secrets.stored";

/**
 * Watch what becomes of `typed`, the text that the checks write into each field for a secret, in the tables of `db`.
 * `shown` holds the requests for a page whose answer had it.
 */
export function watchSecrets(db, typed, shown) {
  /** The field of each form, with its name and whether the add-on ever took its secret. */
  const fields = new Map();
  const inPlain = new Set();
  return {
    /** Look at the tables right after a form was sent, because the next one may replace what this one stored. */
    async sent(form, ok) {
      const secrets = form.fields.filter(({ kind }) => kind === "password");
      if (!db || !secrets.length) return;
      for (const { name } of secrets) {
        const key = `${form.id} ${name} of ${form.action}`;
        fields.set(key, {
          name: `${name} of ${form.action}`,
          taken: ok || Boolean(fields.get(key)?.taken),
        });
      }
      for (const [table, text] of await tableTexts(db))
        if (text.includes(typed)) inPlain.add(table);
    },
    /** The verdict, or none when no page asks for a secret. */
    check() {
      if (!fields.size) return undefined;
      const namesOf = (some) =>
        [...new Set(some.map(({ name }) => name))].join(", ");
      const all = [...fields.values()];
      const refused = all.filter(({ taken }) => !taken);
      if (shown.size)
        return {
          id,
          status: "fail",
          message: `A secret that a person types (${namesOf(all)}) is on a page again, so everybody who can open the page can read it: ${[...shown].join(", ")}. Show only whether there is one, with set: true of its secret field.`,
        };
      if (inPlain.size)
        return {
          id,
          status: "fail",
          message: `A secret that a person types (${namesOf(all)}) is stored in plain text in ${[...inPlain].join(", ")}. Keep it with ctx.secrets.put(name, value), read it with ctx.secrets.get(name), and take it out of the table.`,
        };
      return refused.length
        ? {
            id,
            status: "warn",
            message: `Not checked: the add-on did not accept an example secret in ${namesOf(refused)}. Check that it keeps the secret with ctx.secrets and in no table.`,
          }
        : {
            id,
            status: "pass",
            message: `No page and no table holds a typed secret in plain text (${namesOf(all)}).`,
          };
    },
  };
}
