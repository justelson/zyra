import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { mkdir, mkdtemp, readdir, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { connectClaudeCode, detectClaudeCode, requireClaudeCodeSubscription } from "../src/claude-code/auth.mjs";
import { claudeSearchPaths, findClaudeExecutable } from "../src/claude-code/cli-paths.mjs";

// Always synthetic: this suite must not launch a real Claude process, even if installed.
const root = await realpath(await mkdtemp(path.join(tmpdir(), "zyra-claude-auth-")));
const originalEnv = process.env;
const windows = process.platform === "win32";
const profile = path.join(root, ".zyra", "claude-code");
const secret = "private-fixture-must-not-escape";
const signedIn = { loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", subscriptionType: "max" };
const signedOut = { loggedIn: false, authMethod: "none", apiProvider: "firstParty" };
const consent = { riskAcknowledged: true, signIn: true };
const statusArgs = ["--setting-sources", "", "auth", "status", "--json"];
const loginArgs = ["--setting-sources", "", "auth", "login", "--claudeai"];
const calls = [];
let response;
const cli = {
  executable: process.execPath,
  spawn(file, args, options) {
    calls.push({ file, args, options });
    const child = new EventEmitter();
    child.stdout = options.stdio[1] === "pipe" ? new PassThrough() : null;
    queueMicrotask(() => {
      const version = args.includes("--version");
      const login = args.includes("login");
      child.stdout?.end(version ? response.version ?? "2.1.358 (Claude Code)\n" : response.stdout);
      child.emit("close", version ? 0 : login ? response.loginCode ?? 0 : response.code ?? 0);
    });
    return child;
  },
};
const options = { cli, dataRoot: root };
function setStatus(status, overrides = {}) {
  calls.length = 0;
  response = { stdout: JSON.stringify(status), ...overrides };
}
function rejects(promise, code) {
  return assert.rejects(promise, error => {
    assert.equal(error.code, code === "ABORT_ERR" ? code : `CLAUDE_CODE_${code}`);
    if (code === "ABORT_ERR") assert.equal(error.name, "AbortError");
    assert.ok(!String(error.stack).includes(secret) && !JSON.stringify(error).includes(secret));
    assert.equal(error.cause, undefined);
    return true;
  });
}
function commands() { return calls.map(call => call.args); }

try {
  const project = path.join(root, "project");
  const bin = path.join(root, "safe bin");
  const shim = path.join(root, "shim");
  const alias = path.join(root, "alias");
  for (const dir of [project, bin, shim]) await mkdir(dir);
  await symlink(project, alias, windows ? "junction" : "dir");
  const search = ["", ".", "relative", process.cwd(), path.join(process.cwd(), "src"), project, alias, shim, bin];
  if (windows) search.push("C:relative", "\\drive-rooted", "\\\\example.invalid\\share");
  process.env = {
    // Plain environment objects lose Windows' case-insensitive key lookup.
    SystemRoot: originalEnv.SystemRoot ?? originalEnv.SYSTEMROOT, HOME: root, USERPROFILE: root, ZYRA_DATA_ROOT: root,
    PATH: search.join(path.delimiter), TEMP: root, TMP: root,
    ANTHROPIC_API_KEY: secret, ANTHROPIC_AUTH_TOKEN: secret, ANTHROPIC_BASE_URL: secret,
    CLAUDE_CODE_OAUTH_TOKEN: secret, CLAUDE_CONFIG_DIR: secret, CLAUDE_CODE_USE_BEDROCK: "1",
    CLAUDE_CODE_USE_VERTEX: "1", CLAUDE_CODE_USE_FOUNDRY: "1", CLAUDE_CODE_USE_GATEWAY: "1",
    AWS_PROFILE: secret, GOOGLE_APPLICATION_CREDENTIALS: secret, HTTPS_PROXY: secret,
    NODE_OPTIONS: secret, BUN_OPTIONS: secret, LD_PRELOAD: secret, BROWSER: secret, OPENAI_API_KEY: secret,
  };
  options.project = project;
  const paths = await claudeSearchPaths(process.env.PATH, project);
  assert.deepEqual(paths.directories, [await realpath(shim), await realpath(bin)]);
  const name = windows ? "claude.exe" : "claude";
  const magic = windows ? "4d5a9000" : process.platform === "darwin" ? "cffaedfe" : "7f454c46";
  await writeFile(path.join(shim, name), "#!/bin/sh\nexit 0", { mode: 0o700 });
  await writeFile(path.join(shim, "claude.cmd"), "@exit", { mode: 0o700 });
  await writeFile(path.join(bin, name), Buffer.from(magic, "hex"), { mode: 0o700 });
  assert.equal(await findClaudeExecutable({ ...paths, allowed: file => file.startsWith(root) && paths.allowed(file) }),
    await realpath(path.join(bin, name)), "skip script wrappers and prefer a native absolute candidate");

  setStatus(signedIn);
  for (const input of [null, {}, { signIn: true }, { ...consent, riskAcknowledged: 1 }, { ...consent, signIn: "true" },
    { ...consent, signIn: undefined }, { ...consent, riskAcknowledged: false }, Object.create(consent)]) {
    await rejects(connectClaudeCode(input, options), "CONSENT");
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(await detectClaudeCode({ cli: null }), { installed: false, signedIn: false });
  await rejects(requireClaudeCodeSubscription({ cli: { executable: process.execPath } }), "MISSING");
  await rejects(requireClaudeCodeSubscription({ ...options, dataRoot: "relative" }), "PROFILE");
  const linkedRoot = path.join(root, "linked");
  await mkdir(path.join(linkedRoot, ".zyra"), { recursive: true });
  await symlink(project, path.join(linkedRoot, ".zyra", "claude-code"), windows ? "junction" : "dir");
  await rejects(requireClaudeCodeSubscription({ ...options, dataRoot: linkedRoot }), "PROFILE");
  assert.deepEqual(calls, []);

  setStatus({ ...signedIn, configDirectory: profile, email: secret, orgId: secret, apiKeySource: "none" });
  assert.deepEqual(await detectClaudeCode({ cli, project }), { installed: true, signedIn: true, version: "2.1.358", plan: "max" });
  assert.deepEqual(commands(), [["--version"], statusArgs]);
  const runtime = await connectClaudeCode({ ...consent, signIn: false, executable: secret, env: {}, cli: secret,
    dataRoot: secret, args: ["auth", "login"] }, options);
  assert.deepEqual(commands(), [["--version"], statusArgs, statusArgs]);
  assert.deepEqual(Object.keys(runtime).sort(), ["env", "executable", "plan"]);
  assert.equal(runtime.plan, "max");
  assert.equal(runtime.executable, process.execPath);
  assert.equal(runtime.env.CLAUDE_CONFIG_DIR, profile);
  assert.equal(runtime.env.PATH, paths.directories.join(path.delimiter));
  assert.ok(!JSON.stringify(runtime).includes(secret));
  assert.ok(!Object.keys(runtime.env).some(key => /ANTHROPIC|API_KEY|CLAUDE_CODE_USE_|TOKEN|PROXY|AWS|GOOGLE/i.test(key)));
  assert.equal(process.env.ANTHROPIC_API_KEY, secret);
  assert.deepEqual(await readdir(profile), []);
  if (!windows) assert.equal((await stat(profile)).mode & 0o777, 0o700);

  for (const subscriptionType of ["pro", "max", "ultra", "team", "enterprise"]) {
    setStatus({ ...signedIn, subscriptionType });
    const connected = await connectClaudeCode(consent, options);
    assert.equal(connected.plan, subscriptionType);
    assert.deepEqual(commands(), [loginArgs, statusArgs]);
    for (const { file, args, options: run } of calls) {
      assert.equal(file, connected.executable);
      assert.deepEqual(run.env, connected.env);
      assert.equal(run.cwd, profile);
      assert.equal(run.shell, false);
      assert.equal(run.windowsHide, true);
      assert.deepEqual(run.stdio, ["ignore", args.includes("login") ? "ignore" : "pipe", "ignore"]);
    }
  }
  setStatus(signedIn);
  await requireClaudeCodeSubscription(options);
  response = { stdout: JSON.stringify(signedOut), code: 1 };
  await rejects(requireClaudeCodeSubscription({ ...options, signIn: true }), "SIGNED_OUT");
  assert.deepEqual(commands(), [statusArgs, statusArgs], "verify every turn; never login or reuse a prior success");
  assert.deepEqual(await detectClaudeCode(options), { installed: true, signedIn: false, version: "2.1.358" });
  await rejects(connectClaudeCode({ ...consent, signIn: false }, options), "SIGNED_OUT");
  assert.ok(!commands().some(args => args.includes("login")));

  for (const patch of [{ authMethod: "console" }, { authMethod: "api-key" }, { authMethod: "oauth" },
    { authMethod: undefined }, { apiProvider: undefined }, { apiProvider: "bedrock" }, { apiProvider: "vertex" },
    { apiProvider: "foundry" }, { apiProvider: "gateway" }, { apiKeySource: "ANTHROPIC_API_KEY" },
    { tokenSource: "apiKeyHelper" }, { hasApiKey: true }, { apiKey: secret },
    { account: { apiKeySource: "env" } }, { account: { apiProvider: "vertex" } }, { account: { authMethod: "console" } }]) {
    setStatus({ ...signedIn, ...patch });
    await rejects(requireClaudeCodeSubscription(options), "SOURCE");
    assert.deepEqual(commands(), [statusArgs]);
  }
  for (const subscriptionType of ["free", "console", "max-trial", secret, null, undefined, ["pro"]]) {
    setStatus({ ...signedIn, subscriptionType, account: { subscriptionType: "pro" } });
    await rejects(requireClaudeCodeSubscription(options), "PLAN");
  }
  setStatus({ ...signedIn, account: { subscriptionType: "free" } });
  await rejects(requireClaudeCodeSubscription(options), "PLAN");
  setStatus({ ...signedIn, configDirectory: project });
  await rejects(requireClaudeCodeSubscription(options), "PROFILE");
  setStatus({ ...signedIn, loggedIn: "true" });
  await rejects(requireClaudeCodeSubscription(options), "STATUS");
  setStatus(signedIn, { code: 1 });
  await rejects(requireClaudeCodeSubscription(options), "STATUS");
  setStatus(signedIn, { version: `2.1.358 ${secret}`, stdout: `bad json ${secret}` });
  assert.deepEqual(await detectClaudeCode(options), { installed: true, signedIn: false });
  await rejects(requireClaudeCodeSubscription(options), "STATUS");
  setStatus(signedIn, { stdout: " ".repeat(33000) + JSON.stringify(signedIn) });
  await rejects(requireClaudeCodeSubscription(options), "STATUS");
  setStatus(signedIn, { loginCode: 1 });
  await rejects(connectClaudeCode(consent, options), "LOGIN_FAILED");
  assert.deepEqual(commands(), [loginArgs], "failed login never falls back to a previous session");
  setStatus({ ...signedIn, authMethod: "console" });
  await rejects(connectClaudeCode(consent, options), "SOURCE");
  assert.deepEqual(commands(), [loginArgs, statusArgs]);
  setStatus(signedIn, { loginCode: 130 });
  await rejects(connectClaudeCode(consent, options), "ABORT_ERR");
  const broken = { ...cli, spawn() { throw new Error(secret); } };
  await rejects(connectClaudeCode(consent, { ...options, cli: broken }), "START");
  const cancelled = AbortSignal.abort(new Error(secret));
  await rejects(connectClaudeCode(consent, { ...options, signal: cancelled }), "ABORT_ERR");
  await rejects(detectClaudeCode({ ...options, signal: cancelled }), "ABORT_ERR");

  // Exercise cancellation and timeouts against an actual disposable child, not a provider.
  for (const operation of ["abort", "login-timeout", "status-timeout"]) {
    const controller = new AbortController();
    const started = Promise.withResolvers();
    const hanging = { executable: process.execPath, spawn(file, _args, run) {
      const child = spawn(file, ["-e", "setTimeout(() => {}, 10000)"], run);
      started.resolve({ child, closed: once(child, "close") });
      return child;
    } };
    const config = { ...options, cli: hanging, timeoutMs: operation === "abort" ? 5000 : 80, signal: controller.signal };
    const statusOnly = operation === "status-timeout";
    const pending = statusOnly ? requireClaudeCodeSubscription(config) : connectClaudeCode(consent, config);
    const rejected = rejects(pending, operation === "abort" ? "ABORT_ERR" : statusOnly ? "TIMEOUT" : "LOGIN_TIMEOUT");
    const { child, closed } = await started.promise;
    if (operation === "abort") {
      await rejects(connectClaudeCode(consent, options), "LOGIN_BUSY");
      controller.abort(new Error(secret));
    }
    await rejected;
    await closed;
    assert.equal(child.killed, true);
  }
  console.log("Claude Code auth: isolated profile, native lookup, verified subscription, consent, redaction and cancellation passed.");
} finally {
  process.env = originalEnv;
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
}
