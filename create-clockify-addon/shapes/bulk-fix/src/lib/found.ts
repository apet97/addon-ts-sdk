import { isClockifyNotFound } from "@apet97/clockify-addon-sdk/clockify115";

/** What `get` reads, or undefined when Clockify does not have the record or does not show it yet. */
export async function found<T>(
  get: () => PromiseLike<T>,
): Promise<T | undefined> {
  try {
    return await get();
  } catch (error) {
    if (await isClockifyNotFound(error)) return undefined;
    throw error;
  }
}
