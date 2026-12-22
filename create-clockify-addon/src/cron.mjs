/** The cron trigger of the generated wrangler.toml. It keeps every period that a job can have. */
export const cronLine = 'crons = ["*/5 * * * *"]';

const dayMinutes = 1440;
const periods = { hour: 60, day: dayMinutes };

/** The values of one cron field, or none when it holds something else than numbers, ranges and steps. */
function values(field, size) {
  const found = [];
  for (const part of field.split(",")) {
    const match = /^(?:\*|(\d+)(?:-(\d+))?)(?:\/([1-9]\d*))?$/.exec(part);
    if (!match) return [];
    const [, from, to, step] = match;
    const last = from === undefined || (step && !to) ? size - 1 : (to ?? from);
    for (
      let value = Number(from ?? 0);
      value <= last;
      value += Number(step ?? 1)
    )
      found.push(value);
  }
  return found;
}

/** The minutes of the day at which the triggers in wrangler.toml fire on each day. */
function fires(wrangler) {
  const minutes = new Set();
  for (const [, list] of wrangler.matchAll(/^crons\s*=\s*\[([^\]]*)\]/gm))
    for (const [, cron] of list.matchAll(/["']([^"']*)["']/g)) {
      const [minute, hour, ...days] = cron.trim().split(/\s+/);
      if (days.length !== 3 || days.some((field) => field !== "*")) continue;
      for (const at of values(hour, 24))
        for (const past of values(minute, 60)) minutes.add(at * 60 + past);
    }
  return minutes;
}

/**
 * The scheduled jobs whose period the cron triggers in wrangler.toml do not keep. A period is kept when, one period
 * after each time that a trigger fires, a trigger fires again.
 */
export function unkeptPeriods(wrangler, jobs = {}) {
  const minutes = fires(wrangler);
  return Object.entries(jobs)
    .filter(([, { every }]) => every)
    .filter(([, { every }]) => {
      const period = periods[every] ?? Number.parseInt(every, 10);
      return (
        !minutes.size ||
        [...minutes].some((at) => !minutes.has((at + period) % dayMinutes))
      );
    })
    .map(([id, { every }]) => `jobs.${id} (every ${every})`);
}
