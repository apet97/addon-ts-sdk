#!/usr/bin/env node
import { parseArgs } from "node:util";
import { dirname } from "node:path";

import {
  AddonSpecError,
  checkAddonReadiness,
  checkAddonScopes,
  checkGeneratedAddon,
  doctorAddonSpec,
  generateFromSpec,
  scaffoldClockifyAddon,
  startAddonStudio,
  runLocalHost,
} from "../src/index.mjs";

const HELP = `Usage: create-clockify-addon <directory> [options]
       create-clockify-addon [directory] --spec <file> [--regenerate | --check | --doctor]
       create-clockify-addon [directory] --regenerate | --check | --doctor
       create-clockify-addon [directory] --ready [--json]
       create-clockify-addon [directory] --studio [--port <port>]
       create-clockify-addon [directory] --host [--offline] [--screenshots <dir>] [--role <role>] [--plan <plan>] [--currency <code>] [--time-zone <zone>]

Options:
  --spec <file>                Generate from a v2 spec. Defaults to the spec directory.
  --regenerate                 Rebuild generated files and add missing handlers.
  --check                      Check the spec, handlers and generated files without writing,
                               and compare the Clockify calls in src with the declared uses and scopes.
  --doctor                     Check the spec and handler list without writing.
  --ready                      Check Marketplace readiness, with the add-on running in the emulator.
  --json                       Print the readiness report as JSON.
  --studio                     Run the add-on in the emulator with page previews, events and checks.
  --host                       Offline: install the add-on in a simulated workspace, open and screenshot each
                               page, uninstall it and check that no data remains. Prints a JSON report.
  --offline                    With --host on macOS, also deny all outbound network access at the OS level.
  --port <port>                Studio port on 127.0.0.1. Default: 4747.
  --runtime <node|worker>       Runtime bootstrap to generate. Default: node.
  --features <all|minimal>     Include lifecycle and webhook routes. Default: all.
  --schema-version <1.5|1.5.1|1.6>  Manifest schema. Default: 1.5.
  --key <key>                  Manifest key assigned to your add-on.
  --name <name>                Add-on display name.
  --plan <plan>                FREE, BASIC, STANDARD, PRO or ENTERPRISE. Default: BASIC.
  -h, --help                   Show this help.`;

function studioLine(event) {
  switch (event.type) {
    case "restarting":
      return `Restarting after ${event.file} changed.`;
    case "failed":
      return `The add-on did not start:\n${event.message}`;
    case "stopped":
      return `The add-on process stopped: ${event.message}`;
    case "unwatched":
      return `The Studio stopped watching for changes: ${event.message} Restart it to pick up changes.`;
    case "readiness": {
      const failed = event.report.checks.filter(
        ({ status }) => status === "fail",
      );
      return [
        `Readiness: ${failed.length ? `${failed.length} failed` : "no check failed"}.`,
        ...failed.map(({ id, message }) => `  fail  ${id}: ${message}`),
      ].join("\n");
    }
  }
}

function choice(name, value, allowed) {
  if (allowed.includes(value)) return value;
  throw new Error(`${name} must be one of: ${allowed.join(", ")}.`);
}

