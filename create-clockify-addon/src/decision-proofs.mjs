import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { parse, tokens } from "./code.mjs";
import { loadTypeScript } from "./project-tools.mjs";
import { settingFields } from "./setting-advice.mjs";

/**
 * Recorded answers that no rule, step or test can prove wrong, because none of them names the record that tells the
 * answers apart. An add-on that does something else then passes every check.
 */

const currencies = new Set(Intl.supportedValuesOf("currency"));

/** Whether the tests set a number setting to 0: its start value, a value that is written, or one of a list. */
function hasZero(code, { settings }) {
  const fields = (settings?.kind === "managed" ? settingFields(settings) : [])
    .map(({ field }) => field)
    .filter(({ type }) => type === "NUMBER");
  const names = ["value", ...fields.map(({ id }) => id.replace(/\W/g, "\\$&"))];
  return (
    fields.some(({ value }) => Number(value) === 0) ||
    new RegExp(
      `\\b(?:${names.join("|")})["']?\\s*[:=]\\s*0(?![.\\w])|\\[(?:[^\\[\\]()]*,)?\\s*0\\s*,|\\[[^\\[\\]()]*,\\s*0\\s*\\]`,
    ).test(code)
  );
}

/**
 * For each decision the record that tells its answers apart, and how the code of a test names one. The code comes as
 * its tokens, one on each line and without comments, so a pattern has \s* between two of them. `except` are the
 * answers that a test can try without a word about them: a rule that adds up every record of the workspace expects the
 * breaks too. `choices` are the answers that need another record. A decision without a line here depends on the add-on, so nothing is said about it.
 */
