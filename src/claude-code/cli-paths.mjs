import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, chmod, lstat, mkdir, open, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const windows = process.platform === "win32";
const binary = windows ? "claude.exe" : "claude";
const appRoot = fileURLToPath(new URL("../../", import.meta.url));
const runFile = promisify(execFile);

function localAbsolute(value) {
  // win32.isAbsolute also accepts drive-relative-rooted and network paths.
  return typeof value === "string" && (windows ? /^[a-z]:[\\/]/i.test(value) : path.isAbsolute(value));
}

function inside(root, file) {
  const relative = path.relative(root, file);
  return !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`);
}

// Filter both the PATH entry and its destination (including junctions). Never
// let an empty element, project-local tool or npm shim turn into a command.
export async function claudeSearchPaths(value, project) {
  const roots = [process.cwd(), appRoot, project].filter(Boolean).map(dir => path.resolve(dir));
  const excluded = [...roots, ...await Promise.all(roots.map(dir => realpath(dir).catch(() => dir)))];
  const allowed = file => localAbsolute(file) && !file.includes(path.delimiter)
    && !excluded.some(dir => inside(dir, file)) && !/(^|[\\/])node_modules([\\/]|$)/i.test(file);
  const entries = [...new Set((value || "").split(path.delimiter).filter(allowed))];
  const resolved = await Promise.all(entries.map(dir => realpath(dir).catch(() => null)));
  const directories = [...new Set(resolved.filter(allowed))];
  return { directories, allowed };
}

export async function nativeExecutable(file, allowed) {
  try {
    if (!allowed(file)) return;
    const target = await realpath(file);
    if (!allowed(target) || (windows && !target.toLowerCase().endsWith(".exe"))) return;
    const info = await stat(target);
    if (!info.isFile()) return;
    if (!windows && ((info.mode & 0o022) || ![0, process.getuid()].includes(info.uid))) return;
    await access(target, constants.X_OK);
    const handle = await open(target, "r");
    try {
      const magic = Buffer.alloc(4);
      if ((await handle.read(magic, 0, magic.length, 0)).bytesRead !== magic.length) return;
      const native = windows ? magic.readUInt16BE() === 0x4d5a
        : process.platform === "darwin" ? [0xcffaedfe, 0xfeedfacf, 0xcafebabe, 0xcafebabf].includes(magic.readUInt32BE())
          : magic.readUInt32BE() === 0x7f454c46;
      if (native) return target;
    } finally { await handle.close(); }
  } catch { /* Missing or inaccessible candidate. */ }
}

// Only the app's own pinned optional dependency is eligible, never a package
// resolved relative to the chat workspace, NODE_PATH, or a renderer value.
export async function bundledClaudeExecutable() {
  const scope = path.join(appRoot, "node_modules", "@anthropic-ai");
  const platform = `${process.platform}-${process.arch}`;
  try {
    const manifest = JSON.parse(await readFile(path.join(scope, "claude-agent-sdk", "manifest.json"), "utf8"));
    for (const key of process.platform === "linux" ? [platform, `${platform}-musl`] : [platform]) {
      const entry = manifest.platforms?.[key];
      if (entry?.binary !== binary) continue;
      const file = path.join(scope, `claude-agent-sdk-${key}`, binary);
      const executable = await nativeExecutable(file, target => path.relative(file, target) === "");
      if (executable && (await stat(executable)).size === entry.size) return executable;
    }
  } catch { /* Optional SDK binary not installed. */ }
}

export async function findClaudeExecutable({ directories, allowed }) {
  const standard = [path.join(homedir(), ".local", "bin")];
  if (!windows) standard.push("/opt/homebrew/bin", "/usr/local/bin", "/usr/bin");
  for (const dir of new Set([...standard, ...directories])) {
    const executable = await nativeExecutable(path.join(dir, binary), allowed);
    if (executable) return executable;
  }
  return bundledClaudeExecutable();
}

// This is the entire environment, not a patch over process.env. No credentials,
// proxy/base URL overrides, provider selection, browser commands or preload hooks.
export function claudeEnvironment(directories, profile) {
  const env = {
    // An empty PATH string can resolve helpers relative to the working directory.
    ...(directories.length ? { PATH: directories.join(path.delimiter) } : {}),
    CLAUDE_CONFIG_DIR: profile,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_AUTOUPDATER: "1",
    CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL: "1",
    ENABLE_CLAUDEAI_MCP_SERVERS: "false",
  };
  for (const key of [
    "HOME", "USER", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR", "TEMP", "TMP",
    "DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS",
    "SystemRoot", "WINDIR", "USERPROFILE", "USERNAME", "HOMEDRIVE", "HOMEPATH",
    "APPDATA", "LOCALAPPDATA", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432",
  ]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

async function privateWindowsDirectory(directory, signal, created) {
  // mkdir/chmod mode bits do not limit Windows access. Use system binaries
  // directly, with the process user's SID (not an environment-supplied name).
  const SystemRoot = process.env.SystemRoot;
  if (!localAbsolute(SystemRoot)) throw new Error();
  const cwd = path.join(SystemRoot, "System32");
  const run = async (name, args) => (await runFile(path.join(cwd, name), args, {
    cwd, env: { SystemRoot }, signal, timeout: 5000, maxBuffer: 16384,
    shell: false, windowsHide: true,
  })).stdout;
  const identity = await run("whoami.exe", ["/user", "/fo", "csv", "/nh"]);
  const sid = identity.match(/"(S-1-[0-9-]+)"\s*$/)?.[1];
  if (!sid) throw new Error();
  await run("icacls.exe", [directory, "/inheritance:r", "/grant:r", `*${sid}:(OI)(CI)F`, "/L"]);
  // Some Windows versions materialize inherited SYSTEM and Administrators
  // grants while applying /grant:r. Restrict only the empty directory we just
  // created. Never remove another explicit grant on an existing profile.
  if (created) {
    await run("icacls.exe", [directory, "/remove:g", "*S-1-5-18", "*S-1-5-32-544", "/L"]);
  }
  const acl = await run("icacls.exe", [directory, "/L"]);
  const entries = acl.match(/:(?:\([^)\r\n]+\))+[ \t]*$/gm);
  if (entries?.length !== 1 || entries[0].trim() !== ":(OI)(CI)(F)") throw new Error();
}

// Match Desktop's active agent-server namespace. Preview, Stable and source
// can share a home directory but must never share sign-in or consent.
export function claudeStateDirectory(dataRoot) {
  const scoped = dataRoot === undefined && process.env.ZYRA_STATE_DIR?.trim();
  if (scoped) {
    if (!localAbsolute(scoped)) throw new Error('Invalid Claude Code state directory.');
    return path.resolve(scoped);
  }
  const root = dataRoot ?? (process.env.ZYRA_DATA_ROOT || homedir());
  if (!localAbsolute(root)) throw new Error('Invalid Claude Code data root.');
  return path.join(root, '.zyra');
}

export async function prepareClaudeProfile(dataRoot, signal) {
  const parent = claudeStateDirectory(dataRoot);
  const profile = path.join(parent, "claude-code");
  let created = false;
  for (const directory of [parent, profile]) {
    const firstCreated = await mkdir(directory, { recursive: true, mode: 0o700 });
    // Node may return a namespaced Windows path. An existing directory returns
    // undefined; compare the normalized names so only our new leaf qualifies.
    if (directory === profile && firstCreated !== undefined) {
      created = path.toNamespacedPath(firstCreated) === path.toNamespacedPath(profile);
    }
    const info = await lstat(directory);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error();
    if (!windows && (info.uid !== process.getuid() || (directory === parent && (info.mode & 0o022)))) throw new Error();
  }
  if (windows) await privateWindowsDirectory(profile, signal, created);
  else await chmod(profile, 0o700);
  return profile;
}
