import { usageHarnessLabels, type UsageRange, type UsageSummaryInput } from '@shared/assistant/usage-summary'
import type { UsageChartView } from '@shared/assistant/usage-chart'
import type { UsageBreakdownSelection } from './usage-presentation'

import type { Measure, Grouping } from './analysis-data'
import type { UsageHarness } from '@shared/assistant/usage-summary'
export type UsagePagePreferences = {
    metric: Measure
    grouping?: Grouping
    tools?: UsageHarness[]
    bars?: boolean
    days: UsageRange
    harness: NonNullable<UsageSummaryInput['harness']>
    breakdown: UsageBreakdownSelection
    chartView: UsageChartView
}
const key = 'zyra:usage-page:v1'
const defaults: UsagePagePreferences = { metric: 'cost', days: 30, harness: 'all', breakdown: 'model', chartView: 'daily' }
export function readUsagePreferences(): UsagePagePreferences {
    try {
        const value = JSON.parse(window.localStorage.getItem(key) || '{}')
        return {
            ...(['model', 'harness', 'provider', 'total', 'compare'].includes(value?.grouping)
                ? { grouping: value.grouping }
                : {}),
            ...(typeof value?.bars === 'boolean' ? { bars: value.bars } : {}),
            ...(Array.isArray(value?.tools)
                ? { tools: Object.keys(usageHarnessLabels).filter((k) => value.tools.includes(k)) as UsageHarness[] }
                : {}),
            metric: ['cost', 'tokens', 'requests', 'output'].includes(value?.metric) ? value.metric : defaults.metric,
            days: [7, 30, 90, 365, 'all'].includes(value?.days) ? value.days : defaults.days,
            harness:
                typeof value?.harness === 'string' &&
                (value.harness === 'all' || Object.hasOwn(usageHarnessLabels, value.harness))
                    ? value.harness
                    : defaults.harness,
            breakdown: ['model', 'harness', 'provider'].includes(value?.breakdown) ? value.breakdown : defaults.breakdown,
            chartView: ['daily', 'weekly', 'cumulative', 'activity'].includes(value?.chartView)
                ? value.chartView
                : defaults.chartView
        }
    } catch {
        return { ...defaults }
    }
}
export function saveUsagePreferences(value: UsagePagePreferences) {
    try {
        window.localStorage.setItem(key, JSON.stringify(value))
    } catch {
        /* A disabled preference store does not block usage. */
    }
}
