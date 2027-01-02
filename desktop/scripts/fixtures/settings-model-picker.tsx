import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { useSyncExternalStore } from 'react'
import { DEFAULT_ASSISTANT_TITLE_MODEL } from '@shared/assistant/title-generation'
import { getThemeDefinition } from '@/lib/settings-theme-catalog'
import { resolveThemeTokens } from '@/lib/settings-theme-semantics'
import { changeModelVisibility } from '@/lib/model-visibility'
import MemorySettings from '@/pages/settings/MemorySettings'
import { ProviderModelSettings } from '@/pages/settings/ProviderModelSettings'
import { SettingsPageTabs } from '@/pages/settings/SettingsPageTabs'
import { SettingsPageContainer } from '@/pages/settings/settings-layout'
import { invalidateSettingsModels } from '@/pages/settings/settings-model-catalog-cache'

const root = createRoot(document.getElementById('root')!)
const pin = 'openai-codex/gpt-6.3-astra'
const catalog = [
    { id: pin, label: 'GPT-6.3-Astra', contextWindow: 400000, auto_compact_token_limit: 350000 },
    { id: 'openai-codex/gpt-6.2-sol', label: 'GPT-6.2-Sol', contextWindow: 400000 },
    { id: DEFAULT_ASSISTANT_TITLE_MODEL, label: 'GPT-5.6 Luna', contextWindow: 280000 },
    { id: 'claude-code/sonnet', label: 'Claude Sonnet 5', contextWindow: 200000 },
    { id: 'anthropic/sonnet', label: 'Claude Sonnet 5', contextWindow: 200000 },
    { id: 'custom-studio/qwen', providerLabel: 'LM Studio', label: 'Qwen3 8B', contextWindow: 32000 },
    { id: 'opencode-harness/openai/gpt-mini', label: 'GPT Mini', description: 'OpenCode harness' },
    { id: 'opencode-harness/openai-codex/gpt-mini', label: 'GPT Mini', description: 'OpenCode harness' },
    { id: 'openai/pending', label: 'Pending', description: 'Transport support pending' },
    ...['muse', 'grok-build', 'antigravity'].map(provider => ({ id: provider + '/agent', label: 'Tools only' }))
]
const initialSettings = { assistantMemoryEnabled: true, assistantModelCompactionOverrides: {} as Record<string, number>,
    assistantTitleModel: DEFAULT_ASSISTANT_TITLE_MODEL, assistantTitleAutoRegenerate: true, assistantTitleAutoRegenerateTurns: 5, assistantDefaultModel: pin }
