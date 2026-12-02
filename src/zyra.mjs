#!/usr/bin/env node
import os from "node:os";
import { formatZyraVersion, isZyraVersionRequest } from "./version.mjs";
import { prepareTerminalHost } from "./terminal-host.mjs";

let selection;
try {
  selection = prepareTerminalHost(process.argv.slice(2), {
    env: process.env, home: os.homedir(), platform: process.platform,
  });
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}

if (selection) {
  // Standalone/launcher defaults have already run; an explicit choice wins here,
  // before the SDK and its module-level defaults can observe the environment.
  if (selection.host !== undefined) {
    Object.assign(process.env, selection.env);
    process.argv.splice(2, process.argv.length - 2, ...selection.args);
  }
  if (isZyraVersionRequest(selection.args)) {
    process.stdout.write(`${formatZyraVersion()}\n`);
  } else {
    await import("./zyra-app.mjs");
  }
}
