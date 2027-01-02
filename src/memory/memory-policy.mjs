import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { withProviderStoreLock, writeProviderJson } from "../provider-transactions.mjs";
import { normalizeZyraMemoryModelPreference } from "./zyra-memory-model-preferences.mjs";

const defaults = { allowToolChats: false, minRemainingPercent: 25, consolidationModel: "auto" };

function settingsDirectory(dataRoot) {
  if (typeof dataRoot !== "string" || !dataRoot.trim()) throw new Error("Memory requires a data root.");
  const directory = join(resolve(dataRoot), ".zyra");
  const entry = lstatSync(directory, { throwIfNoEntry: false });
  if (entry && !entry.isDirectory()) throw new Error("Invalid memory settings directory.");
  return directory;
}

function normalizePatch(patch) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(patch))
    || Reflect.ownKeys(patch).some(key => !Object.hasOwn(defaults, key))) {
    throw new Error("Invalid memory settings.");
  }
  const result = {};
  if (Object.hasOwn(patch, "allowToolChats")) {
    if (typeof patch.allowToolChats !== "boolean") throw new Error("Expected a switch value for tool-assisted chats.");
    result.allowToolChats = patch.allowToolChats;
  }
  if (Object.hasOwn(patch, "minRemainingPercent")) {
    const percent = patch.minRemainingPercent;
    if (!Number.isInteger(percent) || percent < 0 || percent > 100) throw new Error("Enter a whole percentage from 0 to 100.");
    result.minRemainingPercent = percent;
  }
  if (Object.hasOwn(patch, "consolidationModel")) {
    if (typeof patch.consolidationModel !== "string") throw new Error("Choose a consolidation model.");
    const model = normalizeZyraMemoryModelPreference(patch.consolidationModel);
    if (model.split("/").some(part => !part || part === "." || part === "..")) throw new Error("Invalid consolidation model.");
    result.consolidationModel = model;
  }
  return result;
}

function readPolicyFile(file) {
  try {
    const entry = lstatSync(file);
    if (!entry.isFile() || entry.size > 8192) throw new Error("Invalid memory settings file.");
    return { ...defaults, ...normalizePatch(JSON.parse(readFileSync(file, "utf8"))) };
  } catch (error) {
    if (error.code === "ENOENT") return { ...defaults };
    throw new Error("Memory settings could not be read.");
  }
}

// A damaged file must never opt a thread into learning or be overwritten by a partial update.
export function readMemoryPolicy(dataRoot) {
  try { return readPolicyFile(join(settingsDirectory(dataRoot), "memory-policy.json")); }
  catch { return { ...defaults }; }
}

export async function saveMemoryPolicy(dataRoot, patch) {
  const changes = normalizePatch(patch);
  if (!Object.keys(changes).length) throw new Error("No memory settings to save.");
  const file = join(settingsDirectory(dataRoot), "memory-policy.json");
  return withProviderStoreLock(file, async () => {
    const policy = { ...readPolicyFile(file), ...changes };
    await writeProviderJson(file, policy);
    return policy;
  });
}

// Keep ordinary session IDs readable. Lossy slug replacement would alias distinct threads.
function markerName(threadId) {
  if (typeof threadId !== "string" || !threadId.trim()) return null;
  const id = threadId.trim();
  if (/^[a-zA-Z0-9_.-]{1,120}$/.test(id) && !id.endsWith(".")
    && !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(id)) return id;
  return `~${createHash("sha256").update(id).digest("hex")}`;
}

function markerPath(dataRoot, name, create) {
  const settings = settingsDirectory(dataRoot);
  const memory = join(settings, "memory");
  const mixed = join(memory, "mixed");
  for (const directory of [settings, memory, mixed]) {
    if (create) mkdirSync(directory, { recursive: true, mode: 0o700 });
    const stat = lstatSync(directory, { throwIfNoEntry: false });
    if (!stat) return null;
    if (!stat.isDirectory()) throw new Error("Invalid memory marker directory.");
  }
  return join(mixed, name);
}

export function isMixedThread(dataRoot, threadId) {
  const name = markerName(threadId);
  const file = name && markerPath(dataRoot, name, false);
  const entry = file && lstatSync(file, { throwIfNoEntry: false });
  if (entry && !entry.isFile()) throw new Error("Invalid mixed thread marker.");
  return Boolean(entry);
}

export function markMixedThread(dataRoot, threadId) {
  const name = markerName(threadId);
  if (!name) throw new Error("A mixed thread requires a thread ID.");
  const file = markerPath(dataRoot, name, true);
  try {
    writeFileSync(file, "", { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error.code !== "EEXIST" || !lstatSync(file).isFile()) throw error;
  }
  return true;
}
