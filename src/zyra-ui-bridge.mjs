import { createPredictionTurn } from './prompt-predictions.mjs';
import { createPermissionQuestion, readPermissionDecision } from './permission-question.mjs';
import { normalizeCodexServiceTierPreference } from './codex-service-tier-preference.mjs';
import { normalizePromptImages } from './prompt-images.mjs';
import { normalizeReasoningChoice } from './reasoning-choices.mjs';
import { resolveSessionThinkingModel } from './thinking-levels.mjs';
import { refreshSelectedCodexCapabilities } from './openai-model-catalog.mjs';
import { pingActiveModel } from './model-ping.mjs';
import { abortManagedBashForegroundJobs, assertManagedBashCleanup, listManagedBashJobs, stopManagedBashJobs } from './managed-bash-tool.mjs';
import { assistantMessageCost } from './model-pricing/message-cost.mjs';
import { normalizeCanonicalMessageSourceId } from './message-identity.mjs';
import { createUserTurnContinuity, readUserTurnRootMessageId } from './user-turn-continuity.mjs';
import { ensureSessionDurable } from './agent-server/session-durability.mjs';
import { sessionPreferences } from './session-preferences.mjs';
import { refreshSavedProviderModels, registerSavedProviders, syncClaudeCodeProvider, syncLocalAgentProvider } from "./provider-connections.mjs";
import { stopHarnessServe } from './opencode-harness.mjs';
import { HARNESS_PROVIDER_ID } from "./opencode-harness.mjs";
import { CLAUDE_CODE_ID, CLAUDE_CODE_LABEL } from './claude-code/sdk.mjs';
import { isLocalAgent, isLocalAgentModel, localAgentDefinitions } from './local-agents/launch.mjs';
import { HarnessTransportBrokerClient, borrowedHarnessHooks } from './agent-server/harness-transport-broker.mjs';
import { createIdleMemoryScheduler } from "./memory/idle-memory-scheduler.mjs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import readline from "node:readline";
import { pathToFileURL } from "node:url";
import { normalizeAgentSurfaceTool } from "./agent-surface.mjs";
import { formatRequestUserInputContinuationPrompt, normalizeRequestUserInputQuestions } from "./request-user-input.mjs";
import { classifyRecoveryError } from "./network-recovery.mjs";
import { AgentControlBridgeClient } from "./agent-control/bridge-client.mjs";
import { ThreadBridgeClient } from './threads/bridge-client.mjs';
import { deliverThreadMessage } from './threads/delivery.mjs';
import { agentEndOutcome } from './agent-server/agent-end-outcome.mjs';
import { revokePluginRuntime } from "./plugins/revoke-runtime.mjs";
import { startTemporaryBrowserRelay } from "./agent-control/temporary-browser-relay.mjs";
import { appendCanonicalMessage, findCanonicalMessageReceipt } from "./agent-server/canonical-message-ledger.mjs";
import { resolveLiveContextUsage } from "./live-context-usage.mjs";
import { normalizeZyraPermissionMode } from "./permission-mode.mjs";
import { createZyraPermissionReviewer } from "./zyra-permission-reviewer.mjs";
import {
  ASSISTANT_ACTION_BATCH_TOOL_NAME,
  normalizeAssistantActionBatchIntent,
} from "./assistant-action-batch-tool.mjs";

const root = path.resolve(process.env.ZYRA_ROOT ?? path.resolve(import.meta.dirname, ".."));
const sdkPath = path.join(root, "src", "zyra-sdk.mjs");

let sdkPromise;
let runtime;
let unsubscribe;
let unsubscribeManagedBash;
let unsubscribeFleet;
let unsubscribeChildSessions;
let temporaryBrowserRelay;
let activePermissionMode = "approval-required";
let permissionReviewer;
let liveContextBaselineTokens;
let lastLiveContextPublishedAt = 0;
let activeActionBatchIntent;
const ZYRA_CHAT_CONFIG_CUSTOM_TYPE = "zyra.chat-config.v1";
const pendingPermissionRequests = new Map();
const pendingUserInputRequests = new Map();
const controlBridgeClient = new AgentControlBridgeClient({ send: (message) => send(message) });
const threadBridgeClient = new ThreadBridgeClient(message => send(message));
const harnessTransportBroker = new HarnessTransportBrokerClient(message => send(message));

import { bridgeTextEncoder } from './agent-server/bridge-text-stream.mjs';
const encodePacket = process.argv.includes('--zyra-bridge-text-v1') ? bridgeTextEncoder() : null;

function stringifyProtocol(value) {
  return JSON.stringify(value);
}

function send(message) {
  process.stdout.write(`${stringifyProtocol(encodePacket ? encodePacket(message) : message)}\n`);
}

function sendResponse(id, ok, payload = {}) {
  send({ type: "response", id, ok, ...payload });
}

function requestToolPermission(request = {}) {
  const requestId = `permission:${randomUUID()}`;
  const question = createPermissionQuestion(request);
  return new Promise((resolve) => {
    const timer = setTimeout(() => finishPermissionQuestion(requestId, {}, true, 'Approval timed out.'), 10 * 60 * 1000);
    timer.unref?.();
    const cancel = () => {
      if (pendingPermissionRequests.has(requestId)) finishPermissionQuestion(requestId, {}, true, 'Agent stopped.');
    };
    pendingPermissionRequests.set(requestId, { resolve, timer, question, unlink: () => request.signal?.removeEventListener('abort', cancel) });
    if (request.signal?.aborted) return cancel();
    request.signal?.addEventListener('abort', cancel, { once:true });
    publishUserInputRequest({ questions: [question], mode: 'async' }, requestId);
  });
}

function reviewToolPermission(request = {}) {
  if (activePermissionMode !== "auto-review") {
    return Promise.resolve({ decision: "ask", reason: "Automatic permission review is not active for this mode." });
  }
  syncPermissionReviewer();
  if (!permissionReviewer) {
    return Promise.resolve({ decision: "ask", reason: "Automatic review is unavailable." });
  }
  return permissionReviewer.review({
    ...request,
    userRequest: latestUserRequest(),
  });
}

function latestUserRequest() {
  const messages = Array.isArray(runtime?.session?.state?.messages)
    ? runtime.session.state.messages
    : [];
  const message = [...messages].reverse().find((entry) => entry?.role === "user");
  return messageTextForTitle(message).trim().slice(0, 4_000);
}

function syncPermissionReviewer() {
  // A coding agent cannot be its own tool-free permission reviewer. Falling
  // through to 'ask' keeps approval on the existing user-facing path.
  if (!runtime || activePermissionMode !== "auto-review" || isLocalAgent(runtime.session?.model?.provider)) {
    permissionReviewer?.dispose?.();
    permissionReviewer = undefined;
    return;
  }
  if (permissionReviewer && permissionReviewer.model !== runtime.session?.model) {
    permissionReviewer.dispose();
    permissionReviewer = undefined;
  }
  permissionReviewer ??= createZyraPermissionReviewer({
    runtime,
    project: runtime.project || runtime.session?.sessionManager?.getCwd?.(),
  });
  void permissionReviewer.warm().catch((error) => {
    process.stderr.write(`[permission-reviewer] ${error instanceof Error ? error.message : String(error)}\n`);
  });
}

function finishPermissionQuestion(requestId, answers, cancelled, reason) {
  const pending = pendingPermissionRequests.get(requestId);
  if (!pending) throw new Error('This permission question is no longer pending.');
  const decision = readPermissionDecision(pending.question, answers, cancelled);
  pendingPermissionRequests.delete(requestId);
  pendingUserInputRequests.delete(requestId);
  clearTimeout(pending.timer);
  pending.unlink?.();
  const result = { answers, cancelled, permissionDecision: decision, continuationPrompt: null, mode: 'async' };
  send({ type: 'event', event: { type: 'user_input_resolved', requestId, answers, cancelled, reason } });
  pending.resolve(decision);
  return result;
}

function declinePendingPermissions(reason = 'Zyra bridge disconnected.') {
  for (const id of pendingPermissionRequests.keys()) finishPermissionQuestion(id, {}, true, reason);
}

function requestUserInput(request = {}) {
  return publishUserInputRequest(request, randomUUID());
}

function publishUserInputRequest(request, requestId) {
  const questions = Array.isArray(request.questions) ? request.questions : [];
  const mode = request.mode === 'async' ? 'async' : 'blocking';
  pendingUserInputRequests.set(requestId, { questions, mode });
  send({ type: "event", event: { type: "user_input_requested", requestId, questions, mode } });
  return Promise.resolve({ answers: {}, cancelled: false, deferred: true, requestId });
}

