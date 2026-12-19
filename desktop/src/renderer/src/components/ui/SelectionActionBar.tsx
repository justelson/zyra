import { AskZyraButton } from './AskZyraButton'
import { useState, type ReactNode } from 'react'
import type { CodeSelectionSnapshot } from '@/pages/assistant/assistant-code-context'
import { attachCodeSelection } from './selection-actions'

type Props = {
    formatting?: ReactNode
    onAttached?: () => void
    onDismiss?: () => void
    onAsk?: () => Promise<void>
    onEdit?: () => Promise<void>
} & ({ selection: CodeSelectionSnapshot; text?: never } | { selection?: never; text: string })

const actionClass = 'inline-flex shrink-0 items-center gap-1.5 rounded px-2 py-1 hover:bg-[var(--surface-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent-primary)] disabled:opacity-50'

export function SelectionActionBar({ selection, text, formatting, onAsk, onEdit, onAttached, onDismiss }: Props) {
    const [error, setError] = useState('')
    const [pending, setPending] = useState(false)
    const run = (action: () => Promise<void>, done?: () => void) => {
        setPending(true); setError('')
        void action().then(done).catch(reason => setError(reason instanceof Error ? reason.message : 'Could not complete action.')).finally(() => setPending(false))
    }
    const ask = onAsk || (selection ? () => attachCodeSelection(selection) : undefined)
    return <div role="toolbar" aria-label={selection ? 'Selected code actions' : 'Selected text actions'} data-code-selection
        className="inline-flex w-max max-w-[calc(100vw-16px)] flex-nowrap items-center gap-2 whitespace-nowrap rounded-md border border-sparkle-border bg-[var(--surface-floating)] px-2 py-1 text-xs text-sparkle-text shadow-lg"
        style={{ width: 'max-content', maxWidth: 'calc(100vw - 16px)', whiteSpace: 'nowrap', flexWrap: 'nowrap' }}
        onPointerDown={event => { if (event.button === 0) event.preventDefault() }}
        onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onDismiss?.() } }}>
        {formatting}
        {selection && <span className="shrink-0 text-sparkle-text-muted">{selection.side !== 'file' && selection.side ? `${selection.side} · ` : ''}Lines {selection.startLine}–{selection.endLine}</span>}
        <button type="button" disabled={pending} className={actionClass} onClick={() => run(async () => navigator.clipboard.writeText(selection ? selection.text : text), onDismiss)}>Copy</button>
        {ask && <AskZyraButton disabled={pending} onClick={() => run(ask, onAttached)} title="Attach selection to this chat"/>}
        {onEdit && <button type="button" disabled={pending} className={actionClass} onClick={() => run(onEdit, onAttached)}>Edit with Zyra</button>}
        {error && <span role="alert" className="max-w-48 truncate text-red-400" title={error}>{error}</span>}
    </div>
}
