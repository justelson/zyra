import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Bell, Bluetooth, Cable, Camera, Clipboard, Clock3, File, FilePen, Gamepad2, HardDrive, Info, Keyboard, KeyRound, MapPin, Mic, Monitor, MonitorUp, MousePointer2, Piano, SlidersHorizontal, Usb, UserRound, Volume2, X } from 'lucide-react'
import type { BrowserSiteState, SiteCapability, SitePrompt, SiteReply, SiteRule } from '@shared/browser-site-access'
import { AnchoredNativeOverlay } from './ui/AnchoredNativeOverlay'
import { addOverlayEventListener } from './ui/native-overlay-events'
import './browser-site-controls.css'

const capabilities = {
    microphone: { title: 'Microphone', action: 'use your microphone', Icon: Mic },
    camera: { title: 'Camera', action: 'use your camera', Icon: Camera },
    notifications: { title: 'Notifications', action: 'send notifications', Icon: Bell },
    geolocation: { title: 'Location', action: 'know your location', Icon: MapPin },
    'clipboard-read': { title: 'Clipboard', action: 'read your clipboard', Icon: Clipboard },
    'idle-detection': { title: 'Device activity', action: 'know when you’re away or your screen is locked', Icon: Clock3 },
    'persistent-storage': { title: 'Storage', action: 'keep its data when storage runs low', Icon: HardDrive },
    'speaker-selection': { title: 'Speakers', action: 'choose an audio output', Icon: Volume2 },
    'window-management': { title: 'Displays', action: 'see your displays and place windows on them', Icon: Monitor },
    pointerLock: { title: 'Pointer lock', action: 'lock your pointer', Icon: MousePointer2 },
    keyboardLock: { title: 'Keyboard lock', action: 'capture keyboard shortcuts in full screen', Icon: Keyboard },
    midi: { title: 'MIDI', action: 'use your MIDI devices', Icon: Piano },
    midiSysex: { title: 'MIDI + SysEx', action: 'use MIDI devices, including system-exclusive messages', Icon: Piano },
    'display-capture': { title: 'Screen sharing', action: 'Choose what to share. Audio is off.', Icon: MonitorUp },
    'file-read': { title: 'File access', action: 'Allow this site to read this item?', Icon: File },
    'file-write': { title: 'File editing', action: 'Allow this site to change this item?', Icon: FilePen },
    usb: { title: 'USB', action: 'Choose a USB device.', Icon: Usb },
    hid: { title: 'HID', action: 'Choose an input device.', Icon: Gamepad2 },
    serial: { title: 'Serial', action: 'Choose a serial port.', Icon: Cable },
    bluetooth: { title: 'Bluetooth', action: 'Choose a Bluetooth device.', Icon: Bluetooth }
} satisfies Record<SiteCapability, unknown>

function SiteChooser({ prompt, respond, ready }: {
    prompt: Extract<SitePrompt, { kind: 'chooser' }>; respond: (reply: SiteReply) => void; ready: boolean
}) {
    const [selected, select] = useState('')
    const { id, capability, options } = prompt
    const file = capability === 'file-read' || capability === 'file-write'
    const display = capability === 'display-capture'
    const choice = file ? options[0]?.choice : options.find(option => option.choice === selected)?.choice
    return <>
        <p>{capabilities[capability].action}</p>
        {file ? <bdi>{options[0]?.label}</bdi> : !options.length
            ? <p role="status">{display ? 'No screens or windows available.' : capability === 'bluetooth' ? 'Searching for nearby devices…' : 'No matching devices found.'}</p>
            : <div className="zyra-site-options">{options.map(option => <label key={option.choice}>
                <input type="radio" name="site-choice" checked={option.choice === selected} onChange={() => select(option.choice)} />
                <bdi>{option.label}</bdi>
            </label>)}</div>}
        <div className="zyra-site-confirm">
            <button type="button" onClick={() => respond({ id, action: 'dismiss' })}>Cancel</button>
            <button type="button" disabled={!ready || !choice} onClick={() => choice && respond({ id, action: 'select', choice })}>
                {display ? 'Share' : file ? 'Allow' : 'Connect'}
            </button>
        </div>
    </>
}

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
    if (prompt.kind === 'chooser') return <SiteChooser prompt={prompt} respond={respond} ready={ready} />
    if (prompt.kind === 'passkey') return <>
        <p>Choose a passkey for <bdi>{prompt.relyingParty}</bdi>.</p>
        <div className="zyra-site-actions">
            {prompt.accounts.map(account => <button type="button" key={account.choice} disabled={!ready}
                onClick={() => respond({ id, action: 'select', choice: account.choice })}><UserRound size={15} /><bdi>{account.label}</bdi></button>)}
            <button type="button" onClick={() => respond({ id, action: 'dismiss' })}>Cancel</button>
        </div>
    </>
    const storage = prompt.capabilities[0] === 'persistent-storage'
    const action = prompt.capabilities.length === 2 ? 'use your microphone and camera' : capabilities[prompt.capabilities[0]].action
    return <>
        <p>Allow this site to {action}?</p>
        <div className="zyra-site-actions">
            {(!storage || !prompt.remember) && <button type="button" disabled={!ready} onClick={() => respond({ id, action: 'once' })}>Allow once<span>Until you leave this page</span></button>}
            {prompt.remember && <button type="button" disabled={!ready} onClick={() => respond({ id, action: 'always' })}>Always allow on this site</button>}
            <button type="button" disabled={!ready} onClick={() => respond({ id, action: 'block' })}>Block<span>{isPrivate ? 'Until Incognito closes' : 'Until reset'}</span></button>
        </div>
    </>
}

