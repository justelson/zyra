import { AssistantWorkStatus } from '../../src/renderer/src/pages/assistant/AssistantWorkStatus'
import { ComposerSendButton } from '../../src/renderer/src/pages/assistant/ComposerSendButton'
import { createRoot } from 'react-dom/client'
import { useRef } from 'react'
import { useAssistantComposerPlacementMotion } from '../../src/renderer/src/pages/assistant/useAssistantComposerPlacementMotion'
import { flushSync } from 'react-dom'
import { SettingsProvider, loadSettings } from '../../src/renderer/src/lib/settings'
import { applyAppearanceMotionRate } from '../../src/renderer/src/lib/settings-motion'
import { useAssistantComposerController } from '../../src/renderer/src/pages/assistant/useAssistantComposerController'
import { useComposerConfigurationSequence } from '../../src/renderer/src/pages/assistant/useComposerConfigurationSequence'
import { ComposerFooterControls } from '../../src/renderer/src/pages/assistant/AssistantComposerSections'
import { rememberComposerChoices } from '../../src/renderer/src/pages/assistant/assistant-remembered-choices'
import type { AssistantModelInfo } from '../../src/shared/assistant/contracts'

checkSettingsDefaults()
function checkSettingsDefaults() {
    if (loadSettings({}).assistantBusyMessageMode !== 'steer' || loadSettings({ assistantBusyMessageMode: 'invalid' }).assistantBusyMessageMode !== 'steer') throw Error('missing/invalid busy preferences must default to Steer')
    if (loadSettings({ assistantBusyMessageMode: 'queue' }).assistantBusyMessageMode !== 'queue' || loadSettings({ assistantBusyMessageMode: 'force' }).assistantBusyMessageMode !== 'queue') throw Error('explicit Queue and legacy migration must be preserved')
}
const root = createRoot(document.getElementById('root')!)
const check = (value: unknown, message: string) => { if (!value) throw new Error(message) }
const sleep = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms))
const wait = async (condition: () => boolean, label: string) => {
    const end = performance.now() + 3000
    while (!condition() && performance.now() < end) await sleep()
    check(condition(), label)
}
const first = 'openai-codex/unreleased-model-999'
const second = 'opencode-harness/new-provider/future-model'
const unknown = 'opencode-harness/new-provider/no-metadata'
let models: AssistantModelInfo[] = [
    { id: first, label: 'Future model', supportedEfforts: ['low', 'high', 'max', 'variant:ultra', 'variant:persistent'], serviceTiers: ['fast', 'ultrafast'] },
    { id: second, label: 'Native variants', supportedEfforts: ['none', 'variant:Deep%20mode'] },
    { id: unknown, label: 'Metadata unavailable', reasoningStatus: 'unknown' },
]
let working = false
let stopped = 0
let defaults = true
let activeModel = first
let activeEffort: any = 'high'
let sessionId = 'reasoning-fixture'
let connected = true
let selecting = false, requestId = 0, snapshotSequence = 0
const confirmations: Array<(sequence: number) => void> = []
const confirmConfiguration = () => new Promise<number>(resolve => confirmations.push(resolve))
let threadId: string | undefined
let mode: 'approval-required' | 'edits-only' = 'approval-required'
let centered = false
let latestTurnSpeed: boolean | 'ultrafast' | undefined
let controller!: ReturnType<typeof useAssistantComposerController>
const sent: any[] = []
;(window as any).devscope = {
    preferences: { get: async () => ({ success: true, snapshot: { revision: 0, desktopLegacyMigrationComplete: true, settings: {} } }), onChanged: () => () => {}, update: async () => ({ success: true }) },
    secrets: { migrateLegacyHostedAiKeys: async () => ({ success: false }) },
}
rememberComposerChoices({ model: first, effort: 'high', runtimeMode: 'approval-required' })
// Use the actual composer menu after a saved chat's selection is confirmed.
async function checkMotionRate() {
    const target = document.body.appendChild(document.createElement('div'))
    const animation = target.animate([{ opacity: 0 }, { opacity: 1 }], 5000)
    const read = target.getAnimations.bind(target)
    let scans = 0
    target.getAnimations = options => { scans++; return read(options) }
    let reset = applyAppearanceMotionRate(1.5)
    try {
        check(animation.playbackRate === 1.5, 'custom speed updates existing animations')
        target.dispatchEvent(new Event('transitionrun'))
        await Promise.resolve()
        check(scans === 1, 'custom speed tracks new transitions')
        reset()
        reset = applyAppearanceMotionRate(1)
        check(animation.playbackRate === 1, 'normal speed resets active animations')
        target.dispatchEvent(new Event('transitionrun'))
        target.dispatchEvent(new Event('animationstart'))
        await Promise.resolve()
        check(scans === 1, 'normal speed avoids layout scans for new animations')
    } finally {
        reset()
        animation.cancel()
        target.remove()
    }
}

