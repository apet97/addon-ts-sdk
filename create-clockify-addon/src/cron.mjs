/**
 * The cron trigger of the generated wrangler.toml. It keeps the period of each job of the spec. Each trigger is a
 * request to the Worker and reads the database, so only a job that runs each minute gets one for each minute.
 */
export const cronLine = ({ jobs = {} } = {}) =>
  Object.values(jobs).some(({ every }) => every === "minute")
    ? 'crons = ["* * * * *"]'
    : 'crons = ["*/5 * * * *"]';

const dayMinutes = 1440;
const periods = { minute: 1, hour: 60, day: dayMinutes };
/** A job is due when its period ends, and starts less than five minutes and less than another period after. */
const late = 5;

/** The minutes of a period that a job can have. */
export const minutesOf = (every) =>
  periods[every] ?? Number.parseInt(every, 10);

/** The values of one cron field, or undefined when it holds something else than numbers, ranges and steps. */
function values(field = "", first, last) {
  const found = new Set();
  for (const part of field.split(",")) {
    const match = /^(?:\*|(\d+)(?:-(\d+))?)(?:\/([1-9]\d*))?$/.exec(part);
    if (!match) return;
    const [, from, to, step] = match;
    const end = from === undefined || (step && !to) ? last : (to ?? from);
    for (
      let value = Number(from ?? first);
      value <= end;
      value += Number(step ?? 1)
    )
      found.add(value);
  }
  return found;
}

/** The minutes of the day at which one trigger fires on each day, or undefined when the check cannot read it. */
function fires(cron) {
  const [minute, hour, day, month, weekday] = cron.trim().split(/\s+/);
  const days = [
    [values(day, 1, 31), 31],
    [values(month, 1, 12), 12],
    [values(weekday, 1, 7), 7],
  ];
  const hours = values(hour, 0, 23);
  const past = values(minute, 0, 59);
  if (!hours || !past || days.some(([found]) => !found)) return;
  if (days.some(([found, all]) => found.size < all)) return [];
  return [...hours].flatMap((at) => [...past].map((part) => at * 60 + part));
}

/** Each list of triggers in wrangler.toml with its table: `[triggers]`, and one for each environment that has its own. */
function triggerLists(wrangler) {
  const lists = [];
  let table = "";
  const code = wrangler.replace(
    /("(?:[^"\\\n]|\\.)*"|'[^'\n]*')|#.*/g,
    (_, text) => text ?? "",
  );
  for (const [, header, prefix, list] of code.matchAll(
    /^[ \t]*(?:\[+([^[\]\n]+)\]+|((?:[\w-]+\.)*)crons\s*=\s*\[([^\]]*)\])/gm,
  )) {
    if (header) table = header.trim();
    else
      lists.push({
        table: [table, prefix.slice(0, -1)].filter(Boolean).join("."),
        crons: [...list.matchAll(/["']([^"']*)["']/g)].map(([, cron]) => cron),
      });
  }
  return lists;
}

/**
 * What the check of the schedules starts, by its part of the spec, with its period. The SDK reconciles a projection each
 * hour, and tries a failed set-up again at most a day later.
 */
const schedulesOf = ({ jobs = {}, projections = {}, lifecycle = {} }) => [
  ...Object.entries(jobs).flatMap(([id, { every }]) =>
    every ? [[`jobs.${id}`, every]] : [],
  ),
  ...Object.keys(projections).map((name) => [`projections.${name}`, "hour"]),
  ...(lifecycle.installed?.start ? [["lifecycle.installed", "day"]] : []),
];

/**
 * What to change in wrangler.toml so that its cron triggers keep the period of each scheduled job, or undefined. A
 * period is kept when, after each time that a trigger fires, the next check that finds the job due comes in time. More
 * triggers than that do no harm. Each list of triggers counts alone, because a deployment has only one of them: the top level, or an environment.
 */
export function cronAdvice(wrangler, spec) {
  const scheduled = schedulesOf(spec);
  if (!scheduled.length) return;
  const lists = triggerLists(wrangler);
  // Each environment takes the triggers of the top level unless it has its own.
  if (!lists.some(({ table }) => table === "triggers"))
    return "add the cron trigger to wrangler.toml";
  for (const { table, crons } of lists) {
    const place = table === "triggers" ? "there" : `in [${table}]`;
    const minutes = new Set(crons.flatMap((cron) => fires(cron) ?? []));
    const unkept = scheduled.filter(([, every]) => {
      const period = minutesOf(every);
      return (
        !minutes.size ||
        [...minutes].some((at) =>
          Array.from(
            { length: Math.min(late, period) },
            (_, after) => (at + period + after) % dayMinutes,
          ).every((next) => !minutes.has(next)),
        )
      );
    });
    if (!unkept.length) continue;
    const unread = crons.filter((cron) => !fires(cron));
    const reason = unread.length
      ? `this check cannot read the trigger ${unread.map((cron) => `"${cron}"`).join(" and ")} ${place}`
      : `the trigger ${place} does not keep the period of ${unkept
          .map(([part, every]) => `${part} (every ${every})`)
          .join(" and ")}`;
    return `set ${cronLine(spec)} in wrangler.toml, because ${reason}`;
  }
}
