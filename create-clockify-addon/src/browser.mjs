import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const startMs = 20_000;
const callMs = 30_000;
const candidates = {
  darwin: [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
  ],
  linux: [
    "google-chrome",
    "google-chrome-stable",
    "chromium",
    "chromium-browser",
  ],
  win32: [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  ],
};

/** The installed Chrome or Chromium: CHROME_PATH first, then the usual locations. */
export function findChrome(env = process.env) {
  if (env.CHROME_PATH)
    return existsSync(env.CHROME_PATH) ? env.CHROME_PATH : undefined;
  for (const candidate of candidates[process.platform] ?? []) {
    if (candidate.includes("/") || candidate.includes("\\")) {
      if (existsSync(candidate)) return candidate;
      continue;
    }
    for (const dir of (env.PATH ?? "").split(delimiter)) {
      const file = join(dir, candidate);
      if (existsSync(file)) return file;
    }
  }
  return undefined;
}

/**
 * Start headless Chrome that can reach only loopback addresses: every other host name resolves
 * to nothing and every other request goes to a closed proxy.
 */
export async function launchBrowser({ executable = findChrome() } = {}) {
  if (!executable)
    throw new Error(
      "Screenshots need Chrome or Chromium. Install one or set CHROME_PATH.",
    );
  const profile = await mkdtemp(join(tmpdir(), "clockify-host-"));
  const child = spawn(
    executable,
    [
      "--headless=new",
      ...(process.env.CLOCKIFY_HOST_CHROME_NO_SANDBOX === "1"
        ? ["--no-sandbox"]
        : []),
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-default-apps",
      "--disable-extensions",
      "--disable-sync",
      "--disable-features=OptimizationHints,MediaRouter,Translate",
      "--metrics-recording-only",
      "--mute-audio",
      "--hide-scrollbars",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost",
      "--proxy-server=http://127.0.0.1:9",
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr = (stderr + chunk).slice(-4000)));
  const exited = new Promise((done) => child.once("exit", done));
  async function cleanup() {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      await Promise.race([
        exited,
        delay(5_000).then(() => child.kill("SIGKILL")),
      ]);
    }
    // Chrome's helper processes inherit its stderr and can hold the pipe open after Chrome exits,
    // which would keep this process alive.
    child.stderr.destroy();
    await rm(profile, { recursive: true, force: true }).catch(() => undefined);
  }
  let endpoint;
  const deadline = Date.now() + startMs;
  while (!endpoint) {
    const text = await readFile(
      join(profile, "DevToolsActivePort"),
      "utf8",
    ).catch(() => "");
    const [port, path] = text.split("\n");
    if (port && path) endpoint = `ws://127.0.0.1:${port.trim()}${path.trim()}`;
    else if (child.exitCode !== null || Date.now() > deadline) {
      await cleanup();
      throw new Error(`Chrome did not start.\n${stderr}`);
    } else await delay(50);
  }
  const socket = new WebSocket(endpoint);
  await new Promise((done, fail) => {
    socket.addEventListener("open", done, { once: true });
    socket.addEventListener(
      "error",
      () => fail(new Error("Cannot reach Chrome.")),
      {
        once: true,
      },
    );
  });
  let next = 0;
  const pending = new Map();
  const listeners = new Set();
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(String(data));
    if (message.id !== undefined) {
      const call = pending.get(message.id);
      pending.delete(message.id);
      if (!call) return;
      clearTimeout(call.timer);
      if (message.error)
        call.fail(new Error(`Chrome: ${message.error.message}`));
      else call.done(message.result);
      return;
    }
    for (const listener of listeners) listener(message);
  });
  function send(method, params = {}, sessionId) {
    const id = ++next;
    return new Promise((done, fail) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        fail(new Error(`Chrome did not answer ${method}.`));
      }, callMs);
      pending.set(id, { done, fail, timer });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }
  function waitFor(sessionId, method, timeout = callMs) {
    return new Promise((done, fail) => {
      const timer = setTimeout(() => {
        listeners.delete(listener);
        fail(new Error(`Timed out waiting for ${method}.`));
      }, timeout);
      const listener = (message) => {
        if (message.sessionId !== sessionId || message.method !== method)
          return;
        clearTimeout(timer);
        listeners.delete(listener);
        done(message.params);
      };
      listeners.add(listener);
    });
  }

  /** Open a tab. Its requests are recorded so a test can check that nothing left the loopback host. */
  async function newPage({ width = 1280, height = 800 } = {}) {
    const { targetId } = await send("Target.createTarget", {
      url: "about:blank",
    });
    const { sessionId } = await send("Target.attachToTarget", {
      targetId,
      flatten: true,
    });
    const requests = [];
    const console = [];
    const record = (message) => {
      if (message.sessionId !== sessionId) return;
      if (message.method === "Network.requestWillBeSent")
        requests.push({
          method: message.params.request.method,
          url: message.params.request.url,
        });
      if (message.method === "Runtime.consoleAPICalled")
        console.push(
          message.params.args
            .map((arg) => arg.value ?? arg.description ?? "")
            .join(" "),
        );
    };
    listeners.add(record);
    await Promise.all([
      send("Page.enable", {}, sessionId),
      send("Network.enable", {}, sessionId),
      send("Runtime.enable", {}, sessionId),
      send(
        "Emulation.setDeviceMetricsOverride",
        { width, height, deviceScaleFactor: 1, mobile: false },
        sessionId,
      ),
    ]);
    async function evaluate(expression) {
      const { result, exceptionDetails } = await send(
        "Runtime.evaluate",
        { expression, awaitPromise: true, returnByValue: true },
        sessionId,
      );
      if (exceptionDetails)
        throw new Error(
          `The page script failed: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`,
        );
      return result.value;
    }
    const page = {
      requests,
      console,
      async goto(url) {
        const loaded = waitFor(sessionId, "Page.loadEventFired");
        const { errorText } = await send("Page.navigate", { url }, sessionId);
        if (errorText)
          throw new Error(`Chrome could not open the page: ${errorText}`);
        await loaded;
      },
      evaluate,
      /** Wait until a script expression is truthy. */
      async waitFor(expression, timeout = 10_000) {
        const until = Date.now() + timeout;
        for (;;) {
          if (await evaluate(`Boolean(${expression})`)) return;
          if (Date.now() > until) {
            const shown = String(
              await evaluate("document.body?.innerText ?? ''"),
            ).slice(0, 300);
            throw new Error(
              `The page never satisfied ${expression}. It shows: ${shown}`,
            );
          }
          await delay(50);
        }
      },
      async click(selector) {
        const found = await evaluate(
          `(() => { const element = document.querySelector(${JSON.stringify(selector)}); if (!element) return false; element.click(); return true; })()`,
        );
        if (!found) throw new Error(`No element matches ${selector}.`);
      },
      async fill(selector, value) {
        const found = await evaluate(
          `(() => { const element = document.querySelector(${JSON.stringify(selector)}); if (!element) return false; element.value = ${JSON.stringify(value)}; element.dispatchEvent(new Event("input", { bubbles: true })); element.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`,
        );
        if (!found) throw new Error(`No element matches ${selector}.`);
      },
      text(selector = "body") {
        return evaluate(
          `document.querySelector(${JSON.stringify(selector)})?.innerText ?? ""`,
        );
      },
      async screenshot() {
        const { data } = await send(
          "Page.captureScreenshot",
          { format: "png", captureBeyondViewport: false },
          sessionId,
        );
        return Buffer.from(data, "base64");
      },
      async close() {
        listeners.delete(record);
        await send("Target.closeTarget", { targetId }).catch(() => undefined);
      },
    };
    return page;
  }

  return {
    newPage,
    async close() {
      for (const call of pending.values()) clearTimeout(call.timer);
      socket.close();
      await cleanup();
    },
  };
}
