import { readSavedComposerConfiguration } from './composer-configuration.mjs';
import { runningWork } from './running-work.mjs';
import { readPermissionDecision } from '../permission-question.mjs';
import { prepareAgentUpdate, cancelAgentUpdate, releaseAgentUpdate } from './update-maintenance.mjs';
import { assertRuntimeStartAllowed, recordInstallHandoff } from './install-guard.mjs';
import { normalizePromptImages } from '../prompt-images.mjs';
import { initialChatTitleState } from '../chat-title-tool.mjs';
import { normalizeChatModel } from './chat-model.mjs';
import { ReplayWindow } from './replay-window.mjs';
import { ApprovalResponses } from "./approval-responses.mjs";
import { UserInputResponses } from "./user-input-responses.mjs";
import { RUNTIME_ACTIVATION_VERSION, readRuntimeRevision } from "./runtime-revision.mjs";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { newChatDefaults } from './composer-defaults.mjs';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { EventEmitter } from "node:events";
import { ServerMemoryQueue, readMemoryJobHistory, writeMemoryJobStatus } from "../memory/server-memory-queue.mjs";
import { AgentBridgeWorker } from "./bridge-worker.mjs";
import { SessionResourceCoordinator } from './session-resource-coordinator.mjs';
import { SessionWorkerPool } from './session-worker-pool.mjs';
import { HarnessTransport } from './harness-transport.mjs';
import { ExternalToolSessions } from './external-tools.mjs';
import { chatPermissionLimit, isIndependentChat } from './side-chat.mjs';
import { AgentThreadCoordinator } from './thread-coordinator.mjs';
import { isSupportingAgentMessage } from '../threads/message-origin.mjs';
import { ChildThreadWorker } from './child-thread-worker.mjs';
import { agentEndOutcome } from './agent-end-outcome.mjs';
import { ServerPluginAuthority } from "./plugin-authority.mjs";
import { TurnReceipts } from './turn-receipts.mjs';
import { ModelDiscovery } from './model-discovery.mjs';
import { AgentEventJournal } from "./event-journal.mjs";
import { requestAgentAppOperation, completeAgentAppOperation, validateAgentAppOperation } from './app-operations.mjs';
import { CanonicalChatCatalog } from "./catalog.mjs";
import { CanonicalChatAttention } from "./chat-attention.mjs";
import { getAgentServerPaths } from "./paths.mjs";
import { isNetworkRecoveryError } from "../network-recovery.mjs";
import {
  AGENT_SERVER_PROTOCOL_VERSION,
  AGENT_SERVER_METHODS,
  AgentServerProtocolError,
  MAX_AGENT_SERVER_REPLAY_EVENTS,
  assertAgentServerIdentifier,
  assertAgentServerMessageSize,
  assertAgentServerMethod,
  createAgentServerLineReader,
  writeAgentServerMessage
} from "./protocol.mjs";

const DEFAULT_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
const HANDSHAKE_TIMEOUT_MS = 5_000;
const BRIDGE_CONNECT_TIMEOUT_MS = 60_000;
const DESKTOP_WORKSPACE_TIMEOUT_MS = 15_000;
const DESKTOP_WORKSPACE_KINDS = new Set(["browser", "details", "explorer", "resources", "agents", "diff", "terminal"]);
const DESKTOP_WORKSPACE_OPERATIONS = new Set(["open", "list", "show"]);
// Paused, blocked and recovered records are durable. Only live executions
// or outstanding user decisions need to pin a detached worker.
const EXECUTING_FLEET_STATUSES = new Set(["queued", "starting", "running", "waiting"]);
const ACTIVE_FLEET_STATUSES = new Set([...EXECUTING_FLEET_STATUSES, "blocked", "paused", "recovering"]);
const BRIDGE_REQUEST_PATTERN = /^(?:prompt|thread_message\.receive|configure|permissions\.commands|preferences\.get|memory\.configure|memory\.run|memory\.global\.configure|auth\.refresh|abort|bash\.abort|steer|model_ping|model\.preconnect|follow_up|compact|clear_queue|reload|canonical_message\.(?:append|find)|managed_bash\.(?:list|stop)|approval\.respond|user_input\.respond|agents\.[a-zA-Z0-9._-]+|workflows\.[a-zA-Z0-9._-]+)$/;

function hashAuthorityProof(value) {
  return createHash("sha256").update(String(value || "")).digest("base64url");
}

function tokensMatch(leftValue, rightValue) {
  const left = Buffer.from(String(leftValue || ""));
  const right = Buffer.from(String(rightValue || ""));
  return left.length === right.length && left.length > 0 && timingSafeEqual(left, right);
}

function normalizeRequestContext(value) {
  if (!value || typeof value !== "object") return null;
  const turnId = value.turnId ? assertAgentServerIdentifier(value.turnId, "turn id") : null;
  const localThreadId = value.localThreadId ? assertAgentServerIdentifier(value.localThreadId, "local thread id") : null;
  if (!turnId && !localThreadId) return null;
  return Object.freeze({ ...(turnId ? { turnId } : {}), ...(localThreadId ? { localThreadId } : {}) });
}

export class ZyraAgentServer extends EventEmitter {
  constructor(options = {}) {
    super();
    this.root = path.resolve(options.root || path.resolve(import.meta.dirname, "../.."));
    this.paths = getAgentServerPaths(options);
    this.endpoint = options.endpoint !== undefined ? options.endpoint : this.paths.endpoint;
    this.token = options.token || randomBytes(32).toString("base64url");
    this.desktopAuthorityHash = options.desktopAuthorityToken
      ? hashAuthorityProof(options.desktopAuthorityToken)
      : String(options.desktopAuthorityHash || "").trim() || null;
    this.idleTimeoutMs = Math.max(1_000, Number(options.idleTimeoutMs) || DEFAULT_IDLE_TIMEOUT_MS);
    this.createWorker = options.createWorker || ((input) => new AgentBridgeWorker(input));
    // An injected worker factory owns its preparation strategy.
    this.sessionResources = new SessionResourceCoordinator(this, options.sessionResourceOptions);
    this.sessionWorkerPool = options.createWorker ? null : new SessionWorkerPool(this.root, undefined, () => !this.sessionResources.underPressure());
    this.harnessTransport = new HarnessTransport(this.root);
    this.catalog = options.catalog || new CanonicalChatCatalog(options);
    this.chatAttention = new CanonicalChatAttention(this);
    this.catalog.index?.on?.("modelsChanged", change => this.broadcastCatalogChanged(change));
    this.clients = new Map();
    this.sessions = new Map();
    this.settlementTimer = null;
    this.settlementDeadline = null;
    this.settlementStopping = false;
    this.threads = new AgentThreadCoordinator(this);
    this.pluginAuthority = new ServerPluginAuthority();
    this.utilityWorker = null;
    this.modelDiscovery = new ModelDiscovery(this);
    this.canonicalMessageQueues = new Map();
    this.desktopWorkspaceRequests = new Map();
    this.appRequests = new Map();
    this.externalTools = new ExternalToolSessions(this, options.externalTools);
    this.server = null;
    this.startedAt = null;
    this.instanceId = null;
    this.retiring = false;
    this.pendingRequests = 0;
    const memoryStatusFile = path.join(this.paths.stateDirectory, "memory-jobs.json");
    this.memoryQueue = new ServerMemoryQueue({
      ...options.memoryQueueOptions,
      history: readMemoryJobHistory(memoryStatusFile),
      onStatus: (status) => { try { if (this.server) writeMemoryJobStatus(memoryStatusFile, status); } catch { /* Status storage must not interrupt a chat. */ } },
      run: async (session, signal) => {
        const cancel = () => { void session.worker.request("memory.cancel").catch(() => {}); };
        signal.addEventListener("abort", cancel, { once: true });
        try { signal.throwIfAborted(); return await session.worker.request("memory.consolidate", {}, { timeoutMs: 125_000 }); }
        catch (error) { cancel(); throw error; }
        finally { signal.removeEventListener("abort", cancel); }
      },
    });
  }

  async start() {
    this.settlementStopping = false;
    if (this.server) return this.descriptor();
    mkdirSync(this.paths.stateDirectory, { recursive: true });
    this.assertNoIncompatibleServer();
    await assertRuntimeStartAllowed(this.paths, this.root);
    // Preparation loads execution modules only, without credentials or model
    // calls. Overlap that IO with fingerprinting after install admission passes.
    this.sessionWorkerPool?.prepare();
    try {
      this.runtimeRevision = await readRuntimeRevision(this.root);
      this.instanceId = randomUUID();
      if (!this.desktopAuthorityHash) {
        try {
          this.desktopAuthorityHash = readFileSync(this.paths.desktopAuthorityFile, "utf8").trim() || null;
        } catch {}
      }
      if (process.platform !== "win32" && typeof this.endpoint === "string" && existsSync(this.endpoint)) rmSync(this.endpoint, { force: true });
      this.server = net.createServer((socket) => this.accept(socket));
      await new Promise((resolve, reject) => {
        this.server.once("error", reject);
        this.server.listen(this.endpoint, resolve);
      });
      if (this.endpoint === 0) {
        const address = this.server.address();
        if (!address || typeof address === "string") throw new Error("Agent-server test endpoint did not bind to TCP.");
        this.endpoint = address.port;
      }
      this.startedAt = new Date().toISOString();
      if (this.desktopAuthorityHash) {
        writeFileSync(this.paths.desktopAuthorityFile, this.desktopAuthorityHash, { encoding: "utf8", mode: 0o600 });
      }
      this.writeDescriptor();
      try {
        this.stopChatDisplay = this.catalog.sharedDisplay?.watch((ids, discover) => {
          if (!this.server || this.settlementStopping) return;
          try {
            for (const id of ids) this.refreshAttachedDisplay(id);
            const canonicalChatId = !discover && ids.length === 1 ? ids[0] : undefined;
            this.broadcastCatalogChanged({ canonicalChatId, metadata: true });
          } catch (error) { this.emit('catalog-watch-error', error); }
        });
      } catch (error) { this.emit('catalog-watch-error', error); }
      this.memoryQueue.notify();
      this.resourceTimer = setInterval(() => this.sessionResources.sweep(), 5_000);
      this.resourceTimer.unref();
      return this.descriptor();
    } catch (error) {
      this.sessionWorkerPool?.cancelPreparation('Server startup failed.');
      throw error;
    }
  }

  async stop(reason = "Agent server stopped.") {
    this.settlementStopping = true;
    this.stopChatDisplay?.();
    this.stopChatDisplay = null;
    clearInterval(this.resourceTimer);
    clearTimeout(this.settlementTimer);
    this.settlementTimer = null;
    this.settlementDeadline = null;
    clearTimeout(this.updateMaintenance?.timer);
    this.sessionWorkerPool?.dispose(reason);
    this.externalTools.dispose();
    this.memoryQueue.dispose();
    await this.catalog.sharedDisplay?.flush();
    await this.catalog.index?.closeModelBackfill?.();
    for (const session of new Set(this.sessions.values())) session.dispose(reason);
    this.sessions.clear();
    this.utilityWorker?.dispose(reason);
    this.utilityWorker = null;
    await this.harnessTransport.dispose();
    for (const pending of this.desktopWorkspaceRequests.values()) {
      clearTimeout(pending.timer);
      pending.reject(Object.assign(new Error(reason), { code: "DESKTOP_WORKSPACE_UNAVAILABLE" }));
    }
    this.desktopWorkspaceRequests.clear();
    for (const pending of this.appRequests.values()) { clearTimeout(pending.timer); pending.reject(new Error('Agent server closed during app operation.')); }
    this.appRequests.clear();
    for (const client of this.clients.values()) client.socket.destroy();
    this.clients.clear();
    const server = this.server;
    this.server = null;
    if (server) {
      const closed = new Promise((resolve) => server.close(resolve));
      server.closeAllConnections?.();
      await closed;
    }
    if (process.platform !== "win32" && typeof this.endpoint === "string") rmSync(this.endpoint, { force: true });
    rmSync(this.paths.descriptorFile, { force: true });
  }

  assertNoIncompatibleServer() {
    const descriptorSuffix = `-${this.paths.channel}.json`;
    const legacyLockSuffix = `-${this.paths.channel}.lock`;
    for (const name of readdirSync(this.paths.stateDirectory)) {
      const generationFile = name.startsWith('agent-server-v') && (name.endsWith(descriptorSuffix) || name.endsWith(legacyLockSuffix));
      if (!generationFile || name === path.basename(this.paths.descriptorFile)) continue;
      const generationPath = path.join(this.paths.stateDirectory, name);
      let pid = 0;
      try {
        pid = Number(JSON.parse(readFileSync(generationPath, 'utf8')).pid) || 0;
      } catch {
        rmSync(generationPath, { force: true });
        continue;
      }
      if (pid > 0) {
        try {
          process.kill(pid, 0);
          throw new AgentServerProtocolError(`Another Zyra agent server generation is still running (PID ${pid}). Close the older Zyra client before starting this version.`, 'AGENT_SERVER_PROTOCOL_CONFLICT');
        } catch (error) {
          if (error instanceof AgentServerProtocolError) throw error;
        }
      }
      // Generation descriptors and locks contain no chat data. Removing dead
      // discovery state prevents a later unrelated PID reuse from blocking startup.
      rmSync(generationPath, { force: true });
    }
  }

  descriptor() {
    return {
      version: AGENT_SERVER_PROTOCOL_VERSION,
      activationVersion: RUNTIME_ACTIVATION_VERSION,
      runtimeRevision: this.runtimeRevision,
      pid: process.pid,
      endpoint: this.endpoint,
      token: this.token,
      channel: this.paths.channel,
      namespaceId: this.paths.namespaceId,
      startedAt: this.startedAt
    };
  }

  state({ identityOnly = false } = {}) {
    const uniqueSessions = identityOnly ? [] : [...new Set(this.sessions.values())];
    return {
      version: AGENT_SERVER_PROTOCOL_VERSION,
      activationVersion: RUNTIME_ACTIVATION_VERSION,
      runtimeRevision: this.runtimeRevision,
      pid: process.pid,
      startedAt: this.startedAt,
      clients: this.clients.size,
      methods: AGENT_SERVER_METHODS,
      instance: this.instanceIdentity(),
      sessions: uniqueSessions.map((session) => session.summary()),
      activity: this.runtimeActivity()

    };
  }