const records = {
  "period.timeZone": {
    needs: "a day in a time zone other than UTC",
    except: ["instants", "fixed"],
    named:
      /[Tt]imeZone(?!\s*:\s*"UTC")|\b(?:startOfDayIn|dayWindow|dayIn|localPeriod)\b/,
  },
  "period.weekStart": {
    needs: "a week that starts on another day",
    except: ["no-weeks"],
    named: /[Ww]eek(?!Start\s*:\s*"MONDAY")|[Mm]onday|[Ss]unday|SUNDAY/,
  },
  "period.runningTimers": {
    needs: "an entry that still runs",
    named:
      /[Tt]imer(?!s?\s*\()|TIMER|[Rr]unning|\bend\s*(?::|[!=]==?)\s*null\b|\bend\s*:[^,;{}|]*\?[^,;{}|]*\bnull\b|\bend\s*(?:&&|\?)\s*\{|\bend\s*\?\?|!\s*(?:\w+\s*\??\.\s*)*end\b|listInProgress|timeEntrySteps/,
  },
  "period.entryTypes": {
    needs: "a break, a holiday or time off",
    except: ["all"],
    named: /"(?:BREAK|HOLIDAY|TIME_OFF)"|[!=]==?\s*"REGULAR"/,
  },
  "period.rounding": {
    needs: "an entry whose time the rounding changes",
    except: ["exact"],
    named: /(?<!Math\s*\.\s*)[Rr]ound(?!trip)/,
  },
  "period.billable": {
    needs: "an entry that is not billable",
    except: ["all"],
    named: /\bbillable\b(?!["']?\s*:\s*true\b)|[Nn]on[Bb]illable|NON_BILLABLE/,
  },
  "people.viewers": {
    needs: "a person who may not see all of it",
    except: ["admins", "recipients", "everyone"],
    named: /\brole|_MANAGER\b|\bMEMBER\b/,
    // The access level ADMINS of a page lets an admin in, so only the code can refuse one.
    choices: {
      owner: {
        needs: "an admin, who may not see it",
        named: /["'`](?:admin|ADMIN)["'`]/,
      },
    },
  },
  "people.inactiveUsers": {
    needs: "a deactivated person",
    except: ["included"],
    named: /INACTIVE|[Dd]eactivat/,
  },
  "money.amount": {
    needs: "work with a price and a cost",
    except: ["none"],
    named: /[Aa]mount|\b\w*[Rr]ates?\b|[Cc]ost|[Pp]rofit/,
  },
  "money.currency": {
    needs: "amounts in two currencies",
    except: ["none", "single"],
    named: (code) =>
      new Set(
        [...code.matchAll(/["'`]([A-Z]{3})["'`]/g)]
          .map(([, word]) => word)
          .filter((word) => currencies.has(word)),
      ).size > 1,
  },
  "money.rateSince": {
    needs: "logged time from before a new rate, and the `since` of that rate",
    // The whole word is a name or a key. In the title of a test it stands among others.
    named: /^["'`]?since["'`]?$|\bsince["']?\s*[:=]/m,
  },
  "limits.budget": {
    needs: "a budget with an option set, such as one that counts expenses",
    except: ["own"],
    named: /include(?:Expenses|NonBillable)|resetOption|"AUTO"/,
  },
  "settings.zero": { needs: "the setting with the value 0", named: hasZero },
  "records.archivedProjects": {
    needs: "an archived project",
    except: ["included"],
    named: /[Aa]rchive/,
  },
  "records.deletedEntries": {
    needs: "an entry that somebody deletes and restores",
    named: /DELETE|[Dd]elet|[Rr]estor|timeEntrySteps/,
  },
  "delivery.freeDays": {
    needs: "a person who works on other days than Monday to Friday",
    except: ["any-day"],
    named: /\bworkingDays\b/,
  },
  "delivery.lostAnswer": {
    needs: "a message whose answer is lost",
    named: /"(?:drop|no-answer|broken-body)"|(?<!webhook-)\blost\b/,
  },
};

/**
 * The recorded answers that these tests do not try, each with the record that they lack. A test that tries one in its
 * own way can name the decision, for example in its title. An open question has no answer to try.
 */
export function untestedDecisions(ts, spec, texts) {
  const code = texts.map((text) => tokens(ts, parse(ts, text))).join("\n");
  return Object.entries(spec.decisions ?? {}).flatMap(
    ([id, { choice, by }]) => {
      const { choices, ...record } = records[id] ?? {};
      const { needs, except, named } = { ...record, ...choices?.[choice] };
      if (
        !named ||
        by === "open" ||
        except?.includes(choice) ||
        code.includes(id)
      )
        return [];
      const tried =
        typeof named === "function" ? named(code, spec) : named.test(code);
      return tried ? [] : [{ id, choice, needs }];
    },
  );
}

/** Each of these answers with what a test of it needs, as sentences. */
const lacking = (untested) =>
  untested
    .map(({ id, choice, needs }) => `\`${id}\` (\`${choice}\`) needs ${needs}.`)
    .join(" ");
const these = ({ length }) => (length === 1 ? "this answer" : "these answers");

/** The risk that the proposal names for them. */
export const untestedRisks = (untested) =>
  untested.length
    ? [
        `No rule and no step of the invariants tries ${these(untested)}, so an add-on that does something else passes them. ${lacking(untested)} Add it to a rule or a step now, or test it when the code is there: \`--ready\` names what is still untested.`,
      ]
    : [];

/** The files of `tests/` that start the add-on. No author writes them, and they try no answer. */
const helpers = new Set(["twin.ts", "addon.e2e.test.ts"]);

/** The approved invariants and the project's own tests, as text. */
async function writtenTests(directory) {
  const texts = [];
  for (const folder of ["workflow", "tests"]) {
    const names = await readdir(join(directory, folder), {
      recursive: true,
    }).catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return [];
    });
    for (const name of names)
      if (/\.[cm]?[jt]s$/.test(name) && !helpers.has(name))
        texts.push(await readFile(join(directory, folder, name), "utf8"));
  }
  return texts;
}

/** The readiness check: a rule, a step or a test tries each recorded answer. */
export async function testedRule(directory, spec) {
  const id = "decisions.tested";
  const ts = loadTypeScript(directory);
  // The check of the scopes already fails without TypeScript.
  if (!ts) return [];
  const untested = untestedDecisions(ts, spec, await writtenTests(directory));
  return [
    untested.length
      ? {
          id,
          status: "warn",
          message: `No rule, step or test tries ${these(untested)}, so an add-on that does something else passes too. ${lacking(untested)} Add it to a rule, a step or a test. A test that tries an answer in another way can name the decision in its title.`,
        }
      : {
          id,
          status: "pass",
          message:
            "Each recorded answer that this check can judge has a rule, a step or a test that names what it needs.",
        },
  ];
}
