import path from "node:path";
import { checkCancelled, ClaudeCodeError, locateClaude, prepareClaude, runClaude } from "./cli.mjs";
import { isSubscriptionPlan } from './plans.mjs';

const signingIn = new Set();

function hasOtherAuth(account) {
  return (account.apiKeySource != null && account.apiKeySource !== "none")
    || (account.tokenSource != null && !["oauth", "claude.ai"].includes(account.tokenSource))
    || account.hasApiKey === true || Object.hasOwn(account, "apiKey");
}

// Only trust the CLI's top-level status contract. Never infer a subscription
// from an email, organization, cached account metadata, or a successful exit.
function verifiedPlan({ code, stdout }, profile) {
  let status;
  try { status = JSON.parse(stdout); } catch { throw new ClaudeCodeError("STATUS"); }
  if (status?.loggedIn === false) throw new ClaudeCodeError("SIGNED_OUT");
  if (code !== 0 || status?.loggedIn !== true) throw new ClaudeCodeError("STATUS");
  if (status.configDirectory !== undefined && (typeof status.configDirectory !== "string"
    || !path.isAbsolute(status.configDirectory) || path.relative(profile, status.configDirectory) !== "")) {
    throw new ClaudeCodeError("PROFILE");
  }
  const account = status.account;
  if (status.authMethod !== "claude.ai" || status.apiProvider !== "firstParty" || hasOtherAuth(status)
    || (account && hasOtherAuth(account))
    || (account?.authMethod != null && account.authMethod !== status.authMethod)
    || (account?.apiProvider != null && account.apiProvider !== status.apiProvider)) {
    throw new ClaudeCodeError("SOURCE");
  }
  const plan = status.subscriptionType;
  if (!isSubscriptionPlan(plan) || (account?.subscriptionType != null && account.subscriptionType !== plan)) {
    throw new ClaudeCodeError("PLAN");
  }
  return plan;
}

async function verify(runtime, spawn, options, login = false) {
  const profile = runtime.env.CLAUDE_CONFIG_DIR;
  if (!login && signingIn.has(profile)) throw new ClaudeCodeError("LOGIN_BUSY");
  const status = await runClaude("status", runtime, spawn, options);
  checkCancelled(options.signal);
  if (!login && signingIn.has(profile)) throw new ClaudeCodeError("LOGIN_BUSY");
  return verifiedPlan(status, profile);
}

/** Safe discovery metadata only. Never return the host path, environment or account. */
export async function detectClaudeCode(options = {}) {
  const result = { installed: false, signedIn: false };
  try {
    const installation = await locateClaude(options);
    result.installed = true;
    const runtime = await prepareClaude(installation, options);
    const version = await runClaude("version", runtime, installation.spawn, options);
    const match = /^(\d{1,4}\.\d{1,4}\.\d{1,6})(?: \(Claude Code\))?$/.exec(version.stdout.trim());
    if (version.code === 0 && match) result.version = match[1];
    result.plan = await verify(runtime, installation.spawn, options);
    result.signedIn = true;
  } catch (error) {
    checkCancelled(options.signal);
    if (error?.name === "AbortError") throw error;
  }
  return result;
}

async function subscription(login, options) {
  const installation = await locateClaude(options);
  const runtime = await prepareClaude(installation, options);
  const profile = runtime.env.CLAUDE_CONFIG_DIR;
  if (login) {
    if (signingIn.has(profile)) throw new ClaudeCodeError("LOGIN_BUSY");
    signingIn.add(profile);
  }
  try {
    if (login) await runClaude("login", runtime, installation.spawn, options);
    const plan = await verify(runtime, installation.spawn, options, login);
    return { ...runtime, plan };
  } finally {
    if (login) signingIn.delete(profile);
  }
}

/** Per-turn host check. Pass env as-is to the SDK, with settingSources: []. */
export async function requireClaudeCodeSubscription(options = {}) {
  return subscription(false, options);
}

/** Only this explicit connection path may ask the official CLI to sign in. */
export async function connectClaudeCode(input, options = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)
    || !Object.hasOwn(input, "riskAcknowledged") || input.riskAcknowledged !== true
    || !Object.hasOwn(input, "signIn")) throw new ClaudeCodeError("CONSENT");
  const { signIn } = input;
  if (typeof signIn !== "boolean") throw new ClaudeCodeError("CONSENT");
  return subscription(signIn === true, options);
}
