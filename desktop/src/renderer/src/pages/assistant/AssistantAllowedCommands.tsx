import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Terminal, X } from 'lucide-react'

type CommandGrant = { id: string; command: string }

// Query only on an explicit menu open. Grants belong to the attached worker,
// not preferences or the saved conversation. Never reuse them across chats.
export function useAllowedCommands(threadId?: string | null) {
    const [commands, setCommands] = useState<CommandGrant[]>([])
    const [reviewing, setReviewing] = useState(false)
    const [removing, setRemoving] = useState<string>()
    const [failed, setFailed] = useState(false)
    const generation = useRef(0)
    useEffect(() => {
        if (!threadId || !window.devscope?.assistant?.permissionCommands) return
        const request = ++generation.current
        void window.devscope.assistant.permissionCommands(threadId).then(result => {
            if (request === generation.current && result.length) setCommands(result)
        }, () => { /* Older hosts do not offer command management. */ })
        return () => {
            generation.current++
            setCommands([])
            setReviewing(false)
            setRemoving(undefined)
            setFailed(false)
        }
    }, [threadId])

    const forget = async (id: string) => {
        if (removing || !threadId || !window.devscope?.assistant?.permissionCommands) return
        const request = generation.current
        setRemoving(id)
        setFailed(false)
        try {
            const next = await window.devscope.assistant.permissionCommands(threadId, id)
            if (request !== generation.current) return
            setCommands(next)
            if (!next.length) setReviewing(false)
        } catch {
            if (request === generation.current) setFailed(true)
        } finally {
            if (request === generation.current) setRemoving(undefined)
        }
    }
    return { commands, reviewing, setReviewing, removing, failed, forget }
}

type Review = ReturnType<typeof useAllowedCommands>
const row = 'flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left hover:bg-[var(--surface-hover)] focus-visible:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-primary)]'

export function AllowedCommands({ review, onPreview }: { review: Review; onPreview: (value: boolean) => void }) {
    const { commands, reviewing, setReviewing, removing, forget } = review
    const back = useRef<HTMLButtonElement>(null)
    useLayoutEffect(() => {
        if (reviewing) back.current?.focus({ preventScroll: true })
    }, [reviewing, commands])
    if (!commands.length) return null
    if (!reviewing) return <button type="button" role="menuitem" tabIndex={-1} className={row}
        onFocus={() => onPreview(true)} onPointerEnter={() => onPreview(true)}
        onClick={() => { onPreview(false); setReviewing(true) }}>
        <Terminal size={14} aria-hidden className="text-sparkle-text-secondary" />
        <span className="flex-1 font-medium">Allowed commands</span>
        <span className="text-sparkle-text-secondary">{commands.length}</span>
        <ChevronRight size={13} aria-hidden />
    </button>
    return <>
        <button ref={back} type="button" role="menuitem" className={row} onClick={() => setReviewing(false)}>
            <ChevronLeft size={14} aria-hidden /><span className="font-medium">Allowed commands</span>
        </button>
        {commands.map(({ id, command }) => <button key={id} type="button" role="menuitem" tabIndex={-1}
            title={`Ask next time · ${command}`} aria-label={`Forget approval for ${command}`}
            aria-disabled={Boolean(removing)} aria-busy={id === removing}
            onClick={() => void forget(id)} className={row}>
            <code dir="ltr" className="min-w-0 flex-1 truncate text-[11px]">{command}</code>
            <X size={13} aria-hidden className="shrink-0 text-sparkle-text-secondary" />
        </button>)}
    </>
}
