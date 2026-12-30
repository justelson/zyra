import { useCallback, useEffect, useRef, useState } from 'react'
import { Bell, Camera, Clipboard, KeyRound, MapPin, Mic, SlidersHorizontal, UserRound, X } from 'lucide-react'
import type { BrowserSiteState, SiteCapability, SitePrompt, SiteReply, SiteRule } from '@shared/browser-site-access'
import { AnchoredNativeOverlay } from './ui/AnchoredNativeOverlay'
import { addOverlayEventListener } from './ui/native-overlay-events'
import './browser-site-controls.css'

const capabilities = {
    microphone: { title: 'Microphone', action: 'use your microphone', Icon: Mic },
    camera: { title: 'Camera', action: 'use your camera', Icon: Camera },
    notifications: { title: 'Notifications', action: 'send notifications', Icon: Bell },
    geolocation: { title: 'Location', action: 'know your location', Icon: MapPin },
    'clipboard-read': { title: 'Clipboard', action: 'read your clipboard', Icon: Clipboard }
} satisfies Record<SiteCapability, unknown>

function PermissionQuestion({ prompt, respond, isPrivate }: {
    prompt: SitePrompt; respond: (reply: SiteReply) => void; isPrivate: boolean
}) {
    const [ready, setReady] = useState(false)
    useEffect(() => {
        const timer = window.setTimeout(() => setReady(true), 350)
        return () => window.clearTimeout(timer)
    }, [])
    const { id } = prompt
    if (prompt.kind === 'notice') return <p role="status">{prompt.message}</p>
    if (prompt.kind === 'passkey') return <>
        <p>Choose a passkey for <bdi>{prompt.relyingParty}</bdi>.</p>
        <div className="zyra-site-actions">
            {prompt.accounts.map(account => <button type="button" key={account.choice} disabled={!ready}
                onClick={() => respond({ id, action: 'select', choice: account.choice })}><UserRound size={15} /><bdi>{account.label}</bdi></button>)}
            <button type="button" onClick={() => respond({ id, action: 'dismiss' })}>Cancel</button>
        </div>
    </>
    const action = prompt.capabilities.length === 2 ? 'use your microphone and camera' : capabilities[prompt.capabilities[0]].action
    return <>
        <p>Allow this site to {action}?</p>
        <div className="zyra-site-actions">
            <button type="button" disabled={!ready} onClick={() => respond({ id, action: 'once' })}>Allow once<span>Until you leave this page</span></button>
            {prompt.remember && <button type="button" disabled={!ready} onClick={() => respond({ id, action: 'always' })}>Always allow on this site</button>}
            <button type="button" disabled={!ready} onClick={() => respond({ id, action: 'block' })}>Block<span>{isPrivate ? 'Until Incognito closes' : 'Until reset'}</span></button>
        </div>
    </>
}

export function SiteDecisions({ rules, reset, showSites = false }: {
    rules: SiteRule[]; reset: (rule: SiteRule) => void; showSites?: boolean
}) {
    return <div className="zyra-site-decisions">
        {rules.map(rule => {
            const { title, Icon } = capabilities[rule.capability]
            const reload = rule.decision !== 'block'
            return <div key={rule.id}>
                <Icon size={14} />
                <div>
                    {(showSites || rule.origin !== rule.embedding) && <bdi>{rule.origin}</bdi>}
                    {showSites && rule.embedding !== rule.origin && <span>On <bdi>{rule.embedding}</bdi></span>}
                    {title}<span>{rule.decision === 'once' ? 'Allowed on this page' : reload ? 'Allowed' : 'Blocked'}</span>
                </div>
                <button type="button" onClick={() => reset(rule)}>{reload ? 'Reset & reload' : 'Reset'}</button>
            </div>
        })}
        {rules.some(rule => rule.decision === 'allow') && <p>Resetting access reloads open pages on this site in this profile.</p>}
    </div>
}

