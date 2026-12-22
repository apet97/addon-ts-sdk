import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

/** Free the memory of all that nobody holds any more, and give Node the time to notice it. */
export async function collectGarbage(): Promise<void> {
  for (let count = 0; count < 5; count++) {
    gc();
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
