import { randomUUID } from 'node:crypto'
import { BrowserWindow, systemPreferences, webContents, type Session, type WebContents, type WebFrameMain } from 'electron'
import {
    BROWSER_SITE_IPC, type BrowserSiteState, type DeviceKind, type SiteCapability, type SitePair, type SitePrompt, type SiteReply, type SiteRule
} from '../shared/browser-site-access'
import { BrowserSiteRules, canRememberAllow, policyFeature, requestedCapabilities, secureSite, siteRuleKey } from './browser-site-rules'
import { canRequestDevice, fileRequest, installSiteChoosers, registerBluetoothChooser, type ChoiceHost, type ChoiceRequest } from './browser-site-choosers'
import { isBackgroundBrowserInput } from './browser-input-ownership'
import { isBrowserSignInStep } from '../shared/browser-url-sanitization'
import { BrowserServerAuth } from './browser-server-auth'
import { handBackSensitiveBrowser, onSensitiveBrowserChange, pauseSensitiveBrowser, sensitiveBrowserState } from './browser-sensitive-handoff'

export interface SitePresentation {
    tabId: string
    visible: () => boolean
}
type Profile = { rules: BrowserSiteRules; choices: ChoiceHost; dispose: () => void }
type Target = SitePresentation & {
    page: WebContents; owner: WebContents; profile: Profile
    grants: Map<WebFrameMain, Map<string, SiteRule>>
    prompts: number[]
}
type Document = SitePair & { target: Target; frame: WebFrameMain; token: string; top: WebFrameMain; owner: WebContents }
type RequestDetails = Electron.PermissionRequest & { securityOrigin?: string; mediaTypes?: string[] }
type PermissionCallback = (allowed: boolean) => void
type Pending = {
    document: Document; prompt: SitePrompt; timer: NodeJS.Timeout; opened: number; ready: boolean
    permissions?: { capabilities: SiteCapability[]; callbacks: PermissionCallback[] }
    passkey?: { choices: Map<string, string>; callback: (id?: string) => void }
    chooser?: { choices: Map<string, string>; select: ChoiceRequest['select'] }
}

function visible(target: Target, requireFocus: boolean) {
    try {
        if (target.page.isDestroyed() || target.owner.isDestroyed() || !target.visible()) return false
        const window = BrowserWindow.fromWebContents(target.owner)
        return !!window && !window.isDestroyed() && window.webContents === target.owner && window.isVisible()
            && !window.isMinimized() && (!requireFocus || window.isFocused())
    } catch { return false }
}

function liveFrame(target: Target, frame: WebFrameMain | null): Document | null {
    try {
        if (!frame || frame.isDestroyed() || frame.detached || target.page.isDestroyed()) return null
        const top = target.page.mainFrame
        if (frame !== top && (frame.parent !== top || !top.frames.includes(frame))) return null
        const origin = secureSite(frame.origin), embedding = secureSite(top.origin)
        // Exclude opaque/inherited documents, navigating frames and ambiguous nested embeddings.
        if (!origin || !embedding || secureSite(frame.url) !== origin || secureSite(top.url) !== embedding) return null
        return { target, owner: target.owner, frame, token: frame.frameToken, top, origin, embedding }
    } catch { return null }
}

function resolveFrame(target: Target, details: Electron.PermissionRequest | Electron.PermissionCheckHandlerHandlerDetails, requestingOrigin?: string) {
    try {
        if (!details.requestingUrl || typeof details.isMainFrame !== 'boolean') return null
        const top = target.page.mainFrame
        // Electron's permission handlers do not expose a frame ID. Never guess between identical subframes.
        const matches = details.isMainFrame ? [top] : top.framesInSubtree.filter(f => f !== top && f.url === details.requestingUrl)
        if (matches.length !== 1 || matches[0].url !== details.requestingUrl) return null
        const doc = liveFrame(target, matches[0])
        if (!doc || (requestingOrigin !== undefined && secureSite(requestingOrigin) !== doc.origin)) return null
        if ('securityOrigin' in details && secureSite(details.securityOrigin) !== doc.origin) return null
        if ('embeddingOrigin' in details && secureSite(details.embeddingOrigin) !== doc.embedding) return null
        return doc
    } catch { return null }
}