function resolveUserInputRequest(requestId, result = {}) {
  const id = String(requestId || "");
  if (id.startsWith('permission:')) return finishPermissionQuestion(id, result.answers || {}, result.cancelled === true, result.reason);
  const pending = pendingUserInputRequests.get(id) || {
    questions: normalizeRequestUserInputQuestions(result.questions),
    mode: result.mode === 'async' ? 'async' : 'blocking',
  };
  if (pending.questions.length === 0) return null;
  pendingUserInputRequests.delete(id);
  const rawAnswers = result.answers && typeof result.answers === "object" && !Array.isArray(result.answers) ? result.answers : {};
  const answers = Object.fromEntries(Object.entries(rawAnswers).map(([questionId, value]) => [
    questionId,
    Array.isArray(value) ? value.filter((entry) => typeof entry === "string") : typeof value === "string" ? value : "",
  ]));
  const cancelled = result.cancelled === true;
  const resolved = {
    answers,
    cancelled,
    questions: pending.questions,
    mode: pending.mode,
    continuationPrompt: cancelled ? null : formatRequestUserInputContinuationPrompt(pending.questions, answers),
  };
  send({ type: "event", event: { type: "user_input_resolved", requestId: id, answers, cancelled, reason: result.reason } });
  return resolved;
}

function abandonPendingUserInputs({ preserveAsync = false } = {}) {
  for (const [id, pending] of pendingUserInputRequests) {
    if (preserveAsync && pending.mode === 'async') continue;
    pendingUserInputRequests.delete(id);
  }
}

function stopTemporaryBrowserRelay() {
  temporaryBrowserRelay?.stop();
  temporaryBrowserRelay = undefined;
}

function modelToInfo(model, sdk) {
  // Provider refresh can recompose any model, including unselected rows.
  // Report the same account capabilities used when applying reasoning.
  model = resolveSessionThinkingModel(runtime?.session, model);
  if (model.zyraModelInfo) return { ...model.zyraModelInfo, id: `${model.provider}/${model.id}` };
  const isHarness = model.provider === "opencode-harness";
  return {
    id: `${model.provider}/${model.id}`,
    label: isHarness || model.provider === CLAUDE_CODE_ID || isLocalAgent(model.provider) ? (model.name && !model.name.includes("/") ? model.name : String(model.id).split("/").pop()) : model.id,
    description: isLocalAgent(model.provider) ? localAgentDefinitions[model.provider].label : model.provider === CLAUDE_CODE_ID ? CLAUDE_CODE_LABEL : isHarness ? "OpenCode harness" : model.name && model.name !== model.id ? model.name : model.provider,
    supportedEfforts: sdk.getZyraModelThinkingLevels(model),
    reasoningStatus: isHarness && !Array.isArray(model.harness?.variants) ? 'unknown' : 'known',
    inputModes: model.harness?.inputModes ?? (Array.isArray(model.input) ? [...model.input] : ['text']),
    outputModes: model.harness?.outputModes ?? model.output ?? ['text'],
    contextWindow: numberValue(model.contextWindow),
  };
}

async function loadSdk() {
  if (!sdkPromise) {
    sdkPromise = process.env.ZYRA_STANDALONE === "1"
      ? import("./zyra-sdk.mjs")
      : import(pathToFileURL(sdkPath).href);
  }
  return sdkPromise;
}

let idleMemoryScheduler;
let memoryJobController;

async function disposeRuntime() {
  memoryJobController?.abort();
  idleMemoryScheduler?.dispose();
  idleMemoryScheduler = undefined;
  declinePendingPermissions();
  abandonPendingUserInputs();
  stopTemporaryBrowserRelay();
  permissionReviewer?.dispose?.();
  permissionReviewer = undefined;
  if (typeof unsubscribe === "function") {
    unsubscribe();
  }
  unsubscribe = undefined;
  if (typeof unsubscribeManagedBash === "function") {
    unsubscribeManagedBash();
  }
  unsubscribeManagedBash = undefined;
  if (typeof unsubscribeFleet === "function") {
    unsubscribeFleet();
  }
  unsubscribeFleet = undefined;
  unsubscribeChildSessions?.();
  unsubscribeChildSessions = undefined;
  const disposedRuntime = runtime;
  disposedRuntime?.draftConnection?.cancel();
  disposedRuntime?.managedBash?.abortAll?.("Zyra bridge disposed");
  const fleetDisposal = disposedRuntime?.fleet?.cancelAll?.("Zyra bridge disposed");
  disposedRuntime?.session?.dispose?.();
  const harnessDisposal = disposedRuntime?.harnessHooks?.conversation?.dispose();
  runtime = undefined;
  liveContextBaselineTokens = undefined;
  lastLiveContextPublishedAt = 0;
  activeActionBatchIntent = undefined;
  const results = await Promise.allSettled([
    fleetDisposal, harnessDisposal,
    ...[...(disposedRuntime?.managedBash?.jobs?.values?.() ?? [])].map(job => job.done),
  ]);
  assertManagedBashCleanup(results, disposedRuntime?.managedBash?.jobs?.values?.() ?? []);
}

function isMissingLocalChatError(error) {
  return error instanceof Error && /No local chat matches:/i.test(error.message);
}