  runtimeActivity() {
    // Heartbeats need only the retirement counters. Avoid copying every
    // attached client, request context and turn to answer an identity probe.
    let activeTurns = 0, backgroundChats = 0, attention = 0, requests = 0;
    for (const session of new Set(this.sessions.values())) {
      const view = session.activitySummary?.() ?? session.summary();
      if (view.latestTurn?.state === 'running') activeTurns++;
      if (view.backgroundWorkActive) backgroundChats++;
      if (view.attention) attention++;
      requests += Number(view.activeRequests) || 0;
    }
    return {
      activeTurns, backgroundChats, attention,
      requests: Math.max(0, this.pendingRequests - 1, requests)
        + (this.memoryQueue.active ? 1 : 0),
      workspaceRequests: this.desktopWorkspaceRequests.size + this.appRequests.size,
      externalTools: this.externalTools.sessions.size
    };
  }

  assertWorkAdmission() {
    if (this.updateMaintenance || this.retiring) throw new AgentServerProtocolError('An agent update is being prepared.', 'AGENT_SERVER_UPDATE_PENDING');
  }

  instanceIdentity() {
    return {
      instanceId: this.instanceId,
      namespaceId: this.paths.namespaceId,
      channel: this.paths.channel,
      protocolVersion: AGENT_SERVER_PROTOCOL_VERSION,
      runtimeRevision: this.runtimeRevision,
      startedAt: this.startedAt,
    };
  }

  accept(socket) {
    const connectionId = `agent-client:${randomUUID()}`;
    const client = {
      connectionId,
      clientId: null,
      surface: null,
      canControl: false,
      canOpenWorkspace: false,
      authenticated: false,
      socket,
      attachedSessionIds: new Set(),
      cleanupReader: null,
      handshakeTimer: null
    };
    client.handshakeTimer = setTimeout(() => socket.destroy(), HANDSHAKE_TIMEOUT_MS);
    client.handshakeTimer.unref?.();
    client.cleanupReader = createAgentServerLineReader(
      socket,
      (message) => void this.handleClientMessage(client, message),
      (error) => this.sendError(client, undefined, error)
    );
    socket.on("error", () => undefined);
    socket.once("close", () => this.dropClient(client));
  }

  async handleClientMessage(client, message) {
    try {
      assertAgentServerMessageSize(message);
      if (!client.authenticated) {
        this.authenticate(client, message);
        return;
      }
      if (message?.type === "control.response") {
        this.handleControlResponse(client, message);
        return;
      }
      if (message?.type === 'desktop.app.response') {
        completeAgentAppOperation(this, client, message);
        return;
      }
      if (message?.type === "desktop.workspace.response") {
        this.handleDesktopWorkspaceResponse(client, message);
        return;
      }
      if (message?.type !== "request") throw new AgentServerProtocolError("Expected an agent-server request.");
      const id = assertAgentServerIdentifier(message.id, "request id");
      const method = assertAgentServerMethod(message.method);
      if (this.retiring) throw new AgentServerProtocolError("Zyra's background service is restarting. Try again shortly.", "AGENT_SERVER_RESTARTING");
      if (this.updateMaintenance && !['server.status', 'server.retire', 'server.cancelUpdate'].includes(method)) throw new AgentServerProtocolError('An agent update is being prepared.', 'AGENT_SERVER_UPDATE_PENDING');
      this.pendingRequests++;
      let result;
      try { result = await this.handleRequest(client, method, message.params || {}); }
      finally { this.pendingRequests--; }
      this.send(client, { type: "response", id, ok: true, result });
      if (method === "server.retire") setImmediate(() => this.emit("retire"));
    } catch (error) {
      this.sendError(client, message?.id, error);
      if (!client.authenticated) client.socket.destroy();
    }
  }

