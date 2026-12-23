// Copied beside runtime.mjs: what of an answer is the same in two runs of one test.

const words =
  /eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}|\b[0-9a-f]{8}-[0-9a-f-]{27}\b|(?<![\w+/-])[\w+/-]{32,}={0,2}|nonce(=|-)["']?[\w+/=-]+/gi;
/**
 * An instant that is not a whole minute comes from the clock. Two runs read the clock at different moments, a virtual
 * one up to some minutes apart, so such an instant differs from run to run. Its distance from now stays the same in
 * steps of 10 minutes. The number changes 2 minutes after a full step, where no usual wait ends.
 */
const MINUTE = 60_000;
const DRIFT = 8 * MINUTE;
const STEP = 10 * MINUTE;
const fromNow =
  (now, unit = 1) =>
  (text) => {
    const instant = /^\d+$/.test(text) ? Number(text) * unit : Date.parse(text);
    const distance = instant - now;
    if (instant % MINUTE === 0 && Math.abs(distance) > DRIFT) return text;
    const steps = Math.floor((distance + DRIFT) / STEP);
    return steps ? `~now${steps > 0 ? "+" : ""}${steps * 10}min` : "~now";
  };
/** Text without tokens, random values and ports, and with each reading of the clock as its distance from now. */
export const steady = (text, now) =>
  text
    .replace(/\benc(?::|%3A)v\d[\w%:+/=-]*/gi, "~")
    .replace(words, "~")
    .replace(/\b(127\.0\.0\.1|localhost):\d+/g, "$1:~")
    .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z/g, fromNow(now))
    .replace(/\b1[6-9]\d{11}\b/g, fromNow(now))
    // Seconds, as the signature of a delivery holds them and the kit stores them: when it was made, and when it ends.
    // The one of a webhook ends after 100 years.
    .replace(/\b(?:1[6-9]|4[7-9]|5[01])\d{8}\b/g, fromNow(now, 1_000));
/** The same for a path. A long text can hold slashes, so a whole path with the IDs of two records would look like one. */
export const steadyPath = (path, now) =>
  `${path}`
    .split("/")
    .map((part) => steady(part, now))
    .join("/");