async function checkPermissionPicker() {
    const bridge = (window as any).devscope
    const prior = bridge.assistant
    const calls: [string, string | undefined][] = []
    bridge.assistant = { ...prior, permissionCommands: async (id: string, forgetId?: string) => {
        calls.push([id, forgetId])
        return forgetId ? [] : [{ id: 'saved-command', command: 'npm run test:unit' }]
    } }
    try {
        const trigger = document.querySelector<HTMLButtonElement>('.assistant-composer-footer-access-control')!
        check(trigger && !trigger.disabled, 'saved chat can open permissions before the worker finishes connecting')
        flushSync(() => trigger.click())
        await wait(() => Boolean(document.querySelector('[aria-label="Permission mode"] [role="menuitem"]')), 'remembered command is available')
        const items = [...document.querySelectorAll<HTMLButtonElement>('[aria-label="Permission mode"] [role="menuitemradio"]')]
        check(items.map(item => item.textContent).join('|') === 'Supervised|Auto review|Edits only|Full access', 'only the four permission choices are offered')
        const hint = document.querySelector<HTMLElement>('[data-permission-info]')!
        for (const item of items) {
            item.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
            await sleep()
            check(hint.getBoundingClientRect().height <= 17 && hint.scrollWidth <= hint.clientWidth + 1, 'one line of permission help without clipping')
        }
        check(controller.selectedRuntimeMode === 'edits-only', 'previewing a permission does not select it')
        document.querySelector<HTMLButtonElement>('[aria-label="Permission mode"] [role="menuitem"]')!.click()
        const forget = '[aria-label="Forget approval for npm run test:unit"]'
        await wait(() => Boolean(document.querySelector(forget)), 'show the exact approved command')
        document.querySelector<HTMLButtonElement>(forget)!.click()
        await wait(() => calls.length === 2 && Boolean(document.querySelector('[aria-label="Permission mode"]')), 'forget returns to modes when no approvals remain')
        check(calls.every(([id]) => id === 'speed-thread') && calls[1]?.[1] === 'saved-command', 'revoke only in the active conversation')
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        await wait(() => trigger.getAttribute('aria-expanded') === 'false', 'Escape closes the menu')
    } finally {
        bridge.assistant = prior
    }
}

