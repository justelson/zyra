// Run with bun from desktop/. Real preload/handlers, service, SQLite, runtime and
// server adapter. The synthetic client ends the test at the agent-server wire.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mock } from 'bun:test'
import { ASSISTANT_IPC } from '../src/shared/assistant/contracts/ipc'
import { readMemorySources } from '../src/shared/assistant/chat-memory'
import { resolveAssistantMessageReferenceId } from '../src/shared/assistant/message-identity'
import { buildAssistantTurnUsageIndex } from '../src/renderer/src/pages/assistant/assistant-turn-usage-index'

const root = mkdtempSync(join(tmpdir(), 'zyra-chat-memory-'))
for (const key of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'ZYRA_DATA_ROOT', 'ZYRA_STATE_DIR', 'ZYRA_HOME', 'PI_CODING_AGENT_DIR']) process.env[key] = root
const noop = () => undefined
const handlers = new Map<string, Function>()
mock.module('electron-log', () => ({ default: { info: noop, warn: noop, error: noop, debug: noop } }))
mock.module('electron', () => ({
    app: { getPath: () => root, isReady: () => true, on: noop, once: noop },
    BrowserWindow: class { static getAllWindows() { return [] }; static fromWebContents() { return null } },
    screen: { getAllDisplays: () => [], getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 1000, height: 800 } }) },
    nativeImage: { createFromBuffer: () => ({ isEmpty: () => true }) }, webContents: { fromId: () => null },
    safeStorage: { isEncryptionAvailable: () => false }, shell: {}, globalShortcut: {}, webUtils: {},
    ipcRenderer: { invoke: (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...structuredClone(args)) }
}))
mock.module('../src/main/agent-control', () => ({ getAgentControlBroker: () => ({ revokePrincipal: noop,
    authorizeUserWindowsTurn: noop, materializeUserAuthorizedBrowserGrant: noop }) }))
mock.module('../src/main/assistant/assistant-plugin-registry', () => ({ AssistantPluginRegistry: class {
    initialize = noop; ensureLegacyChatScopes = noop; createChatScope = noop; removeChatScope = noop; dispose = noop
    ensureAvailableChatScope = async () => ({ ownerKind: 'global', ownerId: 'global', plugins: [] }); getChatScope = this.ensureAvailableChatScope
    getChatMcpSources = async () => []; getChatSkillSources = async () => []
} }))
const source = { path: 'projects/layout.md', lineStart: 5, lineEnd: 7, note: 'Keep the toolbar compact.' }
const lookup = { path: 'memory-notes.json', lineStart: 5, lineEnd: 5, note: 'Saved directly by you' }
const invalid = [null, { ...source, lineStart: 0 }, { ...source, lineEnd: 2 }, { ...source, lineEnd: 5.2 },
    ...['/private', 'C:\\private', '..\\private', 'x/../private', 'file:///private', '\\\\share', '~/private'].map(path => ({ ...source, path }))]