async function handleConnect(payload) {
  await disposeRuntime();
  activePermissionMode = normalizeRuntimeMode(payload.runtimeMode);
  const sdk = await loadSdk();
  const requestedThreadId = payload.threadId || payload.providerThreadId || undefined;
  // Draft connection warms the selected harness alongside session setup.
  // Model calls remain owned by the eventual prompt, with its chosen effort.
  const preparation = sdk.prepareZyraSessionRuntime({ model: payload.harnessTransport ? undefined : payload.model });
  void preparation.catch(() => {});
  const createRuntime = (overrides = {}) => sdk.createZyraSession({
    project: payload.cwd,
    harnessTransport: payload.harnessTransport,
    memoryEnabled: payload.memoryEnabled !== false,
    memoryUse: payload.memoryUse,
    memoryContribute: payload.memoryContribute,
    onMemorySources: sources => send({ type: 'event', event: { type: 'memory_sources', sources } }),
    filesystemScope: payload.filesystemScope,
    pluginSkillSources: Array.isArray(payload.pluginSkillSources) ? payload.pluginSkillSources : [],
    session: requestedThreadId,
    noSession: Boolean(payload.noSession),
    model: payload.model,
    profile: requestedThreadId ? undefined : payload.profile,
    thinking: payload.thinking ?? "medium",
    codexServiceTier: payload.codexServiceTier,
    reasoningSummary: payload.reasoningSummary ?? (payload.surface === "memory-worker" ? "auto" : undefined),
    startInNewWorktree: payload.startInNewWorktree,
    contextCompactionThresholdTokens: payload.contextCompactionThresholdTokens,
    modelCompactionOverrides: payload.modelCompactionOverrides,
    tools: Array.isArray(payload.tools) ? payload.tools : undefined,
    excludeTools: Array.isArray(payload.excludeTools) ? payload.excludeTools : undefined,
    surface: payload.surface === "memory-worker" ? "memory-worker" : "agent-server",
    skipMemoryStartup: true,
    skipModelAvailability: true,
    persistStartupPreferences: ['voice-primary', 'side-chat'].includes(payload.purpose) ? false : undefined,
    rootThreadId: payload.localThreadId || undefined,
    controlBridgeClient,
    threadBridgeClient,
    permissionRequest: requestToolPermission,
    permissionReview: reviewToolPermission,
    harnessToolActivity: (event) => {
      const normalized = normalizeEvent(event, getRuntimeContextWindow(runtime));
      if (normalized) send({ type: "event", event: normalized });
    },
    requestUserInput,
    onChatTitle: payload.surface === 'memory-worker' ? undefined : async (title) => {
      send({ type: 'event', event: { type: 'session_title', ...title } });
    },
    onNotification: payload.surface === 'memory-worker' || payload.purpose === 'voice-primary' ? undefined : async notification => {
      send({ type: 'event', event: { type: 'session_notification', ...notification } });
    },
    onWorkContext: payload.surface === 'memory-worker' || payload.purpose === 'voice-primary' || payload.noSession === true ? undefined : async (workContext) => {
      send({ type: 'event', event: { type: 'session_work_context', workContext } });
    },
    getPermissionMode: () => activePermissionMode,
    ...overrides,
  });
  try {
    runtime = await createRuntime();
  } catch (error) {
    if (payload.purpose === 'side-chat' || !requestedThreadId || !isMissingLocalChatError(error)) {
      throw error;
    }
    runtime = await createRuntime({ session: undefined, noSession: Boolean(payload.noSession) });
  }
  const configureTools = runtime.session.setActiveToolsByName?.bind(runtime.session);
  if (configureTools) runtime.session.setActiveToolsByName = names => {
    const before = runtime.session.getActiveToolNames().join('\0');
    const result = configureTools(names);
    const activeToolNames = runtime.session.getActiveToolNames();
    if (before !== activeToolNames.join('\0')) send({ type: 'event', event: { type: 'session_tools', activeToolNames } });
    return result;
  };
  const storedChatConfig = readStoredChatConfig(runtime.session.sessionManager);
  await applyChatConfig(sdk, storedChatConfig || normalizeChatConfig(payload), { emit: false });
  const chatConfig = currentChatConfig(sdk);
  await preparation;
  if (payload.persistNewSession === true) ensureSessionDurable(runtime.session.sessionManager);
  activeActionBatchIntent = undefined;
  if (payload.memoryQueueOwner !== "server" && payload.surface !== "memory-worker" && !payload.noSession && process.env.ZYRA_MEMORY_BACKGROUND !== "0") {
    const ownedRuntime = runtime;
    idleMemoryScheduler = createIdleMemoryScheduler({
      run: async (signal) => {
        if (runtime !== ownedRuntime || ownedRuntime.session.isStreaming || ownedRuntime.session.isCompacting) return;
        const includeCurrent = ownedRuntime.session.state?.messages?.some(message => message.role === "assistant");
        return sdk.runZyraMemoryConsolidation(ownedRuntime, { automatic: true, signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]), includeCurrent: Boolean(includeCurrent), maxStartupClaims: 1, phase2CooldownSeconds: 900 });
      },
      onError: () => process.stderr.write("[memory] Idle consolidation failed; check Memory status.\n"),
    });
    idleMemoryScheduler.idle();
  }
  const userTurnContinuity = createUserTurnContinuity();
  runtime.userTurnContinuity = userTurnContinuity;
  unsubscribe = runtime.session.subscribe((event) => {
    userTurnContinuity.observe(event);
    if (event.type === "agent_start") { idleMemoryScheduler?.busy(); memoryJobController?.abort(); }
    if (event.type === "agent_end" && event.willRetry !== true) idleMemoryScheduler?.idle();
    const normalized = normalizeEvent(event, getRuntimeContextWindow(runtime));
    if (!normalized) return;
    if ((isToolExecutionEvent(normalized) && ['set_chat_title', 'set_work_context'].includes(normalized.toolName))
      || event.message?.role === 'toolResult' && ['set_chat_title', 'set_work_context'].includes(event.message?.toolName)) return;
    if (isActionBatchIntentEvent(normalized)) {
      activeActionBatchIntent = readActionBatchIntentFromEvent(normalized) || activeActionBatchIntent;
      return;
    }
    if (normalized.message?.role === "user") activeActionBatchIntent = undefined;
    if (normalized.message?.role === "assistant" && messageTextForTitle(normalized.message).trim()) {
      activeActionBatchIntent = undefined;
    }
    if (isToolExecutionEvent(normalized) && activeActionBatchIntent) {
      normalized.actionBatchIntent = activeActionBatchIntent;
    }
    const isAssistantMessageEvent = (
      (event?.type === "message_start" || event?.type === "message_update" || event?.type === "message_end")
      && normalized.message?.role === "assistant"
    );
    if (isAssistantMessageEvent) {
      const now = Date.now();
      const shouldPublishLiveContext = event.type !== "message_update" || now - lastLiveContextPublishedAt >= 250;
      if (shouldPublishLiveContext) {
        const current = sdk.getRuntimeUsageSnapshot(runtime, { completedMessage: event.type === 'message_end' ? event.message : undefined });
        if (event.type === "message_start") {
          liveContextBaselineTokens = Number(current.contextUsage?.tokens) || 0;
        }
        normalized.sessionUsage = cloneJsonValue(current.usage);
        normalized.contextUsage = cloneJsonValue(resolveLiveContextUsage({
          reported: current.contextUsage,
          baselineTokens: liveContextBaselineTokens,
          activeMessage: normalized.message,
          contextWindow: getRuntimeContextWindow(runtime),
        }));
        normalized.autoCompactionEnabled = runtime.session.autoCompactionEnabled !== false;
        lastLiveContextPublishedAt = now;
      }
      if (event.type === "message_end") liveContextBaselineTokens = undefined;
    }
    send({ type: "event", event: normalized });
    if (normalized.type === "agent_end") activeActionBatchIntent = undefined;
  });
  unsubscribeManagedBash = runtime.managedBash?.subscribe?.((update) => {
    const payload = cloneJsonValue(update);
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return;
    send({ type: "event", event: { type: "managed_bash_job_update", ...payload } });
  });
  unsubscribeFleet = runtime.fleet?.subscribe?.(({ event, snapshot }) => {
    send({ type: "event", event: { ...summarizeFleetEvent(event), fleet: projectFleetSnapshot(snapshot) } });
  });
  unsubscribeChildSessions = runtime.fleet?.subscribeSessionEvents?.(({ agentRunId, event }) => {
    const normalized = normalizeEvent(event);
    if (normalized) send({ type: 'event', event: { type: 'zyra_child_session_event', agentRunId, event: normalized } });
  });
  if (payload.surface !== "memory-worker") {
    try {
      temporaryBrowserRelay = await startTemporaryBrowserRelay({
        controlClient: controlBridgeClient,
        threadId: payload.localThreadId
      });
    } catch (error) {
      process.stderr.write(`[temporary-browser-relay] ${error instanceof Error ? error.message : String(error)}\n`);
    }
  }
  const described = sdk.describeRuntime(runtime);
  const threadId = String(
    runtime.session.sessionManager?.getSessionId?.()
      || described.threadId
      || described.sessionId
      || requestedThreadId
      || randomUUID()
  );
  return {
    threadId,
    providerThreadId: threadId,
    model: chatConfig.model || String(described.model || payload.model || "openai-codex/gpt-5.6-sol"),
    thinking: chatConfig.thinking,
    profile: chatConfig.profile || String(described.profile || payload.profile || "default"),
    runtimeMode: chatConfig.runtimeMode,
    webSearch: chatConfig.webSearch,
    webFetch: chatConfig.webFetch,
    config: chatConfig,
    modelInfo: runtime.session.model ? modelToInfo(runtime.session.model, sdk) : undefined,
    availableModels: sdk.getZyraAvailableModels(runtime.session.modelRegistry).map(model => modelToInfo(model, sdk)),
    activeToolNames: runtime.session.getActiveToolNames(),
    usage: described.usage,
    contextUsage: described.contextUsage,
    autoCompactionEnabled: runtime.session.autoCompactionEnabled !== false,
    fleet: projectFleetSnapshot(runtime.fleet?.snapshot?.()),
    agentDefinitions: cloneJsonValue(runtime.fleet?.listDefinitions?.()),
    workflowDefinitions: cloneJsonValue(runtime.workflows?.listDefinitions?.()),
    sessionFile: runtime.session.sessionManager?.getSessionFile?.() || undefined,
    sessionName: runtime.session.sessionManager?.getSessionName?.() || undefined,
    cwd: runtime.session.sessionManager?.getCwd?.() || payload.cwd,
    messages: Array.isArray(runtime.session.state?.messages)
      ? runtime.session.state.messages.slice(-500)
        .filter((message) => message?.role !== "toolResult")
        .map((message) => normalizeMessage(message, getRuntimeContextWindow(runtime)))
        .filter(Boolean)
      : [],
  };
}

function isToolExecutionEvent(event) {
  return event?.type === "tool_execution_start"
    || event?.type === "tool_execution_update"
    || event?.type === "tool_execution_end";
}

function isActionBatchIntentEvent(event) {
  if (!isToolExecutionEvent(event)) return false;
  return String(event.toolName || event.name || "").trim().toLowerCase() === ASSISTANT_ACTION_BATCH_TOOL_NAME;
}

function readActionBatchIntentFromEvent(event) {
  return normalizeAssistantActionBatchIntent(event?.args?.title ?? event?.arguments?.title)
    || normalizeAssistantActionBatchIntent(event?.result?.details?.actionBatchIntent)
    || null;
}

