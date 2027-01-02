import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import type { ClaudeLimit, ModelProviderConnection } from '@shared/onboarding/contracts'
import ProvidersSettings from '@/pages/settings/ProvidersSettings'

const check = (ok: unknown, message: string) => { if (!ok) throw new Error(message) }
const get = (selector: string) => document.querySelector<HTMLElement>(selector)
const section = () => get('section[aria-label="Claude subscription"]')
const row = (name: string) => get(`[data-claude-window="${name}"]`)
const text = (name: string) => row(name)?.innerText || ''
const refresh = '[aria-label="Refresh Claude limits"]'
const warning = 'button[aria-label="About extra usage charges"]'
const click = async (selector: string) => act(async () => {
    const button = get(selector)
    check(button && !button.matches(':disabled'), `Expected enabled ${selector}`)
    button!.click()
})
const wait = async (ready: () => unknown, description: string) => {
    for (let i = 0; i < 80 && !ready(); i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)) })
    check(ready(), description)
}

const now = Date.now(), hour = 3600000
const base: ClaudeLimit = { window: 'five_hour', status: 'allowed', utilization: 0.375, resetsAt: now + hour, observedAt: now - hour, overage: false }
const reports: ClaudeLimit[] = [
    { ...base, window: 'seven_day_opus', status: 'rejected', utilization: undefined, resetsAt: now + 42 * hour },
    { ...base, window: 'seven_day', status: 'allowed_warning', utilization: 0.86, resetsAt: now + 54 * hour },
    { ...base, window: 'seven_day_sonnet', observedAt: now - 2 * hour, utilization: 0, resetsAt: now + 54 * hour },
    base,
    { ...base, window: 'overage', utilization: undefined, resetsAt: undefined, overage: true }
]
const claude = (claudeLimits?: ClaudeLimit[]): ModelProviderConnection => ({ provider: 'claude-code', label: 'Claude subscription', model: 'claude-code/sonnet', verified: true, claudeLimits })
const api = { ...claude([base]), provider: 'anthropic' }
const chat = { id: 'fixture', alias: 'Personal', enabled: true, state: 'ready', primary: true, plan: 'plus', usage: {
    updatedAt: new Date(now).toISOString(), primary: { usedPercent: 25, windowSeconds: 18000, resetAt: new Date(now + hour).toISOString() }, secondary: null
} }
let providers: ModelProviderConnection[] = [api, claude(reports)]
let withChat = false, fail = false, reads = 0, chatReads = 0
let hold: Promise<void> | undefined, chatHold: Promise<void> | undefined
const onboarding = {
    async listModelProviders() {
        reads++
        const connections = providers
        await hold
        return fail ? { success: false, error: 'private diagnostic' } : { success: true, connections }
    },
    async getChatGptAccounts() {
        chatReads++
        await chatHold
        return { success: true, pool: { accounts: withChat ? [chat] : [], policy: { strategy: 'balanced', accountMode: 'all', accountIds: [] } } }
    }
}
const assistant = { getAccountOverview: async () => ({ success: true, overview: { rateLimitsByLimitId: {}, resetCredits: [] } }) }
Object.assign(window, { IS_REACT_ACT_ENVIRONMENT: true, devscope: { onboarding, assistant } })
const root = createRoot(document.querySelector('main')!)
let visit = 0
async function open() {
    const before = reads
    await act(async () => root.render(<MemoryRouter key={++visit} initialEntries={['/settings/providers/limits']}><ProvidersSettings view="limits" /></MemoryRouter>))
    await wait(() => reads === before + 1, 'Opening Limits reads listModelProviders once')
}

