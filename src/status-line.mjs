import os from "node:os";
import { getPricingSnapshot } from './model-pricing/index.mjs';
import { formatAgentConnectionStatus } from "./agent-server/status-presentation.mjs";
import path from "node:path";
import { spawn } from "node:child_process";
import { truncateToWidth } from "./runtime/terminal/src/index.js";
import { buildTerminalTheme } from "./terminal-theme.mjs";
import { calculateSessionUsage, getRuntimeContextUsage, getZyraThinkingLevel } from "./zyra-sdk.mjs";

const sep = " \u00b7 ";
const reset = "\x1b[0m";
const dim = "\x1b[2m";
const blue = "\x1b[38;5;75m";
const pink = "\x1b[38;5;213m";
const green1 = "\x1b[38;5;70m";
const green2 = "\x1b[38;5;76m";
const green3 = "\x1b[38;5;82m";
const green4 = "\x1b[38;5;46m";
const branchCache = new Map();
const branchCacheMs = 4000;
const costCache = new WeakMap();
const themeCache = new WeakMap();

export function renderStatusLine(runtime, width = Math.max(24, (process.stdout.columns ?? 100) - 1), state = {}) {
  const mode = String(runtime.statusLine ?? "default").toLowerCase();
  if (mode === "off") return "";

  const session = runtime.session;
  const model = session.model;
  const modelLabel = (runtime.agentServer?.isSettled?.() ? "Settled" + sep : "") + (model?.id ?? "no-model");
  const effort = getZyraThinkingLevel(runtime);
  const thinking = effort === "variant:persistent" ? "Persistent" : effort === "variant:ultra" ? "Ultra" : effort;
  const codexMode = formatCodexMode(runtime);
  const permissionMode = formatPermissionMode(runtime.permissionMode);
  const activity = String(state.activity ?? "").trim();
  const connection = formatAgentConnectionStatus(runtime.agentServer?.connectionStatus?.());
  const contextUsage = getRuntimeContextUsage(runtime);
  const context = formatContext(contextUsage);
  const cwdPath = session.sessionManager.getCwd();
  const cwd = formatPathWithBranch(cwdPath);
  const cost = formatCost(session);

  const maxWidth = Math.max(24, width);
  const theme = getStatusLineTheme(runtime);
  if (mode === "minimal") {
    return renderMinimalStatusLine({ theme, contextUsage, modelLabel, permissionMode, context, cost, maxWidth, connection });
  }

  const modelStatus = `${modelLabel} ${thinking}${codexMode ? `/${codexMode}` : ""}${sep}${permissionMode}${connection ? sep + connection : ""}`;
  const leftPlain = activity ? ` ${modelStatus}${sep}${activity}` : ` ${modelStatus}`;
  const rightBudget = Math.max(8, maxWidth - visibleWidth(leftPlain) - 1);
  const rightPlain = buildRightStatus(context, cwd, cost, rightBudget);
  const gap = Math.max(1, maxWidth - visibleWidth(leftPlain) - visibleWidth(rightPlain));
  const plain = truncateToWidth(`${leftPlain}${" ".repeat(gap)}${rightPlain}`, maxWidth, "...");

  // If the terminal gets very narrow, avoid fighting truncation with ANSI spans.
  if (plain.length < leftPlain.length + rightPlain.length) {
    return low(theme.muted, plain);
  }

  const right = buildRightStatusParts(context, cwd, cost, rightBudget);
  const left = [
    color(theme.primary, ` ${modelLabel}`),
    color(theme.warning, ` ${thinking}${codexMode ? `/${codexMode}` : ""}`),
    low(theme.muted, sep),
    color(permissionModeColor(theme, permissionMode), permissionMode),
    connection ? low(theme.muted, sep + connection) : "",
    activity ? low(theme.muted, sep) : "",
    activity ? color(theme.info, activity) : "",
  ].join("");

  const rightColored = right.cwd
    ? [
        color(contextColor(theme, contextUsage), right.context),
        low(theme.muted, sep),
        low(theme.muted, right.cwd),
        low(theme.muted, sep),
        color(costColor(theme, right.cost), right.cost),
      ].join("")
    : [color(contextColor(theme, contextUsage), right.context), low(theme.muted, sep), color(costColor(theme, right.cost), right.cost)].join("");

  return [left, " ".repeat(gap), rightColored, reset].join("");
}

