import { validateAssistantSessionConfiguration } from '../src/shared/assistant/session-configuration'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { prepareAssistantPromptImages } from '../src/main/assistant/prompt-images'
import { normalizeInstructorRealtimeMessage } from '../src/main/assistant/codex-realtime-voice-contract'
import { createHash, randomUUID } from 'node:crypto'
import { buildVoiceStrongInspectionPrompt, boundedVoiceTaskResult, voiceTaskFailureMessage } from '../src/main/assistant/voice/voice-strong-routing'
import { buildVoiceStrongTaskActivity } from '../src/main/assistant/voice/voice-strong-task-activity'

const source = readFileSync(new URL('../src/main/assistant/service.ts', import.meta.url), 'utf8')
function method(start: string, end: string) { const a = source.indexOf(start), b = source.indexOf(end, a + start.length); assert.ok(a >= 0 && b > a); return source.slice(a, b) }
const body = [
    method('    async updateSessionConfiguration(', '\n    async setSessionProject('),
    method('    private async stopCanonicalVoiceInternal(', '\n    private handleCanonicalVoiceEvent('),
    method('    private routeVoiceStrongRequest(', '\n    private prepareVoicePrimaryWorker('),
    method('    private projectVoiceStrongTask(', '\n    private async submitVoiceTaskNarration(')
].join('\n')
const code = new Bun.Transpiler({ loader: 'ts' }).transformSync(`class ServiceFixture { ${body} }; globalThis.ServiceFixture = ServiceFixture`)
const fixtureGlobal: any = {}
new Function('validateAssistantSessionConfiguration', 'globalThis', 'randomUUID', 'findThreadRecord', 'buildVoiceStrongInspectionPrompt', 'boundedVoiceTaskResult', 'voiceTaskFailureMessage', 'buildVoiceStrongTaskActivity', 'nowIso', 'log', code)(validateAssistantSessionConfiguration, fixtureGlobal, randomUUID, (_snapshot: unknown, id: string) => id === 'local-A' ? record : null, buildVoiceStrongInspectionPrompt, boundedVoiceTaskResult, voiceTaskFailureMessage, buildVoiceStrongTaskActivity, () => new Date().toISOString(), { warn() {}, error() {} })
const record: any = { session: { id: 'session-A', chatScope: { roots: ['original-root'] } }, thread: { id: 'local-A', providerThreadId: 'canonical-A' } }
const active: any = { conversationId: 'canonical-A', localThreadId: 'local-A', sessionId: 'session-A', adapterSessionId: 'adapter-A', executionConfiguration: { model: 'openai-codex/gpt-6.3-astra', serviceTier: 'fast', effort: 'high', runtimeMode: 'approval-required', interactionMode: 'default', profile: 'default' } }
const events: any[] = [], inputs: any[] = [], narrations: any[] = [], completions: Array<(value: any) => void> = []
const service: any = new fixtureGlobal.ServiceFixture()
Object.assign(service, {
    activeCanonicalVoice: active, realtimeVoiceOwnerId: 42, canonicalVoiceStopPromise: null,
    queuedVoiceStrongRequests: new Map(), activeVoiceStrongTasks: new Map(), delegatedVoiceProviderItems: new Set(),
    state: { snapshot: {} }, mobileVoicePresence: { clearAdapter() {} }, canonicalVoiceCommitter: { flush: async () => {} },
    requireCanonicalTypedVoiceCommitter: () => ({ beginStop: async () => {} }),
    requireForegroundRoutes: () => ({ activeRoute: () => ({ surface_mode: 'voice', context_version: 1, attached_task_ids: [] }) }),
    canonicalVoiceSessions: { currentHandle: () => null },
    requireCanonicalVoiceSessions: () => ({ stopVoice: async () => {} }),
    requireCanonicalRealtimeAdapter: () => ({ appendTransientContext: async () => {}, close: async () => {} }),
    voiceContextVersion: () => 1, attachedTaskIds: () => [], broadcastRealtimeVoiceEvent() {},
    getSessionRuntimeCwd: () => '/original-root', readCanonicalVoiceContinuity: async () => ({ messages: [{ role: 'user', text: 'The historical task goal.' }] }),
    runtime: { runPrivateVoiceTask: (input: any) => { inputs.push(input); return new Promise(resolve => completions.push(resolve)) } },
    appendEvent: (_type: string, _at: string, event: any) => events.push(event),
    submitVoiceTaskNarration: async (...args: any[]) => { narrations.push(args) }, prepareVoicePrimaryWorker() {}
})
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }
const request = (providerItemId: string, text: string) => ({ adapterSessionId: 'adapter-A', conversationId: 'canonical-A', providerItemId, text })
service.routeVoiceStrongRequest(request('one', 'Run the original task.'))
await settle()
assert.equal(inputs.length, 1)
service.ensureReady = async () => {}
service.runtime.hasSession = () => true
service.runtime.configureSession = async () => { throw new Error('rejected') }
const config = { sessionId: 'session-A', threadId: 'local-A', model: 'openai-codex/other', effort: 'medium', codexServiceTier: 'ultrafast' }
await assert.rejects(service.updateSessionConfiguration(config), /rejected/)
assert.equal(active.executionConfiguration.serviceTier, 'fast')
service.runtime.configureSession = async () => {}
await service.updateSessionConfiguration(config)
assert.equal(active.executionConfiguration.serviceTier, 'ultrafast')
assert.equal(inputs[0].model, 'openai-codex/gpt-6.3-astra')
// Exercise the native composer boundary as well as delivery after the call ends.
const typedBody = method('    async sendRealtimeVoiceMessage(', '\n    private queueTypedVoiceResponse(')
const validators = method('function normalizeClientVoiceMessageCreatedAt(', 'function canonicalCatalogMessageCount(')
const typed = new Bun.Transpiler({ loader: 'ts' }).transformSync(`${validators}
class TypedFixture { ${typedBody} }
fixture.sendRealtimeVoiceMessage = TypedFixture.prototype.sendRealtimeVoiceMessage`)
const { ChatGptVoiceAccess } = await import('../src/main/assistant/voice/chatgpt-voice-access')
const voiceAccess = new ChatGptVoiceAccess()
new Function('fixture', 'normalizeInstructorRealtimeMessage', 'prepareAssistantPromptImages', 'createHash', 'foregroundRouteClaim', 'chatGptVoiceAccess', typed)(
    service, normalizeInstructorRealtimeMessage, prepareAssistantPromptImages, createHash, () => ({}), voiceAccess
)
const commits: any[] = [], context: any[] = []
service.requireConversationGateway = () => ({ commitMessage: async message => { commits.push(message) } })
service.realtimeVoiceRuntime = { appendContext: async messages => { context.push(...messages) } }
const adapter = service.requireCanonicalRealtimeAdapter()
service.requireCanonicalRealtimeAdapter = () => ({ ...adapter, deliverComposerResponse: async () => {} })
const path = fileURLToPath(new URL('../src/renderer/src/assets/branding/zyra-icon.png', import.meta.url))
const text = 'Then check its output.'
const attachments = { images: [{ path, name: 'diagram.png', mimeType: 'image/png' }],
    contextText: text + '\n\nAttached files (1):\n1. diagram.png [Image]' }
