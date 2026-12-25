import { once } from "node:events";
import { createServer, type AddressInfo } from "node:net";
import { expect, it, onTestFinished } from "vitest";
import { freePort } from "../../create-clockify-addon/src/free-port.mjs";

// A CI job failed because the server of another test got the port before the project listened on it.
it("gives a port that the system gives to no other server, and none that is taken", async () => {
  for (let n = 0; n < 20; n++) {
    const port = await freePort();
    expect(port).toBeGreaterThanOrEqual(20_000);
    expect(port).toBeLessThan(32_768);
  }
  const taken = createServer().listen(await freePort(), "127.0.0.1");
  onTestFinished(() => void taken.close());
  await once(taken, "listening");
  const { port } = taken.address() as AddressInfo;
  await expect(freePort(port, port + 1)).rejects.toThrow(
    `No free port between ${port} and ${port}.`,
  );
});