function getStatusLineTheme(runtime) {
  const input = runtime.terminalTheme;
  const cached = themeCache.get(runtime);
  if (cached && cached.input === input) return cached.theme;
  const theme = buildTerminalTheme(input);
  themeCache.set(runtime, { input, theme });
  return theme;
}

function formatCodexMode(runtime) {
  if (runtime.session?.model?.provider && runtime.session.model.provider !== "openai-codex") return "";
  const tier = String(runtime.codexServiceTierState?.value ?? runtime.codexServiceTier ?? "").toLowerCase();
  if (tier === "ultrafast") return "Ultra Fast";
  if (tier === "priority" || tier === "fast") return "fast";
  if (tier === "flex" || tier === "cheap") return "flex";
  if (tier === "auto") return "auto";
  return "";
}

function renderMinimalStatusLine({ theme, contextUsage, modelLabel, permissionMode, context, cost, maxWidth, connection }) {
  const leftPlain = ` ${modelLabel}${sep}${permissionMode}${connection ? sep + connection : ""}`;
  const rightPlain = `${context}${sep}${cost}`;
  const gap = Math.max(1, maxWidth - visibleWidth(leftPlain) - visibleWidth(rightPlain));
  const plain = truncateToWidth(`${leftPlain}${" ".repeat(gap)}${rightPlain}`, maxWidth, "...");

  if (plain.length < leftPlain.length + rightPlain.length) {
    return low(theme.muted, plain);
  }

  const left = [
    color(theme.primary, ` ${modelLabel}`),
    low(theme.muted, sep),
    color(permissionModeColor(theme, permissionMode), permissionMode),
    connection ? low(theme.muted, sep + connection) : "",
  ].join("");
  const right = [
    color(contextColor(theme, contextUsage), context),
    low(theme.muted, sep),
    color(costColor(theme, cost), cost),
  ].join("");
  return [left, " ".repeat(gap), right, reset].join("");
}

function buildRightStatus(context, cwd, cost, width) {
  const right = buildRightStatusParts(context, cwd, cost, width);
  return right.cwd ? `${right.context}${sep}${right.cwd}${sep}${right.cost}` : `${right.context}${sep}${right.cost}`;
}

function buildRightStatusParts(context, cwd, cost, width) {
  const fixed = `${context}${sep}${sep}${cost}`;
  const pathWidth = Math.max(0, width - fixed.length);
  if (pathWidth <= 3) {
    return { context: truncateToWidth(context, Math.max(0, width - cost.length - sep.length), "..."), cwd: "", cost };
  }
  return { context, cwd: truncateToWidth(cwd, pathWidth, "..."), cost };
}

function formatContext(usage) {
  const percent = usage?.percent;
  if (percent === null) return "Context ? left";
  if (typeof percent !== "number") return "Context 100% left";

  const left = Math.max(0, 100 - percent);
  const value = left >= 10 ? left.toFixed(0) : left.toFixed(1);
  return `Context ${value}% left`;
}

function formatCost(session) {
  const manager = session.sessionManager;
  const entries = manager.getEntries();
  const modelKey = session.model ? `${session.model.provider ?? ""}/${session.model.id ?? ""}` : "";
  const cached = costCache.get(manager);
  const lastEntry = entries.at(-1);
  const lastCost = lastEntry?.message?.usage?.cost?.total;
  const aggregate = manager.getSessionUsage?.()?.cost;
  const aggregateCost = aggregate?.total;
  const pricingRevision = getPricingSnapshot().fetchedAt;
  if (
    cached
    && cached.length === entries.length
    && cached.lastEntry === lastEntry
    && cached.lastCost === lastCost
    && cached.aggregateCost === aggregateCost
    && cached.complete === aggregate?.complete
    && cached.pricingRevision === pricingRevision
    && cached.modelKey === modelKey
  ) {
    return cached.value;
  }

  const usage = typeof aggregateCost === "number" && Number.isFinite(aggregateCost)
    ? { cost: aggregateCost, costComplete: aggregate.complete !== false }
    : calculateSessionUsage(manager);
  const total = usage.cost;
  const subscription = session.model ? session.modelRegistry.isUsingOAuth(session.model) : false;
  const value = usage.costComplete ? `~$${total.toFixed(3)}${subscription ? " sub" : ""}`
    : total > 0 ? `~$${total.toFixed(3)}+ ?` : "$?";

  costCache.set(manager, { length: entries.length, lastEntry, lastCost, aggregateCost, complete: aggregate?.complete, pricingRevision, modelKey, value });
  return value;
}