function normalizeEvent(event, modelContextWindow) {
  if (!event || typeof event !== "object") return null;
  const type = typeof event.type === "string" ? event.type : null;
  if (!type) return null;

  if (type === "message_update" || type === "message_end" || type === "message_start") {
    const message = normalizeMessage(event.message, modelContextWindow);
    return {
      type,
      message,
      timestamp: Number.isFinite(message?.timestamp) ? new Date(message.timestamp).toISOString() : undefined,
      assistantMessageEvent: normalizeAssistantMessageEvent(event.assistantMessageEvent),
    };
  }

  if (type === "tool_execution_start" || type === "tool_execution_update" || type === "tool_execution_end") {
    const normalized = {
      type,
      id: stringValue(event.id),
      toolCallId: stringValue(event.toolCallId),
      toolName: stringValue(event.toolName) || stringValue(event.name),
      name: stringValue(event.name),
      args: cloneJsonValue(event.args ?? event.arguments),
      arguments: cloneJsonValue(event.arguments),
      input: cloneJsonValue(event.input),
      result: cloneJsonValue(event.result),
      partialResult: cloneJsonValue(event.partialResult),
      output: cloneJsonValue(event.output),
      metadata: cloneJsonValue(event.metadata),
      startedAt: cloneJsonValue(event.startedAt ?? event.started_at),
      endedAt: cloneJsonValue(event.endedAt ?? event.ended_at ?? event.completedAt ?? event.completed_at),
      isError: Boolean(event.isError),
    };
    return { ...normalized, surface: normalizeAgentSurfaceTool(normalized) };
  }

  if (type === 'model_request_progress') return { type, progress: cloneJsonValue(event.progress) };
  if (type === 'model_ping') return { type, requestId: stringValue(event.requestId), status: stringValue(event.status) };
  if (type === 'message_discarded') return { type, message: normalizeMessage(event.message, modelContextWindow), requestId: stringValue(event.requestId), reason: event.reason };

  if (type === "session_title") {
    return { type, title: stringValue(event.title), titleSource: stringValue(event.titleSource), expectedTitle: stringValue(event.expectedTitle) };
  }

  if (type === "agent_end") {
    return { type, willRetry: event.willRetry === true, ...agentEndOutcome(event) };
  }

  if (type === "auto_retry_start") {
    const errorMessage = stringValue(event.errorMessage);
    return {
      type,
      attempt: numberValue(event.attempt),
      maxAttempts: numberValue(event.maxAttempts),
      delayMs: numberValue(event.delayMs),
      errorMessage,
      recoveryKind: ['network', 'provider'].includes(event.recoveryKind) ? event.recoveryKind : classifyRecoveryError(errorMessage),
    };
  }

  if (type === "auto_retry_end") {
    return {
      type,
      success: event.success === true,
      attempt: numberValue(event.attempt),
      finalError: stringValue(event.finalError),
    };
  }

  if (type === "compaction_start") {
    return {
      type,
      reason: stringValue(event.reason),
    };
  }

  if (type === "compaction_end") {
    const result = event.result && typeof event.result === "object" && !Array.isArray(event.result)
      ? {
          firstKeptEntryId: stringValue(event.result.firstKeptEntryId),
          tokensBefore: numberValue(event.result.tokensBefore),
          estimatedTokensAfter: numberValue(event.result.estimatedTokensAfter),
        }
      : undefined;
    return {
      type,
      reason: stringValue(event.reason),
      result,
      aborted: Boolean(event.aborted),
      willRetry: Boolean(event.willRetry),
      errorMessage: stringValue(event.errorMessage),
    };
  }

  return { type };
}

function normalizeMessage(message, modelContextWindow) {
  if (!message || typeof message !== "object") return null;
  const timestamp = normalizeMessageTimestamp(message.timestamp);
  const role = stringValue(message.role);
  return {
    ...(readUserTurnRootMessageId(message) ? { zyraUserTurn: { version: 1, rootMessageId: readUserTurnRootMessageId(message) } } : {}),
    id: normalizeCanonicalMessageSourceId(stringValue(message.id)
      || stringValue(message.messageId)
      || stringValue(message.entryId)
      || stringValue(message.uuid)
      || stableZyraMessageId(role, timestamp)),
    role,
    ...(role === 'custom' ? { customType: stringValue(message.customType), details: cloneJsonValue(message.details), display: message.display !== false } : {}),
    content: normalizeContent(message.content),
    model: stringValue(message.model),
    provider: stringValue(message.provider),
    usage: normalizeUsage(message.usage ? { ...message.usage, cost: assistantMessageCost(message) ?? { total: 0, source: 'unpriced' } } : undefined, modelContextWindow),
    stopReason: stringValue(message.stopReason),
    errorMessage: stringValue(message.errorMessage),
    timestamp,
  };
}

function normalizeMessageTimestamp(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string" || !value.trim()) return undefined;
  const numeric = Number(value);
  if (Number.isFinite(numeric)) return numeric;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function stableZyraMessageId(role, timestamp) {
  if (!Number.isFinite(timestamp)) return undefined;
  return `zyra-message:${role || "unknown"}:${Math.trunc(timestamp)}`;
}

function normalizeAssistantMessageEvent(event) {
  if (!event || typeof event !== "object") return undefined;
  const normalized = {};
  const type = stringValue(event.type);
  if (type) normalized.type = type;
  const id = stringValue(event.id) || stringValue(event.itemId) || stringValue(event.messageId);
  if (id) normalized.id = normalizeCanonicalMessageSourceId(id);
  const channel = stringValue(event.channel);
  if (channel) normalized.channel = channel;
  const kind = stringValue(event.kind);
  if (kind) normalized.kind = kind;
  const delta = stringValue(event.delta);
  if (delta) normalized.delta = delta;
  const partial = event.partial && typeof event.partial === "object" ? event.partial : undefined;
  if (partial) {
    // Content is normalized separately. Avoid serializing a growing reply
    // just to discard that copy immediately afterwards.
    const { content, ...metadata } = partial;
    normalized.partial = { ...cloneJsonValue(metadata), content: normalizeContent(content) };
  }
  const content = normalizeContent(event.content);
  if (typeof content === "string" ? content : content.length > 0) {
    normalized.content = content;
  }
  return Object.keys(normalized).length > 0 ? normalized : undefined;
}

function normalizeContent(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return [];
  return content.flatMap((part) => {
    if (!part || typeof part !== "object") return [];
    if (part.type === "text") {
      return [{ type: "text", text: stringValue(part.text) || "" }];
    }
    if (part.type === "thinking") {
      return [{ type: "thinking", thinking: stringValue(part.thinking) || stringValue(part.text) || "" }];
    }
    if (part.type === "image") {
      return [{
        type: "image",
        data: stringValue(part.data),
        mimeType: stringValue(part.mimeType) || stringValue(part.mime_type) || "image/png"
      }];
    }
    if (part.type === "toolCall") {
      return [{
        type: "toolCall",
        id: stringValue(part.id),
        name: stringValue(part.name),
        arguments: cloneJsonValue(part.arguments)
      }];
    }
    return [cloneJsonValue(part)];
  });
}

function getRuntimeContextWindow(runtimeValue) {
  const modelWindow = Number(runtimeValue?.session?.state?.model?.contextWindow);
  if (Number.isFinite(modelWindow) && modelWindow > 0) return modelWindow;
  const contextWindow = Number(runtimeValue?.session?.getContextUsage?.()?.contextWindow);
  return Number.isFinite(contextWindow) && contextWindow > 0 ? contextWindow : undefined;
}

function normalizeUsage(usage, modelContextWindow) {
  if (!usage || typeof usage !== "object") return undefined;
  const totalTokens = numberValue(usage.totalTokens ?? usage.total);
  const cost = usage.cost && typeof usage.cost === "object" ? {
    input: numberValue(usage.cost.input),
    output: numberValue(usage.cost.output),
    cacheRead: numberValue(usage.cost.cacheRead),
    cacheWrite: numberValue(usage.cost.cacheWrite),
    total: numberValue(usage.cost.total),
    source: stringValue(usage.cost.source),
    serviceTier: stringValue(usage.cost.serviceTier),
    pricingFetchedAt: stringValue(usage.cost.pricingFetchedAt),
  } : undefined;
  return {
    input: numberValue(usage.input),
    output: numberValue(usage.output),
    cacheRead: numberValue(usage.cacheRead),
    cacheWrite: numberValue(usage.cacheWrite),
    reasoning: numberValue(usage.reasoning ?? usage.reasoningTokens),
    total: totalTokens,
    totalTokens,
    modelContextWindow: numberValue(modelContextWindow),
    cost,
  };
}

function cloneJsonValue(value) {
  if (value === undefined || typeof value === "function") return undefined;
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return String(value);
  }
}

function stringValue(value) {
  return typeof value === "string" ? value : undefined;
}

function numberValue(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function normalizeRuntimeMode(value) {
  return normalizeZyraPermissionMode(value) || "approval-required";
}

function normalizeChatConfig(value) {
  const source = value && typeof value === "object" ? value : {};
  const model = String(source.model || "").trim();
  const thinkingValue = normalizeReasoningChoice(source.thinking);
  const profileValue = String(source.profile || "").trim().toLowerCase();
  return {
    ...(model ? { model } : {}),
    ...(thinkingValue ? { thinking: thinkingValue } : {}),
    ...(normalizeCodexServiceTierPreference(source.codexServiceTier) ? { codexServiceTier: normalizeCodexServiceTierPreference(source.codexServiceTier) } : {}),
    ...(/^[a-z0-9_-]{1,64}$/.test(profileValue) ? { profile: profileValue } : {}),
    ...(normalizeZyraPermissionMode(source.runtimeMode)
      ? { runtimeMode: normalizeRuntimeMode(source.runtimeMode) }
      : {}),
    ...(typeof source.webSearch === "boolean" ? { webSearch: source.webSearch } : {}),
    ...(typeof source.webFetch === "boolean" ? { webFetch: source.webFetch } : {}),
  };
}

function readStoredChatConfig(sessionManager) {
  const entries = typeof sessionManager?.getEntries === "function" ? sessionManager.getEntries() : [];
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry?.type === "custom" && entry.customType === ZYRA_CHAT_CONFIG_CUSTOM_TYPE) {
      return normalizeChatConfig(entry.data);
    }
  }
  return null;
}