function systemBlock(capabilities: SiteCapability[]): string | undefined {
    if (process.platform !== 'win32' && process.platform !== 'darwin') return
    for (const capability of capabilities) {
        if (capability !== 'microphone' && capability !== 'camera') continue
        let status: ReturnType<typeof systemPreferences.getMediaAccessStatus>
        try { status = systemPreferences.getMediaAccessStatus(capability) }
        catch { return `Could not check system ${capability} access. Check your system privacy settings.` }
        if (status === 'denied' || status === 'restricted') {
            return `${process.platform === 'win32' ? 'Windows' : 'macOS'} has blocked ${capability} access for Zyra. Check your system privacy settings.`
        }
    }
}

function label(value?: string) { return value?.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 100) }
function notify(owner: WebContents) {
    // Never broadcast origins, account names, request IDs or choices. The active chrome must read its own state.
    try { if (!owner.isDestroyed()) owner.send(BROWSER_SITE_IPC.changed) } catch { /* Owner is closing. */ }
}
function deliver(callback: () => void) {
    // Chromium can invalidate an outstanding callback on abort/teardown. Still settle every coalesced caller.
    try { callback() } catch { /* Already gone. */ }
}

export class BrowserSiteAccess {
    private profiles = new Map<Session, Profile>()
    private targets = new Map<WebContents, Target>()
    private pending = new Map<WebContents, Pending>()
    private owners = new WeakSet<WebContents>()
    private presented = new WeakSet<WebContents>()
    private server = new BrowserServerAuth()
    // Device IDs never leave main. Replacing or deleting a document grant drops its device authority.
    private devices = new WeakMap<SiteRule, Set<string>>()

    constructor() {
        onSensitiveBrowserChange(page => {
            const target = this.targets.get(page)
            if (target) notify(target.owner)
        })
    }

    hasPrompt(owner: WebContents): boolean {
        return this.pending.has(owner) || this.server.has(owner)
    }

    handoff(owner: WebContents, tabId: string, epoch: number, pause: boolean) {
        const target = this.find(owner, tabId)
        if (!target || !visible(target, true) || this.hasPrompt(owner) || typeof pause !== 'boolean') return false
        const state = sensitiveBrowserState(target.page)
        if (state.epoch !== epoch || state.paused === pause || !state.origin || secureSite(target.page.mainFrame.origin) !== state.origin) return false
        if (!pause) return handBackSensitiveBrowser(target.page, epoch)
        pauseSensitiveBrowser(target.page)
        return true
    }

    show(page: WebContents) {
        const target = this.targets.get(page)
        if (!target || this.presented.has(page)) return
        this.presented.add(page)
        notify(target.owner)
    }

    attach(session: Session) {
        if (this.profiles.has(session)) return
        const select = (_event: Electron.Event, details: Electron.SelectWebauthnAccountDetails, callback: (id?: string) => void) => {
            this.selectAccount(session, details, callback)
        }
        const choices = this.choiceHost(session)
        const disposeChoosers = installSiteChoosers(session, choices)
        this.profiles.set(session, {
            rules: new BrowserSiteRules(session.isPersistent() ? session.storagePath : null), choices,
            dispose: () => { session.removeListener('select-webauthn-account', select); disposeChoosers() }
        })
        session.on('select-webauthn-account', select)
    }