function Fixture() {
    const sequence = useComposerConfigurationSequence(sessionId, threadId ?? null, requestId, selecting, confirmConfiguration)
    const configurationLoading = sequence === null || snapshotSequence < sequence
    const pane = useRef<HTMLDivElement>(null)
    useAssistantComposerPlacementMotion(pane, centered ? 'center' : 'bottom', sessionId)
    controller = useAssistantComposerController({ sessionId, configurationThreadId: threadId, useSettingsDefaults: defaults, configurationLoading,
        disabled: false, isConnected: connected, isSending: false, isThinking: working, onStop: () => { stopped++ },
        activeModel, activeEffort, activeFastModeEnabled: latestTurnSpeed, runtimeMode: mode, modelOptions: models,
        onSend: async (_text, _files, options) => { sent.push(options); return true },
    })
    return <div ref={pane} style={{ padding: 24, marginTop: centered ? 40 : 220, boxSizing: 'border-box', width: 'min(100%, 650px)' }}>
        <textarea ref={controller.textareaRef} value={controller.text} onChange={event => controller.setText(event.target.value)} />
        <ComposerFooterControls {...controller as any} placement="bottom" permissionContext={controller.configurationThreadId}
            permissionLocked={controller.capabilities.controlsLocked} fastModeEnabled={controller.effectiveSpeed} serviceTiers={controller.selectedModelMetadata?.serviceTiers} />
        <ComposerSendButton disabled={controller.capabilities.sendDisabled || Boolean(controller.selectionUnavailableReason)}
            isConnected isThinking={working} canSend={controller.capabilities.canSend}
            onStop={() => { stopped++ }} onSend={() => void controller.handleSend()} />
        <p role="status">{controller.selectionUnavailableReason}</p>
    </div>
}
const render = () => flushSync(() => root.render(<SettingsProvider><Fixture /></SettingsProvider>))
function checkModelSummary(expected: string) {
    const trigger = document.querySelector('.assistant-composer-footer-model-summary')?.closest('button')
    check(trigger?.getAttribute('aria-label') === expected && trigger.title === expected,
        `model trigger announces and shows the same saved values: ${expected}`)
}
;(window as any).verifyReasoning = (async () => {
    await checkMotionRate()
    render(); await wait(() => controller.selectedEffort === 'high', 'initial choice remains exact')
    flushSync(() => controller.setSelectedModel(second))
    await wait(() => controller.selectedEffort === 'default' && !controller.selectionUnavailableReason, 'model switch defaults without inventing an effort')
    flushSync(() => controller.setSelectedEffort('variant:Deep%20mode'))
    flushSync(() => controller.setSelectedModel(first))
    await wait(() => controller.selectedEffort === 'high', 'first model restores its own saved effort')
    flushSync(() => controller.setSelectedModel(second))
    await wait(() => controller.selectedEffort === 'variant:Deep%20mode', 'native choice restores by provider/model')
    checkModelSummary('Native variants (OpenCode), Deep mode reasoning')
    flushSync(() => { controller.setText('fixture'); controller.setShowTraitsDropdown(true) })
    await wait(() => document.body.textContent?.includes('Deep mode') === true, 'opaque ID renders its native label')
    await controller.handleSend()
    check(sent[0]?.effort === 'variant:Deep%20mode' && sent[0]?.model === second, 'actual send preserves native selection')
    // Existing explicit values survive a catalog refresh and expose recovery.
    defaults = false
    activeModel = second
    activeEffort = 'variant:Deep%20mode'
    models = models.map(model => model.id === second ? { ...model, supportedEfforts: [] } : model)
    render()
    await wait(() => Boolean(controller.selectionUnavailableReason), 'removed option is visible instead of silently rewritten')
    checkModelSummary('Native variants (OpenCode), Deep mode reasoning (unavailable)')
    await wait(() => Array.from(document.querySelectorAll('button')).some(button => button.textContent === 'Use provider default'), 'one-option catalog still exposes recovery')
    Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent === 'Use provider default')!.click()
    await wait(() => controller.selectedEffort === 'default' && !controller.selectionUnavailableReason, 'recovery makes sending available')
    flushSync(() => controller.setSelectedModel(unknown))
    await wait(() => controller.selectedEffort === 'default' && !controller.selectionUnavailableReason, 'unknown metadata never means off or blocks sending')
    checkModelSummary('Metadata unavailable (OpenCode)')
    flushSync(() => controller.setText('default fixture'))
    await controller.handleSend()
    check(sent.at(-1)?.effort === 'default', 'unknown model sends the explicit provider-default choice')
    working = true; render()
    await wait(() => controller.busyMessageMode === 'steer', 'fresh settings default to steering')
    flushSync(() => controller.setText('steer while working'))
    const send = document.querySelector<HTMLButtonElement>('[aria-label="Send"]')!
    check(send && !document.querySelector('[aria-label="Stop current turn"]'), 'draft replaces Stop with Send during active work')
    send.click()
    await wait(() => sent.at(-1)?.dispatchMode === 'steer', 'primary button submits actual steering dispatch')
    check(stopped === 0, 'steering never invokes Stop')
    await wait(() => Boolean(document.querySelector('[aria-label="Stop current turn"]')), 'empty draft restores Stop')
    document.querySelector<HTMLButtonElement>('[aria-label="Stop current turn"]')!.click()
    check(stopped === 1, 'empty working composer still stops the turn')
    working = false
    activeModel = first
    activeEffort = 'high'
    sessionId = 'speed-fixture'
    latestTurnSpeed = undefined
    render()
    await wait(() => controller.selectedModel === first, 'fresh speed fixture selects the eligible model')
    flushSync(() => controller.setShowTraitsDropdown(true))
    const chooseSpeed = async (label: string, speed: boolean | 'ultrafast') => {
        flushSync(() => controller.setShowTraitsDropdown(true))
        const findSpeed = () => document.querySelector<HTMLButtonElement>('button[aria-label^="Response speed:"]')
        await wait(() => Boolean(findSpeed()), 'response speed control is offered in the composer')
        for (let step = 0; step < 3 && controller.fastModeEnabled !== speed; step++) {
            flushSync(() => findSpeed()!.click())
        }
        await wait(() => controller.fastModeEnabled === speed && Boolean(findSpeed()?.ariaLabel?.startsWith(`Response speed: ${label}.`)), `${label} is selected and shown`)
    }
    await chooseSpeed('Ultra Fast', 'ultrafast')
    latestTurnSpeed = false
    render(); await sleep()
    check(controller.effectiveSpeed === 'ultrafast', 'late Standard turn history must not reset Ultra Fast for the next message')
    connected = false; render(); await sleep()
    connected = true; render(); await sleep()
    check(controller.effectiveSpeed === 'ultrafast', 'reconnect must retain the chosen tier')
    flushSync(() => controller.setText('ultrafast after reconnect'))
    await controller.handleSend()
    check(sent.at(-1)?.serviceTier === 'ultrafast', 'send uses the retained Ultra Fast tier')
    await chooseSpeed('Fast', true)
    latestTurnSpeed = 'ultrafast'; render(); await sleep()
    check(controller.effectiveSpeed === true, 'an older Ultra Fast turn cannot overwrite a newer Fast selection')
    flushSync(() => controller.setText('fast after history update'))
    await controller.handleSend()
    check(sent.at(-1)?.serviceTier === 'fast', 'send uses the retained Fast tier')
    sessionId = 'different-speed-fixture'; latestTurnSpeed = false
    render(); await wait(() => controller.fastModeEnabled === false, 'a different chat does not inherit this local choice')
    sessionId = 'speed-fixture'; render()
    await wait(() => controller.effectiveSpeed === true, 'reopening a chat restores its saved speed over turn history')
    await chooseSpeed('Standard', false)
    latestTurnSpeed = true; render(); await sleep()
    check(controller.effectiveSpeed === false, 'a late Fast turn cannot re-enable speed after selecting Standard')
    connected = false; threadId = 'speed-thread'; selecting = true; render()
    check(document.querySelector('[aria-label="Loading chat settings"]') && !document.querySelector('.assistant-composer-footer-access-control, .assistant-composer-footer-model-summary'), 'no stale permissions or model while waiting for configuration')
    const hidden = () => controller.configurationLoading && !document.querySelector('.assistant-composer-footer-access-control, .assistant-composer-footer-model-summary, button[title^="Future model ("], button[aria-label^="Future model ("]')
    check(hidden(), 'a pending visit cannot reveal the previous model in a tooltip or accessible name')
    selecting = false; render(); await sleep()
    check(hidden(), 'a populated shell cannot release the loading indicator')
    requestId++; threadId = 'other-thread'; render(); await sleep()
    requestId++; threadId = 'speed-thread'; render(); await sleep()
    confirmations[0](0); confirmations[1](0); await sleep()
    check(hidden(), 'late replies from earlier visits cannot release the new selection')
    confirmations[2](12); snapshotSequence = 11; render(); await sleep()
    check(hidden(), 'confirmation ahead of the renderer cannot expose stale settings')
    activeModel = first; activeEffort = 'high'; mode = 'edits-only'; latestTurnSpeed = 'ultrafast'; snapshotSequence = 12; render()
    check(!controller.configurationLoading && controller.effectiveSpeed === 'ultrafast' && controller.selectedRuntimeMode === mode && controller.selectedModel === first, 'first visible controls use confirmed settings together')
    checkModelSummary('Future model (ChatGPT), High reasoning, Ultra Fast speed')
    const completeCatalog = models
    models = models.map(m => m.id === first ? { ...m, serviceTiers: undefined } : m)
    render(); await sleep()
    check(controller.effectiveSpeed === 'ultrafast', 'partial attach cannot silently downgrade the confirmed tier')
    checkModelSummary('Future model (ChatGPT), High reasoning, Ultra Fast speed')
    flushSync(() => controller.setShowTraitsDropdown(true))
    await wait(() => Boolean(document.querySelector('button[aria-label^="Response speed: Ultra Fast"]')), 'the confirmed speed stays in the picker while metadata loads')
    flushSync(() => controller.setShowTraitsDropdown(false))
    models = models.map(m => m.id === first ? { ...m, serviceTiers: [] } : m)
    render(); await sleep()
    check(controller.effectiveSpeed === false, 'explicitly empty catalog tiers remove unavailable speed')
    models = completeCatalog
    render(); await sleep()
    await checkPermissionPicker()
    activeModel = unknown; activeEffort = 'default'; mode = 'edits-only'
    render()
    const readyBeforeConnection = controller.selectedModel === unknown && controller.selectedRuntimeMode === mode && controller.selectedEffort === 'default'
    threadId = undefined; defaults = true; centered = true; sessionId = ''
    activeModel = first; activeEffort = 'high'; mode = 'approval-required'; render()
    const pane = document.querySelector('textarea')!.parentElement!
    const motion = pane.getAnimations()[0]
    sessionId = 'committed-draft'; render()
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
        check(motion?.effect?.getTiming().duration === 460 && pane.getAnimations()[0] === motion, 'New Chat keeps the original 460ms motion through ID assignment')
    }
    threadId = 'new-chat-thread'; render(); await sleep()
    confirmations.at(-1)!(snapshotSequence); await sleep()
    latestTurnSpeed = true; controller.setFastModeEnabled(true); await sleep()
    centered = false; defaults = false; render()
    check(!controller.configurationLoading && controller.effectiveSpeed === true && controller.selectedModel === first, 'first send preserves confirmed draft model and speed without a loading frame')
    threadId = undefined; defaults = true; sessionId = 'other-history'; render()
    check(!pane.getAnimations().length, 'opening saved history does not animate from the previous chat')
    const rect = pane.getBoundingClientRect.bind(pane)
    let paneReads = 0
    pane.getBoundingClientRect = () => { paneReads++; return rect() }
    sessionId = 'second-history'; render()
    render()
    check(paneReads === 0, 'switching between docked chats does not force synchronous placement measurements')
    pane.getBoundingClientRect = rect
    check(readyBeforeConnection, 'known thread settings appear without waiting for a connection')
    const trigger = document.querySelector('.assistant-composer-footer-model-summary')!.closest('button')!
    check(trigger.querySelector('.assistant-composer-footer-model-label') && trigger.querySelector('svg') && trigger.querySelector('.font-semibold'), 'provider, model, effort and chevron share one trigger')
    connected = true; defaults = true
    models = [...models, ...['fast', 'ultrafast'].map(speed => ({id: `${second}-${speed}`, label: `Native variants ${speed}`, supportedEfforts: []}))]
    render()
    flushSync(() => { controller.setSelectedModel(second); controller.setShowTraitsDropdown(true) })
    const speedButton = () => document.querySelector<HTMLButtonElement>('button[aria-label^="Response speed:"]')!
    await wait(() => Boolean(speedButton()), 'OpenCode exposes the common speed control')
    const summary = () => document.querySelector<HTMLElement>('.assistant-composer-footer-model-summary')!
    const initialWidth = summary().getBoundingClientRect().width
    for (const [suffix, label] of [['-fast', 'Fast'], ['-ultrafast', 'Ultra Fast'], ['', 'Standard']]) {
        speedButton().click()
        await wait(() => controller.selectedModel === second + suffix && !!speedButton()?.ariaLabel?.startsWith(`Response speed: ${label}.`), `OpenCode switches to ${label}`)
        checkModelSummary(`Native variants (OpenCode), ${label} speed`)
        check(summary().getBoundingClientRect().width === initialWidth, 'bolt does not move model text')
        check(controller.filteredModelOptions.filter(model => model.id.startsWith(second)).length === 1, 'speed routes share a single model row')
        flushSync(() => controller.setText(`Route ${label}`))
        await controller.handleSend()
        check(sent.at(-1)?.model === second + suffix && !sent.at(-1)?.serviceTier, 'OpenCode sends the exact route without a Codex tier')
        flushSync(() => controller.setShowTraitsDropdown(true))
    }
    models = [...models, ...Array.from({ length: 18 }, (_, i) => ({id: `opencode-harness/test/example-${i}`, label: `Example ${i}`}))]
    render()
    document.querySelector<HTMLButtonElement>('[aria-label="Choose model"]')!.click()
    await sleep(350)
    const chooser = document.querySelector<HTMLElement>('[data-model-chooser]')!
    const list = chooser.querySelector<HTMLElement>('.assistant-chat-scrollbar')!
    const height = chooser.getBoundingClientRect().height
    check(![...chooser.querySelectorAll('button')].some(item => item.textContent === 'Fast'), 'no inline Fast button')
    list.scrollTop = 130
    const previousScroll = list.scrollTop
    check(previousScroll > 0, 'long catalog is scrollable')
    const tabs = Array.from(chooser.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
    const chatGPT = tabs.find(tab => tab.textContent?.includes('ChatGPT'))!
    const openCode = tabs.find(tab => tab.textContent?.includes('OpenCode'))!
    flushSync(() => chatGPT.click())
    check(list.textContent?.includes('Future model') && !list.textContent?.includes('Native variants'), 'ChatGPT tab shows only its models')
    flushSync(() => openCode.click())
    check(list.scrollTop === previousScroll, 'OpenCode tab restores scroll')
    flushSync(() => chooser.querySelector<HTMLButtonElement>('button[aria-label="Search models"]')!.click())
    const query = chooser.querySelector<HTMLInputElement>('input[role="combobox"]')!
    const typeQuery = (text: string) => flushSync(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(query, text)
        query.dispatchEvent(new Event('input', { bubbles: true }))
    })
    typeQuery('Future model')
    check(list.textContent?.includes('Future model'), 'global search includes models from the inactive tab')
    typeQuery('no_such_model')
    await sleep(290)
    check(list.textContent?.includes('No models found') && height > 200 && chooser.getBoundingClientRect().height === height, 'empty search retains full picker size')
    chooser.querySelector<HTMLButtonElement>('[aria-label="Close model search"]')!.click()
    await sleep(300)
    check(chooser.getBoundingClientRect().height === height && list.textContent?.includes('Native variants'), 'closing search restores models without resizing')
    check(Math.abs(list.scrollTop - previousScroll) < 1, 'closing search restores the previous scroll position')
    chooser.querySelector<HTMLButtonElement>('[aria-label="Back to effort"]')!.click()
    await sleep(280)
    flushSync(() => { controller.setSelectedModel(first); controller.setShowTraitsDropdown(true) })
    await sleep(350)
    flushSync(() => controller.setSelectedEffort('high'))
    const toggle = document.querySelector<HTMLButtonElement>('[aria-label="Persistent mode"]')!
    const slider = document.querySelector<HTMLInputElement>('.zyra-effort-slider')!
    check(toggle && slider.max === '4', 'Persistent is separate from the effort range')
    flushSync(() => toggle.click())
    check(controller.selectedEffort === 'variant:persistent' && slider.disabled && slider.style.getPropertyValue('--zyra-effort-progress') === '100%', 'Persistent overrides the full slider')
    flushSync(() => toggle.click())
    check(controller.selectedEffort === 'high' && !slider.disabled, 'toggle restores the previous effort')
    return ['OpenCode bolt routes, stable summary, full-size picker and empty search recovery', 'New Chat motion survives handoff and known settings render before connection', 'working draft sends steer, empty draft stops, fresh settings default to steer', 'future models/native variants, per-model restore, exact submission, refresh invalidation/recovery, unknown capabilities', 'composer speed choices survive late history, reconnect and chat reopening; sends retain the chosen tier']
})()

;(window as any).showNativeChoices = async () => {
    defaults = true; working = false; models = models.map(model => model.id.startsWith(second) ? { ...model, supportedEfforts: ['none', 'variant:Deep%20mode'] } : model)
    render(); flushSync(() => { controller.setSelectedModel(second); controller.setSelectedEffort('variant:Deep%20mode'); controller.setText('A message for the current task'); controller.setShowTraitsDropdown(true) })
    await sleep(350)
    document.querySelector<HTMLButtonElement>('button[aria-label^="Response speed:"]')!.click()
    await sleep(280)
    check(controller.selectedEffort === 'variant:Deep%20mode' && controller.selectedModel === second + '-fast', 'Fast preserves compatible reasoning effort')
}

;(window as any).showPersistent = async () => {
    flushSync(() => { controller.setSelectedModel(first); controller.setShowTraitsDropdown(true) })
    await sleep(350)
    flushSync(() => controller.setSelectedEffort('variant:persistent'))
    const node = document.body.appendChild(document.createElement('div'))
    node.style.cssText = 'position:absolute;bottom:8px;right:16px'
    createRoot(node).render(<AssistantWorkStatus label="Compacting context" startedAt={new Date(Date.now() - 7320000).toISOString()} />)
    await sleep(300)
}