async function run() {
    let release!: () => void
    chatHold = new Promise(resolve => { release = resolve })
    await open()
    check(section() && get('[data-chatgpt-limits-loading]'), 'Claude does not wait for ChatGPT')
    await act(async () => { chatHold = undefined; release() })
    check(!get('[data-chatgpt-limits-loading]') && !get('[data-chatgpt-usage-account]'), 'Claude alone has no ChatGPT account rows')
    check(section()?.innerText.includes('Last reported') && section()?.innerText.includes('not live'), 'Snapshot origin is visible')
    check(text('five_hour').includes('37.5% used') && text('five_hour').includes('Allowed'), 'Known usage is a ratio')
    check(text('seven_day').includes('86%') && text('seven_day').includes('warning'), 'Warning distinct from a limit reached')
    check(text('seven_day_sonnet').includes('0% used') && text('seven_day_sonnet').includes('Sonnet'), 'Zero is known')
    check(text('seven_day_opus').includes('Limit reached') && !text('seven_day_opus').includes('%'), 'Rejected does not imply a percentage')
    check(text('overage').includes('Reset time unavailable') && !section()?.innerText.includes('charges'), 'Unknown reset without a separate billing banner')
    check(row('overage')?.querySelector('h3 ' + warning) && section()?.querySelectorAll(warning).length === 1, 'One warning button beside Extra usage')
    await click(warning)
    check(get('[role=tooltip]')?.innerText.includes('Additional charges may apply') && get(warning)?.getAttribute('aria-describedby') === get('[role=tooltip]')?.id, 'Click exposes the reported overage explanation')
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    check(!get('[role=tooltip]'), 'Dismiss the charge explanation')
    providers = [claude([{ ...base, overage: true }])]
    await click(refresh)
    check(row('five_hour')?.querySelector(warning), 'An overage flag without a separate window stays with its report')
    providers = [claude(reports)]
    await click(refresh)
    for (const [name, ts] of [['five_hour', base.resetsAt!], ['seven_day_sonnet', now - 2 * hour]] as const) {
        check(row(name)?.querySelector(`time[datetime="${new Date(ts).toISOString()}"]`), 'Window times use the reported milliseconds')
    }
    await click('[data-claude-window="five_hour"] button')
    check(text('five_hour').includes('62.5% left') && text('seven_day_sonnet').includes('100% left'), 'Known usage can switch to remaining')
    await click('[data-claude-window="five_hour"] button')
    const oldChatReads = chatReads
    hold = new Promise(resolve => { release = resolve })
    await click(refresh)
    check(get(refresh)?.matches(':disabled') && text('five_hour').includes('37.5%'), 'Pending refresh retains the report')
    fail = true
    await act(async () => { hold = undefined; release() })
    check(section()?.innerText.includes('Couldn’t refresh') && !document.body.innerText.includes('private diagnostic'), 'Failure is distinct from missing reports')
    fail = false
    providers = [claude()]
    await click(refresh)
    check(section()?.innerText.includes('No limits reported') && !get('[data-claude-window]'), 'Old connections with no snapshot do not fabricate usage')
    check(chatReads === oldChatReads, 'Claude refresh only rereads the saved provider list')
    providers = [{ ...claude([{ ...base, status: 'rejected', resetsAt: now - 1 }, { ...base, window: 'seven_day_new_model', utilization: 2, resetsAt: undefined }]), verified: false }]
    await click(refresh)
    check(text('five_hour').includes('Reset passed') && !/Limit reached|%/.test(text('five_hour')), 'Expired status and usage are not current')
    check(text('seven_day_new_model').includes('Weekly · New model') && !text('seven_day_new_model').includes('%'), 'New window, invalid fraction')
    check(section()?.innerText.includes('sign-in couldn’t be verified') && !get(warning), 'Unverified connection keeps reports without a false overage warning')
    providers = [claude([{ ...base, resetsAt: Date.now() + 400 }])]
    await click(refresh)
    const beforeReset = reads
    check(text('five_hour').includes('37.5%'), 'Report is available until its reset')
    await wait(() => text('five_hour').includes('Reset passed'), 'A reset expires while Limits stays open')
    check(reads === beforeReset && !text('five_hour').includes('%'), 'Local expiry never polls the provider')
    providers = [api]
    await click(refresh)
    check(!section() && !get('[data-claude-window]'), 'Removal and API-only state clear subscription data')
    // SettingsSection uses content-visibility:auto; React can commit before Chromium paints its text.
    await wait(() => document.body.innerText.includes('Connect to your provider'), 'The neutral provider chooser becomes visible')
    check(!section() && !document.body.innerText.includes('Connect a ChatGPT account'), 'The empty state does not prefer a provider')
    for (const family of ['openai', 'claude', 'opencode', 'grok-build', 'antigravity', 'muse', 'custom']) {
        check(get(`[data-family="${family}"]`)?.getAttribute('href') === `/settings/providers?connect=${family}`, `Direct connection link for ${family}`)
    }
    Object.assign(window.devscope, { onboarding: { listModelProviders: onboarding.listModelProviders } })
    providers = [claude([base])]
    await open()
    check(row('five_hour') && !document.body.innerText.includes('View resets'), 'Claude alone does not depend on the account-pool API')
    Object.assign(window.devscope, { onboarding })
    withChat = true
    fail = true
    await open()
    check(get('[data-chatgpt-usage-account]') && !section() && document.body.innerText.includes('Couldn’t check connected providers'), 'List failure keeps ChatGPT and does not infer a subscription')
    fail = false
    providers = [api]
    await click('#syncUsage')
    check(!section() && get('[data-chatgpt-usage-account]') && !document.body.innerText.includes('Couldn’t check'), 'API access is not a Claude subscription')
    providers = [claude([base])]
    const count = reads
    await click('#syncUsage')
    check(reads === count + 1 && get('[data-chatgpt-usage-donut]') && text('five_hour').includes('37.5% used'), 'Page refresh updates both providers')
    await click('[data-chatgpt-mode-toggle]')
    check(text('five_hour').includes('62.5% left'), 'Claude respects the shared percentage preference')
    hold = new Promise(resolve => { release = resolve })
    await click(refresh)
    providers = [claude([])]
    hold = undefined
    await open()
    await act(async () => release())
    check(!row('five_hour') && section()?.innerText.includes('No limits reported'), 'A previous visit cannot repopulate a new connection')
}