    register(page: WebContents, owner: WebContents, presentation: SitePresentation) {
        const profile = this.profiles.get(page.session)
        if (!profile || this.targets.has(page)) return
        const target: Target = { ...presentation, page, owner, profile, grants: new Map(), prompts: [] }
        this.targets.set(page, target)
        registerBluetoothChooser(page, profile.choices)
        this.watchOwner(owner)
        this.server.register(page, () => target.owner, () => this.targets.get(page) === target && this.profiles.get(page.session) === profile
            && !this.pending.has(target.owner) && visible(target,true))
        const reset = () => {
            this.hide(page)
            target.grants.clear()
            notify(target.owner)
        }
        page.on('did-start-navigation', event => {
            if (event.isMainFrame && isBrowserSignInStep(event.url)) pauseSensitiveBrowser(page)
            if (event.isSameDocument) return
            if (event.isMainFrame) return reset()
            const pending = this.pending.get(target.owner)
            if (pending?.document.target === target && pending.document.frame !== pending.document.top) this.finish(pending)
            const frame = event.frame
            for (const granted of target.grants.keys()) {
                if (granted !== page.mainFrame && (!frame || granted === frame || granted.isDestroyed())) target.grants.delete(granted)
            }
            notify(target.owner)
        })
        page.on('did-navigate', (_event, url) => {
            // A request from the outgoing document can race navigation start. Invalidate again on commit.
            reset()
            if (sensitiveBrowserState(page).paused || isBrowserSignInStep(url)) pauseSensitiveBrowser(page)
        })
        page.on('did-navigate-in-page', (_event, url, main) => {
            if (main && (sensitiveBrowserState(page).paused || isBrowserSignInStep(url))) pauseSensitiveBrowser(page)
        })
        page.on('did-frame-navigate', () => {
            for (const frame of target.grants.keys()) if (!liveFrame(target, frame)) target.grants.delete(frame)
            notify(target.owner)
        })
        page.on('render-process-gone', reset)
        page.once('destroyed', () => { this.targets.delete(page); reset() })
    }

    private watchOwner(owner: WebContents) {
        if (this.owners.has(owner)) return
        this.owners.add(owner)
        const cancel = () => {
            this.server.cancel(owner)
            const pending = this.pending.get(owner)
            if (pending) this.finish(pending)
        }
        const lost = () => {
            cancel()
            for (const target of this.targets.values()) if (target.owner === owner) target.grants.clear()
        }
        owner.once('destroyed', lost)
        owner.on('render-process-gone', lost)
        owner.on('did-start-navigation', event => { if (event.isMainFrame && !event.isSameDocument) lost() })
        const window = BrowserWindow.fromWebContents(owner)
        window?.on('blur', cancel)
        window?.on('hide', cancel)
        window?.on('minimize', cancel)
    }

    hide(page: WebContents) {
        this.presented.delete(page)
        const target = this.targets.get(page)
        if (!target) return
        this.server.cancel(target.owner, page)
        const pending = this.pending.get(target.owner)
        if (pending?.document.target === target) this.finish(pending)
    }

    transfer(page: WebContents, owner: WebContents) {
        const target = this.targets.get(page)
        if (!target) return
        this.hide(page)
        notify(target.owner)
        target.owner = owner
        if (sensitiveBrowserState(page).paused) pauseSensitiveBrowser(page)
        this.watchOwner(owner)
        notify(owner)
    }

    dispose(session: Session) {
        const profile = this.profiles.get(session)
        if (!profile) return
        this.profiles.delete(session)
        profile.dispose()
        for (const target of this.targets.values()) if (target.profile === profile) {
            this.hide(target.page)
            target.grants.clear()
            this.targets.delete(target.page)
        }
    }

    private decision(doc: Document, capability: SiteCapability) {
        return doc.target.profile.rules.get(doc, capability)?.decision
            ?? doc.target.grants.get(doc.frame)?.get(siteRuleKey(doc, capability))?.decision
    }

    private *foregroundPages() {
        for (const target of this.targets.values()) if (visible(target, true) && !isBackgroundBrowserInput(target.page)) yield target.page
    }

    deviceCheck(session: Session, page: WebContents | null, origin: string, details: Electron.PermissionCheckHandlerHandlerDetails) {
        return canRequestDevice(session, origin, details, this.foregroundPages(), page)
    }