const input = { clientMessageId: 'two', clientMessageCreatedAt: new Date().toISOString(), text, attachments }
const desktop = { desktopAttachments: true }
await assert.rejects(service.sendRealtimeVoiceMessage(input, 42), /Enable ChatGPT voice/)
voiceAccess.setEnabled(true)
await assert.rejects(service.sendRealtimeVoiceMessage(input, 42), /desktop Voice/)
await assert.rejects(service.sendRealtimeVoiceMessage(input, 99, desktop), /Only the Zyra window/)
await assert.rejects(service.sendRealtimeVoiceMessage({ ...input, attachments: { ...attachments, images: [{ path: path + '.missing' }] } }, 42, desktop), /no longer available/)
assert.equal(commits.length, 0)
assert.equal((await service.sendRealtimeVoiceMessage(input, 42, desktop)).mode, 'strong-task')
assert.equal(commits[0].text, attachments.contextText)
assert.deepEqual(context, [{ role: 'user', text }])
await settle()
assert.equal(service.queuedVoiceStrongRequests.get('canonical-A').length, 1)
assert.match(inputs[0].prompt, /historical task goal/)
// Ending the call closes its audio route, but neither the task nor accepted follow-up is cancelled.
await service.stopCanonicalVoiceInternal('user_exit')
assert.equal(inputs[0].signal.aborted, false)
assert.equal(service.queuedVoiceStrongRequests.get('canonical-A').length, 1)
assert.equal(service.activeCanonicalVoice, null)
// Navigating/starting B must not change A's destination, model, cwd or scope.
record.session.chatScope = { roots: ['new-root'] }
service.activeCanonicalVoice = { ...active, conversationId: 'canonical-B', adapterSessionId: 'adapter-B', localThreadId: 'local-B' }
completions[0]({ text: 'Verified first result.' })
await settle()
assert.equal(inputs.length, 2, 'Accepted queued task starts even though original call ended')
assert.equal(inputs[1].model, 'openai-codex/other')
assert.equal(inputs[1].effort, 'medium')
assert.equal(inputs[0].serviceTier, 'fast')
assert.equal(inputs[1].serviceTier, 'ultrafast')
assert.equal(inputs[1].images[0].mimeType, 'image/png')
assert.equal(inputs[1].images[0].data, readFileSync(path).toString('base64'))
assert.match(inputs[1].prompt, /diagram\.png/)
assert.equal(inputs[1].taskRequest, 'Then check its output.')
assert.equal(inputs[1].cwd, '/original-root')
assert.deepEqual(inputs[1].filesystemScope, { roots: ['original-root'] })
completions[1]({ text: 'Verified second result.' })
await settle()
assert.equal(narrations.length, 0, 'A results never speak into B')
const completed = events.filter(event => event.activity?.payload?.status === 'completed')
assert.equal(completed.length, 2, 'Results are retained even without an active call')
assert.ok(completed.every(event => event.threadId === 'local-A'))
assert.equal(service.activeVoiceStrongTasks.size, 0)
assert.equal(service.queuedVoiceStrongRequests.size, 0)
console.log('PASS: real service methods preserve accepted tasks, queue, original destination/config/scope, completed results and cross-call narration isolation')
