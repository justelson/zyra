import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Check, X } from 'lucide-react'
import { useLocation } from 'react-router-dom'
import { providerDirectory } from '../../pages/settings/providers/provider-directory'
import { change, snapshot, startSample, type Edit, type Scene } from './samples'

function useWorkspace(scene: Scene) {
    const { pathname } = useLocation()
    const [sample, setSample] = useState(() => startSample(scene))
    const [draft, setDraft] = useState({ text: '', model: '' })
    const [notice, setNotice] = useState('')
    const [phase, setPhase] = useState<'ready' | 'loading' | 'error' | 'refresh'>(
        scene === 'loading' ? 'loading' : scene === 'error' ? 'error' : 'ready'
    )
    const clock = useRef<number>(0)
    const inform = useCallback((message: string) => {
        window.clearTimeout(clock.current)
        setNotice(message)
        clock.current = window.setTimeout(() => setNotice(''), 3200)
    }, [])
    useEffect(() => {
        setNotice('')
        return () => window.clearTimeout(clock.current)
    }, [pathname])
    useEffect(() => {
        if (phase !== 'loading' && phase !== 'refresh') return
        const timer = window.setTimeout(() => {
            if (phase === 'refresh') inform('Sample connections refreshed')
            setPhase('ready')
        }, phase === 'refresh' ? 700 : 2200)
        return () => window.clearTimeout(timer)
    }, [phase, inform])
    const edit = useCallback((action: Edit, feedback?: string) => {
        setSample(previous => change(previous, action))
        if (feedback) inform(feedback)
    }, [inform])
    const directory = useMemo(() => providerDirectory(snapshot(sample)), [sample])
    return { sample, directory, draft, setDraft, edit, phase, refresh: () => setPhase(phase === 'error' ? 'loading' : 'refresh'), inform, notice, clear: () => setNotice('') }
}

const Context = createContext<ReturnType<typeof useWorkspace> | null>(null)
export function useReview() {
    const context = useContext(Context)
    if (!context) throw new Error('Missing provider review')
    return context
}

export function Workspace({ scene, children }: { scene: Scene; children: ReactNode }) {
    const workspace = useWorkspace(scene)
    return <Context.Provider value={workspace}>
        {children}
        <div role="status" aria-live="polite" className="pv-notices">
            {workspace.notice && <div className="pv-notice">
                <Check size={15} /><span>{workspace.notice}</span>
                <button className="pv-icon" aria-label="Dismiss message" onClick={workspace.clear}><X size={14} /></button>
            </div>}
        </div>
    </Context.Provider>
}
