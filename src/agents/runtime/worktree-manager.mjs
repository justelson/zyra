import { execFile } from "node:child_process";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export class WorktreeManager {
  constructor(options = {}) {
    this.project = path.resolve(options.project ?? process.cwd());
    this.root = path.resolve(options.root ?? path.join(this.project, ".zyra", "agent-worktrees"));
    this.records = new Map();
  }

  async create(runId, options = {}) {
    const gitRoot = (await git(this.project, ["rev-parse", "--show-toplevel"])).trim();
    const safeId = safeSegment(runId);
    const fleet = safeSegment(options.fleetId ?? "fleet").slice(0, 16);
    const directory = path.join(this.root, fleet, safeId);
    const branch = `zyra-agent/${fleet}/${safeId}`;
    const previous = this.records.get(runId);
    if (previous && previous.status !== "removed") {
      if (previous.directory !== directory || previous.gitRoot !== gitRoot || previous.branch !== branch || !(await owned(previous))) {
        throw new Error("Cannot safely reopen this agent worktree. Retained files have been preserved.");
      }
      previous.status = "active";
      return { ...previous };
    }
    const baseCommit = (await git(gitRoot, ["rev-parse", "--verify", "--end-of-options", options.baseCommit || previous?.baseCommit || "HEAD"])).trim();
    await mkdir(path.dirname(directory), { recursive: true });
    if (path.relative(await realpath(this.root), await realpath(path.dirname(directory))) !== fleet) {
      throw new Error("Worktree parent is outside the designated root.");
    }
    await git(gitRoot, ["worktree", "add", "-b", branch, directory, baseCommit]);
    const record = { runId, gitRoot, directory, branch, baseCommit, ownership:randomUUID(), status: "active", createdAt: new Date().toISOString() };
    // An untracked marker inside the checkout would make every idle worktree dirty.
    await writeFile(await marker(directory), record.ownership, { mode: 0o600, flag: "wx" });
    this.records.set(runId, record);
    return { ...record };
  }

  async inspect(runId) {
    const record = this.records.get(runId);
    if (!record) throw new Error(`Worktree record not found: ${runId}.`);
    const output = await git(record.directory, ["status", "--porcelain=v1", "-z", "--no-renames", "--ignored=matching", "-uall", "--ignore-submodules=none"]);
    const changes = output.split("\\0").filter(Boolean);
    const changedFiles = changes.filter(line => !line.startsWith("!! ")).map(line => line.slice(3));
    const head = (await git(record.directory, ["rev-parse", "HEAD"])).trim();
    return { ...record, changedFiles, dirty: changes.length > 0 || head !== record.baseCommit };
  }

  async finish(runId) {
    const record = this.records.get(runId);
    if (!record || record.status === "removed") return record;
    try {
      if (!await owned(record)) return this.markRetained(runId, "ownership could not be confirmed");
      const inspected = await this.inspect(runId);
      if (inspected.dirty) return { ...this.markRetained(runId), changedFiles: inspected.changedFiles };
      await git(record.gitRoot, ["worktree", "remove", "--", record.directory]);
      record.status = "removed";
      record.completedAt = new Date().toISOString();
      // Never force-delete or modify a branch that moved.
      if ((await git(record.gitRoot, ["rev-parse", "refs/heads/" + record.branch])).trim() === record.baseCommit) {
        await git(record.gitRoot, ["branch", "-d", "--", record.branch]);
      }
      return { ...record };
    } catch {
      if (record.status === "removed") return { ...record, branchRetained:true };
      return this.markRetained(runId, "cleanup could not be verified");
    }
  }

  markRetained(runId, reason = "awaiting explicit integration") {
    const record = this.records.get(runId);
    if (!record) return null;
    const next = { ...record, status: "retained", retainedReason: reason, completedAt: new Date().toISOString() };
    this.records.set(runId, next);
    return next;
  }

  restore(records = []) {
    for (const record of records) if (record?.runId && record?.directory) this.records.set(record.runId, { ...record });
  }

  list() {
    return [...this.records.values()].map((record) => ({ ...record }));
  }
}

async function marker(directory) {
  const gitDir = (await git(directory, ["rev-parse", "--absolute-git-dir"])).trim();
  return path.join(gitDir, "zyra-owner");
}

async function owned(record) {
  if (!record.ownership || await realpath(record.directory) !== path.resolve(record.directory)) return false;
  const root = (await git(record.directory, ["rev-parse", "--show-toplevel"])).trim();
  if (path.relative(record.directory, root) || path.relative(record.gitRoot, record.directory) === "") return false;
  const branch = (await git(record.directory, ["symbolic-ref", "HEAD"])).trim();
  return branch === "refs/heads/" + record.branch && await readFile(await marker(record.directory), "utf8") === record.ownership;
}

async function git(cwd, args) {
  try {
    const { stdout } = await execFileAsync("git", args, { cwd, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
    return stdout;
  } catch (error) {
    const detail = String(error?.stderr ?? error?.message ?? error).trim();
    throw new Error(`git ${args.join(" ")} failed: ${detail}`);
  }
}

function safeSegment(value) {
  const text = String(value ?? "").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
  if (!text) throw new Error("Worktree id is invalid.");
  return text.slice(0, 48);
}
