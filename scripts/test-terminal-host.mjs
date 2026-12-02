import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { extractTerminalHostArgs, prepareTerminalHost, terminalHostEnvironment, terminalHostClientOptions } from "../src/terminal-host.mjs";
import { developmentEnvironment } from "../src/development-launcher.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
assert.deepEqual(terminalHostClientOptions({}), {});
for (const host of ['preview', 'stable', 'source']) {
  assert.deepEqual(terminalHostClientOptions({ ZYRA_TERMINAL_HOST: host }), { autoStart: false, verifyRuntimeRevision: false });
}
const inherited = Object.freeze({
  ZYRA_STATE_DIR: "/inherited", ZYRA_AGENT_SERVER_CHANNEL: "scoped",
  ZYRA_ROOT: "/runtime", ZYRA_DATA_ROOT: "/data", ZYRA_CALLER_CWD: "/project",
  ZYRA_STANDALONE: "1", ZYRA_DISTRIBUTION: "desktop-bundle",
  ZYRA_PARENT_THREAD_ID: "scope-fixture", ZYRA_PERMISSION_MODE: "supervised",
});
for (const platform of ["win32", "darwin", "linux"]) {
  const paths = platform === "win32" ? path.win32 : path.posix;
  const home = platform === "win32" ? "C:\\Users\\test" : "/users/test";
  for (const overrides of [{}, { APPDATA: "D:\\Roaming", XDG_CONFIG_HOME: "/config" }]) {
    const env = Object.freeze({ ...inherited, ...overrides });
    const options = { env, home, platform };
    const appData = platform === "win32" ? overrides.APPDATA || paths.join(home, "AppData", "Roaming")
      : platform === "darwin" ? paths.join(home, "Library", "Application Support")
        : overrides.XDG_CONFIG_HOME || paths.join(home, ".config");
    for (const [host, profile] of [["preview", "Zyra Preview"], ["stable", "Zyra"], ["source", "Zyra-dev"]]) {
      const selected = prepareTerminalHost(["--host", host, "--version"], options);
      assert.deepEqual(selected.args, ["--version"]);
      assert.equal(selected.host, host);
      assert.equal(selected.env.ZYRA_STATE_DIR, paths.join(appData, profile, "assistant", "agent-server"));
      assert.equal(selected.env.ZYRA_AGENT_SERVER_CHANNEL, "desktop");
      assert.equal(selected.env.ZYRA_TERMINAL_HOST, host);
      assert.equal(selected.env.ZYRA_EMBEDDED_RUNTIME, '0');
      for (const [key, value] of Object.entries(env)) {
        if (!["ZYRA_STATE_DIR", "ZYRA_AGENT_SERVER_CHANNEL"].includes(key)) assert.equal(selected.env[key], value, key);
      }
    }
    assert.deepEqual(prepareTerminalHost(["--version"], options), { args: ["--version"], host: undefined, env: { ...env } });
  }
}
for (const suffix of [" Work Tree! ", "ABC_-123", "x".repeat(50), "", "   ", "!? / "]) {
  const env = { ...inherited, ZYRA_DEV_INSTANCE_SUFFIX: suffix };
  const selected = terminalHostEnvironment({ host: "source", env, home: "/fixture", platform: process.platform });
  const development = developmentEnvironment({ root, env, home: "/fixture", platform: process.platform });
  assert.equal(selected.ZYRA_STATE_DIR, development.ZYRA_STATE_DIR, `source suffix ${JSON.stringify(suffix)}`);
}
assert.deepEqual(extractTerminalHostArgs(["ask", "explain --host preview", "--host=stable"]), {
  args: ["ask", "explain --host preview"], host: "stable",
});
assert.deepEqual(extractTerminalHostArgs(["ask", "--", "--host", "preview"]), {
  args: ["ask", "--", "--host", "preview"], host: undefined,
});
for (const option of ["--project", "--cwd", "--thinking", "--model", "--mode", "--service-tier", "--tier", "--codex-tier", "--profile", "--theme", "--notifications", "--interrupt", "--interrupt-mode", "--midrun", "--mid-run", "--thread", "--session", "--permission-mode", "--permissions"]) {
  for (const value of ["--host", "--host=preview", "text --host preview"]) {
    const input = [option, value, "--host", "source"];
    assert.deepEqual(extractTerminalHostArgs(input), { args: [option, value], host: "source" }, `${option} value boundary`);
    assert.equal(input.length, 4, "input remains unchanged");
  }
  assert.deepEqual(extractTerminalHostArgs([option, "--", "--host", "preview"]), {
    args: [option, "--", "--host", "preview"], host: undefined,
  });
}
for (const option of ["--statusline", "--status-line", "--resume", "-r", "--web"]) {
  assert.deepEqual(extractTerminalHostArgs([option, "value --host preview", "--host=stable"]), {
    args: [option, "value --host preview"], host: "stable",
  });
  assert.equal(extractTerminalHostArgs([option, "--host", "preview"]).host, "preview");
}
assert.deepEqual(extractTerminalHostArgs(["--host=source", "ask", "--", "--host=preview"]), {
  args: ["ask", "--", "--host=preview"], host: "source",
});
assert.deepEqual(extractTerminalHostArgs(["--model=--host=preview", "--hosted", "--host", "stable"]), {
  args: ["--model=--host=preview", "--hosted"], host: "stable",
});
const invalid = [
  [["--host"], /requires a value/], [["--host="], /requires a value/],
  [["--host", "--version"], /requires a value/], [["--host", "--"], /requires a value/],
  [["--host=unknown"], /Invalid --host/], [["--host", "Preview"], /Invalid --host/],
  [["--host=preview", "--host=stable"], /only be specified once/],
  [["--host", "source", "--host", "source"], /only be specified once/],
];
for (const [args, message] of invalid) assert.throws(() => extractTerminalHostArgs(args), message);

