import { useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { ComposerFooterControls } from '../../src/renderer/src/pages/assistant/AssistantComposerSections'
import { AssistantTimeline } from '../../src/renderer/src/pages/assistant/AssistantTimeline'
import { buildAssistantTurnUsageIndex } from '../../src/renderer/src/pages/assistant/assistant-turn-usage-index'
import type { AssistantMessage, AssistantUpdateChatMemoryInput } from '../../src/shared/assistant/contracts'

const root = createRoot(document.getElementById('root')!)
const chats: AssistantUpdateChatMemoryInput[] = [
    { sessionId: 'existing', threadId: 'existing-thread' }, { sessionId: 'draft', threadId: 'draft-thread' }
]
const writes: AssistantUpdateChatMemoryInput[] = []
let selected = 0, reject = false
let resume: (() => void) | undefined
const fixture = window as any
fixture.master = true
fixture.devscope = { assistant: { updateChatMemory: async (input: AssistantUpdateChatMemoryInput) => {
    writes.push(input)
    if (reject) return { success: false, error: 'Synthetic rejection' }
    if (writes.length === 1) await new Promise<void>(resolve => { resume = resolve })
    Object.assign(chats.find(chat => chat.threadId === input.threadId)!, input)
    render()
    return { success: true }
} } }
const at = '2026-11-03T11:20:00.000Z'
const question: AssistantMessage = { role: 'user', id: 'question', turnId: 'first', text: 'How did you fit the labels?', timelineSequence: 1, createdAt: at, updatedAt: at, streaming: false }
const answer: AssistantMessage = { role: 'assistant', id: 'answer', turnId: 'first', phase: 'final_answer', text: 'I kept the toolbar compact and moved the labels below it.', timelineSequence: 2, createdAt: at, updatedAt: at, streaming: false }
const sources = [
    { path: 'projects/layout.md', lineStart: 5, lineEnd: 7, note: 'Keep the toolbar compact.' },
    { path: 'design/desktop/interaction-and-accessibility-guidelines.md', lineStart: 32, lineEnd: 32, note: 'Use visible labels for navigation.' }
]
const usage = buildAssistantTurnUsageIndex([answer], [], { sessionId: 'existing', threadId: chats[0].threadId, model: 'fixture/model', latestTurn: {
    id: 'first', state: 'completed', requestedAt: at, startedAt: at, completedAt: at, assistantMessageId: answer.id, memorySources: sources
} }).get('first')!
let messages: AssistantMessage[] = [answer]
const turnIndex = new Map([[usage.id, usage]])
let loaded = new Map<string, typeof usage>()
const noop = () => undefined
function Chat() {
    const [open, setOpen] = useState(false)
    const anchor = useRef<HTMLDivElement>(null), dropdown = useRef<HTMLDivElement>(null), list = useRef<HTMLDivElement>(null)
    const chat = chats[selected]
    return <main style={{ margin: '0 auto', maxWidth: 680, padding: 20 }}>
        {selected === 0 && <div id="answer" style={{height: 340}}>
            <AssistantTimeline windowKey="fixture" threadId={chat.threadId} messages={messages} activities={[]} turnUsageById={loaded} />
        </div>}
        <section className="rounded-2xl border border-[var(--surface-divider)] bg-[var(--surface-floating)] p-3" style={{ position: 'absolute', left: 'max(18px, 50% - 320px)', right: 'max(18px, 50% - 320px)', bottom: selected === 0 ? 24 : '48%' }}>
            <div className="mb-5 px-1 text-sm text-sparkle-text-secondary">Ask Zyra</div>
            <div className="flex">
                <ComposerFooterControls placement={selected === 0 ? 'bottom' : 'center'} permissionContext={chat.threadId} chatMemory={{ ...chat }}
                    traitsDropdownRef={anchor} showTraitsDropdown={open} setShowTraitsDropdown={setOpen} modelDropdownRef={dropdown}
                    showModelDropdown={false} setShowModelDropdown={noop} modelListRef={list} modelsError={null} activeModelIndex={0}
                    modelQuery="" setModelQuery={noop} setActiveModelIndex={noop} selectedModel="openai-codex/test" selectedModelLabel="Studio"
                    filteredModelOptions={[{ id: 'openai-codex/test', label: 'Studio' }]} latestModelId={null} setSelectedModel={noop}
                    EFFORT_OPTIONS={['low', 'medium', 'high']} EFFORT_LABELS={{ medium: 'Medium' }} selectedEffort="medium" setSelectedEffort={noop}
                    selectedRuntimeMode="approval-required" setSelectedRuntimeMode={noop} displayedProfile="default"
                    selectedInteractionMode="default" setSelectedInteractionMode={noop} fastModeEnabled={false} setFastModeEnabled={noop} />
            </div>
        </section>
    </main>
}
function render() { flushSync(() => root.render(<Chat />)) }
function selectChat(index: number) {
    const moved = selected !== index
    selected = index
    render()
    // The fixture jumps between bottom and center without resizing the anchor.
    // Notify the open overlay after layout, even when reduced motion removes transition events.
    if (moved) window.dispatchEvent(new Event('resize'))
}
const wait = (ms = 60) => new Promise(resolve => setTimeout(resolve, ms))
const check = (ok: unknown, reason: string) => { if (!ok) throw Error(reason) }
const switches = () => Array.from(document.querySelectorAll<HTMLButtonElement>('[role="switch"]'))
const state = () => switches().map(el => el.getAttribute('aria-checked')).join(',')
function geometry() {
    for (const el of switches()) {
        const b = el.getBoundingClientRect()
        check(b.left >= 0 && b.right <= innerWidth && b.top > 0 && b.bottom <= innerHeight && b.height >= 28 && el.contains(document.elementFromPoint(b.left + 8, b.top + 12)), `clipped switch: ${JSON.stringify(b)}`)
    }
    check(document.documentElement.scrollWidth <= innerWidth, 'horizontal overflow')
}
fixture.verify = async () => {
    render()
    await wait(220)
    check(document.querySelector('#answer [data-assistant-message-role="assistant"]') && !document.querySelector('#answer summary'), 'initially uncited response')
    loaded = new Map([[usage.id, { ...usage, threadId: 'another-thread' }]]); render(); await wait()
    check(!document.querySelector('#answer summary'), 'foreign thread metadata')
    loaded = new Map([[usage.id, { ...usage, id: 'different', assistantMessageId: 'not-this-answer' }]]); render(); await wait()
    check(!document.querySelector('#answer summary'), 'unrelated usage alias')
    loaded = new Map([[usage.id, { ...usage, assistantMessageId: 'not-yet-loaded' }]]); render(); await wait()
    check(!document.querySelector('#answer summary'), 'explicit response ID conflicts with the visible partial turn')
    loaded = new Map([[usage.id, { ...usage, state: 'running', completedAt: null }]]); render(); await wait()
    check(!document.querySelector('#answer summary'), 'turn still running')
    loaded = new Map([['original-turn', { ...usage, id: 'original-turn' }]]); render(); await wait(200)
    check(document.querySelector('#answer summary'), 'late turn metadata missed a mounted virtual response')
    loaded = turnIndex
    // Turn grouping uses user prompts as task boundaries; adjacent assistant
    // messages without a prompt are treated as narration within the same task.
    messages = [question, answer,
        { ...question, id: 'follow-up', turnId: 'second', text: 'And on mobile?', timelineSequence: 3 },
        { ...answer, id: 'second', turnId: 'second', text: 'The labels wrap.', timelineSequence: 4 }]
    render(); await wait(220)
    const rows = Array.from(document.querySelectorAll('#answer [data-assistant-timeline-row-id]'), item => ({
        id: item.id, kind: item.getAttribute('data-assistant-timeline-row-kind'), sources: Boolean(item.querySelector('summary'))
    }))
    check(rows.some(row => row.id === 'assistant-message-answer' && row.sources)
        && rows.some(row => row.id === 'assistant-message-second' && !row.sources), `source ownership: ${JSON.stringify(rows)}`)
    messages = [answer]; render(); await wait()
    const trigger = document.querySelector<HTMLElement>('.assistant-composer-footer-model-summary')!.closest('button')!
    check(trigger.getAttribute('aria-label')?.includes('Chat memory'), 'memory controls undiscoverable from keyboard')
    trigger.click()
    // The drawer mounts before its animation frames enable hit testing.
    const deadline = performance.now() + 3000
    while (true) {
        const drawer = document.querySelector('[data-composer-controls-motion]')
        const style = drawer && getComputedStyle(drawer)
        if (style?.pointerEvents === 'auto' && style.opacity === '1') break
        check(performance.now() < deadline, 'memory controls did not become interactive')
        await wait(16)
    }
    check(switches().map(b => b.textContent).join(',') === 'Use saved memory,Learn from this chat' && state() === 'true,true', 'missing or incorrect switches')
    geometry()
    switches()[0].click()
    await wait()
    check(state() === 'false,true' && switches()[0].getAttribute('aria-busy') === 'true', 'pending state')
    selectChat(1); await wait(300)
    check(state() === 'true,true', 'pending choice crossed chats')
    geometry()
    resume!(); await wait()
    check(state() === 'true,true', 'late completion crossed chats')
    switches()[1].click(); await wait()
    check(state() === 'true,false' && JSON.stringify(writes) === JSON.stringify(chats), 'wrong fields or draft owner')
    geometry()
    reject = true; switches()[0].click(); await wait()
    check(state() === 'true,false' && document.querySelector('[role="alert"]'), 'error/rollback')
    reject = false; selectChat(0); await wait(300)
    check(state() === 'false,true', 'wrong existing chat state')
    const summary = document.querySelector<HTMLElement>('#answer summary')!
    check(summary.textContent === 'Memory sources' && !summary.parentElement!.hasAttribute('open'), 'source ownership/default disclosure')
    summary.click(); await wait()
    check(summary.parentElement!.innerText.includes('projects/layout.md:5–7') && summary.parentElement!.innerText.includes('guidelines.md:32') && !summary.parentElement!.querySelector('a'), 'relative ranges or inert text')
    summary.click(); check(!summary.parentElement!.hasAttribute('open'), 'collapse')
    summary.click(); geometry()
}
fixture.review = async (draft: boolean, enabled: boolean) => {
    fixture.master = enabled; selectChat(draft ? 1 : 0); await wait(360)
    geometry()
    if (!enabled) {
        const count = writes.length
        switches().forEach(b => b.click())
        check(switches().every(b => b.disabled) && state() === 'false,false' && writes.length === count && document.body.innerText.includes('Memory is off in Settings.'), 'global veto')
    } else check(state() === (draft ? 'true,false' : 'false,true'), 'saved choice not restored')
}