  authenticate(client, message) {
    if (message?.type !== "hello" || message.version !== AGENT_SERVER_PROTOCOL_VERSION || !tokensMatch(message.token, this.token)) {
      throw new AgentServerProtocolError("Agent-server authentication failed.", "AGENT_SERVER_AUTH_FAILED");
    }
    client.clientId = assertAgentServerIdentifier(message.clientId, "client id");
    client.surface = String(message.surface || "unknown").slice(0, 64);
    // Presentation only: never grants an authority or changes client identity.
    client.displayName = typeof message.displayName === 'string'
      ? message.displayName.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 96) : '';
    const expectedAuthorityHash = this.getDesktopAuthorityHash();
    const verifiedDesktop = client.surface === "desktop"
      && Boolean(expectedAuthorityHash)
      && tokensMatch(hashAuthorityProof(message.authorityProof), expectedAuthorityHash);
    client.updateMaintenanceVersion = message.updateMaintenanceVersion === 1 ? 1 : 0;
    client.canControl = verifiedDesktop && message.authorities?.includes?.("desktop-control") === true;
    client.canOpenWorkspace = verifiedDesktop && message.authorities?.includes?.("desktop-workspace") === true;
    client.canOperateApp = verifiedDesktop && message.authorities?.includes?.('desktop-app') === true;
    client.authenticated = true;
    clearTimeout(client.handshakeTimer);
    this.clients.set(client.connectionId, client);
    this.send(client, {
      type: "hello.ok",
      version: AGENT_SERVER_PROTOCOL_VERSION,
      activationVersion: RUNTIME_ACTIVATION_VERSION,
      runtimeRevision: this.runtimeRevision,
      connectionId: client.connectionId,
      server: this.state()
    });
  }

  getDesktopAuthorityHash() {
    try {
      const persisted = readFileSync(this.paths.desktopAuthorityFile, "utf8").trim();
      if (persisted) this.desktopAuthorityHash = persisted;
    } catch {}
    return this.desktopAuthorityHash;
  }

  async handleRequest(client, method, params) {
    if (method === 'session.runningWork') return runningWork(this, client, params);
    if (method === 'server.prepareUpdate') return prepareAgentUpdate(this, client, params);
    if (method === 'server.cancelUpdate') return cancelAgentUpdate(this, client, params);
    if (method === 'tools.status') return this.externalTools.status();
    if (method === 'tools.open') return this.externalTools.open(client, params);
    if (method === 'tools.control') return this.externalTools.control(client, params);
    if (method === 'tools.close') return this.externalTools.cancel(client, params);
    if (method === "server.status") return this.state({ identityOnly: params?.identityOnly === true });
    if (method === "server.retire") {
      if (params.activationVersion !== undefined && (params.activationVersion !== RUNTIME_ACTIVATION_VERSION
        || typeof params.expectedRevision !== "string" || !/^[a-f0-9]{64}$/.test(params.expectedRevision))) {
        throw new AgentServerProtocolError("Unsupported runtime activation handshake.", "AGENT_SERVER_UPGRADE_REQUIRED");
      }
      if (!client.canControl) throw new AgentServerProtocolError("Only verified Zyra Desktop can restart the background service.", "AGENT_SERVER_AUTH_FAILED");
      if (params.expectedInstanceId !== undefined && params.expectedInstanceId !== this.instanceId) {
        throw new AgentServerProtocolError('The running Zyra instance changed. Refresh its status before updating.', 'AGENT_SERVER_INSTANCE_CHANGED');
      }
      const lease = this.updateMaintenance;
      if (lease && (lease.preparing || lease.owner !== client.connectionId || lease.leaseId !== params.leaseId)) throw new AgentServerProtocolError('The update confirmation changed.', 'AGENT_SERVER_UPDATE_PENDING');
      const busy = Object.values(this.runtimeActivity()).some(count => count > 0);
      if (busy) throw new AgentServerProtocolError("Zyra's background service needs an update. Let active work finish, then try again.", "AGENT_SERVER_UPGRADE_BUSY");
      if (this.listenerCount("retire") === 0) throw new AgentServerProtocolError("Restart Zyra's background service to finish updating.", "AGENT_SERVER_UPGRADE_REQUIRED");
      if (lease && params.targetVersion) recordInstallHandoff(this.paths, this.root, lease, params.targetVersion, this.runtimeRevision, params.receiptNonce);
      clearTimeout(lease?.timer);
      this.retiring = true;
      // Freeze queued maintenance in the same tick as admission closes. A timer
      // must not start a new job between the idle check and process shutdown.
      this.memoryQueue.dispose();
      return { retiring: true };
    }
    if (method === "runtime.prepare") {
      this.sessionWorkerPool?.prepare();
      if (String(params.model || '').startsWith('opencode-harness/')) await this.harnessTransport.prepare();
      return { prepared: true };
    }
    if (method === "runtime.models") {
      return this.modelDiscovery.refresh(params);
    }
    if (method === "runtime.generateText") {
      const timeoutMs = Math.max(1_000, Math.min(120_000, Number(params.timeoutMs) || 60_000));
      return this.modelDiscovery.generate(params, timeoutMs);
    }
    if (method === "desktop.workspace.open") return this.openDesktopWorkspace(client, params);
    if (method === "auth.refresh") return this.refreshAuthProvider(client, params);
    if (method === "catalog.registerProject") {
      return { project: this.catalog.registerProject(params.project) };
    }
    if (method === "catalog.projects") return { projects: this.catalog.projectPaths() };
    if (method === "catalog.list") {
      const chats = await this.catalog.list(params);
      return { chats: chats.map((chat) => this.projectCatalogChat(chat)) };
    }
    if (method === 'desktop.app.validate') return validateAgentAppOperation(this, client, params);
    if (method === "catalog.get") {
      const chat = await this.catalog.find(params.session, params);
      if (!chat) return { chat: null };
      const id = chat.canonicalChatId;
      const saved = params.composerConfiguration === true && !this.sessions.get(id)?.connectedResult
        ? await this.savedComposerConfiguration(chat).catch(() => null) : null;
      // A worker that connected during disk I/O always supersedes the file.
      const projected = this.projectCatalogChat(chat);
      if (!projected.config && saved) projected.config = saved;
      return { chat: projected };
    }
    if (method === "catalog.history") {
      return { history: await this.catalog.history(params.session, params) };
    }
    if (method === "catalog.entry.body") {
      const body = await this.catalog.historyEntryBody(params.session, params.ref, params);
      return { body };
    }
    if (method === "catalog.tool-output.search") {
      const matches = await this.catalog.searchToolResults(params.session, params.query, params);
      return { matches };
    }
    if (method === "catalog.message.append" || method === "catalog.message.find") {
      if (!client.canControl) {
        throw new AgentServerProtocolError("Canonical message writes require verified Desktop authority.", "AGENT_SERVER_AUTH_FAILED");
      }
      const selector = String(params.session || params.conversationId || "").trim();
      if (!selector) throw new AgentServerProtocolError("Canonical chat id is required.");
      const canonicalChatId = this.catalog.resolveAlias(selector);
      if (method === "catalog.message.append"
        && String(params.message?.conversationId || "").trim() !== canonicalChatId) {
        throw new AgentServerProtocolError("Canonical message conversation does not match its selected transcript.");
      }
      return this.withCanonicalMessageLock(canonicalChatId, async () => {
        const activeSession = this.sessions.get(canonicalChatId);
        const receipt = activeSession
          ? method === "catalog.message.append"
            ? await activeSession.appendCanonicalMessage(params.message)
            : await activeSession.findCanonicalMessageReceipt(params.operationId)
          : method === "catalog.message.append"
            ? await this.catalog.appendCanonicalMessage(canonicalChatId, params.message)
            : await this.catalog.findCanonicalMessageReceipt(canonicalChatId, params.operationId);
        if (method === "catalog.message.append") {
          this.broadcastCatalogChanged({ canonicalChatId, canonicalMessage: true });
        }
        return { receipt };
      });
    }
    if (method === "catalog.update") {
      if (params.settled !== undefined) {
        if (typeof params.settled !== 'boolean') throw new AgentServerProtocolError('Choose whether to settle this chat.');
        const active = this.sessions.get(this.catalog.resolveAlias(params.session));
        const presence = this.sessionPresence(this.catalog.resolveAlias(params.session));
        if (params.settled && (active?.latestTurn?.state === 'running' || active?.foregroundPromptRequests > 0 || presence.state === 'background' || presence.attention)) throw new AgentServerProtocolError('Finish the current turn before settling this chat.');
        if (params.settled && params.settlementIfAbsent !== true && active) {
          for (const id of [...active.pendingUserInputRequestIds]) {
            if (active.pendingUserInputModes.get(id) !== 'async') continue;
            await active.request(client, 'user_input.respond', { requestId: id, answers: {}, cancelled: true, deferContinuation: true }, { turnId: `answer-${id}`, localThreadId: client.clientId });
          }
        }
      }
      const chat = await this.catalog.updateChat(params.session, {
        ...(params.settled !== undefined ? { settled: params.settled, settlementIfAbsent: params.settlementIfAbsent === true } : {}),
        ...(params.title !== undefined ? { title: params.title, ...(typeof params.expectedTitle === 'string' ? { expectedTitle: params.expectedTitle } : {}), ...(params.titleSource === 'refresh' ? { titleSource: 'refresh' } : {}) } : {}),
        ...(params.project !== undefined ? { project: params.project } : {}),
        ...(params.cwd !== undefined ? { cwd: params.cwd } : {}),
        ...(params.archived !== undefined ? { archived: params.archived === true } : {}),
        ...(params.deleted !== undefined ? { deleted: params.deleted === true } : {})
      });
      const activeSession = this.sessions.get(chat.canonicalChatId);
      if (activeSession && chat.deleted) {
        activeSession.dispose("Canonical chat was deleted.");
        this.removeSession(activeSession);
      } else if (activeSession) {
        activeSession.connectedResult = {
          ...(activeSession.connectedResult || {}),
          sessionName: chat.title,
          project: chat.project,
          cwd: chat.cwd,
          archived: chat.archived,
          deleted: chat.deleted
        };
        activeSession.publish({
          type: "session_metadata",
          title: chat.title,
          project: chat.project,
          cwd: chat.cwd,
          archived: chat.archived,
          deleted: chat.deleted
        });
      }
      this.broadcastCatalogChanged({ canonicalChatId: chat.canonicalChatId, metadata: true });
      return { chat: this.projectCatalogChat(chat) };
    }
    if (method === "session.pluginAuthority") {
      if (!client.canControl) throw new AgentServerProtocolError('Plugin revocation requires verified Desktop authority.', 'AGENT_SERVER_AUTH_FAILED');
      this.pluginAuthority.update(params, (key) => this.catalog.resolveAlias(key));
      const affected = [...new Set(this.sessions.values())].filter((session) =>
        !this.pluginAuthority.allows(session.sessionKey, session.pluginSkillSources));
      const results = await Promise.allSettled(affected.map((session) => session.revokePluginAuthority()));
      if (results.some((result) => result.status === 'rejected')) {
        throw new AgentServerProtocolError('Plugin authority is blocked, but runtime cleanup could not be confirmed.', 'AGENT_SERVER_PLUGIN_CLEANUP_FAILED');
      }
      return { revoked: affected.map((session) => session.sessionKey) };
    }
    if (method === "session.attach") return this.attachSession(client, params);
    if (method === "session.view") {
      const chat = await this.catalog.find(params.session, { allProjects: true });
      if (!chat || chat.deleted) throw new AgentServerProtocolError("Chat is unavailable.", "AGENT_SERVER_SESSION_NOT_FOUND");
      if (typeof params.viewing !== 'boolean' || typeof params.viewId !== 'string' || !/^[\w:.-]{1,128}$/.test(params.viewId)) {
        throw new AgentServerProtocolError('Chat view report is invalid.');
      }
      return this.chatAttention.report(client, chat.canonicalChatId, params);
    }
    if (method === "session.join") {
      const chat = await this.catalog.find(params.session, { allProjects: true });
      if (!chat || chat.deleted) throw new AgentServerProtocolError("Chat is unavailable.", "AGENT_SERVER_SESSION_NOT_FOUND");
      const session = this.requireSession(chat.canonicalChatId);
      this.pluginAuthority.assertAllowed(session.sessionKey, session.pluginSkillSources);
      if (session.connectPromise) await session.connectPromise;
      if (session.disposed) throw new AgentServerProtocolError("Chat is no longer active.", "AGENT_SERVER_SESSION_NOT_FOUND");
      session.attach(client, client.surface === "mobile");
      return this.attachmentSnapshot(session, params.lastSequence, params.recoverTurnId);
    }
    const session = this.requireSession(params.sessionKey);
    if (method === "session.detach" && session.observers.has(client)) {
      session.detach(client);
      return { detached: true, sessionKey: session.sessionKey };
    }
    if (method === "session.request" && session.observers.has(client)
        && ["managed_bash.list", "preferences.get"].includes(params.type)) {
      return session.request(client, params.type, {}, undefined);
    }
    if (!session.clients.has(client)) {
      throw new AgentServerProtocolError("Client is not attached to this canonical chat.", "AGENT_SERVER_AUTH_FAILED");
    }
    if (method === "session.request") {
      if (client.surface === 'tui' && ['prompt', 'steer', 'follow_up'].includes(String(params.type || ''))) session.foregroundTuiClient = client;
      return session.request(client, params.type, params.payload || {}, params.requestContext);
    }
    if (method === "session.detach") {
      session.detach(client);
      return { detached: true, sessionKey: session.sessionKey };
    }
    if (method === "session.stop") {
      session.dispose(String(params.reason || "Session stopped explicitly."));
      this.removeSession(session);
      return { stopped: true, sessionKey: session.sessionKey };
    }
    throw new AgentServerProtocolError(`Unsupported method: ${method}.`);
  }

  async refreshAuthProvider(client, params) {
    const provider = String(params.provider || "").trim();
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(provider)) throw new AgentServerProtocolError("Auth refresh provider is invalid.");
    if (![...this.sessions.values()].some((session) => session.clients.has(client))) {
      throw new AgentServerProtocolError("Auth refresh requires an attached Zyra session.", "AGENT_SERVER_AUTH_FAILED");
    }
    const sessions = [...new Set(this.sessions.values())];
    // Utility operations create disposable SDK runtimes from the shared auth file, so the
    // persistent utility bridge owns no credential snapshot. Only connected chat runtimes refresh.
    const refreshed = await Promise.allSettled(
      sessions.map((session) => session.request(client, "auth.refresh", { provider })),
    );
    const failed = refreshed.filter((result) => result.status === "rejected");
    if (failed.length > 0) {
      throw new AgentServerProtocolError(`Authentication refresh failed in ${failed.length} live session${failed.length === 1 ? "" : "s"}.`);
    }
    return { provider, refreshedSessions: sessions.length };
  }

  async openDesktopWorkspace(client, params) {
    if (client.surface !== "tui") {
      throw new AgentServerProtocolError("Graphical workspace commands require an authenticated TUI client.", "AGENT_SERVER_AUTH_FAILED");
    }
    const sourceCanonicalChatId = String(params.sourceCanonicalChatId || "").trim();
    const sourceSession = this.sessions.get(sourceCanonicalChatId);
    if (!sourceSession || !sourceSession.clients.has(client)) {
      throw new AgentServerProtocolError("The TUI is not attached to its source chat.", "AGENT_SERVER_AUTH_FAILED");
    }
    const foregroundTui = sourceSession.foregroundTuiClient;
    if (foregroundTui !== client) {
      throw new AgentServerProtocolError("Only the foreground TUI for this chat can open graphical workspaces.", "AGENT_SERVER_AUTH_FAILED");
    }
    const operation = String(params.operation || "open");
    const workspace = String(params.workspace || "");
    if (!DESKTOP_WORKSPACE_OPERATIONS.has(operation) || !DESKTOP_WORKSPACE_KINDS.has(workspace)) {
      throw new AgentServerProtocolError("Desktop workspace request is invalid.");
    }
    if (params.background === true && workspace !== "browser") {
      throw new AgentServerProtocolError("Only Browser tabs can open in the background.");
    }
    const selector = String(params.canonicalChatId || "").trim();
    if (params.background === true && selector !== sourceCanonicalChatId) {
      throw new AgentServerProtocolError("Background Browser access is limited to the current TUI chat.", "AGENT_SERVER_AUTH_FAILED");
    }
    const requestedActiveTurnId = params.activeTurnId ? assertAgentServerIdentifier(params.activeTurnId, "active turn id") : null;
    const canonicalActiveTurnId = sourceSession.activeRequestContext?.turnId || null;
    if (params.background === true && canonicalActiveTurnId && !requestedActiveTurnId) {
      throw new AgentServerProtocolError("The active canonical turn must be bound to this Browser grant request.", "AGENT_SERVER_AUTH_FAILED");
    }
    if (requestedActiveTurnId && requestedActiveTurnId !== canonicalActiveTurnId) {
      throw new AgentServerProtocolError("The Browser grant request does not match the active canonical turn.", "AGENT_SERVER_AUTH_FAILED");
    }
    const chat = selector ? await this.catalog.find(selector, { allProjects: true }) : null;
    if (!chat || chat.deleted || chat.archived) {
      throw new AgentServerProtocolError("The requested chat is unavailable.", "AGENT_SERVER_SESSION_NOT_FOUND");
    }
    const desktop = [...this.clients.values()].find((candidate) => candidate.authenticated && candidate.canOpenWorkspace && candidate.socket.writable);
    if (!desktop) {
      throw new AgentServerProtocolError("Zyra Desktop is not connected.", "DESKTOP_WORKSPACE_UNAVAILABLE");
    }
    const requestId = `workspace:${randomUUID()}`;
    const request = {
      operation,
      workspace,
      canonicalChatId: chat.canonicalChatId,
      chatTitle: String(chat.title || "Untitled chat").slice(0, 240),
      project: String(chat.project || chat.cwd || "").slice(0, 2_048),
      url: String(params.url || "").slice(0, 8_192),
      path: String(params.path || "").slice(0, 2_048),
      background: params.background === true,
      focus: params.focus === true,
      newWindow: params.newWindow === true,
      activeTurnId: requestedActiveTurnId
    };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.desktopWorkspaceRequests.delete(requestId);
        if (desktop.socket.writable) this.send(desktop, { type: 'desktop.workspace.cancel', requestId });
        reject(Object.assign(new Error("Zyra Desktop did not answer the workspace request."), { code: "AGENT_SERVER_TIMEOUT", retryable: true }));
      }, DESKTOP_WORKSPACE_TIMEOUT_MS);
      timer.unref?.();
      this.desktopWorkspaceRequests.set(requestId, { owner: desktop, requester: client, resolve, reject, timer });
      this.send(desktop, { type: "desktop.workspace.request", requestId, request });
    });
  }

  notifyDesktopWorkspaceTurn(canonicalChatId, turnId) {
    for (const client of this.clients.values()) {
      if (!client.authenticated || !client.canOpenWorkspace || !client.socket.writable) continue;
      this.send(client, { type: 'desktop.workspace.turn', canonicalChatId, turnId });
    }
  }

  notifyDesktopWorkspaceTurnEnded(canonicalChatId, turnId) {
    for (const client of this.clients.values()) {
      if (!client.authenticated || !client.canOpenWorkspace || !client.socket.writable) continue;
      this.send(client, { type: 'desktop.workspace.turn-ended', canonicalChatId, turnId });
    }
  }

  handleDesktopWorkspaceResponse(client, message) {
    const requestId = String(message.requestId || "");
    const pending = this.desktopWorkspaceRequests.get(requestId);
    if (!pending || pending.owner !== client) {
      throw new AgentServerProtocolError("Desktop workspace response came from a client without matching authority.", "AGENT_SERVER_AUTH_FAILED");
    }
    this.desktopWorkspaceRequests.delete(requestId);
    clearTimeout(pending.timer);
    if (message.ok === true) pending.resolve(message.result || {});
    else pending.reject(Object.assign(new Error(message.error?.message || "Desktop workspace request failed."), message.error || {}));
  }

  async withCanonicalMessageLock(canonicalChatId, operation) {
    const previous = this.canonicalMessageQueues.get(canonicalChatId) || Promise.resolve();
    const current = previous.catch(() => undefined).then(operation);
    this.canonicalMessageQueues.set(canonicalChatId, current);
    try {
      return await current;
    } finally {
      if (this.canonicalMessageQueues.get(canonicalChatId) === current) this.canonicalMessageQueues.delete(canonicalChatId);
    }
  }

  scheduleSettlementDeadline(deadline) {
    if (!this.server || this.settlementStopping || !Number.isFinite(deadline) || deadline <= Date.now()) return;
    if (this.settlementDeadline !== null && this.settlementDeadline <= deadline) return;
    clearTimeout(this.settlementTimer);
    this.settlementDeadline = deadline;
    this.settlementTimer = setTimeout(() => {
      this.settlementTimer = null;
      this.settlementDeadline = null;
      if (!this.server) return;
      if (Date.now() < deadline) { this.scheduleSettlementDeadline(deadline); return; }
      this.broadcastCatalogChanged({ settlementDue: true });
    }, Math.min(2_147_483_647, Math.max(1, deadline - Date.now())));
    this.settlementTimer.unref?.();
  }

  savedComposerConfiguration(chat) {
    return readSavedComposerConfiguration(chat.sessionPath, this.catalog.index?.record?.chats?.[chat.canonicalChatId]);
  }

  projectCatalogChat(chat) {
    if (!chat.archived) this.scheduleSettlementDeadline(this.catalog.nextSettlementDeadline?.(chat));
    const connected = this.sessions.get(chat.canonicalChatId)?.connectedResult;
    if (!connected && chat.model == null) this.catalog.index?.queueModelPresentations?.([chat.canonicalChatId]);
    const presence = this.sessionPresence(chat.canonicalChatId);
    if ((chat.agentThread || chat.agentRunId) && !presence.permissionLimit) presence.permissionLimit = 'worker';
    const live = connected?.config ?? connected;
    const model = normalizeChatModel(live?.model || connected?.model) || normalizeChatModel(chat.model);
    return { ...chat, settled: ['running', 'background'].includes(presence.state) || presence.attention ? false : chat.settled,
      model, presence,
      ...(live ? { config: { model, thinking: live.thinking, runtimeMode: live.runtimeMode, codexServiceTier: live.codexServiceTier } } : {}) };
  }
  sessionPresence(sessionKeyValue) {
    const sessionKey = String(sessionKeyValue || "").trim();
    const session = this.sessions.get(sessionKey);
    if (!session) return {
      state: "detached",
      activeTurnId: null,
      clients: [],
      viewers: this.chatAttention.viewers(sessionKey),
      backgroundWorkActive: false,
      attention: null,
      latestTurn: null
    };
    const activeTurnId = session.activeRequestContext?.turnId || null;
    const turnRunning = Boolean(activeTurnId && session.latestTurn?.id === activeTurnId && session.latestTurn.state === "running");
    const permissionLimit = session.parentOwner
      ? (session.connectedResult?.agentPermissionMode === 'read-only' ? 'worker-read' : 'worker')
      : chatPermissionLimit(null, session.connectedResult);
    return {
      ...(permissionLimit ? { permissionLimit } : {}),
      state: turnRunning ? "running" : session.hasBackgroundAgentWork() ? "background" : "ready",
      activeTurnId: turnRunning ? activeTurnId : null,
      clients: [...session.clients, ...session.observers].map((client) => ({ clientId: client.clientId, surface: client.surface, ...(client.displayName ? { displayName: client.displayName } : {}) })),
      viewers: this.chatAttention.viewers(sessionKey),
      backgroundWorkActive: session.hasBackgroundWork(),
      attention: [...session.pendingUserInputRequestIds].some(id => session.pendingUserInputModes.get(id) !== 'async') ? "user-input" : session.pendingApprovalRequestIds.size > 0 ? "approval" : null,
      pendingQuestionCount: [...session.pendingUserInputRequestIds].filter(id => session.pendingUserInputModes.get(id) === 'async').length,
      latestTurn: session.latestTurn ? { ...session.latestTurn } : null,
      notification: session.notification?.turnId === session.latestTurn?.id ? session.notification : null,
      modelRequestProgress: turnRunning ? session.modelRequestProgress || null : null,
      latestSequence: session.sequence
    };
  }

  getUtilityWorker() {
    if (this.utilityWorker?.isAlive()) return this.utilityWorker;
    this.utilityWorker = this.createWorker({ root: this.root, cwd: this.root });
    this.utilityWorker.on("stderr", (text) => this.emit("worker-stderr", { sessionKey: "utility", text }));
    this.utilityWorker.on("worker-error", (error) => this.emit("worker-error", { sessionKey: "utility", error }));
    this.utilityWorker.on("exit", () => { if (this.utilityWorker === worker) this.utilityWorker = null; });
    const worker = this.utilityWorker;
    worker.on('harness-transport-request', message => {
      // Only this server-owned utility worker can request the descriptor. It
      // travels over its private pipe and never enters catalog/control events.
      void this.harnessTransport.get().then(transport => {
        if (worker.isAlive()) worker.sendControlResponse({ type: 'harness.transport.response', id: message.id, transport });
      }, () => {
        if (worker.isAlive()) worker.sendControlResponse({ type: 'harness.transport.response', id: message.id, error: 'Shared harness transport is unavailable.' });
      });
    });
    return this.utilityWorker;
  }

  async attachSession(client, params) {
    this.assertWorkAdmission();
    const project = this.catalog.registerProject(params.project || params.cwd);
    // A retry of an acknowledged-or-lost creation resolves its durable alias,
    // including after this canonical server has restarted.
    const creationAlias = client.surface === 'mobile' && !params.session && params.localThreadId
      && this.catalog.resolveAlias(params.localThreadId) !== params.localThreadId ? params.localThreadId : null;
    const requestedCandidate = params.session || creationAlias
      ? await this.catalog.find(params.session || creationAlias, { project, includeDeleted: true })
      : null;
    if (requestedCandidate?.deleted) {
      throw new AgentServerProtocolError("Canonical chat was deleted and cannot be reattached.", "AGENT_SERVER_SESSION_NOT_FOUND");
    }
    if (requestedCandidate?.forkPending) throw new AgentServerProtocolError('The fork history is saved, but its owning Desktop has not confirmed its scope. Inspect the original operation receipt.', 'CHAT_FORK_SCOPE_PENDING');
    const requested = requestedCandidate;
    this.assertWorkAdmission();
    if ((requested?.agentThread || requested?.agentCreatedBy) && !isIndependentChat(requested)) {
      let linked = this.findAgentOwner(requested.canonicalChatId);
      if (!linked && requested.agentConversationKind === 'thread' && requested.agentCreatedBy) {
        // Explicit independent conversations retain their durable creator ID.
        // Reconnect that parent from the catalog before creating the child view,
        // so opening the sidebar row works after an agent-server restart.
        const ownerChat = await this.catalog.find(requested.agentCreatedBy, { project, allProjects: true });
        if (ownerChat && !ownerChat.deleted) {
          const restored = await this.attachSession(client, { ...params, session: ownerChat.canonicalChatId, localThreadId: undefined });
          const owner = this.sessions.get(restored.canonicalChatId);
          if (owner) owner.detach(client);
          linked = this.findAgentOwner(requested.canonicalChatId);
        }
      }
      if (!linked) throw new AgentServerProtocolError('Open the owning chat to restore this agent thread.', 'AGENT_SERVER_SESSION_NOT_FOUND');
      const view = this.ensureAgentView(linked.owner, linked.agent);
      const connected = await view.connect({ ...params, noSession: true, memoryEnabled: false });
      view.connectedResult = { ...connected, project: linked.owner.connectedResult.project, cwd: linked.agent.cwd || linked.owner.connectedResult.cwd };
      view.attach(client);
      this.catalog.recordAttachment({ canonicalChatId: view.sessionKey, project, localThreadId: params.localThreadId, aliases: [params.session], surface: client.surface });
      return this.attachmentSnapshot(view, params.lastSequence, params.recoverTurnId);
    }
    const requestedCanonicalId = requested?.canonicalChatId || this.catalog.resolveAlias(params.session || params.localThreadId || "");
    const sessionProject = params.project || requested?.project || project;
    const sessionCwd = params.cwd || requested?.cwd || requested?.project || project;
    const provisionalKey = requestedCanonicalId || `pending:${assertAgentServerIdentifier(params.localThreadId || randomUUID(), "local thread id")}`;
    let session = this.sessions.get(provisionalKey);
    const connectionPayload = { ...params, cwd: sessionCwd };
    this.pluginAuthority.assertAllowed(provisionalKey, params.pluginSkillSources || []);
    if (session?.revocationPromise) await session.revocationPromise;
    if (session?.disposed) session = null;
    // A second surface can watch the existing canonical worker without
    // changing its roots, loading plugins, or gaining request authority.
    const stream = params.observeExisting === true && (client.canControl || client.surface === 'tui');
    let watching = [];
    if (session?.requiresAuthorityReconnect(connectionPayload)) {
      if (stream && requested && session.connectedResult && !session.clients.has(client)
          && (session.clients.size || session.activeRequests > 0 || session.hasBackgroundWork())) {
        this.pluginAuthority.assertAllowed(session.sessionKey, session.pluginSkillSources);
        session.observe(client);
        return { ...this.attachmentSnapshot(session, params.lastSequence, params.recoverTurnId), observing: true };
      }
      if (session.activeRequests > 0 || session.hasBackgroundWork()) {
        throw new AgentServerProtocolError(
          "Chat filesystem scope changed while canonical work is still active.",
          "AGENT_SERVER_SESSION_BUSY"
        );
      }
      // On a later, authorized idle scope switch, keep the old readers
      // streaming. Each writer must still reattach under its own scope.
      watching = [...session.observers, ...session.streamClients].filter(peer => peer !== client);
      session.dispose("Chat filesystem scope changed; reconnecting with the saved scope.");
      this.removeSession(session);
      session = null;
    }
    this.assertWorkAdmission();
    if (!session) {
      session = new ServerOwnedSession({
        server: this,
        sessionKey: provisionalKey,
        root: this.root,
        cwd: sessionCwd,
        createWorker: input => this.sessionWorkerPool?.acquire(input) || this.createWorker(input),
        idleTimeoutMs: this.idleTimeoutMs,
        journalDirectory: this.paths.journalDirectory
      });
      this.sessions.set(provisionalKey, session);
    }
    try {
      const connected = await session.connect({
        ...(client.surface === 'mobile' && this.paths.channel === 'desktop' && !params.session && !requested
          ? { runtimeMode: 'auto-review', ...newChatDefaults(this.paths.stateDirectory) } : {}),
        ...params,
        ...(client.surface === 'mobile' && !params.session ? { persistNewSession: true } : {}),
        cwd: sessionCwd,
        project: sessionProject,
        threadId: requested?.sessionPath || params.session,
        providerThreadId: requested?.sessionPath || params.session
      });
      this.assertWorkAdmission();
      // Avoid loading another complete execution graph while this chat attaches.
      this.sessionWorkerPool?.prepare();
      const canonicalChatId = String(connected.threadId || connected.providerThreadId || requestedCanonicalId || provisionalKey);
      this.pluginAuthority.bindCanonicalKey(provisionalKey, canonicalChatId);
      this.pluginAuthority.assertAllowed(canonicalChatId, params.pluginSkillSources || []);
      if (session.disposed || session.revocationPromise) throw new AgentServerProtocolError('Chat Plugin authority was revoked during connect.', 'AGENT_SERVER_PLUGIN_AUTHORITY_REVOKED');
      session.connectedResult = {
        ...connected,
        sessionName: (requested?.titleSource && requested.title) || connected.sessionName || requested?.title || undefined,
        ...(requested ? { archived: requested.archived } : {}),
        project: sessionProject,
        cwd: sessionCwd
      };
      session.setCanonicalKey(canonicalChatId);
      this.sessions.set(canonicalChatId, session);
      for (const [key, candidate] of this.sessions) {
        if (candidate === session && key !== canonicalChatId) this.sessions.delete(key);
      }
      this.catalog.recordAttachment({
        canonicalChatId,
        project: sessionProject,
        localThreadId: params.localThreadId,
        aliases: [params.session],
        surface: client.surface
      });
      this.broadcastCatalogChanged({ canonicalChatId, project: sessionProject });
    } catch (error) {
      this.sessionWorkerPool?.prepare();
      if (session.revocationPromise) await session.revocationPromise.catch(() => undefined);
      else {
        session.dispose("Session connection failed.");
        this.removeSession(session);
      }
      throw error;
    }
    for (const peer of watching) {
      if (!peer.socket.writable || session.clients.has(peer) || session.sessionKey !== provisionalKey) continue;
      // Joined phones follow the host's worker, with the same authorization as session.join.
      if (peer.surface === "mobile") session.attach(peer, true);
      else session.observe(peer);
    }
    session.attach(client, client.surface === "mobile" || stream || params.followStream === true);
    this.threads.registerAgentThreads(session);
    void this.threads.pump().catch(error => this.emit('worker-error', { sessionKey: session.sessionKey, error }));
    return this.attachmentSnapshot(session, params.lastSequence, params.recoverTurnId);
  }

  findAgentOwner(canonicalId) {
    for (const owner of new Set(this.sessions.values())) {
      if (owner.parentOwner || owner.disposed) continue;
      const agent = Object.values(owner.latestFleetSnapshot?.agents || {}).find(agent => agent.providerSessionId === canonicalId);
      if (agent) return { owner, agent };
    }
    return null;
  }

  ensureAgentView(owner, agent) {
    const existing = this.sessions.get(agent.providerSessionId);
    if (existing && !existing.disposed) {
      if (existing.parentOwner !== owner) throw new Error('The agent conversation already has another owner.');
      return existing;
    }
    const view = new ServerOwnedSession({ server: this, sessionKey: agent.providerSessionId, root: this.root, cwd: agent.cwd,
      createWorker: () => new ChildThreadWorker(owner, agent.agentRunId, agent.providerSessionId), idleTimeoutMs: this.idleTimeoutMs, journalDirectory: this.paths.journalDirectory });
    view.parentOwner = owner;
    view.memoryEligible = false;
    view.memoryEligibilityBase = false;
    this.sessions.set(agent.providerSessionId, view);
    return view;
  }

  attachmentSnapshot(session, afterSequence, recoverTurnId) {
    const receipt = recoverTurnId ? session.receipts?.status(assertAgentServerIdentifier(recoverTurnId, 'turn id')) : null;
    const lastSequence = Math.max(0, Number(afterSequence) || 0);
    return {
      sessionKey: session.sessionKey,
      canonicalChatId: session.sessionKey,
      connected: session.connectedResult,
      replay: session.replay(lastSequence),
      ...(recoverTurnId ? { turnReceipt: receipt ?? { id: recoverTurnId, state: 'unknown' } } : {}),
      pendingAttention: [...session.pendingAttentionEvents.values()],
      pendingOperations: [...session.pendingOperationEvents.values()].sort((a, b) => a.sequence - b.sequence),
      liveMessage: session.liveMessage,
      pendingTools: [...session.pendingToolEvents.values()],
      queue: session.queueState,
      capabilities: { canonicalTurnCompletion: true, canonicalSnapshots: true, queueReceipts: true, modelCatalog: true, bashAbort: true, serviceTier: true,
        configurationFields: ['model', 'thinking', 'profile', 'runtimeMode', 'webSearch', 'webFetch', 'codexServiceTier'] },
      latestSequence: session.sequence,
      activeRequestContext: session.latestTurn?.state === "running" ? session.activeRequestContext : null,
      presence: this.sessionPresence(session.sessionKey),
      instance: this.instanceIdentity()
    };
  }

  requireSession(sessionKeyValue) {
    const sessionKey = String(sessionKeyValue || "").trim();
    const session = this.sessions.get(sessionKey);
    if (!session) throw new AgentServerProtocolError("Agent-server session was not found.", "AGENT_SERVER_SESSION_NOT_FOUND");
    return session;
  }

  routeControlRequest(session, message) {
    if ((session.disposed || session.revocationPromise) && message.type !== 'control.cancel' && message.operation?.operation !== 'revoke_current_principal') {
      session.worker.sendControlResponse({ type: 'control.response', requestId: message.requestId, ok: false,
        error: { code: 'CONTROL_CANCELLED', message: 'Chat Plugin authority was revoked.', retryable: false } });
      return;
    }
    if (message.type === "control.cancel") {
      const owner = session.controlOwners.get(message.requestId);
      if (owner) this.send(owner, { ...message, sessionKey: session.sessionKey, requestContext: session.activeRequestContext });
      return;
    }
    const client = [...session.clients].find((candidate) => candidate.authenticated && candidate.canControl && candidate.socket.writable)
      || [...this.clients.values()].find((candidate) => candidate.authenticated && candidate.canControl && candidate.socket.writable);
    if (!client) {
      session.worker.sendControlResponse({
        type: "control.response",
        requestId: message.requestId,
        ok: false,
        error: { code: "CONTROL_DRIVER_UNAVAILABLE", message: "No attached desktop client owns control authority for this chat.", retryable: true }
      });
      return;
    }
    session.controlOwners.set(message.requestId, client);
    this.send(client, { ...message, sessionKey: session.sessionKey, requestContext: session.activeRequestContext });
  }

  handleControlResponse(client, message) {
    if (this.externalTools.handleResponse(client, message)) return;
    const session = this.requireSession(message.sessionKey);
    const owner = session.controlOwners.get(message.requestId);
    if (owner !== client) throw new AgentServerProtocolError("Control response came from a client without matching authority.", "AGENT_SERVER_AUTH_FAILED");
    session.controlOwners.delete(message.requestId);
    session.worker.sendControlResponse({
      type: "control.response",
      requestId: message.requestId,
      ok: message.ok === true,
      ...(message.ok === true ? { result: message.result || {} } : { error: message.error || { code: "CONTROL_ERROR", message: "Control request failed.", retryable: false } })
    });
  }

  dropClient(client) {
    this.chatAttention.drop(client);
    this.externalTools.dropClient(client);
    if (!this.retiring && this.updateMaintenance?.owner === client.connectionId && !this.updateMaintenance.preparing) releaseAgentUpdate(this);
    clearTimeout(client.handshakeTimer);
    client.cleanupReader?.();
    this.clients.delete(client.connectionId);
    for (const [requestId, pending] of this.desktopWorkspaceRequests) {
      if (pending.owner !== client && pending.requester !== client) continue;
      this.desktopWorkspaceRequests.delete(requestId);
      clearTimeout(pending.timer);
      if (pending.requester === client && pending.owner?.socket?.writable) this.send(pending.owner, { type: 'desktop.workspace.cancel', requestId })
      pending.reject(Object.assign(new Error(pending.owner === client ? "Zyra Desktop disconnected before opening the workspace." : "The requesting TUI disconnected."), { code: "DESKTOP_WORKSPACE_UNAVAILABLE", retryable: true }));
    }
    for (const [requestId, pending] of this.appRequests) {
      if (pending.owner !== client) continue;
      this.appRequests.delete(requestId); clearTimeout(pending.timer);
      pending.reject(new Error('The app owner disconnected before acknowledging the operation. Check its receipt before retrying.'));
    }
    for (const session of new Set(this.sessions.values())) session.detach(client);
  }

  refreshAttachedDisplay(canonicalChatId) {
    const active = this.sessions.get(canonicalChatId);
    const connected = active?.connectedResult;
    const chat = connected && this.catalog.index.get(canonicalChatId);
    if (!chat) return;
    const saved = this.catalog.projectChatMetadata(chat);
    if (saved.deleted || (connected.sessionName === saved.title && Boolean(connected.archived) === saved.archived)) return;
    active.connectedResult = { ...connected, sessionName: saved.title, archived: saved.archived };
    active.publish({ type: 'session_metadata', title: saved.title, archived: saved.archived,
      project: connected.project, cwd: connected.cwd, deleted: false });
  }

  broadcastCatalogChanged(change) {
    for (const client of this.clients.values()) {
      if (client.authenticated) this.send(client, { type: "catalog.changed", change, occurredAt: new Date().toISOString() });
    }
  }

  removeSession(session) {
    this.memoryQueue.remove(session);
    for (const [key, candidate] of this.sessions) if (candidate === session) this.sessions.delete(key);
  }

  send(client, message) {
    try {
      return writeAgentServerMessage(client.socket, message);
    } catch (error) {
      this.emit("protocol-send-error", { connectionId: client.connectionId, messageType: message?.type, error });
      try {
        if (message?.type === "response" && message.id) {
          return writeAgentServerMessage(client.socket, {
            type: "response",
            id: message.id,
            ok: false,
            error: { code: "AGENT_SERVER_RESPONSE_TOO_LARGE", message: "Agent-server response exceeded the transport limit.", retryable: true }
          });
        }
        if (message?.type === "session.event") {
          return writeAgentServerMessage(client.socket, {
            type: "session.event",
            sessionKey: message.sessionKey,
            sequence: message.sequence,
            occurredAt: message.occurredAt,
            requestContext: message.requestContext,
            event: { type: "zyra_server_event_omitted", reason: "transport-limit" }
          });
        }
      } catch {}
      return false;
    }
  }

  sendError(client, id, error) {
    const message = error instanceof Error ? error.message : String(error || "Agent-server request failed.");
    this.send(client, {
      type: "response",
      ...(id ? { id: String(id) } : {}),
      ok: false,
      error: {
        code: error?.code || "AGENT_SERVER_ERROR",
        message,
        retryable: Boolean(error?.retryable)
      }
    });
  }

  writeDescriptor() {
    mkdirSync(this.paths.stateDirectory, { recursive: true });
    const temporary = `${this.paths.descriptorFile}.tmp`;
    writeFileSync(temporary, JSON.stringify(this.descriptor(), null, 2), { encoding: "utf8", mode: 0o600 });
    renameSync(temporary, this.paths.descriptorFile);
  }
}

