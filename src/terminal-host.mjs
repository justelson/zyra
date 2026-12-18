import path from "node:path";

const HOSTS = new Set(["preview", "stable", "source"]);
// Keep value boundaries aligned with zyra-app's parser and permission-mode.mjs.
// A value may itself look like --host; it belongs to the preceding option.
const VALUE_OPTIONS = new Set([
  "--project", "--cwd", "--thinking", "--model", "--speed", "--mode", "--service-tier",
  "--tier", "--codex-tier", "--profile", "--theme", "--notifications",
  "--interrupt", "--interrupt-mode", "--midrun", "--mid-run", "--thread",
  "--session", "--permission-mode", "--permissions",
]);
const OPTIONAL_VALUE_OPTIONS = new Set([
  "--statusline", "--status-line", "--resume", "-r", "--web",
]);

/** Extract only host option tokens, without interpreting prompt text or other values. */
export function extractTerminalHostArgs(argv = []) {
  const args = [];
  let host;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--") {
      args.push(...argv.slice(index));
      break;
    }
    if (arg === "--host" || arg.startsWith("--host=")) {
      if (host !== undefined) throw new Error("--host may only be specified once.");
      const value = arg === "--host" ? argv[++index] : arg.slice("--host=".length);
      if (!value || value.startsWith("-")) {
        throw new Error("--host requires a value: preview, stable, or source.");
      }
      if (!HOSTS.has(value)) throw new Error("Invalid --host value; choose preview, stable, or source.");
      host = value;
      continue;
    }
    args.push(arg);
    const next = argv[index + 1];
    if (next === "--") continue;
    if (next !== undefined && (VALUE_OPTIONS.has(arg)
      || (OPTIONAL_VALUE_OPTIONS.has(arg) && !next.startsWith("-")))) {
      args.push(next);
      index += 1;
    }
  }
  return { args, host };
}

/** Pure namespace selection. Leave code/data roots, caller and inherited scope untouched. */
export function terminalHostEnvironment({ host, env = {}, home, platform } = {}) {
  if (host === undefined) return { ...env };
  if (!HOSTS.has(host)) throw new Error("Invalid --host value; choose preview, stable, or source.");
  const paths = platform === "win32" ? path.win32 : path.posix;
  const appData = platform === "win32"
    ? env.APPDATA || paths.join(home, "AppData", "Roaming")
    : platform === "darwin"
      ? paths.join(home, "Library", "Application Support")
      : env.XDG_CONFIG_HOME || paths.join(home, ".config");
  // Match development-launcher.mjs exactly, including truncation and trailing '-'.
  const suffix = String(env.ZYRA_DEV_INSTANCE_SUFFIX || "").trim().toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-").slice(0, 32);
  const profile = host === "preview" ? "Zyra Preview" : host === "stable" ? "Zyra"
    : suffix ? `Zyra-dev-${suffix}` : "Zyra-dev";
  return {
    ...env,
    ZYRA_STATE_DIR: paths.join(appData, profile, "assistant", "agent-server"),
    ZYRA_AGENT_SERVER_CHANNEL: "desktop",
    ZYRA_TERMINAL_HOST: host,
    ZYRA_EMBEDDED_RUNTIME: '0',
  };
}

// Selecting a different installed namespace is attach-only. A source checkout
// must never replace its server or silently start source code in that profile.
export function terminalHostClientOptions(env = process.env) {
  return HOSTS.has(env.ZYRA_TERMINAL_HOST) ? { autoStart: false, verifyRuntimeRevision: false } : {};
}

export function prepareTerminalHost(argv, options) {
  const selection = extractTerminalHostArgs(argv);
  return { ...selection, env: terminalHostEnvironment({ ...options, host: selection.host }) };
}
