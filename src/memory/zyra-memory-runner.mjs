import { statSync } from 'node:fs';
import path from "node:path";
import { readMemoryState, writeMemoryState } from './zyra-memory-store.mjs';
import { isMixedThread, readMemoryPolicy } from './memory-policy.mjs';
import { contributionFence, memoryBoundary, withMemoryLock } from './memory-privacy.mjs';
import { memoryQuotaDelay } from './memory-quota.mjs';
import { resolveZyraMemoryModelSelection } from './zyra-memory-model-preferences.mjs';
import { ZYRA_MEMORY_WORKER_SYSTEM_PROMPT } from "./zyra-memory-harness-worker.mjs";
import {
  buildZyraPhase2WorkerPrompt,
  buildZyraStage1WorkerPrompt,
  claimZyraPhase2Job,
  completeZyraPhase2Job,
  completeZyraStage1Job,
  completeZyraStage1JobNoOutput,
  ensureZyraMemory,
  failZyraPhase2Job,
  failZyraStage1Job,
  normalizeZyraStage1WorkerOutput,
  parseZyraMemoryWorkerJson,
  prepareZyraCurrentStage1Job,
  prepareZyraMemoryWorkspace,
  prepareZyraPhase2Workspace,
  resetZyraMemoryWorkspaceBaseline,
  runZyraMemoryStartup,
  writeZyraPhase2WorkerOutput,
} from "../zyra-memory.mjs";

const DEFAULT_MODEL = "openai-codex/gpt-5.6-sol";

export function createZyraMemoryRunner(services = {}) {
  const root = path.resolve(services.root ?? process.cwd());
  const runnerServices = { ...services, root };
  return {
    runConsolidation: (runtime, options = {}) => runMemoryConsolidation(runtime, {
      ...options,
      root: path.resolve(options.root ?? root),
    }, runnerServices),
    startBackgroundStartup: (runtime, options = {}) => startMemoryBackgroundStartup(runtime, {
      ...options,
      root: path.resolve(options.root ?? root),
    }, runnerServices),
  };
}