function canonicalConnectionAuthorityKey(payload) {
  const normalizePath = (value) => {
    const normalized = String(value || "").trim();
    return process.platform === "win32" ? normalized.toLowerCase() : normalized;
  };
  const scope = payload?.filesystemScope && typeof payload.filesystemScope === "object"
    ? payload.filesystemScope
    : null;
  const roots = Array.isArray(scope?.roots)
    ? scope.roots.map((root) => ({
        id: String(root?.id || ""),
        kind: root?.kind === "project-home" ? "project-home" : "associated-folder",
        path: normalizePath(root?.path),
        access: root?.access === "read-only" ? "read-only" : "read-write"
      }))
    : [];
  const pluginSkillSources = Array.isArray(payload?.pluginSkillSources)
    ? payload.pluginSkillSources.slice(0, 24).map((source) => ({
        pluginId: String(source?.pluginId || ""),
        releaseId: String(source?.releaseId || ""),
        contentDigest: String(source?.contentDigest || ""),
        dir: normalizePath(source?.dir),
        scope: source?.scope === "project" ? "project" : "personal"
      }))
    : [];
  return JSON.stringify({
    cwd: normalizePath(payload?.cwd),
    projectId: String(scope?.projectId || ""),
    revision: Number(scope?.revision) || 0,
    workingRoot: normalizePath(scope?.workingRoot),
    roots,
    pluginSkillSources
  });
}

