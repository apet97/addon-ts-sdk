/** The first truthy answer of `check`, which is asked again four times a second. */
export async function until(check, ms) {
  const end = Date.now() + ms;
  for (;;) {
    const result = await check();
    if (result) return result;
    if (Date.now() > end) throw new Error(`Not within ${ms / 1000} seconds.`);
    await new Promise((done) => setTimeout(done, 250));
  }
}