function currentChatConfig(sdk) {
  const model = runtime?.session?.model;
  return normalizeChatConfig({
    model: model?.provider && model?.id ? `${model.provider}/${model.id}` : undefined,
    thinking: sdk.getZyraThinkingLevel(runtime),
    codexServiceTier: runtime?.codexServiceTierState?.value || runtime?.codexServiceTier || "default",
    profile: runtime?.profile,
    runtimeMode: activePermissionMode,
    webSearch: runtime?.webSearch,
    webFetch: runtime?.webFetch,
  });
}

function sameChatConfig(left, right) {
  return left?.model === right?.model
    && left?.thinking === right?.thinking
    && left?.codexServiceTier === right?.codexServiceTier
    && left?.profile === right?.profile
    && left?.runtimeMode === right?.runtimeMode
    && left?.webSearch === right?.webSearch
    && left?.webFetch === right?.webFetch;
}

async function applyChatConfig(sdk, value, options = {}) {
  if (!runtime) throw new Error("Zyra bridge is not connected.");
  const requested = normalizeChatConfig(value);
  const currentBeforeRefresh = currentChatConfig(sdk);
  const requestedProvider = String(requested.model || currentBeforeRefresh.model || "").split(/[/:]/, 1)[0];
  if (requestedProvider) await refreshServerAuthProvider(requestedProvider);
  const selected = runtime.session.model;
  if (options.emit !== false && (requested.thinking || options.forPrompt) && selected?.provider === 'openai-codex'
    && (!requested.model || requested.model === currentBeforeRefresh.model)) {
    await refreshSelectedCodexCapabilities(runtime.session.modelRegistry, selected.id);
  }
  const current = currentChatConfig(sdk);
  if (requested.model && requested.model !== current.model) {
    await sdk.setModel(runtime, requested.model, { skipAvailabilityCheck: true, forPrompt: options.forPrompt });
  }
  if (requested.thinking && requested.thinking !== current.thinking) {
    // Stored/client settings may outlive a model's advertised controls. Admission
    // reconciles locally; interactive /thinking still rejects invalid choices.
    sdk.syncZyraThinkingLevel(runtime, requested.thinking);
  }
  if (requested.codexServiceTier && requested.codexServiceTier !== current.codexServiceTier) sdk.setCodexMode(runtime, requested.codexServiceTier);
  if (requested.profile && requested.profile !== current.profile) {
    await sdk.setProfile(runtime, requested.profile);
  }
  if (value?.expectedRuntimeMode && activePermissionMode !== value.expectedRuntimeMode) {
    throw new Error('Permission mode changed. Review the current mode before retrying.');
  }
  if (requested.runtimeMode && requested.runtimeMode !== activePermissionMode) {
    runtime.commandGrants?.reset();
    activePermissionMode = requested.runtimeMode;
  }
  if (
    (typeof requested.webSearch === "boolean" && requested.webSearch !== current.webSearch)
    || (typeof requested.webFetch === "boolean" && requested.webFetch !== current.webFetch)
  ) {
    sdk.setWebTools(runtime, {
      webSearch: typeof requested.webSearch === "boolean" ? requested.webSearch : runtime.webSearch,
      webFetch: typeof requested.webFetch === "boolean" ? requested.webFetch : runtime.webFetch,
    });
  }
  syncPermissionReviewer();

  const next = currentChatConfig(sdk);
  const configurationChanged = !sameChatConfig(currentBeforeRefresh, next);
  const sessionManager = runtime.session.sessionManager;
  const stored = readStoredChatConfig(sessionManager);
  if (!sameChatConfig(stored, next) && typeof sessionManager?.appendCustomEntry === "function" && sessionManager.getSessionFile?.()) {
    sessionManager.appendCustomEntry(ZYRA_CHAT_CONFIG_CUSTOM_TYPE, { ...next, savedAt: new Date().toISOString() });
  }
  if (options.emit !== false && configurationChanged) send({ type: "event", event: { type: "session_config", ...next, modelInfo: modelToInfo(runtime.session.model, sdk) } });
  return next;
}

async function handleConfigure(payload) {
  const sdk = await loadSdk();
  return { config: await applyChatConfig(sdk, payload) };
}

async function handleAuthRefresh(payload) {
  const provider = String(payload?.provider || "").trim();
  if (provider === 'openai-codex') runtime?.draftConnection?.cancel();
  await refreshServerAuthProvider(provider);
  const registry = runtime.session.modelRegistry;
  return { provider, configured: isLocalAgent(provider) || provider === CLAUDE_CODE_ID
    ? registry.getAll().some(model => model.provider === provider)
    : registry.authStorage.hasAuth(provider) };
}

async function refreshServerAuthProvider(provider) {
  if (!runtime) throw new Error("Zyra bridge is not connected.");
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(provider)) throw new Error("Auth refresh provider is invalid.");
  if (isLocalAgent(provider)) {
    syncLocalAgentProvider(runtime.session.modelRegistry, provider, undefined, { harness: runtime.harnessHooks });
    return;
  }
  if (provider === CLAUDE_CODE_ID) {
    // The CLI owns credentials. Rebind the saved generation instead of
    // looking for an Anthropic key in the host's credential snapshot.
    syncClaudeCodeProvider(runtime.session.modelRegistry, undefined, { harness: runtime.harnessHooks });
    return;
  }
  const authStorage = runtime.session?.modelRegistry?.authStorage;
  if (typeof authStorage?.refreshAuthProvider !== "function") throw new Error("The server auth store cannot refresh authentication.");
  const result = await authStorage.refreshAuthProvider(provider);
  const refreshError = result?.errors?.get?.(provider);
  if (refreshError) throw refreshError;
}

let stopGeneration = 0;
async function handlePrompt(payload) {
  const generation = stopGeneration;
  runtime?.draftConnection?.stopLookup();
  if (!runtime) {
    throw new Error("Zyra bridge is not connected.");
  }
  const sdk = await loadSdk();
  await applyChatConfig(sdk, payload, { forPrompt: true });
  if (currentChatConfig(sdk).codexServiceTier === 'ultrafast') {
    const { model, modelRegistry } = runtime.session;
    const { readRecentCodexModel, syncOpenAIModelCatalog } = await import('./openai-model-catalog.mjs');
    const options = { ...modelRegistry.zyraOpenAIModelCatalogOptions, authStorage: modelRegistry.authStorage, allowStale: true, codexCapabilitiesOnly: true };
    const available = model?.provider === 'openai-codex' && (await readRecentCodexModel(options, model.id, 'ultrafast')
      ?? (await syncOpenAIModelCatalog(options)).get(model.provider)?.find(entry => entry.id === model.id));
    if (!available?.serviceTiers?.includes('ultrafast')) throw new Error('Ultra Fast is unavailable for this ChatGPT account and model. Choose another response speed.');
  }
  // runZyraPrompt retrieves memory for the actual query. Do not perform an
  // additional empty-query retrieval (and charge usage) during admission.
  if (typeof payload.memoryEnabled === 'boolean') sdk.setZyraMemoryEnabled(runtime, payload.memoryEnabled, {
    deferRetrieval: true, memoryUse: payload.memoryUse, memoryContribute: payload.memoryContribute,
  });
  sdk.setZyraReasoningSummary(runtime, payload.reasoningSummary);
  const images = normalizePromptImages(payload.images);
  if (generation !== stopGeneration) throw new Error('Turn stopped during setup.');
  const predictionTurn = payload.predictPrompts === true ? createPredictionTurn() : undefined;
  await sdk.runZyraPrompt(runtime, payload.prompt, {
    predictionTurn,
    acceptedAt: payload.acceptedAt,
    isCancelled: () => generation !== stopGeneration,
    backgroundCompactionEnabled: payload.backgroundCompactionEnabled === true,
    images,
    startInNewWorktree: payload.startInNewWorktree,
    privateVoiceTaskContext: payload.privateVoiceTaskContext,
    contextCompactionThresholdTokens: payload.contextCompactionThresholdTokens,
    modelCompactionOverrides: payload.modelCompactionOverrides,
    chatTitleState: payload.chatTitleState,
    workContext: payload.workContext,
  });
  return predictionTurn ? { predictionTurn } : {};
}

function messageTextForTitle(message) {
  if (typeof message?.content === "string") return message.content;
  if (!Array.isArray(message?.content)) return "";
  return message.content
    .filter((part) => part?.type === "text")
    .map((part) => String(part.text || ""))
    .join("\n");
}