    private choiceHost(session: Session): ChoiceHost {
        const resolve = (frame: WebFrameMain | null, origin?: string) => {
            try {
                const page = frame && webContents.fromFrame(frame)
                if (!page || page.session !== session || page.mainFrame !== frame || isBackgroundBrowserInput(page)) return null
                const target = this.targets.get(page)
                const doc = target && visible(target, true) && liveFrame(target, frame)
                if (!doc || (origin !== undefined && secureSite(origin) !== doc.origin)) return null
                return doc
            } catch { return null }
        }
        return {
            eligible: (frame, origin) => {
                const doc = resolve(frame, origin)
                return !!doc && (origin === undefined || !sensitiveBrowserState(doc.target.page).paused)
            },
            choose: (frame, request) => {
                const doc = resolve(frame)
                if (!doc) return false
                if (request.capability === 'display-capture' && sensitiveBrowserState(doc.target.page).paused) {
                    this.notice(doc, 'Screen sharing is paused during manual sign-in.')
                    return false
                }
                const current = this.pending.get(doc.owner)
                const prior = new Map<string, string>()
                if (request.capability === 'bluetooth' && current?.chooser && current.document.frame === frame && current.document.token === doc.token) {
                    for (const [choice, id] of current.chooser.choices) prior.set(id, choice)
                }
                const choices = new Map<string, string>()
                const options = request.options.slice(0, 100).filter(option => !!option.id).map(option => {
                    const choice = prior.get(option.id) ?? randomUUID()
                    choices.set(choice, option.id)
                    return { choice, label: option.label }
                })
                // Bluetooth discovery sends successive snapshots for one outstanding picker.
                if (request.capability === 'bluetooth' && current?.chooser && current.prompt.kind === 'chooser'
                    && current.prompt.capability === 'bluetooth' && current.document.frame === frame && current.document.token === doc.token) {
                    current.chooser = { choices, select: request.select }
                    current.prompt.options = options
                    notify(doc.owner)
                    return true
                }
                return this.offer(doc, { id: randomUUID(), origin: doc.origin, embedding: doc.embedding,
                    kind: 'chooser', capability: request.capability, options }, { chooser: { choices, select: request.select } })
            },
            permitted: (kind, origin, id) => this.deviceAllowed(session, kind, origin, id)
        }
    }

    private deviceAllowed(session: Session, kind: DeviceKind, origin: string, id: string) {
        // Electron supplies an origin but no requesting frame here. Deny ambiguous same-origin targets.
        const site = secureSite(origin)
        if (!site) return false
        let found = false
        for (const target of this.targets.values()) {
            if (target.page.isDestroyed() || target.page.session !== session) continue
            const frame = target.page.mainFrame
            if (frame.framesInSubtree.some(child => child !== frame && secureSite(child.origin) === site)) return false
            if (secureSite(frame.origin) !== site) continue
            if (found || !visible(target, true) || !liveFrame(target, frame)) return false
            const rule = target.grants.get(frame)?.get(siteRuleKey({ origin: site, embedding: site }, kind))
            if (!rule || !this.devices.get(rule)?.has(id)) return false
            found = true
        }
        return found
    }

    check(session: Session, page: WebContents, permission: string, origin: string, details: Electron.PermissionCheckHandlerHandlerDetails) {
        const target = this.targets.get(page)
        if (!target || page.session !== session || !visible(target, false)) return false
        const doc = resolveFrame(target, details, origin)
        const capabilities = requestedCapabilities(permission, details.mediaType ? [details.mediaType] : [])
        if (!doc || !capabilities.length || systemBlock(capabilities)) return false
        if (permission === 'clipboard-read' && !page.isFocused()) return false
        return capabilities.every(cap => ['once', 'allow'].includes(this.decision(doc, cap) || ''))
    }

