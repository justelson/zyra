import { spawn } from "node:child_process";
import path from "node:path";
import { claudeEnvironment, claudeSearchPaths, findClaudeExecutable, prepareClaudeProfile } from "./cli-paths.mjs";

const errors = {
  ABORT_ERR: "Claude Code authentication was cancelled.",
  CONSENT: "Acknowledge the risks and choose whether to sign in to Claude Code.",
  MISSING: "Claude Code was not found. Install the native Claude Code CLI and try again.",
  PROFILE: "Zyra could not secure its private Claude Code profile. Check the data folder permissions.",
  START: "Could not start Claude Code. Check the native installation and try again.",
  TIMEOUT: "Claude Code did not respond in time. Try again.",
  LOGIN_TIMEOUT: "Claude Code sign-in timed out. Check your default browser and start sign-in again.",
  LOGIN_FAILED: "Claude Code sign-in failed. Try again and complete sign-in in your default browser.",
  LOGIN_BUSY: "Claude Code sign-in is already in progress. Finish or cancel it first.",
  STATUS: "Could not verify Claude Code authentication. Check your Claude Code installation and try again.",
  SIGNED_OUT: "Sign in to Claude Code in Zyra to use your Claude subscription.",
  SOURCE: "Sign in with a Claude.ai subscription. Console, API keys and cloud providers are not supported.",
  PLAN: "Claude Code did not confirm a Pro, Max, Ultra, Team or Enterprise subscription.",
};

// Never forward spawn errors, CLI output, JSON parse errors, paths or abort reasons.
export class ClaudeCodeError extends Error {
  constructor(code) {
    super(errors[code]);
    this.name = code === "ABORT_ERR" ? "AbortError" : "ClaudeCodeError";
    this.code = code === "ABORT_ERR" ? code : `CLAUDE_CODE_${code}`;
  }
}

export function checkCancelled(signal) {
  if (signal?.aborted) throw new ClaudeCodeError("ABORT_ERR");
}

// Host-only test seam: a fake must supply its own spawn function. A path alone
// can never override discovery, and the connection input is never options.
export async function locateClaude(options) {
  checkCancelled(options.signal);
  try {
    const search = await claudeSearchPaths(process.env.PATH, options.project);
    const { cli } = options;
    const executable = cli === undefined ? await findClaudeExecutable(search)
      : typeof cli?.spawn === "function" && path.isAbsolute(cli.executable) ? cli.executable : undefined;
    if (!executable) throw new Error();
    return { executable, directories: search.directories, spawn: cli?.spawn ?? spawn };
  } catch {
    throw new ClaudeCodeError("MISSING");
  } finally { checkCancelled(options.signal); }
}

export async function prepareClaude(installation, options) {
  try {
    const profile = await prepareClaudeProfile(options.dataRoot, options.signal);
    const env = claudeEnvironment(installation.directories, profile);
    return { executable: installation.executable, env };
  } catch {
    throw new ClaudeCodeError("PROFILE");
  } finally { checkCancelled(options.signal); }
}

// --setting-sources is a global option. It must precede the auth subcommand.
const commands = {
  version: ["--version"],
  status: ["--setting-sources", "", "auth", "status", "--json"],
  login: ["--setting-sources", "", "auth", "login", "--claudeai"],
};

export function runClaude(operation, runtime, spawnCli, { signal, timeoutMs }) {
  checkCancelled(signal);
  const login = operation === "login";
  const timeout = timeoutMs ?? (login ? 300_000 : 15_000);
  return new Promise((resolve, reject) => {
    let child;
    let timer;
    let settled = false;
    let bytes = 0;
    const chunks = [];
    const cancel = () => finish("ABORT_ERR");
    function finish(error, code) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      if (error) {
        child?.stdout?.destroy();
        if (child?.pid && child.exitCode == null && child.signalCode == null) {
          try { child.kill("SIGKILL"); } catch { /* Already exited. */ }
        }
        reject(new ClaudeCodeError(error));
      } else {
        resolve({ code, stdout: Buffer.concat(chunks).toString("utf8") });
      }
    }
    try {
      child = spawnCli(runtime.executable, [...commands[operation]], {
        cwd: runtime.env.CLAUDE_CONFIG_DIR, env: runtime.env, shell: false, windowsHide: true,
        // The CLI owns the browser flow. Never pipe login prompts, URLs, or diagnostics.
        stdio: ["ignore", login ? "ignore" : "pipe", "ignore"],
      });
      child.once("error", () => finish("START"));
      child.once("close", (code, exitSignal) => {
        if (exitSignal === "SIGINT" || code === 130) return cancel();
        if (login && code !== 0) return finish("LOGIN_FAILED");
        finish(null, code);
      });
      child.stdout?.on("error", () => finish("STATUS"));
      child.stdout?.on("data", chunk => {
        if (settled || login) return;
        bytes += chunk.length;
        if (bytes > 32 * 1024) return finish("STATUS");
        chunks.push(chunk);
      });
      timer = setTimeout(() => finish(login ? "LOGIN_TIMEOUT" : "TIMEOUT"), timeout);
      signal?.addEventListener("abort", cancel, { once: true });
      if (signal?.aborted) cancel();
    } catch { finish("START"); }
  });
}
