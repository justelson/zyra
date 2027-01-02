import { useId, useRef, useState } from 'react'
import { DELETE_SAVED_MEMORY_CONFIRMATION } from '@shared/contracts/memory-contracts'
import { SettingsButton } from './settings-layout'

export function DeleteSavedMemory({ disabled, onDeleted }: { disabled: boolean; onDeleted: () => void }) {
    const dialog = useRef<HTMLDialogElement>(null)
    const opener = useRef<HTMLButtonElement | null>(null)
    const title = useId(), description = useId()
    const [pending, setPending] = useState(false)
    const [error, setError] = useState<string | null>(null)

    async function confirm() {
        if (pending || !dialog.current?.open) return
        setPending(true)
        setError(null)
        try {
            const result = await window.devscope.memory.clearSavedMemory(DELETE_SAVED_MEMORY_CONFIRMATION)
            if (!result.success) { setError(result.error); return }
        } catch {
            setError('Could not delete saved memory. Please try again.')
            return
        } finally {
            setPending(false)
        }
        dialog.current?.close()
        onDeleted()
    }

    return <>
        <SettingsButton variant="ghost" aria-haspopup="dialog" aria-disabled={disabled || undefined}
            className="px-2 !text-[var(--settings-text-secondary)] hover:!text-[color:color-mix(in_srgb,var(--status-danger)_65%,var(--settings-text))] aria-disabled:opacity-50" onClick={event => {
                if (disabled) return
                opener.current = event.currentTarget
                setError(null)
                dialog.current?.showModal()
            }}>Delete saved memory</SettingsButton>
        <dialog ref={dialog} aria-labelledby={title} aria-describedby={description} aria-busy={pending}
            className="zyra-settings-dialog m-auto max-h-[calc(100vh-2rem)] w-[min(420px,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border border-[var(--settings-border-strong)] bg-[var(--settings-popover)] p-0 text-[var(--settings-text)] shadow-xl backdrop:bg-black/50 open:flex"
            onClose={() => opener.current?.focus({ preventScroll: true })}
            onCancel={event => { if (pending) event.preventDefault() }}
            onKeyDown={event => {
                if (event.key === 'Escape') {
                    event.preventDefault(); event.stopPropagation()
                    if (!pending) dialog.current?.close()
                }
                if (event.key === 'Tab') {
                    const buttons = event.currentTarget.querySelectorAll('button')
                    event.preventDefault()
                    buttons[document.activeElement === buttons[0] ? 1 : 0].focus()
                }
            }}>
            <div className="min-h-0 overflow-y-auto px-4 py-4">
                <h2 id={title} className="text-[14px] font-semibold">Delete saved memory?</h2>
                <p id={description} className="mt-2 text-[13px] leading-5 text-[var(--settings-text-secondary)]">
                    This permanently deletes what Zyra learned and anything you asked it to remember. Your chat histories stay intact. Zyra won’t rebuild memory from past messages.
                </p>
                {error && <p role="alert" className="mt-2 text-xs text-[color:color-mix(in_srgb,var(--status-danger)_65%,var(--settings-text))]">{error}</p>}
            </div>
            <footer className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-[var(--settings-divider)] px-4 py-3">
                <SettingsButton aria-disabled={pending} className="aria-disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent-primary)]" onClick={() => { if (!pending) dialog.current?.close() }}>Cancel</SettingsButton>
                <SettingsButton aria-disabled={pending} variant="danger" className="!text-[color:color-mix(in_srgb,var(--status-danger)_65%,var(--settings-text))] aria-disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent-primary)]" onClick={() => void confirm()}>
                    {pending ? 'Deleting…' : 'Delete saved memory'}
                </SettingsButton>
            </footer>
        </dialog>
    </>
}
