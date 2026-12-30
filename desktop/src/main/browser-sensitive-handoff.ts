import type { WebContents } from 'electron'
import { AgentControlError } from './agent-control/control-errors'

type State = Readonly<{ epoch: number; paused: boolean; origin: string | null }>
const states = new WeakMap<WebContents, State>()
const listeners = new Set<(guest: WebContents, state: State) => void>()
let epoch = 0

function originOf(guest: WebContents) {
    try {
        const url = new URL(guest.getURL())
        if (/^https?:$/.test(url.protocol)) return url.origin
    } catch { /* closed or opaque */ }
    return null
}

export function sensitiveBrowserState(guest: WebContents): State {
    const state = states.get(guest)
    return { epoch: state?.epoch ?? 0, paused: !!state?.paused, origin: originOf(guest) }
}

export function onSensitiveBrowserChange(listener: (guest: WebContents, state: State) => void) {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
}

function transition(guest: WebContents, paused: boolean) {
    const state = Object.freeze({ paused, epoch: ++epoch, origin: originOf(guest) })
    states.set(guest, state)
    for (const listener of listeners) {
        try { listener(guest, state) } catch { /* a closed UI must not prevent other revocations */ }
    }
    return state
}

export function pauseSensitiveBrowser(guest: WebContents) { return transition(guest, true) }

export function handBackSensitiveBrowser(guest: WebContents, expectedEpoch: number): boolean {
    const state = states.get(guest)
    if (!state?.paused || state.epoch !== expectedEpoch || guest.isDestroyed() || !state.origin || originOf(guest) !== state.origin) return false
    transition(guest, false)
    return true
}

export function assertBrowserAvailable(guest: WebContents, expectedEpoch?: number) {
    const state = states.get(guest)
    if (state?.paused || (expectedEpoch !== undefined && expectedEpoch !== (state?.epoch ?? 0))) {
        throw new AgentControlError('CONTROL_TARGET_BLOCKED', 'Browser control and capture paused. Complete sign-in manually and explicitly return control.')
    }
    return state?.epoch ?? 0
}

// Only a boolean leaves the isolated world. Never sample field values or document text.
const probe = String.raw`(() => {
    const inspect = root => {
        for (const node of root.querySelectorAll('*')) {
            if (node.localName === 'iframe' && node.contentDocument && inspect(node.contentDocument)) return true
            if (node.shadowRoot && inspect(node.shadowRoot)) return true
            if (!node.matches('input,textarea,button,select,[role=button],[role=textbox],[contenteditable=true]')) continue
            if (!node.getClientRects().length && node !== root.activeElement) continue
            if (node.matches('button,[role=button]') && /^(allow|approve|grant access)$/i.test(node.textContent.trim())) return true
            const label = [node.type, node.name, node.id, node.autocomplete, node.placeholder, node.getAttribute('aria-label'),
                Array.from(node.labels || [], label => label.textContent).join(' '),
                node.matches('button,[role=button]') ? node.textContent : ''].join(' ')
            if (/pass(word|code|key)|one[\s_-]?time|(?:^|\W)(otp|totp|mfa|2fa)(?:\W|$)|verification[\s_-]?code|security[\s_-]?code|credential|authorize|consent|allow access|choose (an? )?account|sign in with/i.test(label)) return true
        }
        return false
    }
    return inspect(document)
})()`

export async function checkBrowserPrivacy(guest: WebContents, expectedEpoch = assertBrowserAvailable(guest)) {
    assertBrowserAvailable(guest, expectedEpoch)
    let sensitive: boolean
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
        sensitive = await Promise.race([
            guest.executeJavaScriptInIsolatedWorld(997, [{ code: probe }], false),
            new Promise<never>((_, reject) => { timer = setTimeout(reject, 2_000) })
        ]) !== false
    } catch {
        throw new AgentControlError('CONTROL_TARGET_BLOCKED', 'Cannot verify Browser privacy. Retry after loading.')
    } finally { clearTimeout(timer) }
    assertBrowserAvailable(guest, expectedEpoch)
    if (sensitive) pauseSensitiveBrowser(guest)
    assertBrowserAvailable(guest, expectedEpoch)
}
