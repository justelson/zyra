import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react'

export function BrowserPageFind({ request, close }: { request: { tabId: string }; close: () => void }) {
    const { tabId } = request
    const input = useRef<HTMLInputElement>(null)
    const latest = useRef('')
    const [status, setStatus] = useState('')
    const [query, setQuery] = useState('')
    const api = window.devscope.browserView
    useLayoutEffect(() => {
        input.current?.focus({ preventScroll: true })
        input.current?.select()
    }, [request])
    useEffect(() => {
        const unsubscribe = api.onEvent(event => {
            if (event.type !== 'find-result' || event.tabId !== tabId || event.token !== latest.current) return
            setStatus(event.total ? `${event.current} / ${event.total}` : 'No matches')
        })
        return () => {
            unsubscribe()
            latest.current = ''
            void api.command({type:'stop-find', tabId}).catch(() => undefined)
        }
    }, [api, tabId])
    function find(value: string, direction?: 'previous' | 'next') {
        setQuery(value)
        if (!value) {
            latest.current = ''
            setStatus('')
            void api.command({type:'stop-find', tabId}).catch(() => undefined)
            return
        }
        const token = crypto.randomUUID()
        latest.current = token
        if (!direction) setStatus('…')
        const failed = () => { if (latest.current === token) setStatus('Unavailable') }
        void api.command({type:'find-page', tabId, token, query:value, direction}).then(result => {
            if (!result.success) failed()
        }, failed)
    }
    function dismiss() {
        close()
        void api.command({type:'focus', tabId}).catch(() => undefined)
    }
    const button = 'inline-grid size-7 shrink-0 place-items-center rounded-md hover:bg-[var(--surface-hover)] disabled:opacity-35'
    return <div role="search" aria-label="Find in page" className="flex shrink-0 items-center justify-end gap-1 border-b border-[var(--surface-divider)] px-2 py-1 text-sparkle-text-secondary"
        onKeyDown={event => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); dismiss() }
            if (event.key === 'Enter' && event.target === input.current && query) {
                event.preventDefault(); find(query, event.shiftKey ? 'previous' : 'next')
            }
        }}>
        <label className="flex h-7 min-w-0 max-w-72 flex-1 items-center gap-2 rounded-md bg-[var(--surface-hover)] px-2 focus-within:ring-1 focus-within:ring-[var(--accent-primary)]">
            <Search size={13} className="shrink-0" />
            <input ref={input} aria-label="Find in page" placeholder="Find in page" autoComplete="off" spellCheck={false} maxLength={4096}
                className="min-w-0 flex-1 bg-transparent text-xs text-sparkle-text outline-none" value={query} onChange={e => find(e.target.value)} />
            <span role="status" className="shrink-0 text-[11px] tabular-nums">{status}</span>
        </label>
        <button type="button" className={button} aria-label="Previous match" title="Previous match (Shift+Enter)" disabled={!query} onClick={() => find(query,'previous')}><ChevronUp size={15}/></button>
        <button type="button" className={button} aria-label="Next match" title="Next match (Enter)" disabled={!query} onClick={() => find(query,'next')}><ChevronDown size={15}/></button>
        <button type="button" className={button} aria-label="Close find" title="Close (Esc)" onClick={dismiss}><X size={14}/></button>
    </div>
}
