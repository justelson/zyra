import { useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { familyFor } from '../../src/renderer/src/pages/settings/providers/ProviderLogos'
import { isLocalAgentId } from '../../src/shared/onboarding/contracts'
import ProvidersSettings from '../../src/renderer/src/pages/settings/ProvidersSettings'
import { ConnectOpenAiStep } from '../../src/renderer/src/onboarding/ConnectOpenAiStep'
import { ChatDefaultModelPicker } from '../../src/renderer/src/pages/settings/ChatDefaultModelPicker'
import { ProviderModelSettings } from '../../src/renderer/src/pages/settings/ProviderModelSettings'
import { resolveThemeTokens } from '../../src/renderer/src/lib/settings-theme-semantics'
import { getThemeDefinition } from '../../src/renderer/src/lib/settings-theme-catalog'
import { createSettingsRowTargetId } from '../../src/renderer/src/pages/settings/settings-search'
import type { ModelProviderConnection, ModelProviderInput } from '../../src/shared/onboarding/contracts'

const check = (condition: unknown, message: string) => { if (!condition) throw new Error(message) }
const wait = (ms = 55) => new Promise(resolve => setTimeout(resolve, ms))
async function until(test: () => unknown, what: string) {
    for (let i = 0; i < 60; i++) { if (test()) return; await wait(40) }
    throw new Error(`Timed out: ${what}. Visible: ${document.body.innerText}`)
}
const root = createRoot(document.getElementById('root')!)
const listeners = new Set<() => void>()
let settings = { assistantDefaultModel: 'openai-codex/example' }
const writes: string[] = []
function publish(assistantDefaultModel: string) {
    settings = { assistantDefaultModel }
    listeners.forEach(listener => listener())
}
;(window as any).fixtureSettings = () => ({
    settings: useSyncExternalStore(callback => { listeners.add(callback); return () => listeners.delete(callback) }, () => settings),
    updateSettings: async ({ assistantDefaultModel }: typeof settings) => { writes.push(assistantDefaultModel); publish(assistantDefaultModel) }
})
const profile = { id: 'fictional', alias: 'Personal', plan: 'plus', primary: true, enabled: true, state: 'ready' }
const subscription = { provider: 'claude-code', label: 'Claude subscription', model: 'claude-code/example', verified: true }
const apiConnection = { provider: 'anthropic', label: 'Claude API', model: 'anthropic/example', verified: true }
let connections: ModelProviderConnection[] = []
let accounts = [profile]
let installed = true, signedIn = false, detectionFailure = false, listFailure = false, cancelFailure = false, disconnectFailure = false
let attempts = 0, cancellations = 0, catalogs = 0, mounts = 0, firstRunRefreshes = 0, skipAttempts = 0
let hold = false, failure = false, wrongProvider = false
let deviceSignIn: (() => void) | undefined
let openAiSaved = false, harnessReady = true, rejectZen = false
let harnessInput: { model?: string } | undefined
let customFieldsVerified = false
const openAiActions: string[] = []
const pending: (() => void)[] = []
const calls: unknown[] = [], removed: string[] = [], apiProviders: string[] = [], chatMethods: string[] = []
const onboarding = {
    getConnectionsStatus: async () => ({ success: true, status: { chatgpt: { configured: !!accounts.length, verified: true }, apiKey: { configured: openAiSaved, verified: openAiSaved } } }),
    connectApiKey: async (key: string, options: { analyticsAction: string }) => {
        check(key === 'fixture-only', 'The OpenAI form sends the entered value')
        openAiActions.push(options.analyticsAction)
        openAiSaved = true
        return { success: true, status: { verified: true } }
    },
    getChatGptDeviceCode: async () => ({ success: true, deviceCode: { verificationUrl: 'https://example.invalid/device', userCode: 'DEMO-ONLY' } }),
    cancelChatGpt: async () => { deviceSignIn?.(); deviceSignIn = undefined; return { success: true, cancelled: true } },
    getChatGptAccounts: async () => ({ success: true, pool: { accounts } }),
    updateChatGptAccounts: async ({ action, accountId, enabled }: { action: string, accountId: string, enabled: boolean }) => {
        check(action === 'enabled' && accountId === profile.id, 'Pause targets the selected account')
        accounts = [{ ...profile, enabled, state: enabled ? 'ready' : 'paused' }]
        return { success: true, pool: { accounts } }
    },
    connectChatGpt: async ({ signInMethod, accountId, analyticsAction }: { signInMethod: string; accountId?: string; analyticsAction: string }) => {
        check(!accountId && analyticsAction === 'connect', 'Add a connection must not target an existing account')
        chatMethods.push(signInMethod)
        if (signInMethod === 'device-code') await new Promise<void>(resolve => { deviceSignIn = resolve })
        return { success: false, code: 'ZYRA_OAUTH_CANCELLED' }
    },
    listModelProviders: async () => listFailure ? { success: false, error: 'Unavailable' } : { success: true, connections },
    detectClaudeCode: async () => {
        attempts++
        if (detectionFailure) return { success: false, error: 'Do not display raw process output' }
        return { success: true, installed, version: installed ? '2.1.80' : undefined, signedIn, plan: signedIn ? 'max' : undefined }
    },
    connectClaudeCode: async (input: unknown) => {
        calls.push(input)
        if (hold) {
            await new Promise<void>(resolve => pending.push(resolve))
            return { success: true, connection: subscription }
        }
        if (failure) return { success: false, error: 'Do not display raw process output' }
        if (wrongProvider) return { success: true, connection: apiConnection }
        signedIn = true
        connections = [...connections.filter(item => item.provider !== subscription.provider), { ...subscription }]
        return { success: true, connection: subscription }
    },
    cancelClaudeCode: async () => { cancellations++; return { success: !cancelFailure } },
    disconnectModelProvider: async (provider: string) => {
        removed.push(provider)
        if (disconnectFailure) return { success: false, error: 'Could not remove connection' }
        connections = connections.filter(item => item.provider !== provider)
        return { success: true, provider }
    },
    connectModelProvider: async ({ provider, apiKey, name, baseUrl, api, model }: ModelProviderInput) => {
        apiProviders.push(provider)
        if (apiKey !== 'fixture-only') throw new Error('Unexpected test input')
        if (provider === 'opencode' && rejectZen) return { success: false, error: 'Could not verify this test key.' }
        if (provider === 'custom') customFieldsVerified = name === 'Local' && baseUrl === 'http://localhost:9999/v1' && api === 'openai-responses' && model === 'example'
        const connection = provider === 'anthropic' ? apiConnection : provider === 'custom'
            ? { provider: 'custom-local', label: 'Local', verified: true, model: 'custom-local/example' }
            : { provider, label: 'OpenCode Zen', verified: true, model: 'opencode/example' }
        connections = [...connections.filter(item => item.provider !== connection.provider), connection]
        return { success: true, connection }
    },
    connectLocalAgent: async (provider: string) => {
        check(isLocalAgentId(provider), 'Only built-in agent IDs can be requested')
        const connection = { provider, label: provider, verified: true, model: `${provider}/example` }
        connections = [...connections.filter(item => item.provider !== provider), connection]
        return { success: true, connection }
    },
    detectHarness: async () => ({ success: true, detected: harnessReady ? { version: '1.0' } : null }),
    connectHarness: async (input: { model?: string }) => {
        harnessInput = input
        const connection = { provider: 'opencode-harness', label: 'OpenCode harness', verified: true, model: 'opencode-harness/example' }
        connections = [...connections, connection]
        return { success: true, connection }
    }
}
;(window as any).devscope = {
    onboarding,
    copyToClipboard: async (text: string) => ({ success: text === 'DEMO-ONLY' }),
    assistant: { listModels: async () => { catalogs++; return { success: true, models: connections.map(item => ({ id: item.model, label: 'Sonnet' })) } } }
}
const theme = (light = false) => {
    const tokens = resolveThemeTokens(getThemeDefinition(light ? 'paper-light' : 'vercel').tokens)
    for (const [key, value] of Object.entries(tokens)) document.documentElement.style.setProperty('--color-' + key.replace(/[A-Z]/g, char => '-' + char.toLowerCase()), value)
    document.documentElement.className = light ? 'light' : 'dark'
    document.body.className = light ? 'light' : ''
    document.documentElement.style.colorScheme = light ? 'light' : 'dark'
}
function mount() {
    root.render(<MemoryRouter key={++mounts} initialEntries={['/settings/providers']}>
        <main className="settings-content-scrollbar h-full min-w-0 overflow-y-auto"><ProvidersSettings /></main>
    </MemoryRouter>)
}
const row = (id = 'claude-code') => document.querySelector<HTMLElement>(`[data-provider="${id}"]`)!
const toggle = (id?: string) => row(id)?.querySelector<HTMLButtonElement>('.provider-toggle')!
const help = () => row()?.querySelector<HTMLButtonElement>('[aria-label="About Claude subscription access"]')!
const box = () => row()?.querySelector<HTMLInputElement>('input[type=checkbox]')
const text = () => row()?.innerText || ''
const button = (label: string, container: ParentNode = row()) => [...container.querySelectorAll('button')].find(node =>
    node.getAttribute('aria-label') === label || node.textContent?.trim() === label) as HTMLButtonElement | undefined
async function click(node?: HTMLElement | null) {
    check(node && !node.closest('[inert]') && !node.matches(':disabled'), `Enabled control: ${node?.textContent}. Visible: ${document.body.innerText}`)
    node!.scrollIntoView({ block: 'nearest' })
    node!.click(); await wait()
}
async function fill(input: HTMLInputElement, value = 'fixture-only') {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await wait()
}
const launcher = (family: string) => document.querySelector<HTMLButtonElement>(`[data-family="${family}"]`)
function checkCards() {
    const cards = [...document.querySelectorAll<HTMLElement>('.provider-logos [data-family]')]
    check(cards.map(card => card.innerText).join('|') === 'ChatGPT|Claude|Google AI|OpenCode|Grok|Meta|Custom', 'Provider card labels and tab order')
    const bounds = cards.map(card => card.getBoundingClientRect())
    const launcher = cards[0].closest('[data-add-provider-row] .provider-launcher')
    const singleRow = launcher && launcher.clientWidth >= 568
    if (singleRow) {
        check(bounds.every((rect, i) => rect.top === bounds[0].top && Math.abs(rect.width - bounds[0].width) < 1 && (!i || Math.abs(rect.left - bounds[i - 1].right - 8) < 1)), 'Seven equal Connections cards in one row')
        const labels = cards.map(card => card.lastElementChild!.getBoundingClientRect())
        check(labels.every(label => label.height <= 19 && Math.abs(label.top - labels[0].top) < 1), 'Single-line provider names share a baseline')
    } else {
        check(bounds.slice(0, 3).every(rect => rect.top === bounds[0].top) && bounds.slice(3).every(rect => rect.top === bounds[3].top) && bounds[3].top > bounds[0].bottom, 'Setup and narrow Connections keep three cards above four')
    }
    check(bounds.every(rect => rect.height >= 64 && (innerWidth < 600 || rect.width >= (singleRow ? 70 : 95)) && rect.right <= innerWidth && rect.left >= 0), 'Large provider targets fit')
    check(cards.every(card => card.scrollWidth <= card.clientWidth + 1 && card.getAttribute('aria-label')?.includes(card.innerText)), 'Visible labels fit and match accessible names')
}
const addChatGpt = () => document.querySelector<HTMLElement>('[data-add-provider-row] [data-provider="openai-codex"]')!
const method = (id: string) => document.querySelector<HTMLButtonElement>(`[data-method="${id}"]`)
async function expand(id = 'claude-code') {
    if (!toggle(id) && !method(id)) {
        const family = familyFor(id)!.id
        await until(() => launcher(family)?.matches(':enabled'), `Provider family for ${id}`)
        await click(launcher(family))
    }
    if (method(id)?.getAttribute('aria-checked') === 'false') await click(method(id))
    if (toggle(id)?.getAttribute('aria-expanded') !== 'true') await click(toggle(id))
    await wait(250)
    check(toggle(id)?.getAttribute('aria-expanded') === 'true', `Expand ${id || 'Claude'}`)
}
function center(node: HTMLElement) {
    const bounds = node.getBoundingClientRect()
    const point = { x: Math.round(bounds.left + bounds.width / 2), y: Math.round(bounds.top + bounds.height / 2) }
    check(node.contains(document.elementFromPoint(point.x, point.y)), `Unobscured: ${node.outerHTML.slice(0, 100)}`)
    return point
}
async function tooltip(expected: boolean) {
    const selector = '[role=group][aria-label="About Claude subscription access"]:popover-open'
    await until(() => !!document.querySelector(selector) === expected, 'access help ' + expected)
    if (!expected) return
    const tip = document.querySelector<HTMLElement>(selector)!
    check(help().getAttribute('aria-describedby') === tip.id && help().getAttribute('aria-expanded') === 'true', 'Accessible risk explanation')
    for (const phrase of [/prior approval/, /third-party subscription access/, /unconfirmed/, /restrict/, /suspend/, /count toward your plan/, /extra usage/i, /cost money/, /API billing automatically/]) {
        check(phrase.test(tip.innerText), 'Access details include ' + phrase)
    }
    check(tip.querySelector('a[href="https://code.claude.com/docs/en/legal-and-compliance"]') && tip.querySelector('a[href*="agent-sdk/overview"]'), 'Official terms and approval policy')
    if (!box()) check(toggle().getAttribute('aria-expanded') === 'false' && !attempts, 'Help alone cannot open setup or start detection')
    check(!box()?.checked && !calls.length, 'Viewing help cannot acknowledge or sign in')
    const bounds = tip.getBoundingClientRect()
    check(bounds.top >= 0 && bounds.left >= 0 && bounds.bottom <= innerHeight && bounds.right <= innerWidth, 'Help fits onscreen')
    for (const link of tip.querySelectorAll('a')) center(link)
    center(tip)
}
async function notice() {
    await until(() => !!box(), 'visible risk notice'); await wait(280)
    check(!row().querySelector('[role=note]') && !/prior approval|official Claude Code CLI/.test(text()), 'Keep policy details behind the question mark, not a warning block')
    const signIn = button('Sign in with Claude Code')!
    const label = box()!.closest('label')!
    check(!document.querySelector('[role=dialog]') && !row().querySelector('input:not([type=checkbox])'), 'No dialog or credential field in Claude Code flow')
    check(/own risk/.test(label.innerText) && !/for new chats/.test(label.innerText) && label.getBoundingClientRect().height <= 22, 'One short connection-only consent line')
    check(document.getElementById(box()!.getAttribute('aria-describedby')!)?.textContent?.includes('unconfirmed'), 'Screen readers get the risk even before help opens')
    check(help().closest('.provider-consent')?.contains(box()) && row().querySelectorAll('[aria-label="About Claude subscription access"]').length === 1, 'One help button beside consent')
    check(!box()!.checked && signIn.disabled, 'Explicit consent starts off')
    check(box()!.getBoundingClientRect().left - row().getBoundingClientRect().left <= 20, 'Even gutter, no nested left indentation')
    check(row().getBoundingClientRect().height <= (innerWidth > 650 ? 125 : 175), 'Short expanded row')
    check(label.getBoundingClientRect().top >= 0 && signIn.getBoundingClientRect().bottom <= innerHeight && document.querySelector('main')!.scrollWidth <= innerWidth,
        `Consent and action fit ${innerWidth}: ${JSON.stringify(row().getBoundingClientRect())}`)
    center(box()!); center(signIn); center(help()); center(button('Refresh Claude Code status')!)
    const previous = calls.length
    signIn.click(); await wait(); check(calls.length === previous, 'No unchecked submission')
}
const lastCall = (signIn: boolean) => check(JSON.stringify(calls.at(-1)) === JSON.stringify({ riskAcknowledged: true, signIn }), 'Exact consent and login payload')
;(window as any).claudeReview = {
    start: async () => {
        theme(); mount(); await until(() => !!launcher('claude') && !launcher('claude')!.disabled, 'real Providers route'); await document.fonts.ready; await wait(130)
        check(!attempts && !calls.length, 'No sign-in or discovery before selecting a family')
        await click(launcher('claude')); await wait(300)
        check(!calls.length && method('anthropic')?.innerText === 'API key' && method('claude-code')?.getAttribute('aria-checked') === 'true' && !row('anthropic') && box(), 'The Claude card directly opens one form with both methods')
        check(row().dataset.settingsSearchTarget === createSettingsRowTargetId('Connections', 'Claude subscription'), 'Exact search target')
        check(help().querySelector('svg') && !help().closest('.provider-toggle') && row().querySelector('img')?.naturalWidth, 'Independent circular help and Claude mark')
        return center(help())
    },
    tooltip,
    focusHelp: async () => {
        help().focus(); await tooltip(true)
        help().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await tooltip(false); help().blur()
    },
    helpPoint: () => center(help()),
    keyboardLinks: async () => {
        const before = calls.length
        help().focus(); await wait()
        const links = row().querySelectorAll<HTMLAnchorElement>('[popover] a')
        check(links.length === 2, 'Help opens from keyboard')
        for (const link of links) { link.focus(); await wait(); check(link === document.activeElement, 'Links retain focus in help') }
        links[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); await tooltip(false)
        check(help() === document.activeElement && !box()?.checked && (toggle()?.getAttribute('aria-expanded') === 'true' || row().closest('[role=dialog]')) && calls.length === before, 'Escape only closes help and returns focus')
        help().blur()
    },
    rowPoint: () => center(method('anthropic')!),
    switchBack: async () => {
        await until(() => row('anthropic')?.querySelector('input'), 'Switch to API')
        await fill(row('anthropic').querySelector('input')!)
        method('anthropic')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
        await wait(270)
        check(!row('anthropic') && !box()?.checked && document.activeElement === method('claude-code'), 'Arrow switching restores focus and clears consent')
        await click(box()); await click(method('anthropic'))
        check(row('anthropic').querySelector<HTMLInputElement>('input')?.value === '' && !box(), 'Switching clears the other form and secret')
        await click(method('claude-code')); await wait(260)
        check(!box()?.checked && !calls.length, 'Fresh consent after switching')
    },
    notice,
    workflow: async () => {
        await click(box()); check(!button('Sign in with Claude Code')?.disabled, 'Checking enables sign-in')
        await click(toggle()); await expand(); check(!box()?.checked, 'Fast reopen clears consent')
        await click(box()); await click(button('Refresh Claude Code status')); check(!box()?.checked, 'Refresh clears consent')
        hold = true; await click(box()); await click(button('Sign in with Claude Code')); lastCall(true)
        check(toggle().disabled && calls.length === 1 && /Waiting/.test(text()), 'Pending sign-in cannot duplicate or disappear')
        cancelFailure = true; await click(button('Cancel sign-in')); check(/Could not cancel/.test(text()), 'Failed cancellation remains actionable')
        cancelFailure = false; await click(button('Cancel sign-in')); check(cancellations === 2 && !box()?.checked, 'Cancel reached the host and reset consent')
        pending.shift()!(); await wait(); check(!catalogs && !connections.length, 'Late reply cannot complete a cancelled attempt')
        hold = false; failure = true; await click(box()); await click(button('Sign in with Claude Code'))
        check(!box()?.checked && /Could not verify/.test(text()) && !/raw process/.test(text()), 'Retry requires fresh acknowledgement with safe errors')
        failure = false; wrongProvider = true; await click(box()); await click(button('Sign in with Claude Code'))
        check(!box()?.checked && !catalogs && /Could not verify/.test(text()), 'An API-key response can never fulfill a subscription request')
        wrongProvider = false; await click(box()); await click(button('Sign in with Claude Code')); lastCall(true)
        await until(() => !!button('Reconnect'), 'verified subscription'); await wait(320)
        check(text().includes('Max') && !text().includes('New chats') && catalogs > 0 && !apiProviders.length && !writes.length, 'Linking preserves the existing default')
        check(!button('Use for new chats') && !document.querySelector('.provider-default'), 'Connections never offer a duplicate model choice')
        console.log('PASS: selected route, hover, focus, touch, consent, native sign-in, pending, cancellation, stale reply, verification and plan')
    },
    manage: async () => {
        await click(button('Reconnect'))
        check(!box()?.checked && button('Sign in again')?.disabled && button('Verify and reconnect')?.disabled, 'Re-auth and re-link require new acknowledgement')
        await click(box()); await click(button('Sign in again')); lastCall(true)
        await until(() => !!button('Reconnect'), 're-auth completed')
        signedIn = false; await click(button('Refresh connections', document))
        check(text().includes('Needs attention') && !box()?.checked && !button('Use for new chats'), 'Lost subscription cannot be used')
        signedIn = true; await click(button('Refresh Claude Code status'))
        await click(button('Disconnect')); check(/only Zyra/.test(text()) && /stay signed in/.test(text()), 'Disconnect scope is explicit')
        await click(button('Cancel')); check(!removed.length, 'Cancel leaves subscription alone')
        disconnectFailure = true; await click(button('Disconnect')); await click(button('Disconnect'))
        check(document.body.innerText.includes('Could not disconnect') && connections.length === 1, 'Disconnect failure retains connection')
        disconnectFailure = false; await click(button('Disconnect')); await wait(300)
        check(removed.join() === 'claude-code,claude-code' && !writes.length && signedIn && !connections.length, 'Metadata only, no fallback')
        check(button('Link subscription')?.disabled && button('Sign in again')?.disabled, 'Existing verified profile is not auto-linked')
        await click(toggle()); await wait(250)
        check(!row() && document.activeElement === launcher('claude'), 'Closing setup returns to the card and hides the retained login')
        await expand()
        const count = calls.length
        button('Link subscription')!.click(); await wait(); check(calls.length === count, 'No bypass for existing sign-in')
        hold = true; await click(box()); await click(button('Link subscription')); lastCall(false)
        await click(button('Cancel linking')); pending.shift()!(); await wait()
        check(!connections.length && !box()?.checked && button('Link subscription')?.disabled, 'Cancelled link must be acknowledged again')
        hold = false; await click(box()); await click(button('Link subscription')); lastCall(false)
        await until(() => !!button('Reconnect'), 'verified existing login')
        publish(subscription.model); await wait()
        check(!button('Use for new chats') && !writes.length, 'Composer is the sole model choice')
        console.log('PASS: reconnect, account refresh, confirmed metadata-only disconnect, verified link and composer ownership')
    },
    chatGpt: async () => {
        await expand('openai-codex')
        const chat = row('openai-codex')
        const account = chat.querySelector<HTMLElement>('[data-chatgpt-connection-account]')!
        check(account.querySelector('h3')?.innerText === profile.alias && !button('Use device code instead', chat) && !button('Continue with browser', chat), 'Only account management belongs in Connected')
        check(account.querySelector('h3')!.getBoundingClientRect().left - chat.getBoundingClientRect().left <= 20, 'Account shares the panel gutter')
        check(launcher('openai')?.closest('[data-add-provider-row]') && !addChatGpt(), 'The ChatGPT card stays available after sign-in')
    },
    otherProviders: async () => {
        await click(button('Use Personal', row('openai-codex'))); check(!accounts[0].enabled && row('openai-codex').innerText.includes('Paused'), 'Pause in Connections uses real account pool state')
        await click(button('Use Personal', row('openai-codex'))); check(accounts[0].enabled, 'Resume account')
        await click(launcher('openai')); await wait(280)
        check(addChatGpt()?.innerText.includes('Add another ChatGPT account') && button('Use device code instead', addChatGpt()) && toggle('openai-codex').getAttribute('aria-expanded') === 'false', 'Adding another account opens only under the card, even with the API key still available')
        await click(toggle('openai-codex')); await wait(270)
        check(!addChatGpt() && row('openai-codex').querySelector('[data-chatgpt-connection-account]'), 'Switching back reveals the connected accounts without sign-in controls')
        await click(launcher('openai')); await wait(280)
    },
    addAccount: async () => {
        await click(button('Continue with browser', addChatGpt())); await click(button('Use device code instead', addChatGpt()))
        check(chatMethods.join() === 'browser,device-code', 'Both ChatGPT methods still target the account bridge')
        await until(() => !!button('Copy device code', document), 'ChatGPT device code')
        check(document.querySelectorAll('[role=dialog]').length === 1 && document.querySelector('[role=dialog] code')?.textContent === 'DEMO-ONLY', 'Single device-code dialog')
    },
    keySetup: async () => {
        await click(button('Close dialog', document))
        check(!document.querySelector('[role=dialog]') && !!deviceSignIn && !!method('openai')?.disabled, 'Closing only hides the pending code and switching stays locked')
        await click(button('Show code', document))
        check(chatMethods.join() === 'browser,device-code' && document.querySelector('[role=dialog] a')?.getAttribute('href') === 'https://example.invalid/device', 'Show reopens the original verification page and code without another sign-in')
        await click(button('Copy device code', document))
        check(button('Copy device code', document)?.innerText === 'Copied', 'Device code uses the host clipboard adapter')
        await click(button('Cancel sign-in', document.querySelector('[role=dialog]')!))
        check(!deviceSignIn && !document.querySelector('[role=dialog]') && !method('openai')?.disabled, 'Cancel stops device sign-in')
        await expand('openai'); check(row('openai').querySelector('input[type=password]') && button('Verify and save', row('openai')), 'Inline OpenAI key entry')
        await expand('opencode'); check(row('opencode').querySelector('[aria-label="Zen API key"]'), 'Zen key setup')
        await expand('opencode-harness'); check(button('Connect', row('opencode-harness')), 'Dedicated harness confirmation')
        await expand('custom'); check(row('custom').querySelector('[aria-label="API base URL"]'), 'Custom endpoint setup')
        await expand('anthropic')
        const input = row('anthropic').querySelector<HTMLInputElement>('[aria-label="Claude API key"]')!
        await fill(input); await click(button('Verify and save', row('anthropic')))
        check(apiProviders.join() === 'anthropic' && connections.length === 2 && button('Replace key', row('anthropic')) && settings.assistantDefaultModel === subscription.model, 'Adding Claude API preserves the subscription default')
        await click(button('Replace key', row('anthropic'))); check(row('anthropic').querySelector('[aria-label="Claude API key"]'), 'Replacement keeps API flow')
        await click(button('Cancel', row('anthropic')))
        check(!row('anthropic').querySelector('input'), 'Inline cancellation discards the replacement')
        console.log('PASS: account, browser/device, OpenAI, Zen, harness, custom endpoint, separate Claude API and replacement')
    },
    defaults: async () => {
        root.render(<MemoryRouter><main className="mx-auto max-w-[760px] pt-8"><ProviderModelSettings /></main></MemoryRouter>)
        await until(() => !!button('Manage (2 of 2)', document), 'saved models')
        await click(button('Manage (2 of 2)', document)); await wait(260)
        const switches = () => document.querySelectorAll<HTMLButtonElement>('[aria-label^="Show "][role=switch]')
        check(switches().length === 2 && switches()[0].disabled, 'Last-picked model cannot be hidden')
        check(!button('Default assistant model', document) && !/Default model|New chats/.test(document.body.innerText), 'No redundant new-chat controls')
        await click(switches()[1])
        check(switches()[1].getAttribute('aria-checked') === 'false' && settings.assistantDefaultModel === subscription.model, 'Hiding does not reroute billing')
        await click(switches()[1]); publish(apiConnection.model); await wait()
        check(switches()[1].disabled && !switches()[0].disabled, 'Only the composer selection changes visibility protection')
        publish('claude-code/retired'); await wait()
        check(!button('Default assistant model', document) && !writes.length, 'Unavailable choice remains for the composer to resolve')
        publish(subscription.model); await wait()
        console.log('PASS: no redundant default; visibility follows the last composer selection')
    },
    directory: async (light: boolean) => {
        accounts = []; connections = []; signedIn = false; publish(''); theme(light); mount()
        await until(() => !!launcher('custom') && !launcher('custom')?.disabled, 'complete add-provider directory')
        await wait(280)
        checkCards()
        const strip = launcher('custom')!.closest<HTMLElement>('.provider-launcher')!
        if (strip.clientWidth > 700) {
            for (const width of [568, 675, 700]) {
                strip.style.width = `${width}px`
                checkCards()
                check(strip.scrollWidth === strip.clientWidth, `Providers fit a ${width}px Connections section`)
            }
            strip.style.removeProperty('width')
        }
        check(!document.querySelector('.provider-toggle') && document.body.innerText.includes('Connect to your provider'), 'No expanded form on arrival')
    },
    showProvider: async (provider: string) => {
        await expand(provider)
        const panel = row(provider).querySelector<HTMLElement>('.provider-panel')!
        await wait(120)
        check(panel && panel.scrollWidth <= panel.clientWidth + 1 && row(provider).scrollWidth <= row(provider).clientWidth + 1, `No overflow in ${provider} at ${innerWidth}`)
        const pair = familyFor(provider)!.routes.length === 2
        check(document.querySelectorAll('[data-add-provider-row] .provider-disclosure').length === 1 && document.querySelectorAll('[data-method]').length === (pair ? 2 : 0), 'One dropdown contains the available connection methods')
        if (pair) check(method(provider)?.getAttribute('aria-checked') === 'true' && !method(provider)?.disabled, 'Correct selected method')
        check(!document.querySelector('[role=dialog]'), `Inline setup for ${provider}`)
        for (const field of panel.querySelectorAll('input, select')) {
            check(field.closest('label')?.innerText.trim(), `Persistent label for ${provider}: ${field.outerHTML.slice(0, 80)}`)
        }
        if (provider === 'custom') check(panel.querySelectorAll('input,select').length === 5, 'All custom fields')
        if (provider === 'opencode-harness' || isLocalAgentId(provider)) check(!panel.querySelector('input') && button('Connect', panel), 'Installed tools need no key or model override')
        check(panel.getBoundingClientRect().bottom <= innerHeight + 1, `${provider} action stays in view`)
    },
    saveOpenAi: async () => {
        await expand('openai')
        await fill(row('openai').querySelector('input')!)
        await click(button('Verify and save', row('openai')))
        await until(() => !!button('Replace key', row('openai')), 'saved OpenAI key')
        await wait(280)
        check(openAiActions.join() === 'connect' && settings.assistantDefaultModel === '', 'Saving a key leaves the default alone')
    },
    replaceOpenAi: async () => {
        const panel = row('openai')
        await click(button('Replace key', panel)); await fill(panel.querySelector('input')!)
        await click(button('Cancel', panel)); await click(button('Replace key', panel))
        check(!document.querySelector('[role=dialog]') && panel.querySelector<HTMLInputElement>('input[type=password]')?.value === '' && button('Verify and save', panel)?.disabled, 'Inline replacement clears the draft and never reveals the existing OpenAI key')
    },
    narrowKey: async () => {
        await wait(150)
        const panel = row('openai')
        check(panel.scrollWidth <= panel.clientWidth, 'Narrow replacement fits')
        center(button('Verify and save', panel)!)
    },
    narrowDialog: async () => {
        await wait(150)
        const content = document.querySelector<HTMLElement>('[role=dialog]') ?? document.querySelector<HTMLElement>('[data-onboarding-sign-in]')!
        const rect = content.getBoundingClientRect()
        if (content.hasAttribute('data-onboarding-sign-in')) checkCards()
        check(rect.left >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight && content.scrollWidth <= content.clientWidth, 'Narrow setup fits')
    },
    finishReplace: async () => {
        await fill(row('openai').querySelector('input')!); await click(button('Verify and save', row('openai')))
        check(button('Replace key', row('openai')) && openAiActions.join() === 'connect,replace' && settings.assistantDefaultModel === '', 'Replacement uses the OpenAI path without switching billing')
        openAiSaved = false; await click(button('Refresh connections', document))
        console.log('PASS: device code, clipboard, hide, restore, cancel, OpenAI key add and inline replacement')
    },
    verifyForms: async () => {
        const custom = row('custom')
        await fill(custom.querySelector('[aria-label="Provider name"]')!, 'Local')
        await fill(custom.querySelector('[aria-label="API base URL"]')!, 'http://localhost:9999/v1')
        await fill(custom.querySelector('[aria-label="Provider API key"]')!)
        await fill(custom.querySelector('[aria-label="Model ID"]')!, 'example')
        const format = custom.querySelector('select')!
        format.value = 'openai-responses'; format.dispatchEvent(new Event('change', { bubbles: true })); await wait()
        await click(button('Verify and save', custom)); await wait(280)
        check(customFieldsVerified && button('Replace connection', row('custom-local')), 'All five custom fields reach the provider bridge')
        await expand('opencode')
        rejectZen = true
        await fill(row('opencode').querySelector('input')!)
        await click(button('Verify and save', row('opencode')))
        check(row('opencode').querySelector('[role=alert]') && !connections.some(item => item.provider === 'opencode'), 'Failed Zen key stays in the form for retry')
        rejectZen = false
        await click(button('Verify and save', row('opencode'))); await wait(280)
        check(button('Replace key', row('opencode')) && !settings.assistantDefaultModel, 'Zen saves on retry without redirecting new chats')
        harnessReady = false; await expand('opencode-harness')
        check(!harnessInput && !row('opencode-harness').querySelector('input'), 'Missing OpenCode does not offer a model')
        harnessReady = true; await click(button('Check again', row('opencode-harness')))
        await click(button('Connect', row('opencode-harness'))); await wait(280)
        check(JSON.stringify(harnessInput) === '{}' && !settings.assistantDefaultModel && button('Reconnect', row('opencode-harness')), 'Harness connects without overriding the model picker')
        for (const id of ['grok-build','antigravity','muse']) {
            await expand(id); await click(button('Connect', row(id))); await wait(270)
            check(button('Reconnect', row(id)) && !settings.assistantDefaultModel && connections.some(c => c.provider === id), 'Agent connection without default change: ' + id)
            await click(button('Reconnect', row(id))); await click(button('Cancel', row(id)))
            check(!row(id).querySelector('input') && button('Disconnect', row(id)), 'No agent secrets in renderer')
        }
        console.log('PASS: custom field mapping, Zen retry, harness, Grok, Antigravity and Muse with composer-owned selection')
    },
    narrow: async () => {
        accounts = []; connections = []; signedIn = false; publish(''); theme(true); mount(); await wait(260); await expand(); await notice()
    },
    firstRun: async () => {
        ;(window as any).devscope.onboarding = onboarding
        firstRunRefreshes = 0
        hold = false; signedIn = false; connections = []
        const unexpected = async () => { throw new Error('Wrong authentication action') }
        root.render(<MemoryRouter><main className="flex min-h-full items-center justify-center px-5"><ConnectOpenAiStep status={null} activity={null} loading={false} error={null}
            onSkip={async () => { if (++skipAttempts === 1) throw new Error('Could not save setup.') }}
            onRefresh={async () => { firstRunRefreshes++ }} onConnectChatGpt={unexpected} onCancelChatGpt={unexpected} onConnectApiKey={unexpected} /></main></MemoryRouter>)
        await until(() => !!launcher('openai'), 'onboarding connection step')
        checkCards()
        check(!document.body.innerText.includes('recommended'), 'No recommendation on first run')
    },
    why: async () => {
        await click(button('Why do I need to connect a provider?', document))
        const dialog = document.querySelector<HTMLElement>('[role=dialog]')!
        check(dialog.innerText.includes('Settings → Providers → Connections') && dialog.innerText.includes('files you attach') && dialog.innerText.includes('cost money') && !dialog.querySelector('input'), 'Plain explanation of context, cost and connecting later')
        check(launcher('openai')?.closest('[inert]') && dialog.contains(document.activeElement), 'Provider help is modal')
        center(button('Skip for now', dialog)!); center(button('Back to providers', dialog)!)
    },
    skip: async () => {
        const opener = button('Why do I need to connect a provider?', document)
        await click(button('Back to providers', document))
        check(!skipAttempts && opener === document.activeElement, 'Dismissal returns to the same card screen without skipping')
        await click(opener); await click(button('Skip for now', document))
        check(document.querySelector('[role=dialog] [role=alert]')?.textContent === 'Could not save setup.', 'Failed skip stays in the modal and can retry')
        await click(button('Skip for now', document))
        check(skipAttempts === 2 && !firstRunRefreshes && !document.querySelector('[role=dialog]') && !connections.length && !writes.length, 'Skipping does not sign in or set a preference')
    },
    firstRunKey: async () => {
        await click(launcher('openai')); check(row('openai-codex') && !document.querySelector('[data-choice]'), 'Direct subscription form')
        await click(method('openai')); await wait(350); center(document.querySelector<HTMLInputElement>('#onboarding-api-key')!)
    },
    firstRunList: async () => {
        const primaryKey = document.querySelector<HTMLInputElement>('#onboarding-api-key')!
        await fill(primaryKey)
        const before = attempts
        await click(button('Change', document)); await wait(340)
        check(!primaryKey.isConnected && launcher('openai')?.closest('[inert]') && document.activeElement?.closest('.provider-choices'), 'Switching providers clears the OpenAI draft and moves focus to choices')
        check(document.querySelectorAll('.provider-choices button').length === 9 && !document.querySelector('[role=dialog] input') && attempts === before, 'One flat list, no eager detection or credential fields')
        await click(document.querySelector('[data-choice="openai"]'))
        check(!document.querySelector<HTMLInputElement>('#onboarding-api-key')?.value, 'OpenAI draft was discarded')
        await click(button('Change', document))
    },
    choose: async (label: string, provider: string) => {
        const dialog = document.querySelector<HTMLElement>('[role=dialog]')!
        const choice = [...dialog.querySelectorAll<HTMLButtonElement>('.provider-choices button')].find(item => item.querySelector('span')?.textContent === label)
        await click(choice)
        await until(() => row(provider)?.querySelector('input,button'), `First-run ${label}`)
        const panel = row(provider)
        const pair = ['openai', 'claude'].includes(familyFor(provider)!.id)
        check(dialog.querySelector('h2')?.innerText === (pair ? familyFor(provider)!.name : label) && document.querySelectorAll('[role=dialog]').length === 1 && !dialog.querySelector('.provider-disclosure, .provider-heading, .provider-toggle'), 'One header, no nested provider container')
        check(dialog.querySelectorAll('[data-method]').length === (pair ? 2 : 0) && (!pair || method(provider)?.getAttribute('aria-checked') === 'true'), 'Only supported methods visible in setup')
        check(dialog.querySelectorAll('.lucide-x').length === 1 && getComputedStyle(panel).borderTopWidth === '0px' && dialog.scrollWidth <= dialog.clientWidth && panel.scrollWidth <= panel.clientWidth, 'One close button and flat responsive fields')
        check(panel.getBoundingClientRect().bottom <= innerHeight, 'All setup fields visible')
        const header = [...dialog.querySelectorAll<HTMLElement>('header h2,header button')].map(element => element.getBoundingClientRect()).map(rect => rect.top + rect.height / 2)
        check(Math.max(...header) - Math.min(...header) <= 1, 'Header controls are vertically centered')
        if (provider === 'custom') {
            const [name, format] = [...panel.querySelectorAll('input,select')].map(element => element.getBoundingClientRect())
            check((name.top === format.top) === (innerWidth > 500), 'Custom fields use a pair on desktop and stack on narrow screens')
        }
        if (provider === 'claude-code') {
            const action = button('Sign in with Claude Code')!
            check(!!help() && !box()?.checked && action.disabled && text().includes('I agree to use Claude at my own risk.'), 'First setup requires the same explicit consent as linking in Settings')
            check(!/prior approval|official Claude Code CLI/.test(text()) && box()!.closest('label')!.getBoundingClientRect().height <= (innerWidth < 500 ? 44 : 22) && dialog.getBoundingClientRect().height <= 220, 'Compact first-run consent')
            center(box()!); center(action)
        } else if (isLocalAgentId(provider) || provider === 'openai-codex') {
            check(!panel.querySelector('input') && button(isLocalAgentId(provider) ? 'Connect' : 'Continue with browser', panel), 'No embedded credentials')
        } else {
            const key = panel.querySelector<HTMLInputElement>('input[type=password]')!
            check(key && !key.value && button('Connect', panel)?.disabled, 'No saved or transferred secrets')
            center(key)
            check(panel.querySelectorAll('input, select').length === (provider === 'custom' ? 5 : 2), 'Expected provider-specific inputs')
        }
    },
    change: async () => {
        const panel = document.querySelector<HTMLElement>('[role=dialog] [data-provider]')!
        const key = panel.querySelector<HTMLInputElement>('input[type=password]')
        if (key) {
            await fill(key)
            check(button('Connect', panel)?.disabled === (panel.dataset.provider === 'custom'), 'Custom name and URL required; API providers only need their key')
        } else if (panel.dataset.provider === 'claude-code') await click(box())
        const selected = panel.dataset.provider
        await click(button('Change', document))
        const focused = (document.activeElement as HTMLElement)?.dataset.choice
        check(!document.querySelector('[role=dialog] input') && selected && focused === selected,
            `Change clears the form and restores focus to ${selected}, got ${focused} (panel now ${panel.className})`)
    },
    finishFirstRun: async () => {
        await click(box()); await click(button('Sign in with Claude Code')); lastCall(true)
        await until(() => !document.querySelector('[role=dialog]'), 'first-run status refresh')
        check(connections[0]?.provider === 'claude-code' && firstRunRefreshes === 1, 'First-run subscription selected and onboarding refreshed')
        console.log('PASS: first-run setup shares the notice, explicit consent and verified callback')
    },
    verifyFirstRunApi: async () => {
        await click(launcher('claude'))
        await click(box()); await click(method('anthropic'))
        await click(method('claude-code')); check(!box()?.checked, 'Switching methods clears first-run consent')
        await click(method('anthropic'))
        const panel = row('anthropic')
        await fill(panel.querySelector('input')!)
        await click(button('Connect', panel))
        check(firstRunRefreshes === 2 && apiProviders.at(-1) === 'anthropic' && !document.querySelector('[role=dialog]'), 'First-run API verification refreshes onboarding exactly once')
        await click(launcher('muse')); await click(button('Connect', row('muse')))
        check(firstRunRefreshes === 3 && connections.some(c => c.provider === 'muse'), 'Agent setup uses the provider bridge')
        await click(launcher('claude')); await click(button('Close dialog', document))
        check(document.activeElement === launcher('claude'), 'Close restores launcher focus')
        console.log('PASS: first-run API callback, chooser focus, modal dismissal and discarded drafts')
    },
    failureStates: async () => {
        installed = false; await click(button('Refresh Claude Code status'))
        check(!box() && text().includes('Install Claude Code'), 'Missing installation')
        installed = true; detectionFailure = true; await click(button('Refresh Claude Code status'))
        check(!box() && text().includes('Could not check') && !text().includes('raw process'), 'Safe detection failure')
        detectionFailure = false; await click(button('Refresh Claude Code status')); check(!!box(), 'Retry detection')
        hold = true; await click(box()); await click(button('Sign in with Claude Code'))
        listFailure = true; mount(); await wait(240)
        check(cancellations === 4 && !row() && document.body.innerText.includes('Could not refresh provider'), 'Unmount cancels pending login; list failure does not imply empty inventory')
        pending.shift()!(); listFailure = false; await click(button('Retry', document)); await until(() => !!launcher('claude'), 'retry inventory')
        ;(window as any).devscope.onboarding = { ...onboarding, cancelClaudeCode: undefined }
        mount(); await wait(220); await expand()
        check(!box() && text().includes('Update Zyra Desktop'), 'Old hosts fail closed')
        console.log('PASS: narrow light notice, missing installation, error, retry, navigation cleanup, unsupported host')
        let selected = ''
        root.render(<ChatDefaultModelPicker value={subscription.model} models={[subscription, apiConnection].map(item => ({ id: item.model, label: 'Example' }))}
            onValueChange={value => { selected = value }} />)
        await wait(); await click(button('Choose model', document))
        const list = document.querySelector<HTMLElement>('[role=listbox]')!
        const tabs = document.querySelector<HTMLElement>('[data-model-chooser] [role=tablist]')!
        check(tabs.innerText.includes('Claude subscription') && tabs.innerText.includes('Claude API') && tabs.querySelectorAll('img').length === 2, 'Picker shows distinct Claude tabs and both marks')
        check(list.querySelectorAll('[role=option]').length === 1 && list.querySelector('[role=option]')?.getAttribute('aria-label')?.includes('Claude subscription'), 'Only the active Claude route is shown')
        await click(list.querySelector<HTMLButtonElement>('[role=option][aria-selected=true]'))
        check(selected === subscription.model, 'Picker returns the subscription model ID')
        console.log('PASS: real Settings model picker preserves both Claude identities')
    }
}