    request(session: Session, page: WebContents, permission: string, details: RequestDetails, callback: PermissionCallback) {
        const target = this.targets.get(page)
        if (!target || page.session !== session || !visible(target, true)) return callback(false)
        if (permission === 'fileSystem') {
            const request = fileRequest(page, details, callback)
            if (!request || !target.profile.choices.choose(page.mainFrame, request)) callback(false)
            return
        }
        const doc = resolveFrame(target, details)
        // In Electron 43 a display request first arrives as media with no camera/mic types.
        // Only admit it to the separate, gesture-bound source picker. No source is granted here.
        if (doc && (permission === 'display-capture' || permission === 'media' && Array.isArray(details.mediaTypes)
            && details.mediaTypes.length === 0 && !!details.securityOrigin)) {
            if (sensitiveBrowserState(page).paused) {
                this.notice(doc, 'Screen sharing is paused during manual sign-in.')
                return callback(false)
            }
            return callback(!this.pending.has(doc.owner) && !this.server.has(doc.owner) && target.profile.choices.eligible(doc.frame, doc.origin))
        }
        const capabilities = requestedCapabilities(permission, details.mediaTypes)
        if (!doc || !capabilities.length || (permission === 'media' && !details.securityOrigin)
            || (permission === 'clipboard-read' && !page.isFocused())
            || capabilities.some(cap => this.decision(doc, cap) === 'block')) return callback(false)
        const error = systemBlock(capabilities)
        if (error) {
            this.notice(doc, error)
            return callback(false)
        }
        const needs = capabilities.filter(cap => !this.decision(doc, cap))
        if (!needs.length) return callback(true)
        const current = this.pending.get(doc.owner)
        if (current?.permissions && current.document.frame === doc.frame && current.document.token === doc.token
            && current.document.target === target && current.permissions.capabilities.join() === capabilities.join()
            && current.permissions.callbacks.length < 8) {
            current.permissions.callbacks.push(callback)
            return
        }
        const prompt: SitePrompt = {
            id: randomUUID(), origin: doc.origin, embedding: doc.embedding, kind: 'permission', capabilities: needs,
            remember: session.isPersistent() && needs.every(canRememberAllow)
        }
        if (!this.offer(doc, prompt, { permissions: { capabilities, callbacks: [callback] } })) callback(false)
    }

    private selectAccount(session: Session, details: Electron.SelectWebauthnAccountDetails, callback: (id?: string) => void) {
        try {
            const frame = details.frame
            const page = frame && webContents.fromFrame(frame)
            const target = page && this.targets.get(page)
            const doc = target && liveFrame(target, frame)
            if (doc && page?.session === session && visible(doc.target, true) && details.accounts.length && details.accounts.length <= 100) {
                const host = new URL(doc.origin).hostname
                const relyingParty = details.relyingPartyId
                // Electron 43 does not signal AbortController cancellation. Chromium permits only
                // one operation per frame. A new chooser must retire that frame's stale picker.
                const previous = this.pending.get(doc.owner)
                if (previous?.passkey && previous.document.frame === doc.frame) this.finish(previous)
                const choices = new Map<string, string>()
                const accounts = details.accounts.map((account, index) => {
                    const choice = randomUUID()
                    choices.set(choice, account.credentialId)
                    const name = label(account.name), display = label(account.displayName)
                    return { choice, label: name || display || `Account ${index + 1}` }
                })
                if (relyingParty && (host === relyingParty || host.endsWith(`.${relyingParty}`)) && [...choices.values()].every(Boolean)
                    && this.offer(doc, { id: randomUUID(), origin: doc.origin, embedding: doc.embedding, kind: 'passkey', relyingParty, accounts }, { passkey: { choices, callback } })) return
            }
        } catch { /* The requesting frame can disappear while reading details. */ }
        deliver(() => callback())
    }

    private notice(doc: Document, message: string) {
        this.offer(doc, { id: randomUUID(), origin: doc.origin, embedding: doc.embedding, kind: 'notice', message }, {})
    }

    private offer(document: Document, prompt: SitePrompt, request: Pick<Pending, 'permissions' | 'passkey' | 'chooser'>) {
        const { target, owner } = document
        if (this.pending.has(owner) || this.server.has(owner)) return false
        const opened = Date.now()
        target.prompts = target.prompts.filter(time => opened - time < 10_000)
        if (target.prompts.length >= 5) return false
        target.prompts.push(opened)
        const timer = setInterval(() => {
            if (Date.now() - opened > 45_000 || !this.valid(document)) this.finish(pending)
        }, 200)
        const pending: Pending = { document, prompt, opened, timer, ready: false, ...request }
        this.pending.set(owner, pending)
        const show = () => {
            if (this.pending.get(owner) !== pending) return
            if (!this.valid(document)) return this.finish(pending)
            pending.ready = true
            if (prompt.kind === 'passkey') pauseSensitiveBrowser(target.page)
            notify(owner)
        }
        // Chromium still enforces the frame's policy at device creation. Electron can ask even
        // for a disabled feature; suppress unnecessary prompts using a read-only, isolated probe.
        const features = prompt.kind === 'permission' ? prompt.capabilities.map(policyFeature).filter(Boolean) : []
        if (features.length && document.frame === document.top) {
            const code = `${JSON.stringify(features)}.every(feature => document.featurePolicy?.allowsFeature(feature) === true)`
            void target.page.executeJavaScriptInIsolatedWorld(996, [{ code }], false).then(
                supported => supported === true ? show() : this.finish(pending), () => this.finish(pending))
        } else show()
        return true
    }