assert.deepEqual(readMemorySources([...invalid, { ...source, raw: 'not display metadata' }, source]), [source])
const attaches: any[] = [], prompts: any[] = [], configurations: any[] = []
let master = true, failMaster = false
let hold: Promise<void> | undefined
let blocked: (() => void) | undefined
const client = {
    connect: noop, close: noop, detach: async () => ({}),
    attach: async (params: any) => {
        attaches.push(structuredClone(params))
        const sessionKey = params.session || `canonical-${params.localThreadId}`
        return { canonicalChatId: sessionKey, sessionKey, connected: { model: 'fixture/model' } }
    },
    requestConnected: async (method: string, params: any) => {
        assert.equal(method, 'session.request')
        assert.equal(params.type, 'memory.global.configure')
        configurations.push(structuredClone(params))
        return {}
    },
    request: async (method: string, params: any, options?: any) => {
        if (method === 'session.pluginAuthority' || method === 'runtime.prepare') return {}
        if (method === 'catalog.list') return { chats: [] }
        if (method === 'catalog.get' || (method === 'catalog.update' && params.deleted)) return { chat: null }
        if (method === 'session.request' && params.type === 'prompt') {
            blocked?.()
            await hold
            options?.beforeDispatch?.()
            prompts.push(structuredClone(params))
            return {}
        }
        throw new Error(`Unexpected synthetic call: ${method}`)
    }
}
const flags = (payload: any) => [payload.memoryEnabled ?? payload.enabled, payload.memoryUse, payload.memoryContribute]
const { DesktopAgentServerConnection } = await import('../src/main/assistant/zyra-agent-server-worker')
;(DesktopAgentServerConnection.prototype as any).createClient = async () => client
const { ZyraRuntime } = await import('../src/main/assistant/zyra-runtime')
ZyraRuntime.prototype.checkAvailability = async () => ({ available: true, reason: null })
ZyraRuntime.prototype.prewarm = async () => []
const { configureAssistantService, disposeAssistantService, getAssistantService } = await import('../src/main/assistant')
const ipc = await import('../src/main/ipc/handlers/assistant-handlers')
handlers.set(ASSISTANT_IPC.updateChatMemory, ipc.handleAssistantUpdateChatMemory)
handlers.set(ASSISTANT_IPC.getSessionTurnUsage, ipc.handleAssistantGetSessionTurnUsage)
handlers.set(ASSISTANT_IPC.createSession, ipc.handleAssistantCreateSession)
handlers.set(ASSISTANT_IPC.deleteSession, ipc.handleAssistantDeleteSession)
handlers.set(ASSISTANT_IPC.sendPrompt, ipc.handleAssistantSendPrompt)
handlers.set(ASSISTANT_IPC.getSnapshot, ipc.handleAssistantGetSnapshot)
const { createAssistantAdapter } = await import('../src/preload/adapters/assistant-adapter')
const api = createAssistantAdapter().assistant
configureAssistantService({ getDefaultProjectsFolder: () => root, getAssistantMemoryEnabled: async () => {
    if (failMaster) throw Error('Unknown preference')
    return master
} })
const thread = async (id: string) => (await api.getSnapshot()).sessions.find((session: any) => session.id === id).threads[0]
const stored = async (key: string) => {
    const persistence = (getAssistantService() as any).persistence
    await persistence.flush()
    return JSON.parse(persistence.requireDb().exec('SELECT value FROM assistant_meta WHERE key = ?', [key])[0]?.values[0][0] ?? 'null')
}
const create = async (title: string) => {
    const result = await api.createSession({ title })
    assert.equal(result.success, true, result.error)
    return { sessionId: result.sessionId, threadId: (await thread(result.sessionId)).id }
}
const send = async (chat: { sessionId: string; threadId: string }) => {
    const count = prompts.length
    const result = await api.sendPrompt('Synthetic request', { sessionId: chat.sessionId, model: 'fixture/model' })
    assert.equal(result.success, true, result.error)
    for (let i = 0; i < 200 && prompts.length === count; i++) await Bun.sleep(5)
    assert.equal(prompts.length, count + 1, 'one prompt reached the wire')
    const prompt = prompts.at(-1)
    assert.equal(prompt.requestContext.turnId, result.turnId)
    assert.equal(prompt.requestContext.localThreadId, chat.threadId)
    const worker = (getAssistantService() as any).runtime.sessions.get(chat.threadId).worker
    const emit = (event: unknown, replay = false, owned = true) => {
        const entry = { event, ...(owned ? { requestContext: prompt.requestContext } : {}) }
        if (replay) worker.receive(entry, true)
        else worker.connection.handleSessionEvent({ ...entry, sessionKey: prompt.sessionKey })
    }
    const finish = () => {
        emit({ type: 'message_end', message: { id: `answer-${result.turnId}`, role: 'assistant', content: [{ type: 'text', text: 'Synthetic response.' }], stopReason: 'stop' } })
        emit({ type: 'zyra_server_turn_completed', outcome: 'completed' })
    }
    return { ...result, emit, finish, worker, prompt }
}
try {
    await api.getSnapshot()
    const a = await create('Layout')
    const b = await create('Typography')
    for (const invalid of [{ memoryEnabled: true }, { memoryUse: 'false' }, {}, { sessionId: b.sessionId, memoryUse: false }]) {
        assert.equal((await api.updateChatMemory({ ...a, ...invalid } as any)).success, false)
    }
    assert.equal((await api.updateChatMemory({ ...a, memoryContribute: false })).success, true)
    assert.equal(attaches.length, 0, 'draft edits do not open or replay chats')
    assert.deepEqual(await stored(`chatMemory:${a.threadId}`), { memoryContribute: false })
    const first = await send(a)
    assert.deepEqual(flags(attaches[0]), [true, true, false])
    assert.deepEqual(flags(first.prompt.payload), [true, true, false])
    first.emit({ type: 'memory_sources', sources: [source] }, true, false)
    first.emit({ type: 'memory_sources', turnId: 'wrong-turn', sources: [source] })
    first.emit({ type: 'memory_sources', sources: invalid })
    assert.equal((await thread(a.sessionId)).latestTurn.memorySources, undefined)
    first.emit({ type: 'memory_sources', sources: [{ ...source, raw: 'excluded' }, ...invalid, source] })
    // Initial prompt retrieval and memory_search can each report a batch.
    first.emit({ type: 'memory_sources', sources: [lookup] })
    first.emit({ type: 'memory_sources', sources: [lookup] }, true)
    first.finish()
    const original = await thread(a.sessionId)
    assert.equal(original.latestTurn.state, 'completed')
    assert.deepEqual(original.latestTurn.memorySources, [source, lookup])
    assert.equal(await stored(`chatMemory:${a.threadId}`), null, 'local choice was migrated')
    assert.deepEqual(await stored(`chatMemory:${original.providerThreadId}`), { memoryContribute: false })
    assert.equal(original.providerThreadId, `canonical-${a.threadId}`)
    assert.equal((await api.updateChatMemory({ ...a, threadId: original.providerThreadId, memoryUse: false })).success, true)
    assert.deepEqual(flags(configurations.at(-1).payload), [true, false, false])
    assert.equal(configurations.at(-1).sessionKey, original.providerThreadId)
    assert.equal((await thread(a.sessionId)).updatedAt, original.updatedAt, 'edits do not bump chat history')
    assert.equal((await api.updateChatMemory({ ...a, memoryContribute: true })).success, true)
    assert.deepEqual(flags(configurations.at(-1).payload), [true, false, true])
    const second = await send(a)
    assert.deepEqual(flags(second.prompt.payload), [true, false, true])
    second.emit({ type: 'memory_sources', turnId: first.turnId, sources: [source] }, true, false)
    second.finish()
    assert.equal((await thread(a.sessionId)).latestTurn.memorySources, undefined)
    const other = await send(b)
    assert.deepEqual(flags(other.prompt.payload), [true, true, true], 'a new chat gets independent defaults')
    other.emit({ type: 'memory_sources', turnId: other.turnId, sources: [source] }, false, false)
    other.finish()
    assert.deepEqual((await thread(b.sessionId)).latestTurn.memorySources, [source])
    console.log('PASS: preload → real assistant handlers → draft, canonical attach, independent prompts, exact turn sources')

    let release!: () => void
    hold = new Promise<void>(resolve => { release = resolve })
    const waiting = new Promise<void>(resolve => { blocked = resolve })
    const pending = send(a)
    await waiting
    master = false
    await getAssistantService().setMemoryEnabled(false)
    release()
    const off = await pending
    assert.deepEqual(flags(off.prompt.payload), [false, false, false], 'master changed while the socket was waiting')
    off.finish()
    await off.worker.connection.attach(off.worker, off.worker.connectPayload, false)
    assert.deepEqual(flags(attaches.at(-1)), [false, false, false], 'reconnect ignores stale connect payload')
    master = true
    await getAssistantService().setMemoryEnabled(true)
    assert.deepEqual(flags(configurations.findLast(c => c.sessionKey === original.providerThreadId).payload), [true, false, true])
    failMaster = true
    const unavailable = await send(a)
    assert.deepEqual(flags(unavailable.prompt.payload), [false, false, false])
    unavailable.finish()
    failMaster = false
    console.log('PASS: dispatch-time master veto, reattach, re-enable, unreadable preference fails closed')

    await disposeAssistantService()
    const cold = await thread(a.sessionId)
    assert.deepEqual([cold.providerThreadId, cold.memoryUse, cold.memoryContribute], [original.providerThreadId, false, true])
    const usage = await api.getSessionTurnUsage({ sessionId: a.sessionId })
    assert.equal(usage.success, true, usage.error)
    const messages = (await (getAssistantService() as any).persistence.readTimelineProjectionRows(a.threadId)).messages
    const index = buildAssistantTurnUsageIndex(messages, usage.usage.turns)
    assert.deepEqual(index.get(first.turnId)?.memorySources, [source, lookup])
    const restoredAnswer = messages.find((m: any) => m.role === 'assistant' && m.turnId === first.turnId)
    assert.ok(restoredAnswer)
    assert.equal(resolveAssistantMessageReferenceId(messages, index.get(first.turnId)?.assistantMessageId), restoredAnswer.id)
    assert.equal(index.get(second.turnId)?.memorySources, undefined)
    assert.equal(index.get(other.turnId), undefined)
    assert.equal((await getAssistantService().getSessionTurnUsage(a)).usage.turns.some(turn => turn.memorySources), false, 'no sources in general usage API')
    const restarted = await send(a)
    assert.deepEqual(flags(attaches.at(-1)), [true, false, true])
    assert.deepEqual(flags(restarted.prompt.payload), [true, false, true])
    restarted.finish()
    console.log('PASS: fresh service and reopened SQLite preserve canonical choices, response metadata and chat isolation')
    const coldAttachCount = attaches.length
    assert.equal((await api.updateChatMemory({ ...b, memoryUse: false })).success, true)
    assert.equal(attaches.length, coldAttachCount, 'editing an existing cold chat cannot reattach it')
    const bKey = `chatMemory:${(await thread(b.sessionId)).providerThreadId}`
    assert.deepEqual(await stored(bKey), { memoryUse: false })
    assert.deepEqual(await stored(`memorySources:${other.turnId}`), [source])
    const deletion = await api.deleteSession(b.sessionId)
    assert.equal(deletion.success, true, deletion.error)
    assert.equal(await stored(bKey), null)
    assert.equal(await stored(`memorySources:${other.turnId}`), null)
    assert.deepEqual(await stored(`memorySources:${first.turnId}`), [source, lookup])
    console.log('PASS: multiple source batches, replay deduplication, local-key migration, cold edits and deletion cleanup')
} finally {
    await disposeAssistantService()
    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
}