export function SiteDecisions({ rules, reset, showSites = false }: {
    rules: SiteRule[]; reset: (rule: SiteRule) => void; showSites?: boolean
}) {
    return <div className={showSites ? 'zyra-site-rules' : 'zyra-site-decisions'}>
        {rules.map(rule => {
            const { title, Icon } = capabilities[rule.capability]
            const reload = rule.decision !== 'block'
            const status = rule.decision === 'once' ? 'Allowed on this page' : reload ? 'Allowed' : 'Blocked'
            return <div key={rule.id}>
                {showSites ? <>
                    <div className="zyra-site-origin">
                        <bdi>{rule.origin}</bdi>
                        {rule.embedding !== rule.origin && <span>On <bdi>{rule.embedding}</bdi></span>}
                    </div>
                    <span className="zyra-site-capability"><Icon size={14} />{title}</span>
                    <span className="zyra-site-status">{status}</span>
                </> : <>
                    <Icon size={14} />
                    <div>
                        {rule.origin !== rule.embedding && <bdi>{rule.origin}</bdi>}
                        {title}<span>{status}</span>
                    </div>
                </>}
                <button type="button" onClick={() => reset(rule)}>{rule.capability === 'display-capture' ? 'Stop & reload' : reload ? 'Reset & reload' : 'Reset'}</button>
            </div>
        })}
        {showSites && rules.some(rule => rule.decision === 'allow') && <p>Resetting access reloads open pages on this site in this profile.</p>}
    </div>
}

function SiteHeader({ icon: Icon, origin, paused, help, dismiss }: {
    icon: typeof Info; origin: string; paused: boolean; help: boolean; dismiss: () => void
}) {
    const [pinned, pin] = useState(false)
    const [preview, peek] = useState(false)
    const id = useId()
    const expanded = pinned || preview
    return <>
        <header><Icon size={16} /><strong><bdi>{origin}</bdi></strong>
            {help && <button type="button" className="zyra-site-info" aria-label="About site controls" aria-expanded={expanded} aria-controls={id}
                onPointerEnter={event => { if (event.pointerType === 'mouse') peek(true) }} onPointerLeave={() => peek(false)}
                onFocus={event => { if (event.currentTarget.matches(':focus-visible')) peek(true) }} onBlur={() => peek(false)}
                onClick={() => { peek(false); pin(!pinned) }}><Info size={15} /></button>}
            <button type="button" aria-label="Close" data-native-overlay-autofocus onClick={dismiss}><X size={15} /></button>
        </header>
        {help && <p className="zyra-site-explanation" id={id} hidden={!expanded}>{paused
            ? 'Control and capture are paused. Finish signing in before returning control.'
            : 'Pause to use this tab privately. Zyra can’t control or capture it until you return control.'}</p>}
    </>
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
    const media = state.rules.find(rule => rule.capability === 'display-capture' && rule.decision === 'once')
        ?? state.rules.find(rule => rule.decision !== 'block' && ['microphone', 'camera'].includes(rule.capability))
    const paused = state.handoff.paused
    const Icon = prompt?.kind === 'passkey' ? KeyRound : prompt?.kind === 'permission' ? capabilities[prompt.capabilities[0]].Icon
        : prompt?.kind === 'chooser' ? capabilities[prompt.capability].Icon : paused ? UserRound : media ? capabilities[media.capability].Icon : SlidersHorizontal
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
                <SiteHeader key={`header:${prompt?.id ?? state.origin}`} icon={Icon} origin={prompt?.origin || state.origin} paused={paused} help={!prompt} dismiss={dismiss} />
                {prompt && prompt.embedding !== prompt.origin && <p>Embedded on <bdi>{prompt.embedding}</bdi></p>}
                {prompt ? <PermissionQuestion key={prompt.id} prompt={prompt} respond={respond} isPrivate={state.private} /> : <>
                    {state.rules.length ? <SiteDecisions rules={state.rules} reset={rule => change(api.reset(tabId, rule.id))} /> : <p>No permissions set for this site.</p>}
                    <button type="button" className="zyra-site-handoff" onClick={() => change(api.handoff(tabId, state.handoff.epoch, !paused))}>
                        {paused ? 'Return control' : 'Pause control and capture'}
                    </button>
                    {error && <p role="alert">This page changed or the choice could not be saved. Try again.</p>}
                </>}
            </div>
        </AnchoredNativeOverlay>}
    </>
}