let settings = initialSettings
let preference = pin
let models = catalog
let failSave = false, failRead = false, failCatalog = false
let writes: string[] = []
let phase = 'idle', jobError = '', failedStatus = false, checked = 0, updated = 0
const listeners = new Set<() => void>()
let publish: (event: unknown) => void
Object.assign(window, {
    fixtureSettings: () => ({
        settings: useSyncExternalStore(fn => { listeners.add(fn); return () => { listeners.delete(fn) } }, () => settings),
        updateSettings: async (patch: Partial<typeof settings>) => {
            writes.push(...Object.keys(patch)); settings = { ...settings, ...patch }; listeners.forEach(fn => fn())
        }
    }),
    devscope: {
        assistant: {
            listModels: async () => failCatalog ? { success: false, error: 'Catalog offline' } : { success: true, models },
            onEvent: (fn: typeof publish) => { publish = fn; return () => {} }
        },
        memory: {
            getModelPreference: async () => failRead ? { success: false, error: 'Could not read memory model.' } : { success: true, preference },
            setModelPreference: async (next: string) => {
                writes.push(next)
                if (failSave) return { success: false, error: 'Could not save memory model.' }
                preference = next
                return { success: true, preference }
            },
            getJobStatus: async () => failedStatus ? { success: false, error: 'Status could not be read.' } : { success: true, status: {
                phase, queued: phase === 'waiting' ? 1 : 0, lastError: jobError || null, lastCheckedAt: checked || null, lastSuccessAt: updated || null
            } }
        }
    }
})
function check(ok: unknown, message: string) { if (!ok) throw Error(message) }
const wait = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms))
const button = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
const memory = () => button('Memory processing model')
const title = () => button('Chat title model')
const compaction = () => button('Customize models')
const search = () => document.querySelector<HTMLInputElement>('input[role=combobox]')!
const list = () => document.querySelector<HTMLElement>('[role=listbox]')!
const chooser = () => document.querySelector<HTMLElement>('[data-model-chooser][role=dialog]')!
const tabs = () => [...chooser().querySelectorAll<HTMLButtonElement>('[role=tab]')]
const options = () => [...document.querySelectorAll<HTMLElement>('[role=option]')]
const selected = () => options().filter(row => row.getAttribute('aria-selected') === 'true')
async function click(node: HTMLElement) { check(node, 'Expected click target'); node.click(); await wait() }
async function key(key: string, node: HTMLElement = document.activeElement as HTMLElement) {
    node.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); await wait()
}
async function type(text: string) {
    if (!search()) await click(button('Search models'))
    check(document.activeElement === search() && search().getAttribute('aria-label') && search().getAttribute('aria-controls') === list().id, 'Labeled search controls the list')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search(), text)
    search().dispatchEvent(new Event('input', { bubbles: true })); await wait()
}
let generation = 0
async function mount(titles = false, saved = pin, patch: Partial<typeof initialSettings> = {}) {
    preference = saved; settings = { ...initialSettings, ...patch }; writes = []
    invalidateSettingsModels()
    root.render(<MemoryRouter key={++generation} initialEntries={[titles ? '/settings/providers/models' : '/settings/assistant/memory']}>
        <main className="settings-content-scrollbar h-full min-w-0 overflow-y-auto">
            {titles ? <SettingsPageContainer title="Providers" navigation={<SettingsPageTabs family="providers" />}><ProviderModelSettings /></SettingsPageContainer> : <MemorySettings />}
        </main>
    </MemoryRouter>)
    await wait(65); await document.fonts.ready
}
function checkBounds() {
    const box = chooser().getBoundingClientRect()
    const main = document.querySelector('main')!
    check(box.top >= 0 && box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight && list().clientHeight > 35, `Picker bounds: ${JSON.stringify(box)}`)
    check(main.scrollWidth <= main.clientWidth && list().scrollWidth <= list().clientWidth, 'No horizontal overflow')
}
function checkSelection(label: string) {
    check(selected().length === 1 && selected()[0].textContent!.includes(label) && list().querySelectorAll('svg.lucide-check').length === 1, `One check on ${label}`)
}
async function show(scene: string, theme: string, width: number) {
    const light = theme === 'light'
    const tokens = resolveThemeTokens(getThemeDefinition(light ? 'notion-light' : 'notion').tokens)
    for (const [key, value] of Object.entries(tokens)) document.documentElement.style.setProperty('--color-' + key.replace(/[A-Z]/g, char => '-' + char.toLowerCase()), value)
    document.documentElement.className = theme; document.body.className = light ? 'light' : ''; document.documentElement.style.colorScheme = theme
    await mount(scene === 'titles', scene === 'memory-follow' ? 'auto' : pin)
    check(innerWidth === width, `Requested ${width}, got ${innerWidth}×${innerHeight} @${devicePixelRatio}`)
    const trigger = scene === 'titles' ? title() : scene === 'compaction' ? compaction() : memory()
    await click(trigger); checkBounds()
    const triggerBox = trigger.getBoundingClientRect(), menu = chooser().getBoundingClientRect()
    check(menu.top >= triggerBox.bottom && menu.top - triggerBox.bottom <= 6, 'Use space below to keep the setting visible')
    check(menu.width === 304 && getComputedStyle(chooser()).padding === '7px' && getComputedStyle(chooser()).borderRadius === '14px', `Prompt input panel geometry ${menu.width}, ${getComputedStyle(chooser()).padding}, ${getComputedStyle(chooser()).borderRadius}`)
    check(triggerBox.height === 28 && trigger.getAttribute('aria-controls') === chooser().id && !trigger.closest('[data-zyra-part="settings.row"]')?.querySelector('p'), 'Compact model trigger without extra description lines')
    check(options().every(row => row.offsetHeight === 36 && row.scrollHeight === row.clientHeight) && !search(), 'Single-line prompt input rows with search collapsed')
    check(tabs().filter(tab => tab.ariaSelected === 'true').length === 1 && tabs()[0].title === 'ChatGPT', 'Same provider tab and count strip as composer')
    if (scene === 'compaction') check(!selected().length && options().length === 3 && tabs().reduce((sum, tab) => sum + Number(tab.lastElementChild?.textContent), 0) === 6, 'Only eligible models; no placeholder or check')
    else checkSelection(scene === 'titles' ? 'GPT-5.6 Luna' : scene === 'memory-follow' ? 'Follow chat provider' : 'GPT-6.3-Astra')
    check(!writes.length, 'Opening settings never writes preferences')
}
async function exercise() {
    await mount(); await click(memory())
    check(!!document.querySelector('[role=tablist][aria-label=Providers]') && !!button('Search models') && !search(), 'Open the prompt input’s provider tabs with search collapsed')
    check(!/Current|Automatic \(recommended\)|Use Zyra’s preferred/.test(list().innerText) && list().innerText.includes('Follow chat provider'), 'Single-line provider-follow choice, no second selection or explanatory paragraph')
    checkSelection('GPT-6.3-Astra')
    check(document.activeElement === list() && tabs().length === 5 && options().length === 4, 'Only the selected provider plus Follow; focus starts on the list')
    check(!tabs().some(tab => ['muse', 'grok-build', 'antigravity', 'openai'].includes(tab.dataset.providerId!)), 'Hide unsupported background routes')
    await key('ArrowRight')
    check(tabs()[1].ariaSelected === 'true' && document.activeElement === tabs()[1] && options()[1].dataset.modelId === 'claude-code/sonnet', 'Keyboard switches providers')
    await key('ArrowRight')
    check(tabs()[2].ariaSelected === 'true' && options()[1].dataset.modelId === 'anthropic/sonnet' && !writes.length, 'Same model name on the other Claude route; tab changes do not save')
    await click(tabs()[0]); checkSelection('GPT-6.3-Astra')
    await key('/', tabs()[0]); check(!!search(), 'Slash opens search from the tab strip')
    await type('studio qwen'); check(options().length === 1 && list().innerText.includes('LM Studio'), 'Named custom provider and model search')
    await key('Enter'); check(preference === 'custom-studio/qwen' && document.activeElement === memory(), 'Enter saves full ID and restores focus after saving')
    await click(memory()); await type('nothing matches'); await key('Enter')
    check(!options().length && !!list() && writes.length === 1, 'Empty results have no Enter action')
    await click(chooser().querySelector<HTMLButtonElement>('[role=tabpanel] button')!); check(document.activeElement === search() && !search().value, 'Clear returns to search')
    await key('Home'); await key('Enter'); check(preference === 'auto' && memory().textContent!.includes('Follow chat provider'), 'Follow writes auto')
    await click(memory()); await type('claude sonnet'); check(options().length === 2 && list().querySelectorAll('img').length === 2, 'Claude API and subscription remain distinct')
    await key('ArrowDown'); check(search().getAttribute('aria-activedescendant') === options()[1].id, 'Arrow navigation follows visible rows')
    await key('Enter'); check(preference === 'anthropic/sonnet', 'Same model label, exact API route')
    await click(memory()); await type('gpt mini'); check(options().length === 2 && options()[0].innerText.includes('OpenAI API') && options()[1].innerText.includes('ChatGPT'), 'Disambiguate nested routes even in one group')
    await key('Escape'); check(!list() && document.activeElement === memory(), 'Escape returns to trigger')
    await key('ArrowDown', memory()); check(!search() && tabs()[2].ariaSelected === 'true', 'Keyboard open resets query and returns to the saved provider')
    await click(tabs().find(tab => tab.title === 'OpenCode')!)
    await key('ArrowDown', tabs().find(tab => tab.title === 'OpenCode')!); await key('End'); await key('ArrowUp'); await key('ArrowDown'); await key('Enter'); check(preference === 'opencode-harness/openai-codex/gpt-mini', 'Full nested ID round trips')
    check(memory().textContent!.includes('GPT Mini · ChatGPT'), 'Trigger retains the selected route')
    console.log('PASS: selection, grouped search, keyboard, clear, focus, custom labels and nested routes')

    await mount(false, 'muse/agent'); await click(memory()); checkSelection('muse/agent')
    check(selected()[0].matches(':disabled'), 'Saved tool-only agent is not offered for reuse')
    await key('Enter'); check(!writes.length && !!list(), 'Missing preference never silently reselects')
    await key('ArrowDown'); await key('Enter'); check(preference === 'auto', 'Can recover a stale pin')
    failSave = true; await click(memory()); await type('astra'); await key('Enter'); failSave = false
    check(memory().textContent!.includes('Follow chat provider') && document.body.innerText.includes('Could not save'), 'Failed memory save restores the previous choice')
    failRead = true; await mount(); failRead = false
    check(memory().disabled && !memory().textContent!.includes('Follow chat provider'), 'A failed preference read never invents a selection')
    await mount(false, pin, { assistantMemoryEnabled: false }); await click(memory()); check(memory().disabled && !list(), 'Disabled memory picker stays closed')
    const status = () => document.querySelector('[data-memory-status]')?.textContent
    check(status() === 'Off', 'Memory switch overrides earlier job metadata')
    const refresh = async (expected: string) => {
        document.dispatchEvent(new Event('visibilitychange')); await wait()
        check(status() === expected, `Expected ${expected}, got ${status()}`)
    }
    await mount(); check(status() === 'Idle', 'Never-checked work stays idle')
    checked = updated = 1000; await refresh('Updated')
    checked = 2000; await refresh('Checked · no update')
    phase = 'running'; await refresh('Updating…')
    phase = 'waiting'; await refresh('Waiting')
    jobError = 'Check the memory model.'; await refresh('Waiting after error')
    phase = 'error'; await refresh('Update failed')
    await click(button('Memory update status'))
    const tooltip = document.querySelector('[role="tooltip"]')
    check(tooltip?.textContent?.includes(jobError) && tooltip.id === button('Memory update status').getAttribute('aria-describedby'), `Job failure help: ${tooltip?.textContent}`)
    phase = 'offline'; await refresh('Offline')
    failedStatus = true; await refresh('Status unavailable')
    failedStatus = false; phase = 'idle'; jobError = ''; checked = updated = 0; await refresh('Idle')
    console.log('PASS: memory off, idle, running, waiting, failure, retries, successful/no-op checks, stale metadata, offline and recovery')
    failCatalog = true; await mount(); failCatalog = false
    check(compaction().disabled && memory().textContent!.includes(pin), 'Catalog failure retains the pinned ID')
    publish({ event: { type: 'models.updated', payload: { models: catalog } } }); await wait()
    check(!compaction().disabled && memory().textContent!.includes('GPT-6.3-Astra') && !document.body.innerText.includes('Could not load models'), 'Host catalog recovers without replacing the preference')
    console.log('PASS: unavailable pin recovery, disabled, read/save failures and refreshed catalog')

    changeModelVisibility(pin, false)
    await mount(true, pin, { assistantTitleModel: 'grok-build/agent' }); await click(title()); checkSelection('grok-build/agent')
    check(selected()[0].matches(':disabled') && !/Tools only|Pending|Astra/.test(list().innerText), 'Titles exclude unsupported and hidden models')
    await type('claude subscription'); await key('Enter')
    check(settings.assistantTitleModel === 'claude-code/sonnet' && writes.join() === 'assistantTitleModel', 'Subscription selection writes only the title model')
    await click(title()); await type('sonnet'); checkSelection('Claude Sonnet 5')
    await click(selected()[0]); check(settings.assistantTitleModel === 'claude-code/sonnet' && !list(), 'Clicking checked model preserves the subscription ID')
    await key('/', title()); check(search().value === '', 'Slash opens search directly from the trigger')
    await type('luna'); check(options().length === 1 && options()[0].ariaLabel?.includes('Default for titles') && !list().innerText.includes('Default for titles'), 'Exact title default appears once with contextual detail only')
    await key('Enter'); check(settings.assistantTitleModel === DEFAULT_ASSISTANT_TITLE_MODEL, 'Explicitly restore title default')
    changeModelVisibility(pin, true)
    await mount(true, pin, { assistantTitleModel: '' }); await click(title()); checkSelection('GPT-5.6 Luna')
    check(!writes.length && !/Same as chat|Provider default|New chats/.test(document.body.innerText), 'Empty title value reflects host default without writing')
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); await wait(); check(!list(), 'Dismiss on outside click')
    console.log('PASS: title default, unavailable/hidden routes, no chat preference updates')

    await mount(); await click(compaction()); check(!selected().length && !list().innerText.includes('Add a model limit'), 'Action has no selected or empty option')
    await key('Enter'); check(!writes.length, 'Enter without an active add target does nothing')
    await type('astra'); await key('Enter'); check(settings.assistantModelCompactionOverrides[pin] === 350000, 'Catalog threshold saved for the exact model')
    await click(compaction()); check(!/Astra|GPT Mini/.test(list().innerText), 'Already customized and unknown-capacity models are absent')
    publish({ event: { type: 'models.updated', payload: { models: [catalog[0]] } } }); await wait()
    check(!list() && compaction().disabled && writes.join() === 'assistantModelCompactionOverrides', 'No eligible models closes and disables the picker')
    await mount(); await click(compaction()); await type('claude api'); await click(options()[0])
    check(document.querySelector('select[aria-label="Claude Sonnet 5 · Claude API compaction limit"]'), 'Applied compaction override keeps provider identity')
    await click(compaction()); await type('sonnet'); check(options().length === 1 && list().innerText.includes('Claude subscription'), 'Only the other route is still eligible')
    console.log('PASS: compaction add only, catalog threshold, provider disambiguation and exhausted catalog')

    models = [...Array.from({ length: 28 }, (_, i) => ({ id: `openai-codex/test-${i}`, label: `Test ${i}`, contextWindow: 200000 })), ...catalog, catalog[0]]
    await mount(); await click(memory()); checkSelection('GPT-6.3-Astra')
    const row = selected()[0].getBoundingClientRect(), panel = list().getBoundingClientRect()
    check(row.bottom <= panel.bottom && row.top >= panel.top && list().scrollTop > 0, 'Reveal the saved model in long catalogs')
    await type('qwen'); await click(button('Close model search'))
    check(!search() && document.activeElement === button('Search models') && list().scrollTop > 0, 'Closing search restores the original tab, scroll and focus')
    list().focus(); await key('Home'); check(list().scrollTop === 0, 'Keyboard scrolls only the results')
    await key('Tab'); check(!list(), 'Tab dismisses the popup')
    models = catalog
}
async function compact() {
    await mount(false, 'custom-missing/' + 'long'.repeat(50))
    memory().scrollIntoView({ block: 'end' }); await wait(); await click(memory()); checkBounds()
    await type('Luna'); checkBounds()
    const bottom = chooser().getBoundingClientRect().bottom
    check(Math.abs(memory().getBoundingClientRect().top - bottom - 5) < 1, 'Small filtered list remains anchored above trigger')
    await key('Escape')
    await mount(false, pin, { assistantModelCompactionOverrides: { ['custom-missing/' + 'long'.repeat(50)]: 82000 } })
    await click(compaction()); checkBounds()
}
Object.assign(window, { pickers: { exercise, show, compact } })
