import { useEffect, useRef, useState } from 'react'
import type { MemoryNoteAction, SavedMemoryNote } from '@shared/contracts/memory-contracts'
import { SettingsButton, SettingsInput, SettingsSection } from './settings-layout'

type Edit = { action: 'remember' } | { action: 'update' | 'forget'; note: SavedMemoryNote }

export function SavedMemoryNotes({ onChange }: { onChange: () => void }) {
    const [notes, setNotes] = useState<SavedMemoryNote[] | null>(null)
    const [edit, setEdit] = useState<Edit | null>(null)
    const [draft, setDraft] = useState('')
    const [error, setError] = useState('')
    const [busy, setBusy] = useState(false)
    const opener = useRef<HTMLButtonElement | null>(null)
    const section = useRef<HTMLDivElement>(null)
    useEffect(() => {
        let current = true
        window.devscope.memory.listSavedNotes().then(result => {
            if (!current) return
            if (result.success) setNotes(result.notes)
            else setError(result.error)
        }).catch(() => { if (current) setError('Saved notes could not be read.') })
        return () => { current = false }
    }, [])

    function begin(target: HTMLButtonElement, next: Edit) {
        opener.current = target
        setError('')
        setDraft(next.action === 'update' ? next.note.text : '')
        setEdit(next)
    }
    function close() {
        setEdit(null)
        setDraft('')
        setError('')
        requestAnimationFrame(() => {
            const next = opener.current?.isConnected ? opener.current : section.current?.querySelector<HTMLButtonElement>('button')
            next?.focus({ preventScroll: true })
        })
    }
    async function save() {
        if (!edit || busy || (edit.action !== 'forget' && !draft.trim())) return
        const change: MemoryNoteAction = edit.action === 'remember' ? { action: 'remember', text: draft.trim() }
            : edit.action === 'update' ? { action: 'update', id: edit.note.id, revision: edit.note.revision, text: draft.trim() }
                : { action: 'forget', id: edit.note.id, revision: edit.note.revision }
        setBusy(true)
        try {
            const result = await window.devscope.memory.changeSavedNote(change)
            if (!result.success) { setError(result.error); return }
            setNotes(result.notes)
            close()
            onChange()
        } catch { setError('Could not save that change. Try again.') }
        finally { setBusy(false) }
    }
    const editing = edit && <form className="flex min-w-0 flex-wrap items-center gap-2 px-4 py-3" aria-busy={busy}
        onSubmit={event => { event.preventDefault(); void save() }}
        onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (!busy) close() } }}>
        {edit.action === 'forget' ? <span className="min-w-0 flex-[1_1_220px] text-[13px] [overflow-wrap:anywhere]">Forget “{edit.note.text}”?</span>
            : <SettingsInput autoFocus required maxLength={500} className="min-w-0 flex-[1_1_220px]" disabled={busy} aria-label="Memory note"
                placeholder="What should Zyra remember?" value={draft} onChange={event => setDraft(event.target.value)} />}
        <div className="ml-auto flex gap-1">
            <SettingsButton type="button" autoFocus={edit.action === 'forget'} variant="ghost" disabled={busy} onClick={close}>Cancel</SettingsButton>
            <SettingsButton type="submit" variant={edit.action === 'forget' ? 'danger' : 'accent'} disabled={busy || (edit.action !== 'forget' && !draft.trim())}>
                {edit.action === 'forget' ? 'Forget note' : 'Save'}
            </SettingsButton>
        </div>
    </form>
    return <div ref={section}>
        <SettingsSection title="Saved by you" headerAction={<SettingsButton disabled={!notes || !!edit}
            onClick={event => begin(event.currentTarget, { action: 'remember' })}>Remember this</SettingsButton>}>
            {edit?.action === 'remember' && editing}
            {error && <p role="alert" className="px-4 py-2 text-xs text-[var(--settings-text-secondary)]">{error}</p>}
            {!error && !edit && !notes?.length && <p className="px-4 py-3 text-[13px] text-[var(--settings-text-secondary)]">{notes ? 'No saved notes yet.' : 'Loading saved notes…'}</p>}
            {notes?.map(note => <div key={note.id} className="border-b border-[var(--settings-divider)] last:border-0">
                {edit && 'note' in edit && edit.note.id === note.id ? editing : <div className="flex flex-wrap items-center gap-2 px-4 py-2.5">
                    <span className="min-w-0 flex-[1_1_180px] text-[13px] [overflow-wrap:anywhere]">{note.text}</span>
                    <div className="ml-auto flex gap-1">
                        <SettingsButton disabled={!!edit} variant="ghost" onClick={event => begin(event.currentTarget, { action: 'update', note })}>Update</SettingsButton>
                        <SettingsButton disabled={!!edit} variant="ghost" onClick={event => begin(event.currentTarget, { action: 'forget', note })}>Forget</SettingsButton>
                    </div>
                </div>}
            </div>)}
        </SettingsSection>
    </div>
}