try {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      spec: { type: "string", multiple: true },
      check: { type: "boolean" },
      doctor: { type: "boolean" },
      ready: { type: "boolean" },
      json: { type: "boolean" },
      studio: { type: "boolean" },
      host: { type: "boolean" },
      offline: { type: "boolean" },
      screenshots: { type: "string" },
      role: { type: "string" },
      currency: { type: "string" },
      "time-zone": { type: "string" },
      port: { type: "string" },
      regenerate: { type: "boolean" },
      runtime: { type: "string" },
      features: { type: "string" },
      "schema-version": { type: "string" },
      key: { type: "string" },
      name: { type: "string" },
      plan: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
    strict: true,
  });

  if (values.help) {
    console.log(HELP);
  } else if (values.studio) {
    const port = values.port === undefined ? undefined : Number(values.port);
    if (
      positionals.length > 1 ||
      Object.keys(values).some((key) => !["studio", "port"].includes(key)) ||
      (port !== undefined &&
        !(Number.isInteger(port) && port >= 0 && port <= 65535))
    )
      throw new Error(
        "Use --studio with at most one directory and a --port from 0 to 65535.",
      );
    const studio = await startAddonStudio({
      directory: positionals[0],
      port,
      onEvent: (event) => console.log(studioLine(event)),
    });
    console.log(`Add-on Studio: ${studio.url}\nPress Ctrl+C to stop.`);
    process.once("SIGINT", () => studio.close());
  } else if (values.host) {
    const allowed = [
      "host",
      "offline",
      "screenshots",
      "role",
      "plan",
      "currency",
      "time-zone",
    ];
    if (
      positionals.length > 1 ||
      Object.keys(values).some((key) => !allowed.includes(key))
    )
      throw new Error(
        "Use --host with at most one directory, --offline, --screenshots, --role, --plan, --currency and --time-zone.",
      );
    const report = await runLocalHost({
      directory: positionals[0],
      screenshots: values.screenshots,
      offline: values.offline,
      role: values.role,
      plan: values.plan,
      currency: values.currency,
      timeZone: values["time-zone"],
    });
    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) process.exitCode = 1;
  } else if (values.ready) {
    if (
      positionals.length > 1 ||
      Object.keys(values).some((key) => !["ready", "json"].includes(key))
    )
      throw new Error("Use --ready with at most one directory and --json.");
    const report = await checkAddonReadiness({ directory: positionals[0] });
    if (values.json) console.log(JSON.stringify(report, null, 2));
    else {
      for (const { status, id, message, guidance } of report.checks) {
        console.log(`${status.padEnd(4)}  ${id.padEnd(19)} ${message}`);
        if (status === "fail" && guidance)
          console.log(`${" ".repeat(26)}Guidance: ${guidance}`);
      }
      console.log(
        report.ready
          ? "\nNo check failed. In the Developer Portal, add the descriptions, privacy policy, screenshots and pricing yourself."
          : "\nFix each fail line, then run --ready again.",
      );
    }
    if (!report.ready) process.exitCode = 1;
  } else if (
    values.spec !== undefined ||
    values.check ||
    values.doctor ||
    values.regenerate
  ) {
    const [spec, ...extra] = values.spec ?? [];
    if (
      positionals.length > 1 ||
      extra.length ||
      spec === "" ||
      [values.check, values.doctor, values.regenerate].filter(Boolean).length >
        1 ||
      Object.keys(values).some(
        (key) => !["spec", "check", "doctor", "regenerate"].includes(key),
      )
    ) {
      throw new Error(
        "Use one spec file, one spec command and at most one directory. Set runtime and features in the spec.",
      );
    }
    const directory = positionals[0] ?? (spec ? dirname(spec) : ".");
    const run = values.check
      ? checkGeneratedAddon
      : values.doctor
        ? doctorAddonSpec
        : generateFromSpec;
    const result = await run({ directory, spec });
    const scopes =
      values.check &&
      (await checkAddonScopes({ directory: result.directory, optional: true }));
    const failed = scopes ? scopes.findings.filter(({ stub }) => !stub) : [];
    for (const { code, message } of scopes ? scopes.findings : [])
      if (!failed.some((finding) => finding.message === message))
        console.log(`pending ${code} ${message}`);
    if (failed.length) {
      for (const { code, message } of failed)
        console.error(`${code} ${message}`);
      process.exitCode = 1;
    } else
      console.log(
        `${values.check || values.doctor ? "Checked" : "Generated"} ${result.directory} (${result.handlers.length} handlers, ${result.scopes.length} scopes)`,
      );
  } else {
    if (positionals.length !== 1) {
      throw new Error(
        "Exactly one target directory positional argument is required.",
      );
    }
    const runtime = choice("runtime", values.runtime ?? "node", [
      "node",
      "worker",
    ]);
    const features = choice("features", values.features ?? "all", [
      "all",
      "minimal",
    ]);
    const directory = positionals[0];
    await scaffoldClockifyAddon({
      directory,
      runtime,
      features,
      key: values.key,
      name: values.name,
      plan: values.plan?.toUpperCase(),
      schemaVersion: values["schema-version"],
    });
    console.log(`Created Clockify add-on in ${directory}`);
  }
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message);
  if (!(error instanceof AddonSpecError)) console.error(`\n${HELP}`);
  process.exitCode = 1;
}
