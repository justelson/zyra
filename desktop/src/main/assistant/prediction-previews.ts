import { createHash } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { writeJsonAtomically } from '../setup/atomic-json'
import type { PredictionFeedback, PredictionPreview, PredictionUsage } from '../../shared/assistant/prediction-usage'

type Saved = PredictionPreview & { turnId: string; hour: string; shown: boolean; countedDismissal: boolean; accepted: boolean }
export const noPreview = (): PredictionPreview => ({ suggestions: [], index: 0, dismissed: false })

// Only the last reply in each thread is restorable. File names never contain chat text.
export class PredictionPreviews {
    private queue = Promise.resolve()
    private pending = new Map<string, { turnId: string; ready: Promise<void>; release: () => void }>()

    constructor(private directory: string, private count: (hour: string, change: Partial<PredictionUsage>) => void) {}

    private file(thread: string) {
        return join(this.directory, createHash('sha256').update(thread).digest('hex') + '.json')
    }

    private enqueue<T>(work: () => Promise<T>) {
        const task = this.queue.then(work)
        this.queue = task.then(() => {}, () => {})
        return task
    }

    flush() { return this.queue }

    clear(thread: string) {
        this.pending.get(thread)?.release()
        this.pending.delete(thread)
        void this.enqueue(() => rm(this.file(thread), { force: true }))
    }

    begin(thread: string, turnId: string) {
        this.clear(thread)
        let release!: () => void
        const ready = new Promise<void>(done => { release = done })
        const job = { turnId, ready, release }
        this.pending.set(thread, job)
        return (hour: string, suggestions: string[]) => {
            if (this.pending.get(thread) !== job) return
            this.pending.delete(thread)
            if (suggestions.length) {
                const saved: Saved = { turnId, hour, suggestions, index: 0, dismissed: false,
                    shown: false, countedDismissal: false, accepted: false }
                void this.enqueue(() => writeJsonAtomically(this.file(thread), saved))
            }
            release()
        }
    }

    async read(thread: string, turnId: string, feedback?: PredictionFeedback) {
        const pending = this.pending.get(thread)
        if (pending?.turnId === turnId) await pending.ready
        return this.enqueue(async () => {
            let saved: Saved
            try { saved = JSON.parse(await readFile(this.file(thread), 'utf8')) }
            catch { return noPreview() }
            if (!saved || saved.turnId !== turnId || !Array.isArray(saved.suggestions)
                || !saved.suggestions.length || saved.suggestions.length > 5
                || saved.suggestions.some(s => typeof s !== 'string' || !s.trim() || s.length > 180 || /[\r\n]/.test(s))
                || !Number.isInteger(saved.index) || saved.index < 0 || saved.index >= saved.suggestions.length
                || typeof saved.hour !== 'string' || !Number.isFinite(Date.parse(saved.hour))) return noPreview()
            const preview = () => ({ suggestions: saved.suggestions, index: saved.index, dismissed: saved.dismissed === true })
            if (feedback === undefined) return preview()
            const delta: Partial<PredictionUsage> = {}
            if (feedback === 'shown' && !saved.shown) {
                saved.shown = true
                delta.shown = 1
            } else if (feedback === 'dismissed' && !saved.dismissed) {
                if (!saved.countedDismissal) delta.dismissed = 1
                saved.countedDismissal = saved.dismissed = true
            } else if (feedback === 'restored' && saved.dismissed) {
                saved.dismissed = false
            } else if (feedback && typeof feedback === 'object' && Number.isInteger(feedback.preview)
                && feedback.preview >= 0 && feedback.preview < saved.suggestions.length) {
                saved.index = feedback.preview
                saved.dismissed = false
            } else if (typeof feedback === 'number' && Number.isInteger(feedback) && feedback >= 1 && feedback <= saved.suggestions.length) {
                saved.index = feedback - 1
                if (!saved.accepted) {
                    if (!saved.shown) delta.shown = 1
                    saved.shown = saved.accepted = true
                    delta.accepted = 1
                    delta.alternatives = Number(feedback > 1)
                }
            } else return preview()
            await writeJsonAtomically(this.file(thread), saved)
            if (Object.keys(delta).length) this.count(saved.hour, delta)
            return preview()
        })
    }
}
