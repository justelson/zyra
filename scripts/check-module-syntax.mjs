import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import vm from "node:vm";

function parsedModule(file) {
  if (!file.endsWith(".mjs") || !vm.SourceTextModule) return false;
  try {
    // Constructing a module only parses it. Do not link, evaluate or import its dependencies.
    new vm.SourceTextModule(readFileSync(file, "utf8"), { identifier: pathToFileURL(file).href });
    return true;
  } catch {
    // Let Node distinguish syntax errors from file errors and print its usual diagnostics.
    return false;
  }
}

for (const file of process.argv.slice(2)) {
  if (parsedModule(file)) continue;
  const result = spawnSync(process.execPath, ["--check", file], { stdio: "inherit", windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    process.exitCode = result.status ?? 1;
    break;
  }
}