async function preview(name: string, width: number) {
    withChat = name === 'both'
    const empty = name.startsWith('empty')
    providers = empty ? [] : [claude(reports)]
    await open()
    await act(async () => {
        await document.fonts.ready
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    })
    if (empty) {
        await wait(() => get('[data-family="muse"]'), 'Neutral provider links')
        const logos = document.querySelectorAll<HTMLElement>('[data-family]')
        const first = [...logos].filter(logo => logo.getBoundingClientRect().top === logos[0].getBoundingClientRect().top)
        check(first.map(node => node.innerText).join('|') === 'ChatGPT|Claude|Google AI' && new Set([...logos].map(logo => logo.getBoundingClientRect().top)).size === 2, 'Three familiar names above the four remaining provider links')
        check(logos.length === 7 && [...logos].every(node => node.getBoundingClientRect().right <= innerWidth && node.getBoundingClientRect().left >= 0), 'Provider shortcuts fit')
        return
    }
    await wait(() => row('overage'), 'Rendered reports')
    await wait(() => innerWidth === width, `Expected ${width}px in ${name}; actual ${innerWidth}×${innerHeight}`)
    for (const element of [document.querySelector('main')!, section()!, ...document.querySelectorAll<HTMLElement>('[data-claude-window]')]) {
        check(element.scrollWidth <= element.clientWidth + 1, `Horizontal overflow in ${name}: ${element.tagName}`)
    }
    check(get('nav [aria-current=page]')?.innerText === 'Limits', 'Real Limits route is selected')
    check(section()!.getBoundingClientRect().bottom <= innerHeight, `${name} should include all visible reports`)
    if (name === 'extra-usage' || name === 'narrow') {
        await act(async () => { get(warning)!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
        const tip = get('[role=tooltip]')!
        const bounds = tip.getBoundingClientRect()
        check(tip.innerText.includes('charges') && bounds.left >= 0 && bounds.right <= innerWidth && bounds.bottom <= innerHeight, `Hover help fits ${name}`)
        if (name === 'narrow') {
            await act(async () => { document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })) })
            check(!get('[role=tooltip]'), 'Clicking away dismisses help')
        }
    }
}
Object.assign(window, { limitsTest: { run, preview, clear: () => act(async () => root.render(null)) } })