class ServerOwnedSession {
  get events() { return this.eventWindow.entries; }
  constructor(options) {
    this.server = options.server;
    this.sessionKey = options.sessionKey;
    this.worker = options.createWorker({ root: options.root, cwd: options.cwd });
    this.idleTimeoutMs = options.idleTimeoutMs;
    this.clients = new Set();
    this.observers = new Set();
    this.streamClients = new Set();
    this.foregroundTuiClient = null;
    this.controlOwners = new Map();
    this.eventWindow = new ReplayWindow();
    this.sequence = 0;
    this.journalDirectory = options.journalDirectory;
    this.journal = null;
    this.activeRequests = 0;
    this.foregroundPromptRequests = 0;
    this.activeRequestContext = null;
    this.latestTurn = null;
    this.pendingAttentionEvents = new Map();
    this.liveMessage = null;
    this.pendingToolEvents = new Map();
    this.queueState = { steering: [], followUp: [] };
    this.pendingOperationEvents = new Map();
    this.pendingApprovalRequestIds = new Set();
    this.approvalResponses = new ApprovalResponses(this.pendingApprovalRequestIds);
    this.pendingUserInputRequestIds = new Set();
    this.userInputContinuationWaiters = new Set();
    this.userInputContinuationEpoch = 0;
    this.userInputRequestEpochs = new Map();
    this.pendingUserInputModes = new Map();
    this.userInputResponses = new UserInputResponses(this.pendingUserInputRequestIds,
      (prompt, context, mode) => this.continueUserInput(prompt, context, this.userInputContinuationEpoch, mode), {
        onClaim: state => this.publish({ type: 'user_input_response_claimed', ...state }),
        onSettled: state => this.publish({ type: 'user_input_response_completed', ...state }),
      });
    this.userInputResponseStates = this.userInputResponses.states;
    this.backgroundFleetActive = false;
    this.backgroundFleetExecuting = false;
    this.managedJobIds = new Set();
    this.connectPromise = null;
    this.connectedResult = null;
    this.memoryEligibilityBase = false;
    this.memoryEligible = false;
    this.connectionAuthorityKey = null;
    this.pluginSkillSources = [];
    this.revocationPromise = null;
    this.latestFleetSnapshot = null;
    this.idleTimer = null;
    this.disposed = false;
    if (!this.sessionKey.startsWith("pending:")) this.openJournal(this.sessionKey);
    this.worker.on("event", (event) => this.publish(event));
    this.worker.on("control", (message) => this.server.routeControlRequest(this, message));
    this.worker.on('thread-request', message => {
      void (message.input?.action === 'app'
        ? requestAgentAppOperation(this.server, this, message)
        : this.server.threads.request(this, message)).then(
        result => this.worker.sendControlResponse({ type: 'threads.response', requestId: message.requestId, ok: true, result }),
        error => this.worker.sendControlResponse({ type: 'threads.response', requestId: message.requestId, ok: false, error: String(error?.message || error) }),
      );
    });
    this.worker.on("stderr", (text) => this.server.emit("worker-stderr", { sessionKey: this.sessionKey, text }));
    this.worker.on("worker-error", (error) => this.server.emit("worker-error", { sessionKey: this.sessionKey, error }));
    this.worker.on("exit", ({ error, code, diagnostic }) => {
      if (this.worker.shutdownReason && code === 0) {
        const owned = [this, ...new Set(this.server.sessions.values())].filter((value, index, all) => all.indexOf(value) === index && (value === this || value.parentOwner === this));
        for (const session of owned) if (session.latestTurn?.state === 'running') session.publish({ type: 'zyra_server_turn_completed', turnId: session.latestTurn.id, outcome: 'interrupted', interruption: { kind: 'stopped', source: 'user' } });
        for (const session of owned) { session.dispose('Stopped for agent update.'); this.server.removeSession(session); }
      } else {
        const id = this.activeRequestContext?.turnId;
        if (id && !this.isTurnTerminal(id)) this.publish({ type: 'zyra_server_turn_completed', turnId: id,
          outcome: 'interrupted', errorMessage: 'Agent worker exited. Inspect unfinished actions before continuing.' });
        this.publish({ type: "server.worker.exited", error: error.message, ...(diagnostic ? { diagnostic } : {}) });
        this.server.removeSession(this);
      }
    });
  }

  requiresAuthorityReconnect(payload) {
    if ((!this.connectedResult && !this.connectPromise) || !this.connectionAuthorityKey) return false;
    return this.connectionAuthorityKey !== canonicalConnectionAuthorityKey(payload);
  }

  connect(payload) {
    this.server.assertWorkAdmission();
    if (this.connectedResult) {
      this.memoryEligibilityBase = !payload.noSession && payload.surface !== "memory-worker" && process.env.ZYRA_MEMORY_BACKGROUND !== "0";
      this.applyChatMemory(payload.memoryEnabled !== false, payload);
      if (typeof payload.memoryUse === 'boolean' || typeof payload.memoryContribute === 'boolean') {
        return this.worker.request('memory.global.configure', { enabled: payload.memoryEnabled !== false,
          memoryUse: payload.memoryUse, memoryContribute: payload.memoryContribute }).then(() => this.connectedResult);
      }
      return Promise.resolve(this.connectedResult);
    }
    if (!this.connectPromise) {
      this.connectionAuthorityKey = canonicalConnectionAuthorityKey(payload);
      this.noSession = Boolean(payload.noSession);
      // A side chat may inherit project policy, never session IDs, prompts,
      // temporary user grants, request-specific authority or transport secrets.
      this.chatEnvironment = structuredClone({
        filesystemScope: payload.filesystemScope, pluginSkillSources: payload.pluginSkillSources,
        tools: payload.tools, excludeTools: payload.excludeTools, reasoningSummary: payload.reasoningSummary,
        contextCompactionThresholdTokens: payload.contextCompactionThresholdTokens,
        modelCompactionOverrides: payload.modelCompactionOverrides,
      });
      this.pluginSkillSources = structuredClone(payload.pluginSkillSources || []);
      const usesHarness = String(payload.model || '').startsWith('opencode-harness/');
      const transport = usesHarness
        ? this.server.harnessTransport.get().then(descriptor => {
          // Optional discovery never blocks attachment from the saved catalog.
          void this.server.harnessTransport.prepareProject(payload.project || payload.cwd).catch(() => {});
          return descriptor;
        }) : Promise.resolve(null);
      const { harnessTransport: _callerTransport, ...connectionPayload } = payload;
      // Session setup needs the saved catalog, not a running inference service.
      // Bind the real private transport before the attachment becomes usable.
      const connection = this.worker.request('connect', {
        ...connectionPayload, ...(usesHarness ? { harnessTransport: { deferred: true } } : {}), memoryQueueOwner: 'server'
      }, { timeoutMs: BRIDGE_CONNECT_TIMEOUT_MS });
      this.connectPromise = Promise.all([transport, connection]).then(async ([harnessTransport, result]) => {
        this.server.assertWorkAdmission();
        if (this.disposed || this.revocationPromise) throw new AgentServerProtocolError('Chat authority was revoked during connect.', 'AGENT_SERVER_PLUGIN_AUTHORITY_REVOKED');
        if (harnessTransport) await this.worker.request('harness.transport', harnessTransport);
        this.harnessTransportDescriptor = harnessTransport;
        return result;
      })
        .then((result) => {
          const connected = projectConnectedResult(result);
          const fleet = selectCurrentFleetSnapshot(connected?.fleet, this.latestFleetSnapshot);
          this.latestFleetSnapshot = fleet;
          this.connectedResult = fleet ? { ...connected, fleet } : connected;
          this.memoryEligibilityBase = !payload.noSession && payload.surface !== "memory-worker" && process.env.ZYRA_MEMORY_BACKGROUND !== "0";
          this.applyChatMemory(payload.memoryEnabled !== false, payload);
          return this.connectedResult;
        })
        .catch((error) => {
          this.connectPromise = null;
          this.connectionAuthorityKey = null;
          throw error;
        });
    }
    return this.connectPromise;
  }

  setCanonicalKey(value) {
    const canonicalChatId = String(value || this.sessionKey);
    if (canonicalChatId === this.sessionKey && this.journal) return;
    this.sessionKey = canonicalChatId;
    this.openJournal(canonicalChatId);
  }

  openJournal(canonicalChatId) {
    const pendingEvents = this.events;
    const journal = new AgentEventJournal(this.journalDirectory, canonicalChatId);
    this.journal = journal;
    this.receipts = new TurnReceipts(journal);
    this.eventWindow.reset(journal.replay(0));
    this.sequence = journal.latestSequence();
    for (const pending of pendingEvents) {
      const entry = { ...pending, sequence: ++this.sequence };
      this.eventWindow.append(entry);
      this.journal.append(entry);
    }
    this.rebuildLatestTurnSummary();
    // No live owner exists when a fresh session opens its durable journal.
    for (const record of this.receipts.records.values()) {
      if (record.completedAt || record.owner === this.receipts.owner) continue;
      if (this.isTurnTerminal(record.id) && this.events.some(entry =>
        entry.event?.type === 'zyra_server_turn_completed' && (entry.requestContext?.turnId || entry.event.turnId) === record.id)) {
        this.receipts.record(record.id, { state: this.latestTurn.state, completedAt: Date.parse(this.latestTurn.completedAt) });
      } else if (!this.latestTurn || this.latestTurn.id === record.id || record.sequence > this.sequence) {
        // A lone agent_end in replay can precede compaction and queued steering.
        if (this.latestTurn?.id === record.id) this.latestTurn = { ...this.latestTurn, state: 'running', completedAt: null };
        this.publish({ type: 'zyra_server_turn_completed', turnId: record.id, outcome: 'interrupted',
          ...(record.stopRequested ? { interruption: { kind: 'stopped', source: 'user' } } : {}),
          errorMessage: record.stopRequested ? 'Stopped by user.' : 'The previous worker ended. Verify unfinished actions before continuing.' });
      } else {
        this.receipts.record(record.id, { state: 'interrupted', completedAt: Date.now() });
      }
    }
    const liveQuestionIds = new Set(this.pendingUserInputRequestIds);
    for (const id of this.pendingUserInputRequestIds) this.pendingAttentionEvents.delete(id);
    this.pendingUserInputRequestIds.clear();
    this.pendingUserInputModes.clear();
    this.userInputRequestEpochs.clear();
    for (const entry of this.events) {
      this.updateUserInputReadModel(entry.event);
      if (['user_input_response_claimed', 'user_input_response_completed'].includes(entry.event?.type)) this.userInputResponses.restore(entry.event);
      const fleet = entry?.event?.fleet || entry?.event?.fleetSnapshot;
      this.latestFleetSnapshot = selectCurrentFleetSnapshot(this.latestFleetSnapshot, fleet);
    }
    // An ordinary async answer can resume after restart. A permission answer belongs to one live tool call.
    for (const id of this.pendingUserInputRequestIds) {
      if (id.startsWith('permission:') && !liveQuestionIds.has(id)) {
        this.publish({ type: 'user_input_resolved', requestId: id, answers: {}, cancelled: true, reason: 'The requesting tool is no longer running.' });
      }
    }
    if (this.latestFleetSnapshot) {
      this.updateBackgroundWork({ fleet: this.latestFleetSnapshot });
      if (this.connectedResult) this.connectedResult = { ...this.connectedResult, fleet: this.latestFleetSnapshot };
    }
  }

  observe(client) {
    clearTimeout(this.idleTimer);
    this.idleTimer = null;
    this.observers.add(client);
    this.server.broadcastCatalogChanged({ canonicalChatId: this.sessionKey, presence: true });
  }

