import type { PredictionUsage } from '@shared/assistant/prediction-usage'
import { SettingsSection } from '../settings-layout'
import { formatUsageTokens } from './usage-presentation'

const ratio = (numerator: number, denominator: number) => denominator
    ? (100 * numerator / denominator).toLocaleString(undefined, { maximumFractionDigits: 1 }) + '%' : '—'

export function PredictionUsageSection({ data }: { data?: PredictionUsage | null }) {
    if (data === undefined) return null
    const measured = data && data.metered > 0
    const count = (value: number) => measured ? value.toLocaleString() : '—'
    return <SettingsSection title="Prompt prediction" bodyClassName="p-4">
        {!data || !data.turns ? <p className="usage-quiet-copy">{data === null
            ? 'Prediction usage could not be read. Refresh to retry.'
            : 'No prediction activity in this period. Enable Prompt prediction in Beta to start.'}</p> : <div className="space-y-4">
            <div className="usage-token-summary">
                <div className="usage-token-total"><span>Acceptance rate</span><strong>{ratio(data.accepted, data.shown)}</strong></div>
                <dl className="usage-totals">
                    <div><dt>Shown</dt><dd>{data.shown.toLocaleString()}</dd></div>
                    <div><dt>Inserted</dt><dd>{data.accepted.toLocaleString()}</dd></div>
                    <div><dt>Alternatives chosen</dt><dd>{data.alternatives.toLocaleString()}</dd></div>
                    <div><dt>Dismissed</dt><dd>{data.dismissed.toLocaleString()}</dd></div>
                </dl>
            </div>
            <p className="usage-quiet-copy">{data.suggestions.toLocaleString()} suggestions across {data.offered.toLocaleString()} of {data.turns.toLocaleString()} completed turns.
                {' '}About {formatUsageTokens(data.estimatedInstructions)} instruction tokens and {formatUsageTokens(data.estimatedOutput)} suggestion tokens, estimated at four characters per token.</p>
            <dl className="usage-measurement-coverage" aria-label="Requests with prediction enabled">
                <div><dt>Requests with cache hits</dt><dd>{data.cacheSamples ? data.hits.toLocaleString() + ' of ' + data.cacheSamples.toLocaleString() + ' · ' + ratio(data.hits, data.cacheSamples) : '—'}</dd></div>
                <div><dt>Cached share of input</dt><dd>{data.cacheSamples ? ratio(data.cacheRead, data.input + data.cacheRead + data.cacheWrite) : '—'}</dd></div>
                <div><dt>Uncached input</dt><dd>{count(data.input)}</dd></div>
                <div><dt>Cached input</dt><dd>{data.cacheSamples ? count(data.cacheRead) : '—'}</dd></div>
                <div><dt>Cache write</dt><dd>{count(data.cacheWrite)}</dd></div>
                <div><dt>Output</dt><dd>{count(data.output)}</dd></div>
            </dl>
            <p className="usage-quiet-copy">Counts cover the full response and tool rounds for {data.metered.toLocaleString()} of {data.requests.toLocaleString()} requests. Suggestions share the reply and add no separate request.</p>
        </div>}
    </SettingsSection>
}