/** The guest never hosts these buttons. Main resolves the visible document, grants and callbacks. */
export function BrowserSiteControls({ tabId }: { tabId: string }) {
    const api = window.devscope.browserSite!
    const anchor = useRef<HTMLButtonElement>(null)
    const panel = useRef<HTMLDivElement>(null)
    const [state, setState] = useState<BrowserSiteState | null>(null)
    const [open, setOpen] = useState(false)
    const [, resized] = useState(0)
    const [error, setError] = useState(false)
    const revision = useRef(0)
    const refresh = useCallback(() => {
        const expected = ++revision.current
        void api.current(tabId).then(next => {
            if (expected !== revision.current) return
            setState(next)
            if (!next || next.prompt) setOpen(false)
        }).catch(() => { if (expected === revision.current) setState(null) })
    }, [api, tabId])
    useEffect(() => {
        const unsubscribe = api.onChanged(refresh)
        window.addEventListener('focus', refresh)
        refresh()
        return () => { ++revision.current; unsubscribe(); window.removeEventListener('focus', refresh) }
    }, [api, refresh])
    const prompt = state?.prompt
    const showing = !!prompt || open
    const respond = useCallback((reply: SiteReply) => {
        void api.respond(reply).then(refresh, refresh)
    }, [api, refresh])
    const dismiss = useCallback(() => {
        if (prompt) respond({ id: prompt.id, action: 'dismiss' })
        setOpen(false)
        setError(false)
    }, [prompt, respond])
    useEffect(() => {
        if (!showing) return
        const removeKey = addOverlayEventListener('keydown', event => {
            if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); dismiss() }
            if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault()
        }, true)
        const removePointer = addOverlayEventListener('pointerdown', event => {
            if (!event.composedPath().includes(panel.current!) && !event.composedPath().includes(anchor.current!)) dismiss()
        }, true)
        const resize = () => resized(value => value + 1)
        window.addEventListener('resize', resize)
        return () => { removeKey(); removePointer(); window.removeEventListener('resize', resize) }
    }, [showing, dismiss])
    if (!state) return null
    const media = state.rules.find(rule => rule.decision !== 'block' && ['microphone', 'camera'].includes(rule.capability))
    const paused = state.handoff.paused
    const Icon = prompt?.kind === 'passkey' ? KeyRound : prompt?.kind === 'permission' ? capabilities[prompt.capabilities[0]].Icon
        : paused ? UserRound : media ? capabilities[media.capability].Icon : SlidersHorizontal
    const label = paused ? 'Manual sign-in · Control and capture paused' : media ? `${capabilities[media.capability].title} allowed · Site permissions` : 'Site permissions'
    // The native document is cropped to the panel. Its vw/vh would feed each resize back into itself.
    const rect = anchor.current?.getBoundingClientRect()
    const width = Math.min(322, window.innerWidth - 12)
    const left = rect?.left ?? 0
    const offset = Math.max(6 - left, Math.min(0, window.innerWidth - left - width - 6))
    const maxHeight = Math.min(480, window.innerHeight - (rect?.bottom ?? 0) - 13)
    const change = (work: Promise<boolean>) => {
        void work.then(ok => { setError(!ok); if (ok) setOpen(false); refresh() }, () => setError(true))
    }
    return <>
        <button type="button" ref={anchor} className="zyra-site-trigger" data-highlight={!!(paused || media || prompt)}
            aria-label={label} title={label} aria-expanded={showing} onClick={() => showing ? dismiss() : setOpen(true)}>
            <Icon size={14} />{paused && <span>Manual</span>}
        </button>
        {showing && <AnchoredNativeOverlay anchorRef={anchor} inputRegionRef={panel} focusOnPresent>
            <div ref={panel} role="dialog" aria-label={prompt?.kind === 'passkey' ? 'Choose a passkey' : 'Site permissions'}
                className="zyra-site-panel" style={{ left: offset, width, maxHeight }} onClick={event => event.stopPropagation()}>
                <header><Icon size={16} /><strong><bdi>{prompt?.origin || state.origin}</bdi></strong>
                    <button type="button" aria-label="Close" data-native-overlay-autofocus onClick={dismiss}><X size={15} /></button>
                </header>
                {prompt && prompt.embedding !== prompt.origin && <p>Embedded on <bdi>{prompt.embedding}</bdi></p>}
                {prompt ? <PermissionQuestion key={prompt.id} prompt={prompt} respond={respond} isPrivate={state.private} /> : <>
                    {state.rules.length ? <SiteDecisions rules={state.rules} reset={rule => change(api.reset(tabId, rule.id))} /> : <p>No permissions set for this site.</p>}
                    {paused && <p>Control and capture are paused. Finish signing in before returning control.</p>}
                    <button type="button" className="zyra-site-handoff" onClick={() => change(api.handoff(tabId, state.handoff.epoch, !paused))}>
                        {paused ? 'Return control' : 'Pause control and capture'}
                    </button>
                    {error && <p role="alert">This page changed or the choice could not be saved. Try again.</p>}
                </>}
            </div>
        </AnchoredNativeOverlay>}
    </>
}