  attach(client, stream = false) {
    this.observers.delete(client);
    if (stream) this.streamClients.add(client);
    clearTimeout(this.idleTimer);
    this.idleTimer = null;
    this.clients.add(client);
    if (this.parentOwner) {
      clearTimeout(this.parentOwner.idleTimer);
      this.parentOwner.idleTimer = null;
    }
    if (client.surface === 'tui' && (!this.foregroundTuiClient || !this.clients.has(this.foregroundTuiClient))) this.foregroundTuiClient = client;
    client.attachedSessionIds.add(this.sessionKey);
    this.server.broadcastCatalogChanged({ canonicalChatId: this.sessionKey, presence: true });
  }

  detach(client) {
    if (this.server.draftOwner?.client === client && this.server.draftOwner.session === this) this.cancelDraftConnection();
    this.streamClients.delete(client);
    this.observers.delete(client);
    this.clients.delete(client);
    if (this.foregroundTuiClient === client) this.foregroundTuiClient = [...this.clients].find((candidate) => candidate.surface === 'tui') || null;
    client.attachedSessionIds.delete(this.sessionKey);
    for (const [requestId, owner] of this.controlOwners) {
      if (owner !== client) continue;
      this.controlOwners.delete(requestId);
      this.worker.sendControlResponse({
        type: "control.response",
        requestId,
        ok: false,
        error: { code: "CONTROL_DRIVER_UNAVAILABLE", message: "Desktop control authority disconnected.", retryable: true }
      });
    }
    this.server.broadcastCatalogChanged({ canonicalChatId: this.sessionKey, presence: true });
    this.scheduleIdleStop();
    this.parentOwner?.scheduleIdleStop();
  }

  async appendCanonicalMessage(input) {
    if (this.activeRequestContext) {
      throw new AgentServerProtocolError("Canonical Voice cannot append while the strong foreground turn is active.", "AGENT_SERVER_SESSION_BUSY");
    }
    const result = await this.worker.request("canonical_message.append", input);
    return result.receipt || null;
  }

  async findCanonicalMessageReceipt(operationId) {
    const result = await this.worker.request("canonical_message.find", { operationId });
    return result.receipt || null;
  }

  cancelDraftConnection() {
    if (this.server.draftOwner?.session !== this) return;
    this.server.draftOwner = undefined;
    void this.worker.request('model.preconnect', { cancel: true }).catch(() => {});
  }

  async request(client, typeValue, payload, requestContextValue) {
    this.server.assertWorkAdmission();
    if (this.worker.shutdownReason) throw new AgentServerProtocolError('This chat is still closing after an update request.', 'AGENT_SERVER_UPDATE_PENDING');
    if (this.disposed || this.revocationPromise) throw new AgentServerProtocolError('Chat Plugin authority was revoked.', 'AGENT_SERVER_PLUGIN_AUTHORITY_REVOKED');
    this.server.pluginAuthority.assertAllowed(this.sessionKey, this.pluginSkillSources);
    const type = String(typeValue || "");
    if (['thread_message.receive', 'agents.receiveThreadMessage'].includes(type) && client.internalThreadMailbox !== true) throw new AgentServerProtocolError('Thread messages require server-assigned sender identity.', 'AGENT_SERVER_AUTH_FAILED');
    const ownsTurn = type === 'prompt' || type === 'thread_message.receive' && !isSupportingAgentMessage(payload?.message) && !this.activeRequestContext && !this.foregroundPromptRequests;
    if (!BRIDGE_REQUEST_PATTERN.test(type)) throw new AgentServerProtocolError(`Bridge request type is not allowed: ${type || "missing"}.`);
    if (type === 'permissions.commands') {
      if (!client.canControl) throw new AgentServerProtocolError('Only the verified desktop can review command approvals.', 'AGENT_SERVER_AUTH_FAILED');
      const { forgetId } = payload || {};
      if (Object.keys(payload || {}).some(key => key !== 'forgetId')
        || (forgetId !== undefined && (typeof forgetId !== 'string' || !/^[a-f\d-]{36}$/i.test(forgetId)))) {
        throw new AgentServerProtocolError('Invalid command approval request.');
      }
      return this.worker.request(type, forgetId ? { forgetId } : {});
    }
    if (type === 'model.preconnect') {
      if (!client.canControl) throw new AgentServerProtocolError('Draft connections require verified Desktop authority.', 'AGENT_SERVER_AUTH_FAILED');
      if (this.parentOwner || this.activeRequestContext || this.foregroundPromptRequests ||
          typeof payload?.model !== 'string' || !/^openai-codex\/[\w.-]{1,128}$/.test(payload.model) ||
          !['default', 'priority', 'ultrafast'].includes(payload.codexServiceTier) ||
          Object.keys(payload).some(key => !['model', 'codexServiceTier'].includes(key))) return { accepted: false };
      const previous = this.server.draftOwner;
      if (previous && previous.session !== this) previous.session.cancelDraftConnection();
      this.server.draftOwner = { session: this, client };
      return this.worker.request(type, { model: payload.model, codexServiceTier: payload.codexServiceTier });
    }
    if (['prompt', 'configure'].includes(type)
      && String(payload?.model || this.connectedResult?.model || '').startsWith('opencode-harness/')) {
      const transport = await this.server.harnessTransport.get();
      this.server.assertWorkAdmission();
      if (this.harnessTransportDescriptor !== transport) {
        await this.worker.request('harness.transport', transport);
        this.harnessTransportDescriptor = transport;
      }
      if (this.disposed || this.revocationPromise) throw new AgentServerProtocolError('Chat Plugin authority was revoked.', 'AGENT_SERVER_PLUGIN_AUTHORITY_REVOKED');
      this.server.pluginAuthority.assertAllowed(this.sessionKey, this.pluginSkillSources);
    }
    let requestContext = normalizeRequestContext(requestContextValue);
    const stoppingTurnId = type === 'abort' ? this.activeRequestContext?.turnId || null : null;
    if (type === 'abort' && payload?.turnId && String(payload.turnId) !== stoppingTurnId) {
      return { aborted: false, reason: 'The requested turn is no longer active.' };
    }
    if (['steer', 'model_ping'].includes(type) && (!payload?.targetTurnId
      || String(payload.targetTurnId) !== this.activeRequestContext?.turnId
      || this.isTurnTerminal(this.activeRequestContext?.turnId))) {
      throw new AgentServerProtocolError(`${type === 'model_ping' ? 'Ping' : 'Steering'} requires the exact active turn.`, 'AGENT_SERVER_SESSION_BUSY');
    }
    if (type === 'model_ping' && this.lastOwnedAgentEnd?.turnId === this.activeRequestContext?.turnId && !this.modelRequestProgress) {
      throw new AgentServerProtocolError('Ping requires the exact active turn and provider request.', 'AGENT_SERVER_SESSION_BUSY');
    }
    const approvalResponsePromise = type === "approval.respond" ? this.approvalResponses.respond(client.clientId, payload, () => this.worker.request(type, payload)) : null;
    const continuationEpoch = this.userInputContinuationEpoch;
    const questionId = String(payload?.requestId || '');
    const questionEpoch = this.userInputRequestEpochs.get(questionId) ?? continuationEpoch;
    // Mode and recovered questions come from the canonical request, never a
    // responding client's attempt to upgrade a blocking request to async.
    const questionMode = this.pendingUserInputModes.get(questionId) || this.userInputResponseStates.get(questionId)?.mode || 'blocking';
    const questionEvent = this.pendingAttentionEvents.get(questionId);
    if (type === 'user_input.respond') {
      if (questionId.startsWith('permission:') && questionEvent?.questions?.length) {
        readPermissionDecision(questionEvent.questions[0], payload.answers, payload.cancelled === true);
      }
      payload = { ...payload,
        ...(questionMode === 'async' || payload?.mode ? { mode: questionMode } : {}),
        ...(questionMode === 'async' ? {
          continue: payload?.continue === true || payload?.deferContinuation !== true,
          ...(questionEvent?.questions ? { questions: questionEvent.questions } : {}),
        } : {}),
      };
      if (payload.continue && questionMode === 'async' && !requestContext?.turnId) {
        requestContext = normalizeRequestContext({ ...requestContext, turnId: `answer-${questionId}` });
      }
    }
    const userInputResponsePromise = type === "user_input.respond"
      ? this.userInputResponses.respond(String(client?.clientId || "unknown"), payload, requestContext,
        async () => {
          const result = await this.worker.request(type, payload);
          return questionMode === 'async' ? { ...result, mode: questionMode } : result;
        },
        (prompt, context, mode) => this.continueUserInput(prompt, context, mode === 'async' ? questionEpoch : continuationEpoch, mode, payload.requestId)) : null;
    if (type === "abort") {
      if (stoppingTurnId && this.receipts?.status(stoppingTurnId)) {
        try { this.receipts.record(stoppingTurnId, { stopRequested: true }); }
        catch (error) { this.server.emit('journal-error', { sessionKey: this.sessionKey, error }); }
      }
      this.publish({ type: 'user_input_continuation_epoch', epoch: this.userInputContinuationEpoch + 1 });
      this.releaseUserInputContinuations(new Error('The queued question continuation was stopped.'));
    }
    if (type === "memory.global.configure") {
      this.applyChatMemory(payload?.enabled === true, payload);
    }
    if (type === "prompt" && typeof payload?.memoryEnabled === "boolean") {
      this.applyChatMemory(payload.memoryEnabled, payload);
    }
    if (ownsTurn && !requestContext?.turnId) {
      throw new AgentServerProtocolError("Prompt requests require a durable turn id.");
    }
    if (type === 'prompt' && this.receipts?.status(requestContext.turnId)) {
      throw new AgentServerProtocolError('This turn was already accepted. Reattach to check its status.', 'AGENT_SERVER_DUPLICATE_TURN');
    }
    // Validate attachments before accepting a visible prompt, using the worker's contract.
    const promptImages = type === "prompt" ? normalizePromptImages(payload?.images) : undefined;
    if (type === "prompt" && (this.activeRequestContext || this.foregroundPromptRequests > 0)) {
      if (!this.isTurnTerminal(this.activeRequestContext?.turnId) && this.lastOwnedAgentEnd?.turnId !== this.activeRequestContext?.turnId) {
        throw new AgentServerProtocolError("This canonical chat already has an active turn.", "AGENT_SERVER_SESSION_BUSY");
      }
      // The answer is complete, but context maintenance still owns the worker.
      // Wait for that request to unwind instead of racing a second session.prompt.
      while (this.activeRequestContext || this.foregroundPromptRequests > 0) {
        await new Promise((resolve, reject) => this.userInputContinuationWaiters.add({ resolve, reject }));
        if (continuationEpoch !== this.userInputContinuationEpoch) throw new Error('The waiting prompt was stopped.');
      }
      if (this.disposed || this.revocationPromise) throw new AgentServerProtocolError('The session ended before the prompt could start.', 'AGENT_SERVER_SESSION_NOT_FOUND');
      this.server.pluginAuthority.assertAllowed(this.sessionKey, this.pluginSkillSources);
    }
    this.server.assertWorkAdmission();
    if (type === 'prompt' && this.receipts && !this.receipts.accept(requestContext.turnId, this.sequence + 1)) {
      throw new AgentServerProtocolError('This turn was already accepted. Reattach to check its status.', 'AGENT_SERVER_DUPLICATE_TURN');
    }
    clearTimeout(this.idleTimer);
    this.idleTimer = null;
    this.activeRequests += 1;
    this.syncMemoryQueue();
    if (ownsTurn) {
      this.foregroundPromptRequests++;
      this.activeRequestContext = requestContext;
      const startedAt = new Date().toISOString();
      this.latestTurn = {
        id: requestContext.turnId,
        state: "running",
        requestedAt: startedAt,
        startedAt,
        completedAt: null,
        assistantMessageId: null
      };
      // SDK preflight may compact before it appends the canonical user message.
      // This receipt is a presentation event; the worker remains the transcript writer.
      if (type === 'prompt') this.publish({ type: "zyra_server_prompt_accepted", timingStartedAt: performance.timeOrigin + performance.now(), message: {
        role: "user", content: [{ type: "text", text: String(payload?.prompt || "") }, ...(promptImages || [])], timestamp: Date.now()
      } });
      this.server.broadcastCatalogChanged({ canonicalChatId: this.sessionKey, presence: true });
      this.server.notifyDesktopWorkspaceTurn(this.sessionKey, requestContext.turnId);
    }
    try {
      if (type === 'prompt') {
        if (typeof payload?.initialManualTitle === 'string' && payload.initialManualTitle.trim()) {
          await this.server.catalog.updateChat(this.sessionKey, { title: payload.initialManualTitle, initializeTitle: true });
        }
        const chat = await this.server.catalog.find(this.sessionKey, { allProjects: true }) || {
          canonicalChatId: this.sessionKey,
          title: this.connectedResult?.sessionName || 'New chat',
          messageCount: this.connectedResult?.messages?.length || 0
        };
        const metadata = this.server.catalog.displayMetadata?.(chat) || this.server.catalog.record.metadata[this.sessionKey] || {};
        if (initialChatTitleState(chat, metadata).eligible && !metadata.titleSource) {
          await this.server.catalog.updateChat(this.sessionKey, { title: chat.title, titleSource: 'initial', initializeTitle: true });
        }
        if (continuationEpoch !== this.userInputContinuationEpoch || this.isTurnTerminal(requestContext.turnId)) {
          throw new Error('Turn stopped before dispatch.');
        }
        payload = { ...payload, acceptedAt: this.receipts?.status(requestContext.turnId)?.acceptedAt ?? Date.now(), chatTitleState: initialChatTitleState(chat, this.server.catalog.displayMetadata?.(chat) || this.server.catalog.record.metadata[this.sessionKey] || {}), workContext: chat.workContext || metadata.workContext || null };
      }
      this.server.assertWorkAdmission();
      const result = await (approvalResponsePromise || userInputResponsePromise || this.worker.request(type, payload));
      if (type === 'steer' && payload?.targetTurnId && this.receipts?.status(payload.targetTurnId)) {
        const id = payload.targetTurnId;
        const record = this.receipts.status(id);
        try { this.receipts.record(id, { steeringVersion: (record.steeringVersion || 0) + 1 }); }
        catch (error) { this.server.emit('journal-error', { sessionKey: this.sessionKey, error }); }
      }
      if (type === 'abort' && result?.aborted !== false && stoppingTurnId
        && this.activeRequestContext?.turnId === stoppingTurnId
        && this.latestTurn?.id === stoppingTurnId && this.latestTurn.state === 'running') {
        // An acknowledged Stop is itself a completion boundary. Providers may
        // omit or deliver agent_end later; neither can keep this turn running.
        this.publish({ type: 'zyra_server_turn_completed', turnId: stoppingTurnId, outcome: 'interrupted', interruption: { kind: 'stopped', source: 'user' } });
      }
      if (ownsTurn && !this.isTurnTerminal(requestContext.turnId)) {
        const ended = this.lastOwnedAgentEnd;
        this.publish({ type: "zyra_server_turn_completed", ...(ended?.turnId === requestContext.turnId ? ended.result : { outcome: 'completed' }) });
      }
      return result;
    } catch (error) {
      if (ownsTurn && !this.isTurnTerminal(requestContext.turnId)) {
        const errorMessage = error instanceof Error ? error.message : String(error || "Zyra prompt failed.");
        const interrupted = isNetworkRecoveryError(error)
          || /\b(?:abort(?:ed)?|cancel(?:led|ed)?|interrupt(?:ed)?|stopp?ed)\b/i.test(errorMessage);
        this.publish({
          type: "zyra_server_turn_completed",
          outcome: interrupted ? "interrupted" : "failed",
          errorMessage
        });
      }
      throw error;
    } finally {
      this.activeRequests = Math.max(0, this.activeRequests - 1);
      if (ownsTurn) this.foregroundPromptRequests = Math.max(0, this.foregroundPromptRequests - 1);
      this.syncMemoryQueue();
      if (ownsTurn) this.server.notifyDesktopWorkspaceTurnEnded(this.sessionKey, requestContext.turnId);
      if (ownsTurn && (this.activeRequestContext === requestContext
        || this.foregroundPromptRequests === 0 && this.isTurnTerminal(this.activeRequestContext?.turnId))) {
        if (this.activeRequestContext?.turnId && this.activeRequestContext.turnId !== requestContext.turnId) {
          this.server.notifyDesktopWorkspaceTurnEnded(this.sessionKey, this.activeRequestContext.turnId);
        }
        this.activeRequestContext = null;
        this.server.broadcastCatalogChanged({ canonicalChatId: this.sessionKey });
      }
      if (!this.activeRequestContext) this.releaseUserInputContinuations();
      this.scheduleIdleStop();
    }
  }