// A preload hook observes startup without importing the app, reading accounts or
// starting a server. It fails if any application/runtime module is even imported.
const guard = `
  import { registerHooks } from 'node:module';
  import assert from 'node:assert/strict';
  registerHooks({ resolve(specifier, context, nextResolve) {
    if (!specifier.startsWith('data:') && /zyra-app|zyra-sdk|agent-server|zyra-runtime/.test(specifier)) throw new Error('Runtime import forbidden: ' + specifier);
    return nextResolve(specifier, context);
  }});
  if (process.env.TERMINAL_HOST_EXPECT_STATE) process.on('exit', () => {
    assert.equal(process.env.ZYRA_STATE_DIR, process.env.TERMINAL_HOST_EXPECT_STATE);
    assert.equal(process.env.ZYRA_AGENT_SERVER_CHANNEL, 'desktop');
    assert.deepEqual(process.argv.slice(2), ['--version']);
  });
`;
const guardUrl = `data:text/javascript,${encodeURIComponent(guard)}`;
const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
for (const entry of ["src/zyra.mjs", "bin/zyra.mjs"]) {
  for (const standalone of [undefined, "1"]) {
    // Propagate the import guard through bin/zyra's spawned source entry too.
    const env = { ...process.env, ...inherited, NODE_OPTIONS: `${process.env.NODE_OPTIONS || ""} --import=${guardUrl}`.trim() };
    delete env.ZYRA_VERSION;
    delete env.TERMINAL_HOST_EXPECT_STATE;
    if (standalone) env.ZYRA_STANDALONE = standalone;
    else delete env.ZYRA_STANDALONE;
    for (const host of [undefined, "preview", "stable", "source"]) {
      const args = host ? ["--host", host, "--version"] : ["--version"];
      const result = spawnSync(process.execPath, ["--import", guardUrl, path.join(root, entry), ...args], {
        env, encoding: "utf8", timeout: 10_000,
      });
      assert.equal(result.status, 0, result.stderr || result.error?.message);
      assert.equal(result.stdout.trim(), `zyra ${version}`);
    }
    for (const [args, message] of invalid) {
      const result = spawnSync(process.execPath, ["--import", guardUrl, path.join(root, entry), ...args], {
        env, encoding: "utf8", timeout: 10_000,
      });
      assert.equal(result.status, 1, result.stderr || result.error?.message);
      assert.match(result.stderr, message);
      assert.equal(result.stdout, "");
      assert.doesNotMatch(result.stderr, /Runtime import forbidden/);
    }
  }
}
// Direct/standalone-in-process entry must apply selection before imports and strip argv.
const expected = terminalHostEnvironment({ host: "preview", env: process.env, home: (await import("node:os")).default.homedir(), platform: process.platform });
const applied = spawnSync(process.execPath, ["--import", guardUrl, path.join(root, "src/zyra.mjs"), "--host", "preview", "--version"], {
  env: { ...process.env, ZYRA_STATE_DIR: "/legacy-source-namespace", ZYRA_AGENT_SERVER_CHANNEL: "default", TERMINAL_HOST_EXPECT_STATE: expected.ZYRA_STATE_DIR },
  encoding: "utf8", timeout: 10_000,
});
assert.equal(applied.status, 0, applied.stderr || applied.error?.message);
console.log("terminal-host: profiles, platforms, inherited scope, argument boundaries and metadata-only CLI startup: ok");
