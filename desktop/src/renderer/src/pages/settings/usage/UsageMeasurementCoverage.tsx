import type { UsageTotals } from '@shared/assistant/usage-summary'

export function UsageMeasurementCoverage({ totals }: { totals: UsageTotals }) {
    const input = totals.input + totals.cached + totals.cacheWrite
    return <dl className="usage-measurement-coverage" aria-label="Measurement coverage">
        <div><dt>Token counts</dt><dd>{totals.meteredTurns.toLocaleString()} of {totals.turns.toLocaleString()} records</dd></div>
        <div><dt>Cached share of input</dt><dd>{input ? (100 * totals.cached / input).toLocaleString(undefined, { maximumFractionDigits: 1 }) + '%' : '—'}</dd></div>
        <div><dt>Prices available</dt><dd>{totals.pricedTurns.toLocaleString()} of {totals.turns.toLocaleString()} records</dd></div>
    </dl>
}
