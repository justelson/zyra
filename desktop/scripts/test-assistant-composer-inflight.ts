// bun scripts/test-assistant-composer-inflight.ts — synthetic renderer, no DOM or bridge.
import assert from 'node:assert/strict'
import { mock } from 'bun:test'
import { deriveAssistantComposerCapabilities } from '../src/renderer/src/pages/assistant/assistant-composer-capabilities'
import { createAssistantComposerHandlers } from '../src/renderer/src/pages/assistant/assistant-composer-handlers'
import { emptyAssistantComposerQueue } from '../src/renderer/src/pages/assistant/assistant-composer-queue-storage'

// Step the hook explicitly before and after acknowledgements, including two
// submissions from one render. Rerun effects to expose accidental redispatch.
const slots: any[] = []
let index = 0
const effects: (() => void)[] = []
function state(initial: any) {
    const i = index++
    if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial
    return [slots[i], (next: any) => { slots[i] = typeof next === 'function' ? next(slots[i]) : next }]
}
mock.module('react', () => ({
    useState: state, useRef: (current: unknown) => state({ current })[0],
    useCallback: (fn: Function) => fn, useMemo: (fn: Function) => fn(),
    useEffect: (effect: () => void) => effects.push(effect)
}))
mock.module('../src/renderer/src/pages/assistant/assistant-app-owner-state', () => ({
    registerAppQueueOwner() {}, appOwnerRevision() {}, stopAppTurn() {}
}))
const { useAssistantQueuedComposer } = await import('../src/renderer/src/pages/assistant/useAssistantQueuedComposer')
let saved = emptyAssistantComposerQueue()
const sent: string[] = []
for (const accepted of [false, true]) {
    Object.assign(globalThis, { window: new EventTarget() })
    slots.length = sent.length = 0
    saved = emptyAssistantComposerQueue()
    const first = Promise.withResolvers<boolean>()
    const opts = { runtimeMode: 'full-access', interactionMode: 'default', effort: 'medium', dispatchMode: 'immediate' } as const
    function render(selectedSessionId = 'a', latestTurnId: string | null = null) {
        index = effects.length = 0
        const result = useAssistantQueuedComposer({
            selectedSessionId, activeThreadId: `thread-${selectedSessionId}`,
            sessionStates: ['a', 'b'].map(sessionId => ({ sessionId, threadState: 'ready', latestTurnId,
                latestTurnState: 'completed', pendingApprovalCount: 0, pendingUserInputCount: 0 })),
            isAssistantBusy: false, isThreadWorking: false, commandPending: false, activeTurnId: null,
            busyMessageMode: 'queue', interruptTurn: async () => {},
            queueStorage: { read: () => saved, write: value => { saved = value } },
            dispatchPrompt: async (id, prompt, files, options) => {
                sent.push(`${id}:${prompt}:${files[0]?.content || ''}`)
                assert.equal(options.expectedThreadId, `thread-${id}`)
                return prompt === 'one' ? first.promise : true
            }
        })
        for (const effect of effects) effect()
        return result
    }
    const idle = render()
    const sending = idle.handleSendPrompt('one', [], opts)
    const file = { id: 'f', name: 'f', path: 'fixture', content: 'original', kind: 'file' as const }
    const queued = idle.handleSendPrompt('two', [file], opts)
    file.content = 'edited'
    assert.deepEqual(sent, ['a:one:'], 'second send must not race initial dispatch')
    assert.equal(await queued, true)
    const next = render()
    const noop = () => {}
    const handlers = createAssistantComposerHandlers({
        text: 'three', selectedModel: 'fixture/model', contextFiles: [], removingAttachmentIds: [], inlineMentionTags: [], isConnected: true,
        isSending: next.sendingComposerPrompt, isThinking: true, busyMessageMode: 'queue',
        textareaRef: { current: null }, onSend: next.handleSendPrompt, setText: noop,
        setContextFiles: noop, setInlineMentionTags: noop, setSentPromptHistory: noop,
        onBlockedSend: (message: string) => assert.fail(message)
    } as any)
    await Promise.all([handlers.handleSend(), handlers.handleSend()])
    assert.deepEqual(saved.entries.a.map(entry => entry.prompt), ['two', 'three'])
    assert.equal(await render('b').handleSendPrompt('other', [], opts), true)
    assert.deepEqual(sent, ['a:one:', 'b:other:'])
    first.resolve(accepted)
    assert.equal(await sending, accepted)
    render()
    if (accepted) {
        assert.deepEqual(sent, ['a:one:', 'b:other:'], 'wait for the acknowledged turn')
        render('a', 'turn-one')
    }
    await Bun.sleep(0)
    render('a', accepted ? 'turn-one' : null)
    assert.deepEqual(sent, ['a:one:', 'b:other:', 'a:two:original'])
    render('a', 'turn-two')
    await Bun.sleep(0)
    render('a', 'turn-two')
    assert.deepEqual(sent, ['a:one:', 'b:other:', 'a:two:original', 'a:three:'])
    assert.equal(saved.entries.a?.length || 0, 0)
}
const input = { mode: 'standard', disabled: false, isConnected: true, isSending: true,
    isThinking: false, allowEmptySubmit: false, hasContent: true } as const
assert.equal(deriveAssistantComposerCapabilities(input).sendDisabled, false)
assert.equal(deriveAssistantComposerCapabilities({ ...input, hasContent: false }).sendDisabled, true)
assert.equal(deriveAssistantComposerCapabilities({ ...input, isConnected: false }).sendDisabled, true)
console.log('Composer in-flight queue checks passed.')
