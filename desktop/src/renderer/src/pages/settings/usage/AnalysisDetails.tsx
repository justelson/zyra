import { useState } from 'react'
import { Layers, CircleDollarSign, ArrowUpFromLine, MessagesSquare, ChevronLeft, ChevronRight, Info } from 'lucide-react'
import { type UsageSummary, type UsageTotals, usageProviderLabel } from '@shared/assistant/usage-summary'
import { Fact, Sheet, Swatch } from '../insights/Panel'
import { SettingsProviderIcon } from '../SettingsProviderIcon'
import { createSettingsSectionTargetId } from '../settings-search'
import { AnalysisPlot, type Span, type Series } from './AnalysisPlot'
import { PredictionUsageSection } from './PredictionUsageSection'
import { UsageMeasurementCoverage } from './UsageMeasurementCoverage'
import {
    compact,
    format,
    groups,
    identity,
    percent,
    value,
    metrics,
    dimensions,
    dates,
    subset,
    type Dimension,
    type Measure
} from './analysis-data'
export type Group = ReturnType<typeof groups>[number]
export type Detail = { group?: Group; span?: Span }
export const measures = Object.keys(metrics) as Measure[]
export const dims = Object.keys(dimensions) as Dimension[]
export function MetricLabel({ metric }: { metric: Measure }) {
    const Icon = { tokens: Layers, cost: CircleDollarSign, requests: MessagesSquare, output: ArrowUpFromLine }[metric]
    return (
        <span className="key">
            <Icon size={15} />
            {metrics[metric]}
        </span>
    )
}
function Name({ group: g }: { group: Group }) {
    const provider = g.harness || g.provider || ''
    return (
        <span className="name" title={g.label + (g.provider ? ' · ' + usageProviderLabel(g.provider) : '')}>
            <SettingsProviderIcon
                size={15}
                provider={
                    provider === 'zyra-cli'
                        ? 'zyra'
                        : provider === 'anthropic'
                          ? 'claude'
                          : provider === 'google'
                            ? 'gemini'
                            : provider
                }
            />
            <span>{g.label}</span>
        </span>
    )
}
function Attribution({ rows, metric, totals }: { rows: Group[]; metric: Measure; totals: UsageTotals }) {
    const [expanded, setExpanded] = useState(false)
    return <>
        {(expanded ? rows : rows.slice(0, 5)).map((r) => (
            <div key={r.id} className="attrib">
                <Name group={r} />
                <Share g={r} />
                <span>{percent(value(r.totals, metric), value(totals, metric))}</span>
                <strong title={format(r.totals, metric)}>{compact(r.totals, metric)}</strong>
            </div>
        ))}
        {rows.length > 5 && <button className="showGroups" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {expanded ? 'Show fewer' : 'Show all ' + rows.length}
        </button>}
    </>
}
function Share({ g }: { g: Group }) {
    return (
        <span className="track">
            <i style={{ width: g.share * 100 + '%', background: g.color }} />
        </span>
    )
}
export function Breakdown({
    summary,
    source,
    metric,
    dim,
    change,
    open
}: {
    summary: UsageSummary
    source: UsageSummary
    metric: Measure
    dim: Dimension
    change: (d: Dimension) => void
    open: (detail: Detail) => void
}) {
    const [page, setPage] = useState(0),
        [query, search] = useState(''),
        all = groups(summary, dim, metric, source),
        rows = all.filter(r => (r.label + ' ' + r.id).toLowerCase().includes(query.trim().toLowerCase())),
        count = Math.ceil(rows.length / 4),
        current = Math.max(0, Math.min(page, count - 1)),
        start = current * 4
    const field = metric === 'cost' ? 'tokens' : metric
    return (
        <section className="breakdown" data-settings-search-target={createSettingsSectionTargetId('Breakdown')}>
            <div className="sub">
                <h2>Breakdown</h2>
                {(all.length > 8 || query) && <input className="findGroup" type="search" placeholder={'Find ' + dimensions[dim].toLowerCase()}
                    aria-label={'Find ' + dimensions[dim].toLowerCase()} value={query}
                    onChange={e => { search(e.target.value); setPage(0) }} />}
                <div id="group" role="group" aria-label="Breakdown by">
                    {dims.map((d) => (
                        <button key={d} aria-pressed={dim === d} onClick={() => change(d)}>
                            {dimensions[d]}
                        </button>
                    ))}
                </div>
            </div>
            <div id="table" style={{ gridTemplateRows: 'auto repeat(' + Math.max(1, Math.min(4, rows.length)) + ', 1fr)' }}>
                <div className="row head">
                    <span>{dimensions[dim]}</span>
                    <span>{{ tokens: 'Token', cost: 'Cost', output: 'Output', requests: 'Request' }[metric]} share</span>
                    <span>{{ tokens: 'Tokens', output: 'Output', requests: 'Requests' }[field]}</span>
                    <span>Cost</span>
                </div>
                {rows.slice(start, start + 4).map((g) => (
                    <button
                        key={g.id}
                        className="row"
                        aria-label={'View usage details for ' + g.label}
                        data-usage-row={g.id}
                        onClick={() => open({ group: g })}
                    >
                        <Name group={g} />
                        <span className="share">
                            <Share g={g} />
                            <span>{percent(value(g.totals, metric), value(summary.totals, metric))}</span>
                        </span>
                        <span>{format(g.totals, field)}</span>
                        <span title={format(g.totals, 'cost')}>{compact(g.totals, 'cost')}</span>
                        <ChevronRight size={14} />
                    </button>
                ))}
                {!rows.length && <p className="quiet">No records for this selection.</p>}
            </div>
            {count > 1 && (
                <div id="pages">
                    <span>
                        {start + 1}–{Math.min(start + 4, rows.length)} of {rows.length} {dimensions[dim].toLowerCase()}s
                    </span>
                    <button className="icon" aria-label="Previous page" disabled={!current} onClick={() => setPage(current - 1)}>
                        <ChevronLeft size={14} />
                    </button>
                    {Array.from({ length: Math.min(count, 3) }, (_, i) => Math.max(0, Math.min(count - 3, current - 1)) + i).map(
                        (i) => (
                            <button className="icon" key={i} aria-pressed={i === current} onClick={() => setPage(i)}>
                                {i + 1}
                            </button>
                        )
                    )}
                    <button
                        className="icon"
                        disabled={current === count - 1}
                        aria-label="Next page"
                        onClick={() => setPage(current + 1)}
                    >
                        <ChevronRight size={14} />
                    </button>
                </div>
            )}
        </section>
    )
}
export function Predictions({ data }: { data: UsageSummary['predictions'] }) {
    const [show, setShow] = useState(false)
    return (
        <section id="predictions">
            <div className="sub">
                <h2>Prompt predictions</h2>
                <button className="icon" aria-label="About prompt predictions" onClick={() => setShow(true)}>
                    <Info size={15} />
                </button>
            </div>
            {data?.shown ? (
                <>
                    <div className="predNum">
                        <strong className="large">{percent(data.accepted, data.shown)}</strong>
                        <span>acceptance rate</span>
                    </div>
                    <div className="ticks" aria-hidden>
                        {Array.from({ length: 60 }, (_, i) => (
                            <i key={i} className={i < Math.round((60 * data.accepted) / data.shown) ? 'on' : ''} />
                        ))}
                    </div>
                    <Fact name="Suggestions shown">{data.shown.toLocaleString()}</Fact>
                    <Fact name="Inserted">{data.accepted.toLocaleString()}</Fact>
                    <Fact name="Alternatives chosen">{data.alternatives.toLocaleString()}</Fact>
                    <Fact name="Dismissed">{data.dismissed.toLocaleString()}</Fact>
                </>
            ) : (
                <p className="quiet">
                    {data === undefined
                        ? 'Select Zyra to see prediction activity.'
                        : data === null
                          ? 'Prediction history unavailable. Refresh to retry.'
                          : 'No suggestions shown during this period.'}
                </p>
            )}
            {show && (
                <Sheet title="Prompt predictions" close={() => setShow(false)}>
                    <p className="quiet">
                        Acceptance measures how often you inserted a shown suggestion. Alternatives count as insertions. These
                        figures cover Zyra for the selected dates, across models.
                    </p>
                    <PredictionUsageSection data={data} />
                </Sheet>
            )}
        </section>
    )
}
export function Mix({ t, small = false }: { t: UsageTotals; small?: boolean }) {
    const items = [
        ['Cached input', t.cached, 'var(--a)'],
        ['Uncached input', t.input, 'var(--b)'],
        ['Output', t.output, 'var(--c)'],
        ...(t.cacheWrite ? [['Cache writes', t.cacheWrite, 'var(--d)'] as const] : [])
    ] as const
    return (
        <section id={small ? 'detailMix' : 'mix'}>
            <div className="sub">
                <h2>Token mix</h2>
                <span className="quiet">{percent(t.cached, t.input + t.cached + t.cacheWrite)} of input cached</span>
            </div>
            <div className="mini">
                {items.map(([name, n, color]) => (n > 0 ? <i key={name} style={{ flex: n, background: color }} /> : null))}
            </div>
            <div className="mixStats">
                {items.map(([name, n, color]) => (
                    <Fact key={name} name={<Swatch name={name} color={color} />}>
                        {t.turns && !t.meteredTurns ? '—' : n.toLocaleString()}
                    </Fact>
                ))}
            </div>
            <UsageMeasurementCoverage totals={t} />
        </section>
    )
}
export function AnalysisDetails({
    detail,
    summary,
    previous,
    initial,
    dim,
    compare,
    close
}: {
    detail: Detail
    summary: UsageSummary
    previous: UsageSummary | null
    initial: Measure
    dim: Dimension
    compare: boolean
    close: () => void
}) {
    const [metric, setMetric] = useState(initial),
        [span, setSpan] = useState(detail.span)
    const group = detail.group
    const scope = (s: UsageSummary) => (group ? subset(s, (r) => identity(r, dim) === group.id) : s)
    const current = scope(summary),
        prior = previous && scope(previous),
        selected = span ? subset(current, undefined, ...span) : current
    const old = prior && (!group || prior.dayModels) ? (span ? subset(prior, undefined, ...span) : prior) : null
    const series: Series[] = [{ id: 'now', name: metrics[metric], color: group?.color || 'var(--a)', daily: current.daily }]
    if (compare && old && prior)
        series.push({ id: 'previous', name: 'Previous', color: 'var(--b)', daily: prior.daily, previous: true })
    return (
        <Sheet close={close} title={group ? <Name group={group} /> : span ? dates(selected.daily) : 'Usage details'}>
            <div id="overview">
                <div className="sub focusStat">
                    <div>
                        <div className="key">
                            {metrics[metric]}
                            {span && group ? ' · ' + dates(selected.daily) : ''}
                        </div>
                        <div className="num">
                            <strong title={String(value(selected.totals, metric))}>{format(selected.totals, metric)}</strong>
                            {old && (
                                <span className="change">
                                    {percent(
                                        value(selected.totals, metric) - value(old.totals, metric),
                                        value(old.totals, metric)
                                    )}
                                </span>
                            )}
                        </div>
                    </div>
                    {old && (
                        <div className="reference">
                            <span>{format(old.totals, metric)}</span>
                            {dates(old.daily)}
                        </div>
                    )}
                </div>
            </div>
            {current.daily.length ? (
                <>
                    <AnalysisPlot small series={series} metric={metric} select={setSpan} selection={span} />
                    <div className="trendCaption">
                        <Swatch color={series[0].color} name={'Daily · ' + dates(current.daily)} />
                        {series[1] && <Swatch color={series[1].color} name="Previous" />}
                        {span && (
                            <button id="resetDay" onClick={() => setSpan(undefined)}>
                                Full range
                            </button>
                        )}
                    </div>
                </>
            ) : (
                <p className="quiet">No daily breakdown was recorded.</p>
            )}
            <div id="facts">
                {measures.map((m) => (
                    <button key={m} aria-pressed={metric === m} onClick={() => setMetric(m)}>
                        <MetricLabel metric={m} />
                        <strong>{format(selected.totals, m)}</strong>
                    </button>
                ))}
            </div>
            {dims
                .filter((d) => !group || d !== dim)
                .map((d) => {
                    const rows = groups(selected, d, metric)
                    return (
                        rows.length > 1 && (
                            <section key={d}>
                                <h3>
                                    {metrics[metric]} by {dimensions[d].toLowerCase()}
                                </h3>
                                <Attribution rows={rows} metric={metric} totals={selected.totals} />
                            </section>
                        )
                    )
                })}
            <Mix small t={selected.totals} />
            <p className="quiet">
                Model costs include API estimates. Cached input counts once. An asterisk marks partial measurements.
            </p>
        </Sheet>
    )
}
