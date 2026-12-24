const settleMs = 15_000;
const pollMs = 20;

/** Wait until no job of the add-on runs. It gives false when one still does after 15 seconds. */
export async function jobsEnded(db) {
  const until = performance.now() + settleMs;
  for (;;) {
    const running = await db.run({
      sql: "SELECT id FROM clockify_job_receipts WHERE status = 'running'",
      params: [],
    });
    if (!running.length || performance.now() > until) return !running.length;
    await new Promise((done) => setTimeout(done, pollMs));
  }
}