    private valid(doc: Document) {
        const current = liveFrame(doc.target, doc.frame)
        return !!current && current.top === doc.top && current.token === doc.token && current.owner === doc.owner
            && current.origin === doc.origin && current.embedding === doc.embedding
            && this.targets.get(doc.target.page) === doc.target && visible(doc.target, true)
    }

    respond(owner: WebContents, reply: SiteReply) {
        const pending = this.pending.get(owner)
        if (!pending?.ready || pending.prompt.id !== reply?.id) return false
        if (reply.action !== 'dismiss' && Date.now() - pending.opened < 250) return false
        return this.finish(pending, reply)
    }

    private finish(pending: Pending, reply?: SiteReply) {
        const { document: doc, prompt, permissions, passkey, chooser } = pending
        if (this.pending.get(doc.owner) !== pending) return false
        this.pending.delete(doc.owner)
        clearInterval(pending.timer)
        const valid = !!reply && Date.now() - pending.opened <= 45_000 && this.valid(doc)
        let allowed = false
        let failure: string | undefined
        if (chooser && prompt.kind === 'chooser') {
            const { capability } = prompt
            const choice = valid && reply?.action === 'select' && !isBackgroundBrowserInput(doc.target.page)
                && (capability !== 'display-capture' || !sensitiveBrowserState(doc.target.page).paused)
                && (!['serial', 'bluetooth', 'file-read', 'file-write'].includes(capability) || !doc.top.frames.length)
                ? chooser.choices.get(reply.choice) : undefined
            if (choice) {
                const grants = doc.target.grants.get(doc.frame) ?? new Map<string, SiteRule>()
                const key = siteRuleKey(doc, capability)
                const rule = grants.get(key) ?? { id: randomUUID(), origin: doc.origin, embedding: doc.embedding, decision: 'once', capability }
                if (['usb', 'serial', 'hid'].includes(capability)) {
                    const ids = this.devices.get(rule) ?? new Set<string>()
                    ids.add(choice)
                    this.devices.set(rule, ids)
                }
                grants.set(key, rule)
                doc.target.grants.set(doc.frame, grants)
            }
            deliver(() => chooser.select(choice))
        }
        if (passkey) {
            const selected = valid && reply?.action === 'select' && passkey.choices.get(reply.choice)
            deliver(() => selected ? passkey.callback(selected) : passkey.callback())
        }
        if (permissions && prompt.kind === 'permission') {
            if (valid && !permissions.capabilities.some(cap => this.decision(doc, cap) === 'block')) {
                failure = systemBlock(permissions.capabilities)
                if (!failure && reply?.action === 'once') {
                    const frameRules = doc.target.grants.get(doc.frame) || new Map<string, SiteRule>()
                    for (const capability of prompt.capabilities) frameRules.set(siteRuleKey(doc, capability), {
                        id: randomUUID(), origin: doc.origin, embedding: doc.embedding, capability, decision: 'once'
                    })
                    doc.target.grants.set(doc.frame, frameRules)
                    allowed = true
                } else if (!failure && (reply?.action === 'block' || (reply?.action === 'always' && prompt.remember))) {
                    const saved = doc.target.profile.rules.set(doc, prompt.capabilities, reply.action === 'block' ? 'block' : 'allow')
                    if (!saved) failure = 'Zyra could not save your choice. Access was denied.'
                    allowed = saved && reply.action === 'always'
                    if (saved) this.changedRules(doc, prompt.capabilities, reply.action === 'block')
                }
            }
            for (const callback of permissions.callbacks) deliver(() => callback(allowed))
        }
        notify(doc.owner)
        if (failure) this.notice(doc, failure)
        return valid
    }

