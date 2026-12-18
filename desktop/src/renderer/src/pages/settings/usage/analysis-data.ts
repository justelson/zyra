import {
    emptyUsageTotals,
    type UsageBreakdown,
    type UsageSummary,
    type UsageTotals,
    type UsageHarness,
    usageProviderLabel,
    usageHarnessLabels
} from '@shared/assistant/usage-summary'
import {
    groupUsageRows,
    formatUsageTokens,
    formatUsageMeasurement,
    formatUsageDate,
    type UsageBreakdownSelection
} from './usage-presentation'
import { usageSeriesColor } from './usage-series'
export type Measure = 'tokens' | 'cost' | 'output' | 'requests'
export type Dimension = UsageBreakdownSelection
export type Grouping = Dimension | 'total' | 'compare'
export const dimensions = { model: 'Model', provider: 'Provider', harness: 'Tool' }
export const metrics = { tokens: 'Total tokens', cost: 'Model cost', output: 'Output tokens', requests: 'Requests' }
export const tools = Object.keys(usageHarnessLabels) as UsageHarness[]
export const value = (t: UsageTotals, m: Measure) => (m === 'cost' ? t.costUsd : m === 'requests' ? t.turns : t[m])
export const percent = (n: number, d: number) =>
    d ? ((100 * n) / d).toLocaleString(undefined, { maximumFractionDigits: 1 }) + '%' : '—'
export const format = (t: UsageTotals, m: Measure) =>
    m === 'requests'
        ? t.turns.toLocaleString()
        : m === 'output'
          ? t.turns && !t.meteredTurns
              ? 'Unmetered'
              : formatUsageTokens(t.output) + (t.meteredTurns < t.turns ? ' *' : '')
          : formatUsageMeasurement(t, m)
const compactUsd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 2 })
export function compact(t: UsageTotals, metric: Measure) {
    if (metric === 'cost' && t.costUsd >= 1000) return compactUsd.format(t.costUsd) + (t.pricedTurns < t.turns ? ' *' : '')
    if (metric === 'requests' && t.turns >= 1_000_000) return formatUsageTokens(t.turns)
    return format(t, metric)
}
export const dates = (days: { date: string }[]) =>
    days.length > 1
        ? formatUsageDate(days[0].date) + ' – ' + formatUsageDate(days[days.length - 1].date)
        : days.length
          ? formatUsageDate(days[0].date)
          : ''