function formatPath(cwd) {
  const home = os.homedir();
  let display = cwd;
  if (home && cwd.toLowerCase().startsWith(home.toLowerCase())) {
    display = `~${cwd.slice(home.length)}`;
  }

  return display.split(path.sep).join("\\");
}

function formatPathWithBranch(cwd) {
  const display = formatPath(cwd);
  const branch = getGitBranch(cwd);
  return branch ? `${display} [${branch}]` : display;
}

function getGitBranch(cwd) {
  if (!cwd) return "";
  const key = path.resolve(cwd).toLowerCase();
  const cached = branchCache.get(key);
  const now = Date.now();
  if (cached && now - cached.checkedAt < branchCacheMs) {
    return cached.branch;
  }

  if (!cached?.inFlight) {
    const branch = cached?.branch ?? "";
    branchCache.set(key, { branch, checkedAt: cached?.checkedAt ?? 0, inFlight: true });
    queueMicrotask(() => refreshGitBranch(cwd, key, branch));
  }
  return cached?.branch ?? "";
}

async function refreshGitBranch(cwd, key, previousBranch = "") {
  try {
    const branch = await readGitBranch(cwd);
    branchCache.set(key, { branch, checkedAt: Date.now(), inFlight: false });
  } catch {
    branchCache.set(key, { branch: previousBranch, checkedAt: Date.now(), inFlight: false });
  }
}

async function readGitBranch(cwd) {
  const branch = await runGit(cwd, ["branch", "--show-current"]);
  if (branch) return branch;

  const ref = await runGit(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (ref && ref !== "HEAD") return ref;

  const commit = await runGit(cwd, ["rev-parse", "--short", "HEAD"]);
  return commit ? `detached:${commit}` : "";
}

function contextColor(theme, usage) {
  const percent = usage?.percent;
  if (percent === null) return theme.warning || theme.muted;
  if (typeof percent !== "number") return theme.success || theme.muted;
  if (percent >= 85) return theme.error;
  if (percent >= 65) return theme.warning;
  return theme.success;
}

function formatPermissionMode(value) {
  if (value === "full-access") return "full access";
  if (value === "auto-review") return "auto review";
  if (value === "edits-only") return "edits only";
  return "supervised";
}

function permissionModeColor(theme, permissionMode) {
  return permissionMode === "full access" ? pink : theme.accent || blue;
}

function costColor(theme, cost) {
  const value = Number(String(cost ?? "").match(/\$([0-9.]+)/)?.[1] ?? 0);
  if (value >= 1) return green4;
  if (value >= 0.25) return green3;
  if (value >= 0.05) return green2;
  if (value > 0) return green1;
  return theme.muted;
}

function color(style, text) {
  if (!text) return "";
  return `${style ?? ""}${text}${reset}`;
}

function low(style, text) {
  if (!text) return "";
  return `${dim}${style ?? ""}${text}${reset}`;
}

function runGit(cwd, args) {
  return new Promise((resolve) => {
    const child = spawn("git", ["-C", cwd, ...args], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    let stdout = "";
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve(String(value ?? "").trim());
    };
    const timeout = setTimeout(() => {
      child.kill();
      done("");
    }, 700);
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk) => {
      stdout += chunk;
    });
    child.once("error", () => done(""));
    child.once("close", (code) => done(code === 0 ? stdout : ""));
  });
}

function visibleWidth(value) {
  return stripAnsi(String(value ?? "")).length;
}

function stripAnsi(value) {
  return value.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
}