    private find(owner: WebContents, tabId: string) {
        return [...this.targets.values()].find(t => t.owner === owner && t.tabId === tabId && visible(t, false))
    }

    current(owner: WebContents, tabId: string): BrowserSiteState | null {
        const target = this.find(owner, tabId)
        const origin = target && secureSite(target.page.mainFrame.origin)
        if (!target || !origin) return null
        const pending = this.pending.get(owner)
        const prompt = pending?.ready && pending.document.target === target && this.valid(pending.document) ? pending.prompt : undefined
        const rules = target.profile.rules.list().filter(rule => rule.embedding === origin)
        for (const [frame, grants] of target.grants) {
            if (!liveFrame(target, frame)) continue
            for (const rule of grants.values()) if (!target.profile.rules.get(rule, rule.capability)) rules.push(rule)
        }
        const { epoch, paused } = sensitiveBrowserState(target.page)
        return { origin, rules, prompt, private: !target.page.session.isPersistent(), handoff: { epoch, paused } }
    }

    reset(owner: WebContents, tabId: string, id: string) {
        const target = this.find(owner, tabId)
        const rule = target && this.current(owner, tabId)?.rules.find(r => r.id === id)
        if (!target || !rule || !visible(target, true)) return false
        return this.revoke(target.profile, rule, rule.decision === 'once' ? target : undefined)
    }

    settings(session: Session, id?: string) {
        const profile = this.profiles.get(session)
        if (!profile || !session.isPersistent()) return []
        if (id !== undefined) {
            const rule = profile.rules.list().find(r => r.id === id)
            if (!rule || !this.revoke(profile, rule)) throw new Error('Could not reset the site permission.')
        }
        return profile.rules.list()
    }

    clear(session: Session) {
        const profile = this.profiles.get(session)
        if (profile && !this.revoke(profile)) throw new Error('Could not clear site permissions.')
    }

    private revoke(profile: Profile, rule?: SiteRule, only?: Target) {
        const grantedOrigins = new Set(profile.rules.list().filter(r => r.decision === 'allow').map(r => r.embedding))
        if (!only && !profile.rules.reset(rule)) return false
        for (const target of this.targets.values()) {
            if (target.profile !== profile || (only && target !== only) || target.page.isDestroyed()) continue
            if (rule && secureSite(target.page.mainFrame.origin) !== rule.embedding) continue
            this.hide(target.page)
            const hadAccess = target.grants.size > 0
            if (rule) {
                for (const grants of target.grants.values()) grants.delete(siteRuleKey(rule, rule.capability))
            } else target.grants.clear()
            // Electron cannot terminate an individual site's live MediaStream. Reload affected documents on explicit reset.
            if (rule ? rule.decision !== 'block' : hadAccess || grantedOrigins.has(target.page.mainFrame.origin)) target.page.reload()
        }
        this.publish(profile)
        return true
    }

    private changedRules(doc: Document, capabilities: SiteCapability[], block: boolean) {
        const profile = doc.target.profile
        for (const pending of [...this.pending.values()]) {
            const current = pending.document
            if (current.target.profile === profile && current.origin === doc.origin && current.embedding === doc.embedding
                && pending.permissions?.capabilities.some(capability => capabilities.includes(capability))) this.finish(pending)
        }
        if (block) for (const target of this.targets.values()) {
            if (target.profile !== profile || target.page.isDestroyed()) continue
            let revoked = false
            for (const grants of target.grants.values()) {
                for (const capability of capabilities) if (grants.delete(siteRuleKey(doc, capability))) revoked = true
            }
            if (revoked) target.page.reload()
        }
        this.publish(profile)
    }

    private publish(profile: Profile) {
        const owners = new Set<WebContents>()
        for (const target of this.targets.values()) if (target.profile === profile) owners.add(target.owner)
        owners.forEach(notify)
    }
}

export const browserSiteAccess = new BrowserSiteAccess()
