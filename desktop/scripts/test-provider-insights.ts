import assert from 'node:assert/strict'
import { buildUsageSummary } from '../src/shared/assistant/usage-summary'
import { normalizeCodexUsageStats } from '../../src/chatgpt-account.mjs'
import type { ChatGptAccountProfile } from '../src/shared/onboarding/contracts'
import { capture, windowsFor, forecast, hour } from '../src/renderer/src/pages/settings/insights/forecast'
import { chartGroups, chartSeries, groups, previousPeriod, subset, usageCsv } from '../src/renderer/src/pages/settings/usage/analysis-data'
const now = Date.parse('2026-01-11T12:00:00Z')
const date = (offset: number) => new Date(now + offset * hour).toISOString()
function sample(offset: number, short: number, long: number): ChatGptAccountProfile {
    return {
        id: 'id',
        alias: 'Private label',
        email: 'private@example.test',
        enabled: true,
        state: 'ready',
        primary: true,
        plan: null,
        resetAt: null,
        tokenExpiresAt: null,
        lastUsedAt: null,
        requestCount: 0,
        usage: {
            updatedAt: date(offset),
            primary: { usedPercent: short, resetAt: date(2), windowSeconds: 18000 },
            secondary: { usedPercent: long, resetAt: date(72), windowSeconds: 604800 }
        }
    }
}
const first = sample(-1, 30, 60),
    second = sample(0, 90, 61)
const h = capture([second], now, capture([first], now, {}))
assert.doesNotMatch(JSON.stringify(h), /private/i)
assert.deepEqual(capture([first], now, h), h)
const reports = windowsFor(second, h, now)
assert.equal(reports.length, 2)
assert.equal(reports[0].samples.length, 2)
const short = forecast(reports[0], reports)!,
    long = forecast(reports[1], reports)!
assert.equal(short.early, true)
assert.ok(Math.abs(short.finish - 10 * 60000) < 1)
assert.ok(
    long.points.length > 2 && long.points[1].used === long.points[2].used,
    'weekly allowance carries across a short-window pause'
)
assert.ok(forecast(reports[1], reports, 0.5)!.used < long.used)
assert.ok(
    windowsFor(first, h, now).every((w) => forecast(w, []) === null),
    'stale snapshots have no projection'
)
const reset = sample(1 / 3600, 0, 61)
reset.usage!.primary!.resetAt = date(5)
assert.equal(windowsFor(reset, capture([reset], now + 1000, h), now + 1000)[0].samples.length, 1)
assert.ok(!forecast(windowsFor(reset, h, now)[0], []))
reset.usage!.primary = null
assert.equal(windowsFor(reset, h, now).length, 1)
assert.equal(normalizeCodexUsageStats({ credits: { balance: '0' } }, 'test').creditBalance, 0)
assert.equal(normalizeCodexUsageStats({}, 'test').creditBalance, undefined)
const rows = [
    { id: 'a', model: 'openai/=formula', requestedAt: date(-24 * 7), usage: { outputTokens: 4 } },
    { id: 'b', model: 'openai/=formula', requestedAt: date(-2), usage: { outputTokens: 9 } },
    { id: 'c', model: 'other/example', requestedAt: date(-1), usage: null }
]
const summary = buildUsageSummary(rows, { days: 7 }, new Date(now)),
    wide = buildUsageSummary(rows, { days: 30 }, new Date(now))
assert.equal(previousPeriod(wide, summary)?.totals.output, 4)
assert.equal(subset(summary, (r) => r.provider === 'openai').totals.output, 9)
assert.equal(groups(summary, 'model', 'requests')[0].share, 0.5)
assert.equal(groups(summary, 'model', 'output')[0].share, 1)
assert.match(usageCsv(summary), /"'=formula"/)
const dense = buildUsageSummary(Array.from({length:54}, (_, i) => ({
    id:String(i), model:'openai/model-'+i, requestedAt:date(-1-i), usage:{outputTokens:i+1}
})), {days:90}, new Date(now))
const legend = chartGroups(groups(dense, 'model', 'tokens'))
assert.equal(legend.length, 5)
assert.equal(legend[4].members.length, 50)
const series = chartSeries(dense, 'model', legend)
dense.daily.forEach((day,i) => assert.equal(series.reduce((sum,s) => sum + s.daily[i].tokens,0),day.tokens))
assert.equal(usageCsv(dense).split('\n').length,55)
console.log('Provider insights: observation boundaries, coupled windows, credit balance, date selection, totals and CSV pass')