export async function runMemoryConsolidation(runtime, options = {}, services = {}) {
  const root = path.resolve(options.root ?? services.root ?? process.cwd());
  const boundary = memoryBoundary(root);
  if (boundary.blocked || runtime?.memoryEnabled === false || runtime?.memoryContribute === false) return { skipped: true };
  const policy = readMemoryPolicy(root);
  // Older bridge callers only supplied their standard idle cooldown.
  const automatic = options.automatic ?? (options.phase2CooldownSeconds === 900);
  const initial = ensureZyraMemory(root);
  prepareZyraMemoryWorkspace(root);
  const modelSelection = options.model
    ? { model: options.model, thinking: options.thinking }
    : await services.resolveModelSelection?.(runtime)
      ?? { model: selectedRuntimeModel(runtime, services.defaultModel), thinking: options.thinking };
  const model = options.stage1Model ?? modelSelection.model ?? selectedRuntimeModel(runtime, services.defaultModel);
  const thinking = options.thinking ?? modelSelection.thinking ?? runtime?.thinkingState?.value ?? runtime?.thinking ?? 'medium';
  const phase2Model = options.phase2Model ?? policy.consolidationModel;
  const consolidation = options.phase2Model == null && phase2Model !== 'auto'
    ? resolveZyraMemoryModelSelection({ preference: phase2Model }) : undefined;
  const stage1Options = {
    ...options, model, thinking: options.stage1Thinking ?? thinking,
    minimum: automatic ? policy.minRemainingPercent : 0,
  };
  const phase2Options = {
    ...stage1Options, boundary,
    model: phase2Model === 'auto' ? model : phase2Model,
    thinking: options.phase2Thinking ?? options.thinking ?? consolidation?.thinking ?? thinking,
  };
  const previousPrepared = preparedJobsFromStartup(runtime?.memoryStartup);
  const startup = options.skipStartup
    ? { claimed: 0, prepared: [], pruned: [] }
    : runZyraMemoryStartup(root, runtime, {
      maxClaimed: options.maxStartupClaims ?? 2,
      minIdleMinutes: options.minIdleMinutes,
    });
  if (runtime) runtime.memoryStartup = startup;

  // The startup report survives the pass that consumed it. Only hand off
  // tickets still owned and pending in the ledger, never completed work.
  const ledger = previousPrepared.length ? readMemoryState(root) : undefined;
  const prepared = collectPreparedMemoryJobs([
    ...previousPrepared.filter(prep => {
      const job = ledger.jobs.memory_stage1?.[prep.threadId];
      return job?.status === 'prepared' && job.ownershipToken === prep.ownershipToken
        && (ledger.threadMemoryModes[prep.threadId] ?? 'enabled') === 'enabled';
    }),
    ...preparedJobsFromStartup(startup),
    ...(options.includeCurrent === false || (automatic && extractedBeforeQuotaPause(initial, runtime))
      ? [] : [prepareZyraCurrentStage1Job(root, runtime, options.currentJobOptions)]),
  ]);
  const stage1 = {
    considered: prepared.length,
    succeeded: 0,
    noOutput: 0,
    failed: 0,
    skipped: 0,
    threadIds: [],
    errors: [],
  };

  const failedSources = [];
  let quotaRetryAfterMs = 0;
  for (const prep of prepared) {
    options.signal?.throwIfAborted();
    if (prep.status && prep.status !== "prepared" && prep.status !== "claimed") {
      if (prep.status.startsWith('skipped_retry_')) failedSources.push(prep.threadId);
      stage1.skipped += 1;
      continue;
    }
    if (!prep.ownershipToken && !prep.claim?.ownershipToken) {
      stage1.skipped += 1;
      continue;
    }

    const claim = {
      threadId: prep.threadId,
      ownershipToken: prep.ownershipToken ?? prep.claim?.ownershipToken,
    };

    try {
      // An interrupted or legacy chat can first reveal tool use when its
      // JSONL opens. Recheck before releasing any prepared text.
      const fence = contributionFence(root, claim.threadId);
      const job = readMemoryState(root).jobs.memory_stage1?.[claim.threadId];
      if (fence.blocked || !job || job.ownershipToken !== claim.ownershipToken
        || (fence.after && !(Date.parse(job.sourceUpdatedAt) > fence.after))
        || (isMixedThread(root, claim.threadId) && !readMemoryPolicy(root).allowToolChats)) {
        if (job?.ownershipToken === claim.ownershipToken) completeZyraStage1JobNoOutput(root, claim);
        stage1.skipped += 1;
        continue;
      }
      const rawOutput = await sampleStage1Memory(prep, runtime, stage1Options, services);
      const parsed = await parseMemoryWorkerOutput(
        rawOutput,
        ["rollout_summary", "rollout_slug", "raw_memory"],
        runtime,
        stage1Options,
        services,
      );
      const normalized = normalizeZyraStage1WorkerOutput(parsed);
      if (normalized.isEmpty) {
        if (completeZyraStage1JobNoOutput(root, claim)) {
          stage1.noOutput += 1;
          stage1.threadIds.push(prep.threadId);
        } else {
          stage1.failed += 1;
          stage1.errors.push(`${prep.threadId}: stale stage-1 claim`);
        }
        continue;
      }

      if (await withMemoryLock(root, () => completeZyraStage1Job(root, claim, normalized))) {
        stage1.succeeded += 1;
        stage1.threadIds.push(prep.threadId);
      } else {
        stage1.failed += 1;
        stage1.errors.push(`${prep.threadId}: stale stage-1 claim`);
      }
    } catch (error) {
      if (error instanceof LowMemoryQuota) {
        await withMemoryLock(root, () => deferQuotaClaim(root, claim));
        stage1.skipped += 1;
        quotaRetryAfterMs = Math.max(quotaRetryAfterMs, error.delay);
        continue;
      }
      failZyraStage1Job(root, claim, error);
      failedSources.push(prep.threadId);
      stage1.failed += 1;
      stage1.errors.push(`${prep.threadId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const latestBoundary = memoryBoundary(root);
  if (latestBoundary.blocked || latestBoundary.after !== boundary.after) return { skipped: true, reason: 'memory cleared' };
  const phase2 = await runPhase2MemoryWorker(root, runtime, phase2Options, services);
  const result = { root, startup, stage1, phase2 };
  quotaRetryAfterMs = Math.max(quotaRetryAfterMs, phase2.quotaRetryAfterMs ?? 0);
  if (quotaRetryAfterMs) Object.assign(result, { lowQuota: true, quotaRetryAfterMs });
  const phase2Blocked = phase2.status === 'failed' || phase2.status === 'skipped_retry_unavailable';
  if (failedSources.length || phase2Blocked) {
    // The server's short transport retries must not race the durable job
    // backoff and turn a deferred check into an apparent recovery.
    const { jobs } = readMemoryState(root);
    const failures = failedSources.map(id => jobs.memory_stage1?.[id]);
    if (phase2Blocked) failures.push(jobs.memory_consolidate_global?.global);
    const retryAt = Math.max(...failures.map(job => Date.parse(job?.retryAt) || 0));
    result.retryAfterMs = retryAt ? Math.max(0, retryAt - Date.now()) : null;
  }
  return result;
}

export function startMemoryBackgroundStartup(runtime, options = {}, services = {}) {
  if (options.disabled || process.env.ZYRA_MEMORY_BACKGROUND === "0") {
    const skipped = Promise.resolve({ skipped: true, reason: "disabled" });
    if (runtime) runtime.memoryBackgroundStartup = skipped;
    return skipped;
  }

  const delayMs = Math.max(0, Number(options.delayMs ?? 1200));
  const task = new Promise((resolve) => {
    setTimeout(() => {
      runMemoryConsolidation(runtime, {
        root: options.root ?? services.root,
        automatic: true,
        includeCurrent: false,
        maxStartupClaims: options.maxStartupClaims ?? 2,
        minIdleMinutes: options.minIdleMinutes,
        phase2CooldownSeconds: options.phase2CooldownSeconds ?? 0,
      }, services)
        .then(resolve)
        .catch((error) => {
          resolve({
            skipped: false,
            error: error instanceof Error ? error.message : String(error),
          });
        });
    }, delayMs);
  });
  if (runtime) runtime.memoryBackgroundStartup = task;
  return task;
}

function collectPreparedMemoryJobs(jobs) {
  const byThreadId = new Map();
  for (const job of jobs) {
    if (!job?.threadId) continue;
    byThreadId.set(job.threadId, job);
  }
  return [...byThreadId.values()];
}

function preparedJobsFromStartup(startup) {
  if (Array.isArray(startup?.preparedJobs)) return startup.preparedJobs;
  if (Array.isArray(startup?.prepared)) return startup.prepared;
  return [];
}

class LowMemoryQuota extends Error {
  constructor(delay) {
    super('Automatic memory paused for low quota.');
    this.delay = delay;
  }
}

async function checkQuota(options, services, sessionId) {
  if (!options.minimum) return;
  const delay = await memoryQuotaDelay({
    model: options.model, minimum: options.minimum, sessionId, signal: options.signal,
  }, services.quotaSources);
  options.signal?.throwIfAborted();
  if (delay) throw new LowMemoryQuota(delay);
}

// A pause is neither a failed attempt nor a completed job. Release only our
// own lease so the next idle pass (or a manual run) can reclaim it immediately.
function deferQuotaClaim(root, claim) {
  const state = readMemoryState(root);
  const job = claim.threadId ? state.jobs.memory_stage1?.[claim.threadId] : state.jobs.memory_consolidate_global?.global;
  if (!claim.ownershipToken || job?.ownershipToken !== claim.ownershipToken || !['prepared', 'running'].includes(job.status)) return;
  job.status = 'low_quota';
  delete job.ownershipToken;
  delete job.leaseUntil;
  writeMemoryState(root, state);
}

// The current chat, unlike startup sources, is normally claimed unconditionally.
// A deferred consolidation must not pay for the same extraction on every retry.
function extractedBeforeQuotaPause(state, runtime) {
  if (state.jobs.memory_consolidate_global?.global?.status !== 'low_quota') return false;
  const manager = runtime?.session?.sessionManager;
  const job = state.jobs.memory_stage1?.[manager?.getSessionId?.()];
  const file = manager?.getSessionFile?.();
  return file && ['succeeded', 'succeeded_no_output'].includes(job?.status) && job.sourcePath === path.resolve(file)
    && statSync(file, { throwIfNoEntry: false })?.mtime.toISOString() === job.sourceUpdatedAt;
}

async function sampleStage1Memory(prep, runtime, options, services) {
  await checkQuota(options, services);
  const prompt = buildZyraStage1WorkerPrompt(prep);
  if (typeof options.stage1Sampler === "function") {
    return options.stage1Sampler({ prep, runtime, prompt });
  }
  return runInternalZyraMemoryPrompt(runtime, prompt, { ...options, source: 'memory-stage1' }, services);
}

async function runPhase2MemoryWorker(root, runtime, options, services) {
  const claim = claimZyraPhase2Job(root, {
    cooldownSeconds: options.phase2CooldownSeconds ?? 0,
    leaseSeconds: options.phase2LeaseSeconds,
    force: options.forcePhase2,
  });
  if (claim.status !== "claimed") {
    return { status: claim.status };
  }

  try {
    const workspace = prepareZyraPhase2Workspace(root, options.phase2WorkspaceOptions);
    if (!workspace.diff.hasChanges) {
      const completed = completeZyraPhase2Job(root, claim, workspace.selectedOutputs);
      return {
        status: completed ? "succeeded_no_workspace_changes" : "failed",
        selected: workspace.selectedOutputs.length,
      };
    }

    const rawOutput = await samplePhase2Memory(root, runtime, options, services);
    const parsed = await parseMemoryWorkerOutput(rawOutput, ["memory_summary", "memory_handbook"], runtime, options, services);
    return await withMemoryLock(root, () => {
      const boundary = memoryBoundary(root);
      const current = readMemoryState(root).jobs.memory_consolidate_global?.global;
      if (boundary.blocked || boundary.after !== options.boundary.after || current?.ownershipToken !== claim.ownershipToken) {
        return { status: 'skipped_stale_claim' };
      }
      options.signal?.throwIfAborted();
      const write = writeZyraPhase2WorkerOutput(root, parsed);
      resetZyraMemoryWorkspaceBaseline(root);
      const completed = completeZyraPhase2Job(root, claim, write.selectedOutputs);
      return {
        status: completed ? 'succeeded' : 'failed',
        selected: write.selectedOutputs.length,
        summaryPath: write.summaryPath,
        handbookPath: write.handbookPath,
        skillsWritten: write.skillsWritten,
        skillsDeleted: write.skillsDeleted,
        workspaceDiffPath: workspace.workspaceDiffPath,
      };
    });
  } catch (error) {
    if (error instanceof LowMemoryQuota) {
      await withMemoryLock(root, () => deferQuotaClaim(root, claim));
      return { status: 'skipped_low_quota', quotaRetryAfterMs: error.delay };
    }
    failZyraPhase2Job(root, claim, error);
    return {
      status: "failed",
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

async function samplePhase2Memory(root, runtime, options, services) {
  await checkQuota(options, services);
  const prompt = buildZyraPhase2WorkerPrompt(root, options.phase2PromptOptions);
  if (typeof options.phase2Sampler === "function") {
    return options.phase2Sampler({ root, runtime, prompt });
  }
  return runInternalZyraMemoryPrompt(runtime, prompt, { ...options, source: 'memory-phase2' }, services);
}

async function parseMemoryWorkerOutput(rawOutput, requiredKeys, runtime, options = {}, services = {}) {
  if (typeof rawOutput !== "string") return rawOutput;
  try {
    return parseZyraMemoryWorkerJson(rawOutput, requiredKeys);
  } catch (error) {
    if (options.disableRepair) throw error;
    // The first reply can change the cached limits. Repair stays on its phase's
    // route; an explicit repair model must not move the data to another provider.
    const model = options.repairModel ?? options.model;
    if (model.split('/', 1)[0] !== options.model.split('/', 1)[0]) throw error;
    await checkQuota(options, services);
    if (model !== options.model) await checkQuota({ ...options, model }, services);
    const prompt = buildMemoryJsonRepairPrompt(rawOutput, requiredKeys, error);
    const repaired = typeof options.repairSampler === "function"
      ? await options.repairSampler({ prompt, rawOutput, requiredKeys, error })
      : await runInternalZyraMemoryPrompt(runtime, prompt, {
        model, minimum: options.minimum,
        thinking: options.repairThinking ?? options.thinking,
        signal: options.signal,
        source: "memory-json-repair",
      }, services);
    return parseZyraMemoryWorkerJson(repaired, requiredKeys);
  }
}

function buildMemoryJsonRepairPrompt(rawOutput, requiredKeys, error) {
  return [
    "Repair this internal Zyra memory worker output.",
    "Return exactly one valid JSON object and nothing else.",
    `Required keys: ${requiredKeys.join(", ")}`,
    `Parser error: ${error instanceof Error ? error.message : String(error)}`,
    "",
    "<broken_output>",
    String(rawOutput ?? "").slice(0, 60000),
    "</broken_output>",
  ].join("\n");
}

async function runInternalZyraMemoryPrompt(runtime, prompt, options = {}, services = {}) {
  const model = options.model ?? selectedRuntimeModel(runtime, services.defaultModel);
  if (typeof services.runTextPrompt === "function") {
    const result = await services.runTextPrompt({
      runtime,
      model,
      prompt,
      systemPrompt: ZYRA_MEMORY_WORKER_SYSTEM_PROMPT,
      thinking: options.thinking,
      signal: options.signal,
      source: options.source ?? "memory-worker",
    });
    if (result !== undefined) {
      if (typeof result !== "string") throw new Error("Memory text prompt service must return text.");
      return result;
    }
  }
  if (typeof services.createWorkerSession !== "function") throw new Error("Memory worker session factory is not configured.");
  const worker = await services.createWorkerSession({
    runtime,
    model,
    thinking: options.thinking,
    source: options.source ?? "memory-worker",
  });
  const workerSession = worker?.session ?? worker;
  if (!workerSession?.prompt) {
    throw new Error("Memory worker session factory did not return a prompt-capable session.");
  }

  const abort = () => { void workerSession.abort?.(); };
  options.signal?.addEventListener("abort", abort, { once: true });
  try {
    options.signal?.throwIfAborted();
    const selected = workerSession.model;
    if (selected?.provider && selected?.id && `${selected.provider}/${selected.id}` !== model) {
      throw new Error('The selected memory model is unavailable.');
    }
    if (options.minimum) await checkQuota(options, services, workerSession.sessionManager?.getSessionId?.());
    await workerSession.prompt(prompt, { source: options.source ?? "memory-worker" });
    const lastMessage = workerSession.state?.messages?.at?.(-1);
    if (lastMessage?.role !== "assistant") return "";
    if (lastMessage.stopReason === "error" || lastMessage.stopReason === "aborted") {
      throw new Error(lastMessage.errorMessage || `Memory worker request ${lastMessage.stopReason}`);
    }
    return extractAssistantText(lastMessage.content);
  } finally {
    options.signal?.removeEventListener("abort", abort);
    await workerSession.dispose?.();
  }
}

function selectedRuntimeModel(runtime, fallback = DEFAULT_MODEL) {
  const model = runtime?.session?.model;
  if (model?.provider && model?.id) return `${model.provider}/${model.id}`;
  return runtime?.model ?? fallback;
}

function extractAssistantText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((part) => part?.type === "text")
    .map((part) => part.text ?? "")
    .join("");
}
