import { randomInt } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";

/** The system gives a server on port 0 one of its own ports: from 32768 on Linux, and from 49152 on macOS and Windows. */
const FIRST = 20_000;
const END = 32_768;

/** Whether a server can listen on this port now. */
async function isFree(port) {
  const server = createServer();
  try {
    await once(server.listen(port, "127.0.0.1"), "listening");
  } catch (error) {
    if (error.code === "EADDRINUSE" || error.code === "EACCES") return false;
    throw error;
  }
  server.close();
  await once(server, "close");
  return true;
}

/**
 * A free port for a process that starts later. It is none of the ports that the system gives out itself. A test server
 * could get such a one before the process listens, and then answers in its place.
 */
export async function freePort(first = FIRST, end = END) {
  for (let tries = 0; tries < 100; tries++) {
    const port = randomInt(first, end);
    if (await isFree(port)) return port;
  }
  throw new Error(`No free port between ${first} and ${end - 1}.`);
}