async function handleGenerateText(payload) {
  const prompt = String(payload.prompt || '').trim();
  if (!prompt) throw new Error('Prompt is required.');

  const sdk = await loadSdk();
  const models = await sdk.listAvailableModels({ skipAvailability: true });
  if (isLocalAgentModel(payload.model)) throw new Error('Choose a model that supports tool-free background generation.');
  const exact = payload.requireExactModel || String(payload.model).startsWith(`${CLAUDE_CODE_ID}/`);
  const requestedModel = models.some(model => model.id === payload.model) ? payload.model
    : exact ? undefined : models.find(model => !isLocalAgentModel(model.id) && !model.id.startsWith(`${CLAUDE_CODE_ID}/`))?.id;
  if (exact && !requestedModel) throw new Error('The selected model is unavailable.');
  if (!requestedModel) throw new Error('Connect a model provider before generating a title.');
  if (requestedModel.startsWith(`${HARNESS_PROVIDER_ID}/`)) {
    const text = await sdk.runZyraHarnessBackgroundTextPrompt(requestedModel, prompt, {
      thinking: payload.thinking || "low",
      cwd: payload.cwd,
    });
    return { text, model: requestedModel };
  }
  const titleRuntime = await sdk.createZyraSession({
    project: payload.cwd,
    memoryEnabled: false,
    noSession: true,
    noTools: "all",
    model: requestedModel,
    thinking: payload.thinking || 'low',
    reasoningSummary: 'auto',
    skipGuide: true,
    skipMemoryStartup: true,
    skipMemoryInjection: true,
    skipProfileInjection: true,
    skipProjectMemory: true,
    skipModelAvailability: true,
    persistStartupPreferences: false,
    enableFleet: false,
  });
  try {
    const selected = titleRuntime.session.model;
    if (exact && (!selected || selected.provider + '/' + selected.id !== requestedModel)) {
      throw new Error('The selected model changed.');
    }
    const text = await sdk.runZyraBackgroundTextPrompt(titleRuntime, prompt);
    const described = sdk.describeRuntime(titleRuntime);
    return { text, model: described.model };
  } finally {
    titleRuntime.session.dispose();
  }
}

async function handleModels(payload) {
  const sdk = await loadSdk();
  if (runtime?.session?.modelRegistry) {
    if (payload.forceRefresh) {
      const modelRegistry = runtime.session.modelRegistry;
      await refreshSavedProviderModels({ authStorage: modelRegistry.authStorage, harness: runtime.harnessHooks });
      registerSavedProviders(modelRegistry, undefined, { authStorage: modelRegistry.authStorage, harness: runtime?.harnessHooks });
      await modelRegistry.refresh?.({ allowNetwork: false });
    }
    const { syncOpenAIModelCatalog, applyOpenAIModelCatalog } = await import('./openai-model-catalog.mjs');
    const registry = runtime.session.modelRegistry;
    await applyOpenAIModelCatalog(registry, await syncOpenAIModelCatalog({ ...registry.zyraOpenAIModelCatalogOptions, authStorage: registry.authStorage, forceRefresh: Boolean(payload.forceRefresh) }));
    const { refreshDirectApiModelCatalog } = await import('./direct-api-model-catalog.mjs');
    await refreshDirectApiModelCatalog(registry, { forceRefresh: Boolean(payload.forceRefresh) });
    return {
      models: sdk.getZyraAvailableModels(runtime.session.modelRegistry).map((model) => modelToInfo(model, sdk)),
    };
  }
  return {
    models: await sdk.listAvailableModels({ forceRefresh: Boolean(payload.forceRefresh) }),
  };
}

async function handleWarmup(payload) {
  const sdk = await loadSdk();
  return sdk.warmupZyraRuntime({
    forceRefresh: Boolean(payload.forceRefresh),
    skipAvailability: payload.skipAvailability === true,
    ...(payload.serverOwnedHarness ? { harness: borrowedHarnessHooks(() => harnessTransportBroker.get()) } : {}),
  });
}

async function handleAbort() {
  stopGeneration++;
  const currentRuntime = runtime;
  send({ type: 'event', event: { type: 'zyra_agent_interruption', interruption: { kind: 'stopped', source: 'user' } } });
  declinePendingPermissions("Root turn stopped.");
  abandonPendingUserInputs({ preserveAsync: true });
  controlBridgeClient.cancelPending("Root turn stopped.");
  const foregroundJobs = abortManagedBashForegroundJobs(currentRuntime?.managedBash, "Root turn stopped");
  currentRuntime?.session?.abortCompaction?.();
  const results = await Promise.allSettled([
    currentRuntime?.fleet?.cancelAll?.("root turn aborted"),
    currentRuntime?.session?.abort?.(),
    ...foregroundJobs.map(job => job.done),
  ]);
  assertManagedBashCleanup(results, foregroundJobs);
  return {};
}

async function handleCanonicalMessageOperation(type, payload = {}) {
  const session = runtime?.session;
  const sessionManager = session?.sessionManager;
  if (!sessionManager) throw new Error("Zyra canonical session is not connected.");
  if (type === "canonical_message.append") {
    // Replacing live context during an SDK run/compaction would discard transient
    // state. Reject before touching the ledger so the caller can retry when idle.
    if (session.isStreaming || session.isCompacting) {
      throw new Error("Wait for the current response or compaction to finish before appending a canonical message.");
    }
    const receipt = appendCanonicalMessage(sessionManager, payload);
    const entries = sessionManager.getEntries();
    const receiptEntryId = /^(?:pi|zyra)_entry_(.+)$/.exec(String(receipt.receiptId || ""))?.[1];
    const index = entries.findIndex(entry => entry.id === receiptEntryId);
    const entry = entries[index];
    if (!entry?.message) throw new Error("The committed canonical message could not be read back.");
    if (!session.agent?.state) throw new Error("Zyra live canonical context is unavailable.");
    // Always repair live state, including receipt replays after an interrupted
    // sync. The SDK projection preserves the current branch and compaction;
    // flattening getEntries() would resurrect summarized/abandoned messages.
    session.agent.state.messages = sessionManager.buildSessionContext().messages;
    // Publish only after durable append AND live-context sync, without emitting
    // SDK events (which would persist twice) or starting another model turn. Every
    // attached client receives the same message identity as a later history read.
    send({ type: "event", event: { type: "message_end", canonicalCommit: true, historyEntryIndex: index, message: entry.message } });
    return { receipt };
  }
  if (type === "canonical_message.find") {
    return { receipt: findCanonicalMessageReceipt(sessionManager, payload.operationId) };
  }
  throw new Error(`Unknown canonical message operation: ${type}.`);
}

async function handleSessionOperation(type, payload = {}) {
  if (!runtime?.session) throw new Error("Zyra bridge is not connected.");
  if (type === 'bash.abort') { await runtime.session.abortBash?.(); await runtime.managedBash?.abortAll?.(); return { aborted: true }; }
  if (type === 'model_ping') return pingActiveModel(runtime, payload.requestId);
  if (type === "steer") {
    const cancel = runtime.userTurnContinuity?.expectSteeringMessage();
    try { await runtime.session.steer(String(payload.prompt || ""), normalizePromptImages(payload.images)); }
    catch (error) { cancel?.(); throw error; }
    return {};
  }
  if (type === "follow_up") {
    await runtime.session.followUp(String(payload.prompt || ""), normalizePromptImages(payload.images));
    return {};
  }
  if (type === "compact") return runtime.session.compact(String(payload.instructions || "").trim() || undefined);
  if (type === "clear_queue") {
    const cleared = runtime.session.clearQueue?.();
    return { steering: cleared?.steering || [], followUp: cleared?.followUp || [] };
  }
  if (type === "reload") {
    const sdk = await loadSdk();
    return sdk.reloadZyraRuntime(runtime);
  }
  throw new Error(`Unknown session operation: ${type}.`);
}

async function handleFleetOperation(type, payload = {}) {
  if (!runtime?.fleet || !runtime?.workflows) throw new Error("Fleet runtime is not connected.");
  const agents = runtime.fleet;
  const workflows = runtime.workflows;
  switch (type) {
    case "agents.list": return { definitions: agents.listDefinitions(), runs: Object.values(agents.snapshot()?.agents ?? {}), snapshot: projectFleetSnapshot(agents.snapshot()) };
    case "agents.models": return agents.delegationModelOptions(payload);
    case "agents.listDefinitions": return agents.listDefinitions();
    case "agents.listRuns": return { runs: Object.values(agents.snapshot()?.agents ?? {}) };
    case "agents.get":
    case "agents.status": return agents.status(payload.agentRunId);
    case "agents.wait": return agents.wait(payload.agentRunId, payload);
    case "agents.spawn": return agents.spawn({ ...payload, goal: payload.goal ?? payload.task ?? payload.prompt });
    case "agents.inform": return agents.inform(payload.agentRunId, payload.message);
    case "agents.followup": return agents.followup(payload.agentRunId, payload.message);
    case "agents.send": return agents.send(payload.agentRunId, payload.message ?? payload.prompt);
    case 'agents.inspectSession': {
      const result = await agents.inspectSession(payload.agentRunId);
      return { ...result, messages: result.messages.filter(message => message.role !== 'toolResult').map(message => normalizeMessage(message)).filter(Boolean) };
    }
    case 'agents.chatPrompt': return agents.chatPrompt(payload.agentRunId, String(payload.prompt || ''));
    case 'agents.receiveThreadMessage': return agents.send(payload.agentRunId, payload.message.text, payload.message);
    case "agents.stop":
      if (payload.expectedAttemptId && agents.status(payload.agentRunId).attemptId !== payload.expectedAttemptId) throw new Error('The agent has started another attempt.');
      return agents.stop(payload.agentRunId, payload.reason, payload.interruption || { kind: 'stopped', source: 'user' });
    case "agents.retry": return agents.retry(payload.agentRunId, payload.overrides ?? {});
    case "agents.resume": return agents.resume(payload.agentRunId, payload.message);
    case "agents.transcript":
    case "agents.getTranscript": return agents.getTranscript(payload.agentRunId, payload);
    case "workflows.list": return { definitions: workflows.listDefinitions(), runs: workflows.listRuns(), snapshot: projectFleetSnapshot(agents.snapshot()) };
    case "workflows.listDefinitions": return workflows.listDefinitions();
    case "workflows.listRuns": return { runs: workflows.listRuns() };
    case "workflows.status": return workflows.status(payload.workflowRunId);
    case "workflows.run": return workflows.run(payload.name, payload.args ?? {}, { approved: payload.approved === true, background: payload.background !== false });
    case "workflows.pause": return workflows.pause(payload.workflowRunId);
    case "workflows.resume": return workflows.resume(payload.workflowRunId);
    case "workflows.stop": return workflows.stop(payload.workflowRunId, payload.reason);
    case "workflows.restart": return workflows.restart(payload.workflowRunId, { args: payload.args });
    case "workflows.save": return workflows.save(payload.workflowRunId, payload);
    case "workflows.getScript": return { source: workflows.getScript(payload.workflowRunId) };
    default: throw new Error(`Unknown fleet operation: ${type}.`);
  }
}

