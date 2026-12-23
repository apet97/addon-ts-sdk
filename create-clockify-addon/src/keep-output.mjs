// Loaded into each Node process of `npm run verify` (last-verify.mjs). It does something only in the process of the
// project's invariants test: it keeps what that process prints, and writes it down when the process ends with 0.
import { appendFileSync, realpathSync } from "node:fs";

const { CLOCKIFY_VERIFY_SHOWN: file, CLOCKIFY_VERIFY_TEST: test } = process.env;

const isTest = () => {
  try {
    return realpathSync(process.argv[1]) === test;
  } catch {
    return false;
  }
};

if (file && test && isTest()) {
  let rules = "";
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write;
    // The results of the tests go to the runner as bytes. Only what the test prints is text.
    stream.write = function (chunk, ...rest) {
      if (typeof chunk === "string") rules += chunk;
      return write.call(this, chunk, ...rest);
    };
  }
  process.on("exit", (code) => {
    if (code === 0) appendFileSync(file, JSON.stringify({ rules }) + "\n");
  });
}
