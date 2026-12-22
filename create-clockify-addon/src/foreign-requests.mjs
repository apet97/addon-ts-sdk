/** The answers that refuse a request. */
export const refused = new Set([401, 403]);

/**
 * Send requests that this add-on must refuse although each token has the right form: signed by another key, signed by
 * Clockify for another add-on in the same workspace, and a webhook whose payload names another workspace. Clockify signs
 * the tokens of all add-ons with one key, so only the add-on's key in the token tells the second kind apart.
 *
 * Gives the requests that the add-on accepts.
 */
export async function acceptedForeign({
  emulateAddon,
  clock,
  manifest,
  handler,
  now,
  pages,
  routes,
  webhookExamples,
}) {
  const accepted = [];
  const expectRefusal = async (answer, request) => {
    if (!refused.has((await answer).status)) accepted.push(request);
  };
  const deliver = async (sender, workspaceId, from) => {
    for (const { event, path, payload } of webhookExamples)
      await expectRefusal(
        sender.sendWebhook(event, { ...payload, workspaceId }, { path }),
        `${path} (${from})`,
      );
  };
  const owner = { role: "owner", now, handler };
  for (const [from, options] of [
    ["another key", { manifest, ownKeyPair: true }],
    ["another add-on", { manifest: { ...manifest, key: `${manifest.key}-2` } }],
  ]) {
    const sender = emulateAddon({ ...owner, ...options });
    try {
      await expectRefusal(
        sender.sendLifecycle("INSTALLED"),
        `INSTALLED (${from})`,
      );
      for (const { path } of pages)
        await expectRefusal(sender.sendComponent(path), `${path} (${from})`);
      for (const { method, path } of routes)
        await expectRefusal(
          sender.sendFromComponent(path, { method }),
          `${method} ${path} (${from})`,
        );
      await deliver(sender, sender.workspaceId, from);
    } finally {
      await sender.close();
    }
  }
  const elsewhere = clock.workspaceId.replace(/.$/, (last) =>
    last === "0" ? "1" : "0",
  );
  await deliver(clock, elsewhere, "another workspace");
  return accepted;
}