  async continueUserInput(prompt, requestContext, epoch = this.userInputContinuationEpoch, mode = 'blocking', requestId) {
    const hold = () => {
      this.publish({ type: 'user_input_continuation_held', requestId, prompt, mode, turnId: requestContext.turnId, reason: 'stopped' });
      return { state: 'held', turnId: requestContext.turnId };
    };
    if (epoch !== this.userInputContinuationEpoch) {
      if (mode === 'async') return hold();
      throw new Error('The queued question continuation was stopped.');
    }
    if (this.disposed || this.revocationPromise) throw new AgentServerProtocolError('The session ended before its question continuation could start.', 'AGENT_SERVER_SESSION_NOT_FOUND');
    if (mode === 'async' && this.activeRequestContext?.turnId && !this.isTurnTerminal(this.activeRequestContext.turnId)) {
      const targetTurnId = this.activeRequestContext.turnId;
      // Steering joins the current canonical turn; it must not claim a second
      // foreground prompt or change the turn that Stop targets.
      await this.request({ clientId: requestContext.localThreadId }, 'steer', { prompt, targetTurnId }, requestContext);
      return { state: 'steered', turnId: targetTurnId };
    }
    while (this.activeRequestContext || this.foregroundPromptRequests > 0) {
      try {
        await new Promise((resolve, reject) => this.userInputContinuationWaiters.add({ resolve, reject }));
      } catch (error) {
        if (mode === 'async' && epoch !== this.userInputContinuationEpoch) return hold();
        throw error;
      }
      if (epoch !== this.userInputContinuationEpoch) {
        if (mode === 'async') return hold();
        throw new Error('The queued question continuation was stopped.');
      }
    }
    if (this.disposed || this.revocationPromise) throw new AgentServerProtocolError('The session ended before its question continuation could start.', 'AGENT_SERVER_SESSION_NOT_FOUND');
    // No connection-owned task: this server-owned request survives a phone
    // disconnect and follows the normal canonical prompt/event/history path.
    return this.request({ clientId: requestContext.localThreadId }, 'prompt', { prompt, turnId: requestContext.turnId }, requestContext);
  }

  releaseUserInputContinuations(error) {
    if (!error && (this.activeRequestContext || this.foregroundPromptRequests > 0)) return;
    const pending = [...this.userInputContinuationWaiters];
    this.userInputContinuationWaiters.clear();
    for (const waiter of pending) { if (error) waiter.reject(error); else waiter.resolve(); }
  }

  publish(event) {
    if (event?.type === 'model_request_progress') this.modelRequestProgress = event.progress ? { ...event.progress, turnId: this.activeRequestContext?.turnId } : null;
    if (['agent_start', 'agent_end', 'compaction_start', 'tool_execution_start', 'zyra_server_turn_completed'].includes(event?.type)) this.modelRequestProgress = null;
    if (event?.type === 'user_input_requested') event = { ...event, mode: event.mode === 'async' ? 'async' : 'blocking', continuationEpoch: this.userInputContinuationEpoch };
    if (event?.type === 'zyra_agent_interruption') this.pendingAgentInterruption = event.interruption;
    if (event?.type === 'agent_start') {
      this.pendingAgentInterruption = null;
      this.lastOwnedAgentEnd = null;
      // A queued continuation can begin after agent_end but before its owning
      // request returns. Completed IDs are immutable on every client: reuse
      // would hide the new run and make Stop target a completed turn.
      if (!this.activeRequestContext || this.isTurnTerminal(this.activeRequestContext.turnId)) {
        this.activeRequestContext = { ...this.activeRequestContext, turnId: `agent-turn-${randomUUID()}` };
        this.server.notifyDesktopWorkspaceTurn(this.sessionKey, this.activeRequestContext.turnId);
      }
    }
    if (event?.type === 'agent_end' && this.pendingAgentInterruption) {
      event = { ...event, outcome: 'interrupted', interruption: this.pendingAgentInterruption };
      this.pendingAgentInterruption = null;
    }
    if (event?.type === 'auto_retry_end' && event.success === false && this.foregroundPromptRequests > 0) {
      const errorMessage = String(event.finalError || 'Provider recovery failed.');
      this.lastOwnedAgentEnd = { turnId: this.activeRequestContext?.turnId, result: isNetworkRecoveryError(errorMessage)
        ? { outcome: 'interrupted', errorMessage } : agentEndOutcome({ outcome: 'failed', errorMessage }) };
    }
    if (event?.type === 'agent_end' && event.willRetry !== true && this.foregroundPromptRequests > 0) {
      this.lastOwnedAgentEnd = { turnId: this.activeRequestContext?.turnId, result: { ...agentEndOutcome(event), ...(event.interruption ? { interruption: event.interruption } : {}) } };
    }
    if (event?.type === 'zyra_child_session_event') {
      if (this.server.updateMaintenance) return;
      const agent = this.latestFleetSnapshot?.agents?.[event.agentRunId];
      if (agent?.providerSessionId) {
        const view = this.server.ensureAgentView(this, agent);
        if (event.event?.type === 'agent_start' && !view.activeRequestContext) view.activeRequestContext = { turnId: `agent-turn-${randomUUID()}` };
        view.worker.publish(event.event);
      }
      return;
    }
    if (this.revocationPromise && (event?.type === 'agent_end' || event?.type === 'zyra_server_turn_completed')) {
      event = { type: 'zyra_server_turn_completed', outcome: 'interrupted', turnId: event.turnId || this.latestTurn?.id };
    }
    if (event?.type === 'zyra_server_turn_completed' && this.receipts?.status(event.turnId || this.activeRequestContext?.turnId)?.completedAt) return;
    const userInputResponseState = event?.type === "user_input_resolved" && event.requestId
      ? this.userInputResponseStates.get(String(event.requestId))
      : null;
    if (userInputResponseState && !event.responseOwnerClientId) {
      event = { ...event, responseOwnerClientId: userInputResponseState.ownerClientId };
    }
    const occurredAt = new Date().toISOString();
    const publishedRequestContext = this.activeRequestContext;
    const previousAttention = this.pendingApprovalRequestIds.size > 0 || this.pendingUserInputRequestIds.size > 0;
    const previousBackgroundWork = this.hasBackgroundWork();
    this.updateBackgroundWork(event);
    this.updateRuntimeSummary(event, publishedRequestContext, occurredAt);
    if (event?.type === 'agent_start') this.server.broadcastCatalogChanged({ canonicalChatId: this.sessionKey, presence: true });
    if (event?.type === 'session_tools' && this.connectedResult && Array.isArray(event.activeToolNames)) {
      const before = chatPermissionLimit(null, this.connectedResult);
      this.connectedResult.activeToolNames = event.activeToolNames;
      if (before !== chatPermissionLimit(null, this.connectedResult)) {
        this.server.broadcastCatalogChanged({ canonicalChatId: this.sessionKey, tools: true });
      }
    }
    if (event?.type === "session_config") {
      const previous = this.connectedResult?.config ?? this.connectedResult ?? {};
      const config = {
        model: event.model ?? previous.model ?? this.connectedResult?.model,
        thinking: event.thinking ?? previous.thinking,
        codexServiceTier: event.codexServiceTier ?? previous.codexServiceTier,
        profile: event.profile ?? previous.profile,
        runtimeMode: event.runtimeMode ?? previous.runtimeMode,
        webSearch: event.webSearch ?? previous.webSearch,
        webFetch: event.webFetch ?? previous.webFetch
      };
      this.connectedResult = { ...(this.connectedResult || {}), ...config, config,
        ...(event.modelInfo ? { modelInfo: event.modelInfo } : {}) };
      if (normalizeChatModel(config.model) !== normalizeChatModel(previous.model) || config.thinking !== previous.thinking
        || config.runtimeMode !== previous.runtimeMode || config.codexServiceTier !== previous.codexServiceTier) {
        this.server.broadcastCatalogChanged({ canonicalChatId: this.sessionKey, model: true });
      }
    }
    const fleetSnapshot = event?.fleet || event?.fleetSnapshot;
    if (fleetSnapshot && typeof fleetSnapshot === "object" && !Array.isArray(fleetSnapshot)) {
      this.latestFleetSnapshot = selectCurrentFleetSnapshot(this.latestFleetSnapshot, fleetSnapshot);
      this.connectedResult = { ...(this.connectedResult || {}), fleet: this.latestFleetSnapshot };
      if (!this.server.updateMaintenance) this.server.threads.registerAgentThreads(this);
      if (!this.server.updateMaintenance) void this.server.threads.pump().catch(error => this.server.emit('worker-error', { sessionKey: this.sessionKey, error }));
    }
    if (event?.type === 'session_work_context' && event.workContext) {
      void this.server.catalog.setWorkContext(this.sessionKey, event.workContext)
        .then(() => this.server.broadcastCatalogChanged({ canonicalChatId: this.sessionKey, metadata: true, workContext: true }))
        .catch(error => this.server.emit('worker-error', { sessionKey: this.sessionKey, error }));
    }
    if (event?.type === "session_title" && event.title) {
      void this.server.catalog.updateChat(this.sessionKey, {
        title: event.title,
        ...(['model', 'provisional'].includes(event.titleSource) ? {
          titleSource: event.titleSource, initialTitleOnly: true, expectedTitle: event.expectedTitle
        } : {})
      }).then(chat => {
        if (!chat) return;
        this.connectedResult = { ...(this.connectedResult || {}), sessionName: chat.title };
        this.server.broadcastCatalogChanged({ canonicalChatId: this.sessionKey, title: true });
      }).catch(error => this.server.emit('worker-error', { sessionKey: this.sessionKey, error }));
    }
    if (event?.type === 'compaction_end') {
      const start = this.pendingOperationEvents.get('compaction');
      if (start) event = { ...event, startedSequence: start.sequence, startedAt: start.occurredAt };
    }
    const entry = {
      sequence: ++this.sequence,
      occurredAt,
      event,
      ...(publishedRequestContext ? { requestContext: publishedRequestContext } : {})
    };
    this.eventWindow.append(entry);
    this.updatePendingOperations(entry);
    try {
      this.journal?.append(entry);
      this.receipts?.observe(entry);
    } catch (error) {
      this.server.emit("journal-error", { sessionKey: this.sessionKey, error });
    }
    for (const client of this.clients) {
      this.server.send(client, { type: "session.event", sessionKey: this.sessionKey, ...entry });
    }
    for (const observer of this.observers) {
      this.server.send(observer, { type: "session.event", sessionKey: this.sessionKey, ...entry });
    }
    // A visible Desktop thread can still be hydrating. Send the receipt over
    // its private session stream before presence, never over catalog.changed.
    if (event?.type === 'zyra_server_prompt_accepted') {
      for (const reader of this.server.chatAttention.desktopReaders(this.sessionKey)) {
        if (!this.clients.has(reader) && !this.observers.has(reader)) this.server.send(reader, { type: "session.event", sessionKey: this.sessionKey, ...entry });
      }
    }
    this.server.chatAttention.observe(this, event);
    if (
      publishedRequestContext
      && this.activeRequestContext === publishedRequestContext
      && ((event?.type === "agent_end" && event.willRetry !== true) || event?.type === "zyra_server_turn_completed")
    ) {
      // Keep attribution and serialization until the owning request finishes
      // maintenance or drains any steering queued during that maintenance.
      if (this.foregroundPromptRequests === 0) {
        this.server.notifyDesktopWorkspaceTurnEnded(this.sessionKey, publishedRequestContext.turnId);
        this.activeRequestContext = null;
      }
      this.server.broadcastCatalogChanged({ canonicalChatId: this.sessionKey, presence: true });
      this.releaseUserInputContinuations();
    }
    if (
      previousAttention !== (this.pendingApprovalRequestIds.size > 0 || this.pendingUserInputRequestIds.size > 0)
      || previousBackgroundWork !== this.hasBackgroundWork()
      || (event?.type === "auto_retry_end" && event.success === false)
    ) {
      this.server.broadcastCatalogChanged({ canonicalChatId: this.sessionKey, presence: true });
    }
    if (event?.type === "agent_start" || event?.type === "agent_end" || event?.type === "zyra_server_turn_completed"
      || previousAttention !== (this.pendingApprovalRequestIds.size > 0 || this.pendingUserInputRequestIds.size > 0)
      || previousBackgroundWork !== this.hasBackgroundWork()) this.syncMemoryQueue();
    this.scheduleIdleStop();
    if (event?.type === 'agent_end' && event.willRetry !== true && this.foregroundPromptRequests === 0) {
      // Background/legacy workers have no owning prompt RPC to publish this
      // boundary. Emit the same canonical marker used by foreground requests.
      const turnId = publishedRequestContext?.turnId || this.latestTurn?.id;
      if (turnId) this.publish({ type: 'zyra_server_turn_completed', turnId, ...agentEndOutcome(event), ...(event.interruption ? { interruption: event.interruption } : {}) });
    }
  }

