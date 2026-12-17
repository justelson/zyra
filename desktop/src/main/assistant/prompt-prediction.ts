import { readFile } from 'node:fs/promises'
import { writeJsonAtomically } from '../setup/atomic-json'
import { emptyPredictionUsage, type PredictionFeedback, type PredictionUsage } from '../../shared/assistant/prediction-usage'
import { usageWindow, type UsageSummaryInput } from '../../shared/assistant/usage-summary'

type Offer = {
    ready: Promise<string[]>
    hour: string
    count: number
    shown: boolean
    finished: boolean
}
const fields = Object.keys(emptyPredictionUsage()) as (keyof PredictionUsage)[]
function add(total: PredictionUsage, value: Partial<PredictionUsage>) {
    for (const field of fields) {
        const n = value[field]
        if (typeof n === 'number' && Number.isSafeInteger(n) && n > 0) total[field] += n
    }
}

// Persist counters by hour only. The suggestion list and turn ID expire in memory.
export class PromptPredictions {
    private readonly offers = new Map<string, Offer>()
    private writes = Promise.resolve()
    private buckets?: Record<string, PredictionUsage>
    private failed = false

    constructor(private readonly file: string, readonly enabled: () => Promise<boolean>) {}

    private async load() {
        if (!this.buckets) {
            try { this.buckets = JSON.parse(await readFile(this.file, 'utf8')) }
            catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
                this.buckets = {}
            }
        }
        return this.buckets!
    }

    private record(hour: string, delta: Partial<PredictionUsage>) {
        this.writes = this.writes.then(async () => {
            const buckets = await this.load()
            add(buckets[hour] ??= emptyPredictionUsage(), delta)
            await writeJsonAtomically(this.file, buckets)
            this.failed = false
        }).catch(() => { this.failed = true })
    }

    async summary(input: UsageSummaryInput, now: Date) {
        if (input.harness && input.harness !== 'zyra' && input.harness !== 'all') return undefined
        await this.writes
        if (this.failed) return null
        try {
            const window = usageWindow(input, now)
            const total = emptyPredictionUsage()
            for (const [hour, counts] of Object.entries(await this.load())) {
                const date = new Date(hour)
                if (date <= now && (input.days === 'all' || window.dayKey(date) >= window.dates[0])) add(total, counts)
            }
            return total
        } catch { return null }
    }

    flush() { return this.writes }

    begin(turnId: string) {
        let resolve!: (items: string[]) => void
        const ready = new Promise<string[]>(done => { resolve = done })
        const offer: Offer = { ready, hour: '', count: 0, shown: false, finished: false }
        this.offers.set(turnId, offer)
        return (raw?: unknown) => {
            if (offer.hour) return
            offer.hour = new Date().toISOString().slice(0, 13) + ':00:00.000Z'
            const data = raw as Record<string, unknown> | undefined
            const suggestions = Array.isArray(data?.suggestions) ? data.suggestions.filter((s): s is string =>
                typeof s === 'string' && !!s.trim() && s.length <= 180 && !/[\r\n]/.test(s)).slice(0, 5) : []
            offer.count = suggestions.length
            resolve(suggestions)
            if (data) {
                const counts = emptyPredictionUsage()
                for (const name of ['requests', 'metered', 'cacheRead', 'cacheWrite', 'cacheSamples', 'hits', 'input', 'output'] as const) {
                    const n = data[name]
                    if (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0) counts[name] = n
                }
                counts.turns = 1
                counts.suggestions = suggestions.length
                counts.offered = Number(suggestions.length > 0)
                counts.estimatedOutput = Math.ceil(Number(data.outputChars) / 4)
                counts.estimatedInstructions = Math.ceil(Number(data.guidanceChars) / 4) * counts.requests
                this.record(offer.hour, counts)
            }
            setTimeout(() => { if (this.offers.get(turnId) === offer) this.offers.delete(turnId) }, 300_000).unref()
        }
    }

    async read(turnId: string, feedback?: PredictionFeedback) {
        const offer = this.offers.get(turnId)
        if (!offer || offer.finished) return []
        if (feedback === undefined) return offer.ready
        if (!offer.count) return []
        if (feedback === 'shown' && !offer.shown) {
            offer.shown = true
            this.record(offer.hour, { shown: 1 })
        } else if (feedback === 'dismissed' || (typeof feedback === 'number' && Number.isInteger(feedback) && feedback >= 1 && feedback <= offer.count)) {
            offer.finished = true
            this.offers.delete(turnId)
            this.record(offer.hour, { shown: Number(!offer.shown), accepted: Number(feedback !== 'dismissed'),
                dismissed: Number(feedback === 'dismissed'), alternatives: Number(typeof feedback === 'number' && feedback > 1) })
        }
        return []
    }
}