function projectFleetSnapshot(snapshot) {
  if (!snapshot) return null;
  const allAgents = Object.values(snapshot.agents ?? {});
  const allWorkflows = Object.values(snapshot.workflows ?? {});
  const selectedAgents = allAgents.slice(-200);
  const selectedWorkflows = allWorkflows.slice(-100);
  const summarizeAgent = (run) => ({
    version: run.version, rootSessionId: snapshot.rootSessionId,
    agentRunId: run.agentRunId, agentId: run.agentId, definitionName: run.definitionName, label: run.label,
    parentAgentRunId: run.parentAgentRunId, workflowRunId: run.workflowRunId, workflowPhaseId: run.phaseId, workflowCallId: null,
    role: run.role, type: run.type, outcome:run.outcome, attemptId:run.attemptId, maxTurns:run.maxTurns,
    originalGoal: String(run.originalGoal ?? run.goal ?? "").slice(0, 1000),
    goal: String(run.goal ?? "").slice(0, 1000), status: run.status, depth: run.depth, contextFork: run.contextFork, conversationKind: run.conversationKind,
    attempt: run.attempt, maxAttempts: 1, requestedModel: run.requestedModel, selectedModel: run.selectedModel, modelRoute: run.modelRoute,
    effort: run.effort, requestedTools: run.tools, grantedTools: run.tools, deniedTools: [], deniedCapabilities: [],
    controlLease: run.controlLease ?? null,
    permissionMode: run.permissionMode, isolation: run.isolation, readScope: run.readScope, writeScope: run.writeScope,
    worktree: run.worktree, providerSessionId: run.providerSessionId, sessionFile: run.sessionFile,
    createdAt: run.createdAt, queuedAt: run.createdAt, startedAt: run.startedAt, completedAt: run.completedAt, heartbeatAt: run.heartbeatAt,
    elapsedMs: run.elapsedMs, activity: run.activity, usage: run.usage,
    result: run.result ? { text: String(run.result.text ?? "").slice(0, 4000), warnings: run.result.warnings, truncated: run.result.truncated, source: run.result.source, untrusted: run.result.untrusted, transcriptRef: run.result.transcriptRef } : null,
    error: run.error,
  });
  const summarizeWorkflow = (run) => ({
    version: run.version, rootSessionId: snapshot.rootSessionId,
    workflowRunId: run.workflowRunId, definitionName: run.definitionName, definitionPath: run.source, definitionHash: run.scriptHash,
    status: run.status, attempt: run.attempt, args: run.args,
    phases: Object.fromEntries(Object.entries(run.phases ?? {}).map(([phaseId, phase]) => [phaseId, { name: phaseId, ...phase, phaseId }])),
    calls: Object.fromEntries(Object.entries(run.calls ?? {}).slice(-200)), agentRunIds: run.agentRunIds,
    usage: run.usage, projected: run.projected, budget: run.budget, cacheHits: run.cacheHits, warnings: run.warnings,
    approvedAt: run.approval?.approved ? run.createdAt : null,
    createdAt: run.createdAt, startedAt: run.startedAt, completedAt: run.completedAt,
    result: run.result === undefined ? null : cloneJsonValue(run.result), error: run.error,
  });
  const agents = Object.fromEntries(selectedAgents.map((run) => [run.agentRunId, summarizeAgent(run)]));
  const workflows = Object.fromEntries(selectedWorkflows.map((run) => [run.workflowRunId, summarizeWorkflow(run)]));
  const relationships = selectedAgents.map((run) => ({
    parentAgentRunId: run.parentAgentRunId ?? null, childAgentRunId: run.agentRunId,
    workflowRunId: run.workflowRunId ?? null, workflowPhaseId: run.phaseId ?? null,
  })).slice(-400);
  const artifacts = selectedAgents.flatMap((run) => (run.artifacts ?? []).map((artifact, index) => ({
    artifactId: String(artifact.artifactId ?? `${run.agentRunId}:${index}`), agentRunId: run.agentRunId,
    workflowRunId: run.workflowRunId ?? null, kind: String(artifact.kind ?? "artifact"), path: artifact.path ?? null,
    createdAt: run.completedAt ?? run.startedAt ?? run.createdAt,
  }))).slice(-400);
  return {
    version: snapshot.version, fleetId: snapshot.fleetId, rootSessionId: snapshot.rootSessionId,
    rootThreadId: snapshot.rootThreadId, lastAppliedSequence: snapshot.lastAppliedSequence,
    agents, workflows, relationships, artifacts, eventWindow: [], usage: snapshot.usage, updatedAt: snapshot.updatedAt,
    truncated: { agents: allAgents.length > selectedAgents.length, workflows: allWorkflows.length > selectedWorkflows.length, relationships: false, artifacts: false, events: false },
  };
}

function summarizeFleetEvent(event) {
  return {
    type: event?.type ?? "fleet_snapshot",
    eventId: event?.eventId,
    sequence: event?.sequence,
    timestamp: event?.occurredAt,
    agentRunId: event?.agentRunId,
    workflowRunId: event?.workflowRunId,
    phaseId: event?.phaseId,
  };
}

let pluginRevocationPromise;
let pendingConnect;

async function consolidateIdleMemory() {
  if (!runtime || runtime.memoryEnabled === false || runtime.memoryContribute === false || runtime.session.isStreaming || runtime.session.isCompacting || process.env.ZYRA_MEMORY_BACKGROUND === "0") return { skipped: true };
  if (memoryJobController) return { skipped: true };
  const controller = new AbortController(); memoryJobController = controller;
  try {
    const sdk = await loadSdk();
    const result = await sdk.runZyraMemoryConsolidation(runtime, { automatic: true, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]), includeCurrent: runtime.session.state?.messages?.some(message => message.role === "assistant") === true, maxStartupClaims: 1, phase2CooldownSeconds: 900 });
    controller.signal.throwIfAborted();
    const updated = result.stage1?.succeeded > 0 || result.phase2?.status === 'succeeded';
    const failed = result.stage1?.failed > 0 || result.phase2?.status === 'failed' || result.retryAfterMs !== undefined;
    return {
      updated,
      failed,
      lowQuota: result.lowQuota === true,
      quotaRetryAfterMs: result.quotaRetryAfterMs,
      checkedOnly: !updated && !failed && !result.lowQuota && !result.stage1?.noOutput,
      retryAfterMs: result.retryAfterMs,
    };
  } finally { if (memoryJobController === controller) memoryJobController = undefined; }
}

