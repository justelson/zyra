import type { ZyraMemoryJobStatus } from '@shared/contracts/memory-contracts'

/** A check can be a no-op. Never present it as a successful write, or hide active work behind older timestamps. */
export function describeMemoryJob(enabled: boolean, job: ZyraMemoryJobStatus | null, problem: string | null) {
    if (!enabled) return { label: 'Off', detail: 'Saved memory won’t be added to chats or updated. Existing files are kept.' }
    if (problem) return { label: 'Status unavailable', detail: problem }
    if (!job) return { label: 'Checking…', detail: 'Checking the background worker.' }
    const { phase, queued, lastCheckedAt, lastSuccessAt, lastError } = job
    const checked = lastCheckedAt && (!lastSuccessAt || lastCheckedAt > lastSuccessAt)
        ? `Last checked ${new Date(lastCheckedAt).toLocaleString()}. No update was saved.` : ''
    const updated = lastSuccessAt ? `Last updated ${new Date(lastSuccessAt).toLocaleString()}.` : ''
    const show = (label: string, detail = '') => ({ label, detail: [detail, lastError, checked, updated].filter(Boolean).join(' ') })
    if (phase === 'offline') return show('Offline', 'The memory worker isn’t running. Open a chat to start it.')
    if (phase === 'running') return show('Updating…', 'Zyra is processing an eligible chat.')
    if (phase === 'low_quota') return show('Paused · low quota',
        'A memory model is below your quota threshold. Zyra will retry automatically when chats are idle.')
    if (phase === 'waiting') return show(lastError ? 'Waiting after error' : 'Waiting',
        `${queued === 1 ? '1 chat is' : `${queued} chats are`} queued. Updates run when chats are idle and any retry delay has passed.`)
    if (phase === 'error' || lastError) return show('Update failed', lastError ? '' : 'Check the memory model and its connection.')
    if (checked) return show('Checked · no update')
    if (updated) return show('Updated')
    return show('Idle', 'No checks recorded yet. Memory updates run after an eligible chat becomes idle.')
}
