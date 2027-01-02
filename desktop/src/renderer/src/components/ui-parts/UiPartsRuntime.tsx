import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { UI_PARTS, validateUiPartConfig, type UiPartConfig } from '@shared/ui-parts'
import { compileInterfaceCss } from '@shared/preferences/interface-theme-css'
import { useSettings } from '@/lib/settings'
import { rowStyle } from './row-style'
import { SidebarRowContext } from './SidebarRowContents'

export const DETAILS_ROUTE = '/settings/app/appearance/layout/interface'
const EMPTY: UiPartConfig = { version: 1, overrides: {} }
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

export function editablePart(target: EventTarget | null) {
    if (!(target instanceof Element)) return null
    const closest = target.closest<HTMLElement>('[data-zyra-part]')
    if (!closest || closest.closest('[inert]') || closest.hasAttribute('data-zyra-screen-boundary') && closest !== target) return null
    let part = UI_PARTS.find(part => part.id === closest.dataset.zyraPart)
    while (part && part.protection === 'normal' && !Object.keys(part.properties).length) {
        const parent = part.parent
        part = UI_PARTS.find(entry => entry.id === parent)
    }
    return part?.protection === 'normal' ? { id: part.id, element: closest } : null
}

function useEditorState() {
    const { settings, updateSettings } = useSettings()
    const saved = settings.appearanceUiParts ?? EMPTY
    const { pathname } = useLocation()
    const navigate = useNavigate()
    const [selected, select] = useState('sidebar.chatRow')
    const [status, report] = useState('')
    const [picking, setPicking] = useState(false)
    const [preview, setPreview] = useState<{ base: UiPartConfig; draft: UiPartConfig } | null>(null)
    const [undo, remember] = useState<{ before: UiPartConfig; after: UiPartConfig } | null>(null)
    const [compare, setCompare] = useState(false)
    const [busy, setBusy] = useState(false)
    const draft = preview?.draft ?? saved
    const changed = !!preview && !same(draft, saved)
    const conflict = !!preview && !busy && !same(preview.base, saved)
    const canUndo = !!undo && !changed && same(undo.after, saved)
    const inDetails = pathname === DETAILS_ROUTE
    const returning = useRef(false)
    const leftForChat = useRef(false)
    const mark = useRef<HTMLElement | null>(null)
    const visible = (inDetails || picking) && !compare ? draft : saved

    useEffect(() => {
        if (inDetails) returning.current = false
        if (inDetails || picking || returning.current) return
        setPreview(null)
        setCompare(false)
        report('')
    }, [inDetails, picking])

    function stage(config: UiPartConfig) {
        try {
            const next = validateUiPartConfig(config)
            setPreview(same(next, saved) ? null : { base: preview?.base ?? saved, draft: next })
            setCompare(false)
            report('')
        } catch (error) { report(error instanceof Error ? error.message : 'Invalid change') }
    }

    function discard() { setPreview(null); setCompare(false); report('Changes discarded.') }

    async function save(revert = false) {
        if (busy || (revert ? !canUndo : !changed || conflict)) return
        const next = revert && undo ? undo.before : draft
        setBusy(true)
        try {
            await updateSettings({ appearanceUiParts: validateUiPartConfig(next) })
            remember(revert ? null : { before: saved, after: next })
            setPreview(null)
            setCompare(false)
            report(revert ? 'Change undone.' : 'Changes saved.')
        } catch (error) { report(error instanceof Error ? error.message : 'Could not save changes.') }
        finally { setBusy(false) }
    }

    function startPicking() {
        setPicking(true)
        navigate('/assistant')
    }

    useEffect(() => {
        if (!picking || inDetails) return
        leftForChat.current = true
        let done = false
        const stop = (id?: string) => {
            if (done) return
            done = true
            if (id) { select(id); report('') }
            returning.current = true
            setPicking(false)
            navigate(-1)
        }
        const key = (event: KeyboardEvent) => {
            event.preventDefault()
            event.stopImmediatePropagation()
            if (event.key === 'Escape') stop()
        }
        const intercept = (event: Event) => {
            event.preventDefault()
            event.stopImmediatePropagation()
            const part = editablePart(event.target)
            if (event.type === 'pointermove') {
                mark.current?.removeAttribute('data-zyra-inspected')
                mark.current = part?.element ?? null
                mark.current?.setAttribute('data-zyra-inspected', '')
            }
            if (event.type === 'click') {
                if (part) stop(part.id)
                else if ((event.target as Element)?.closest?.('[data-cancel-part-pick]')) stop()
            }
        }
        const events = ['pointermove', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'contextmenu', 'auxclick']
        window.addEventListener('keydown', key, true)
        for (const event of events) window.addEventListener(event, intercept, true)
        return () => {
            window.removeEventListener('keydown', key, true)
            for (const event of events) window.removeEventListener(event, intercept, true)
            mark.current?.removeAttribute('data-zyra-inspected')
            mark.current = null
        }
    }, [picking, inDetails, navigate])

    useEffect(() => {
        if (!inDetails || !leftForChat.current) return
        // A Back gesture can return here without a click or Escape.
        leftForChat.current = false
        if (picking) setPicking(false)
    }, [picking, inDetails])

    return { saved, visible, draft, changed, selected, select, stage, conflict, canUndo, status, busy, save, discard,
        compare, setCompare, picking, startPicking, inboxEnabled: settings.assistantAgentInboxSidebarEnabled,
        library: settings.appearanceThemeLibrary, reduceMotion: settings.accessibilityReduceMotion, minimal: settings.assistantChatDisplayMode === 'minimal' }
}

const EditorContext = createContext<ReturnType<typeof useEditorState> | null>(null)
export function useInterfaceEditor() {
    const editor = useContext(EditorContext)
    if (!editor) throw Error('The interface editor requires the appearance runtime')
    return editor
}

export function UiPartsRuntime({ children }: { children: ReactNode }) {
    const editor = useEditorState()
    const { library, visible, picking, reduceMotion } = editor
    const css = library?.selected ? library.themes[library.selected]?.css : ''
    return <EditorContext.Provider value={editor}>
        <SidebarRowContext.Provider value={visible}>
            <style>{css ? compileInterfaceCss(css) : ''}{rowStyle(visible, reduceMotion)}</style>
            {children}
            {picking && <>
                <style>{'[data-zyra-inspected]{outline:2px solid var(--accent-primary)!important;outline-offset:-2px;cursor:crosshair}'}</style>
                <button type="button" data-cancel-part-pick className="fixed bottom-6 left-1/2 z-[290] -translate-x-1/2 rounded-full border border-[var(--surface-divider)] bg-[var(--surface-floating)] px-4 py-2 text-sm text-sparkle-text shadow-lg">
                    Select an area · Esc to cancel
                </button>
            </>}
        </SidebarRowContext.Provider>
    </EditorContext.Provider>
}