async function handleMessage(message) {
  if (message?.type === 'harness.transport.response') { harnessTransportBroker.handleResponse(message); return; }
  if (message?.type === 'threads.response') { threadBridgeClient.handleResponse(message); return; }
  if (message?.type === "control.response") {
    controlBridgeClient.handleResponse(message);
    return;
  }
  const id = message?.id;
  try {
    if (message?.type === "memory.cancel") { memoryJobController?.abort(); sendResponse(id, true, { cancelled: true }); return; }
    if (message?.type === "memory.global.configure") {
      if (!runtime) throw new Error("Zyra bridge is not connected.");
      const sdk = await loadSdk();
      const enabled = message.payload?.enabled === true;
      const { memoryUse, memoryContribute } = message.payload ?? {};
      if (!enabled || memoryContribute === false) memoryJobController?.abort();
      sendResponse(id, true, { result: { enabled: sdk.setZyraMemoryEnabled(runtime, enabled, { memoryUse, memoryContribute, deferRetrieval: true }) } });
      return;
    }
    if (message?.type === 'memory.run') {
      if (!runtime || runtime.session.isStreaming || runtime.session.isCompacting || memoryJobController) throw new Error('Wait for the current work before consolidating memory.');
      const controller = new AbortController(); memoryJobController = controller;
      try {
        const sdk = await loadSdk();
        const result = await sdk.runZyraMemoryConsolidation(runtime, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]) });
        sendResponse(id, true, { result });
      } finally { if (memoryJobController === controller) memoryJobController = undefined; }
      return;
    }
    if (message?.type === "memory.consolidate") { sendResponse(id, true, { result: await consolidateIdleMemory() }); return; }
    if (message?.type === 'plugin.revoke') {
      pluginRevocationPromise ??= Promise.resolve().then(async () => {
        await pendingConnect?.catch(() => undefined);
        declinePendingPermissions('Chat Plugin authority revoked.');
        abandonPendingUserInputs();
        stopTemporaryBrowserRelay();
        permissionReviewer?.dispose?.();
        const revokedRuntime = runtime;
        revokedRuntime?.managedBash?.abortAll?.('Chat Plugin authority revoked');
        await revokePluginRuntime(revokedRuntime);
        const cleanup = await Promise.allSettled([...(revokedRuntime?.managedBash?.jobs?.values?.() ?? [])].map(job => job.done));
        controlBridgeClient.dispose();
        assertManagedBashCleanup(cleanup, revokedRuntime?.managedBash?.jobs?.values?.() ?? []);
      });
      await pluginRevocationPromise;
      sendResponse(id, true, { result: { revoked: true } });
      return;
    }
    if (pluginRevocationPromise && message?.type !== 'dispose') throw new Error('Chat Plugin authority revoked.');
    if (message?.type === 'app.authorize') {
      if (!runtime) throw new Error('Zyra is not connected.');
      const decision = await requestToolPermission({ requestType: 'command', toolName: 'app', toolCallId: message.payload?.toolCallId,
        title: String(message.payload?.title || 'Allow this app operation?').slice(0, 160),
        detail: String(message.payload?.detail || '').slice(0, 96_000), grantLabel: 'This exact app operation only' });
      sendResponse(id, true, { result: { allowed: decision === 'acceptOnce' || decision === 'acceptForSession' } });
      return;
    }
    if (message?.type === 'model.preconnect') {
      const { model, codexServiceTier } = message.payload || {};
      const session = runtime?.session;
      // A new chat may still have the worker default until Send applies the
      // composer's selection. Resolve that choice without changing the session.
      const selected = session && !session.isStreaming && !session.isCompacting &&
        typeof model === 'string' && model.startsWith('openai-codex/')
        ? session.modelRegistry.find('openai-codex', model.slice('openai-codex/'.length)) : undefined;
      if (selected) {
        void runtime.draftConnection?.start(selected, session.agent.sessionId, codexServiceTier, session.agent.transport);
      } else {
        runtime?.draftConnection?.cancel();
      }
      sendResponse(id, true, { result: { accepted: !!selected } });
      return;
    }
    if (message?.type === 'prepare') {
      const sdk = await loadSdk();
      sendResponse(id, true, { result: await sdk.prepareZyraSessionRuntime(message.payload || {}) });
      return;
    }
    if (message?.type === "connect") {
      pendingConnect = handleConnect(message.payload ?? {});
      sendResponse(id, true, { result: await pendingConnect });
      return;
    }
    if (message?.type === "prompt") {
      sendResponse(id, true, { result: await handlePrompt(message.payload ?? {}) });
      return;
    }
    // Private owner operation. The public bridge only admits configure
    // against a session the user has actually attached to.
    if (message?.type === 'permissions.commands') {
      const { agentRunId, forgetId } = message.payload ?? {};
      if (!runtime?.commandGrants) throw new Error('No command approvals are available.');
      sendResponse(id, true, { result: runtime.commandGrants.review(agentRunId, forgetId) });
      return;
    }
    if (message?.type === 'worker_chat.configure') {
      const { agentRunId, sessionId, runtimeMode } = message.payload ?? {};
      if (!runtime?.fleet) throw new Error('The owning chat is unavailable.');
      const result = runtime.fleet.configureWorkerChat(agentRunId, sessionId, runtimeMode);
      runtime.commandGrants?.reset(agentRunId);
      sendResponse(id, true, { result });
      return;
    }
    if (message?.type === "configure") {
      sendResponse(id, true, { result: await handleConfigure(message.payload ?? {}) });
      return;
    }
    if (message?.type === 'harness.transport') {
      if (!runtime) throw new Error('Zyra bridge is not connected.');
      const sdk = await loadSdk();
      sdk.setZyraHarnessTransport(runtime, message.payload);
      sendResponse(id, true, { result: { prepared: true } });
      return;
    }
    if (message?.type === 'preferences.get' || message?.type === 'memory.configure') {
      const result = sessionPreferences(runtime, await loadSdk(), message.type, message.payload ?? {});
      if (message.type === 'memory.configure') send({ type: 'event', event: { type: 'session_memory', memoryMode: result.memoryMode } });
      sendResponse(id, true, { result });
      return;
    }
    if (message?.type === "auth.refresh") {
      sendResponse(id, true, { result: await handleAuthRefresh(message.payload ?? {}) });
      return;
    }
    if (message?.type === "generate_text") {
      sendResponse(id, true, { result: await handleGenerateText(message.payload ?? {}) });
      return;
    }
    if (message?.type === "models") {
      sendResponse(id, true, { result: await handleModels(message.payload ?? {}) });
      return;
    }
    if (message?.type === "warmup") {
      sendResponse(id, true, { result: await handleWarmup(message.payload ?? {}) });
      return;
    }
    if (message?.type === "abort") {
      sendResponse(id, true, { result: await handleAbort() });
      return;
    }
    if (message?.type === "managed_bash.list") {
      if (!runtime?.managedBash) throw new Error("Managed command runtime is not connected.");
      const { jobs } = listManagedBashJobs(runtime.managedBash, message.payload ?? {});
      const agents = runtime.fleet?.snapshot?.()?.agents;
      for (const job of jobs) if (job.ownerAgentRunId) job.ownerLabel = agents?.[job.ownerAgentRunId]?.label;
      sendResponse(id, true, { result: { jobs, workerBytes: process.memoryUsage.rss() } });
      return;
    }
    if (message?.type === "managed_bash.stop") {
      if (!runtime?.managedBash) throw new Error("Managed command runtime is not connected.");
      sendResponse(id, true, { result: await stopManagedBashJobs(runtime.managedBash, message.payload ?? {}) });
      return;
    }
    if (message?.type === "user_input.respond") {
      const requestId = String(message.payload?.requestId || "");
      const result = resolveUserInputRequest(requestId, message.payload || {});
      if (!result) {
        throw new Error(`Unknown user-input request: ${requestId || "missing"}`);
      }
      sendResponse(id, true, { result });
      return;
    }
    if (["canonical_message.append", "canonical_message.find"].includes(message?.type)) {
      sendResponse(id, true, { result: await handleCanonicalMessageOperation(message.type, message.payload ?? {}) });
      return;
    }
    if (["steer", "model_ping", "follow_up", "compact", "clear_queue", "reload", "bash.abort"].includes(message?.type)) {
      sendResponse(id, true, { result: await handleSessionOperation(message.type, message.payload ?? {}) });
      return;
    }
    if (message?.type === 'thread_message.receive') {
      if (!runtime?.session) throw new Error('Recipient thread is not connected.');
      sendResponse(id, true, { result: await deliverThreadMessage(runtime.session, message.payload.message) });
      return;
    }
    if (/^(?:agents|workflows)\./.test(message?.type ?? "")) {
      sendResponse(id, true, { result: await handleFleetOperation(message.type, message.payload ?? {}) });
      return;
    }
    if (message?.type === "dispose") {
      threadBridgeClient.dispose();
      harnessTransportBroker.dispose();
      controlBridgeClient.dispose();
      await disposeRuntime();
      await stopHarnessServe();
      sendResponse(id, true, { result: {} });
      process.exit(0);
    }
    throw new Error(`Unknown bridge message: ${message?.type ?? "missing"}`);
  } catch (error) {
    sendResponse(id, false, {
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    });
  }
}

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  try {
    void handleMessage(JSON.parse(line));
  } catch (error) {
    send({
      type: "protocol_error",
      error: error instanceof Error ? error.message : String(error),
    });
  }
});

function disposeAndExit() {
  threadBridgeClient.dispose();
  harnessTransportBroker.dispose();
  controlBridgeClient.dispose();
  void disposeRuntime().then(() => process.exit(0), error => {
    process.stderr.write(`Bridge cleanup failed: ${error?.message || String(error)}\n`);
    process.exit(1);
  });
}

process.on("SIGTERM", disposeAndExit);
process.on("SIGINT", disposeAndExit);
