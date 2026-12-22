import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { older } from "../../create-clockify-addon/src/node-version.mjs";

const file = resolve(import.meta.dirname, "../../node_modules/miniflare/package.json");
const { engines } = JSON.parse(readFileSync(file, "utf8")) as { engines: { node: string } };

/** The Node version that miniflare needs. The tests of a Worker project run in it. */
export const workerNode = engines.node.replace(/^>=/, "");

/** The reason to skip a test on this Node, or undefined when this Node is new enough. */
export const tooOldFor = (what: string, version: string) =>
  older(process.versions.node, version)
    ? `${what} needs Node ${version} or later. This is Node ${process.versions.node}.`
    : undefined;

/** Why this Node cannot run the tests of a Worker project, or undefined. */
export const noWorker = tooOldFor("miniflare", workerNode);