  updatePendingOperations(entry) {
    const { event, requestContext } = entry;
    const type = event?.type;
    if (type === 'zyra_server_prompt_accepted') this.pendingOperationEvents.set('prompt', entry);
    if (['message_start', 'message_update', 'message_end'].includes(type) && event.message?.role === 'user'
      && this.pendingOperationEvents.get('prompt')?.requestContext?.turnId === requestContext?.turnId) this.pendingOperationEvents.delete('prompt');
    if (type === 'compaction_start') this.pendingOperationEvents.set('compaction', entry);
    if (type === 'compaction_end') this.pendingOperationEvents.delete('compaction');
    if (type === 'auto_retry_start') this.pendingOperationEvents.set('recovery', entry);
    if (type === 'auto_retry_end') this.pendingOperationEvents.delete('recovery');
    if (type === 'zyra_server_turn_completed' || type === 'agent_end' && event.willRetry !== true && this.foregroundPromptRequests === 0) this.pendingOperationEvents.clear();
  }

  isTurnTerminal(turnIdValue) {
    const turnId = String(turnIdValue || "").trim();
    return Boolean(
      turnId
      && this.latestTurn?.id === turnId
      && this.latestTurn.completedAt
      && this.latestTurn.state !== "running"
    );
  }

  rebuildLatestTurnSummary() {
    this.latestTurn = null;
    for (const entry of this.events) {
      this.updateLatestTurnSummary(entry.event, entry.requestContext, entry.occurredAt);
    }
  }

  updateRuntimeSummary(event, requestContext, occurredAt) {
    if (event?.canonicalCommit === true) return;
    if (event?.type === 'queue_update') this.queueState = {
      steering: Array.isArray(event.steering) ? [...event.steering] : [],
      followUp: Array.isArray(event.followUp) ? [...event.followUp] : []
    };
    if ((event?.type === 'message_start' || event?.type === 'message_update') && event.message?.role === 'assistant') this.liveMessage = event.message;
    if (['message_end', 'message_discarded'].includes(event?.type) && event.message?.role === 'assistant') this.liveMessage = null;
    if (event?.type === 'tool_execution_start' && event.toolCallId) this.pendingToolEvents.set(String(event.toolCallId), event);
    if (event?.type === 'tool_execution_update' && event.toolCallId) this.pendingToolEvents.set(String(event.toolCallId), { ...this.pendingToolEvents.get(String(event.toolCallId)), ...event });
    if (event?.type === 'tool_execution_end' && event.toolCallId) this.pendingToolEvents.delete(String(event.toolCallId));
    if (event?.type === "approval_requested" && event.requestId) {
      this.pendingApprovalRequestIds.add(String(event.requestId));
      this.pendingAttentionEvents.set(String(event.requestId), event);
    }
    if (event?.type === "approval_resolved" && event.requestId) {
      this.pendingApprovalRequestIds.delete(String(event.requestId));
      this.pendingAttentionEvents.delete(String(event.requestId));
    }
    this.updateUserInputReadModel(event);
    this.updateLatestTurnSummary(event, requestContext, occurredAt);
    if (event?.type === "zyra_server_turn_completed") {
      this.liveMessage = null;
      this.pendingToolEvents.clear();
      for (const [id, pending] of this.pendingAttentionEvents) {
        if (pending.type === 'approval_requested') this.pendingAttentionEvents.delete(id);
      }
      this.pendingApprovalRequestIds.clear();
    }
  }

  updateUserInputReadModel(event) {
    const id = String(event?.requestId || '');
    if (event?.type === 'user_input_continuation_epoch' && Number.isSafeInteger(event.epoch)) {
      this.userInputContinuationEpoch = Math.max(this.userInputContinuationEpoch, event.epoch);
    }
    if (event?.type === 'user_input_requested' && id) {
      const mode = event.mode === 'async' ? 'async' : 'blocking';
      this.pendingUserInputRequestIds.add(id);
      this.pendingUserInputModes.set(id, mode);
      this.pendingAttentionEvents.set(id, { ...event, mode });
      const epoch = Number.isSafeInteger(event.continuationEpoch) ? event.continuationEpoch : this.userInputContinuationEpoch;
      this.userInputRequestEpochs.set(id, epoch);
      this.userInputContinuationEpoch = Math.max(this.userInputContinuationEpoch, epoch);
    }
    if (event?.type === 'user_input_resolved' && id) {
      this.pendingUserInputRequestIds.delete(id);
      this.pendingUserInputModes.delete(id);
      this.pendingAttentionEvents.delete(id);
      this.userInputRequestEpochs.delete(id);
    }
    if (event?.type === 'zyra_server_turn_completed' && event.outcome && event.outcome !== 'completed') {
      for (const requestId of this.pendingUserInputRequestIds) {
        if (this.pendingUserInputModes.get(requestId) === 'async') continue;
        this.pendingUserInputRequestIds.delete(requestId);
        this.pendingUserInputModes.delete(requestId);
        this.pendingAttentionEvents.delete(requestId);
        this.userInputRequestEpochs.delete(requestId);
      }
    }
  }

  updateLatestTurnSummary(event, requestContext, occurredAt) {
    if (event?.canonicalCommit === true || ['user_input_continuation_held', 'user_input_continuation_epoch', 'user_input_response_claimed', 'user_input_response_completed'].includes(event?.type)) return;
    const turnId = String(requestContext?.turnId || event?.turnId || "").trim();
    if (turnId && this.latestTurn?.id !== turnId) {
      this.latestTurn = {
        id: turnId,
        state: "running",
        requestedAt: occurredAt,
        startedAt: occurredAt,
        completedAt: null,
        assistantMessageId: null
      };
    }
    if (event?.type === "message_end" && event.message?.role === "assistant" && event.message.id && this.latestTurn) {
      this.latestTurn = { ...this.latestTurn, assistantMessageId: String(event.message.id) };
    }
    if (event?.type === "auto_retry_end" && event.success === false && this.latestTurn) {
      if (this.foregroundPromptRequests > 0) return;
      if (this.isTurnTerminal(this.latestTurn.id)) return;
      this.latestTurn = {
        ...this.latestTurn,
        state: isNetworkRecoveryError(event.finalError) ? "interrupted" : "error",
        completedAt: occurredAt
      };
      return;
    }
    if (event?.type === "agent_end" && event.willRetry === true) return;
    // The owning request may still compact, retry or process steering after a
    // provider ends. Only its explicit completion settles an owned turn.
    if (event?.type === "agent_end" && this.foregroundPromptRequests > 0) return;
    if (event?.type !== "zyra_server_turn_completed" && event?.type !== "agent_end") return;
    const completedTurnId = turnId || this.latestTurn?.id;
    if (!completedTurnId || this.isTurnTerminal(completedTurnId)) return;
    const base = this.latestTurn?.id === completedTurnId
      ? this.latestTurn
      : {
          id: completedTurnId,
          requestedAt: occurredAt,
          startedAt: occurredAt,
          assistantMessageId: null
        };
    const outcome = event?.type === "agent_end" ? agentEndOutcome(event).outcome : String(event.outcome || "completed");
    this.latestTurn = {
      ...base,
      state: outcome === "failed" ? "error" : outcome === "interrupted" ? "interrupted" : "completed",
      completedAt: occurredAt
    };
  }

  updateBackgroundWork(event) {
    if (!event || typeof event !== "object") return;
    if (event.type === "managed_bash_job_update" && event.jobId) {
      if (event.status === "running" || event.cleanupFailed === true) this.managedJobIds.add(String(event.jobId));
      else this.managedJobIds.delete(String(event.jobId));
    }
    const fleet = event.fleet || event.fleetSnapshot;
    if (fleet && typeof fleet === "object") {
      const agents = Object.values(fleet.agents || {});
      const workflows = Object.values(fleet.workflows || {});
      const runs = [...agents, ...workflows];
      this.backgroundFleetActive = runs.some(run => ACTIVE_FLEET_STATUSES.has(run?.status));
      this.backgroundFleetExecuting = runs.some(run => EXECUTING_FLEET_STATUSES.has(run?.status));
    }
  }

  applyChatMemory(enabled, payload = {}) {
    if (enabled && typeof payload.memoryUse === 'boolean') this.memoryUse = payload.memoryUse;
    if (enabled && typeof payload.memoryContribute === 'boolean') this.memoryContribute = payload.memoryContribute;
    this.memoryCanRead = enabled && this.memoryUse !== false;
    this.memoryEligible = enabled && this.memoryContribute !== false && this.memoryEligibilityBase;
    this.syncMemoryQueue();
  }

  syncMemoryQueue() {
    const busy = this.activeRequests > 0 || this.latestTurn?.state === "running" || this.hasBackgroundWork()
      || this.pendingApprovalRequestIds.size > 0 || this.pendingUserInputRequestIds.size > 0;
    this.server.memoryQueue.observe(this, busy, this.memoryEligible === true);
  }

  hasBackgroundAgentWork(liveOnly = false) {
    return (liveOnly ? this.backgroundFleetExecuting : this.backgroundFleetActive) || !this.parentOwner && [...this.server.sessions.values()].some(view => view.parentOwner === this && !view.disposed && (
      view.latestTurn?.state === 'running' || view.pendingApprovalRequestIds.size > 0 || view.pendingUserInputRequestIds.size > 0
    ));
  }

  hasBackgroundWork() {
    // Process ownership retains the worker, but does not mean an agent turn is running.
    return this.managedJobIds.size > 0 || this.hasBackgroundAgentWork();
  }

  replay(afterSequence) {
    let compactionStart = null;
    return this.events.map((entry) => {
      if (entry.event?.type === 'compaction_start') compactionStart = entry;
      if (entry.event?.type !== 'compaction_end') return entry;
      const start = compactionStart;
      compactionStart = null;
      // Old journal terminals can still recover exact identity when their start
      // remains retained, even if the client's cursor already passed that start.
      return start && entry.event.startedSequence == null
        ? { ...entry, event: { ...entry.event, startedSequence: start.sequence, startedAt: start.occurredAt } } : entry;
    }).filter((entry) => entry.sequence > afterSequence);
  }

  activitySummary() {
    return {
      activeRequests: this.activeRequests,
      latestTurn: this.latestTurn,
      attention: [...this.pendingUserInputRequestIds].some(id => this.pendingUserInputModes.get(id) !== 'async') ? "user-input" : this.pendingApprovalRequestIds.size > 0 ? "approval" : null,
      backgroundWorkActive: this.hasBackgroundWork(),
    };
  }

  summary() {
    return {
      ...this.activitySummary(),
      sessionKey: this.sessionKey,
      clients: [...this.clients].map((client) => ({ clientId: client.clientId, surface: client.surface, ...(client.displayName ? { displayName: client.displayName } : {}) })),
      activeRequestContext: this.activeRequestContext,
      latestTurn: this.latestTurn ? { ...this.latestTurn } : null,
      pendingQuestionCount: [...this.pendingUserInputRequestIds].filter(id => this.pendingUserInputModes.get(id) === 'async').length,
      latestSequence: this.sequence,
      alive: this.worker.isAlive()
    };
  }

  hasAttachedChildClients() {
    return !this.parentOwner && [...this.server.sessions.values()].some(view => view.parentOwner === this && !view.disposed && view.clients.size > 0);
  }

  canIdle() {
    return !this.disposed && !this.clients.size && !this.observers.size && !this.hasAttachedChildClients() && !this.activeRequests
      && !this.managedJobIds.size && !this.hasBackgroundAgentWork(true) && this.latestTurn?.state !== "running"
      && !this.pendingApprovalRequestIds.size
      && ![...this.pendingUserInputRequestIds].some(id => this.pendingUserInputModes.get(id) !== "async");
  }

  scheduleIdleStop() {
    if (!this.canIdle()) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
      return;
    }
    if (this.idleTimer) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (!this.canIdle()) return;
      this.dispose("Detached session reached its idle timeout.");
      this.server.removeSession(this);
    }, this.idleTimeoutMs);
    this.idleTimer.unref?.();
  }

  revokePluginAuthority() {
    if (this.revocationPromise) return this.revocationPromise;
    // Install the barrier before invoking any asynchronous worker cleanup.
    this.revocationPromise = Promise.resolve().then(async () => {
      const turnId = this.activeRequestContext?.turnId;
      for (const [requestId, owner] of this.controlOwners) {
        this.server.send(owner, { type: 'control.cancel', requestId, sessionKey: this.sessionKey });
      }
      if (turnId) this.publish({ type: 'zyra_server_turn_completed', outcome: 'interrupted', turnId });
      try {
        const result = await this.worker.request('plugin.revoke', {}, { timeoutMs: 15_000 });
        if (result?.revoked !== true) throw new Error('Worker did not acknowledge Plugin cleanup.');
      } finally {
        if (turnId) this.server.notifyDesktopWorkspaceTurnEnded(this.sessionKey, turnId);
        this.dispose('Chat Plugin authority revoked.');
        this.server.removeSession(this);
      }
    });
    return this.revocationPromise;
  }

  dispose(reason) {
    if (this.disposed) return;
    this.disposed = true;
    if (this.server.draftOwner?.session === this) this.server.draftOwner = undefined;
    this.releaseUserInputContinuations(new Error(reason || 'The session ended.'));
    clearTimeout(this.idleTimer);
    this.worker.dispose(reason);
    if (!this.parentOwner) for (const view of new Set(this.server.sessions.values())) if (view.parentOwner === this) {
      view.dispose(reason);
      this.server.removeSession(view);
    }
    for (const client of this.clients) client.attachedSessionIds.delete(this.sessionKey);
    this.clients.clear();
    this.streamClients.clear();
    this.observers.clear();
    this.controlOwners.clear();
  }
}

function selectCurrentFleetSnapshot(current, incoming) {
  if (!incoming || typeof incoming !== "object" || Array.isArray(incoming)) return current || null;
  if (!current || typeof current !== "object" || Array.isArray(current)) return incoming;
  const currentSequence = Math.max(0, Number(current.lastAppliedSequence) || 0);
  const incomingSequence = Math.max(0, Number(incoming.lastAppliedSequence) || 0);
  if (incomingSequence !== currentSequence) return incomingSequence > currentSequence ? incoming : current;
  const currentRecords = Object.keys(current.agents || {}).length + Object.keys(current.workflows || {}).length;
  const incomingRecords = Object.keys(incoming.agents || {}).length + Object.keys(incoming.workflows || {}).length;
  return incomingRecords >= currentRecords ? incoming : current;
}

function projectConnectedResult(connectedResult) {
  if (!Array.isArray(connectedResult?.messages)) return connectedResult;
  return {
    ...connectedResult,
    messages: connectedResult.messages.filter((message) => message?.role !== "toolResult")
  };
}
