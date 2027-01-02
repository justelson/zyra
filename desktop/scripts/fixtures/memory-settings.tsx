import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import { getThemeDefinition } from '@/lib/settings-theme-catalog'
import { resolveThemeTokens } from '@/lib/settings-theme-semantics'
import MemorySettings from '@/pages/settings/MemorySettings'
import { findAllSettingsSearchMatches } from '@/pages/settings/settings-search'
import type { ZyraMemoryApi } from '@shared/contracts/memory-contracts'

const root = createRoot(document.getElementById('root')!)
const memory = (window as Window & { fixtureMemory?: ZyraMemoryApi }).fixtureMemory!
const catalog = [
    { id: 'openai-codex/gpt-5.6-luna', label: 'GPT-5.6 Luna', contextWindow: 280000 },
    { id: 'anthropic/sonnet', label: 'Claude Sonnet 5', contextWindow: 200000 },
    { id: 'openai/pending', label: 'Unavailable model', description: 'Transport support pending' }
]
let copied = ''
Object.assign(window, {
    fixtureSettings: () => {
        const [settings, updateSettings] = useState({ assistantMemoryEnabled: true, assistantModelCompactionOverrides: {} })
        return { settings, updateSettings: (patch: Partial<typeof settings>) => updateSettings({ ...settings, ...patch }) }
    },
    devscope: { memory, assistant: { listModels: async () => ({ success: true, models: catalog }) },
        copyToClipboard: async (value: string) => { copied = value; return { success: true } } }
})
const wait = (ms = 35) => new Promise(resolve => setTimeout(resolve, ms))
const get = <T extends HTMLElement = HTMLElement,>(selector: string) => document.querySelector<T>(selector)!
const button = (label: string) => get<HTMLButtonElement>(`button[aria-label="${label}"]`)
const named = (text: string) => Array.from(document.querySelectorAll('button')).find(node => node.innerText === text)!
const tools = () => button('Learn from tool-assisted chats')
const quota = () => get<HTMLInputElement>('input[aria-label="Low quota threshold in percent"]')
const processing = () => button('Memory processing model')
const consolidation = () => button('Memory consolidation model')
const dialog = () => get<HTMLDialogElement>('dialog[open]')
const confirmDelete = () => get<HTMLButtonElement>('dialog[open] footer button:last-child')
function check(ok: unknown, message: string) { if (!ok) throw new Error(message) }
async function until(check: () => boolean, message: string) {
    for (let i = 0; i < 100; i++) { if (check()) return; await wait(20) }
    throw new Error(`${message}: ${document.body.innerText.slice(0, 500)}`)
}
async function click(node: HTMLElement) {
    check(node, 'Missing click target')
    node.focus({ preventScroll: true }); node.click(); await wait()
}
async function key(key: string, shiftKey = false) {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true })); await wait()
}
async function input(value: string, field = quota()) {
    field.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true })); await wait()
}
function bounds(node: HTMLElement) {
    const box = node.getBoundingClientRect()
    check(box.width && box.height && box.left >= 0 && box.right <= innerWidth + 1 && box.top >= 0 && box.bottom <= innerHeight + 1,
        `Outside ${innerWidth}×${innerHeight}: ${node.tagName} ${JSON.stringify(box)}`)
    const main = get('main')
    check(main.scrollWidth <= main.clientWidth, `Horizontal overflow: ${main.scrollWidth} > ${main.clientWidth}`)
}
let generation = 0
async function mount() {
    const path = '/settings/assistant/memory'
    root.render(<MemoryRouter key={++generation} initialEntries={[path]}>
        <main className="settings-content-scrollbar h-full min-w-0 overflow-y-auto">
            <Routes><Route path={path} element={<MemorySettings />} /><Route path={`${path}/inspect`} element={<MemorySettings view="inspect" />} /></Routes>
        </main>
    </MemoryRouter>)
    await wait(60)
    await until(() => !!tools() && !processing().disabled, 'Loading Settings')
    await document.fonts.ready
}
async function exercise() {
    await mount()
    check(tools().ariaChecked === 'false', `Default opt-out: ${tools().ariaChecked}`)
    check(quota().value === '25', `Default quota: ${quota().value}`)
    const disclosure = consolidation().closest('details')!
    check(!disclosure.open && !consolidation().checkVisibility({ opacityProperty: true }),
        `Disclosure open=${disclosure.open} height=${disclosure.offsetHeight} opacity=${getComputedStyle(disclosure, '::details-content').opacity}`)
    await until(() => get('[data-memory-status]').textContent === 'Paused · low quota', 'Low-quota status from the host')
    check(processing().offsetHeight === 28, 'Compact processing model')
    check(findAllSettingsSearchMatches('consolidation model')[0]?.destination.to === '/settings/assistant/memory', 'Model search destination')
    check(findAllSettingsSearchMatches('delete saved memory')[0]?.destination.to.endsWith('/memory/inspect'), 'Delete search destination')
    await click(button('Enable memory'))
    check(tools().disabled && quota().disabled && processing().disabled && consolidation().disabled && get('[data-memory-status]').textContent === 'Off', 'Global switch gates policy')
    await click(button('Enable memory'))
    await click(tools())
    await until(() => tools().ariaChecked === 'true', 'Tool opt-in saved')
    await click(button('About Low quota threshold'))
    check(get('[role=tooltip]').textContent?.includes('provider reports'), 'Known quota help')
    await input('101'); check(quota().ariaInvalid === 'true', 'Invalid quota feedback')
    await key('Escape'); check(quota().value === '25', 'Escape discards the draft')
    await input('35')
    // The offscreen, non-focusable WebContents does not dispatch native focusout.
    quota().dispatchEvent(new FocusEvent('focusout', { bubbles: true })); await wait()
    await until(() => quota().value === '35' && !quota().readOnly, 'Blur saves the threshold')
    const blurred = await memory.getPolicy()
    check(blurred.success && blurred.policy.minRemainingPercent === 35, `Blur persists through the preload: ${JSON.stringify(blurred)}`)
    await input('0'); await key('Enter')
    await until(() => quota().value === '0' && !quota().readOnly, 'Zero disables quota')
    const stored = await memory.getPolicy()
    check(stored.success && stored.policy.minRemainingPercent === 0, 'Enter persists zero without relying on focus loss')
    await click(get('summary')); await wait(240)
    check(consolidation().textContent?.includes('Same as processing model'), 'Default consolidation follows the processing model')
    await click(consolidation())
    check(!get('[data-provider-id=openai]') && get('[role=listbox]'), 'Real picker excludes unsupported routes')
    await click(get('[data-provider-id=anthropic]'))
    await click(get('[data-model-id="anthropic/sonnet"]'))
    await until(() => !!consolidation().textContent?.includes('Claude Sonnet'), 'Pinned consolidation')
    check(processing().textContent?.includes('Follow chat provider'), 'Consolidation is independent')
    await click(consolidation()); await click(get('[data-model-id=""]'))
    await until(() => !!consolidation().textContent?.includes('Same as processing model'), 'Restore auto')
    await click(consolidation()); await click(get('[data-provider-id=anthropic]')); await click(get('[data-model-id="anthropic/sonnet"]'))
    await until(() => !!consolidation().textContent?.includes('Claude Sonnet'), 'Re-pin consolidation')
    console.log('PASS: opt-in, global gating, whole percentages, zero, provider help, Settings search and independent model selection')
}
async function rejectedSave() {
    await click(tools())
    await until(() => !!get('[role=alert]'), 'Save failure')
    check(tools().ariaChecked === 'true', 'Failed save keeps authoritative opt-in')
}
async function show(theme: string, width: number) {
    const light = theme === 'light'
    const tokens = resolveThemeTokens(getThemeDefinition(light ? 'notion-light' : 'notion').tokens)
    for (const [key, value] of Object.entries(tokens)) document.documentElement.style.setProperty('--color-' + key.replace(/[A-Z]/g, char => '-' + char.toLowerCase()), value)
    document.documentElement.className = theme; document.body.className = light ? 'light' : ''; document.documentElement.style.colorScheme = theme
    await mount()
    check(innerWidth === width && tools().ariaChecked === 'true' && quota().value === '0', 'Policy survives remount')
    bounds(processing()); bounds(tools()); bounds(quota())
    check(quota().offsetWidth <= 90, 'Quota control stays compact')
}
async function picker() {
    await click(get('summary')); await wait(250)
    consolidation().scrollIntoView({ block: 'nearest' }); await wait()
    check(consolidation().textContent?.includes('Claude Sonnet'), 'Pin survives remount')
    await click(consolidation()); bounds(get('[data-model-chooser]'))
    check(get('[data-model-id="anthropic/sonnet"]').ariaSelected === 'true', 'Exact provider pin')
}
async function inspect() {
    await key('Escape')
    await click(get('a[href$="/inspect"]'))
    await until(() => !!get('pre'), 'Read memory on navigation')
    get('main').scrollTop = 0; await wait(100)
    check(Array.from(document.querySelectorAll('h3')).slice(0, 5).map(h => h.innerText).join('|') === 'About you|Preferences|Projects|Decisions|Recent memories', 'Five human-readable headings')
    check(!get('section').innerText.includes('Raw only') && get('pre').innerText.includes('Raw only') && !get('pre img'), 'Unknown text only in inert raw file')
    check(get('li').textContent === 'You teach cartography.', 'Readable content')
    check(get('section').innerText.includes('/studio/Orchard Atlas') && !get('section').innerText.includes('rollout_summaries/') && get('pre').innerText.includes('rollout_summaries/atlas.md'), 'Project scope is visible, raw source markers stay in the file')
    const select = get<HTMLSelectElement>('select[aria-label="Memory layer"]')
    select.value = 'MEMORY'; select.dispatchEvent(new Event('change', { bubbles: true })); await wait()
    check(get('pre').textContent?.startsWith('# Garden handbook'), 'Select raw layer')
    await click(button('Copy MEMORY path'))
    check(copied.endsWith('MEMORY.md'), 'Copy fixture path')
    select.value = 'memory_summary'; select.dispatchEvent(new Event('change', { bubbles: true })); await wait()
    bounds(named('Delete saved memory')); bounds(get('li'))
}
async function notes() {
    const field = () => get<HTMLInputElement>('input[aria-label="Memory note"]')
    await until(() => !!named('Update'), 'Read saved note')
    named('Remember this').scrollIntoView({ block: 'center' })
    await click(named('Remember this')); await input('Use the triangle legend.', field()); bounds(field())
    await click(named('Save'))
    await until(() => document.body.innerText.includes('Use the triangle legend.'), 'Remember note')
    await click(named('Update')); check(field().value === 'Use the triangle legend.', 'Edit the right note')
    await input('Use the rectangle legend.', field()); await click(named('Save'))
    await until(() => document.body.innerText.includes('Use the rectangle legend.'), 'Update note')
    await click(named('Forget')); await key('Escape'); check(!named('Forget note'), 'Cancel forget')
    await click(named('Forget')); await click(named('Forget note'))
    await until(() => !document.body.innerText.includes('rectangle legend'), 'Forget note')
    const result = await memory.listSavedNotes()
    check(result.success && result.notes.length === 1 && result.notes[0].text.includes('synthetic map'), 'Unrelated note survives')
    get('main').scrollTop = 0; await wait(100)
}
async function confirm() {
    await click(named('Delete saved memory')); bounds(dialog())
    check(dialog().matches(':modal') && document.activeElement === named('Cancel'), 'Native modal starts on Cancel')
    const copy = document.getElementById(dialog().getAttribute('aria-describedby')!)!.textContent!
    check(copy.includes('asked it to remember') && copy.includes('histories stay intact') && copy.includes('past messages'), 'Explicit, history and replay effects')
    await key('Tab', true); check(document.activeElement === confirmDelete(), 'Wrap Shift+Tab')
    await key('Tab'); check(document.activeElement === named('Cancel'), 'Wrap Tab')
}
async function cancel() {
    await key('Escape'); check(!dialog() && document.activeElement === named('Delete saved memory'), 'Escape restores focus')
    await confirm(); await click(named('Cancel')); check(!dialog(), 'Cancel closes')
}
async function remove() {
    await confirm(); await click(confirmDelete())
    await until(() => !!get('dialog [role=alert]'), 'Show the action failure')
    check(dialog() && !document.body.innerText.includes('Invalid memory state') && get('pre'), 'Keep the dialog and layers on failure')
    await click(confirmDelete()); await click(confirmDelete())
    check(dialog().ariaBusy === 'true', 'Pending destructive action')
    await until(() => !dialog() && document.body.innerText.includes('Fixture read failed'), 'Failed post-clear refresh')
    check(!get('pre') && !document.body.innerText.includes('cartography') && document.body.innerText.includes('Saved memory deleted'), 'No deleted content survives a failed refresh')
}
async function recover() {
    await click(button('Refresh saved memory'))
    await until(() => document.body.innerText.includes('No memory layers were found'), 'Refresh empty')
    await click(get('a[href$="/memory"]'))
    await until(() => !!tools(), 'Back to settings')
    await click(get('a[href$="/inspect"]'))
    await until(() => document.body.innerText.includes('No memory layers were found'), 'Reopen empty')
    check(!get('pre') && !document.body.innerText.includes('cartography'), 'No stale cache on re-entry')
}
Object.assign(window, { memoryChecks: { exercise, rejectedSave, show, picker, inspect, notes, confirm, cancel, remove, recover } })