export function groups(s: UsageSummary, mode: Dimension, m: Measure, source = s) {
    const rows = groupUsageRows(s, mode, m === 'cost' ? 'cost' : 'tokens')
    const palette = ['var(--a)', 'var(--b)', 'var(--c)', 'var(--d)', 'var(--e)', '#c8d364', '#e68077', '#76badd', '#be8ad4']
    const all = source === s ? rows : groupUsageRows(source, mode, 'tokens')
    const counts = new Map<string, number>()
    for (const row of all) counts.set(row.label, (counts.get(row.label) || 0) + 1)
    const colors = new Map(
        all
            .map((r) => r.id)
            .sort()
            .map((id, i) => [id, palette[i] || usageSeriesColor(mode, id)])
    )
    return rows
        .map((r) => ({
            ...r,
            label:
                mode === 'model' && (counts.get(r.label) || 0) > 1
                    ? r.label + ' · ' + usageProviderLabel(r.provider || 'unknown')
                    : r.label,
            color: colors.get(r.id)!,
            share: value(s.totals, m) ? value(r.totals, m) / value(s.totals, m) : 0
        }))
        .sort((a, b) => value(b.totals, m) - value(a.totals, m))
}
// Keep every model in the table and export. Only the chart combines the
// smaller series, with the same membership for every date and comparison.
export function chartGroups(rows: ReturnType<typeof groups>) {
    const top = rows.length > 5 ? rows.slice(0, 4) : rows
    const items = top.map(({ id, label, color }) => ({ id, label, color, members: [id] }))
    if (rows.length > top.length) {
        const members = rows.slice(top.length).map(r => r.id)
        items.push({ id: '@other', label: 'Other (' + members.length + ')', color: 'var(--muted)', members })
    }
    return items
}
export function chartSeries(source: UsageSummary, dim: Dimension, legend: ReturnType<typeof chartGroups>) {
    const dates = new Map(source.daily.map((day, i) => [day.date, i]))
    const members = new Map<string, UsageSummary['daily']>()
    const series = legend.map(({ id, label, color, members: ids }) => {
        const daily = source.daily.map(({ date }) => ({ date, ...emptyUsageTotals() }))
        for (const member of ids) members.set(member, daily)
        return { id, name: label, color, daily }
    })
    for (const row of source.dayModels || []) {
        const day = dates.get(row.date)
        const daily = members.get(identity(row, dim))
        if (daily && day !== undefined) add(daily[day], row)
    }
    return series
}
const fields = Object.keys(emptyUsageTotals()) as (keyof UsageTotals)[]
export function add(target: UsageTotals, t: UsageTotals) {
    for (const k of fields) target[k] += t[k]
}
export function identity(r: UsageBreakdown, dim: Dimension) {
    return dim === 'model' ? r.provider + '/' + r.model : dim === 'harness' ? r.harness || 'zyra' : r.provider
}
// Slice only actual day/model observations. Legacy summaries retain measured aggregates.
export function subset(s: UsageSummary, filter?: (r: UsageBreakdown) => boolean, first = 0, end = s.daily.length): UsageSummary {
    if (!filter && first === 0 && end === s.daily.length) return s
    const days = s.daily.slice(first, end),
        totals = emptyUsageTotals()
    const daily = days.map((d) => ({ date: d.date, ...emptyUsageTotals() }))
    const byDate = new Map(daily.map((d) => [d.date, d]))
    const models = new Map<string, UsageBreakdown>()
    const dayModels = s.dayModels?.filter((r) => byDate.has(r.date) && (!filter || filter(r)))
    if (dayModels)
        for (const r of dayModels) {
            const row = models.get(r.id) || { ...r, ...emptyUsageTotals() }
            add(row, r)
            models.set(r.id, row)
            add(byDate.get(r.date)!, r)
            add(totals, r)
        }
    else if (!filter) {
        for (const d of days) add(totals, d)
        daily.splice(0, daily.length, ...days)
    } else if (first === 0 && end === s.daily.length) {
        for (const r of s.models.filter(filter)) {
            const row = models.get(r.id) || { ...r, ...emptyUsageTotals() }
            add(row, r)
            models.set(r.id, row)
            add(totals, r)
        }
        daily.length = 0
    }
    return { ...s, totals, daily, days: days.length, models: [...models.values()], dayModels }
}
export function previousPeriod(s: UsageSummary, current: UsageSummary) {
    const n = current.daily.length
    if (!n) return null
    const last = Date.parse(current.daily[0].date) - 86400000
    const start = new Date(last - (n - 1) * 86400000).toISOString().slice(0, 10)
    const i = s.daily.findIndex((d) => d.date === start)
    return i < 0 || s.daily[i + n - 1]?.date !== new Date(last).toISOString().slice(0, 10) ? null : subset(s, undefined, i, i + n)
}
export function usageCsv(s: UsageSummary) {
    const escape = (v: string) => '"' + (/^[\s]*[=+@-]|^[\t\r\n]/.test(v) ? "'" : '') + v.replaceAll('"', '""') + '"'
    const header = s.dayModels ? ['date', 'tool', 'provider', 'model'] : ['date']
    const data =
        s.dayModels?.map((r) => [
            r.date,
            escape(r.harness || 'zyra'),
            escape(r.provider),
            escape(r.model),
            ...fields.map((k) => r[k])
        ]) ?? s.daily.map((d) => [d.date, ...fields.map((k) => d[k])])
    return [[...header, ...fields], ...data].map((row) => row.join(',')).join('\r\n')
}
