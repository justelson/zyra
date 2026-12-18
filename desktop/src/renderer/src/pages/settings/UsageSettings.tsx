import { useEffect, useMemo, useState } from 'react'
import { ChartColumn, ChartSpline } from 'lucide-react'
import { Link } from 'react-router-dom'
import type { UsageChartView } from '@shared/assistant/usage-chart'
import type { UsageBreakdown } from '@shared/assistant/usage-summary'
import { SettingsNotice } from './settings-layout'
import { Choice, Swatch } from './insights/Panel'
import { useUsageSummary } from './usage/useUsageSummary'
import { readUsagePreferences, saveUsagePreferences, type UsagePagePreferences } from './usage/usage-page-preferences'
import { AnalysisPlot, type Series } from './usage/AnalysisPlot'
import { AnalysisDetails, Breakdown, Mix, Predictions, MetricLabel, measures, type Detail } from './usage/AnalysisDetails'
import { AnalysisToolbar } from './usage/AnalysisToolbar'
import { UsageActivityChart } from './usage/UsageActivityChart'
import { compact, chartGroups, chartSeries, groups, tools, metrics, format, dates, subset, previousPeriod, identity, type Grouping } from './usage/analysis-data'
import './usage/UsagePage.css'

export default function UsageSettings({ actions }: { actions?: HTMLElement | null }) {
    const [prefs, set] = useState(() => {
        const p = readUsagePreferences()
        if (p.chartView === 'activity') p.metric = 'tokens'
        return p
    })
    const { days, metric, chartView, breakdown: dim, bars } = prefs
    const [hidden, hide] = useState<string[]>([]),
        [highlight, light] = useState<string>(),
        [detail, open] = useState<Detail>()
    const selected = prefs.tools?.length ? prefs.tools : prefs.harness === 'all' ? tools : [prefs.harness]
    const grouping = prefs.grouping === 'compare' && days === 'all' ? 'total' : prefs.grouping || dim
    const current = useUsageSummary(days, 'all')
    const compare = grouping === 'compare'
    const prior = useUsageSummary(
        days === 7 ? 30 : days === 30 ? 90 : days === 90 ? 365 : 'all',
        'all',
        days !== 'all' && (compare || !!detail)
    )
    useEffect(() => saveUsagePreferences(prefs), [prefs])
    function change(patch: Partial<UsagePagePreferences>) {
        if (patch.grouping || patch.days || patch.tools || patch.metric) {
            hide([])
            light(undefined)
        }
        set((p) => ({ ...p, ...patch }))
    }
    const { s, source, previous, series, legend, legacy } = useMemo(() => {
        const raw = current.summary
        if (!raw) return { s: null, source: null, previous: null, series: [], legend: [], legacy: false }
        const filter = (r: UsageBreakdown) => selected.includes(r.harness || 'zyra')
        const source = selected.length === tools.length ? raw : subset(raw, filter)
        const grouped = grouping !== 'total' && !compare && !!source.dayModels
        const legend = grouped ? chartGroups(groups(source, dim, metric)) : []
        const muted = legend.some((g) => !hidden.includes(g.id)) ? hidden : []
        const excluded = new Set(legend.filter(g => muted.includes(g.id)).flatMap(g => g.members))
        const visible = (r: UsageBreakdown) => !excluded.has(identity(r, dim))
        const s = muted.length ? subset(source, visible) : source
        const old = days !== 'all' && prior.summary && (compare || detail) ? previousPeriod(prior.summary, raw) : null
        const previous =
            old &&
            (selected.length === tools.length && !muted.length
                ? old
                : old.dayModels
                  ? subset(old, (r) => filter(r) && visible(r))
                  : null)
        const series: Series[] = chartSeries(source, dim, legend.filter(g => !muted.includes(g.id)))
        if (!series.length)
            series.push({ id: 'current', name: compare ? 'Current period' : metrics[metric], color: 'var(--a)', daily: s.daily })
        if (compare && previous)
            series.push({ id: 'previous', name: 'Previous period', color: 'var(--b)', previous: true, daily: previous.daily })
        return { s, source, previous, series, legend, legacy: !raw.dayModels && selected.length !== tools.length }
    }, [current.summary, prior.summary, prefs, hidden, !!detail])
    return (
        <div className="provider-insights" id="usagePage">
            <AnalysisToolbar
                actions={actions}
                summary={s}
                days={days}
                selected={selected}
                loading={current.loading}
                refresh={() => {
                    current.refresh()
                    if (compare) prior.refresh()
                }}
                onDays={(days) => change({ days })}
                onTools={(tools) => change({ tools, harness: tools.length === 1 ? tools[0] : 'all' })}
            />
            {current.error && (
                <SettingsNotice tone="error">
                    {current.error}
                    {s ? ' Showing the last successful refresh.' : ''}
                </SettingsNotice>
            )}
            {!s ? (
                <p role="status" className="quiet">
                    {current.error ? 'Usage is unavailable. Refresh to retry.' : 'Loading usage...'}
                </p>
            ) : (
                <>
                    <section className="analysis">
                        <div id="metrics">
                            {measures.map((m) => (
                                <button
                                    className={'stat ' + (metric === m ? 'selected' : '')}
                                    key={m}
                                    aria-pressed={metric === m}
                                    onClick={() =>
                                        change({
                                            metric: m,
                                            chartView: chartView === 'activity' && m !== 'tokens' ? 'daily' : chartView
                                        })
                                    }
                                >
                                    <MetricLabel metric={m} />
                                    <span className="num">
                                        <strong title={format(s.totals, m)}>{compact(s.totals, m)}</strong>
                                    </span>
                                </button>
                            ))}
                        </div>
                        <div className="plot">
                            {chartView === 'activity' ? (
                                <UsageActivityChart
                                    daily={s.daily}
                                    view="activity"
                                    onViewChange={(chartView) => change({ chartView })}
                                    onSelectDay={(date) => {
                                        const i = s.daily.findIndex((d) => d.date === date)
                                        if (i >= 0) open({ span: [i, i + 1] })
                                    }}
                                />
                            ) : (
                                <>
                                    <div className="sub">
                                        <div id="legend">
                                            {legend.length
                                                ? legend.map((g) => (
                                                      <button
                                                          key={g.id}
                                                          aria-pressed={!hidden.includes(g.id)}
                                                          title={g.label}
                                                          onPointerEnter={() => !hidden.includes(g.id) && light(g.id)}
                                                          onPointerLeave={() => light(undefined)}
                                                          onClick={() => {
                                                              light(undefined)
                                                              hide(
                                                                  hidden.includes(g.id)
                                                                      ? hidden.filter((id) => id !== g.id)
                                                                      : hidden.length >= legend.length - 1
                                                                        ? []
                                                                        : [...hidden, g.id]
                                                              )
                                                          }}
                                                      >
                                                          <Swatch color={g.color} name={g.label} />
                                                      </button>
                                                  ))
                                                : series.map((item) => (
                                                      <span key={item.id}>
                                                          <Swatch color={item.color} name={item.name} />
                                                          {compare
                                                              ? ' · ' +
                                                                format(item.previous ? previous!.totals : s.totals, metric)
                                                              : ''}
                                                      </span>
                                                  ))}
                                        </div>
                                        <div className="views">
                                            <div id="series">
                                                <Choice
                                                    label="Show usage by"
                                                    value={grouping}
                                                    options={{
                                                        model: 'By model',
                                                        provider: 'By provider',
                                                        harness: 'By tool',
                                                        total: 'Total',
                                                        ...(days !== 'all' ? { compare: 'Total vs. previous' } : {})
                                                    }}
                                                    change={(v) =>
                                                        change({
                                                            grouping: v as Grouping,
                                                            ...(v === 'model' || v === 'provider' || v === 'harness'
                                                                ? { breakdown: v }
                                                                : {})
                                                        })
                                                    }
                                                />
                                            </div>
                                            <div id="interval">
                                                <Choice
                                                    label="Chart view"
                                                    value={chartView}
                                                    options={{
                                                        daily: 'Daily',
                                                        weekly: 'Weekly',
                                                        cumulative: 'Cumulative',
                                                        ...(metric === 'tokens' ? { activity: 'Activity' } : {})
                                                    }}
                                                    change={(v) => change({ chartView: v as UsageChartView })}
                                                />
                                            </div>
                                            <div className="seg">
                                                {[true, false].map((b) => {
                                                    const Icon = b ? ChartColumn : ChartSpline
                                                    return (
                                                        <button
                                                            key={String(b)}
                                                            aria-label={b ? 'Bar chart' : 'Line chart'}
                                                            aria-pressed={!!bars === b}
                                                            onClick={() => change({ bars: b })}
                                                        >
                                                            <Icon size={15} />
                                                        </button>
                                                    )
                                                })}
                                            </div>
                                        </div>
                                    </div>
                                    {compare && !previous && (
                                        <p className="quiet">
                                            {prior.loading
                                                ? 'Loading previous period…'
                                                : prior.error || 'No matching prior period available.'}
                                        </p>
                                    )}
                                    {legacy ? (
                                        <p className="quiet">Daily data by tool is unavailable.</p>
                                    ) : s.totals.turns ? (
                                        <AnalysisPlot
                                            series={series}
                                            bars={bars}
                                            metric={metric}
                                            interval={chartView}
                                            select={(span) => open({ span })}
                                            highlight={highlight}
                                        />
                                    ) : (
                                        <p className="quiet">No recorded activity in this period.</p>
                                    )}
                                </>
                            )}
                        </div>
                    </section>
                    {s.totals.pricedTurns < s.totals.turns && (
                        <p className="coverageNote">
                            * Cost covers {s.totals.pricedTurns.toLocaleString()} of {s.totals.turns.toLocaleString()} requests.
                            {' '}Missing prices or token counts are excluded.
                        </p>
                    )}
                    <div className="below">
                        <Breakdown
                            key={[dim, metric, days, ...selected, ...hidden].join(':')}
                            summary={s}
                            source={source!}
                            metric={metric}
                            dim={dim}
                            change={(d) => change({ breakdown: d, grouping: d })}
                            open={open}
                        />
                        <Predictions data={selected.includes('zyra') ? s.predictions : undefined} />
                    </div>
                    <Mix t={s.totals} />
                    <footer>
                        <span>
                            {dates(s.daily)} · {s.timeZone} · Updated {new Date(s.fetchedAt).toLocaleTimeString()}
                        </span>
                        <Link to="/settings/providers/limits">Account limits</Link>
                        <span>
                            Model costs include reported amounts and API estimates. An asterisk marks partial measurements.
                            Requests count recorded usage entries.
                        </span>
                        {s.pricingPending && <p role="status">Checking published model rates…</p>}
                        {s.sources?.some((a) => a.state === 'indexing') && (
                            <p role="status">Indexing local history. Totals are still growing.</p>
                        )}
                        {s.sources?.some((a) => a.state === 'error') && (
                            <p>Some history is unavailable. Check the source menu.</p>
                        )}
                    </footer>
                    {detail && (
                        <AnalysisDetails
                            detail={detail}
                            summary={s}
                            previous={previous}
                            compare={compare}
                            initial={metric}
                            dim={dim}
                            close={() => open(undefined)}
                        />
                    )}
                </>
            )}
        </div>
    )
}
